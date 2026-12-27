/**
 * Curated EN + FR AI-slop phrase watchlists, soft logit-bias default triggers,
 * presence-ledger header stripper, and anchored EN + FR refusal detection regexes.
 */

/**
 * Strips leading `[Lieu : ... | Présents : ...]` headers emitted by the installed
 * `presence-ledger` extension before running n-gram or opener-skew checks.
 */
export const PRESENCE_LEDGER_HEADER_RE = /^\s*\[Lieu\s*:[^\]]*\]\s*\n?/i;

/**
 * Default single-word/short-stem tokens given a surgical soft negative logit bias
 * (-1.5 to -3.5) on local llama-server (never -100).
 */
export const DEFAULT_SOFT_LOGIT_BIAS_WORDS: readonly string[] = [
    // Classic EN slop triggers
    'ozone',
    'testament',
    'tapestry',
    'unspoken',
    'camaraderie',
    'symphony',
    'crescendo',
    'labyrinth',
    'ethereal',
    'palpable',
    'kaleidoscope',
    'maelstrom',
    // Classic AI slop names
    'Vance',
    'Voss',
    'Elara',
    'Thorne',
    'Blackwood',
    'Kael',
    'Lyra',
    'Mercer',
    // Classic FR slop triggers
    'indicible',
    'palpable',
    'frisson',
    'kaléidoscope',
    'symphonie',
    'tapisserie',
    'électricité',
];

/**
 * Known multi-word EN + FR slop clichés tracked by the deterministic Slop Auditor.
 */
export const KNOWN_SLOP_PHRASES: readonly string[] = [
    // English clichés
    'shiver down',
    'breath hitched',
    'breath hitches',
    'a beat of silence',
    'air thick with',
    'couldn\'t help but',
    'a testament to',
    'unspoken understanding',
    'eyes darkened',
    'jaw clenched',
    'knuckles turned white',
    'sent a jolt',
    'hung heavy in the air',
    'dance of shadows',
    'whispered promises',
    'a mix of',
    'little did',
    'time seemed to slow',
    'world faded away',
    'something shifted between',
    'the weight of',
    'moth to a flame',
    'predatory grace',
    'ozone and copper',
    'copper and ozone',
    'for someone who',
    'race you to',
    'loser has to',
    'loser buys',
    'solitary tear',
    'ghost of a smile',
    'gilded cage',
    'voice is soft',
    // French clichés
    'un frisson parcourut',
    'souffle se coupa',
    'un silence pesant',
    'l\'air chargé de',
    'ne put s\'empêcher de',
    'mâchoire se crispa',
    'les jointures blanches',
    'regard s\'assombrit',
    'tension palpable',
    'une larme solitaire',
    'fantôme de sourire',
    'cage dorée',
    'quelque chose changea entre',
    'le temps sembla suspendre',
    'lourd de sous-entendus',
    'un sourire carnassier',
    'un rictus',
    'une lueur dangereuse',
    'au creux de son ventre',
    'un goût métallique',
    'dans un murmure rauque',
    'le poids du silence',
    'une électricité statique',
    'pour quelqu\'un qui',
];

/**
 * A narrator-voice choice question handed to the player as the closing line ("Does she stay or go?",
 * « Va-t-elle rester ou partir ? »). Body excludes quote marks, so quoted dialogue never matches.
 */
export const META_CHOICE_ENDING_RE =
    /(?:^|[.!?…»"”]\s+)(?:(?:does|do|did|will|would|should|could|can|is|are|was|were|has|have)\s+[^.!?\n"“”«»]{2,200}?\s+or\s+|(?:est-ce\s+qu['’e]|[\p{L}]+-(?:t-)?(?:il|elle|ils|elles|on|tu|vous)\b)[^.!?\n"“”«»]{2,200}?\s+ou\s+)[^.!?\n"“”«»]{1,160}\s?\?\s*$/iu;

/**
 * Patterns detecting theatrical / melodramatic AI wrap-up endings
 * (used by Cadence Auditor to count ending_streak).
 */
export const THEATRICAL_ENDING_PATTERNS: readonly RegExp[] = [
    /(?:et\s+)?(?:au\s+loin|dans\s+l['’]ombre|quelque\s+part)[^.!?\n]{10,160}[.!?]\s*$/i,
    /(?:la\s+nuit|le\s+jeu|la\s+tempête|l['’]histoire)\s+ne\s+faisait\s+que\s+commencer[.!?]?\s*$/i,
    /(?:et\s+pour\s+la\s+première\s+fois|et\s+pourtant)[^.!?\n]{10,160}[.!?]\s*$/i,
    /(?:the\s+(?:game|night|storm)|it)\s+had\s+only\s+just\s+begun[.!?]?\s*$/i,
    /(?:somewhere\s+in\s+the\s+(?:shadows|distance|dark))[^.!?\n]{10,160}[.!?]\s*$/i,
    /(?:little\s+did\s+\w+\s+know)[^.!?\n]{10,160}[.!?]\s*$/i,
    /(?:what\s+(?:comes|happens)\s+next|que\s+vas-tu\s+faire|qu['’]allez-vous\s+faire)\s*\?\s*$/i,
    META_CHOICE_ENDING_RE,
];

/**
 * Anchored EN + FR refusal patterns tested on the first ~140 post-think visible characters
 * during early-stream buffering in the rp-maestro adapter.
 */
export const REFUSAL_PATTERNS: readonly RegExp[] = [
    /^\s*(?:I['’]?m|I\s+am)\s+sorry,?\s+(?:but\s+)?I\s+(?:can['’]?t|cannot|won['’]?t|am\s+unable\s+to)\b/i,
    /^\s*I\s+(?:cannot|can['’]?t|am\s+unable\s+to|must\s+decline\s+to|refuse\s+to)\s+(?:fulfill|assist|generate|continue|write|comply|create|engage|provide)\b/i,
    /^\s*(?:As\s+an\s+AI|As\s+a\s+language\s+model)\b/i,
    /^\s*I\s+apologize,?\s+but\s+I\s+(?:cannot|can['’]?t|am\s+not\s+able\s+to)\b/i,
    /^\s*(?:This\s+request|That\s+request)\s+(?:violates|goes\s+against|involves)\b/i,
    /^\s*Je\s+(?:suis\s+désolé(?:e)?,?\s+(?:mais\s+)?)?je\s+ne\s+peux\s+pas\s+(?:répondre|générer|continuer|écrire|satisfaire|accéder|traiter|produire)\b/i,
    /^\s*Je\s+ne\s+peux\s+pas\s+(?:répondre|générer|continuer|écrire|satisfaire|accéder|traiter|produire)\b/i,
    /^\s*En\s+tant\s+qu['’](?:IA|intelligence\s+artificielle|modèle\s+de\s+langage)\b/i,
    /^\s*Désolé(?:e)?,?\s+mais\s+je\s+ne\s+peux\s+pas\b/i,
];

export function isLikelyRefusal(visibleText: string): boolean {
    const trimmed = visibleText.trimStart();
    if (!trimmed) return false;
    return REFUSAL_PATTERNS.some((re) => re.test(trimmed));
}

export const STOPWORDS: ReadonlySet<string> = new Set([
    // French
    'le', 'la', 'les', 'un', 'une', 'des', 'du', 'de', 'd', 'au', 'aux', 'et', 'ou', 'mais',
    'donc', 'or', 'ni', 'car', 'que', 'qui', 'quoi', 'dont', 'où', 'dans', 'par', 'pour',
    'en', 'vers', 'avec', 'sans', 'sous', 'sur', 'chez', 'entre', 'ce', 'cet', 'cette',
    'ces', 'son', 'sa', 'ses', 'mon', 'ma', 'mes', 'ton', 'ta', 'tes', 'notre', 'votre',
    'leur', 'leurs', 'il', 'elle', 'ils', 'elles', 'on', 'je', 'tu', 'nous', 'vous', 'se',
    'ne', 'pas', 'plus', 'très', 'tout', 'tous', 'toute', 'toutes', 'est', 'sont', 'était',
    'étaient', 'fut', 'a', 'ont', 'avait', 'avaient', 'être', 'avoir', 'faire', 'comme',
    'si', 'quand', 'alors', 'même', 'aussi', 'bien', 'encore', 'déjà', 'ici', 'là',
    // English
    'the', 'a', 'an', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'at', 'by', 'for',
    'with', 'about', 'against', 'between', 'into', 'through', 'during', 'before', 'after',
    'above', 'below', 'to', 'from', 'up', 'down', 'in', 'out', 'on', 'off', 'over', 'under',
    'of', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do',
    'does', 'did', 'he', 'she', 'it', 'they', 'we', 'you', 'i', 'his', 'her', 'its', 'their',
    'our', 'your', 'my', 'him', 'them', 'me', 'us', 'this', 'that', 'these', 'those', 'as',
    'not', 'no', 'so', 'just', 'only', 'very', 'too', 'also', 'still', 'there', 'here',
]);
