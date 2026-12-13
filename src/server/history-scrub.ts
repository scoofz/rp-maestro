import type { PromptMessage } from 'sigma-extensions';
import { KNOWN_SLOP_PHRASES } from '../shared/slop-lists.ts';

/**
 * History de-slopping: the narrator imitates its own past replies, so clichés in the history
 * compound turn after turn. This rewrites ONLY the prompt copy of past assistant replies
 * (stored messages are never touched) by dropping narration that carries a known cliché.
 *
 * Never touched: user messages, system blocks, dialogue (anything quoted), and anything that
 * would leave a reply empty. Deterministic, so the prompt prefix stays cache-stable.
 */

/** Too generic to justify deleting the sentence around them. */
const NOT_SCRUBBED = new Set(['a mix of', 'the weight of', 'un rictus']);

/** Narration sentences up to this length go entirely; longer ones only lose the cliché clause. */
const MAX_DROPPED_SENTENCE_WORDS = 25;
const MAX_DROPPED_CLAUSE_WORDS = 12;

/** Dynamic (per-turn) bans only touch the newest replies, which sit after the cached prefix anyway. */
export const DYNAMIC_SCRUB_RECENT_REPLIES = 6;

const DIALOGUE_RE = /["“”«»]|^\s*[—–-]\s/;

export const STATIC_SCRUB_PHRASES: readonly string[] = KNOWN_SLOP_PHRASES.filter((p) => !NOT_SCRUBBED.has(p));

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
        const content = scrubText(m.content, recent.has(i) ? allPhrases : staticPhrases);
        return content === m.content ? m : { ...m, content };
    });
}
