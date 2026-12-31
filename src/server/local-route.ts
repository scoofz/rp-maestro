import type { Database, PromptMessage, ServerContext } from 'sigma-extensions';

/**
 * Routes Scribe/Showrunner local calls between the Linux llama-server and an optional Mac fallback.
 * The Linux box is shared (games on the same GPU crush prompt eval), so when it is unreachable or
 * gives no first token in time, it is benched for a cooldown and the Mac serves (possibly a smaller model).
 */

export const LINUX_FIRST_TOKEN_BUDGET_MS = 40_000;
export const LINUX_BENCH_COOLDOWN_MS = 10 * 60_000;

// ponytail: in-memory, per server process; resets on Sigma restart (first call re-probes Linux).
const benchedUntil = new Map<string, number>();

export interface LocalCallTarget {
    url: string;
    viaMac: boolean;
}

export type LocalCall = (
    url: string,
    budget: { firstTokenTimeoutMs?: number; stallIsFatal?: boolean },
    viaMac: boolean,
) => Promise<string>;

/** Unreachable, refused, timed out or stalled before the first token: the Linux box, not the prompt, is at fault. */
export function isLinuxUnavailableError(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    if (err.name === 'FirstTokenStallError') return true;
    return /timed out|fetch failed|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|first token/i.test(err.message);
}

export function isLinuxBenched(linuxUrl: string, now = Date.now()): boolean {
    return (benchedUntil.get(linuxUrl) ?? 0) > now;
}

/** Thrown instantly while Linux is benched and no Mac fallback exists: skip the job instead of queueing it. */
export class LinuxBenchedError extends Error {
    constructor(until: number) {
        super(`Linux server paused until ${new Date(until).toLocaleTimeString()} (slow or unreachable); job skipped`);
        this.name = 'LinuxBenchedError';
    }
}

function bench(linuxUrl: string, now: number): void {
    benchedUntil.set(linuxUrl, now + LINUX_BENCH_COOLDOWN_MS);
}

export function resetLocalRoute(): void {
    benchedUntil.clear();
}

export async function callLocalWithMacFallback(
    linuxUrl: string,
    macUrl: string,
    call: LocalCall,
    signal?: AbortSignal,
    onSwitch?: (note: string) => void,
    now: () => number = Date.now,
    firstTokenBudgetMs: number = LINUX_FIRST_TOKEN_BUDGET_MS,
): Promise<{ content: string; target: LocalCallTarget }> {
    const linux = linuxUrl.trim();
    const mac = macUrl.trim();
    if (!mac) {
        // No fallback: keep the normal budgets (a slow Linux may still finish), but stop piling jobs on a sick box.
        if (isLinuxBenched(linux, now())) throw new LinuxBenchedError(benchedUntil.get(linux)!);
        try {
            return { content: await call(linux, {}, false), target: { url: linux, viaMac: false } };
        } catch (err) {
            if (!signal?.aborted && isLinuxUnavailableError(err)) bench(linux, now());
            throw err;
        }
    }
    if (!linux || isLinuxBenched(linux, now())) {
        return { content: await call(mac, {}, true), target: { url: mac, viaMac: true } };
    }
    try {
        const content = await call(linux, {
            firstTokenTimeoutMs: firstTokenBudgetMs,
            stallIsFatal: true,
        }, false);
        return { content, target: { url: linux, viaMac: false } };
    } catch (err) {
        if (signal?.aborted || !isLinuxUnavailableError(err)) throw err;
        bench(linux, now());
        onSwitch?.('Linux lent ou injoignable : bascule sur le Mac (10 min)…');
        return { content: await call(mac, {}, true), target: { url: mac, viaMac: true } };
    }
}

/** Model for a target: the Mac may run a different (smaller) model, e.g. on Ollama. */
export function localModel(s: { linuxModel: string; macFallbackModel: string }, viaMac: boolean): string {
    return viaMac ? s.macFallbackModel.trim() || s.linuxModel : s.linuxModel;
}

/**
 * Whether local background servers (Linux primary or Mac fallback) are allowed.
 * When `scribeUseDirectLinux` is false (100% cloud mode), always returns false
 * even if `linuxUrl` still holds its default value.
 */
export function canUseLocalBackground(settings: {
    scribeUseDirectLinux: boolean;
    linuxUrl: string;
    macFallbackUrl: string;
}): boolean {
    return Boolean(settings.scribeUseDirectLinux && (settings.linuxUrl.trim() || settings.macFallbackUrl.trim()));
}

/** True for HTTP 400/422 or provider parameter-rejection errors (temperature, response_format, json_object). */
export function isSigmaParamError(err: unknown): boolean {
    if (err && typeof err === 'object') {
        const rec = err as { status?: unknown; statusCode?: unknown };
        if (rec.status === 400 || rec.status === 422 || rec.statusCode === 400 || rec.statusCode === 422) {
            return true;
        }
    }
    if (err instanceof Error) {
        return /\b(?:HTTP\s*(?:400|422)|(?:400|422)\s+Bad\s+Request|status\s*(?:=|:)?\s*(?:400|422)|invalid\s+temperature|only\s+1\s+is\s+allowed|temperature\b[^.\n]*(?:not\s+supported|unsupported|invalid|must\s+be)|response_format|json_object|json_schema|unsupported\s+param|invalid_request_error)\b/i.test(
            err.message,
        );
    }
    return false;
}

export interface SigmaBackgroundChatRequest {
    messages: PromptMessage[];
    profileSetting?: string;
    chatId?: string;
    params?: { json?: boolean; temperature?: number; maxTokens?: number };
}

/**
 * Calls `ctx.llm.chat` for background jobs with automatic retry when a cloud
 * reasoning/thinking model (e.g. Moonshot Kimi K2.5/K3, OpenAI o1/o3/GPT-5)
 * rejects `temperature` or `json` (`response_format`) with HTTP 400/422.
 * Auth (401/403), rate limit (429), 5xx, network, and abort errors rethrow immediately.
 */
export async function callSigmaBackgroundChat(
    ctx: ServerContext,
    db: Database,
    req: SigmaBackgroundChatRequest,
    signal?: AbortSignal,
): Promise<{ content: string; profileId?: string }> {
    const callOpts = signal ? { signal } : undefined;
    const call = (params: SigmaBackgroundChatRequest['params']) => {
        const nextReq = params ? { ...req, params } : { ...req, params: undefined };
        return ctx.llm.chat(db, nextReq, callOpts);
    };

    try {
        return await call(req.params);
    } catch (err) {
        if (signal?.aborted || !isSigmaParamError(err)) throw err;

        const hasTemp = req.params?.temperature !== undefined;
        const hasJson = Boolean(req.params?.json);
        const maxTokens = req.params?.maxTokens;

        // Retry 1: drop `temperature` while keeping `json` and `maxTokens`
        if (hasTemp) {
            const paramsWithoutTemp: { json?: boolean; maxTokens?: number } = {};
            if (hasJson) paramsWithoutTemp.json = true;
            if (maxTokens !== undefined) paramsWithoutTemp.maxTokens = maxTokens;
            try {
                return await call(Object.keys(paramsWithoutTemp).length ? paramsWithoutTemp : undefined);
            } catch (retryErr) {
                if (signal?.aborted || !isSigmaParamError(retryErr)) throw retryErr;
                if (!hasJson) throw retryErr;
            }
        }

        // Retry 2: also drop `json` (`response_format`), keeping only `maxTokens` if set
        if (hasJson) {
            const paramsMinimal: { maxTokens?: number } = {};
            if (maxTokens !== undefined) paramsMinimal.maxTokens = maxTokens;
            return await call(Object.keys(paramsMinimal).length ? paramsMinimal : undefined);
        }

        throw err;
    }
}

/** Ollama ignores chat_template_kwargs; only a top-level reasoning_effort turns thinking off. */
export const MAC_EXTRA_BODY = { extraBody: { reasoning_effort: 'none' } };

/** Optional Bearer Authorization header for local servers that require an API key (Strata, vLLM, llama-server --api-key). */
export function localAuthHeaders(apiKey?: string): Record<string, string> {
    const clean = String(apiKey || '').trim();
    return clean ? { Authorization: `Bearer ${clean}` } : {};
}

/** One quick look at an OpenAI-compatible server: reachable, and serving `model` when one is named. */
export async function probeLocalServer(
    url: string,
    model: string,
    timeoutMs = 3000,
    apiKey = '',
): Promise<{ ok: boolean; detail: string }> {
    const base = url.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
    try {
        const res = await fetch(`${base}/models`, {
            headers: localAuthHeaders(apiKey),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
        const ids = (((await res.json()) as { data?: Array<{ id?: string }> }).data ?? []).map((m) => m.id ?? '');
        if (model.trim() && !ids.includes(model.trim())) return { ok: false, detail: `model "${model.trim()}" not found` };
        return { ok: true, detail: model.trim() || ids[0] || '' };
    } catch {
        return { ok: false, detail: 'unreachable' };
    }
}
