import type { Database } from 'sigma-extensions';
import { TABLES } from '../shared/constants.ts';

/**
 * Append-only SQLite migrations executed once per Project Sigma library database.
 * All tables are strictly prefixed `x_rp_maestro_`.
 *
 * Cascade & immutability contract (#32):
 * - `(chat_id, seq)` foreign keys use `ON DELETE CASCADE ON UPDATE CASCADE` so
 *   message deletions automatically renumber `seq` and purge orphaned rows.
 * - Cross-turn temporal references (`invalidated_at_msg_id`, `introduced_msg_id`)
 *   reference Project Sigma's immutable `chat_messages.id` instead of mutable `seq`.
 * - `x_rp_maestro_beats_fts` is keyed on immutable `x_rp_maestro_beats.id` via
 *   triggers so `ON UPDATE CASCADE` on `seq` never desynchronizes the FTS5 index.
 */
export const migrations: ReadonlyArray<string | ((db: Database) => void)> = [
    // Migration 0: Core versioned tables
    `
    CREATE TABLE IF NOT EXISTS ${TABLES.snapshots} (
        chat_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        digest TEXT NOT NULL,
        scene_json TEXT NOT NULL,
        entities_json TEXT NOT NULL,
        slop_state_json TEXT NOT NULL,
        scene_boundary INTEGER NOT NULL DEFAULT 0,
        scribe_model TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, seq, digest),
        FOREIGN KEY (chat_id, seq) REFERENCES chat_messages(chat_id, seq)
            ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ${TABLES.beats} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        digest TEXT NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        evidence_quote TEXT NOT NULL,
        entities_json TEXT NOT NULL,
        visibility TEXT NOT NULL,
        witnesses_json TEXT NOT NULL,
        invalidated_at_msg_id INTEGER,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (chat_id, seq) REFERENCES chat_messages(chat_id, seq)
            ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE INDEX IF NOT EXISTS x_rp_maestro_beats_chat_seq_idx
        ON ${TABLES.beats}(chat_id, seq, digest);

    CREATE TABLE IF NOT EXISTS ${TABLES.cast} (
        chat_id TEXT NOT NULL,
        npc_id TEXT NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        culture TEXT NOT NULL,
        seed_json TEXT NOT NULL,
        agenda TEXT,
        surface_mask TEXT,
        hidden_motive TEXT,
        epistemic_blindspot TEXT,
        turns_since_spoke INTEGER NOT NULL DEFAULT 0,
        introduced_msg_id INTEGER,
        introduced_digest TEXT,
        PRIMARY KEY (chat_id, npc_id),
        FOREIGN KEY (chat_id) REFERENCES chats(id)
            ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS x_rp_maestro_cast_chat_status_idx
        ON ${TABLES.cast}(chat_id, status);

    CREATE TABLE IF NOT EXISTS ${TABLES.goldenTurns} (
        chat_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        digest TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, seq, digest),
        FOREIGN KEY (chat_id, seq) REFERENCES chat_messages(chat_id, seq)
            ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ${TABLES.fronts} (
        chat_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        digest TEXT NOT NULL,
        fronts_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, seq, digest),
        FOREIGN KEY (chat_id, seq) REFERENCES chat_messages(chat_id, seq)
            ON DELETE CASCADE ON UPDATE CASCADE
    );
    `,

    // Migration 1: Feature-detected FTS5 virtual table + sync triggers keyed on immutable `id`
    (db: Database) => {
        try {
            db.exec(`
                CREATE VIRTUAL TABLE IF NOT EXISTS ${TABLES.beatsFts} USING fts5(
                    summary,
                    evidence_quote,
                    entities_json,
                    content='${TABLES.beats}',
                    content_rowid='id',
                    tokenize='unicode61 remove_diacritics 2'
                );

                CREATE TRIGGER IF NOT EXISTS x_rp_maestro_beats_ai
                AFTER INSERT ON ${TABLES.beats} BEGIN
                    INSERT INTO ${TABLES.beatsFts}(rowid, summary, evidence_quote, entities_json)
                    VALUES (new.id, new.summary, new.evidence_quote, new.entities_json);
                END;

                CREATE TRIGGER IF NOT EXISTS x_rp_maestro_beats_ad
                AFTER DELETE ON ${TABLES.beats} BEGIN
                    INSERT INTO ${TABLES.beatsFts}(${TABLES.beatsFts}, rowid, summary, evidence_quote, entities_json)
                    VALUES ('delete', old.id, old.summary, old.evidence_quote, old.entities_json);
                END;

                CREATE TRIGGER IF NOT EXISTS x_rp_maestro_beats_au
                AFTER UPDATE OF summary, evidence_quote, entities_json ON ${TABLES.beats} BEGIN
                    INSERT INTO ${TABLES.beatsFts}(${TABLES.beatsFts}, rowid, summary, evidence_quote, entities_json)
                    VALUES ('delete', old.id, old.summary, old.evidence_quote, old.entities_json);
                    INSERT INTO ${TABLES.beatsFts}(rowid, summary, evidence_quote, entities_json)
                    VALUES (new.id, new.summary, new.evidence_quote, new.entities_json);
                END;
            `);
        } catch {
            // FTS5 unavailable in this SQLite build; searchBeats falls back to JS token-overlap scoring.
        }
    },

    // Migration 2: swipe/edit learning (generated texts seen at reply.final + per-chat phrase stats)
    `
    CREATE TABLE IF NOT EXISTS ${TABLES.generated} (
        chat_id TEXT NOT NULL,
        digest TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, digest),
        FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ${TABLES.phraseStats} (
        chat_id TEXT NOT NULL,
        phrase TEXT NOT NULL,
        rejected INTEGER NOT NULL,
        kept INTEGER NOT NULL,
        PRIMARY KEY (chat_id, phrase),
        FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS x_rp_maestro_phrase_stats_phrase_idx ON ${TABLES.phraseStats}(phrase);
    `,
];
