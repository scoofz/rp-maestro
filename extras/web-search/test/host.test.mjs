// End to end on a real Project Sigma server, against a stand-in SearXNG.
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const kit = '/Volumes/SSD4/Work/Silly Tavern/ProjectSigma/tools/extension-kit/index.mjs';
const { startSigma } = await import(pathToFileURL(kit).href);

// a SearXNG that answers JSON and counts what it was asked
const asked = [];
const searx = http.createServer((req, res) => {
    const q = new URL(req.url, 'http://x').searchParams.get('q');
    asked.push(q);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
        answers: [],
        infoboxes: [{ content: `Infobox about ${q}.` }],
        results: [
            { url: 'https://a.example', content: `First fact about ${q}. Costs $& nothing.` },
            { url: 'https://b.example', content: `First fact about ${q}. Costs $& nothing.` },
            { url: 'https://c.example', content: '...and then the second fact, cut at the end. More text that is cut...' },
        ],
    }));
});
await new Promise((r) => searx.listen(0, '127.0.0.1', r));

describe('web-search on a real host', async () => {
    const sigma = await startSigma({ extensions: [root], prefix: 'web-search-test', lint: true });
    after(() => { sigma.close(); searx.close(); });
    const { api } = sigma.session;
    const ext = sigma.session.ext('web-search');
    assert.equal((await sigma.session.enable('web-search', true)).status, 200);
    await api('/settings', 'PATCH', { 'ext:web-search:source': 'searxng', 'ext:web-search:searxngUrl': `http://127.0.0.1:${searx.address().port}` });

    const card = await sigma.session.importCard({ name: 'Mira', description: 'A guide.', first_mes: 'Hello.' });
    const created = await api(`/characters/${encodeURIComponent(card.id)}/chats`, 'POST', {
        name: 'ws',
        messages: [
            { name: 'Mira', is_user: false, mes: 'Hello there.', extra: {} },
            { name: 'User', is_user: true, mes: 'Tell me about `Rouen cathedral` please.', extra: {} },
        ],
    });
    const chatId = created.body.id;
    const prompt = async () => (await api(`/chats/${encodeURIComponent(chatId)}/prompt`)).body.messages.map((m) => m.content).join('\n');

    it('a backtick search from the composer lands in the prompt of that turn, once', async () => {
        const page = await sigma.session.page();
        await page.boot();
        try {
            const out = await page.registry.runFilterAsync('composer.send', 'Tell me about `Rouen cathedral` please.', { chatId, charId: card.id });
            assert.equal(out, 'Tell me about `Rouen cathedral` please.');
            await page.registry.runFilterAsync('composer.send', 'Tell me about `Rouen cathedral` please.', { chatId, charId: card.id });
            const viaCommand = await page.registry.runCommand('web-search.search', { chatId, query: 'Rouen cathedral' });
            assert.ok(viaCommand.chars > 0 && viaCommand.cached, 'the command other extensions call answers, from the cache');
        } finally {
            page.close();
        }
        assert.deepEqual(asked, ['rouen cathedral'], 'the second send reads the cache');
        const text = await prompt();
        assert.match(text, /Relevant information from the web \(rouen cathedral\)/);
        assert.match(text, /Infobox about rouen cathedral\./);
        assert.equal(text.split('First fact about rouen cathedral. Costs $& nothing.').length, 2, 'deduped, $ kept literally');
        assert.match(text, /\nand then the second fact, cut at the end\.\n/, 'cut snippet trimmed to whole sentences');
    });

    it('a search for the next reply is tied to the newest message and leaves with it', async () => {
        await api(`/chats/${encodeURIComponent(chatId)}/messages`, 'POST', { name: 'Mira', is_user: false, mes: 'The spire is tall.', extra: {} })
            .then((r) => assert.equal(r.status, 200, JSON.stringify(r.body)));
        const r = await ext(`/chats/${encodeURIComponent(chatId)}/search`, 'POST', { query: 'Gothic spires', forNext: true });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.ok(r.body.chars > 0);
        assert.match(await prompt(), /\(Gothic spires\)/);
        await api(`/chats/${encodeURIComponent(chatId)}/messages/2`, 'PATCH', { mes: 'Edited away.' });
        assert.doesNotMatch(await prompt(), /\(Gothic spires\)/);
    });

    it('says why a search could not run', async () => {
        await api('/settings', 'PATCH', { 'ext:web-search:source': 'tavily' });
        const r = await ext(`/chats/${encodeURIComponent(chatId)}/search`, 'POST', { query: 'x' });
        assert.equal(r.status, 502);
        assert.match(r.body.error, /Tavily API key/);
        assert.deepEqual((await ext('/status')).body, { source: 'tavily', ready: false, missing: 'Tavily API key' });
    });
});
