import type { ChatLang } from '../shared/lang.ts';
import {
    KNOWN_SLOP_PHRASES,
    PRESENCE_LEDGER_HEADER_RE,
    STOPWORDS,
    THEATRICAL_ENDING_PATTERNS,
} from '../shared/slop-lists.ts';
import type { NgramCount, SlopState } from '../shared/types.ts';
import { createEmptySlopState } from '../shared/types.ts';

/**
 * Strips leading `[Lieu : ... | Présents : ...]` headers emitted by `presence-ledger`
 * so coexistence never triggers false sentence-opener or repeated n-gram alarms (#32).
 */
export function stripPresenceHeader(text: string): string {
    let cleaned = text;
    // Strip up to 2 consecutive bracket headers in case of blank lines
    for (let i = 0; i < 2; i++) {
        const next = cleaned.replace(PRESENCE_LEDGER_HEADER_RE, '');
        if (next === cleaned) break;
        cleaned = next;
    }
    return cleaned.trim();
}

function normalizeToken(raw: string): string {
    return raw
        .toLowerCase()
        .replace(/^[«»"'“”‘’()[\]{},.;:!?—–-]+|[«»"'“”‘’()[\]{},.;:!?—–-]+$/g, '');
}

function tokenizeWords(text: string): string[] {
    return text
        .replace(/['’]/g, "'")
        .split(/\s+/)
        .map(normalizeToken)
        .filter((w) => w.length >= 2);
}

function extractParagraphOpener(paragraph: string): string | null {
    const trimmed = paragraph.trim().replace(/^[*_~`>\s]+/, '');
    if (!trimmed) return null;
    // Dialogue lines aren't narration opener skew
    if (/^[«"“—–-]/.test(trimmed)) return null;
    const match = trimmed.match(/^([A-Za-zÀ-ÖØ-öø-ÿ'-]{2,})/);
    if (!match) return null;
    return match[1].toLowerCase();
}

function isInterestingNgram(tokens: string[]): boolean {
    const nonStop = tokens.filter((t) => !STOPWORDS.has(t) && t.length >= 3);
    return nonStop.length >= 2 || (tokens.length === 2 && nonStop.length >= 1 && nonStop[0].length >= 5);
}

/**
 * Pure deterministic `< 5ms` Slop & Cadence Auditor over the last 10 active assistant replies.
 *
 * Outputs:
 * - `dynamic_bans`: phrases/micro-tropes appearing >= 2x (fed silently to local logit_bias)
 * - `craft_nudge`: 1-line POSITIVE craft directive in `lang` ('en' or 'fr') ONLY when structural
 *   monotony triggers (never lists banned words to avoid the Pink Elephant effect).
 */
export function analyzeSlopAndCadence(
    replies: readonly string[],
    prev?: SlopState | null,
    microTropes: readonly string[] = [],
    langOrSuppressed: ChatLang | readonly string[] = 'en',
    maybeSuppressedOrLang?: readonly string[] | ChatLang,
): SlopState {
    const lang: ChatLang =
        typeof langOrSuppressed === 'string'
            ? langOrSuppressed
            : typeof maybeSuppressedOrLang === 'string'
              ? maybeSuppressedOrLang
              : 'en';
    const suppressedBans: readonly string[] = Array.isArray(langOrSuppressed)
        ? langOrSuppressed
        : Array.isArray(maybeSuppressedOrLang)
          ? maybeSuppressedOrLang
          : [];

    const windowReplies = replies
        .slice(-10)
        .map(stripPresenceHeader)
        .filter((t) => t.length > 0);

    if (!windowReplies.length) {
        return prev ? { ...prev } : createEmptySlopState();
    }

    const suppressed = new Set(suppressedBans.map((s) => s.trim().toLowerCase()).filter(Boolean));

    // 1. N-gram repetition (2-grams & 3-grams) across distinct replies + known slop watchlist
    const ngramCounts = new Map<string, number>();

    for (const reply of windowReplies) {
        const lower = reply.toLowerCase();

        // Watchlist phrase hits (count max once per reply so a single turn doesn't double-count)
        for (const phrase of KNOWN_SLOP_PHRASES) {
            if (lower.includes(phrase)) {
                ngramCounts.set(phrase, (ngramCounts.get(phrase) ?? 0) + 1);
            }
        }

        const words = tokenizeWords(reply);
        const seenInReply = new Set<string>();
        for (let n = 2; n <= 3; n++) {
            for (let i = 0; i <= words.length - n; i++) {
                const slice = words.slice(i, i + n);
                if (!isInterestingNgram(slice)) continue;
                const key = slice.join(' ');
                if (seenInReply.has(key)) continue;
                seenInReply.add(key);
                ngramCounts.set(key, (ngramCounts.get(key) ?? 0) + 1);
            }
        }
    }

    // Also include Scribe micro-tropes (cumulative across prev + current)
    const tropeCounts = new Map<string, number>();
    for (const t of prev?.micro_tropes ?? []) {
        const k = t.trim().toLowerCase();
        if (k) tropeCounts.set(k, (tropeCounts.get(k) ?? 0) + 1);
    }
    for (const t of microTropes) {
        const k = t.trim().toLowerCase();
        if (k) {
            tropeCounts.set(k, (tropeCounts.get(k) ?? 0) + 1);
            ngramCounts.set(k, Math.max(ngramCounts.get(k) ?? 0, tropeCounts.get(k)!));
        }
    }

    const repeatedNgrams: NgramCount[] = Array.from(ngramCounts.entries())
        .filter(([, count]) => count >= 2)
        .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
        .slice(0, 12)
        .map(([phrase, count]) => ({ phrase, count }));

    // 2. Paragraph opener skew & paragraph length variance
    const openerCounts = new Map<string, number>();
    let totalOpeners = 0;
    const paragraphLengths: number[] = [];

    for (const reply of windowReplies) {
        const paragraphs = reply
            .split(/\n\s*\n/)
            .map((p) => p.trim())
            .filter((p) => p.length > 0);
        for (const p of paragraphs) {
            paragraphLengths.push(p.length);
            const opener = extractParagraphOpener(p);
            if (opener) {
                openerCounts.set(opener, (openerCounts.get(opener) ?? 0) + 1);
                totalOpeners++;
            }
        }
    }

    let topOpener = '';
    let topOpenerCount = 0;
    for (const [opener, count] of openerCounts.entries()) {
        if (count > topOpenerCount) {
            topOpener = opener;
            topOpenerCount = count;
        }
    }
    const openerSkew = totalOpeners >= 4 ? Number((topOpenerCount / totalOpeners).toFixed(2)) : 0;

    const avgParagraphLen = paragraphLengths.length
        ? Math.round(paragraphLengths.reduce((acc, v) => acc + v, 0) / paragraphLengths.length)
        : 0;
    let paragraphVariance = 0;
    if (paragraphLengths.length >= 4 && avgParagraphLen > 0) {
        const variance =
            paragraphLengths.reduce((acc, v) => acc + (v - avgParagraphLen) ** 2, 0) /
            paragraphLengths.length;
        // Coefficient of variation (std / mean): < 0.22 indicates monotonous uniform block lengths
        paragraphVariance = Number((Math.sqrt(variance) / avgParagraphLen).toFixed(2));
    }

    // 3. Consecutive theatrical wrap-up endings from the newest reply backward
    let endingStreak = 0;
    for (let i = windowReplies.length - 1; i >= 0; i--) {
        const reply = windowReplies[i];
        const isTheatrical = THEATRICAL_ENDING_PATTERNS.some((re) => re.test(reply));
        if (isTheatrical) {
            endingStreak++;
        } else {
            break;
        }
    }

    // 3b. Cloud-model cadence loops across the last 3 replies (for models without logit_bias)
    const recent3 = windowReplies.slice(-3).join('\n\n');
    const contrastEnRe =
        /\bnot\s+[a-z']+(?:\s+[a-z']+){0,2}[.,—–-]\s*(?:not\s+[a-z']+(?:\s+[a-z']+){0,2}[.,—–-]\s*)?just\b|\b(?:it['’]s|it is|it was|that['’]s|it isn['’]t|it wasn['’]t)\s+(?:not\s+)?[^.!?…;\n]{3,80}[.;—–]\s*(?:it['’]s|it is|it was|that['’]s)\b/gi;
    const contrastFrRe =
        /\bpas\s+[a-zà-öø-ÿ']+(?:\s+[a-zà-öø-ÿ']+){0,2}[.,—–-]\s*(?:pas\s+[a-zà-öø-ÿ']+(?:\s+[a-zà-öø-ÿ']+){0,2}[.,—–-]\s*)?juste\b|\b(?:ce n['’]est pas|ce n['’]était pas)\s+[^.!?…;\n]{3,80}[.;—–]\s*(?:c['’]est|c['’]était)\b/gi;
    const isolatedItalicRe = /(^|[\s—–-])\*([a-zà-öø-ÿ]{3,14})\*(?=[\s.,!?—–-]|$)/gi;

    const contrastHits =
        (recent3.match(contrastEnRe)?.length ?? 0) + (recent3.match(contrastFrRe)?.length ?? 0);
    const isolatedItalicHits = recent3.match(isolatedItalicRe)?.length ?? 0;

    // 4. Rolling dynamic soft bans (filtered by user-suppressed bans)
    const dynamicBansSet = new Set<string>();
    for (const item of repeatedNgrams) {
        if (item.count >= 2 && !suppressed.has(item.phrase.toLowerCase())) {
            dynamicBansSet.add(item.phrase);
        }
    }
    const dynamicBans = Array.from(dynamicBansSet).slice(0, 10);

    const topActiveBanCount = repeatedNgrams.reduce((max, item) => {
        if (suppressed.has(item.phrase.toLowerCase())) return max;
        return Math.max(max, item.count);
    }, 0);

    // 5. Positive-only craft nudge strictly in `lang` (zero quoted anti-patterns to avoid Pink Elephant effect)
    let craftNudge: string | null = null;
    if (contrastHits >= 2 || isolatedItalicHits >= 4) {
        craftNudge =
            lang === 'fr'
                ? 'varie le rythme : privilégie une prose fluide et des répliques directes, sans reprendre les mêmes métaphores ni mots isolés en italique.'
                : 'vary sentence rhythm: favor fluid, natural prose and straightforward dialogue; avoid reusing the same metaphors or standalone italicized emphasis.';
    } else if (endingStreak >= 2) {
        craftNudge =
            lang === 'fr'
                ? 'termine cette réponse de façon nette sur une réplique ou un geste concret, sans phrase de conclusion dramatique ni bilan.'
                : 'end this reply cleanly on dialogue or a concrete physical beat, with no dramatic summary or wrap-up sentence.';
    } else if (openerSkew >= 0.45 && totalOpeners >= 4) {
        craftNudge =
            lang === 'fr'
                ? 'varie les attaques de paragraphe en ouvrant directement par un dialogue, un détail sensoriel concret ou une action en cours.'
                : 'vary paragraph openings by starting directly with dialogue, a concrete sensory detail, or mid-action movement.';
    } else if (topActiveBanCount >= 3) {
        craftNudge =
            lang === 'fr'
                ? 'renouvelle les tournures et détails sensoriels : plusieurs expressions ont déjà résonné récemment ; privilégie des verbes et images concrets neufs.'
                : 'refresh phrasing and sensory imagery: several recurring expressions have echoed across recent turns; favor fresher concrete verbs and observations.';
    } else if (paragraphLengths.length >= 6 && paragraphVariance > 0 && paragraphVariance < 0.22) {
        craftNudge =
            lang === 'fr'
                ? 'alterne phrases courtes et paragraphes plus amples pour casser la régularité visuelle.'
                : 'alternate short, punchy lines with fuller paragraphs to break visual uniformity.';
    }

    const mergedMicroTropes = Array.from(
        new Set(
            [...microTropes, ...(prev?.micro_tropes ?? [])]
                .map((s) => s.trim())
                .filter(Boolean),
        ),
    ).slice(0, 12);

    return {
        repeated_ngrams: repeatedNgrams,
        opener_skew: openerSkew,
        top_opener: topOpener,
        avg_paragraph_len: avgParagraphLen,
        paragraph_variance: paragraphVariance,
        ending_streak: endingStreak,
        micro_tropes: mergedMicroTropes,
        dynamic_bans: dynamicBans,
        craft_nudge: craftNudge,
    };
}
