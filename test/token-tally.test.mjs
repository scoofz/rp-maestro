import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadTs } from './_load-ts.mjs';

const { addTurn, promptTokens } = await loadTs('src/server/token-tally.ts');

describe('token tally', () => {
    it('adds a turn and keeps the first date', () => {
        const a = addTurn(undefined, 1000, 200, 5);
        const b = addTurn(a, 1200, 300, 9);
        assert.deepEqual(b, { turns: 2, prompt: 2200, completion: 500, lastPrompt: 1200, lastCompletion: 300, since: 5 });
        assert.equal(promptTokens([{ role: 'system', content: 'x'.repeat(8) }, { role: 'user', content: 'abc' }]), 3);
    });
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startSigma } = await import(pathToFileURL('/Volumes/SSD4/Work/Silly Tavern/ProjectSigma/tools/extension-kit/index.mjs').href);

describe('token tally on a real Sigma host', async () => {
    const REPLY = 'La clochette tinta deux fois.';
    const capturedBodies = [];
    const upstream = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            try {
                capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch {
                capturedBodies.push(null);
            }
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: REPLY } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
            res.end('data: [DONE]\n\n');
        });
    });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    const sigma = await startSigma({ extensions: [path.join(root, 'dist')], prefix: 'rp-maestro-tokens', lint: false });
    after(() => {
        sigma.close();
        upstream.close();
    });
    const { api } = sigma.session;
    await sigma.session.enable('rp-maestro', true);
    await api('/settings', 'PATCH', { 'ext:rp-maestro:enableScribe': false, 'ext:rp-maestro:enableShowrunner': false });

    it('counts a real send, not the dry-run preview', async () => {
        const profile = await api('/llm/profiles', 'POST', {
            name: 'fake', kind: 'openai', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, model: 'fake',
        });
        assert.equal(profile.status, 200, JSON.stringify(profile.body));
        const card = await sigma.session.importCard({ name: 'Claire', description: 'Relieuse.', first_mes: 'Bonjour.' });
        const chat = await api(`/characters/${encodeURIComponent(card.id)}/chats`, 'POST', {
            name: 't',
            messages: [
                { name: 'Claire', is_user: false, is_system: false, mes: 'Bonjour.', extra: {} },
                { name: 'Joueur', is_user: true, is_system: false, mes: 'Tu as entendu ?', extra: {} },
            ],
        });
        const chatId = chat.body.id;
        const state = () => sigma.session.ext('rp-maestro')(`/chats/${encodeURIComponent(chatId)}/state`);

        await api(`/chats/${encodeURIComponent(chatId)}/prompt`);
        assert.equal((await state()).body.tokens, null, 'a dry run costs nothing');

        const gen = await api(`/chats/${encodeURIComponent(chatId)}/generate`, 'POST', { mode: 'append', profileId: profile.body.id });
        assert.equal(gen.status, 200, JSON.stringify(gen.body));
        const t = (await state()).body.tokens;
        assert.equal(t.turns, 1);
        assert.equal(t.lastCompletion, Math.ceil(REPLY.length / 4));
        assert.ok(t.lastPrompt > 0 && t.prompt === t.lastPrompt);

        // Impersonate followed by a local-mode turn must NOT bill the local turn to cloud tokens,
        // AND the real wire prompt sent on impersonate must strip <gm_context> and end with a role:'user' <impersonate_guard>
        const imp = await api(`/chats/${encodeURIComponent(chatId)}/generate`, 'POST', {
            mode: 'impersonate',
            guidance: 'Propose de préparer du thé',
            profileId: profile.body.id,
        });
        assert.equal(imp.status, 200);
        const impBody = capturedBodies[capturedBodies.length - 1];
        const impMsgs = impBody?.messages || [];
        const impJoined = impMsgs.map((m) => m.content).join('\n\n');
        assert.equal(impJoined.includes('<gm_context>'), false, 'Real impersonate wire prompt must strip <gm_context>');
        assert.equal(impJoined.includes('<style_anchors>'), false, 'Real impersonate wire prompt must strip <style_anchors>');
        const lastImpMsg = impMsgs[impMsgs.length - 1];
        assert.equal(lastImpMsg?.role, 'user', 'Impersonate guard must be the final role:user turn');
        assert.ok(lastImpMsg?.content.includes('<impersonate_guard>'), 'Real impersonate wire prompt must include <impersonate_guard>');
        assert.ok(lastImpMsg?.content.includes('Claire'), 'Impersonate guard must name the character');
        assert.ok(lastImpMsg?.content.includes('Propose de préparer du thé'), 'Impersonate guard must elevate the user direction');

        await sigma.session.ext('rp-maestro')(`/chats/${encodeURIComponent(chatId)}/local-mode`, 'POST', { localMode: true });
        await api(`/chats/${encodeURIComponent(chatId)}/generate`, 'POST', { mode: 'append', profileId: profile.body.id });
        assert.equal((await state()).body.tokens.turns, 1, 'local turn after impersonate must not increment cloud tally');
    });
});
