import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './_load-ts.mjs';

const { parseNextBeatsJson, buildNextBeatsMessages } = await loadTs('src/server/next-beats.ts');

describe('Maestro Next Beats (`src/server/next-beats.ts`)', () => {
    it('parses valid JSON, strips <think>/fences, repairs truncation, fills missing directive, and caps at 3', () => {
        const raw = [
            '<think>Brainstorming grounded beats...</think>',
            '```json',
            JSON.stringify({
                beats: [
                    { title: 'FBI knocks early', emoji: '🚨', beat: 'Agent Philips calls with news from the Sommelier.', directive: 'Have Agent Philips call Tom about Preston.' },
                    { title: 'Boardroom leak', emoji: '📉', beat: 'Celia receives an encrypted board alert.' },
                    { title: 'Quiet confession', emoji: '🍷', beat: 'Celia asks Tom what happens after tonight.' },
                    { title: 'Extra fourth beat', emoji: '✨', beat: 'Should be ignored.' },
                ],
            }),
            '```',
        ].join('\n');

        const parsed = parseNextBeatsJson(raw);
        assert.equal(parsed.length, 3);
        assert.equal(parsed[0].title, 'FBI knocks early');
        assert.equal(parsed[0].directive, 'Have Agent Philips call Tom about Preston.');
        assert.equal(parsed[1].directive, 'Celia receives an encrypted board alert.', 'Missing directive must default to beat');

        // Truncated JSON repair
        const truncated = '{"beats":[{"title":"Phone buzzes","emoji":"📱","beat":"Preston tries calling from the police car."';
        const repaired = parseNextBeatsJson(truncated);
        assert.equal(repaired.length, 1);
        assert.equal(repaired[0].title, 'Phone buzzes');
    });

    it('buildNextBeatsMessages packs origin + recent archive, active Fronts/Clocks/offscreen, and active Cast in EN and FR', () => {
        const archiveSummaries = [
            { seq: 12, summary: 'Celia and Tom bond over her lemon tart in the penthouse kitchen.' },
            { seq: 290, summary: 'They drive to Santa Barbara after freezing Preston’s accounts.' },
        ];
        const snapshot = {
            scene: {
                location: 'Beach house living room',
                time: 'Evening',
                weather: 'Cool breeze',
                present_actors: ['Tom', 'Celia'],
                physical_scars: [],
                turns_in_scene: 12,
                turns_since_delta: 4,
                turns_since_showrunner: 1,
            },
            entities: { inventory: ['two glasses of wine'], items_in_scene: [], characters: {} },
        };
        const fronts = {
            fronts: {
                clocks: [{ id: 'c1', title: "Preston's Suspicion", progress: 3, max: 4, stakes: 'FBI pickup in motion' }],
                pressures: [{ id: 'p1', title: 'Board vote', precondition: 'morning arrives', effect: 'Celia faces scrutiny', created_msg_id: 1, ttl_turns: 4 }],
                offscreen_log: [{ msg_id: 2, summary: 'Agent Philips coordinates the Sommelier pickup.', actors: ['Agent Philips'] }],
                npc_psychology: {
                    celia: { name: 'Celia', agenda: 'Protect her autonomy', surface_mask: 'Composed', hidden_motive: 'Stay with Tom', epistemic_blindspot: '' },
                },
            },
        };
        const activeCast = [
            { name: 'Celia', status: 'active', agenda: '', hidden_motive: '', turns_since_spoke: 0 },
            { name: 'Agent Philips', status: 'active', agenda: 'Arrest Preston', hidden_motive: '', turns_since_spoke: 4 },
        ];

        const enMsgs = buildNextBeatsMessages({
            style: 'stakes',
            chatLang: 'en',
            charName: 'Celia',
            userName: 'Tom',
            storyBible: { premise: 'A trophy wife and right-hand man conspire.' },
            archiveSummaries,
            snapshot,
            fronts,
            activeCast,
            recentTranscript: 'Tom: You are amazing.\nCelia: Duly noted.',
            fence: (t) => `\`\`\`\n${t}\n\`\`\``,
        });

        assert.equal(enMsgs.length, 2);
        assert.ok(enMsgs[0].content.includes('RAISE THE STAKES'));
        assert.ok(enMsgs[1].content.includes('lemon tart'), 'Archive origin must be included');
        assert.ok(enMsgs[1].content.includes("Preston's Suspicion"), 'Active clock must be included');
        assert.ok(enMsgs[1].content.includes('Agent Philips coordinates the Sommelier pickup.'), 'Offscreen event must be included');
        assert.ok(enMsgs[1].content.includes('Stay with Tom'), 'Active cast hidden motive must be included');

        const frMsgs = buildNextBeatsMessages({
            style: 'twist',
            chatLang: 'fr',
            charName: 'Claire',
            userName: 'Luc',
            storyBible: null,
            archiveSummaries: [{ seq: 4, summary: 'Rencontre à la librairie.' }],
            snapshot: null,
            fronts: null,
            activeCast: [],
            recentTranscript: 'Luc: On y va.',
            fence: (t) => `\`\`\`\n${t}\n\`\`\``,
        });
        assert.ok(frMsgs[0].content.includes('IMPRÉVU'));
        assert.ok(frMsgs[0].content.includes('FRANÇAIS'));
        assert.ok(frMsgs[1].content.includes('Rencontre à la librairie.'));
    });
});
