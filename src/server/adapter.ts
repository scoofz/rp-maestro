import type {
    Database,
    LlmParamTable,
    LlmProfile,
    LlmReply,
    LlmRequest,
    LlmStreamEvent,
    PromptMessage,
    ServerContext,
} from 'sigma-extensions';
import {
    ADAPTER_DISPLAY_NAME,
    ADAPTER_KIND,
    DRY_PENALTY_LAST_N,
    NANOGPT_SUBSCRIPTION_URL,
    REFUSAL_BUFFER_MAX_BYTES,
    REFUSAL_BUFFER_VISIBLE_CHARS,
} from '../shared/constants.ts';
import { DEFAULT_SOFT_LOGIT_BIAS_WORDS, isLikelyRefusal } from '../shared/slop-lists.ts';
import type { MaestroRequestMeta, MaestroSettings, RouteInfo } from '../shared/types.ts';
import { localAuthHeaders } from './local-route.ts';

export interface AdapterDeps {
    getSettings(db: Database): MaestroSettings;
    getLocalMode(db: Database, chatId: string): boolean;
    getDynamicBans(db: Database, chatId: string): string[];
}

export interface MaestroLlmRequest extends LlmRequest {
    _maestro?: MaestroRequestMeta;
    debug?: boolean;
}

export interface MaestroAdapterHandle {
    getLastRoute(chatId: string): RouteInfo | null;
    setLastRoute(chatId: string, info: RouteInfo): void;
}

export interface RefusalGuardOptions {
    refusalCatchEnabled: boolean;
    maxBufferBytes?: number;
    visibleCharsThreshold?: number;
    onRefusal: (detectedText: string) => AsyncIterable<LlmStreamEvent>;
}

const NANOGPT_ALLOWED_FIELDS: ReadonlySet<string> = new Set([
    'model',
    'messages',
    'stream',
    'temperature',
    'top_p',
    'max_tokens',
    'stop',
    'presence_penalty',
    'frequency_penalty',
    'seed',
    'response_format',
    'reasoning_effort',
]);

const NANOGPT_PARAM_TABLE: LlmParamTable = {
    temperature: 'temperature',
    topP: 'top_p',
    maxTokens: 'max_tokens',
    stop: 'stop',
    presencePenalty: 'presence_penalty',
    frequencyPenalty: 'frequency_penalty',
    seed: 'seed',
    json: (on, body) => {
        if (on) body.response_format = { type: 'json_object' };
    },
    reasoning: (r, body) => {
        const effort = (r as { effort?: string } | null)?.effort;
        if (typeof effort === 'string' && effort) body.reasoning_effort = effort;
    },
};

const LINUX_PARAM_TABLE: LlmParamTable = {
    ...NANOGPT_PARAM_TABLE,
    topK: 'top_k',
};

const MAX_LAST_ROUTES = 500;
const TOKEN_CACHE_MAX = 512;
const TOKENIZE_TIMEOUT_MS = 1500;
const MAX_BIAS_WORDS = 48;
const utf8Encoder = new TextEncoder();

function utf8ByteLength(text: string): number {
    return text ? utf8Encoder.encode(text).byteLength : 0;
}

/** LRU cache mapping `${tokenizeUrl}\0${variant}` -> single token id (or null if multi-token). */
const tokenIdCache = new Map<string, number | null>();

function lruGet(key: string): number | null | undefined {
    if (!tokenIdCache.has(key)) return undefined;
    const val = tokenIdCache.get(key)!;
    tokenIdCache.delete(key);
    tokenIdCache.set(key, val);
    return val;
}

function lruSet(key: string, val: number | null): void {
    if (tokenIdCache.has(key)) tokenIdCache.delete(key);
    tokenIdCache.set(key, val);
    if (tokenIdCache.size > TOKEN_CACHE_MAX) {
        const oldest = tokenIdCache.keys().next().value;
        if (oldest !== undefined) tokenIdCache.delete(oldest);
    }
}

export function clearTokenBiasCache(): void {
    tokenIdCache.clear();
}

function joinUrl(base: string, path: string): string {
    const cleanBase = String(base).replace(/\/+$/, '');
    if (cleanBase.toLowerCase().endsWith(path.toLowerCase())) return cleanBase;
    return `${cleanBase}${path}`;
}

export function deriveTokenizeUrl(linuxUrl: string): string | null {
    const trimmed = String(linuxUrl || '').trim();
    if (!trimmed) return null;
    try {
        const u = new URL(trimmed);
        const strippedPath = u.pathname
            .replace(/\/(?:v1(?:\/chat\/completions)?|chat\/completions)\/?$/i, '')
            .replace(/\/+$/, '');
        return `${u.origin}${strippedPath}/tokenize`;
    } catch {
        return null;
    }
}

function sanitizeWireMessages(messages: PromptMessage[]): Array<{ role: string; content: string; name?: string }> {
    const out: Array<{ role: string; content: string; name?: string }> = [];
    for (const m of Array.isArray(messages) ? messages : []) {
        const content = typeof m.content === 'string' ? m.content : '';
        const item: { role: string; content: string; name?: string } = {
            role: m.role,
            content,
        };
        if (typeof m.name === 'string' && m.name) item.name = m.name;
        out.push(item);
    }
    return out;
}

/**
 * Folds any `role === 'system'` message at index > 0 for Linux `llama-server` targets
 * (e.g. Qwen4-35B-A3B whose Jinja template throws `raise_exception` if a system message
 * appears after index 0). Preserves index 0 system intact for KV prefix caching and keeps
 * tail `<gm_context>` at the tail of the latest user turn.
 */
export function foldLinuxMessages(
    messages: PromptMessage[],
): Array<{ role: string; content: string; name?: string }> {
    const raw = sanitizeWireMessages(messages);
    if (raw.length <= 1) return raw;

    const out: Array<{ role: string; content: string; name?: string }> = [];
    let idx = 0;

    // Keep leading system block at index 0 (merging consecutive leading system messages)
    if (raw[0].role === 'system') {
        const leadingParts: string[] = [];
        while (idx < raw.length && raw[idx].role === 'system') {
            if (raw[idx].content) leadingParts.push(raw[idx].content);
            idx += 1;
        }
        out.push({ role: 'system', content: leadingParts.join('\n\n') });
    }

    let pendingPrefix: string[] = [];
    for (; idx < raw.length; idx++) {
        const m = raw[idx];
        if (m.role !== 'system') {
            if (pendingPrefix.length > 0 && m.role === 'user') {
                const combined = [...pendingPrefix, m.content].filter(Boolean).join('\n\n');
                pendingPrefix = [];
                out.push({ ...m, content: combined });
            } else {
                if (pendingPrefix.length > 0) {
                    out.push({ role: 'user', content: pendingPrefix.join('\n\n') });
                    pendingPrefix = [];
                }
                out.push({ ...m });
            }
            continue;
        }

        // System message at index > 0:
        // 1. Append to immediately preceding user message (keeps tail <gm_context> at the tail)
        const prev = out[out.length - 1];
        if (prev && prev.role === 'user') {
            prev.content = [prev.content, m.content].filter(Boolean).join('\n\n');
            continue;
        }

        // 2. Otherwise, if a user message follows immediately after any consecutive system messages, prepend to it
        let look = idx + 1;
        while (look < raw.length && raw[look].role === 'system') look += 1;
        if (look < raw.length && raw[look].role === 'user') {
            if (m.content) pendingPrefix.push(m.content);
            continue;
        }

        // 3. Fallback (e.g. after trailing assistant turn in continue mode): convert to user role
        out.push({ role: 'user', content: m.content });
    }

    if (pendingPrefix.length > 0) {
        out.push({ role: 'user', content: pendingPrefix.join('\n\n') });
    }

    return out;
}

/**
 * Strictly sanitizes a request payload for NanoGPT Subscription endpoints.
 * Keeps ONLY standard OpenAI fields; strips `_maestro`, `llama.cpp` samplers,
 * `cache_prompt`, `logit_bias`, and any PAYG `cache_control` fields.
 */
export function sanitizeNanoGptBody(rawBody: Record<string, unknown>): Record<string, unknown> {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawBody)) {
        if (v === undefined) continue;
        if (!NANOGPT_ALLOWED_FIELDS.has(k)) continue;
        if (k === 'messages' && Array.isArray(v)) {
            clean.messages = v.map((msg) => {
                if (!msg || typeof msg !== 'object') return msg;
                const rec = msg as Record<string, unknown>;
                const next: Record<string, unknown> = {
                    role: rec.role,
                    content: typeof rec.content === 'string'
                        ? rec.content
                        : Array.isArray(rec.content)
                            ? rec.content.map((part) => {
                                if (!part || typeof part !== 'object') return part;
                                const { cache_control: _cc, ...rest } = part as Record<string, unknown>;
                                return rest;
                            })
                            : '',
                };
                if (typeof rec.name === 'string' && rec.name) next.name = rec.name;
                return next;
            });
            continue;
        }
        clean[k] = v;
    }
    return clean;
}

function applyParams(
    params: LlmRequest['params'] | undefined,
    table: LlmParamTable,
    body: Record<string, unknown>,
    translateParams?: ServerContext['llm']['kit']['translateParams'],
): void {
    if (!params) return;
    if (translateParams) {
        translateParams(params, table, body);
        return;
    }
    for (const [key, target] of Object.entries(table)) {
        const val = (params as Record<string, unknown>)[key];
        if (val === undefined) continue;
        if (typeof target === 'function') target(val, body);
        else body[target] = val;
    }
}

export function buildNanoGptBody(
    profile: LlmProfile,
    req: LlmRequest,
    stream: boolean,
    translateParams?: ServerContext['llm']['kit']['translateParams'],
): Record<string, unknown> {
    const body: Record<string, unknown> = {
        model: req.model || profile.model || undefined,
        messages: sanitizeWireMessages(req.messages),
        stream,
    };
    applyParams(req.params, NANOGPT_PARAM_TABLE, body, translateParams);
    return sanitizeNanoGptBody(body);
}

/**
 * Resolves single-token BPE IDs for soft-banned words via `POST <linuxOrigin>/tokenize`
 * with an in-memory LRU cache. Degrades gracefully to `{}` on failure/timeout.
 */
export async function resolveTokenBiasMap(
    linuxUrl: string,
    words: readonly string[],
    biasValue: number,
    signal?: AbortSignal,
    fetchImpl: typeof fetch = fetch,
    apiKey?: string,
): Promise<Record<string, number>> {
    if (!Number.isFinite(biasValue) || biasValue === 0) return {};
    const tokenizeUrl = deriveTokenizeUrl(linuxUrl);
    if (!tokenizeUrl) return {};

    const uniqueWords: string[] = [];
    const seen = new Set<string>();
    for (const raw of words) {
        const w = String(raw || '').trim();
        if (!w || w.length < 2) continue;
        // Skip multi-word phrases for single-token logit bias (DRY handles phrases)
        if (/\s/.test(w)) continue;
        const key = w.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        uniqueWords.push(w);
        if (uniqueWords.length >= MAX_BIAS_WORDS) break;
    }
    if (!uniqueWords.length) return {};

    // Check both bare token and leading-space token (standard BPE boundary)
    const variants: string[] = [];
    for (const w of uniqueWords) {
        variants.push(w);
        variants.push(` ${w}`);
    }

    const biasMap: Record<string, number> = {};
    const misses: string[] = [];

    for (const variant of variants) {
        const cacheKey = `${tokenizeUrl}\0${variant}`;
        const cached = lruGet(cacheKey);
        if (cached !== undefined) {
            if (cached !== null) biasMap[String(cached)] = biasValue;
        } else {
            misses.push(variant);
        }
    }

    if (!misses.length || signal?.aborted) return biasMap;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TOKENIZE_TIMEOUT_MS);
    const onOuterAbort = () => controller.abort();
    signal?.addEventListener('abort', onOuterAbort, { once: true });

    try {
        // Probe the first miss so an unreachable/unsupported /tokenize fails fast in 1 RTT
        const probeVariant = misses[0];
        const authHeaders = localAuthHeaders(apiKey);
        const probeResp = await fetchImpl(tokenizeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({ content: probeVariant, add_special: false, with_pieces: false }),
            signal: controller.signal,
        });
        if (!probeResp.ok) return biasMap;

        const recordTokens = (variant: string, data: unknown): void => {
            const tokens = (data as { tokens?: unknown } | null)?.tokens;
            if (!Array.isArray(tokens)) return;
            const singleId = tokens.length === 1 && Number.isInteger(tokens[0]) ? (tokens[0] as number) : null;
            lruSet(`${tokenizeUrl}\0${variant}`, singleId);
            if (singleId !== null) biasMap[String(singleId)] = biasValue;
        };

        recordTokens(probeVariant, await probeResp.json().catch(() => null));

        const rest = misses.slice(1);
        if (rest.length > 0 && !controller.signal.aborted) {
            await Promise.allSettled(
                rest.map(async (variant) => {
                    const resp = await fetchImpl(tokenizeUrl, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', ...authHeaders },
                        body: JSON.stringify({ content: variant, add_special: false, with_pieces: false }),
                        signal: controller.signal,
                    });
                    if (!resp.ok) return;
                    recordTokens(variant, await resp.json().catch(() => null));
                }),
            );
        }
    } catch {
        // Graceful degradation: never fail a generation because /tokenize was unreachable
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onOuterAbort);
    }

    return biasMap;
}

/**
 * Builds the request body for local `llama-server` with full anti-slop samplers,
 * `cache_prompt: true`, and optional resolved `logit_bias`.
 */
export function buildLinuxBody(
    req: LlmRequest,
    meta: MaestroRequestMeta | undefined,
    profile: LlmProfile,
    stream: boolean,
    logitBias?: Record<string, number>,
    translateParams?: ServerContext['llm']['kit']['translateParams'],
): Record<string, unknown> {
    const model = meta?.linuxModel?.trim() || req.model || profile.model || 'local';
    const body: Record<string, unknown> = {
        model,
        messages: foldLinuxMessages(req.messages),
        stream,
        cache_prompt: true,
    };
    applyParams(req.params, LINUX_PARAM_TABLE, body, translateParams);

    const s = meta?.localSamplers;
    if (s) {
        if (Number.isFinite(s.min_p) && s.min_p > 0) body.min_p = s.min_p;
        if (Number.isFinite(s.dry_multiplier) && s.dry_multiplier > 0) {
            body.dry_multiplier = s.dry_multiplier;
            body.dry_base = s.dry_base;
            body.dry_allowed_length = s.dry_allowed_length;
            body.dry_penalty_last_n = s.dry_penalty_last_n || DRY_PENALTY_LAST_N;
        }
        if (Number.isFinite(s.xtc_probability) && s.xtc_probability > 0) {
            body.xtc_probability = s.xtc_probability;
            body.xtc_threshold = s.xtc_threshold;
        }
        if (Number.isFinite(s.top_nsigma) && s.top_nsigma > 0) {
            body.top_nsigma = s.top_nsigma;
        }
        if (Number.isFinite(s.adaptive_target) && s.adaptive_target > 0) {
            body.adaptive_target = s.adaptive_target;
        }
    }

    if (logitBias && Object.keys(logitBias).length > 0) {
        body.logit_bias = logitBias;
    }

    return body;
}

/**
 * Extracts post-`<think>...</think>` visible text from a streaming or complete raw content string.
 * Handles leading whitespace, split opening `<think>` tags, and unclosed thinking blocks.
 */
export function extractPostThinkVisible(raw: string): {
    visible: string;
    inThink: boolean;
    partialTag: boolean;
} {
    const trimmed = raw.trimStart();
    if (!trimmed) return { visible: '', inThink: false, partialTag: false };

    const lower = trimmed.toLowerCase();
    const openTag = '<think>';
    const closeTag = '</think>';

    if (lower.length < openTag.length && openTag.startsWith(lower)) {
        return { visible: '', inThink: false, partialTag: true };
    }

    if (lower.startsWith(openTag)) {
        const closeIdx = lower.indexOf(closeTag, openTag.length);
        if (closeIdx === -1) {
            return { visible: '', inThink: true, partialTag: false };
        }
        const after = trimmed.slice(closeIdx + closeTag.length);
        return { visible: after, inThink: false, partialTag: false };
    }

    return { visible: raw, inThink: false, partialTag: false };
}

/**
 * Pure, testable `<think>`-aware early-stream refusal catcher.
 * Buffers ALL `{ reasoning }` events and inline `<think>...</think>` chunks (up to `maxBufferBytes`)
 * until at least `visibleCharsThreshold` post-think visible characters (or stream end) arrive.
 * - If refusal is detected: discards the entire buffer cleanly (zero leakage!) and streams `onRefusal`.
 * - If clean (or buffer cap hit): flushes buffered events in original order and passes through remaining chunks.
 */
export async function* streamWithRefusalGuard(
    primaryStream: AsyncIterable<LlmStreamEvent>,
    opts: RefusalGuardOptions,
): AsyncGenerator<LlmStreamEvent> {
    if (!opts.refusalCatchEnabled) {
        yield* primaryStream;
        return;
    }

    const maxBytes = opts.maxBufferBytes ?? REFUSAL_BUFFER_MAX_BYTES;
    const minVisible = opts.visibleCharsThreshold ?? REFUSAL_BUFFER_VISIBLE_CHARS;

    const buffer: LlmStreamEvent[] = [];
    let bufferedBytes = 0;
    let rawTextSoFar = '';
    let decided = false;

    const iter = primaryStream[Symbol.asyncIterator]();
    try {
        while (true) {
            const step = await iter.next();
            if (step.done) break;
            const ev = step.value;

            if (decided) {
                yield ev;
                continue;
            }

            if (ev.done) {
                const { visible } = extractPostThinkVisible(rawTextSoFar);
                if (isLikelyRefusal(visible)) {
                    buffer.length = 0;
                    yield* opts.onRefusal(visible);
                    return;
                }
                decided = true;
                for (const buffered of buffer) yield buffered;
                buffer.length = 0;
                yield ev;
                return;
            }

            buffer.push(ev);
            const chunkStr = ev.reasoning ?? ev.text ?? '';
            bufferedBytes += utf8ByteLength(chunkStr);
            if (typeof ev.text === 'string') rawTextSoFar += ev.text;

            const { visible, inThink, partialTag } = extractPostThinkVisible(rawTextSoFar);

            if (!inThink && !partialTag && isLikelyRefusal(visible)) {
                // Close primary iterator early and discard all buffered reasoning/text
                buffer.length = 0;
                if (typeof iter.return === 'function') {
                    await iter.return(undefined).catch(() => {});
                }
                yield* opts.onRefusal(visible);
                return;
            }

            const visibleLen = visible.trimStart().length;
            if ((!inThink && !partialTag && visibleLen >= minVisible) || bufferedBytes >= maxBytes) {
                decided = true;
                for (const buffered of buffer) yield buffered;
                buffer.length = 0;
            }
        }

        // Fallback flush if primary ended without a `done` event
        if (!decided && buffer.length > 0) {
            const { visible } = extractPostThinkVisible(rawTextSoFar);
            if (isLikelyRefusal(visible)) {
                buffer.length = 0;
                yield* opts.onRefusal(visible);
                return;
            }
            for (const buffered of buffer) yield buffered;
            buffer.length = 0;
        }
    } finally {
        if (!decided && typeof iter.return === 'function') {
            await iter.return(undefined).catch(() => {});
        }
    }
}

function contentOfChoice(choice: Record<string, unknown>): string {
    const message = choice.message as Record<string, unknown> | undefined;
    let content = message?.content;
    if (Array.isArray(content)) {
        content = content
            .filter((b): b is { type: string; text: string } => !!b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
            .map((b) => b.text)
            .join('');
    }
    if (typeof content !== 'string') content = typeof choice.text === 'string' ? choice.text : '';
    return content as string;
}

export function registerMaestroAdapter(ctx: ServerContext, deps: AdapterDeps): MaestroAdapterHandle {
    const { LlmError, classifyUpstream, boundedErrorText, networkError, readJsonBody, parseSse, translateParams } = ctx.llm.kit;
    const lastRoutes = new Map<string, RouteInfo>();

    const setLastRoute = (chatId: string, info: RouteInfo): void => {
        if (!chatId) return;
        if (lastRoutes.has(chatId)) lastRoutes.delete(chatId);
        lastRoutes.set(chatId, info);
        if (lastRoutes.size > MAX_LAST_ROUTES) {
            const oldest = lastRoutes.keys().next().value;
            if (oldest !== undefined) lastRoutes.delete(oldest);
        }
    };

    const getLastRoute = (chatId: string): RouteInfo | null => lastRoutes.get(chatId) ?? null;

    const baseOf = (profile: LlmProfile): string =>
        String(profile.base_url || NANOGPT_SUBSCRIPTION_URL).replace(/\/+$/, '');

    const nanoHeaders = (profile: LlmProfile): Record<string, string> => ({
        'Content-Type': 'application/json',
        ...(profile.api_key ? { Authorization: `Bearer ${profile.api_key}` } : {}),
    });

    const linuxHeaders = (apiKey?: string): Record<string, string> => ({
        'Content-Type': 'application/json',
        ...localAuthHeaders(apiKey),
    });

    const shouldFailoverError = (err: unknown, signal: AbortSignal): boolean => {
        if (signal.aborted) return false;
        if ((err as { name?: string } | null)?.name === 'AbortError') return false;
        if (err instanceof LlmError) {
            if (
                err.kind === 'rate_limit' ||
                err.kind === 'quota' ||
                err.kind === 'network' ||
                err.kind === 'timeout' ||
                err.kind === 'upstream'
            ) {
                return true;
            }
            if (err.status !== null && (err.status === 429 || err.status >= 500)) return true;
        }
        return false;
    };

    const reasonFromError = (err: unknown): string => {
        if (err instanceof LlmError) {
            if (err.status === 429 || err.kind === 'rate_limit') return 'http-429';
            if (err.status !== null && err.status >= 500) return `http-${err.status}`;
            return err.kind;
        }
        return 'upstream-error';
    };

    async function doFetch(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
        let resp: Response;
        try {
            resp = await fetch(url, { ...init, signal });
        } catch (err) {
            if ((err as { name?: string } | null)?.name === 'AbortError') throw err;
            throw networkError(err);
        }
        if (!resp.ok) throw classifyUpstream(resp, await boundedErrorText(resp));
        return resp;
    }

    async function buildLinuxPayloadWithBias(
        profile: LlmProfile,
        req: MaestroLlmRequest,
        stream: boolean,
        signal: AbortSignal,
    ): Promise<Record<string, unknown>> {
        const meta = req._maestro;
        let logitBias: Record<string, number> | undefined;
        if (meta && meta.linuxUrl && meta.localSamplers.soft_logit_bias !== 0) {
            const words = [...meta.staticBans, ...meta.dynamicBans];
            if (words.length > 0) {
                logitBias = await resolveTokenBiasMap(
                    meta.linuxUrl,
                    words,
                    meta.localSamplers.soft_logit_bias,
                    signal,
                    fetch,
                    meta.linuxApiKey,
                );
            }
        }
        return buildLinuxBody(req, meta, profile, stream, logitBias, translateParams);
    }

    async function callOaiChat(
        url: string,
        headers: Record<string, string>,
        body: Record<string, unknown>,
        signal: AbortSignal,
    ): Promise<LlmReply> {
        const resp = await doFetch(
            joinUrl(url, '/chat/completions'),
            { method: 'POST', headers, body: JSON.stringify(body) },
            signal,
        );
        const data = (await readJsonBody(resp, signal)) as Record<string, unknown> | null;
        if (data?.error) {
            const errObj = data.error as { message?: string } | string;
            const msg = typeof errObj === 'string' ? errObj : errObj.message || JSON.stringify(errObj);
            throw new LlmError('upstream', String(msg).slice(0, 500), { status: resp.status });
        }
        const choices = Array.isArray(data?.choices) ? data.choices : null;
        const choice = choices?.[0] as Record<string, unknown> | undefined;
        if (!choice) throw new LlmError('upstream', 'unrecognized response shape');
        const content = contentOfChoice(choice);
        const msgObj = choice.message as Record<string, unknown> | undefined;
        const reasoning = msgObj?.reasoning_content ?? msgObj?.reasoning;
        const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : null;
        const usage = data?.usage && typeof data.usage === 'object' ? (data.usage as LlmReply['usage']) : undefined;
        return {
            content,
            ...(typeof reasoning === 'string' && reasoning ? { reasoning } : {}),
            finishReason,
            ...(usage ? { usage } : {}),
        };
    }

    async function* callOaiStream(
        url: string,
        headers: Record<string, string>,
        body: Record<string, unknown>,
        signal: AbortSignal,
    ): AsyncGenerator<LlmStreamEvent> {
        const resp = await doFetch(
            joinUrl(url, '/chat/completions'),
            { method: 'POST', headers, body: JSON.stringify(body) },
            signal,
        );
        if (!resp.body) throw new LlmError('upstream', 'empty response stream');

        let finishReason: string | null = null;
        let usage: LlmReply['usage'] | undefined;
        let ended = false;
        let read = false;

        for await (const frame of parseSse(resp.body, signal)) {
            if (frame.data === '[DONE]') {
                ended = true;
                break;
            }
            let data: Record<string, unknown>;
            try {
                data = JSON.parse(frame.data) as Record<string, unknown>;
            } catch {
                continue;
            }
            read = true;
            if (data?.error) {
                const errObj = data.error as { message?: string } | string;
                const msg = typeof errObj === 'string' ? errObj : errObj.message || JSON.stringify(errObj);
                throw new LlmError('upstream', String(msg).slice(0, 500));
            }
            const choices = Array.isArray(data?.choices) ? data.choices : null;
            const choice = choices?.[0] as Record<string, unknown> | undefined;
            const delta = choice?.delta as Record<string, unknown> | undefined;
            if (typeof delta?.content === 'string' && delta.content) {
                yield { text: delta.content };
            }
            const reasoning = delta?.reasoning_content ?? delta?.reasoning;
            if (typeof reasoning === 'string' && reasoning) {
                yield { reasoning };
            }
            if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
                finishReason = choice.finish_reason;
            }
            if (data?.usage && typeof data.usage === 'object') {
                usage = data.usage as LlmReply['usage'];
            }
        }

        if (!ended && !finishReason && !read) {
            throw new LlmError('upstream', 'unrecognized response shape');
        }
        if (!ended && !finishReason) {
            throw new LlmError('network', 'the reply stream ended before the endpoint finished the reply', {
                retryable: true,
            });
        }
        yield { done: { finishReason, ...(usage ? { usage } : {}) } };
    }

    // Attach non-wire `_maestro` routing metadata on chat requests targeting our adapter
    ctx.hooks.add('llm.request', (req, facts) => {
        if (facts.profileKind !== ADAPTER_KIND || facts.purpose !== 'chat') return req;
        const settings = deps.getSettings(facts.db);
        const chatId = facts.chatId || '';
        const localMode = chatId ? deps.getLocalMode(facts.db, chatId) : false;
        const linuxUrl = String(settings.linuxUrl || '').trim();
        const route: 'nanogpt' | 'linux' =
            settings.enableRouting && localMode && linuxUrl ? 'linux' : 'nanogpt';
        const dynamicBans = settings.enableSlopAuditor && chatId ? deps.getDynamicBans(facts.db, chatId) : [];

        const meta: MaestroRequestMeta = {
            route,
            chatId,
            linuxUrl,
            linuxModel: String(settings.linuxModel || '').trim(),
            linuxApiKey: String(settings.linuxApiKey || '').trim(),
            localSamplers: {
                min_p: settings.localMinP,
                dry_multiplier: settings.localDryMultiplier,
                dry_base: settings.localDryBase,
                dry_allowed_length: settings.localDryAllowedLength,
                dry_penalty_last_n: DRY_PENALTY_LAST_N,
                xtc_probability: settings.localXtcProbability,
                xtc_threshold: settings.localXtcThreshold,
                top_nsigma: settings.localTopNSigma,
                adaptive_target: settings.localAdaptiveTarget,
                soft_logit_bias: settings.localSoftLogitBias,
            },
            dynamicBans,
            staticBans: settings.enableSlopAuditor ? [...DEFAULT_SOFT_LOGIT_BIAS_WORDS] : [],
            failoverEnabled: settings.enableRouting && settings.autoFailover && Boolean(linuxUrl),
            refusalCatchEnabled: settings.enableRouting && settings.refusalCatch && Boolean(linuxUrl),
        };

        return { ...req, _maestro: meta } as LlmRequest;
    });

    ctx.llm.registerAdapter({
        kind: ADAPTER_KIND,
        displayName: ADAPTER_DISPLAY_NAME,
        defaultBaseUrl: NANOGPT_SUBSCRIPTION_URL,
        requiresBaseUrl: false,
        capabilities: { streaming: true, json: true, reasoning: true, vision: false },
        paramTable: NANOGPT_PARAM_TABLE,

        async chat(profile, rawReq, signal) {
            const req = rawReq as MaestroLlmRequest;
            const meta = req._maestro;
            const chatId = meta?.chatId || '';

            if (meta?.route === 'linux' && meta.linuxUrl) {
                const body = await buildLinuxPayloadWithBias(profile, req, false, signal);
                const model = String(body.model || 'local');
                setLastRoute(chatId, { route: 'linux', reason: 'local-mode', model, timestamp: Date.now() });
                return callOaiChat(meta.linuxUrl, linuxHeaders(meta.linuxApiKey), body, signal);
            }

            const nanoBody = buildNanoGptBody(profile, req, false, translateParams);
            const nanoModel = String(nanoBody.model || '');

            try {
                const reply = await callOaiChat(baseOf(profile), nanoHeaders(profile), nanoBody, signal);
                if (meta?.refusalCatchEnabled && meta.linuxUrl && !signal.aborted) {
                    const { visible } = extractPostThinkVisible(reply.content);
                    if (isLikelyRefusal(visible)) {
                        const linuxBody = await buildLinuxPayloadWithBias(profile, req, false, signal);
                        setLastRoute(chatId, {
                            route: 'linux-failover',
                            reason: 'refusal',
                            model: String(linuxBody.model || 'local'),
                            timestamp: Date.now(),
                        });
                        return callOaiChat(meta.linuxUrl, linuxHeaders(meta.linuxApiKey), linuxBody, signal);
                    }
                }
                setLastRoute(chatId, { route: 'nanogpt', reason: 'primary', model: nanoModel, timestamp: Date.now() });
                return reply;
            } catch (err) {
                if (meta?.failoverEnabled && meta.linuxUrl && shouldFailoverError(err, signal)) {
                    const linuxBody = await buildLinuxPayloadWithBias(profile, req, false, signal);
                    setLastRoute(chatId, {
                        route: 'linux-failover',
                        reason: reasonFromError(err),
                        model: String(linuxBody.model || 'local'),
                        timestamp: Date.now(),
                    });
                    return callOaiChat(meta.linuxUrl, linuxHeaders(meta.linuxApiKey), linuxBody, signal);
                }
                throw err;
            }
        },

        async *chatStream(profile, rawReq, signal) {
            const req = rawReq as MaestroLlmRequest;
            const meta = req._maestro;
            const chatId = meta?.chatId || '';

            // Direct Local Mode (Scène Locale)
            if (meta?.route === 'linux' && meta.linuxUrl) {
                const body = await buildLinuxPayloadWithBias(profile, req, true, signal);
                const model = String(body.model || 'local');
                setLastRoute(chatId, { route: 'linux', reason: 'local-mode', model, timestamp: Date.now() });
                yield* callOaiStream(meta.linuxUrl, linuxHeaders(meta.linuxApiKey), body, signal);
                return;
            }

            const nanoBody = buildNanoGptBody(profile, req, true, translateParams);
            const nanoModel = String(nanoBody.model || '');
            const canFailover = Boolean(meta?.failoverEnabled && meta.linuxUrl);
            const canCatchRefusal = Boolean(meta?.refusalCatchEnabled && meta.linuxUrl);

            // Linked abort controller so we can cleanly cancel NanoGPT on refusal without aborting the outer user signal
            const nanoCtrl = new AbortController();
            const onOuterAbort = () => nanoCtrl.abort();
            if (signal.aborted) nanoCtrl.abort();
            else signal.addEventListener('abort', onOuterAbort, { once: true });

            let yieldedToCaller = false;
            let failedOverToLinux = false;

            const streamLinuxFallback = async function* (reason: string): AsyncGenerator<LlmStreamEvent> {
                failedOverToLinux = true;
                nanoCtrl.abort();
                const linuxBody = await buildLinuxPayloadWithBias(profile, req, true, signal);
                setLastRoute(chatId, {
                    route: 'linux-failover',
                    reason,
                    model: String(linuxBody.model || 'local'),
                    timestamp: Date.now(),
                });
                yield* callOaiStream(meta!.linuxUrl, linuxHeaders(meta!.linuxApiKey), linuxBody, signal);
            };

            try {
                const primary = callOaiStream(baseOf(profile), nanoHeaders(profile), nanoBody, nanoCtrl.signal);
                const guarded = streamWithRefusalGuard(primary, {
                    refusalCatchEnabled: canCatchRefusal,
                    maxBufferBytes: REFUSAL_BUFFER_MAX_BYTES,
                    visibleCharsThreshold: REFUSAL_BUFFER_VISIBLE_CHARS,
                    onRefusal: () => streamLinuxFallback('refusal'),
                });

                for await (const ev of guarded) {
                    if (!yieldedToCaller && !failedOverToLinux) {
                        setLastRoute(chatId, {
                            route: 'nanogpt',
                            reason: 'primary',
                            model: nanoModel,
                            timestamp: Date.now(),
                        });
                    }
                    yieldedToCaller = true;
                    yield ev;
                }
            } catch (err) {
                if (!yieldedToCaller && !failedOverToLinux && canFailover && shouldFailoverError(err, signal)) {
                    yield* streamLinuxFallback(reasonFromError(err));
                    return;
                }
                throw err;
            } finally {
                signal.removeEventListener('abort', onOuterAbort);
            }
        },

        async listModels(profile, signal) {
            const resp = await doFetch(
                joinUrl(baseOf(profile), '/models'),
                { method: 'GET', headers: nanoHeaders(profile) },
                signal,
            );
            const data = (await readJsonBody(resp, signal)) as { data?: unknown[] } | unknown[] | null;
            const rows = Array.isArray((data as { data?: unknown[] } | null)?.data)
                ? ((data as { data: unknown[] }).data)
                : Array.isArray(data)
                    ? data
                    : null;
            if (!rows) throw new LlmError('upstream', 'unrecognized response shape');
            return rows
                .map((row) => {
                    const m = row as Record<string, unknown>;
                    const id = String(m?.id ?? m?.name ?? '');
                    const ctxLen = Number(m?.context_length ?? m?.max_input_tokens);
                    return {
                        id,
                        ...(Number.isFinite(ctxLen) && ctxLen > 0 ? { contextLength: ctxLen } : {}),
                    };
                })
                .filter((m) => m.id)
                .sort((a, b) => a.id.localeCompare(b.id));
        },
    });

    return { getLastRoute, setLastRoute };
}
