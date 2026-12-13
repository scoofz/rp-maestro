import type { Database, Message } from 'sigma-extensions';
import { TABLES } from '../shared/constants.ts';
import { STOPWORDS } from '../shared/slop-lists.ts';
import { normalizeForMatch } from './history-scrub.ts';

/**
 * Learns the user's personal slop list from their own choices, deterministically (no LLM):
 * - swipes: on a reply the conversation moved past, the active swipe was kept, the others rejected;
 * - edits: the text RP Maestro saw generated (reply.final) vs the text the user left after editing.
 * Phrases (3–4 word n-grams) that keep showing up in rejected text but not in kept text are learned.
 */

export interface PreferencePair {
    rejected: string;
    kept: string;
    weight: number;
}

export interface PhraseStat {
    phrase: string;
    rejected: number;
    kept: number;
}

interface Row {
    seq: number;
    msg: Message;
}

const NGRAM_SIZES = [3, 4];
const MIN_CONTENT_WORDS = 2;
const EDIT_WEIGHT = 2;
const EDIT_MIN_SIMILARITY = 0.5;
/** Per-chat floor before a phrase is stored (keeps the table small). */
const MIN_REJECTED_PER_CHAT = 2;
/** Global thresholds for a phrase to count as learned. */
export const MIN_REJECTED_TOTAL = 3;
const MAX_KEPT_RATIO = 0.25;
export const MAX_LEARNED_PHRASES = 40;
const MAX_GENERATED_PER_CHAT = 300;

export function phraseNgrams(text: string): Set<string> {
    const words = normalizeForMatch(text).trim().split(' ').filter(Boolean);
    const out = new Set<string>();
    for (const n of NGRAM_SIZES) {
        for (let i = 0; i + n <= words.length; i++) {
            const gram = words.slice(i, i + n);
            const content = gram.filter((w) => w.length > 2 && !STOPWORDS.has(w) && !/^\d+$/.test(w)).length;
            if (content >= MIN_CONTENT_WORDS) out.add(gram.join(' '));
        }
    }
    return out;
}

function wordSet(text: string): Set<string> {
    return new Set(normalizeForMatch(text).trim().split(' ').filter(Boolean));
}

function jaccard(a: Set<string>, b: Set<string>): number {
    if (!a.size || !b.size) return 0;
    let inter = 0;
    for (const w of a) if (b.has(w)) inter++;
    return inter / (a.size + b.size - inter);
}

/**
 * Builds rejected/kept pairs from the chat. Only replies followed by a later message count
 * (the user settled on them). `generated` holds texts seen at reply.final, keyed by digest.
 */
export function collectPairs(
    rows: readonly Row[],
    generated: ReadonlyMap<string, string>,
    digest: (text: string) => string,
): { pairs: PreferencePair[]; keptTexts: string[] } {
    const pairs: PreferencePair[] = [];
    const keptTexts: string[] = [];
    const generatedTexts = [...generated.values()].map((t) => ({ text: t, words: wordSet(t) }));

    for (let i = 0; i < rows.length - 1; i++) {
        const msg = rows[i].msg;
        if (!msg || msg.is_user || msg.is_system) continue;
        const swipes = Array.isArray(msg.swipes) ? msg.swipes.filter((s) => typeof s === 'string') : [];
        const activeIdx = Math.min(Math.max(0, Number(msg.swipe_id) || 0), Math.max(0, swipes.length - 1));
        const kept = (swipes.length > 1 ? swipes[activeIdx] : msg.mes ?? '').trim();
        if (!kept) continue;
        keptTexts.push(kept);

        if (swipes.length > 1) {
            swipes.forEach((s, idx) => {
                const rejected = s.trim();
                if (idx !== activeIdx && rejected && rejected !== kept) pairs.push({ rejected, kept, weight: 1 });
            });
        }

        // Edited: the kept text was never generated as-is, but a generated text is close to it.
        if (generatedTexts.length && !generated.has(digest(kept))) {
            const keptWords = wordSet(kept);
            let best: { text: string; sim: number } | null = null;
            for (const g of generatedTexts) {
                const sim = jaccard(keptWords, g.words);
                if (sim >= EDIT_MIN_SIMILARITY && sim < 1 && (!best || sim > best.sim)) best = { text: g.text, sim };
            }
            if (best) pairs.push({ rejected: best.text, kept, weight: EDIT_WEIGHT });
        }
    }
    return { pairs, keptTexts };
}

/** Phrases present in rejected text but absent from its kept counterpart, with how often kept replies use them anyway. */
export function countPhrases(pairs: readonly PreferencePair[], keptTexts: readonly string[]): PhraseStat[] {
    const rejected = new Map<string, number>();
    for (const p of pairs) {
        const keptGrams = phraseNgrams(p.kept);
        for (const g of phraseNgrams(p.rejected)) {
            if (!keptGrams.has(g)) rejected.set(g, (rejected.get(g) ?? 0) + p.weight);
        }
    }
    const keptNorm = keptTexts.map(normalizeForMatch);
    const out: PhraseStat[] = [];
    for (const [phrase, r] of rejected) {
        if (r < MIN_REJECTED_PER_CHAT) continue;
        const key = ` ${phrase} `;
        out.push({ phrase, rejected: r, kept: keptNorm.filter((t) => t.includes(key)).length });
    }
    return out;
}

/** Keeps the shortest learned form: a 4-gram containing an already learned 3-gram adds nothing. */
export function dedupeLearned(phrases: readonly string[]): string[] {
    const sorted = [...phrases].sort((a, b) => a.length - b.length);
    const out: string[] = [];
    for (const p of sorted) {
        if (!out.some((q) => ` ${p} `.includes(` ${q} `))) out.push(p);
    }
    return out;
}

// --- storage -------------------------------------------------------------------------------

export function recordGenerated(db: Database, chatId: string, digest: string, text: string, now = Date.now()): void {
    db.prepare(
        `INSERT OR REPLACE INTO ${TABLES.generated} (chat_id, digest, text, created_at) VALUES (?, ?, ?, ?)`,
    ).run(chatId, digest, text, now);
    db.prepare(
        `DELETE FROM ${TABLES.generated} WHERE chat_id = ? AND digest NOT IN (
            SELECT digest FROM ${TABLES.generated} WHERE chat_id = ? ORDER BY created_at DESC LIMIT ?
        )`,
    ).run(chatId, chatId, MAX_GENERATED_PER_CHAT);
}

export function listGenerated(db: Database, chatId: string): Map<string, string> {
    const rows = db.prepare(`SELECT digest, text FROM ${TABLES.generated} WHERE chat_id = ?`).all(chatId) as Array<{
        digest: string;
        text: string;
    }>;
    return new Map(rows.map((r) => [String(r.digest), String(r.text)]));
}

export function replacePhraseStats(db: Database, chatId: string, stats: readonly PhraseStat[]): void {
    db.transaction(() => {
        db.prepare(`DELETE FROM ${TABLES.phraseStats} WHERE chat_id = ?`).run(chatId);
        const ins = db.prepare(
            `INSERT INTO ${TABLES.phraseStats} (chat_id, phrase, rejected, kept) VALUES (?, ?, ?, ?)`,
        );
        for (const s of stats) ins.run(chatId, s.phrase, s.rejected, s.kept);
    })();
}

/** The user's learned phrases, across all chats (ponytail: forked chats count their shared history twice). */
export function listLearnedPhrases(db: Database): string[] {
    const rows = db
        .prepare(
            `SELECT phrase, SUM(rejected) AS r, SUM(kept) AS k FROM ${TABLES.phraseStats}
             GROUP BY phrase HAVING r >= ? AND k <= r * ?
             ORDER BY r DESC LIMIT ?`,
        )
        .all(MIN_REJECTED_TOTAL, MAX_KEPT_RATIO, MAX_LEARNED_PHRASES * 2) as Array<{ phrase: string }>;
    return dedupeLearned(rows.map((r) => String(r.phrase))).slice(0, MAX_LEARNED_PHRASES);
}

/** Recomputes one chat's contribution from its messages (idempotent). */
export function relearnChat(
    db: Database,
    chatId: string,
    rows: readonly Row[],
    digest: (text: string) => string,
): void {
    const { pairs, keptTexts } = collectPairs(rows, listGenerated(db, chatId), digest);
    replacePhraseStats(db, chatId, countPhrases(pairs, keptTexts));
}
