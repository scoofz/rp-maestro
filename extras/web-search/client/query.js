// SPDX-License-Identifier: AGPL-3.0-or-later
// Query extraction and result shaping, shared by both halves.
// Ported from SillyTavern/Extension-WebSearch (Cohee1207, AGPL-3.0).

export const DEFAULT_TRIGGERS = [
    'search for', 'look up', 'find me', 'tell me', 'explain me', 'can you', 'how to', 'how is', 'how do you',
    'ways to', 'who is', 'who are', 'who was', 'who were', 'who did', 'what is', "what's", 'what are',
    "what're", 'what was', 'what were', 'what did', 'what do', 'where are', "where're", "where's", 'where is',
    'where was', 'where were', 'where did', 'where do', 'where does', 'where can', 'how do i', 'where do i',
    'how much', 'definition of', 'what happened', 'why does', 'why do', 'why did', 'why is', 'why are',
    'why were', 'when does', 'when do', 'when did', 'when is', 'when was', 'when were', 'how does', 'meaning of',
];

/** Lowercase, punctuation and quotes out, whitespace collapsed (as the ST extension does). */
export function processInputText(text) {
    return String(text ?? '')
        .toLowerCase()
        .replace(/[\\.,@#!?$%&;:{}=_~[\]]/g, '')
        .replace(/["“”]/g, '')
        .replace(/\r/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * The query a message asks for, or ''. A message starting with "!" or "." never searches.
 * opts: { useBackticks, useTriggerPhrases, triggerPhrases, maxWords }
 */
export function extractSearchQuery(message, opts) {
    const raw = String(message ?? '').trim();
    if (!raw || raw.startsWith('!') || raw.startsWith('.')) return '';
    let text = processInputText(raw);
    if (!text) return '';

    if (opts.useBackticks) {
        const match = text.replace(/```[^`]+```/g, '').match(/`([^`]+)`/);
        if (match && match[1].trim()) return match[1].trim();
    }

    if (opts.useTriggerPhrases) {
        for (const phrase of opts.triggerPhrases ?? DEFAULT_TRIGGERS) {
            const p = String(phrase).toLowerCase().trim();
            const at = p ? text.indexOf(p) : -1;
            if (at === -1) continue;
            const rest = text.slice(at + p.length).trim();
            return rest.split(' ').slice(0, Math.max(1, opts.maxWords || 10)).join(' ');
        }
    }
    return '';
}

/** Text after the last sentence end, dropped (a snippet cut mid-sentence confuses the model). */
function trimToEndSentence(s) {
    const m = s.match(/^[\s\S]*[.!?…"”)]/);
    return m ? m[0] : s;
}

/** Text before the first sentence start, dropped. */
function trimToStartSentence(s) {
    const m = s.match(/[.!?…]\s+([\s\S]*)$/);
    return m ? m[1] : s;
}

/** Snippets deduped, cut ones trimmed to whole sentences, stopping once past `budget` characters. */
export function joinWithinBudget(textBits, budget) {
    let text = '';
    for (let bit of [...new Set(textBits.filter(Boolean).map((b) => String(b).trim()))]) {
        if (bit.endsWith('...')) bit = trimToEndSentence(bit.slice(0, -3)).trim();
        if (bit.startsWith('...')) bit = trimToStartSentence(bit.slice(3)).trim();
        if (bit) text += bit + '\n';
        if (text.length > budget) break;
    }
    return text.trim();
}
