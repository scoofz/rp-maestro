import { STOPWORDS } from './slop-lists.ts';

/**
 * Noise filter shared by cloud motif resting (prompt.ts) and history de-slop (history-scrub.ts):
 * a "motif" that is only syntax, a bare article+noun, or names/places is not style, it is content.
 */

export const CONTRACTION_RE =
    /\b(?:doesn['’]t|didn['’]t|don['’]t|can['’]t|won['’]t|wasn['’]t|weren['’]t|isn['’]t|aren['’]t|haven['’]t|hasn['’]t|wouldn['’]t|couldn['’]t|shouldn['’]t|it['’]s|that['’]s|there['’]s|he['’]s|she['’]s|they['’]re|we['’]re|i['’]m|you['’]re|n['’]est|n['’]a|qu['’]il|qu['’]elle|d['’]un|d['’]une)\b/i;
export const BARE_ARTICLE_NOUN_RE =
    /^(?:the|a|an|this|that|these|those|le|la|les|un|une|des)\s+[a-zÀ-ſ'-]+$/i;

export function foldText(input: string): string {
    return String(input || '')
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase();
}

export function tokenizeKeywords(text: string): string[] {
    const folded = foldText(text);
    const words = folded.match(/[a-z0-9]{3,}/g) ?? [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const w of words) {
        if (STOPWORDS.has(w) || seen.has(w)) continue;
        seen.add(w);
        out.push(w);
    }
    return out;
}

export function cleanMotifLabel(raw: string): string {
    return String(raw || '')
        .replace(/^[\s*_"'«»`.,;:—–\-()[\]]+|[\s*_"'«»`.,;:—–\-()[\]]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/** Content tokens of names/places, to recognize motifs that are only those. */
export function buildTokenSet(texts: readonly string[]): Set<string> {
    const out = new Set<string>();
    for (const t of texts) for (const tok of tokenizeKeywords(t)) out.add(tok);
    return out;
}

/** Content words of a motif (English possessive stripped). */
export function motifContentWords(cleaned: string): string[] {
    return tokenizeKeywords(cleaned.replace(/['’]s\b/gi, ''));
}

export function isNoisyMotif(cleaned: string, allowBareArticleNoun: boolean, excludedTokens: ReadonlySet<string>): boolean {
    if (cleaned.length < 4) return true;
    if (CONTRACTION_RE.test(cleaned)) return true;
    if (!allowBareArticleNoun && BARE_ARTICLE_NOUN_RE.test(cleaned)) return true;
    const contentWords = motifContentWords(cleaned);
    if (contentWords.length === 0) return true;
    if (excludedTokens.size > 0 && contentWords.every((w) => excludedTokens.has(w))) return true;
    return false;
}
