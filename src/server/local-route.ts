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
