import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadTs } from './_load-ts.mjs';

const {
    scrubText,
    scrubHistory,
    selectScrubbableBans,
    stripMetaChoiceEnding,
    STATIC_SCRUB_PHRASES,
    DYNAMIC_SCRUB_RECENT_REPLIES,
} = await loadTs('src/server/history-scrub.ts');
const { THEATRICAL_ENDING_PATTERNS } = await loadTs('src/shared/slop-lists.ts');
const { collectPairs, countPhrases, dedupeLearned, phraseNgrams, recordGenerated, replacePhraseStats, listLearnedPhrases, relearnChat } =
    await loadTs('src/server/swipe-learning.ts');
const { migrations } = await loadTs('src/server/migrations.ts');

// Same better-sqlite3 as the Sigma host test (RP Maestro has no runtime dependencies of its own).
const Database = createRequire('/Volumes/SSD4/Work/Silly Tavern/ProjectSigma/package.json')('better-sqlite3');

const P = STATIC_SCRUB_PHRASES;

describe('scrubText', () => {
    it('drops short narration carrying a cliché, keeps the rest', () => {
        assert.equal(scrubText('She stepped inside. Her breath hitched. The door closed.', P), 'She stepped inside. The door closed.');
    });

    it('never touches dialogue', () => {
        const t = '"My breath hitched," she joked. He laughed.';
        assert.equal(scrubText(t, P), t);
        const fr = '— Un frisson parcourut mon dos, avoua-t-elle.\nIl sourit.';
        assert.equal(scrubText(fr, P), fr);
    });

    it('handles French narration', () => {
        assert.equal(scrubText('Un frisson parcourut son échine. Elle ouvrit la porte.', P), 'Elle ouvrit la porte.');
    });

    it('only cuts the cliché clause out of a long sentence', () => {
        const t =
            'He slid the brass key across the scarred counter of the old pawnshop, his jaw clenched, and waited for the clerk to name a price for the ring he had carried since the war.';
        const out = scrubText(t, P);
        assert.ok(!out.includes('jaw clenched'));
        assert.ok(out.includes('brass key') && out.includes('since the war'));
    });

    it('returns the original rather than an empty reply', () => {
        assert.equal(scrubText('Her breath hitched.', P), 'Her breath hitched.');
    });

    it('keeps paragraphs', () => {
        assert.equal(scrubText('Rain fell.\n\nHer breath hitched. She ran.', P), 'Rain fell.\n\nShe ran.');
    });
});

describe('scrubHistory', () => {
    const cliche = 'Her breath hitched. She waited.';
    it('only rewrites assistant replies, and spares the one being continued', () => {
        const msgs = [
            { role: 'system', content: cliche },
            { role: 'user', content: cliche },
            { role: 'assistant', content: cliche },
            { role: 'assistant', content: cliche },
        ];
        const out = scrubHistory(msgs, P, [], { keepLastAssistant: true });
        assert.equal(out[0].content, cliche);
        assert.equal(out[1].content, cliche);
        assert.equal(out[2].content, 'She waited.');
        assert.equal(out[3].content, cliche);
    });

    it('applies per-turn bans only to the newest replies (cache-stable prefix)', () => {
        const reply = 'The neon hummed overhead. She waited.';
        const msgs = Array.from({ length: DYNAMIC_SCRUB_RECENT_REPLIES + 2 }, () => ({ role: 'assistant', content: reply }));
        const out = scrubHistory(msgs, P, ['neon hummed']);
        assert.equal(out[0].content, reply);
        assert.equal(out[1].content, reply);
        assert.equal(out.at(-1).content, 'She waited.');
    });
});

const digest = (t) => `d:${t.trim()}`;
const user = (mes) => ({ seq: 0, msg: { is_user: true, mes } });

describe('collectPairs', () => {
    it('pairs rejected swipes with the kept one, only once the chat moved on', () => {
        const rows = [
            { seq: 0, msg: { mes: 'B', swipes: ['A', 'B', 'C'], swipe_id: 1 } },
            user('next'),
            { seq: 2, msg: { mes: 'Y', swipes: ['X', 'Y'], swipe_id: 1 } }, // last: not settled
        ];
        const { pairs, keptTexts } = collectPairs(rows, new Map(), digest);
        assert.deepEqual(pairs.map((p) => [p.rejected, p.kept]), [['A', 'B'], ['C', 'B']]);
        assert.deepEqual(keptTexts, ['B']);
    });

    it('detects an edit against the generated text, with double weight', () => {
        const generated = 'The tavern was loud and the air thick with smoke as Mara counted her coins slowly.';
        const edited = 'The tavern was loud as Mara counted her coins slowly.';
        const rows = [{ seq: 0, msg: { mes: edited } }, user('ok')];
        const { pairs } = collectPairs(rows, new Map([[digest(generated), generated]]), digest);
        assert.deepEqual(pairs, [{ rejected: generated, kept: edited, weight: 2 }]);
    });

    it('ignores replies that were kept exactly as generated', () => {
        const text = 'Mara counted her coins.';
        const rows = [{ seq: 0, msg: { mes: text } }, user('ok')];
        assert.equal(collectPairs(rows, new Map([[digest(text), text]]), digest).pairs.length, 0);
    });
});

describe('phrase counting', () => {
    it('counts phrases in rejected text missing from the kept text', () => {
        const pairs = [
            { rejected: 'Her eyes sparkling with mischief, Mara smiled.', kept: 'Mara shrugged.', weight: 1 },
            { rejected: 'Eyes sparkling with mischief, he nodded.', kept: 'He nodded.', weight: 1 },
        ];
        const stats = countPhrases(pairs, ['Mara shrugged.', 'He nodded.']);
        const s = stats.find((x) => x.phrase === 'eyes sparkling with mischief');
        assert.deepEqual(s, { phrase: 'eyes sparkling with mischief', rejected: 2, kept: 0 });
    });

    it('skips function-word n-grams and keeps the shortest learned form', () => {
        assert.ok(!phraseNgrams('and then she was in the').size);
        assert.deepEqual(dedupeLearned(['sparkling with mischief now', 'sparkling with mischief']), ['sparkling with mischief']);
    });
});

describe('learning storage (SQLite)', () => {
    const db = new Database(':memory:');
    db.exec("CREATE TABLE chats (id TEXT PRIMARY KEY); INSERT INTO chats VALUES ('c1'), ('c2'), ('c3');");
    db.exec(migrations[2]);

    it('learns a phrase rejected 3+ times across chats, unless kept replies use it too', () => {
        replacePhraseStats(db, 'c1', [
            { phrase: 'sparkling with mischief', rejected: 2, kept: 0 },
            { phrase: 'counted her coins', rejected: 4, kept: 3 },
        ]);
        replacePhraseStats(db, 'c2', [{ phrase: 'sparkling with mischief', rejected: 2, kept: 0 }]);
        assert.deepEqual(listLearnedPhrases(db), ['sparkling with mischief']);
        replacePhraseStats(db, 'c2', []); // idempotent recompute replaces, never accumulates
        assert.deepEqual(listLearnedPhrases(db), []);
    });

    it('relearns a chat end-to-end from swipes', () => {
        const swipe = (kept, ...rejected) => ({ msg: { mes: kept, swipes: [kept, ...rejected], swipe_id: 0 } });
        const rows = [];
        for (let i = 0; i < 3; i++) {
            rows.push(swipe(`Reply ${i} plain.`, `Reply ${i}, her eyes sparkling with mischief.`), user('go'));
        }
        rows.forEach((r, i) => (r.seq = i));
        recordGenerated(db, 'c3', 'x', 'unused');
        relearnChat(db, 'c3', rows, digest);
        // Deduped to its shortest learned form (the 3-gram inside the 4-gram).
        assert.ok(listLearnedPhrases(db).includes('sparkling with mischief'), listLearnedPhrases(db).join(' | '));
    });
});

describe('meta choice question endings', () => {
    it('drops a closing narrator choice question (EN/FR)', () => {
        assert.equal(stripMetaChoiceEnding('Mara pockets the coin. Does she follow him or stay at the bar?'), 'Mara pockets the coin.');
        assert.equal(stripMetaChoiceEnding('Mara empoche la pièce. Va-t-elle le suivre ou rester au bar ?'), 'Mara empoche la pièce.');
        assert.equal(stripMetaChoiceEnding('La porte grince. Est-ce qu’il entre ou fait demi-tour ?'), 'La porte grince.');
    });

    it('keeps in-world dialogue questions and question-only replies', () => {
        for (const t of [
            'Mara leans in. "Do you want the room or the stable?"',
            'Mara se penche.\n— Veux-tu la chambre ou l’écurie ?',
            'Does she follow him or stay at the bar?',
            'Mara pockets the coin and waits.',
        ]) assert.equal(stripMetaChoiceEnding(t), t);
    });

    it('is applied by scrubHistory and counted as a theatrical ending', () => {
        const out = scrubHistory([{ role: 'assistant', content: 'Rain fell. Will he answer or walk away?' }], P, []);
        assert.equal(out[0].content, 'Rain fell.');
        assert.ok(THEATRICAL_ENDING_PATTERNS.some((re) => re.test('Rain fell. Will he answer or walk away?')));
        assert.ok(!THEATRICAL_ENDING_PATTERNS.some((re) => re.test('Rain fell. "Will you answer or walk away?"')));
    });
});

describe('selectScrubbableBans', () => {
    it('drops syntax, bare article+noun, names and location words; keeps style motifs', () => {
        const bans = ['the corridor', 'down the corridor', "she didn't", 'Mara Voss', 'Mara smiled', 'the dim corridor', 'dim corridor light', 'neon hummed overhead', 'sparkling with mischief'];
        assert.deepEqual(
            selectScrubbableBans(bans, ['sparkling with mischief'], ['Mara Voss', 'Player'], 'The Corridor, level 3'),
            // 'dim corridor light' keeps 2 style words beyond the location word: a real repeated description.
            ['dim corridor light', 'neon hummed overhead'],
        );
    });
});
