import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './_load-ts.mjs';

const {
    callLocalWithMacFallback,
    resetLocalRoute,
    isLinuxBenched,
    LINUX_BENCH_COOLDOWN_MS,
    LINUX_FIRST_TOKEN_BUDGET_MS,
    LinuxBenchedError,
} = await loadTs('src/server/local-route.ts');
const { scribeWindow } = await loadTs('src/server/scribe.ts');

const LINUX = 'http://linux:8081/v1';
const MAC = 'http://127.0.0.1:8082/v1';

function stallError() {
    const e = new Error('Linux Scribe produced no first token');
    e.name = 'FirstTokenStallError';
    return e;
}

describe('callLocalWithMacFallback', () => {
    beforeEach(() => resetLocalRoute());

    it('uses Linux only, with no budget, when no Mac fallback is set', async () => {
        const calls = [];
        const r = await callLocalWithMacFallback(LINUX, '', async (url, budget) => {
            calls.push([url, budget]);
            return 'ok';
        });
        assert.deepEqual(calls, [[LINUX, {}]]);
        assert.equal(r.target.viaMac, false);
    });

    it('gives Linux a fatal first-token budget, then benches it and retries on the Mac', async () => {
        let t = 1_000;
        const calls = [];
        const call = async (url, budget) => {
            calls.push([url, budget]);
            if (url === LINUX) throw stallError();
            return 'from-mac';
        };
        const r = await callLocalWithMacFallback(LINUX, MAC, call, undefined, undefined, () => t);
        assert.equal(r.content, 'from-mac');
        assert.equal(r.target.viaMac, true);
        assert.deepEqual(calls[0], [LINUX, { firstTokenTimeoutMs: LINUX_FIRST_TOKEN_BUDGET_MS, stallIsFatal: true }]);
        assert.deepEqual(calls[1], [MAC, {}]);

        // While benched, Linux is skipped entirely.
        calls.length = 0;
        await callLocalWithMacFallback(LINUX, MAC, call, undefined, undefined, () => t + 1);
        assert.deepEqual(calls.map((c) => c[0]), [MAC]);

        // After the cooldown, Linux is tried again.
        t += LINUX_BENCH_COOLDOWN_MS + 1;
        assert.equal(isLinuxBenched(LINUX, t), false);
        calls.length = 0;
        await callLocalWithMacFallback(LINUX, MAC, call, undefined, undefined, () => t);
        assert.deepEqual(calls.map((c) => c[0]), [LINUX, MAC]);
    });

    it('falls back on network errors and timeouts', async () => {
        for (const msg of ['Linux Scribe fetch failed (x): connect EHOSTUNREACH', 'Linux Showrunner timed out after 150s']) {
            resetLocalRoute();
            const r = await callLocalWithMacFallback(LINUX, MAC, async (url) => {
                if (url === LINUX) throw new Error(msg);
                return 'mac';
            });
            assert.equal(r.target.viaMac, true, msg);
        }
    });

    it('does not mask model/HTTP errors or user aborts', async () => {
        await assert.rejects(
            callLocalWithMacFallback(LINUX, MAC, async () => {
                throw new Error('Linux Scribe HTTP 500: boom');
            }),
            /HTTP 500/,
        );
        assert.equal(isLinuxBenched(LINUX), false);

        const ac = new AbortController();
        ac.abort();
        await assert.rejects(
            callLocalWithMacFallback(LINUX, MAC, async () => {
                throw stallError();
            }, ac.signal),
            /first token/,
        );
    });
});

describe('circuit breaker without Mac fallback', () => {
    beforeEach(() => resetLocalRoute());

    it('keeps normal budgets, benches Linux on timeout, then skips instantly until the cooldown ends', async () => {
        let t = 5_000;
        const calls = [];
        const call = async (url, budget) => {
            calls.push(budget);
            throw new Error('Linux Scribe timed out after 150s');
        };
        await assert.rejects(callLocalWithMacFallback(LINUX, '', call, undefined, undefined, () => t), /timed out/);
        assert.deepEqual(calls, [{}]);

        await assert.rejects(
            callLocalWithMacFallback(LINUX, '', call, undefined, undefined, () => t + 1),
            (err) => err instanceof LinuxBenchedError,
        );
        assert.equal(calls.length, 1, 'benched Linux must not be called');

        t += LINUX_BENCH_COOLDOWN_MS + 1;
        await assert.rejects(callLocalWithMacFallback(LINUX, '', call, undefined, undefined, () => t), /timed out/);
        assert.equal(calls.length, 2);
    });
});

describe('scribeWindow (catch-up)', () => {
    const seqs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];

    it('reads the last exchange in steady state', () => {
        assert.deepEqual(scribeWindow(seqs, 11), { size: 2, charsPerMessage: 2400, catchUp: false });
    });

    it('keeps the normal window on a chat with no snapshot yet', () => {
        assert.deepEqual(scribeWindow(seqs, null), { size: 2, charsPerMessage: 2400, catchUp: false });
    });

    it('widens to every unseen message after skipped passes, clipping per message', () => {
        assert.deepEqual(scribeWindow(seqs, 7), { size: 6, charsPerMessage: 1600, catchUp: true });
    });

    it('caps the catch-up window', () => {
        assert.deepEqual(scribeWindow(seqs, 1), { size: 8, charsPerMessage: 1200, catchUp: true });
    });
});

describe('Mac model routing', () => {
    it('passes viaMac to the call and picks the Mac model, else the Linux one', async () => {
        const { localModel, MAC_EXTRA_BODY } = await loadTs('src/server/local-route.ts');
        resetLocalRoute();
        const seen = [];
        await callLocalWithMacFallback(LINUX, MAC, async (url, _b, viaMac) => {
            seen.push(viaMac);
            if (url === LINUX) throw new Error('fetch failed');
            return 'ok';
        });
        assert.deepEqual(seen, [false, true]);
        assert.equal(localModel({ linuxModel: 'qwen4', macFallbackModel: 'qwen3.5:4b' }, true), 'qwen3.5:4b');
        assert.equal(localModel({ linuxModel: 'qwen4', macFallbackModel: ' ' }, true), 'qwen4');
        assert.equal(localModel({ linuxModel: 'qwen4', macFallbackModel: 'qwen3.5:4b' }, false), 'qwen4');
        assert.equal(MAC_EXTRA_BODY.extraBody.reasoning_effort, 'none');
    });

    it('localAuthHeaders and probeLocalServer forward optional Bearer API key', async () => {
        const http = await import('node:http');
        const { localAuthHeaders, probeLocalServer } = await loadTs('src/server/local-route.ts');

        assert.deepEqual(localAuthHeaders(''), {});
        assert.deepEqual(localAuthHeaders('  '), {});
        assert.deepEqual(localAuthHeaders('sk-strata-123'), { Authorization: 'Bearer sk-strata-123' });

        const srv = http.createServer((req, res) => {
            if (req.headers.authorization !== 'Bearer sk-strata-123') {
                res.writeHead(401, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ error: { message: 'missing or wrong API key' } }));
                return;
            }
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ data: [{ id: 'qwen4-35b' }] }));
        });
        await new Promise((r) => srv.listen(0, '127.0.0.1', r));
        try {
            const base = `http://127.0.0.1:${srv.address().port}/v1`;
            const unauth = await probeLocalServer(base, '', 2000, '');
            assert.equal(unauth.ok, false);
            assert.equal(unauth.detail, 'HTTP 401');

            const auth = await probeLocalServer(base, 'qwen4-35b', 2000, 'sk-strata-123');
            assert.equal(auth.ok, true);
            assert.equal(auth.detail, 'qwen4-35b');
        } finally {
            srv.close();
        }
    });
});
