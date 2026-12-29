import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');
const sigmaKitPath = '/Volumes/SSD4/Work/Silly Tavern/ProjectSigma/tools/extension-kit/index.mjs';

const { startSigma } = await import(pathToFileURL(sigmaKitPath).href);

describe('Project Sigma real host + client page integration (dist/)', async () => {
    const sigma = await startSigma({
        extensions: [distDir],
        prefix: 'rp-maestro-test',
        lint: true,
    });

    after(() => {
        sigma.close();
    });

    const api = sigma.session.api;
    const ext = sigma.session.ext('rp-maestro');

    // Installed (non-bundled) extensions are opt-in per account in Project Sigma
    const enabledResp = await sigma.session.enable('rp-maestro', true);
    assert.equal(enabledResp.status, 200, `Failed to enable rp-maestro: ${JSON.stringify(enabledResp.body)}`);

    // Disable background Scribe auto-calls during deterministic harness tests so no external HTTP is attempted
    // (Showrunner only fires after Scribe commits, so keeping enableShowrunner: true lets us test Clocks/Fronts in <gm_context>)
    await api('/settings', 'PATCH', {
        'ext:rp-maestro:enableScribe': false,
        'ext:rp-maestro:enableShowrunner': true,
    });

    it('boots cleanly, runs all x_rp_maestro_* migrations + FTS5, and registers rp-maestro adapter', async () => {
        const db = sigma.db();
        const tables = db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'x_rp_maestro_%' ORDER BY name")
            .all()
            .map((r) => r.name);

        for (const expected of [
            'x_rp_maestro_beats',
            'x_rp_maestro_beats_fts',
            'x_rp_maestro_cast',
            'x_rp_maestro_fronts',
            'x_rp_maestro_golden_turns',
            'x_rp_maestro_snapshots',
        ]) {
            assert.ok(tables.includes(expected), `Missing table ${expected}; got ${tables.join(', ')}`);
        }

        // Adapter kind registered in Sigma's LLM registry
        const kindsResp = await api('/llm/kinds');
        assert.equal(kindsResp.status, 200);
        const kinds = Array.isArray(kindsResp.body) ? kindsResp.body : kindsResp.body?.kinds ?? [];
        assert.ok(
            kinds.some((k) => (typeof k === 'string' ? k : k?.kind) === 'rp-maestro'),
            `Expected rp-maestro in /api/llm/kinds, got ${JSON.stringify(kindsResp.body)}`,
        );
    });

    it('supports REST routes, FTS5 accented French search, swipes, deletes (cascade), branchOf inheritance, and dryRun prompt', async () => {
        const card = await sigma.session.importCard({
            name: 'Claire',
            description: 'Relieuse à Rouen.',
            first_mes: 'La clochette de l’atelier tinta dans la pénombre.',
        });

        const created = await api(`/characters/${encodeURIComponent(card.id)}/chats`, 'POST', {
            name: 'Test RP Maestro',
            messages: [
                { name: 'Claire', is_user: false, is_system: false, mes: 'Bienvenue dans mon atelier.', extra: {} },
                { name: 'Joueur', is_user: true, is_system: false, mes: 'As-tu vu l’épée gravée ?', extra: {} },
                { name: 'Claire', is_user: false, is_system: false, mes: 'Elle repose sous l’établi depuis hier.', extra: {} },
            ],
        });
        assert.equal(created.status, 200);
        const chatId = created.body.id;

        // 1. GET state initializes Casting Oracle Ready Bench (5 names)
        const state1 = await ext(`/chats/${encodeURIComponent(chatId)}/state`);
        assert.equal(state1.status, 200);
        assert.equal(state1.body.chatId, chatId);
        assert.equal(state1.body.localMode, false);
        assert.equal(state1.body.cast.filter((c) => c.status === 'bench').length, 5);

        // 2. POST local-mode toggle
        const toggleLocal = await ext(`/chats/${encodeURIComponent(chatId)}/local-mode`, 'POST', { localMode: true });
        assert.equal(toggleLocal.status, 200);
        assert.equal(toggleLocal.body.localMode, true);

        // 3. PATCH snapshot + PATCH fronts + PATCH slop/bans + POST golden + POST cast/reroll
        const patchSnap = await ext(`/chats/${encodeURIComponent(chatId)}/snapshot`, 'PATCH', {
            scene: {
                location: 'Atelier de reliure',
                time: '20h45',
                weather: 'pluie fine',
                present_actors: ['Claire', 'Joueur'],
                physical_scars: ['lampe fêlée'],
            },
            entities: { inventory: ['épée gravée'] },
        });
        assert.equal(patchSnap.status, 200);
        assert.equal(patchSnap.body.seq, 2);

        const patchFronts = await ext(`/chats/${encodeURIComponent(chatId)}/fronts`, 'PATCH', {
            clocks: [{ id: 'garde', title: 'Ronde du guet', progress: 2, max: 4, stakes: 'contrôle' }],
            pressures: [
                {
                    id: 'p1',
                    title: 'Couvre-feu',
                    precondition: 'après minuit',
                    effect: 'les rues se ferment',
                    created_msg_id: created.body.messages[2].id,
                    ttl_turns: 6,
                },
            ],
        });
        assert.equal(patchFronts.status, 200);

        const patchBans = await ext(`/chats/${encodeURIComponent(chatId)}/slop/bans`, 'PATCH', { add: 'frisson glacé' });
        assert.equal(patchBans.status, 200);
        assert.ok(patchBans.body.dynamicBans.includes('frisson glacé'));

        const goldenOn = await ext(`/chats/${encodeURIComponent(chatId)}/golden`, 'POST', { seq: 2, note: 'Ton sec' });
        assert.equal(goldenOn.status, 200);
        assert.equal(goldenOn.body.pinned, true);

        const reroll = await ext(`/chats/${encodeURIComponent(chatId)}/cast/reroll`, 'POST', { culture: 'fr_modern' });
        assert.equal(reroll.status, 200);
        assert.equal(reroll.body.bench.length, 5);

        // 4. Insert an accented French beat directly & verify FTS5 matches unaccented query ("epee" <-> "épée")
        const db = sigma.db();
        db.prepare(
            `INSERT INTO x_rp_maestro_beats
             (chat_id, seq, digest, kind, summary, evidence_quote, entities_json, visibility, witnesses_json, invalidated_at_msg_id, created_at)
             VALUES (?, ?, ?, 'fact', ?, ?, ?, 'scene', ?, NULL, ?)`,
        ).run(
            chatId,
            2,
            patchSnap.body.digest,
            "L'épée gravée a été cachée sous l'établi.",
            "Elle repose sous l'établi depuis hier.",
            JSON.stringify(['épée', 'établi']),
            JSON.stringify(['Claire', 'Joueur']),
            Date.now(),
        );

        const ftsHits = db
            .prepare(
                `SELECT b.id, b.summary FROM x_rp_maestro_beats_fts f
                 JOIN x_rp_maestro_beats b ON b.id = f.rowid
                 WHERE x_rp_maestro_beats_fts MATCH ? AND b.chat_id = ?`,
            )
            .all('epee', chatId);
        assert.equal(ftsHits.length, 1);
        assert.ok(ftsHits[0].summary.includes('épée'));

        // 5. Dry-run prompt preview (`GET /api/chats/:id/prompt`) renders Golden Turns + <gm_context> + FTS5 beat!
        const promptResp = await api(`/chats/${encodeURIComponent(chatId)}/prompt`);
        assert.equal(promptResp.status, 200);
        const promptJoined = (promptResp.body.messages || []).map((m) => m.content).join('\n\n');
        assert.ok(promptJoined.includes('<style_anchors>'), 'Missing pinned Golden Turn style_anchors in dryRun prompt');
        assert.ok(promptJoined.includes('<gm_context>'), 'Missing <gm_context> tail block in dryRun prompt');
        assert.ok(promptJoined.includes('Atelier de reliure'), 'Missing active scene location in <gm_context>');
        assert.ok(promptJoined.includes('Ronde du guet'), 'Missing active clock in <gm_context>');
        assert.ok(promptJoined.includes("L'épée gravée"), 'Missing FTS5 recalled accented French beat in <gm_context>');

        // 6. Branch inheritance (`POST /api/chats/:id/branch`)
        const branched = await api(`/chats/${encodeURIComponent(chatId)}/branch`, 'POST', { seq: 2 });
        assert.equal(branched.status, 200);
        const branchId = branched.body.id;
        assert.notEqual(branchId, chatId);

        const branchState = await ext(`/chats/${encodeURIComponent(branchId)}/state`);
        assert.equal(branchState.status, 200);
        assert.equal(branchState.body.localMode, true);
        assert.equal(branchState.body.snapshot?.scene.location, 'Atelier de reliure');
        assert.equal(branchState.body.goldenTurns.length, 1);
        assert.equal(branchState.body.fronts?.fronts.clocks.length, 1);
        assert.equal(branchState.body.beats.length, 1);

        // 7. Swipe digest safety: adding & switching to Swipe #2 hides Swipe #1 snapshot without deleting it
        const swiped = await api(`/chats/${encodeURIComponent(chatId)}/messages/2/swipes`, 'POST', {
            text: 'Une réponse alternative totalement différente.',
            count: 1,
        });
        assert.equal(swiped.status, 200);

        const afterSwipe = await ext(`/chats/${encodeURIComponent(chatId)}/state`);
        assert.equal(afterSwipe.status, 200);
        assert.equal(afterSwipe.body.snapshot, null, 'Swipe #2 should not inherit Swipe #1 snapshot');

        // Switch back to swipe_id 0 -> Swipe #1 snapshot instantly restored!
        const swipeBack = await api(`/chats/${encodeURIComponent(chatId)}/messages/2`, 'PATCH', {
            swipe_id: 0,
            mes: 'Elle repose sous l’établi depuis hier.',
        });
        assert.equal(swipeBack.status, 200);
        const restored = await ext(`/chats/${encodeURIComponent(chatId)}/state`);
        assert.equal(restored.body.snapshot?.scene.location, 'Atelier de reliure');

        // 8. Delete earlier message (seq 0) -> ON UPDATE CASCADE shifts seq 2 -> seq 1 cleanly!
        const del0 = await api(`/chats/${encodeURIComponent(chatId)}/messages/0`, 'DELETE');
        assert.equal(del0.status, 200);
        const afterDeleteEarlier = await ext(`/chats/${encodeURIComponent(chatId)}/state`);
        assert.equal(afterDeleteEarlier.body.snapshot?.seq, 1);
        assert.equal(afterDeleteEarlier.body.snapshot?.scene.location, 'Atelier de reliure');

        // Delete anchored message (now seq 1) -> ON DELETE CASCADE cleans snapshot & beats & FTS5!
        const del1 = await api(`/chats/${encodeURIComponent(chatId)}/messages/1`, 'DELETE');
        assert.equal(del1.status, 200);
        const snapRows = db.prepare('SELECT COUNT(*) AS c FROM x_rp_maestro_snapshots WHERE chat_id = ?').get(chatId).c;
        const beatRows = db.prepare('SELECT COUNT(*) AS c FROM x_rp_maestro_beats WHERE chat_id = ?').get(chatId).c;
        assert.equal(snapRows, 0);
        assert.equal(beatRows, 0);
    });

    it('renders 100% English <gm_context>, <style_anchors>, and bench roles with ZERO French bleed on an English chat', async () => {
        const enCard = await sigma.session.importCard({
            name: 'Nora',
            description: 'Harbor customs clerk.',
            first_mes: 'Rain drummed against the iron awning as she unlocked the warehouse door.',
        });

        const enCreated = await api(`/characters/${encodeURIComponent(enCard.id)}/chats`, 'POST', {
            name: 'English Live Chat',
            messages: [
                { name: 'Nora', is_user: false, is_system: false, mes: 'The ledger was still on the desk when I left this morning.', extra: {} },
                { name: 'Player', is_user: true, is_system: false, mes: 'Did you see anyone near the south loading dock before midnight?', extra: {} },
                { name: 'Nora', is_user: false, is_system: false, mes: 'Only a courier carrying two crates toward the ferry terminal.', extra: {} },
            ],
        });
        assert.equal(enCreated.status, 200);
        const enChatId = enCreated.body.id;

        const st = await ext(`/chats/${encodeURIComponent(enChatId)}/state`);
        assert.equal(st.status, 200);

        await ext(`/chats/${encodeURIComponent(enChatId)}/snapshot`, 'PATCH', {
            scene: {
                location: 'South Loading Dock',
                time: '11:40 PM',
                weather: 'cold rain',
                present_actors: ['Nora', 'Player'],
                physical_scars: ['broken padlock'],
            },
            entities: { inventory: ['warehouse key'] },
        });
        await ext(`/chats/${encodeURIComponent(enChatId)}/golden`, 'POST', { seq: 2, note: 'Dry tone' });

        // Test v1.1 POST /chats/:chatId/directive sets pendingDirective, renders in dryRun prompt, and clears cleanly
        const armDir = await ext(`/chats/${encodeURIComponent(enChatId)}/directive`, 'POST', {
            text: 'Have Nora spot the wet footprints by the doorway.',
        });
        assert.equal(armDir.status, 200);
        assert.equal(armDir.body.pendingDirective?.text, 'Have Nora spot the wet footprints by the doorway.');

        const stWithDir = await ext(`/chats/${encodeURIComponent(enChatId)}/state`);
        assert.equal(stWithDir.body.pendingDirective?.text, 'Have Nora spot the wet footprints by the doorway.');

        // Seed stale legacy fr_modern bench rows into the English chat DB to verify auto-replacement to 5 en_modern names!
        const db = sigma.db();
        db.prepare("DELETE FROM x_rp_maestro_cast WHERE chat_id = ? AND status = 'bench'").run(enChatId);
        for (const [idx, legacyName] of ['Jérôme Haddad', 'Laurence Marchand', 'Agnès Delacroix'].entries()) {
            db.prepare(
                `INSERT INTO x_rp_maestro_cast (chat_id, npc_id, name, status, culture, seed_json, turns_since_spoke)
                 VALUES (?, ?, ?, 'bench', 'fr_modern', ?, 0)`,
            ).run(
                enChatId,
                `legacy_fr_${idx}`,
                legacyName,
                JSON.stringify({ age_hint: 'trentaine', role_hint: 'pharmacien', quirk: 'tapote', voice_tic: 'sec' }),
            );
        }

        const enPrompt = await api(`/chats/${encodeURIComponent(enChatId)}/prompt`);
        assert.equal(enPrompt.status, 200);
        const joined = (enPrompt.body.messages || []).map((m) => m.content).join('\n\n');

        // Stale fr_modern bench rows were replaced in DB with 5 fresh en_modern bench rows!
        const refreshedBench = db
            .prepare("SELECT name, culture FROM x_rp_maestro_cast WHERE chat_id = ? AND status = 'bench'")
            .all(enChatId);
        assert.equal(refreshedBench.length, 5);
        assert.ok(refreshedBench.every((r) => r.culture === 'en_modern'), `Expected all en_modern bench, got ${JSON.stringify(refreshedBench)}`);
        assert.equal(joined.includes('Jérôme Haddad'), false);

        assert.ok(joined.includes('<style_anchors>'));
        assert.ok(joined.includes('<gm_context>'));
        assert.ok(joined.includes('Passive GM reference only'));
        assert.ok(joined.includes('never end with a meta choice question'));
        assert.ok(joined.includes('Immediate director cue (for THIS turn only): Have Nora spot the wet footprints by the doorway.'));
        assert.ok(joined.includes('Current scene:'));
        assert.ok(joined.includes('Naming rule (if ANY new unnamed extra/reporter/bystander is named'));

        // Clear directive via { text: null }
        const clearDir = await ext(`/chats/${encodeURIComponent(enChatId)}/directive`, 'POST', { text: null });
        assert.equal(clearDir.status, 200);
        assert.equal(clearDir.body.pendingDirective, null);

        for (const frenchBleed of [
            'Scène actuelle',
            'Lieu :',
            'Présents en scène',
            'Figurants disponibles',
            'Noms de réserve',
            'Règle de nommage',
            'Note de rythme',
            'Extraits de référence',
            'Référence passive',
            'Tour #',
        ]) {
            assert.equal(joined.includes(frenchBleed), false, `French bleed detected in live EN Sigma prompt: "${frenchBleed}"`);
        }

        // Test v1.1 autoEnrollSceneActors + versioned npc_psychology rollback on swipe
        const { autoEnrollSceneActors, listCast } = await import('./_load-ts.mjs').then((m) => m.loadTs('src/server/db.ts'));
        autoEnrollSceneActors(
            {
                prompt: { names: () => ({ userName: 'Player', charName: 'Nora' }) },
                stores: { chats: { getChatRow: (d, id) => d.prepare('SELECT * FROM chats WHERE id = ?').get(id) } },
            },
            db,
            enChatId,
            ['Nora', 'Player', 'User', 'you'],
            enCreated.body.messages[2].id,
            stWithDir.body.anchorDigest,
            'en',
        );
        const activeCastAfterEnroll = listCast(db, enChatId).filter((c) => c.status === 'active');
        assert.equal(activeCastAfterEnroll.length, 1);
        assert.equal(activeCastAfterEnroll[0].name, 'Nora');

        // Commit versioned npc_psychology at seq 2 -> visible in GET state -> hidden after swiping to Swipe #2 -> restored on Swipe #1
        const patchFrontsPsych = await ext(`/chats/${encodeURIComponent(enChatId)}/fronts`, 'PATCH', {
            clocks: [],
            pressures: [],
            npc_psychology: {
                nora: {
                    name: 'Nora',
                    agenda: 'SWIPE_1_AGENDA',
                    surface_mask: 'guarded',
                    hidden_motive: 'testing rollback',
                    epistemic_blindspot: 'none',
                },
            },
        });
        assert.equal(patchFrontsPsych.status, 200);
        const stBeforeSwipe = await ext(`/chats/${encodeURIComponent(enChatId)}/state`);
        assert.equal(stBeforeSwipe.body.cast.find((c) => c.name === 'Nora')?.agenda, 'SWIPE_1_AGENDA');

        await api(`/chats/${encodeURIComponent(enChatId)}/messages/2/swipes`, 'POST', {
            text: 'Alternative swipe with no fronts.',
            count: 1,
        });
        const stAfterSwipe = await ext(`/chats/${encodeURIComponent(enChatId)}/state`);
        assert.equal(stAfterSwipe.body.cast.find((c) => c.name === 'Nora')?.agenda, null);
    });

    it('forgets NPCs and psychology that came from a deleted turn', async () => {
        const card = await sigma.session.importCard({ name: 'Cat', description: 'Novelist.', first_mes: 'She arrives late.' });
        const created = await api(`/characters/${encodeURIComponent(card.id)}/chats`, 'POST', {
            name: 'Delete Leak',
            messages: [
                { name: 'Cat', is_user: false, is_system: false, mes: 'She arrives late.', extra: {} },
                { name: 'Tom', is_user: true, is_system: false, mes: 'Who else hated him?', extra: {} },
                { name: 'Cat', is_user: false, is_system: false, mes: 'His drummer, Nathan Kovic.', extra: {} },
            ],
        });
        const chatId = created.body.id;
        const db = sigma.db();
        db.prepare(
            `INSERT INTO x_rp_maestro_cast (chat_id, npc_id, name, status, culture, seed_json, agenda, turns_since_spoke)
             VALUES (?, 'scene_cat', 'Cat', 'active', 'en_modern', '{}', 'stall the detective', 0)`,
        ).run(chatId);

        const { updateCastPsychology } = await import('./_load-ts.mjs').then((m) => m.loadTs('src/server/db.ts'));
        updateCastPsychology(db, chatId, [
            { name: 'Cat', agenda: 'frame the drummer', surface_mask: '', hidden_motive: '', epistemic_blindspot: '' },
            { name: 'Nathan Kovic', agenda: 'hide the surgery', surface_mask: '', hidden_motive: '', epistemic_blindspot: '' },
        ], created.body.messages[2].id, 'x');

        const names = async (id = chatId) => (await ext(`/chats/${encodeURIComponent(id)}/state`)).body.cast.map((c) => c.name);
        assert.ok((await names()).includes('Nathan Kovic'));
        // the base row is not rewritten: turn-born psychology lives in the versioned fronts overlay
        assert.equal(db.prepare("SELECT agenda FROM x_rp_maestro_cast WHERE chat_id = ? AND npc_id = 'scene_cat'").get(chatId).agenda, 'stall the detective');

        // Forking BEFORE deleting must preserve story-born Nathan Kovic in the branched chat (remapped msgId)
        const forked = await api(`/chats/${encodeURIComponent(chatId)}/branch`, 'POST', { seq: 2 });
        assert.equal(forked.status, 200);
        const branchId = forked.body.id;
        assert.ok((await names(branchId)).includes('Nathan Kovic'), 'story-born NPC must survive branchOf fork');

        assert.equal((await api(`/chats/${encodeURIComponent(chatId)}/messages/2`, 'DELETE')).status, 200);
        const after = await names();
        assert.equal(after.includes('Nathan Kovic'), false);
        assert.ok(after.includes('Cat'));
        assert.ok((await names(branchId)).includes('Nathan Kovic'), 'branch keeps its own remapped NPC');
    });

    it('client bundle dist/client/index.js initializes cleanly in Sigma page host in both EN and FR and disposes cleanly', async () => {
        const page = await sigma.session.page();
        try {
            await page.boot();
            const row = page.host.__inventory()?.extensions?.find((e) => e.id === 'rp-maestro');
            assert.ok(row, 'rp-maestro missing from client extension inventory');
            assert.equal(row.error, undefined, `Extension manifest error: ${row.error}`);
            assert.equal(row.serverState, 'loaded', `Unexpected serverState: ${row.serverState} (${row.serverError || ''})`);

            // Verify composer actions registered cleanly without pressed() crash (two mutually exclusive local-mode toggles + maestro-next-beats)
            const composerActions = page.host
                .getActions('composer')
                .filter((a) => a.extId === 'rp-maestro' || a.owner === 'rp-maestro' || String(a.id).includes('local-mode') || a.id === 'maestro-next-beats');
            assert.equal(composerActions.length, 3, 'Expected local-mode-off, local-mode-on, and maestro-next-beats composer actions');
            const localModeActions = composerActions.filter((a) => String(a.id).includes('local-mode'));
            const visibleLocalMode = localModeActions.filter((a) =>
                typeof a.when === 'function' ? a.when({ chatId: 'test-chat', character: null, anchor: null }) : true,
            );
            assert.equal(visibleLocalMode.length, 1, 'Exactly one mutually exclusive composer toggle action should be visible');
            const beatsAction = composerActions.find((a) => a.id === 'maestro-next-beats');
            assert.ok(beatsAction, 'Expected maestro-next-beats composer action');
            assert.equal(beatsAction.when({ chatId: 'test-chat', character: null, anchor: null }), true);

            // Verify message actions registered
            const msgActions = page.host
                .getActions('message')
                .filter((a) => a.extId === 'rp-maestro' || a.owner === 'rp-maestro' || ['golden-toggle', 'scribe-rerun'].includes(a.id));
            assert.equal(msgActions.length, 2, 'Expected golden-toggle and scribe-rerun message actions');

            // Render GM Screen & Settings in EN, then switch to FR and verify localized render
            const windows = (page.host.getChatWindows?.() || []).filter(
                (w) => w.extId === 'rp-maestro' || w.owner === 'rp-maestro' || w.id === 'gm-screen',
            );
            assert.equal(windows.length, 1, 'Expected gm-screen chat window');

            page.CoreAPI.setSetting('ext:rp-maestro:uiLanguage', 'en');
            await page.settled();
            const winBodyEn = page.dom.createElement('div');
            const winCtxEn = { chatId: null, character: null, panel: winBodyEn, body: winBodyEn, close: () => {} };
            await windows[0].render(winBodyEn, winCtxEn);
            await windows[0].onOpen?.(winCtxEn);
            assert.ok(
                winBodyEn.textContent.includes('Open a conversation to view the GM Screen') ||
                    winBodyEn.innerHTML.includes('RP Maestro tabs'),
                `Expected English GM Screen render, got: ${winBodyEn.innerHTML}`,
            );

            page.CoreAPI.setSetting('ext:rp-maestro:uiLanguage', 'fr');
            await page.settled();
            const winBodyFr = page.dom.createElement('div');
            const winCtxFr = { chatId: null, character: null, panel: winBodyFr, body: winBodyFr, close: () => {} };
            await windows[0].render(winBodyFr, winCtxFr);
            await windows[0].onOpen?.(winCtxFr);
            assert.ok(
                winBodyFr.textContent.includes('Ouvre une conversation') ||
                    winBodyFr.innerHTML.includes('Onglets RP Maestro'),
                `Expected French GM Screen render, got: ${winBodyFr.innerHTML}`,
            );

            const settingsSections = page.host.getSettingsSections?.('rp-maestro') || [];
            if (settingsSections.length > 0) {
                const secEl = page.dom.createElement('div');
                await settingsSections[0].render(secEl);
                assert.ok(secEl.innerHTML.length > 0, 'Settings section rendered empty body');
            }

            // Unload / dispose cleanly
            await page.enable('rp-maestro', false);
            await page.enable('rp-maestro', true);
        } finally {
            page.close();
        }
    });
});
