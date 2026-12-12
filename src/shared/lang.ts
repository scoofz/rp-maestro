import { PRESENCE_LEDGER_HEADER_RE } from './slop-lists.ts';

export type ChatLang = 'en' | 'fr';

const EN_WORDS: ReadonlySet<string> = new Set([
    'the', 'and', 'that', 'with', 'from', 'this', 'have', 'they', 'would', 'there',
    'their', 'what', 'about', 'which', 'when', 'into', 'your', 'could', 'been', 'were',
    'was', 'she', 'his', 'her', 'you', 'not', 'but', 'for', 'are', 'out', 'him', 'who',
    'they', 'them', 'then', 'than', 'just', 'like', 'back', 'over', 'after', 'before',
    'through', 'around', 'because', 'while', 'where', 'still', 'never', 'always', 'only',
    'don', 'didn', 'doesn', 'can', 'won', 'wasn', 'weren', 'couldn', 'wouldn', 'shouldn',
]);

const FR_WORDS: ReadonlySet<string> = new Set([
    'les', 'des', 'une', 'dans', 'pour', 'avec', 'mais', 'pas', 'plus', 'tout', 'tous',
    'toute', 'toutes', 'cette', 'sont', 'était', 'étaient', 'elle', 'elles', 'nous',
    'vous', 'ils', 'qui', 'que', 'quoi', 'dont', 'chez', 'vers', 'sans', 'sous', 'entre',
    'alors', 'aussi', 'très', 'même', 'comme', 'faire', 'être', 'avoir', 'je', 'tu',
    'suis', 'est', 'aux', 'cet', 'ces', 'mon', 'mes', 'ton', 'tes', 'ses', 'leur',
    'leurs', 'notre', 'votre', 'rien', 'jamais', 'encore', 'déjà', 'toujours', 'quand',
    'comment', 'pourquoi', 'peut', 'fait', 'dit', 'voit', 'avait', 'avaient', 'était',
    'mais', 'donc', 'puis', 'voilà', 'ici', 'oui', 'non',
]);

const FR_CONTRACTION_RE = /\b(?:l|d|qu|n|j|c|s|m|t)['’][a-zà-öø-ÿ]/gi;
const EN_CONTRACTION_RE = /\b(?:i['’](?:m|ve|ll|d)|(?:you|we|they)['’](?:re|ve|ll|d)|(?:he|she|it)['’](?:s|ll|d)|(?:don|doesn|didn|can|won|wasn|weren|couldn|wouldn|shouldn)['’]t)\b/gi;
const FR_DIACRITIC_RE = /[éèêëàâùûôîçœæ]/gi;

/**
 * Fast (<1ms) deterministic EN vs FR chat language detector over recent chat messages.
 * Defaults to `fallback ?? 'en'` when empty or ambiguous — never biases toward French on English text.
 */
export function detectChatLanguage(
    texts: readonly string[],
    fallback: ChatLang = 'en',
): ChatLang {
    const sample = texts
        .slice(-10)
        .map((t) => (typeof t === 'string' ? t.replace(PRESENCE_LEDGER_HEADER_RE, '').trim() : ''))
        .filter(Boolean)
        .join(' ')
        .slice(-6000);

    if (sample.replace(/[^a-zA-ZÀ-ÖØ-öø-ÿ]/g, '').length < 12) {
        return fallback;
    }

    let enScore = 0;
    let frScore = 0;

    const enContractions = sample.match(EN_CONTRACTION_RE);
    if (enContractions) enScore += enContractions.length * 2;

    const frContractions = sample.match(FR_CONTRACTION_RE);
    if (frContractions) frScore += frContractions.length * 1.5;

    // Modest diacritic weight so single loanwords ("café", "façade", "Mireille") in EN prose never flip to FR
    const diacritics = sample.match(FR_DIACRITIC_RE);
    if (diacritics) frScore += Math.min(diacritics.length * 0.4, 12);

    const words = sample
        .toLowerCase()
        .replace(/['’]/g, ' ')
        .split(/[^a-zà-öø-ÿ]+/)
        .filter((w) => w.length >= 2);

    for (const w of words) {
        if (EN_WORDS.has(w)) enScore += 1;
        if (FR_WORDS.has(w)) frScore += 1;
    }

    if (enScore === 0 && frScore === 0) {
        return fallback;
    }

    if (frScore >= 3 && frScore > enScore * 1.15) {
        return 'fr';
    }
    if (enScore >= 2 && enScore >= frScore) {
        return 'en';
    }
    if (frScore > enScore && frScore >= 2) {
        return 'fr';
    }

    return fallback;
}
