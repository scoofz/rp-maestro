import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadTs } from './_load-ts.mjs';

const { migrations } = await loadTs('src/server/migrations.ts');
const { expireStaleSceneBeats, pruneDuplicateBeatsAtAnchor, insertBeats, upsertSnapshot } =
    await loadTs('src/server/db.ts');
const { parseShowrunnerJson } = await loadTs('src/server/showrunner.ts');
const { parseTidyExpireIds, buildTidyBatchMessages } = await loadTs('src/server/memory-tidy.ts');
const { createEmptyEntityState, createEmptySlopState, createEmptySceneState } =
    await loadTs('src/shared/types.ts');

const Database = createRequire('/Volumes/SSD4/Work/Silly Tavern/ProjectSigma/package.json')('better-sqlite3');

function makeDb() {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(`
        CREATE TABLE chats (id TEXT PRIMARY KEY);
        CREATE TABLE chat_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chat_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            data TEXT NOT NULL DEFAULT '{}',
            UNIQUE(chat_id, seq)
        );
    `);
    for (const m of migrations) {
        if (typeof m === 'string') db.exec(m);
        else m(db);
    }
    return db;
}

function addMsg(db, chatId, seq) {
    db.prepare('INSERT INTO chat_messages (chat_id, seq, data) VALUES (?, ?, ?)').run(chatId, seq, '{}');
    return db.prepare('SELECT id FROM chat_messages WHERE chat_id = ? AND seq = ?').get(chatId, seq).id;
}

function addSnap(db, chatId, seq, location, boundary = false) {
    upsertSnapshot(db, {
        chat_id: chatId,
        seq,
        digest: `d${seq}`,
        scene: { ...createEmptySceneState(), location },
        entities: createEmptyEntityState(),
        slop_state: createEmptySlopState(),
        scene_boundary: boundary,
        scribe_model: 'test',
        updated_at: Date.now(),
    });
}

describe('Memory curation & scene expiration', () => {
    it('expireStaleSceneBeats soft-expires ephemeral beats after 2 location changes while keeping facts, scene_summaries, and recent beats', () => {
        const db = makeDb();
        const chatId = 'chat-curate';
        db.prepare('INSERT INTO chats (id) VALUES (?)').run(chatId);

        addMsg(db, chatId, 2);
        addMsg(db, chatId, 4);
        addMsg(db, chatId, 6);
        const anchorMsgId = addMsg(db, chatId, 8);

        // Location progression: Office (seq 2) -> Kitchen (seq 4) -> Beach house (seq 6) -> Beach house (seq 8)
        // Changes walking backwards from seq 8:
        //   8: beach house (prevLoc = beach house)
        //   6: beach house (same)
        //   4: kitchen (change #1)
        //   2: office (change #2 -> cutoffSeq = 2)
        addSnap(db, chatId, 2, 'Office');
        addSnap(db, chatId, 4, 'Kitchen');
        addSnap(db, chatId, 6, 'Beach house');
        addSnap(db, chatId, 8, 'Beach house');

        insertBeats(db, [
            {
                chat_id: chatId, seq: 2, digest: 'd2', kind: 'beat',
                summary: 'Tom loosened his tie in the office.', evidence_quote: 'loosened his tie',
                entities: ['Tom'], visibility: 'scene', witnesses: ['Tom'],
                invalidated_at_msg_id: null, created_at: 1,
            },
            {
                chat_id: chatId, seq: 2, digest: 'd2', kind: 'fact',
                summary: 'Tom promised to protect Celia from Preston.', evidence_quote: 'protect you',
                entities: ['Tom', 'Celia'], visibility: 'private', witnesses: ['Tom', 'Celia'],
                invalidated_at_msg_id: null, created_at: 2,
            },
            {
                chat_id: chatId, seq: 2, digest: 'd2', kind: 'scene_summary',
                summary: 'They sealed an alliance in the office.', evidence_quote: '',
                entities: ['Tom', 'Celia'], visibility: 'scene', witnesses: ['Tom', 'Celia'],
                invalidated_at_msg_id: null, created_at: 3,
            },
            {
                chat_id: chatId, seq: 4, digest: 'd4', kind: 'beat',
                summary: 'Celia rinsed an espresso cup in the kitchen.', evidence_quote: 'rinsed',
                entities: ['Celia'], visibility: 'scene', witnesses: ['Celia'],
                invalidated_at_msg_id: null, created_at: 4,
            },
            {
                chat_id: chatId, seq: 6, digest: 'd6', kind: 'beat',
                summary: 'Celia kicked off her heels on the sofa.', evidence_quote: 'kicked off',
                entities: ['Celia'], visibility: 'scene', witnesses: ['Celia'],
                invalidated_at_msg_id: null, created_at: 5,
            },
        ]);

        const expiredCount = expireStaleSceneBeats(db, chatId, 8, anchorMsgId);
        assert.equal(expiredCount, 1);

        const rows = db
            .prepare('SELECT seq, kind, invalidated_at_msg_id FROM x_rp_maestro_beats WHERE chat_id = ? ORDER BY seq, id')
            .all(chatId);

        assert.equal(rows[0].invalidated_at_msg_id, anchorMsgId, 'Old ephemeral beat at seq 2 must be soft-expired');
        assert.equal(rows[1].invalidated_at_msg_id, null, 'Lasting fact at seq 2 must stay active');
        assert.equal(rows[2].invalidated_at_msg_id, null, 'scene_summary at seq 2 must stay active');
        assert.equal(rows[3].invalidated_at_msg_id, null, 'Previous-location beat at seq 4 must stay active');
        assert.equal(rows[4].invalidated_at_msg_id, null, 'Current-location beat at seq 6 must stay active');
        db.close();
    });

    it('pruneDuplicateBeatsAtAnchor deletes only non-scene_summary beats at exact (seq, digest)', () => {
        const db = makeDb();
        const chatId = 'chat-dedupe';
        db.prepare('INSERT INTO chats (id) VALUES (?)').run(chatId);
        addMsg(db, chatId, 2);
        addMsg(db, chatId, 4);

        insertBeats(db, [
            {
                chat_id: chatId, seq: 2, digest: 'd2', kind: 'beat',
                summary: 'Duplicate beat', evidence_quote: 'x',
                entities: [], visibility: 'scene', witnesses: [],
                invalidated_at_msg_id: null, created_at: 1,
            },
            {
                chat_id: chatId, seq: 2, digest: 'd2', kind: 'fact',
                summary: 'Duplicate fact', evidence_quote: 'y',
                entities: [], visibility: 'scene', witnesses: [],
                invalidated_at_msg_id: null, created_at: 2,
            },
            {
                chat_id: chatId, seq: 2, digest: 'd2', kind: 'scene_summary',
                summary: 'Keep this summary', evidence_quote: '',
                entities: [], visibility: 'scene', witnesses: [],
                invalidated_at_msg_id: null, created_at: 3,
            },
            {
                chat_id: chatId, seq: 2, digest: 'other-swipe', kind: 'beat',
                summary: 'Keep other swipe', evidence_quote: 'z',
                entities: [], visibility: 'scene', witnesses: [],
                invalidated_at_msg_id: null, created_at: 4,
            },
            {
                chat_id: chatId, seq: 4, digest: 'd4', kind: 'beat',
                summary: 'Keep other seq', evidence_quote: 'w',
                entities: [], visibility: 'scene', witnesses: [],
                invalidated_at_msg_id: null, created_at: 5,
            },
        ]);

        pruneDuplicateBeatsAtAnchor(db, chatId, 2, 'd2');
        const remaining = db
            .prepare('SELECT summary FROM x_rp_maestro_beats WHERE chat_id = ? ORDER BY id')
            .all(chatId)
            .map((r) => r.summary);
        assert.deepEqual(remaining, ['Keep this summary', 'Keep other swipe', 'Keep other seq']);
        db.close();
    });

    it('parseShowrunnerJson accepts optional expire_beat_ids (deduped, positive ints, capped at 12) and still accepts outputs without it', () => {
        const withExpire = parseShowrunnerJson(JSON.stringify({
            scene_summary: null,
            clocks: [],
            pressures: [],
            npc_updates: [],
            offscreen_events: [],
            expire_beat_ids: [10, 10, -1, 0, 'bad', '22', 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15],
        }));
        assert.ok(withExpire);
        assert.deepEqual(withExpire.expire_beat_ids, [10, 22, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13]);

        const withoutExpire = parseShowrunnerJson(JSON.stringify({
            scene_summary: null,
            clocks: [],
            pressures: [],
            npc_updates: [],
            offscreen_events: [],
        }));
        assert.ok(withoutExpire);
        assert.equal(withoutExpire.expire_beat_ids, undefined);
    });

    it('parseTidyExpireIds filters strictly to allowedIds, dedupes, strips <think>/fences, and repairs truncation', () => {
        const allowed = new Set([101, 102, 105]);
        const raw = [
            '<think>Reviewing batch...</think>',
            '```json',
            '{"expire_beat_ids": [101, 101, 999, -5, "105", "bad", 102]}',
            '```',
        ].join('\n');
        assert.deepEqual(parseTidyExpireIds(raw, allowed), [101, 105, 102]);

        const truncated = '{"expire_beat_ids": [102, 999';
        assert.deepEqual(parseTidyExpireIds(truncated, allowed), [102]);
    });

    it('buildTidyBatchMessages formats batch items with IDs and current location in EN and FR', () => {
        const batch = [
            { id: 42, seq: 18, kind: 'fact', summary: 'Celia rinsed her espresso cup.' },
            { id: 43, seq: 18, kind: 'fact', summary: 'Tom promised to testify against Preston.' },
        ];
        const fence = (t) => `\`\`\`\n${t}\n\`\`\``;
        const en = buildTidyBatchMessages(batch, 'Kitchen', 'en', fence);
        assert.equal(en.length, 2);
        assert.ok(en[0].content.includes('expire_beat_ids'));
        assert.ok(en[1].content.includes('Current location: Kitchen'));
        assert.ok(en[1].content.includes('[id=42 | #18 | fact] Celia rinsed her espresso cup.'));

        const fr = buildTidyBatchMessages(batch, 'Cuisine', 'fr', fence);
        assert.ok(fr[0].content.includes('RÈGLES STRICTES'));
        assert.ok(fr[1].content.includes('Lieu actuel : Cuisine'));
    });
});
