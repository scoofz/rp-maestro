import type { PromptMessage } from 'sigma-extensions';
import {
    buildTokenSet,
    cleanMotifLabel,
    foldText,
    isNoisyMotif,
    motifContentWords,
} from '../shared/motif-filter.ts';
import { KNOWN_SLOP_PHRASES, META_CHOICE_ENDING_RE } from '../shared/slop-lists.ts';

/**
 * History de-slopping: the narrator imitates its own past replies, so clichés in the history
 * compound turn after turn. This rewrites ONLY the prompt copy of past assistant replies
 * (stored messages are never touched) by dropping narration that carries a known cliché.
 *
 * Also drops a closing narrator choice question ("Does X do A or B?").
 * Never touched: user messages, system blocks, dialogue (anything quoted), and anything that
 * would leave a reply empty. Deterministic, so the prompt prefix stays cache-stable.
 */

/** Too generic to justify deleting the sentence around them. */
const NOT_SCRUBBED = new Set(['a mix of', 'the weight of', 'un rictus', "pour quelqu'un qui"]);

/** Narration sentences up to this length go entirely; longer ones only lose the cliché clause. */
const MAX_DROPPED_SENTENCE_WORDS = 25;
const MAX_DROPPED_CLAUSE_WORDS = 12;

/** Dynamic (per-turn) bans only touch the newest replies, which sit after the cached prefix anyway. */
export const DYNAMIC_SCRUB_RECENT_REPLIES = 6;

const DIALOGUE_RE = /["“”«»]|^\s*[—–-]\s/;

export const STATIC_SCRUB_PHRASES: readonly string[] = KNOWN_SLOP_PHRASES.filter((p) => !NOT_SCRUBBED.has(p));

/** Deleting is harsher than resting a motif: a scrubbed dynamic ban needs this many style words beyond names/places. */
const MIN_SCRUB_CONTENT_WORDS = 2;

/**
 * Auditor `dynamic_bans` safe to delete narration for: the cloud motif noise filter (syntax, contractions,
 * bare article+noun like "the corridor"), plus at least 2 content words that are not actor names or
 * words of the current location. Anything else would punch holes in the last turns.
 */
export function selectScrubbableBans(
    bans: readonly string[],
    suppressedBans: readonly string[],
    actorNames: readonly string[],
    location: string,
): string[] {
    const excluded = buildTokenSet([...actorNames, location]);
    const suppressed = new Set(suppressedBans.map((b) => foldText(cleanMotifLabel(b))));
    const out: string[] = [];
    for (const raw of bans) {
        const cleaned = cleanMotifLabel(raw);
        const key = foldText(cleaned);
        if (!key || suppressed.has(key) || isNoisyMotif(cleaned, false, excluded)) continue;
        if (motifContentWords(cleaned).filter((w) => !excluded.has(w)).length < MIN_SCRUB_CONTENT_WORDS) continue;
        out.push(cleaned);
    }
    return out;
}

/**
 * Drops a closing narrator choice question ("Does she stay or go?") handed to the player.
 * Quoted or dash-led dialogue is kept, and so is a reply that is nothing but the question.
 */
export function stripMetaChoiceEnding(text: string): string {
    const trimmed = text.trimEnd();
    const m = META_CHOICE_ENDING_RE.exec(trimmed);
    if (!m) return text;
    const lineStart = trimmed.lastIndexOf('\n', m.index) + 1;
    // The question body cannot contain quote marks (regex); a dash-led line is French-style dialogue.
    if (/^\s*[—–-]\s/.test(trimmed.slice(lineStart))) return text;
    const lead = /^[.!?…»"”]/.exec(m[0])?.[0] ?? '';
    const head = (trimmed.slice(0, m.index) + lead).trimEnd();
    return head ? head : text;
}

/** Lowercase, apostrophes unified, punctuation to spaces, padded: phrase lookup is a plain substring test. */
export function normalizeForMatch(text: string): string {
    return ` ${text
        .toLowerCase()
        .replace(/[’`]/g, "'")
        .replace(/[^\p{L}\p{N}']+/gu, ' ')
        .trim()} `;
}

function wordCount(text: string): number {
    return text.trim().split(/\s+/).filter(Boolean).length;
}

function findPhrase(normalized: string, phrases: readonly string[]): string | null {
    for (const p of phrases) {
        const key = normalizeForMatch(p);
        if (key.trim() && normalized.includes(key)) return p;
    }
    return null;
}

function scrubSentence(sentence: string, phrases: readonly string[]): string {
    if (DIALOGUE_RE.test(sentence)) return sentence;
    if (!findPhrase(normalizeForMatch(sentence), phrases)) return sentence;
    if (wordCount(sentence) <= MAX_DROPPED_SENTENCE_WORDS) return '';
    // Long sentence: drop only the comma-delimited clause carrying the cliché.
    const clauses = sentence.split(/(?<=,)\s+/);
    const kept = clauses.filter(
        (c) => !(findPhrase(normalizeForMatch(c), phrases) && wordCount(c) <= MAX_DROPPED_CLAUSE_WORDS),
    );
    if (kept.length === clauses.length || kept.length === 0) return sentence;
    return kept.join(' ').replace(/,\s*$/, '.').replace(/,(\s*[.!?…])$/, '$1');
}

/**
 * Drops the negating half of the LLM rhetorical cliché "It's not X. It's Y." / "It's not X; it's Y."
 * (and FR "Ce n'est pas X. C'est Y.") inside narration ONLY (never touches dialogue).
 */
const NOT_X_PERIOD_EN_RE = /^(?:\*\s*)?(?:It['’]s|It is|It was|That['’]s|That is|That was|This is|This was|This isn['’]t|This wasn['’]t|That isn['’]t|That wasn['’]t|It isn['’]t|It wasn['’]t)\s+(?:not\s+)?[^.!?…\n]{3,90}[.!?…]$/i;
const POSITIVE_FOLLOW_EN_RE = /^(?:\*\s*)?(?:It['’]s|It is|It was|That['’]s|That is|That was|This is|This was)\s+/i;
const NOT_X_SEMI_EN_RE = /(\*\s*)?(?:It['’]s|It is|It was|That['’]s|That is|This is|This isn['’]t|It isn['’]t|It wasn['’]t)\s+(?:not\s+)?[^;—–\n]{3,90}\s*[;—–]\s*(it['’]s|it is|it was|that['’]s|this is)\s+/gi;

const NOT_X_PERIOD_FR_RE = /^(?:\*\s*)?(?:Ce n['’]est pas|Ce n['’]était pas|Il ne s['’]agit pas)\s+[^.!?…\n]{3,90}[.!?…]$/i;
const POSITIVE_FOLLOW_FR_RE = /^(?:\*\s*)?(?:C['’]est|C['’]était)\s+/i;
const NOT_X_SEMI_FR_RE = /(\*\s*)?(?:Ce n['’]est pas|Ce n['’]était pas)\s+[^;—–\n]{3,90}\s*[;—–]\s*(c['’]est|c['’]était)\s+/gi;

export function stripNotXButYContrast(text: string): string {
    if (!text) return text;
    let changed = false;
    const paragraphs = text.split(/(\n+)/).map((chunk) => {
        if (/^\n+$/.test(chunk) || !chunk.trim() || DIALOGUE_RE.test(chunk)) return chunk;

        // 1. Semicolon / em-dash form: "It's not X; it's Y" -> "It's Y"
        let next = chunk.replace(NOT_X_SEMI_EN_RE, (full, star: string | undefined, keep: string) => {
            if (!/\b(?:not|isn['’]t|wasn['’]t)\b/i.test(full)) return full;
            changed = true;
            const cap = keep.charAt(0).toUpperCase() + keep.slice(1);
            return `${star ?? ''}${cap} `;
        });
        next = next.replace(NOT_X_SEMI_FR_RE, (_m, star: string | undefined, keep: string) => {
            changed = true;
            const cap = keep.charAt(0).toUpperCase() + keep.slice(1);
            return `${star ?? ''}${cap} `;
        });

        // 2. Two-sentence form: "It's not X. It's Y." -> "It's Y."
        const sentences = next.split(/(?<=[.!?…])\s+/);
        if (sentences.length >= 2) {
            const kept: string[] = [];
            for (let i = 0; i < sentences.length; i++) {
                const cur = sentences[i];
                const nxt = sentences[i + 1];
                if (nxt && !DIALOGUE_RE.test(cur) && !DIALOGUE_RE.test(nxt) && wordCount(cur) <= 14) {
                    const isEnNeg =
                        NOT_X_PERIOD_EN_RE.test(cur) &&
                        /\b(?:not|isn['’]t|wasn['’]t)\b/i.test(cur) &&
                        POSITIVE_FOLLOW_EN_RE.test(nxt);
                    const isFrNeg = NOT_X_PERIOD_FR_RE.test(cur) && POSITIVE_FOLLOW_FR_RE.test(nxt);
                    if (isEnNeg || isFrNeg) {
                        if (/^\*/.test(cur) && !/^\*/.test(nxt)) {
                            sentences[i + 1] = `*${nxt}`;
                        }
                        changed = true;
                        continue;
                    }
                }
                kept.push(cur);
            }
            next = kept.join(' ');
        }
        return next;
    });
    if (!changed) return text;
    const result = paragraphs.join('').trim();
    return result ? result : text;
}

/** Removes cliché-carrying narration from one reply; returns the original if nothing (or everything) would go. */
export function scrubText(text: string, phrases: readonly string[]): string {
    if (!text || !phrases.length) return text;
    let changed = false;
    const paragraphs = text.split(/(\n+)/).map((chunk) => {
        if (/^\n+$/.test(chunk) || !chunk.trim()) return chunk;
        const sentences = chunk.split(/(?<=[.!?…])\s+/);
        const out = sentences.map((s) => scrubSentence(s, phrases)).filter((s) => s.trim());
        if (out.length !== sentences.length || out.some((s, i) => s !== sentences[i])) changed = true;
        return out.join(' ');
    });
    if (!changed) return text;
    const result = paragraphs.join('').replace(/\n{3,}/g, '\n\n').trim();
    return result ? result : text;
}

/**
 * Scrubs past assistant replies in a final prompt. `staticPhrases` apply to the whole history
 * (stable), `recentPhrases` only to the newest replies. `keepLastAssistant` protects the reply
 * being continued (trigger 'continue').
 */
export function scrubHistory(
    messages: PromptMessage[],
    staticPhrases: readonly string[],
    recentPhrases: readonly string[],
    opts?: { keepLastAssistant?: boolean },
): PromptMessage[] {
    const assistantIdx: number[] = [];
    messages.forEach((m, i) => {
        if (m.role === 'assistant' && typeof m.content === 'string') assistantIdx.push(i);
    });
    if (!assistantIdx.length) return messages;
    const lastIdx = assistantIdx[assistantIdx.length - 1];
    const recent = new Set(assistantIdx.slice(-DYNAMIC_SCRUB_RECENT_REPLIES));
    const allPhrases = [...staticPhrases, ...recentPhrases];

    return messages.map((m, i) => {
        if (m.role !== 'assistant' || typeof m.content !== 'string') return m;
        if (opts?.keepLastAssistant && i === lastIdx) return m;
        const content = stripMetaChoiceEnding(
            stripNotXButYContrast(scrubText(m.content, recent.has(i) ? allPhrases : staticPhrases)),
        );
        return content === m.content ? m : { ...m, content };
    });
}
