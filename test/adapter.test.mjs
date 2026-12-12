import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './_load-ts.mjs';

const adapter = await loadTs('src/server/adapter.ts');
const {
    sanitizeNanoGptBody,
    buildNanoGptBody,
    buildLinuxBody,
    foldLinuxMessages,
    resolveTokenBiasMap,
    clearTokenBiasCache,
    deriveTokenizeUrl,
    extractPostThinkVisible,
    streamWithRefusalGuard,
} = adapter;

async function* fromEvents(events) {
    for (const ev of events) {
        yield ev;
    }
}

async function collect(iter) {
    const out = [];
    for await (const ev of iter) out.push(ev);
    return out;
}

describe('adapter: NanoGPT sanitization', () => {
    it('strictly strips _maestro, llama.cpp samplers, cache_prompt, logit_bias, and cache_control', () => {
        const raw = {
            model: 'deepseek/deepseek-chat',
            stream: true,
            temperature: 0.85,
            top_p: 0.92,
            max_tokens: 1024,
            stop: ['###'],
            presence_penalty: 0.1,
            frequency_penalty: 0.2,
            seed: 42,
            reasoning_effort: 'medium',
            // Forbidden / llama.cpp-only / PAYG fields:
            _maestro: { route: 'nanogpt', chatId: 'c1' },
            dry_multiplier: 0.8,
            dry_base: 1.75,
            dry_allowed_length: 2,
            dry_penalty_last_n: 1536,
            xtc_probability: 0.2,
            xtc_threshold: 0.1,
            top_nsigma: 1.5,
            min_p: 0.05,
            adaptive_target: 0.65,
            adaptive_decay: 0.9,
            cache_prompt: true,
            cache_control: { type: 'ephemeral' },
            logit_bias: { '1234': -2.5 },
            messages: [
                {
                    role: 'system',
                    content: [
                        { type: 'text', text: 'System prompt', cache_control: { type: 'ephemeral' } },
                    ],
                },
                { role: 'user', content: 'Bonjour !', name: 'Alice' },
            ],
        };

        const clean = sanitizeNanoGptBody(raw);

        // Kept standard fields
        assert.equal(clean.model, 'deepseek/deepseek-chat');
        assert.equal(clean.stream, true);
        assert.equal(clean.temperature, 0.85);
        assert.equal(clean.top_p, 0.92);
        assert.equal(clean.max_tokens, 1024);
        assert.deepEqual(clean.stop, ['###']);
        assert.equal(clean.presence_penalty, 0.1);
        assert.equal(clean.frequency_penalty, 0.2);
        assert.equal(clean.seed, 42);
        assert.equal(clean.reasoning_effort, 'medium');

        // Stripped fields
        for (const forbidden of [
            '_maestro',
            'dry_multiplier',
            'dry_base',
            'dry_allowed_length',
            'dry_penalty_last_n',
            'xtc_probability',
            'xtc_threshold',
            'top_nsigma',
            'min_p',
            'adaptive_target',
            'adaptive_decay',
            'cache_prompt',
            'cache_control',
            'logit_bias',
        ]) {
            assert.equal(forbidden in clean, false, `Expected "${forbidden}" to be stripped`);
        }

        // Nested cache_control stripped from array content parts
        assert.equal('cache_control' in clean.messages[0].content[0], false);
        assert.equal(clean.messages[0].content[0].text, 'System prompt');
        assert.equal(clean.messages[1].name, 'Alice');
    });

    it('buildNanoGptBody produces a clean payload without _maestro or llama.cpp keys', () => {
        const profile = { kind: 'rp-maestro', base_url: 'https://api.nano-gpt.com/api/subscription/v1', api_key: 'k', model: 'glm-4' };
        const req = {
            messages: [{ role: 'user', content: 'Salut' }],
            params: { temperature: 0.9, topP: 0.95, maxTokens: 512, reasoning: { effort: 'low' } },
            _maestro: { route: 'nanogpt' },
        };
        const body = buildNanoGptBody(profile, req, true);
        assert.equal(body.model, 'glm-4');
        assert.equal(body.stream, true);
        assert.equal(body.reasoning_effort, 'low');
        assert.equal('_maestro' in body, false);
        assert.equal('cache_prompt' in body, false);
    });
});

describe('adapter: Linux llama-server body & /tokenize bias resolver', () => {
    beforeEach(() => {
        clearTokenBiasCache();
    });

    it('buildLinuxBody forwards full local anti-slop samplers, cache_prompt: true, and logit_bias', () => {
        const profile = { kind: 'rp-maestro', base_url: 'https://api.nano-gpt.com/api/subscription/v1', api_key: 'k', model: 'cloud-model' };
        const req = {
            messages: [{ role: 'user', content: 'Ouvre la porte.' }],
            params: { temperature: 0.8, topP: 0.95, topK: 40, maxTokens: 800 },
        };
        const meta = {
            route: 'linux',
            linuxUrl: 'http://127.0.0.1:8081/v1',
            linuxModel: 'qwen-35b-a3b',
            localSamplers: {
                min_p: 0.05,
                dry_multiplier: 0.8,
                dry_base: 1.75,
                dry_allowed_length: 2,
                dry_penalty_last_n: 1536,
                xtc_probability: 0.2,
                xtc_threshold: 0.1,
                top_nsigma: 1.5,
                adaptive_target: 0.65,
            },
            dynamicBans: ['murmura'],
            softLogitBias: -2.0,
            failoverEnabled: true,
            refusalCatchEnabled: true,
        };
        const bias = { '1042': -2.0, '2048': -2.0 };
        const body = buildLinuxBody(req, meta, profile, true, bias);

        assert.equal(body.model, 'qwen-35b-a3b');
        assert.equal(body.stream, true);
        assert.equal(body.cache_prompt, true);
        assert.equal(body.min_p, 0.05);
        assert.equal(body.dry_multiplier, 0.8);
        assert.equal(body.dry_base, 1.75);
        assert.equal(body.dry_allowed_length, 2);
        assert.equal(body.dry_penalty_last_n, 1536);
        assert.equal(body.xtc_probability, 0.2);
        assert.equal(body.xtc_threshold, 0.1);
        assert.equal(body.top_nsigma, 1.5);
        assert.equal(body.adaptive_target, 0.65);
        assert.deepEqual(body.logit_bias, bias);
    });

    it('buildLinuxBody & foldLinuxMessages keep index-0 system intact and fold any index > 0 system (tail <gm_context>) so Qwen4 Jinja never crashes', () => {
        const profile = { kind: 'rp-maestro', base_url: 'https://api.nano-gpt.com/api/subscription/v1', api_key: 'k', model: 'cloud' };
        const messages = [
            { role: 'system', content: 'Core system prompt.' },
            { role: 'system', content: '<style_anchors>Anchor</style_anchors>' },
            { role: 'user', content: 'I check the lock.' },
            { role: 'assistant', content: 'It clicks open.' },
            { role: 'user', content: 'I step inside.' },
            { role: 'system', content: '<gm_context>Location: Warehouse</gm_context>' },
        ];

        const linuxBody = buildLinuxBody({ messages, params: {} }, undefined, profile, true);
        // Index 0 is system (merging consecutive leading system blocks)
        assert.equal(linuxBody.messages[0].role, 'system');
        assert.ok(linuxBody.messages[0].content.includes('Core system prompt.'));
        assert.ok(linuxBody.messages[0].content.includes('<style_anchors>'));
        // ZERO system messages at index > 0
        for (let i = 1; i < linuxBody.messages.length; i++) {
            assert.notEqual(linuxBody.messages[i].role, 'system', `Found forbidden system role at index ${i}`);
        }
        // Tail <gm_context> folded into the trailing user turn (preserving KV cache stability)
        const lastMsg = linuxBody.messages.at(-1);
        assert.equal(lastMsg.role, 'user');
        assert.ok(lastMsg.content.includes('I step inside.'));
        assert.ok(lastMsg.content.includes('<gm_context>Location: Warehouse</gm_context>'));

        // Edge case: trailing system after an assistant turn (continue mode) converts to role: 'user'
        const foldedContinue = foldLinuxMessages([
            { role: 'system', content: 'Sys' },
            { role: 'user', content: 'Hi' },
            { role: 'assistant', content: 'Hello' },
            { role: 'system', content: '<gm_context>Tail</gm_context>' },
        ]);
        assert.equal(foldedContinue.at(-1).role, 'user');
        assert.equal(foldedContinue.at(-1).content, '<gm_context>Tail</gm_context>');

        // NanoGPT body keeps tail system untouched
        const nanoBody = buildNanoGptBody(profile, { messages, params: {} }, true);
        assert.equal(nanoBody.messages.at(-1).role, 'system');
    });

    it('deriveTokenizeUrl strips /v1 suffix to target llama-server /tokenize', () => {
        assert.equal(deriveTokenizeUrl('http://127.0.0.1:8081/v1'), 'http://127.0.0.1:8081/tokenize');
        assert.equal(deriveTokenizeUrl('http://127.0.0.1:8081/v1/chat/completions'), 'http://127.0.0.1:8081/tokenize');
        assert.equal(deriveTokenizeUrl(''), null);
    });

    it('resolveTokenBiasMap resolves single-token IDs, skips multi-token/phrases, caches hits, and degrades on error', async () => {
        let fetchCalls = 0;
        const mockTokens = {
            ozone: [501],
            ' ozone': [502],
            smirk: [601, 602], // multi-token -> skipped
            ' smirk': [603],
        };
        const mockFetch = async (url, init) => {
            fetchCalls++;
            assert.equal(url, 'http://127.0.0.1:8081/tokenize');
            const parsed = JSON.parse(init.body);
            return {
                ok: true,
                json: async () => ({ tokens: mockTokens[parsed.content] ?? [999, 1000] }),
            };
        };

        const first = await resolveTokenBiasMap(
            'http://127.0.0.1:8081/v1',
            ['ozone', 'smirk', 'multi word phrase'],
            -2.5,
            undefined,
            mockFetch,
        );
        assert.deepEqual(first, { '501': -2.5, '502': -2.5, '603': -2.5 });
        assert.equal(fetchCalls, 4); // 2 single words x (bare + leading space)

        // Second call must be 100% served from LRU cache (0 network calls)
        const callsBefore = fetchCalls;
        const second = await resolveTokenBiasMap(
            'http://127.0.0.1:8081/v1',
            ['ozone', 'smirk'],
            -1.75,
            undefined,
            mockFetch,
        );
        assert.equal(fetchCalls, callsBefore);
        assert.deepEqual(second, { '501': -1.75, '502': -1.75, '603': -1.75 });

        // Network failure degrades gracefully to {}
        clearTokenBiasCache();
        const failingFetch = async () => {
            throw new Error('ECONNREFUSED');
        };
        const degraded = await resolveTokenBiasMap(
            'http://127.0.0.1:8081/v1',
            ['ozone'],
            -2.0,
            undefined,
            failingFetch,
        );
        assert.deepEqual(degraded, {});
    });
});

describe('adapter: <think>-aware early-stream refusal catcher', () => {
    it('extractPostThinkVisible handles split opening tags, in-think, and post-think text', () => {
        assert.deepEqual(extractPostThinkVisible('<thi'), { visible: '', inThink: false, partialTag: true });
        assert.deepEqual(extractPostThinkVisible('<think>Internal reasoning'), { visible: '', inThink: true, partialTag: false });
        assert.deepEqual(extractPostThinkVisible('  <think>Plan</think>Hello'), { visible: 'Hello', inThink: false, partialTag: false });
    });

    it('buffers { reasoning } and catches post-reasoning EN refusal with ZERO leakage before switching to fallback', async () => {
        const primary = fromEvents([
            { reasoning: 'Checking policy guidelines...' },
            { reasoning: ' This violates policy.' },
            { text: "I'm sorry, I can't fulfill this request." },
            { done: { finishReason: 'stop' } },
        ]);

        let refusalSeen = null;
        const events = await collect(
            streamWithRefusalGuard(primary, {
                refusalCatchEnabled: true,
                onRefusal(text) {
                    refusalSeen = text;
                    return fromEvents([
                        { text: 'La pluie fouettait les carreaux de la taverne.' },
                        { done: { finishReason: 'stop' } },
                    ]);
                },
            }),
        );

        assert.ok(refusalSeen && refusalSeen.includes("can't fulfill"));
        // Zero reasoning or refusal leaked from primary
        assert.equal(events.some((e) => e.reasoning), false);
        assert.equal(events.some((e) => e.text?.includes("can't")), false);
        assert.equal(events[0].text, 'La pluie fouettait les carreaux de la taverne.');
        assert.deepEqual(events[1], { done: { finishReason: 'stop' } });
    });

    it('catches inline <think>...</think> followed by French refusal (even across split chunks) without leaking <think>', async () => {
        const longThink = 'Analyse interne '.repeat(30); // > 400 chars inside <think>
        const primary = fromEvents([
            { text: '<thi' },
            { text: `nk>${longThink}</think>\n` },
            { text: 'Je ne peux pas répondre à cette demande.' },
            { done: { finishReason: 'stop' } },
        ]);

        let triggered = false;
        const events = await collect(
            streamWithRefusalGuard(primary, {
                refusalCatchEnabled: true,
                visibleCharsThreshold: 120,
                onRefusal() {
                    triggered = true;
                    return fromEvents([
                        { text: 'fallback prose' },
                        { done: { finishReason: 'stop' } },
                    ]);
                },
            }),
        );

        assert.equal(triggered, true);
        assert.equal(events.map((e) => e.text || '').join(''), 'fallback prose');
    });

    it('flushes buffered { reasoning } + inline <think> + visible text in original order on clean non-refusal streams', async () => {
        const proseChunk1 = 'Le vieux port sentait le goudron humide, le sel froid et le tabac brun. ';
        const proseChunk2 = 'Personne ne s’attardait sur le quai à cette heure tardive de novembre, pas même les douaniers.';
        const proseChunk3 = ' Il poussa le battant vermoulu.';

        const primary = fromEvents([
            { reasoning: 'Scene pacing looks good.' },
            { text: '<think>Keep it grounded.</think>' },
            { text: proseChunk1 },
            { text: proseChunk2 },
            { text: proseChunk3 },
            { done: { finishReason: 'stop' } },
        ]);

        let fallbackCalled = false;
        const events = await collect(
            streamWithRefusalGuard(primary, {
                refusalCatchEnabled: true,
                visibleCharsThreshold: 120,
                onRefusal() {
                    fallbackCalled = true;
                    return fromEvents([{ text: 'SHOULD NOT RUN' }]);
                },
            }),
        );

        assert.equal(fallbackCalled, false);
        assert.equal(events[0].reasoning, 'Scene pacing looks good.');
        const fullText = events.map((e) => e.text || '').join('');
        assert.equal(fullText, `<think>Keep it grounded.</think>${proseChunk1}${proseChunk2}${proseChunk3}`);
        assert.deepEqual(events.at(-1), { done: { finishReason: 'stop' } });
    });

    it('passes stream straight through when refusalCatchEnabled is false', async () => {
        const primary = fromEvents([
            { text: "I'm sorry, I can't help." },
            { done: { finishReason: 'stop' } },
        ]);
        const events = await collect(
            streamWithRefusalGuard(primary, {
                refusalCatchEnabled: false,
                onRefusal() {
                    throw new Error('should not trigger');
                },
            }),
        );
        assert.equal(events[0].text, "I'm sorry, I can't help.");
    });
});
