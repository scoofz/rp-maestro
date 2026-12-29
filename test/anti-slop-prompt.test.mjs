import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './_load-ts.mjs';

const { SLOP_BANNED_NAMES, NAME_POOLS } = await loadTs('src/shared/name-pools.ts');
const { detectChatLanguage } = await loadTs('src/shared/lang.ts');
const { resolveUiLang, t, getCultureLabel } = await loadTs('src/shared/i18n.ts');
const { parseComposerDirective } = await loadTs('src/client/actions.ts');
const { DEFAULT_SETTINGS } = await loadTs('src/shared/constants.ts');
const { createEmptyFrontsState, createEmptySceneState, createEmptyEntityState, createEmptySlopState } =
    await loadTs('src/shared/types.ts');
const { generateNpcSeed, isPhoneticCollision, normalizeForMatch } =
    await loadTs('src/server/casting-oracle.ts');
const { stripPresenceHeader, analyzeSlopAndCadence } =
    await loadTs('src/server/slop-auditor.ts');
const {
    trimHistoryStrided,
    renderGmContext,
    renderStyleAnchors,
    renderArchive,
    buildRetrievalQuery,
    dedupeAndFilterScars,
    selectCloudRestMotifs,
    prepareImpersonatePrompt,
    buildImpersonateGuard,
    applyConsecutiveBeatGuard,
    applyThirdPartySceneOverride,
    detectThirdPartySceneFocus,
    extractPrimaryCharName,
} = await loadTs('src/server/prompt.ts');
const { cleanSelectedSlopPhrase } = await loadTs('src/client/slop-selection.ts');
const { stripNotXButYContrast } = await loadTs('src/server/history-scrub.ts');
const { parseScribeJson, callDirectLinuxScribe, clearScribeEndpointTierCache, mergeScars } = await loadTs('src/server/scribe.ts');
const {
    parseShowrunnerJson,
    mergeFrontsState,
    callDirectLinuxShowrunner,
    clearShowrunnerEndpointTierCache,
} = await loadTs('src/server/showrunner.ts');

function seededRng(seed = 1234567) {
    let state = seed >>> 0;
    return () => {
        state = (1664525 * state + 1013904223) >>> 0;
        return state / 0x100000000;
    };
}

describe('Casting Oracle: zero-slop pools & collision guard', () => {
    it('never emits any SLOP_BANNED_NAMES token across 600 rolls across all 6 cultures including en_modern', () => {
        const rng = seededRng(20261211);
        const cultures = Object.keys(NAME_POOLS);
        assert.equal(cultures.length, 6);
        assert.ok(cultures.includes('en_modern'));

        // Verify zero direct overlaps in en_modern firstNames/surnames
        for (const name of [...NAME_POOLS.en_modern.firstNames, ...NAME_POOLS.en_modern.surnames]) {
            assert.equal(SLOP_BANNED_NAMES.has(normalizeForMatch(name)), false, `en_modern contains banned name "${name}"`);
        }

        for (const culture of cultures) {
            for (let i = 0; i < 100; i++) {
                const { name, seed } = generateNpcSeed(culture, [], rng, 'en');
                const tokens = normalizeForMatch(name).split(/[\s-]+/).filter(Boolean);
                assert.ok(tokens.length >= 2, `Expected full name, got "${name}"`);
                for (const tok of tokens) {
                    assert.equal(
                        SLOP_BANNED_NAMES.has(tok),
                        false,
                        `Culture "${culture}" emitted banned slop token "${tok}" in "${name}"`,
                    );
                }
                assert.ok(seed.quirk && seed.voice_tic);
            }
        }
    });

    it('blocks banned slop names, Levenshtein <= 2 collisions, and consonant-skeleton collisions', () => {
        assert.equal(isPhoneticCollision('Marc Vance', []), true);
        assert.equal(isPhoneticCollision('Elara Delacroix', []), true);
        assert.equal(isPhoneticCollision('Julien Voss', []), true);

        const active = ['Claire Moreau', 'Laurent Fabre'];
        assert.equal(isPhoneticCollision('Claire Moreau', active), true);
        // Levenshtein <= 2 on surname / first name
        assert.equal(isPhoneticCollision('Henri Moreaux', active), true);
        assert.equal(isPhoneticCollision('Laurant Carpentier', active), true);
        // Consonant skeleton collision (FBR === FBR)
        assert.equal(isPhoneticCollision('Paul Fobre', active), true);
        // Clean distinct candidate
        assert.equal(isPhoneticCollision('Bastien Delmas', active), false);

        // Generated seed avoids active cast collisions
        const rng = seededRng(99);
        for (let i = 0; i < 30; i++) {
            const generated = generateNpcSeed('fr_modern', active, rng);
            assert.equal(isPhoneticCollision(generated.name, active), false);
        }
    });
});

describe('Slop & Cadence Auditor', () => {
    it('stripPresenceHeader removes presence-ledger headers so coexistence causes zero false alarms', () => {
        const raw = '[Lieu : Quai des Brumes | Présents : Claire, Marc]\nLa pluie tombait sur les pavés.';
        assert.equal(stripPresenceHeader(raw), 'La pluie tombait sur les pavés.');

        const repliesWithHeaders = [
            '[Lieu : Quai des Brumes | Présents : Claire, Marc]\nLa pluie tombait sur les pavés froids.',
            '[Lieu : Quai des Brumes | Présents : Claire, Marc]\n« Tu arrives tard », glissa Claire sans lever les yeux.',
            '[Lieu : Quai des Brumes | Présents : Claire, Marc]\nUn chalutier corna dans la brume épaisse du bassin.',
            '[Lieu : Quai des Brumes | Présents : Claire, Marc]\nDehors, le vent secouait les bâches goudronnées.',
        ];
        const state = analyzeSlopAndCadence(repliesWithHeaders);
        assert.equal(state.top_opener === 'lieu', false);
        assert.equal(state.repeated_ngrams.some((g) => g.phrase.includes('lieu') || g.phrase.includes('quai des brumes')), false);
        assert.equal(state.dynamic_bans.some((b) => b.includes('lieu')), false);
    });

    it('detects repeated n-grams, respects suppressedBans, and emits positive-only craft_nudge on ending streaks', () => {
        const replies = [
            'Un silence lourd retomba dans la pièce. Il ajusta ses lunettes. La nuit ne faisait que commencer.',
            'Un silence lourd pesa sur la table. Elle froissa la lettre. Et dans l’ombre, quelqu’un observait déjà leurs moindres gestes.',
            'Le vent sifflait dans le couloir. Il posa la clé sur le bois. Le jeu ne faisait que commencer.',
        ];

        const state = analyzeSlopAndCadence(replies, null, [], [], 'fr');
        assert.ok(state.repeated_ngrams.some((g) => g.phrase.includes('silence lourd')));
        assert.ok(state.dynamic_bans.some((b) => b.includes('silence lourd')));
        assert.ok(state.ending_streak >= 2);
        assert.ok(state.craft_nudge && state.craft_nudge.length > 10);
        assert.equal(detectChatLanguage([state.craft_nudge], 'en'), 'fr');
        // Positive craft directive must NEVER parrot banned phrases back to the model
        assert.equal(state.craft_nudge.toLowerCase().includes('silence lourd'), false);

        // English mode produces strictly English craft_nudge (zero French bleed)
        const enReplies = [
            'A heavy silence fell across the room. He checked his watch. The night had only just begun.',
            'A heavy silence settled over the deck. She folded the letter. The storm had only just begun.',
        ];
        const enState = analyzeSlopAndCadence(enReplies, null, [], [], 'en');
        assert.ok(enState.ending_streak >= 2);
        assert.ok(enState.craft_nudge && enState.craft_nudge.length > 10);
        assert.equal(detectChatLanguage([enState.craft_nudge], 'fr'), 'en');
        assert.equal(/[éèêëàâùûôîçœ]/i.test(enState.craft_nudge), false);

        // Suppressed bans are filtered out
        const filtered = analyzeSlopAndCadence(replies, null, [], ['silence lourd'], 'fr');
        assert.equal(filtered.dynamic_bans.includes('silence lourd'), false);
    });
});

describe('Prompt Pipeline: trimHistoryStrided & renderGmContext', () => {
    it('trimHistoryStrided preserves static prefix, >= 10 verbatim turns, and tail <gm_context> while dropping in strides', () => {
        const messages = [
            { role: 'system', content: 'STATIC_SYSTEM_PREFIX '.repeat(30) },
            { role: 'system', content: '<style_anchors>ANCHOR</style_anchors>' },
        ];
        for (let i = 0; i < 20; i++) {
            messages.push({
                role: i % 2 === 0 ? 'user' : 'assistant',
                content: `TURN_${i} ` + 'mot '.repeat(60),
            });
        }
        messages.push({ role: 'system', content: '<gm_context>TAIL_STATE</gm_context>' });

        const trimmed = trimHistoryStrided(messages, 1200, { minVerbatimTurns: 10, stride: 4 });
        const keptTurns = trimmed.filter((m) => m.role === 'user' || m.role === 'assistant');

        // Prefix and tail intact
        assert.equal(trimmed[0].content.startsWith('STATIC_SYSTEM_PREFIX'), true);
        assert.equal(trimmed[1].content, '<style_anchors>ANCHOR</style_anchors>');
        assert.equal(trimmed.at(-1).content, '<gm_context>TAIL_STATE</gm_context>');

        // At least 10 verbatim turns preserved, dropped count is a multiple of stride (4)
        assert.ok(keptTurns.length >= 10);
        const dropped = 20 - keptTurns.length;
        assert.ok(dropped > 0 && dropped % 4 === 0, `Expected dropped=${dropped} to be positive multiple of 4`);
        assert.equal(keptTurns.at(-1).content.startsWith('TURN_19'), true);
    });

    it('renderGmContext enforces positive epistemic framing, conditional secret guardrails, Front TTL expiry, and presence toggle', () => {
        const snapshot = {
            chat_id: 'c1',
            seq: 12,
            digest: 'abcd1234',
            scene: {
                ...createEmptySceneState(),
                location: 'Atelier de reliure',
                time: '21h30',
                present_actors: ['Claire', 'Henri'],
                physical_scars: ['vitre fêlée'],
            },
            entities: { ...createEmptyEntityState(), inventory: ['clef de la cave'] },
            slop_state: { ...createEmptySlopState(), craft_nudge: 'Termine sur un geste concret.' },
            scene_boundary: false,
            scribe_model: 'local',
            updated_at: Date.now(),
        };

        const cast = [
            {
                chat_id: 'c1',
                npc_id: 'claire_1',
                name: 'Claire',
                status: 'active',
                culture: 'fr_modern',
                seed: { age_hint: 'trentaine', role_hint: 'relieuse', quirk: 'tapote', voice_tic: 'phrases sèches' },
                agenda: 'Protéger le registre',
                surface_mask: 'calme',
                hidden_motive: 'soupçonne son frère',
                epistemic_blindspot: 'pense que le coffre est encore scellé',
                turns_since_spoke: 3,
                introduced_msg_id: 1,
            },
        ];

        const bench = [
            {
                chat_id: 'c1',
                npc_id: 'bench_1',
                name: 'Gaspard Perrin',
                status: 'bench',
                culture: 'fr_modern',
                seed: { age_hint: 'cinquantaine', role_hint: 'coursier', quirk: 'boite légèrement', voice_tic: 'voix rauque' },
                agenda: null,
                surface_mask: null,
                hidden_motive: null,
                epistemic_blindspot: null,
                turns_since_spoke: 0,
                introduced_msg_id: null,
            },
        ];

        const secretBeat = {
            id: 7,
            chat_id: 'c1',
            seq: 5,
            digest: '11112222',
            kind: 'fact',
            summary: 'Henri a volé le médaillon dans le coffre.',
            evidence_quote: 'Henri glissa le médaillon dans sa poche.',
            entities: ['médaillon', 'coffre'],
            visibility: 'secret',
            witnesses: ['Henri'],
            invalidated_at_msg_id: null,
            created_at: Date.now(),
        };

        const fronts = {
            chat_id: 'c1',
            seq: 10,
            digest: 'abcd1234',
            fronts: {
                ...createEmptyFrontsState(),
                clocks: [{ id: 'enquete', title: 'Enquête de la police', progress: 2, max: 4, stakes: 'perquisition' }],
                pressures: [
                    { id: 'live', title: 'Ronde de nuit', precondition: 'ils restent après 22h', effect: 'un agent frappe', created_msg_id: 100, ttl_turns: 5 },
                    { id: 'expired', title: 'Vieux rendez-vous', precondition: 'midi sonne', effect: 'trop tard', created_msg_id: 50, ttl_turns: 3 },
                ],
                offscreen_log: [],
            },
            updated_at: Date.now(),
        };

        const msgIdToTurnIndex = new Map([
            [50, 2],  // age = 12 - 2 = 10 > ttl 3 -> EXPIRED
            [100, 10], // age = 12 - 10 = 2 <= ttl 5 -> ALIVE
        ]);

        // Case 1 (FR): User talks about unrelated topic -> NO secret guardrail (prevents Pink Elephant leak!)
        const ctxUnrelated = renderGmContext({
            settings: { ...DEFAULT_SETTINGS, enablePresenceBlock: true },
            snapshot,
            fronts,
            cast,
            bench,
            retrievedBeats: [secretBeat],
            latestUserMessage: 'Je verse deux tasses de thé bien chaud.',
            chatLang: 'fr',
            activeTurnIndex: 12,
            msgIdToTurnIndex,
        });
        assert.ok(ctxUnrelated.includes('Référence passive du MJ uniquement'));
        assert.ok(ctxUnrelated.includes('ne termine jamais par une question de choix méta'));
        assert.ok(ctxUnrelated.includes("Pour quelqu'un qui prétend être X"));
        assert.ok(ctxUnrelated.includes('Atelier de reliure'));
        assert.ok(ctxUnrelated.includes('Claire [Spotlight due]'));
        assert.ok(ctxUnrelated.includes('perspective limitée : pense que le coffre est encore scellé'));
        assert.equal(ctxUnrelated.includes('Garde-fou épistémique'), false);
        assert.ok(ctxUnrelated.includes('Ronde de nuit'));
        assert.equal(ctxUnrelated.includes('Vieux rendez-vous'), false);
        assert.ok(ctxUnrelated.includes('Règle de nommage'));
        assert.ok(ctxUnrelated.includes('Gaspard Perrin'));
        assert.equal(ctxUnrelated.includes('(coursier)'), false, 'Spare names must be bare without profession parentheticals');
        assert.equal(ctxUnrelated.includes('Note de rythme : Note de rythme'), false);

        // Case 2 (FR): User mentions "médaillon" -> secret guardrail ACTIVATES specifically for oblivious Claire
        const ctxTriggered = renderGmContext({
            settings: { ...DEFAULT_SETTINGS, enablePresenceBlock: true },
            snapshot,
            fronts,
            cast,
            bench,
            retrievedBeats: [secretBeat],
            latestUserMessage: 'Où est passé le médaillon ?',
            chatLang: 'fr',
            activeTurnIndex: 12,
            msgIdToTurnIndex,
        });
        assert.ok(ctxTriggered.includes('Garde-fou épistémique'));
        assert.ok(ctxTriggered.includes('Claire'));

        // Case 3 (FR): enablePresenceBlock: false (coexistence with presence-ledger)
        const ctxNoPresence = renderGmContext({
            settings: { ...DEFAULT_SETTINGS, enablePresenceBlock: false },
            snapshot,
            fronts,
            cast,
            bench,
            retrievedBeats: [secretBeat],
            latestUserMessage: 'Où est passé le médaillon ?',
            chatLang: 'fr',
            activeTurnIndex: 12,
            msgIdToTurnIndex,
        });
        assert.equal(ctxNoPresence.includes('Scène actuelle :'), false);
        assert.equal(ctxNoPresence.includes('perspective limitée'), false);
        assert.equal(ctxNoPresence.includes('Garde-fou épistémique'), false);
        assert.ok(ctxNoPresence.includes('Ronde de nuit'));
    });

    it('detectChatLanguage + EN mode produce ZERO French bleed across gm_context, anchors, archive, bench, and legacy DB rows', () => {
        // 1. Language detection accuracy & fallback
        assert.equal(
            detectChatLanguage([
                "She leaned against the rain-slicked railing and didn't look back.",
                'We walked down to the café by the harbor, where the ferry was waiting.',
            ]),
            'en',
        );
        assert.equal(
            detectChatLanguage([
                "[Lieu : Quai Nord | Présents : Claire]\nShe opened the door and checked the hallway carefully.",
            ]),
            'en',
        );
        assert.equal(
            detectChatLanguage([
                "Elle posa la lettre sur la table sans un mot. Il n'avait jamais vu son regard aussi froid.",
            ]),
            'fr',
        );
        assert.equal(detectChatLanguage(['', '...', '1234']), 'en');
        assert.equal(detectChatLanguage(['ok'], 'en'), 'en');

        // 2. English Casting Oracle seeds have strictly English roles/quirks/voice_tics
        const rng = seededRng(777);
        const enSeed = generateNpcSeed('fr_modern', [], rng, 'en');
        assert.equal(NAME_POOLS.fr_modern.rolesEn.includes(enSeed.seed.role_hint), true);
        assert.equal(/[éèêëàâùûôîçœ]/i.test(enSeed.seed.quirk), false);
        assert.equal(/[éèêëàâùûôîçœ]/i.test(enSeed.seed.voice_tic), false);

        // 3. EN prompt rendering with legacy French craft_nudge and legacy French role_hint stored in SQLite
        const enSnap = {
            chat_id: 'en1',
            seq: 8,
            digest: 'deadbeef',
            scene: {
                ...createEmptySceneState(),
                location: 'Harbor Warehouse',
                time: '11:15 PM',
                weather: 'cold drizzle',
                present_actors: ['Nora', 'Tom'],
                physical_scars: ['cracked skylight'],
            },
            entities: { ...createEmptyEntityState(), inventory: ['brass key'] },
            slop_state: {
                ...createEmptySlopState(),
                // Legacy French craft_nudge persisted before patch -> MUST be suppressed in EN mode!
                craft_nudge: 'termine cette réponse de façon nette sur une réplique ou un geste concret, sans phrase de conclusion dramatique.',
            },
            scene_boundary: false,
            scribe_model: 'local',
            updated_at: Date.now(),
        };

        const enCast = [
            {
                chat_id: 'en1',
                npc_id: 'nora_1',
                name: 'Nora',
                status: 'active',
                culture: 'european_noir',
                seed: { age_hint: 'mid-30s', role_hint: 'customs clerk', quirk: 'checks her watch', voice_tic: 'clip sentences' },
                agenda: 'Recover the manifest',
                surface_mask: 'composed',
                hidden_motive: 'covering for her brother',
                epistemic_blindspot: 'assumes the locker is still sealed',
                turns_since_spoke: 2,
                introduced_msg_id: 1,
            },
        ];

        const legacyFrBench = [
            {
                chat_id: 'en1',
                npc_id: 'legacy_1',
                name: 'Mireille Perrin',
                status: 'bench',
                culture: 'fr_modern',
                // Legacy French role_hint from pre-patch SQLite!
                seed: { age_hint: 'trentaine', role_hint: 'pharmacien', quirk: 'tapote', voice_tic: 'sec' },
                agenda: null,
                surface_mask: null,
                hidden_motive: null,
                epistemic_blindspot: null,
                turns_since_spoke: 0,
                introduced_msg_id: null,
            },
            {
                chat_id: 'en1',
                npc_id: 'legacy_2',
                name: 'Benoît Caron',
                status: 'bench',
                culture: 'fr_modern',
                seed: { age_hint: 'quarantaine', role_hint: 'infirmière', quirk: 'soupire', voice_tic: 'doux' },
                agenda: null,
                surface_mask: null,
                hidden_motive: null,
                epistemic_blindspot: null,
                turns_since_spoke: 0,
                introduced_msg_id: null,
            },
        ];

        const enSecretBeat = {
            id: 9,
            chat_id: 'en1',
            seq: 4,
            digest: 'aaaa1111',
            kind: 'fact',
            summary: 'Tom took the brass key from the locker.',
            evidence_quote: 'Tom slipped the brass key into his coat.',
            entities: ['brass key', 'locker'],
            visibility: 'secret',
            witnesses: ['Tom'],
            invalidated_at_msg_id: null,
            created_at: Date.now(),
        };

        const enFronts = {
            chat_id: 'en1',
            seq: 6,
            digest: 'deadbeef',
            fronts: {
                clocks: [{ id: 'patrol', title: 'Dock Patrol', progress: 2, max: 4, stakes: 'warehouse search' }],
                pressures: [
                    { id: 'rain', title: 'Shift Change', precondition: 'they linger past midnight', effect: 'guards unlock the south gate', created_msg_id: 10, ttl_turns: 6 },
                ],
                offscreen_log: [{ msg_id: 10, summary: 'The ferry departed early.', actors: ['Harbormaster'] }],
            },
            updated_at: Date.now(),
        };

        const gmEn = renderGmContext({
            settings: { ...DEFAULT_SETTINGS, enablePresenceBlock: true },
            snapshot: enSnap,
            fronts: enFronts,
            cast: enCast,
            bench: legacyFrBench,
            retrievedBeats: [enSecretBeat],
            latestUserMessage: 'Did anyone touch the brass key?',
            chatLang: 'en',
            activeTurnIndex: 8,
            msgIdToTurnIndex: new Map([[10, 6]]),
        });

        const anchorsEn = renderStyleAnchors([{ seq: 2, text: 'Rain hissed on the iron roof.', note: 'Terse rhythm' }], 'en');
        const archiveEn = renderArchive([
            {
                id: 1,
                chat_id: 'en1',
                seq: 3,
                digest: 'abcd',
                kind: 'scene_summary',
                summary: 'Nora met Tom by the north slipway.',
                evidence_quote: 'Nora waited.',
                entities: ['Nora'],
                visibility: 'public',
                witnesses: ['Nora', 'Tom'],
                invalidated_at_msg_id: null,
                created_at: Date.now(),
            },
        ], 'en');

        // Passive-reference & 1-question max / player-agency header + role-free bare Naming rule line
        assert.ok(gmEn.includes('Passive GM reference only'));
        assert.ok(gmEn.includes('never end with a meta choice question'));
        assert.ok(gmEn.includes('For someone who claims to be X'));
        assert.ok(gmEn.includes('Naming rule (if ANY new unnamed extra/reporter/bystander is named'));
        assert.ok(gmEn.includes('Mireille Perrin, Benoît Caron'));
        assert.equal(gmEn.includes('(pharmacist)'), false, 'Bare spare names must not attach fixed professions');
        assert.equal(gmEn.includes('(nurse)'), false, 'Bare spare names must not attach fixed professions');
        assert.ok(gmEn.includes('Epistemic boundary:'));

        // ZERO French bleed anywhere in EN blocks!
        const combinedEn = `${anchorsEn}\n${archiveEn}\n${gmEn}`;
        for (const forbiddenFr of [
            'Scène actuelle',
            'Lieu :',
            'Présents en scène',
            'Figurants disponibles',
            'Noms de réserve',
            'Note de rythme',
            'Garde-fou épistémique',
            'perspective limitée',
            'Horloge «',
            'Pression «',
            'Chronique des scènes',
            'Extraits de référence',
            'Tour #',
            'pharmacien',
            'infirmière',
            'termine cette réponse',
        ]) {
            assert.equal(combinedEn.includes(forbiddenFr), false, `French bleed found in EN prompt: "${forbiddenFr}"`);
        }
    });
});

describe('Scribe & Showrunner parsers / mergers', () => {
    it('parseScribeJson strips <think> & markdown fences and drops beats missing evidence_quote', () => {
        const raw = `<think>Reasoning about extraction...</think>
\`\`\`json
{
  "scene": {
    "location": "Gare Saint-Lazare",
    "time": "07h15",
    "weather": "bruine",
    "present_actors": ["Claire", "Benoît"],
    "physical_scars_added": ["valise déchirée"],
    "physical_scars_resolved": []
  },
  "inventory_added": ["billet de train"],
  "inventory_removed": [],
  "beats": [
    {
      "kind": "fact",
      "summary": "Claire a acheté un billet pour Rouen.",
      "evidence_quote": "Elle glissa le billet pour Rouen dans son manteau.",
      "entities": ["Claire", "Rouen"],
      "visibility": "scene",
      "witnesses": ["Claire", "Benoît"]
    },
    {
      "kind": "beat",
      "summary": "Hallucinated beat with empty quote",
      "evidence_quote": "   ",
      "entities": ["fantôme"],
      "visibility": "public",
      "witnesses": []
    }
  ],
  "used_bench_npc_names": [],
  "speaking_actors": ["Claire"],
  "scene_boundary": false,
  "state_changed": true,
  "micro_tropes": ["silence pesant"]
}
\`\`\``;

        const parsed = parseScribeJson(raw);
        assert.ok(parsed);
        assert.equal(parsed.scene.location, 'Gare Saint-Lazare');
        assert.equal(parsed.beats.length, 1);
        assert.equal(parsed.beats[0].summary, 'Claire a acheté un billet pour Rouen.');
        assert.deepEqual(parsed.inventory_added, ['billet de train']);
    });

    it('mergeFrontsState expires old or orphaned Pressures using immutable msgIds', () => {
        const prev = {
            clocks: [{ id: 'c1', title: 'Piste policière', progress: 1, max: 4, stakes: 'arrestation' }],
            pressures: [
                { id: 'old', title: 'Expired', precondition: 'a', effect: 'b', created_msg_id: 10, ttl_turns: 3 },
                { id: 'orphan', title: 'Deleted branch', precondition: 'a', effect: 'b', created_msg_id: 999, ttl_turns: 10 },
                { id: 'alive', title: 'Still Active', precondition: 'a', effect: 'b', created_msg_id: 20, ttl_turns: 6 },
            ],
            offscreen_log: [
                { msg_id: 20, summary: 'Rumeur au port', actors: ['Marc'] },
                { msg_id: 999, summary: 'Orphan event', actors: [] },
            ],
        };

        const activeMsgIds = new Set([10, 20, 30]);
        const msgIdToIndex = new Map([[10, 1], [20, 5], [30, 8]]);

        const merged = mergeFrontsState(
            prev,
            {
                scene_summary: '',
                clocks: [{ id: 'c1', title: 'Piste policière', progress: 2, max: 4, stakes: 'arrestation' }],
                pressures: [{ id: 'new_p', title: 'New Pressure', precondition: 'x', effect: 'y', ttl_turns: 4 }],
                npc_updates: [],
                offscreen_events: [{ summary: 'Le maire ferme le pont', actors: ['Maire'] }],
            },
            30,
            activeMsgIds,
            msgIdToIndex,
            8,
        );

        assert.equal(merged.clocks[0].progress, 2);
        const ids = merged.pressures.map((p) => p.id);
        assert.deepEqual(ids.sort(), ['alive', 'new_p']);
        assert.equal(merged.pressures.find((p) => p.id === 'new_p').created_msg_id, 30);
        assert.equal(merged.offscreen_log.some((e) => e.msg_id === 999), false);
        assert.equal(merged.offscreen_log.length, 2);
    });

    it('parseScribeJson & parseShowrunnerJson handle orphan </think>, unclosed <think>, decoy JSON, and flattened Scribe root', () => {
        // 1. Orphan </think> (pre-opened chat template) with decoy JSON inside reasoning
        const orphanScribe = `Let me check the schema: {"scene":{"location":"WRONG_DECOY","present_actors":[]}}
Actually the real location is Harbor Office.
</think>
{"scene":{"location":"Harbor Office","time":"09:00","weather":"clear","present_actors":["Nora"],"physical_scars_added":[],"physical_scars_resolved":[]},"beats":[{"kind":"fact","summary":"Nora locked the safe.","evidence_quote":"She spun the dial shut.","entities":["Nora","safe"],"visibility":"scene","witnesses":["Nora"]}]}`;

        const parsedOrphan = parseScribeJson(orphanScribe);
        assert.ok(parsedOrphan);
        assert.equal(parsedOrphan.scene.location, 'Harbor Office');
        assert.equal(parsedOrphan.beats.length, 1);

        // 2. Flattened root (no nested `scene` key)
        const flattened = parseScribeJson(
            '{"location":"Old Pier","time":"dusk","present_actors":["Tom","Nora"],"state_changed":true}',
        );
        assert.ok(flattened);
        assert.equal(flattened.scene.location, 'Old Pier');
        assert.deepEqual(flattened.scene.present_actors, ['Tom', 'Nora']);

        // 3. Unclosed <think> with no preceding JSON -> null
        assert.equal(parseScribeJson('<think>Thinking forever {"scene":{"location":"nope"}}'), null);

        // 4. Showrunner: orphan </think> + decoy object in prose, last valid wins
        const orphanShowrunner = `Considering {"note":"unrelated"} and {"clocks":[{"title":"Old"}]}
</think>
Here is a quick note {"debug":true} followed by the payload:
\`\`\`json
{"scene_summary":"Nora confronted the customs officer.","clocks":[{"id":"audit","title":"Port Audit","progress":3,"max":4,"stakes":"seizure"}],"pressures":[],"npc_updates":[],"offscreen_events":[]}
\`\`\``;
        const parsedSr = parseShowrunnerJson(orphanShowrunner);
        assert.ok(parsedSr);
        assert.equal(parsedSr.scene_summary, 'Nora confronted the customs officer.');
        assert.equal(parsedSr.clocks.length, 1);
        assert.equal(parsedSr.clocks[0].title, 'Port Audit');
    });

    it('callDirectLinuxScribe & callDirectLinuxShowrunner send cache_prompt:true + Qwen4 dual no-think kwargs (no reasoning_budget) + stream:true, handle HTTP 500 Jinja fallback + tier cache, and parse/fast-abort SSE streams', async () => {
        const origFetch = globalThis.fetch;
        clearScribeEndpointTierCache();
        clearShowrunnerEndpointTierCache();
        try {
            // Test 1: Scribe 5-tier ladder with HTTP 400 + HTTP 500 Jinja Exception: Conflicting thinking settings
            const sentBodies = [];
            globalThis.fetch = async (_url, init) => {
                const body = JSON.parse(init.body);
                sentBodies.push(body);
                if (sentBodies.length === 1) {
                    // Reject Tier 0 (json_object + dual kwargs) with HTTP 400
                    return { ok: false, status: 400, headers: new Headers(), text: async () => 'unsupported response_format' };
                }
                if (sentBodies.length === 2) {
                    // Reject Tier 1 (plain + dual kwargs) with HTTP 400
                    return { ok: false, status: 400, headers: new Headers(), text: async () => 'unsupported reasoning_effort' };
                }
                if (sentBodies.length === 3) {
                    // Reject Tier 2 (enable_thinking: false alone) with exact Qwen4 HTTP 500 Jinja exception!
                    return {
                        ok: false,
                        status: 500,
                        headers: new Headers(),
                        text: async () =>
                            '{"error":{"code":500,"message":"Error: Jinja Exception: Conflicting thinking settings"}}',
                    };
                }
                return {
                    ok: true,
                    status: 200,
                    headers: new Headers({ 'content-type': 'application/json' }),
                    text: async () =>
                        JSON.stringify({
                            choices: [{ finish_reason: 'stop', message: { content: '{"scene":{"location":"Dock"}}' } }],
                        }),
                };
            };

            const out = await callDirectLinuxScribe('http://127.0.0.1:8081/v1', 'qwen4-35b-a3b', [
                { role: 'user', content: 'extract' },
            ]);
            assert.equal(out, '{"scene":{"location":"Dock"}}');
            assert.equal(sentBodies.length, 4);

            // Tier 0: json_object + BOTH enable_thinking:false & reasoning_effort:'off' + cache_prompt:true + NO reasoning_budget + stream:true + max_tokens 2048
            assert.equal(sentBodies[0].response_format?.type, 'json_object');
            assert.deepEqual(sentBodies[0].chat_template_kwargs, { enable_thinking: false, reasoning_effort: 'off' });
            assert.equal(sentBodies[0].cache_prompt, true);
            assert.equal('reasoning_budget' in sentBodies[0], false);
            assert.equal(sentBodies[0].stream, true);
            assert.equal(sentBodies[0].max_tokens, 2048);

            // Tier 1: plain JSON (no response_format / no GBNF) + both kwargs + cache_prompt:true
            assert.equal('response_format' in sentBodies[1], false);
            assert.deepEqual(sentBodies[1].chat_template_kwargs, { enable_thinking: false, reasoning_effort: 'off' });
            assert.equal(sentBodies[1].cache_prompt, true);

            // Tier 2: json_object + enable_thinking only (rejected with HTTP 500 Jinja)
            assert.deepEqual(sentBodies[2].chat_template_kwargs, { enable_thinking: false });

            // Tier 3: json_object only (pure OpenAI compatible) -> SUCCEEDS & CACHED
            assert.equal(sentBodies[3].response_format?.type, 'json_object');
            assert.equal('reasoning_budget' in sentBodies[3], false);
            assert.equal('chat_template_kwargs' in sentBodies[3], false);

            // Second call jumps straight to cached Tier 3 (1 request only!)
            const callsBefore = sentBodies.length;
            const outCached = await callDirectLinuxScribe('http://127.0.0.1:8081/v1', 'qwen4-35b-a3b', [
                { role: 'user', content: 'extract again' },
            ]);
            assert.equal(outCached, '{"scene":{"location":"Dock"}}');
            assert.equal(sentBodies.length, callsBefore + 1);

            // Non-template HTTP 500 fails fast without retrying through ladder
            clearScribeEndpointTierCache();
            let oomCalls = 0;
            globalThis.fetch = async () => {
                oomCalls++;
                return { ok: false, status: 500, headers: new Headers(), text: async () => 'CUDA out of memory' };
            };
            await assert.rejects(() =>
                callDirectLinuxScribe('http://127.0.0.1:8081/v1', 'qwen4-35b-a3b', [
                    { role: 'user', content: 'extract' },
                ]),
            );
            assert.equal(oomCalls, 1);

            // Test 2: SSE streaming with live onProgress callback (including prefill status)
            clearScribeEndpointTierCache();
            const progressMsgs = [];
            const sseStream = new ReadableStream({
                start(controller) {
                    const enc = new TextEncoder();
                    controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"{\\"scene\\":{\\"loc"}}]}\n\n'));
                    controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"ation\\":\\"Pier\\"}"}}]}\n\n'));
                    controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"}"},"finish_reason":"stop"}]}\n\n'));
                    controller.enqueue(enc.encode('data: [DONE]\n\n'));
                    controller.close();
                },
            });
            globalThis.fetch = async () => ({
                ok: true,
                status: 200,
                headers: new Headers({ 'content-type': 'text/event-stream; charset=utf-8' }),
                body: sseStream,
            });

            const sseOut = await callDirectLinuxScribe(
                'http://127.0.0.1:8081/v1',
                'qwen4-35b-a3b',
                [{ role: 'user', content: 'extract sse' }],
                undefined,
                { onProgress: (m) => progressMsgs.push(m) },
            );
            assert.equal(sseOut, '{"scene":{"location":"Pier"}}');
            assert.ok(progressMsgs.some((m) => /préfill/i.test(m)), `Expected prefill progress message, got ${JSON.stringify(progressMsgs)}`);

            // Test 3: SSE fast-abort when reasoning_content > 1800 chars with 0 visible content
            clearShowrunnerEndpointTierCache();
            let srBody = null;
            let chunksPulled = 0;
            const runawayStream = new ReadableStream({
                pull(controller) {
                    chunksPulled++;
                    const enc = new TextEncoder();
                    const chunk = JSON.stringify({
                        choices: [{ delta: { reasoning_content: 'r'.repeat(500) } }],
                    });
                    controller.enqueue(enc.encode(`data: ${chunk}\n\n`));
                    if (chunksPulled > 20) controller.close();
                },
            });
            globalThis.fetch = async (_url, init) => {
                srBody = JSON.parse(init.body);
                return {
                    ok: true,
                    status: 200,
                    headers: new Headers({ 'content-type': 'text/event-stream' }),
                    body: runawayStream,
                };
            };

            await assert.rejects(
                () =>
                    callDirectLinuxShowrunner('http://127.0.0.1:8081/v1', 'qwen4-35b-a3b', [
                        { role: 'user', content: 'analyze' },
                    ]),
                (err) => {
                    assert.ok(/reasoning_chars=\d+/.test(err.message), `Expected reasoning_chars in error: ${err.message}`);
                    return true;
                },
            );
            assert.ok(chunksPulled <= 6, `Expected fast-abort around 1800 reasoning chars, pulled ${chunksPulled} chunks`);
            assert.equal(srBody.max_tokens, 3072);
            assert.equal(srBody.cache_prompt, true);
            assert.equal(srBody.stream, true);
            assert.equal('reasoning_budget' in srBody, false);
            assert.deepEqual(srBody.chat_template_kwargs, { enable_thinking: false, reasoning_effort: 'off' });

            // Test 4: Network fetch error wraps target endpoint URL clearly
            clearScribeEndpointTierCache();
            globalThis.fetch = async () => {
                throw new Error('ECONNREFUSED');
            };
            await assert.rejects(
                () =>
                    callDirectLinuxScribe('http://127.0.0.1:8081/v1', 'qwen4-35b-a3b', [
                        { role: 'user', content: 'extract' },
                    ]),
                (err) => {
                    assert.ok(err.message.includes('http://127.0.0.1:8081/v1/chat/completions'), `Missing endpoint in: ${err.message}`);
                    assert.ok(err.message.includes('ECONNREFUSED'));
                    return true;
                },
            );
        } finally {
            clearScribeEndpointTierCache();
            clearShowrunnerEndpointTierCache();
            globalThis.fetch = origFetch;
        }
    });

    it('parseShowrunnerJson & parseScribeJson auto-repair truncated JSON outputs across mid-string, trailing-colon, and mid-primitive cutoffs', () => {
        // 1. Showrunner truncated mid-string inside npc_updates (exact live failure pattern)
        const truncatedShowrunner = `{"scene_summary":"The medical bay scene closes with Tom and Nova sharing burgers after the diagnostic scan.","clocks":[{"id":"clinic_audit","title":"Clinic Audit","progress":2,"max":4,"stakes":"loss of access"}],"pressures":[{"id":"curfew","title":"Station Curfew","precondition":"they stay past 23:00","effect":"security patrols sweep the wing","ttl_turns":6}],"npc_updates":[{"name":"Nova","agenda":"Keep her neural calibration stable","surface_mask":"dry humor","hidden_motive":"hiding the phantom echo","epistemic_blindspot":"unaware Tom saw the diagnostic log"},{"name":"Dr. Reyes","agenda":"File the anomaly report before shif`;

        const recoveredSr = parseShowrunnerJson(truncatedShowrunner);
        assert.ok(recoveredSr, 'Expected truncated Showrunner JSON to be auto-repaired');
        assert.ok(recoveredSr.scene_summary?.includes('medical bay scene closes'));
        assert.equal(recoveredSr.clocks.length, 1);
        assert.equal(recoveredSr.clocks[0].title, 'Clinic Audit');
        assert.equal(recoveredSr.pressures.length, 1);
        assert.ok(recoveredSr.npc_updates.length >= 1);
        assert.equal(recoveredSr.npc_updates[0].name, 'Nova');

        // 2. Showrunner truncated right after a colon
        const truncatedColon = `{"scene_summary":"Brief summary.","clocks":[{"id":"c1","title":"Watch","progress":1,"max":4,"stakes":`;
        const recoveredColon = parseShowrunnerJson(truncatedColon);
        assert.ok(recoveredColon);
        assert.equal(recoveredColon.scene_summary, 'Brief summary.');

        // 3. Scribe truncated mid-array / mid-boolean
        const truncatedScribe = `{"scene":{"location":"Medical Bay","time":"22:10","weather":"sterile hum","present_actors":["Tom","Nova"],"physical_scars_added":[],"physical_scars_resolved":[]},"beats":[{"kind":"fact","summary":"Nova finished her burger.","evidence_quote":"She tossed the wrapper into the bin.","entities":["Nova"],"visibility":"scene","witnesses":["Tom","Nova"]}],"state_changed":tru`;
        const recoveredScribe = parseScribeJson(truncatedScribe);
        assert.ok(recoveredScribe, 'Expected truncated Scribe JSON to be auto-repaired');
        assert.equal(recoveredScribe.scene.location, 'Medical Bay');
        assert.equal(recoveredScribe.beats.length, 1);
        assert.equal(recoveredScribe.beats[0].summary, 'Nova finished her burger.');
    });

    it('SSE reader returns immediately on [DONE] keep-alive sockets, early-stops on trailing/runaway whitespace, and reports diagnostic timeout / partial salvage', async () => {
        const origFetch = globalThis.fetch;
        clearScribeEndpointTierCache();
        clearShowrunnerEndpointTierCache();
        try {
            // 1. Keep-alive SSE socket that sends [DONE] and NEVER closes
            let keepAliveCanceled = false;
            const keepAliveStream = new ReadableStream({
                start(controller) {
                    const enc = new TextEncoder();
                    controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"{\\"scene\\":{\\"location\\":\\"KeepAliveDock\\"}}"}}]}\n\n'));
                    controller.enqueue(enc.encode('data: [DONE]\n\n'));
                    // Intentionally never call controller.close()!
                },
                cancel() {
                    keepAliveCanceled = true;
                },
            });
            globalThis.fetch = async () => ({
                ok: true,
                status: 200,
                headers: new Headers({ 'content-type': 'text/event-stream' }),
                body: keepAliveStream,
            });

            const t0 = Date.now();
            const keepAliveOut = await callDirectLinuxScribe(
                'http://127.0.0.1:8081/v1',
                'qwen4-35b-a3b',
                [{ role: 'user', content: 'extract' }],
                undefined,
                { timeoutMs: 2000 },
            );
            assert.equal(keepAliveOut, '{"scene":{"location":"KeepAliveDock"}}');
            assert.equal(keepAliveCanceled, true, 'Expected keep-alive reader to be canceled immediately on [DONE]');
            assert.ok(Date.now() - t0 < 500, 'Expected immediate return on [DONE], not timeout');

            // 2. Completed JSON followed by endless trailing newlines (no [DONE], no close)
            let wsChunks = 0;
            const trailingWsStream = new ReadableStream({
                pull(controller) {
                    wsChunks++;
                    const enc = new TextEncoder();
                    const chunkText = wsChunks === 1 ? '{"scene":{"location":"EarlyStopBay"}}' : '\n\n\n\n\n\n';
                    const payload = JSON.stringify({ choices: [{ delta: { content: chunkText } }] });
                    controller.enqueue(enc.encode(`data: ${payload}\n\n`));
                },
            });
            globalThis.fetch = async () => ({
                ok: true,
                status: 200,
                headers: new Headers({ 'content-type': 'text/event-stream' }),
                body: trailingWsStream,
            });

            const earlyOut = await callDirectLinuxScribe(
                'http://127.0.0.1:8081/v1',
                'qwen4-35b-a3b',
                [{ role: 'user', content: 'extract' }],
                undefined,
                { timeoutMs: 2000 },
            );
            assert.equal(parseScribeJson(earlyOut)?.scene.location, 'EarlyStopBay');
            assert.ok(wsChunks <= 8, `Expected early-stop on trailing whitespace after completed JSON, pulled ${wsChunks}`);

            // 3. Mid-JSON runaway whitespace loop (> 250 spaces) -> early-stops & salvages via repairTruncatedJson
            let runawayChunks = 0;
            const runawayWsStream = new ReadableStream({
                pull(controller) {
                    runawayChunks++;
                    const enc = new TextEncoder();
                    const chunkText =
                        runawayChunks === 1
                            ? '{"scene_summary":"Tom and Nova left the bay.","clocks":[{"id":"c1","title":"Audit","progress":2,"max":4,"stakes":"access"}],"pressures":['
                            : ' '.repeat(70);
                    const payload = JSON.stringify({ choices: [{ delta: { content: chunkText } }] });
                    controller.enqueue(enc.encode(`data: ${payload}\n\n`));
                },
            });
            globalThis.fetch = async () => ({
                ok: true,
                status: 200,
                headers: new Headers({ 'content-type': 'text/event-stream' }),
                body: runawayWsStream,
            });

            const runawayOut = await callDirectLinuxShowrunner(
                'http://127.0.0.1:8081/v1',
                'qwen4-35b-a3b',
                [{ role: 'user', content: 'analyze' }],
                undefined,
                { timeoutMs: 2000 },
            );
            const salvagedRunaway = parseShowrunnerJson(runawayOut);
            assert.ok(salvagedRunaway);
            assert.equal(salvagedRunaway.scene_summary, 'Tom and Nova left the bay.');
            assert.equal(salvagedRunaway.clocks[0].title, 'Audit');
            assert.ok(runawayChunks <= 8, `Expected runaway whitespace stop, pulled ${runawayChunks}`);

            // 4a. Connecting timeout reports phase=connecting + tier + content_chars
            clearScribeEndpointTierCache();
            globalThis.fetch = async (_url, init) =>
                new Promise((_resolve, reject) => {
                    init.signal.addEventListener('abort', () => reject(init.signal.reason ?? new Error('aborted')), { once: true });
                });
            await assert.rejects(
                () =>
                    callDirectLinuxScribe(
                        'http://127.0.0.1:8081/v1',
                        'qwen4-35b-a3b',
                        [{ role: 'user', content: 'extract' }],
                        undefined,
                        { timeoutMs: 50 },
                    ),
                (err) => {
                    assert.ok(err.message.includes('phase=connecting'), `Expected phase=connecting in: ${err.message}`);
                    assert.ok(err.message.includes('tier=0'), `Expected tier=0 in: ${err.message}`);
                    assert.ok(err.message.includes('content_chars=0'), `Expected content_chars=0 in: ${err.message}`);
                    assert.ok(/elapsed_ms=\d+/.test(err.message), `Expected elapsed_ms in: ${err.message}`);
                    assert.ok(err.message.includes('raw_chunks=0'), `Expected raw_chunks=0 in: ${err.message}`);
                    return true;
                },
            );

            // 4c. Tier 0 first-token stall (0 tokens for firstTokenTimeoutMs) auto-falls back to Tier 1 (plain JSON without GBNF) & caches Tier 1!
            clearScribeEndpointTierCache();
            const stallBodies = [];
            const stallProgress = [];
            globalThis.fetch = async (_url, init) => {
                const body = JSON.parse(init.body);
                stallBodies.push(body);
                if (body.response_format?.type === 'json_object') {
                    // Simulate Tier 0 GBNF stall: HTTP 200 SSE that emits 0 tokens forever
                    return {
                        ok: true,
                        status: 200,
                        headers: new Headers({ 'content-type': 'text/event-stream' }),
                        body: new ReadableStream({ start() {} }),
                    };
                }
                // Tier 1 (plain JSON without GBNF) responds immediately!
                return {
                    ok: true,
                    status: 200,
                    headers: new Headers({ 'content-type': 'text/event-stream' }),
                    body: new ReadableStream({
                        start(controller) {
                            const enc = new TextEncoder();
                            controller.enqueue(
                                enc.encode('data: {"choices":[{"delta":{"content":"{\\"scene\\":{\\"location\\":\\"Tier1PlainDock\\"}}"}}]}\n\n'),
                            );
                            controller.enqueue(enc.encode('data: [DONE]\n\n'));
                            controller.close();
                        },
                    }),
                };
            };

            const fallbackOut = await callDirectLinuxScribe(
                'http://127.0.0.1:8081/v1',
                'qwen4-35b-a3b',
                [{ role: 'user', content: 'extract' }],
                undefined,
                { timeoutMs: 2000, firstTokenTimeoutMs: 50, onProgress: (m) => stallProgress.push(m) },
            );
            assert.equal(parseScribeJson(fallbackOut)?.scene.location, 'Tier1PlainDock');
            assert.equal(stallBodies.length, 2, 'Expected Tier 0 stall -> automatic Tier 1 retry');
            assert.equal(stallBodies[0].response_format?.type, 'json_object');
            assert.equal('response_format' in stallBodies[1], false);
            assert.ok(stallProgress.some((m) => /Tier 1/i.test(m)), `Expected Tier 1 fallback progress note, got ${JSON.stringify(stallProgress)}`);

            // Subsequent call must hit cached Tier 1 directly (1 request only, zero stall!)
            const beforeCachedTier1 = stallBodies.length;
            const cachedTier1Out = await callDirectLinuxScribe(
                'http://127.0.0.1:8081/v1',
                'qwen4-35b-a3b',
                [{ role: 'user', content: 'extract again' }],
                undefined,
                { timeoutMs: 2000, firstTokenTimeoutMs: 50 },
            );
            assert.equal(parseScribeJson(cachedTier1Out)?.scene.location, 'Tier1PlainDock');
            assert.equal(stallBodies.length, beforeCachedTier1 + 1);
            assert.equal('response_format' in stallBodies.at(-1), false);

            // 4b. Mid-stream timeout with >= 80 chars of partial JSON salvages the partial content cleanly
            const stallingStream = new ReadableStream({
                start(controller) {
                    const enc = new TextEncoder();
                    const partial =
                        '{"scene":{"location":"Stalled Hangar","time":"23:00","weather":"fog","present_actors":["Tom","Nova"]},"beats":[{"kind":"fact","summary":"Door jammed.","evidence_quote":"The bolt snapped."';
                    const payload = JSON.stringify({ choices: [{ delta: { content: partial } }] });
                    controller.enqueue(enc.encode(`data: ${payload}\n\n`));
                    // Stall forever without sending more bytes or closing
                },
            });
            globalThis.fetch = async () => ({
                ok: true,
                status: 200,
                headers: new Headers({ 'content-type': 'text/event-stream' }),
                body: stallingStream,
            });
            const salvagedTimeout = await callDirectLinuxScribe(
                'http://127.0.0.1:8081/v1',
                'qwen4-35b-a3b',
                [{ role: 'user', content: 'extract' }],
                undefined,
                { timeoutMs: 70 },
            );
            assert.equal(parseScribeJson(salvagedTimeout)?.scene.location, 'Stalled Hangar');
        } finally {
            clearScribeEndpointTierCache();
            clearShowrunnerEndpointTierCache();
            globalThis.fetch = origFetch;
        }
    });
});

describe('v1.1 Upgrades: Cloud Anti-Slop, Versioned Psychology, Directives, Momentum, i18n & /cmd', () => {
    it('slop-auditor detects "Not X. Not Y. Just Z" contrast cadence and isolated *word* italic loops in EN & FR', () => {
        const contrastRepliesEn = [
            'He stood at the sink. Not anger. Not fear. Just tired arithmetic.',
            'She folded the coat. Not grief, just quiet resignation.',
        ];
        const contrastStateEn = analyzeSlopAndCadence(contrastRepliesEn, null, [], [], 'en');
        assert.ok(contrastStateEn.craft_nudge && contrastStateEn.craft_nudge.length > 15);
        assert.equal(detectChatLanguage([contrastStateEn.craft_nudge], 'fr'), 'en');
        // Zero Pink-Elephant anti-pattern quotes inside craft_nudge!
        assert.equal(/not\s+x/i.test(contrastStateEn.craft_nudge), false, `Pink-Elephant quote found: ${contrastStateEn.craft_nudge}`);
        assert.equal(/just\s+y/i.test(contrastStateEn.craft_nudge), false, `Pink-Elephant quote found: ${contrastStateEn.craft_nudge}`);

        const contrastRepliesFr = [
            'Il ferma le cahier. Pas de colère, juste une fatigue froide.',
            'Elle regarda la vitre. Pas une peur. Juste un calme vide.',
        ];
        const contrastStateFr = analyzeSlopAndCadence(contrastRepliesFr, null, [], [], 'fr');
        assert.ok(contrastStateFr.craft_nudge && contrastStateFr.craft_nudge.length > 15);
        assert.equal(detectChatLanguage([contrastStateFr.craft_nudge], 'en'), 'fr');
        assert.equal(/pas\s+x/i.test(contrastStateFr.craft_nudge), false, `Pink-Elephant quote found: ${contrastStateFr.craft_nudge}`);

        const italicRepliesEn = [
            'She *knew* the door was *locked*, yet she *still* tried the handle.',
            'He *barely* blinked before *stepping* inside.',
        ];
        const italicStateEn = analyzeSlopAndCadence(italicRepliesEn, null, [], [], 'en');
        assert.ok(italicStateEn.craft_nudge && italicStateEn.craft_nudge.length > 15);
        assert.equal(/not\s+x/i.test(italicStateEn.craft_nudge), false);
    });

    it('prompt.ts renders versioned npc_psychology overlay, one-shot pendingDirective, and stall-only scene-momentum cue', () => {
        const snap = {
            chat_id: 'v11',
            seq: 10,
            digest: '1234abcd',
            scene: {
                ...createEmptySceneState(),
                location: 'Kitchen',
                present_actors: ['Nora'],
                turns_in_scene: 6,
                turns_since_delta: 4,
            },
            entities: createEmptyEntityState(),
            slop_state: createEmptySlopState(),
            scene_boundary: false,
            scribe_model: 'local',
            updated_at: Date.now(),
        };

        const dbCast = [
            {
                chat_id: 'v11',
                npc_id: 'nora_1',
                name: 'Nora Halstead',
                status: 'active',
                culture: 'en_modern',
                seed: { age_hint: '30s', role_hint: 'nurse', quirk: 'hums', voice_tic: 'brief' },
                agenda: 'STALE_DB_AGENDA',
                surface_mask: 'STALE_MASK',
                hidden_motive: 'STALE_MOTIVE',
                epistemic_blindspot: 'STALE_BLINDSPOT',
                turns_since_spoke: 0,
                introduced_msg_id: 1,
            },
        ];

        const versionedFronts = {
            chat_id: 'v11',
            seq: 8,
            digest: '1234abcd',
            fronts: {
                clocks: [{ id: 'storm', title: 'Storm Surge', progress: 2, max: 4, stakes: 'flooded cellar' }],
                pressures: [],
                offscreen_log: [],
                npc_psychology: {
                    'nora halstead': {
                        name: 'Nora Halstead',
                        agenda: 'VERSIONED_ROLLBACK_AGENDA',
                        surface_mask: 'calm',
                        hidden_motive: 'hiding the spare key',
                        epistemic_blindspot: 'believes the basement is dry',
                    },
                },
            },
            updated_at: Date.now(),
        };

        const fiveBench = ['Hannah Okafor', 'David Gallagher', 'Priya Nair', 'Owen Kowalski', 'Tessa Morales'].map(
            (name, idx) => ({
                chat_id: 'v11',
                npc_id: `b_${idx}`,
                name,
                status: 'bench',
                culture: 'en_modern',
                seed: { age_hint: '30s', role_hint: 'locksmith', quirk: 'taps', voice_tic: 'dry' },
                agenda: null,
                surface_mask: null,
                hidden_motive: null,
                epistemic_blindspot: null,
                turns_since_spoke: 0,
                introduced_msg_id: null,
            }),
        );

        const renderedEn = renderGmContext({
            settings: { ...DEFAULT_SETTINGS, enablePresenceBlock: true, enableShowrunner: true },
            snapshot: snap,
            fronts: versionedFronts,
            cast: dbCast,
            bench: fiveBench,
            retrievedBeats: [],
            latestUserMessage: 'Hello.',
            chatLang: 'en',
            pendingDirective: 'Make Nora confront Tom about the muddy boots.',
            activeTurnIndex: 10,
            msgIdToTurnIndex: new Map(),
        });

        assert.ok(renderedEn.includes('Immediate director cue (for THIS turn only): Make Nora confront Tom about the muddy boots.'));
        assert.ok(renderedEn.includes('VERSIONED_ROLLBACK_AGENDA'));
        assert.equal(renderedEn.includes('STALE_DB_AGENDA'), false);
        assert.ok(renderedEn.includes('Scene momentum:'));
        // All 5 bare bench names present with ZERO "(locksmith)" parentheticals!
        assert.ok(renderedEn.includes('Hannah Okafor, David Gallagher, Priya Nair, Owen Kowalski, Tessa Morales'));
        assert.equal(renderedEn.includes('(locksmith)'), false);

        // FR directive + momentum check
        const renderedFr = renderGmContext({
            settings: { ...DEFAULT_SETTINGS, enablePresenceBlock: true, enableShowrunner: true },
            snapshot: snap,
            fronts: versionedFronts,
            cast: dbCast,
            bench: [],
            retrievedBeats: [],
            latestUserMessage: 'Bonjour.',
            chatLang: 'fr',
            pendingDirective: 'Fais intervenir Nora maintenant.',
            activeTurnIndex: 10,
            msgIdToTurnIndex: new Map(),
        });
        assert.ok(renderedFr.includes('Directive immédiate du MJ (pour CE tour uniquement) : Fais intervenir Nora maintenant.'));

        // MUST NOT fire Scene momentum during a lively 5-actor press conference (turns_in_scene=7, turns_since_delta=0)!
        const livelyPressConf = renderGmContext({
            settings: { ...DEFAULT_SETTINGS, enablePresenceBlock: true, enableShowrunner: true },
            snapshot: {
                ...snap,
                scene: {
                    ...snap.scene,
                    turns_in_scene: 7,
                    turns_since_delta: 0,
                    present_actors: ['Tom', 'Nova', 'Reporter A', 'Reporter B', 'Moderator'],
                },
            },
            fronts: versionedFronts,
            cast: dbCast,
            bench: [],
            retrievedBeats: [],
            latestUserMessage: 'Next question.',
            chatLang: 'en',
            activeTurnIndex: 10,
            msgIdToTurnIndex: new Map(),
        });
        assert.equal(livelyPressConf.includes('Scene momentum:'), false);

        // MUST NOT fire Scene momentum when > 3 actors are present even if turns_since_delta >= 4
        const crowdedRoom = renderGmContext({
            settings: { ...DEFAULT_SETTINGS, enablePresenceBlock: true, enableShowrunner: true },
            snapshot: {
                ...snap,
                scene: {
                    ...snap.scene,
                    turns_in_scene: 7,
                    turns_since_delta: 5,
                    present_actors: ['Tom', 'Nova', 'Dr. Reyes', 'Guard'],
                },
            },
            fronts: versionedFronts,
            cast: dbCast,
            bench: [],
            retrievedBeats: [],
            latestUserMessage: 'Hello.',
            chatLang: 'en',
            activeTurnIndex: 10,
            msgIdToTurnIndex: new Map(),
        });
        assert.equal(crowdedRoom.includes('Scene momentum:'), false);
    });

    it('showrunner.ts preserves 360-char epistemic_blindspot and merges versioned npc_psychology', () => {
        const longBlindspot =
            'She still believes the harbor ledger was destroyed in last winter’s warehouse fire and has no idea her brother copied the manifest onto microfilm before leaving town for Rotterdam under an assumed name through prolonged nocturnal docks shifts and quiet bribes to the night watchman.';
        assert.ok(longBlindspot.length > 260 && longBlindspot.length <= 360);

        const parsed = parseShowrunnerJson(
            JSON.stringify({
                scene_summary: null,
                clocks: [],
                pressures: [],
                npc_updates: [
                    {
                        name: 'Nora',
                        agenda: 'Keep the clinic running.',
                        surface_mask: 'Composed',
                        hidden_motive: 'Protect her brother',
                        epistemic_blindspot: longBlindspot,
                    },
                ],
                offscreen_events: [],
            }),
        );
        assert.ok(parsed);
        assert.equal(parsed.npc_updates[0].epistemic_blindspot, longBlindspot);

        const merged = mergeFrontsState(
            createEmptyFrontsState(),
            parsed,
            42,
            new Set([42]),
            new Map([[42, 5]]),
            5,
        );
        assert.ok(merged.npc_psychology?.nora);
        assert.equal(merged.npc_psychology.nora.epistemic_blindspot, longBlindspot);
    });

    it('i18n.ts resolves auto/en/fr cleanly with 100% EN/FR key parity and parseComposerDirective handles /cmd & /spotlight', () => {
        assert.equal(resolveUiLang('en'), 'en');
        assert.equal(resolveUiLang('fr'), 'fr');
        assert.ok(['en', 'fr'].includes(resolveUiLang('auto')));
        assert.equal(getCultureLabel('en', 'en_modern'), 'English (Modern)');
        assert.equal(t('en', 'toast.spotlightArmed', { name: 'Nora' }), 'Spotlight armed for Nora (next turn).');
        assert.equal(t('fr', 'toast.spotlightArmed', { name: 'Nora' }), 'Spotlight armé pour Nora (prochain tour).');

        // Verify composer directive parser
        const standaloneCmd = parseComposerDirective('/cmd Bring in a courier with a wet envelope.');
        assert.deepEqual(standaloneCmd, {
            kind: 'cmd',
            directive: 'Bring in a courier with a wet envelope.',
            remainingText: '',
        });

        const standaloneSpot = parseComposerDirective('/spotlight Nora');
        assert.equal(standaloneSpot.kind, 'spotlight');
        assert.equal(standaloneSpot.targetName, 'Nora');
        assert.equal(standaloneSpot.remainingText, '');
        assert.ok(standaloneSpot.directive.includes('Nora'));

        const trailingCmd = parseComposerDirective('I pour two cups of coffee.\n/cmd Make the phone ring.');
        assert.deepEqual(trailingCmd, {
            kind: 'cmd',
            directive: 'Make the phone ring.',
            remainingText: 'I pour two cups of coffee.',
        });

        assert.equal(parseComposerDirective('Just normal roleplay prose.'), null);
    });

    it('scribe.ts mergeScars deduplicates near-duplicate micro-gestures and caps physical_scars to <= 6', () => {
        const merged = mergeScars(
            [
                "Nova's arrhythmia skipping audibly in her own ears",
                "Nova's burned finger pressed harder against the rail",
                "Celestia's suit flickering dim blue",
            ],
            [
                "Nova's arrhythmia skipping again, loud in her own ears",
                "Nova's arrhythmia skipping loud from current surge",
                "Nova's arrhythmia stutters unsynced, loud and alone in her ears",
                "Nova's burned finger dragging across the console",
                "Nova's burned finger throbs",
                "Celestia's suit flickering cold white",
                "Tom's torn jacket sleeve",
                "Cracked podium microphone",
                "Shattered side glass panel",
                "Scorched floor tile",
                "Bent security badge",
            ],
            [],
        );

        assert.ok(merged.length <= 6, `Expected <= 6 scars, got ${merged.length}: ${JSON.stringify(merged)}`);
        const arrhythmiaCount = merged.filter((s) => /arrhythmia/i.test(s)).length;
        const fingerCount = merged.filter((s) => /burned finger/i.test(s)).length;
        const suitCount = merged.filter((s) => /suit flickering/i.test(s)).length;
        assert.ok(arrhythmiaCount <= 1, `Expected <= 1 arrhythmia scar, got ${arrhythmiaCount}`);
        assert.ok(fingerCount <= 1, `Expected <= 1 burned-finger scar, got ${fingerCount}`);
        assert.ok(suitCount <= 1, `Expected <= 1 suit-flickering scar, got ${suitCount}`);
    });

    it('prompt.ts filters banned/duplicate legacy physical_scars and emits clean EN/FR cloud motif-rest cues', () => {
        const novaLegacyScars = [
            "Nova's arrhythmia skipping audibly in her own ears",
            "Nova's arrhythmia skipping again, loud in her own ears",
            "Nova's arrhythmia skipping loud from current surge",
            "Nova's arrhythmia stutters unsynced, loud and alone in her ears",
            "Nova's burned finger pressed harder into her palm",
            "Nova's burned finger dragging over the tabletop",
            "Nova's burned finger throbs",
            "Celestia's suit flickering dimly",
            "Celestia's suit flickering near the collar",
            "Celestia's suit flickering under stage lights",
            "Tom's sprained left ankle",
            "Cracked press-room window",
            "Torn podium banner",
            "Spilled coffee stain on briefing folder",
            "Scratched holo-lens on camera two",
        ];

        const slopState = {
            ...createEmptySlopState(),
            repeated_ngrams: [
                { phrase: 'her arrhythmia', count: 5 },
                { phrase: "*she doesn't", count: 4 },
                { phrase: 'the journalists', count: 4 },
                { phrase: 'burned finger', count: 3 },
                { phrase: "tiger head's", count: 3 },
            ],
            micro_tropes: ['suit flickering'],
            dynamic_bans: [
                'her arrhythmia',
                "*she doesn't",
                'the journalists',
                'burned finger',
                'suit flickering',
                "tiger head's",
                'suppressed motif',
                'cobalt hum', // user-added custom ban not in repeated_ngrams
            ],
        };

        // 1. Direct helper checks
        const restMotifs = selectCloudRestMotifs(slopState, ['suppressed motif'], ['Tom', 'Nova', 'Tiger Head']);
        assert.ok(restMotifs.length >= 2 && restMotifs.length <= 4, `Unexpected restMotifs: ${JSON.stringify(restMotifs)}`);
        assert.ok(restMotifs.includes('cobalt hum'), 'User-added custom ban should be included');
        assert.ok(restMotifs.includes('her arrhythmia') || restMotifs.includes('suit flickering'));
        assert.equal(restMotifs.includes('suppressed motif'), false, 'suppressedBans must be excluded');
        assert.equal(restMotifs.some((m) => m.includes("doesn't")), false, 'Pronoun contraction fragments must be excluded');
        assert.equal(restMotifs.some((m) => /journalists/i.test(m)), false, 'Bare article+noun fragments must be excluded');
        assert.equal(restMotifs.some((m) => /tiger head/i.test(m)), false, 'Actor names must be excluded');

        const cleanedScars = dedupeAndFilterScars(novaLegacyScars, ['her arrhythmia'], true);
        assert.ok(cleanedScars.length <= 5, `Expected <= 5 scars, got ${cleanedScars.length}`);
        assert.equal(cleanedScars.some((s) => /arrhythmia/i.test(s)), false, 'Banned motif scars must be omitted');

        // 2. Full renderGmContext EN check
        const novaSnap = {
            chat_id: 'nova',
            seq: 96,
            digest: 'abc12345',
            scene: {
                ...createEmptySceneState(),
                location: 'Press Auditorium',
                present_actors: ['Tom', 'Nova', 'Tiger Head'],
                physical_scars: novaLegacyScars,
            },
            entities: createEmptyEntityState(),
            slop_state: slopState,
            scene_boundary: false,
            scribe_model: 'local',
            updated_at: Date.now(),
        };

        const gmEn = renderGmContext({
            settings: { ...DEFAULT_SETTINGS, enablePresenceBlock: true, enableSlopAuditor: true },
            snapshot: novaSnap,
            fronts: null,
            cast: [],
            bench: [],
            retrievedBeats: [],
            latestUserMessage: 'I step up to the mic.',
            chatLang: 'en',
            suppressedBans: ['suppressed motif'],
        });

        assert.ok(gmEn.includes('Overused details to rest for the next few turns (use fresh imagery instead):'));
        assert.equal(gmEn.includes('suppressed motif'), false);
        assert.equal(gmEn.includes("*she doesn't"), false);
        // Physical state line itself must NOT contain the banned arrhythmia echo!
        const physicalLine = gmEn.split('\n').find((l) => l.includes('Physical state & lasting marks:')) ?? '';
        assert.equal(/arrhythmia/i.test(physicalLine), false, `Banned arrhythmia leaked into physical scars line: ${physicalLine}`);

        // 3. Full renderGmContext FR check
        const gmFr = renderGmContext({
            settings: { ...DEFAULT_SETTINGS, enablePresenceBlock: true, enableSlopAuditor: true },
            snapshot: novaSnap,
            fronts: null,
            cast: [],
            bench: [],
            retrievedBeats: [],
            latestUserMessage: 'Je m’approche du micro.',
            chatLang: 'fr',
            suppressedBans: ['suppressed motif'],
        });
        assert.ok(gmFr.includes('Détails surexploités à mettre au repos pour les prochains tours (utilise des images neuves) :'));
    });
});

describe('Impersonate POV guard (`prepareImpersonatePrompt`)', () => {
    it('strips <gm_context> and <style_anchors>, elevates user direction into trailing role:user OOC guard naming real scene NPCs', () => {
        const messages = [
            {
                role: 'system',
                content: [
                    'You play ANOTHER CUP OF TEA in an ongoing story with Tom.',
                    '<style_anchors>\nReference excerpts:\n- [Turn #1] "Clara smiled."\n</style_anchors>',
                    '<story_archive>\nChronicle of completed scenes:\n- [Turn #2] They shared tea in the dorm kitchen.\n</story_archive>',
                ].join('\n\n'),
            },
            { role: 'user', content: '"I\'m glad you invited me," *I smile*' },
            { role: 'assistant', content: '*Clara looks down at her mug.*\n\n**Clara:** "It\'s getting late."' },
            {
                role: 'system',
                content: [
                    '<gm_context>\nPassive GM reference only — never chain questions or act/decide for the user.\nSecret motive: hide the key.\n</gm_context>',
                    "It is Tom's turn. Give ONLY their next message, in their own voice, as their reply to ANOTHER CUP OF TEA.",
                    'Follow this direction for what to write, without quoting it back: Suggest watching a movie on the couch together',
                ].join('\n\n'),
            },
        ];

        const out = prepareImpersonatePrompt(messages, {
            userName: 'Tom',
            charName: 'ANOTHER CUP OF TEA',
            chatLang: 'en',
            otherActors: ['Tom', 'Clara'],
            benchNames: ['Martin Gallagher', 'Lauren Park'],
        });

        const joined = out.map((m) => m.content).join('\n---\n');
        assert.equal(joined.includes('<gm_context>'), false);
        assert.equal(joined.includes('never chain questions or act/decide for the user'), false);
        assert.equal(joined.includes('Secret motive'), false);
        assert.equal(joined.includes('<style_anchors>'), false);
        assert.ok(joined.includes('<story_archive>'), 'Archive chronicle should be preserved');
        assert.ok(joined.includes("It is Tom's turn."), 'Sigma impersonateInstruction should be preserved');

        // Final message must be role:'user' OOC turn with real NPC name "Clara", first-person cue, bench names, and elevated user direction
        const last = out[out.length - 1];
        assert.equal(last.role, 'user');
        assert.ok(last.content.includes('[OOC — Player Turn for Tom]'));
        assert.ok(last.content.includes('WRITE STRICTLY AS Tom (THE PLAYER), NEVER AS Clara, ANOTHER CUP OF TEA'));
        assert.ok(last.content.includes('Write in first person ("I" / "my")'));
        assert.ok(last.content.includes('Martin Gallagher, Lauren Park'), 'Ready Bench names should be passed into impersonate guard');
        assert.ok(last.content.includes('USER DIRECTION (MANDATORY — follow this without quoting it back): Suggest watching a movie on the couch together'));
        // Direction should not remain duplicated in the system message
        const sysJoined = out.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
        assert.equal(sysJoined.includes('Suggest watching a movie'), false);
    });

    it('drops standalone <gm_context>/<style_anchors> system messages and appends FR role:user guard when chatLang is fr', () => {
        const messages = [
            { role: 'system', content: '<style_anchors>\nExtraits\n</style_anchors>' },
            { role: 'user', content: 'Je pousse la porte.' },
            { role: 'assistant', content: 'Claire lève les yeux de son établi.' },
            { role: 'system', content: '<gm_context>\nRéférence passive du MJ uniquement\n</gm_context>' },
        ];

        const out = prepareImpersonatePrompt(messages, {
            userName: 'Luc',
            charName: 'Claire',
            chatLang: 'fr',
        });

        assert.equal(out.length, 3); // user, assistant, new trailing user OOC guard
        assert.equal(out[0].role, 'user');
        assert.equal(out[1].role, 'assistant');
        assert.equal(out[2].role, 'user');
        assert.ok(out[2].content.includes('VERROU POV — ÉCRIS STRICTEMENT EN TANT QUE Luc (LE JOUEUR), JAMAIS EN TANT QUE Claire'));
        assert.ok(out[2].content.includes('Écris à la première personne (« je »)'));
        assert.equal(out[2].content.includes('<gm_context>'), false);
    });

    it('falls back to generic labels when userName/charName are empty', () => {
        const en = buildImpersonateGuard({ userName: '', charName: '', chatLang: 'en' });
        assert.ok(en.includes('WRITE STRICTLY AS the user (THE PLAYER), NEVER AS the character'));
        const fr = buildImpersonateGuard({ userName: '', charName: '', chatLang: 'fr' });
        assert.ok(fr.includes('ÉCRIS STRICTEMENT EN TANT QUE le joueur (LE JOUEUR), JAMAIS EN TANT QUE le personnage'));
    });

    it('applyConsecutiveBeatGuard injects user-silence guard ONLY when last turn is assistant (empty Send)', () => {
        const normalAfterUser = [
            { role: 'user', content: 'Hello.' },
            { role: 'system', content: '<gm_context>\nScene\n</gm_context>' },
        ];
        const unchanged = applyConsecutiveBeatGuard(normalAfterUser, {
            userName: 'Tom',
            charName: 'ANOTHER CUP OF TEA',
            chatLang: 'en',
            otherActors: ['Tom', 'Clara'],
        });
        assert.equal(unchanged, normalAfterUser);

        const afterAssistant = [
            { role: 'user', content: 'Hello.' },
            { role: 'assistant', content: 'Clara smiles.' },
            { role: 'system', content: '<gm_context>\nScene\n</gm_context>' },
        ];
        const guarded = applyConsecutiveBeatGuard(afterAssistant, {
            userName: 'Tom',
            charName: 'ANOTHER CUP OF TEA',
            chatLang: 'en',
            otherActors: ['Tom', 'Clara'],
        });
        assert.ok(guarded[2].content.includes('Consecutive character beat: Tom stays silent'));
        assert.ok(guarded[2].content.includes('Write ONLY Clara, ANOTHER CUP OF TEA'));
        assert.ok(guarded[2].content.includes('NEVER write dialogue, actions, thoughts, or decisions for Tom'));
    });

    it('cleanSelectedSlopPhrase trims punctuation/quotes and rejects too-short or too-long selections', () => {
        assert.equal(cleanSelectedSlopPhrase('  "Race you to the door, loser has to pay!"  '), 'Race you to the door, loser has to pay');
        assert.equal(cleanSelectedSlopPhrase('*her arrhythmia*'), 'her arrhythmia');
        assert.equal(cleanSelectedSlopPhrase('hi'), '');
        assert.equal(cleanSelectedSlopPhrase('x'.repeat(130)), '');
    });

    it('detectThirdPartySceneFocus catches split-scene third-party interactions (Celia/Preston case) without false positives', () => {
        assert.equal(extractPrimaryCharName('Celia | THE PERFECT WIFE, THE WRONG HUSBAND'), 'Celia');

        const cast = [
            { name: 'Celia', status: 'active', seed: {} },
            { name: 'Preston Hale', status: 'active', seed: {} },
            { name: 'Officer Miller', status: 'active', seed: {} },
        ];

        // Exact Celia #66 scenario: Tom walks into Preston's office and speaks directly to Preston
        const celiaSplit = detectThirdPartySceneFocus({
            latestUserMessage:
                'I push open the door to the corner office.\n**Tom:** "Preston. Good, you\'re back."\nI drop the folder onto his desk.\n**Tom:** "Also, Mrs. Hale mentioned she tried to reach you."',
            userName: 'Tom',
            charName: 'Celia | THE PERFECT WIFE, THE WRONG HUSBAND',
            cast,
            presentActors: ['Tom', 'Preston Hale', 'Celia'],
        });
        assert.deepEqual(celiaSplit, { targets: ['Preston Hale'], mainCharName: 'Celia' });

        // Render inside <gm_context> (EN): must include Scene focus AND omit Celia's subtext from active characters
        const gmEn = renderGmContext({
            settings: { ...DEFAULT_SETTINGS },
            snapshot: null,
            fronts: null,
            cast: [
                { name: 'Celia', status: 'active', agenda: 'Hide the ledger in the kitchen', seed: {} },
                { name: 'Preston Hale', status: 'active', agenda: 'Keep control of Meridian', seed: {} },
            ],
            bench: [],
            retrievedBeats: [],
            latestUserMessage: '**Tom:** "Preston. Good, you\'re back."',
            userName: 'Tom',
            charName: 'Celia | THE PERFECT WIFE, THE WRONG HUSBAND',
            chatLang: 'en',
        });
        assert.ok(gmEn.includes('Scene focus (IMPORTANT): Tom is currently interacting directly with Preston Hale (separate from Celia)'));
        assert.equal(gmEn.includes('Hide the ledger in the kitchen'), false, 'Absent main char agenda should be hidden on split-scene turn');
        assert.ok(gmEn.includes('Keep control of Meridian'), 'Active third-party NPC agenda should be kept');

        // Trailing role:'user' OOC override
        const overridden = applyThirdPartySceneOverride(
            [{ role: 'user', content: '**Tom:** "Preston. Good, you\'re back."' }],
            { targets: ['Preston Hale'], mainCharName: 'Celia', userName: 'Tom', chatLang: 'en' },
        );
        assert.equal(overridden[overridden.length - 1].role, 'user');
        assert.ok(overridden[overridden.length - 1].content.includes('SCENE OVERRIDE — FOR THIS TURN ONLY, PLAY Preston Hale (NOT Celia)'));

        // Never invent a phantom NPC from dialogue openers like "Alright, ..." or "Seriously, ..."
        assert.equal(
            detectThirdPartySceneFocus({
                latestUserMessage: '"Alright, but no more soul-bearing for the next hour." *I smile*',
                userName: 'Tom',
                charName: 'Celia',
                cast,
            }),
            null,
        );
        assert.equal(
            detectThirdPartySceneFocus({
                latestUserMessage: '"Seriously, you have to see this."',
                userName: 'Tom',
                charName: 'Celia',
                cast,
            }),
            null,
        );

        // French split scene
        const gmFr = renderGmContext({
            settings: { ...DEFAULT_SETTINGS },
            snapshot: null,
            fronts: null,
            cast: [{ name: 'Claire', status: 'active', seed: {} }, { name: 'Laurent', status: 'active', seed: {} }],
            bench: [],
            retrievedBeats: [],
            latestUserMessage: 'Je pousse la porte du bureau de Laurent. « Laurent, on doit parler. »',
            userName: 'Luc',
            charName: 'Claire',
            chatLang: 'fr',
        });
        assert.ok(gmFr.includes('Focus de scène (IMPORTANT) : Luc interagit directement avec Laurent (séparément de Claire)'));

        // Zero false positives: addressing Celia directly or generic dialogue
        assert.equal(
            detectThirdPartySceneFocus({
                latestUserMessage: '"Celia, Preston is lying to us!" *I grab Celia\'s hand*',
                userName: 'Tom',
                charName: 'Celia | THE PERFECT WIFE, THE WRONG HUSBAND',
                cast,
            }),
            null,
        );
        assert.equal(
            detectThirdPartySceneFocus({
                latestUserMessage: '"Well, I guess you\'re right." *I smile*',
                userName: 'Tom',
                charName: 'Celia',
                cast,
            }),
            null,
        );
    });

    it('v1.5.4: stripNotXButYContrast cleans EN/FR rhetorical contrasts without touching dialogue, renderArchive pins origin, and buildRetrievalQuery keeps late anchors', () => {
        // 1. EN period & semicolon contrasts stripped, dialogue preserved
        const sampleEn = [
            '*It’s not a deflection. It’s the most honest answer you could possibly give.*',
            '*This is not seduction. This is worship.*',
            '*It\'s not the armor of the perfect wife; it\'s the quiet confidence of a woman.*',
            '"It\'s not a joke. It\'s a promise," she says.',
        ].join('\n\n');
        const cleanedEn = stripNotXButYContrast(sampleEn);
        assert.equal(cleanedEn.includes('not a deflection'), false);
        assert.ok(cleanedEn.includes('*It’s the most honest answer'));
        assert.equal(cleanedEn.includes('not seduction'), false);
        assert.ok(cleanedEn.includes('*This is worship.*'));
        assert.equal(cleanedEn.includes('not the armor'), false);
        assert.ok(cleanedEn.includes('*It\'s the quiet confidence'));
        assert.ok(cleanedEn.includes('"It\'s not a joke. It\'s a promise,"'), 'Dialogue must never be altered');

        // 2. FR contrast stripped
        const cleanedFr = stripNotXButYContrast('*Ce n’est pas un caprice. C’est une nécessité.*');
        assert.equal(cleanedFr, '*C’est une nécessité.*');

        // 3. renderArchive deduplicates near-identical summaries and pins origin (#1) + newest 11 when > 12 summaries exist
        const manySummaries = [
            { seq: 10, summary: 'Harbor fog hides the arriving freighter and its dockyard manifest.' },
            { seq: 20, summary: 'Museum curator unlocks the basement vault holding forged canvases.' },
            { seq: 30, summary: 'Bakery oven breaks down before dawn during a heavy blizzard.' },
            { seq: 40, summary: 'Station guard inspects commuter tickets near the southbound platform.' },
            { seq: 50, summary: 'Rooftop antenna snaps loose while electricians rewire the transmitter.' },
            { seq: 60, summary: 'Library archivists recover waterlogged ledgers from the flooded cellar.' },
            { seq: 70, summary: 'Courthouse clerks postpone the hearing pending ballistic forensics.' },
            { seq: 80, summary: 'Stadium spotlights flicker out mid-match as sirens echo outside.' },
            { seq: 90, summary: 'Theater director cancels rehearsal after discovering torn costumes.' },
            { seq: 100, summary: 'Vineyard owners debate selling the eastern hillside parcel.' },
            { seq: 110, summary: 'Workshop apprentice welds the cracked brass valve shut.' },
            { seq: 120, summary: 'Market vendors pack awnings hurriedly ahead of the hailstorm.' },
            { seq: 130, summary: 'Balcony planters shatter onto the courtyard cobblestones below.' },
            { seq: 140, summary: 'Ferry captain delays boarding until coastguard flares subside.' },
            { seq: 150, summary: 'Hospital triage overflows following the downtown substation outage.' },
            { seq: 285, summary: 'Celia and Tom solidify their romantic alliance in the car before Agent Philips calls.' },
            { seq: 287, summary: 'Celia and Tom solidify their romantic alliance in the car before Agent Philips calls.' },
            { seq: 291, summary: 'Celia and Tom solidify their romantic alliance in the car just before Agent Philips calls.' },
        ];
        const archive = renderArchive(manySummaries, 'en');
        assert.ok(archive.includes('[Turn #10] Harbor fog'), 'Origin summary must stay pinned');
        assert.ok(archive.includes('[Turn #291]'), 'Latest phrasing of duplicate cluster must be kept');
        assert.equal(archive.includes('[Turn #285]'), false, 'Earlier duplicate summary must be collapsed');
        assert.equal(archive.includes('[Turn #287]'), false, 'Earlier duplicate summary must be collapsed');
        assert.equal(archive.includes('[Turn #20] Museum curator'), false, 'Old middle summary should roll off');

        // 4. buildRetrievalQuery keeps late concrete anchors ("lemon", "tart") on Celia #211
        const msg211 =
            '"I don\'t know, he\'s like you, one of the rare people who manages to make me want to eat dessert. I usually hate oriental pastries, but his aren\'t sweet and sticky like most of them... Balanced, like that lemon tart you do" *I smile to her*';
        const q = buildRetrievalQuery(msg211, null);
        assert.ok(q.includes('lemon'), `Expected "lemon" in retrieval query, got: ${q}`);
        assert.ok(q.includes('tart'), `Expected "tart" in retrieval query, got: ${q}`);
    });
});
