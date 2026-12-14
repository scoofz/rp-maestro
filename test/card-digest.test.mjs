import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadTs } from './_load-ts.mjs';

const { buildDigestInput, parseDigest, renderCardDigest, stripHtml } = await loadTs('src/server/card-digest.ts');

const DIGEST = {
    premise: 'Aoi meets Tom again at a high-school reunion, ten years later.',
    character: { identity: 'Aoi, 27, CEO of Aozora Media.', personality: 'Confident, secretly shy.', wants: 'To win Tom over.', secrets: 'She bought the venue to make sure he came.', voice: 'Playful, otaku references.' },
    player: { role: 'Tom, the classmate who was kind to her.', relationship: 'Former classmates.', known_facts: 'He defended her from bullies.' },
    world: '',
    npcs: [{ name: 'Mika', role: 'Aoi\'s assistant' }, 'Ren'],
    threads: ['The bullies from school are at the reunion too.', ''],
    rules: ['Never speak for Tom.'],
};

describe('card digest', () => {
    it('builds the input from the card fields and the persona, names filled in, HTML gone', () => {
        const input = buildDigestInput(
            {
                description: '{{char}} likes {{user}}.' + 'x'.repeat(30_000),
                first_mes: '*{{char}} waves.*',
                creator_notes: '<p style="x"><img src="https://ella.example/a.webp">Is it <strong>really</strong> a betrayal?</p>',
                mes_example: 'never sent',
            },
            'Aoi',
            'Tom',
            '{{user}} Anderson, charismatic.',
        );
        assert.match(input, /### DESCRIPTION\nAoi likes Tom\./);
        assert.match(input, /### OPENING MESSAGE\n\*Aoi waves\.\*/);
        assert.match(input, /### CREATOR NOTES\nIs it really a betrayal\?/);
        assert.match(input, /### PLAYER PERSONA \(Tom\)\nTom Anderson, charismatic\./);
        assert.doesNotMatch(input, /never sent|<img|ella\.example/);
        assert.ok(input.length < 21_000, 'description capped');
        assert.equal(stripHtml('a&nbsp;b<br>c'), 'a b\nc');
    });

    it('reads fenced, thinking or truncated JSON, trims it to the shape', () => {
        const raw = '<think>hmm</think>```json\n' + JSON.stringify(DIGEST).slice(0, -3);
        const d = parseDigest(raw);
        assert.equal(d.premise, DIGEST.premise);
        assert.deepEqual(d.npcs, [{ name: 'Mika', role: 'Aoi\'s assistant' }, { name: 'Ren', role: '' }]);
        assert.deepEqual(d.threads, ['The bullies from school are at the reunion too.']);
        assert.deepEqual(d.rules, ['Never speak for Tom.']);
        assert.equal(parseDigest('{"premise":"","threads":[]}'), null);
        assert.equal(parseDigest('no json here'), null);
        // qwen3.5:4b forgot to close "character" on a real card: the later keys still count
        const nested = parseDigest('{"premise":"p","character":{"identity":"i","player":{"role":"r"},"threads":["t"]}}');
        assert.equal(nested.player.role, 'r');
        assert.deepEqual(nested.threads, ['t']);
    });

    it('renders labelled lines and leaves empty headings out', () => {
        const text = renderCardDigest(parseDigest(JSON.stringify(DIGEST)), 'Aoi', 'Tom');
        assert.match(text, /^<story_bible>\n/);
        assert.match(text, /Premise: Aoi meets Tom again/);
        assert.match(text, /Aoi: Aoi, 27, CEO of Aozora Media\. Confident, secretly shy\. Wants: To win Tom over\. Hides: She bought the venue/);
        assert.match(text, /Tom in this story: Tom, the classmate/);
        assert.match(text, /Other characters: Mika \(Aoi's assistant\); Ren/);
        assert.match(text, /Plot threads to develop.*\n- The bullies from school/);
        assert.match(text, /Card author's rules:\n- Never speak for Tom\./);
        assert.doesNotMatch(text, /World:/);
    });
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startSigma } = await import(pathToFileURL('/Volumes/SSD4/Work/Silly Tavern/ProjectSigma/tools/extension-kit/index.mjs').href);

describe('card digest on a real Sigma host', async () => {
    const seen = [];
    const local = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
            seen.push(JSON.parse(body));
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(DIGEST) } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
            res.end('data: [DONE]\n\n');
        });
    });
    await new Promise((r) => local.listen(0, '127.0.0.1', r));
    const sigma = await startSigma({ extensions: [path.join(root, 'dist')], prefix: 'rp-maestro-card', lint: false });
    after(() => {
        sigma.close();
        local.close();
    });
    const { api } = sigma.session;
    await sigma.session.enable('rp-maestro', true);
    await api('/settings', 'PATCH', {
        'ext:rp-maestro:enableScribe': false,
        'ext:rp-maestro:enableShowrunner': true,
        'ext:rp-maestro:linuxUrl': `http://127.0.0.1:${local.address().port}/v1`,
        'ext:rp-maestro:macFallbackUrl': '',
    });

    it('sorts the card when the chat is created and gives it to the narrator before the history', async () => {
        const card = await sigma.session.importCard({
            name: 'Aoi',
            description: '{{char}} was bullied in school; {{user}} defended her. She bought the reunion venue.',
            first_mes: '*The reunion hall hums.*',
        });
        const chat = await api(`/characters/${encodeURIComponent(card.id)}/chats`, 'POST', {
            name: 'reunion',
            messages: [{ name: 'Aoi', is_user: false, is_system: false, mes: '*The reunion hall hums.*', extra: {} }],
        });
        const chatId = chat.body.id;
        const state = async () => (await sigma.session.ext('rp-maestro')(`/chats/${encodeURIComponent(chatId)}/state`)).body;

        let digest = null;
        for (let i = 0; i < 100 && !digest; i++) {
            digest = (await state()).cardDigest;
            if (!digest) await new Promise((r) => setTimeout(r, 100));
        }
        assert.ok(digest, 'digest stored after chat creation');
        assert.match(digest.text, /Plot threads to develop/);
        assert.equal(seen.length, 1, 'one local call');
        assert.match(seen[0].messages[1].content, /She bought the reunion venue/);

        const prompt = await api(`/chats/${encodeURIComponent(chatId)}/prompt`);
        const msgs = prompt.body.messages;
        const bible = msgs.findIndex((m) => String(m.content).includes('<story_bible>'));
        const greeting = msgs.findIndex((m) => String(m.content).includes('The reunion hall hums'));
        assert.ok(bible >= 0, 'story bible in the prompt');
        assert.ok(bible < greeting, 'before the history');
        assert.equal(seen.length, 1, 'a fresh digest is not asked again');
    });

    it('preserves trailing fields when digest JSON is wrapped in markdown fences', async () => {
        const { parseDigest } = await loadTs('src/server/card-digest.ts');
        const fenced = '```json\n' + JSON.stringify(DIGEST) + '\n```';
        const parsed = parseDigest(fenced);
        assert.ok(parsed, 'fenced JSON should parse');
        assert.deepEqual(parsed.rules, DIGEST.rules, 'closing fence must not truncate the last field');
        assert.deepEqual(parsed.threads, DIGEST.threads.filter(Boolean));
    });
});
