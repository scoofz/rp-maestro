import type {
    Database,
    Message,
    PromptMessage,
    ServerContext,
} from 'sigma-extensions';
import {
    CAST_BENCH_SIZE,
    HISTORY_TRIM_STRIDE,
    MAX_GOLDEN_TURNS,
    MIN_VERBATIM_TURNS,
} from '../shared/constants.ts';
import { detectChatLanguage, type ChatLang } from '../shared/lang.ts';
import { STOPWORDS } from '../shared/slop-lists.ts';
import { scrubHistory, STATIC_SCRUB_PHRASES } from './history-scrub.ts';
import {
    buildTokenSet,
    cleanMotifLabel,
    foldText,
    isNoisyMotif,
    tokenizeKeywords,
} from '../shared/motif-filter.ts';
import type {
    BeatRow,
    CastNpcRow,
    CulturePoolId,
    FrontsRow,
    MaestroChatSlot,
    MaestroSettings,
    PressureFront,
    ShowrunnerNpcUpdate,
    SlopState,
    SnapshotRow,
} from '../shared/types.ts';

export interface PromptPipelineDeps {
    getSettings(db: Database): MaestroSettings;
    stateAsOf(db: Database, chatId: string, upToSeq?: number): SnapshotRow | null;
    frontsAsOf(db: Database, chatId: string, upToSeq?: number): FrontsRow | null;
    listGoldenTurns(db: Database, chatId: string, upToSeq?: number): Array<{ seq: number; text: string; note: string }>;
    listSceneSummaries(db: Database, chatId: string, upToSeq?: number): BeatRow[];
    listCast(db: Database, chatId: string): CastNpcRow[];
    ensureBench(db: Database, chatId: string, culture: CulturePoolId, lang?: ChatLang): CastNpcRow[];
    searchBeats(db: Database, chatId: string, query: string, upToSeq: number | undefined, limit: number): BeatRow[];
    getLatestUserMessage(db: Database, chatId: string, upToSeq?: number): string;
    getPendingDirective?(db: Database, chatId: string): { text: string; createdAt: number } | null;
    getChatCultureExplicit?(db: Database, chatId: string): CulturePoolId | null;
    /** Extra history de-slop phrases: `learned` (stable, whole history) and `recent` (per-turn bans, newest replies only). */
    getScrubPhrases?(db: Database, chatId: string): { learned: string[]; recent: string[] };
}

export interface RenderGmContextInput {
    settings: MaestroSettings;
    snapshot: SnapshotRow | null;
    fronts: FrontsRow | null;
    cast: CastNpcRow[];
    bench: CastNpcRow[];
    retrievedBeats: BeatRow[];
    latestUserMessage: string;
    /** The player's persona name: their own tagged lines are not flagged. */
    userName?: string;
    /** The primary character card name (used to detect split-scene third-party interactions). */
    charName?: string;
    chatLang?: ChatLang;
    pendingDirective?: string | null;
    suppressedBans?: string[];
    activeTurnIndex?: number;
    msgIdToTurnIndex?: ReadonlyMap<number, number>;
}

const MAX_GOLDEN_CHARS = 520;
const MAX_ARCHIVE_SUMMARIES = 12;
const MAX_RETRIEVED_BEATS = 6;
const MAX_DISPLAYED_SCARS = 5;
const MAX_CLOUD_REST_MOTIFS = 4;
const LANG_DETECT_WINDOW = 8;


const PASSIVE_HEADER_EN =
    'Passive GM reference only — do NOT recite it or use every item. Play ONE beat, never end with a meta choice question ("Does X do A or B?"); stop naturally on in-world dialogue or action and let the user respond — never chain questions or act/decide for the user. No stock quips in dialogue: never the backhanded "For someone who claims to be X, you\'re surprisingly Y", never open a line with "You know, <name>,". Stay concise.';
const PASSIVE_HEADER_FR =
    'Référence passive du MJ uniquement — ne la récite pas et n\'essaie pas de tout utiliser. Ne joue qu\'UN seul temps dramatique, ne termine jamais par une question de choix méta (« X fait-il A ou B ? ») ; arrête-toi naturellement sur une réplique ou une action dans l\'univers et laisse le joueur répondre — n\'enchaîne jamais les questions et ne joue pas les décisions du joueur. Pas de répliques toutes faites : jamais le compliment piquant « Pour quelqu\'un qui prétend être X, tu es étonnamment Y », jamais de réplique qui commence par « Tu sais, <nom>, ». Reste concis.';

function resolveVersionedPsychology(
    npc: CastNpcRow,
    psychologyMap: Record<string, ShowrunnerNpcUpdate> | undefined,
): {
    agenda: string | null;
    surface_mask: string | null;
    hidden_motive: string | null;
    epistemic_blindspot: string | null;
} {
    if (psychologyMap) {
        const targetNorm = foldText(npc.name).trim();
        let matched: ShowrunnerNpcUpdate | undefined;

        for (const [key, entry] of Object.entries(psychologyMap)) {
            if (!entry) continue;
            if (foldText(key).trim() === targetNorm || foldText(entry.name || '').trim() === targetNorm) {
                matched = entry;
                break;
            }
        }
        if (!matched) {
            for (const [key, entry] of Object.entries(psychologyMap)) {
                if (!entry) continue;
                if (actorMatchesName(entry.name || key, npc.name)) {
                    matched = entry;
                    break;
                }
            }
        }

        if (matched) {
            return {
                agenda: matched.agenda?.trim() || null,
                surface_mask: matched.surface_mask?.trim() || null,
                hidden_motive: matched.hidden_motive?.trim() || null,
                epistemic_blindspot: matched.epistemic_blindspot?.trim() || null,
            };
        }
    }

    return {
        agenda: npc.agenda,
        surface_mask: npc.surface_mask,
        hidden_motive: npc.hidden_motive,
        epistemic_blindspot: npc.epistemic_blindspot,
    };
}

function actorMatchesName(actor: string, targetName: string): boolean {
    const a = foldText(actor).trim();
    const t = foldText(targetName).trim();
    if (!a || !t) return false;
    if (a === t) return true;
    const aFirst = a.split(/\s+/)[0];
    const tFirst = t.split(/\s+/)[0];
    if (aFirst.length >= 3 && (aFirst === t || a === tFirst || aFirst === tFirst)) return true;
    return false;
}

function listContainsActor(list: readonly string[], name: string): boolean {
    return list.some((entry) => actorMatchesName(entry, name));
}

function hasEntityOverlap(beat: BeatRow, latestUserMessage: string): boolean {
    const foldedUser = foldText(latestUserMessage).trim();
    if (!foldedUser) return false;

    for (const entity of beat.entities) {
        const normEntity = foldText(entity).trim();
        if (normEntity.length < 3) continue;
        if (foldedUser.includes(normEntity)) return true;
        const firstToken = normEntity.split(/\s+/)[0];
        if (firstToken.length >= 4 && new RegExp(`\\b${firstToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(foldedUser)) {
            return true;
        }
    }

    const userWords = new Set(tokenizeKeywords(latestUserMessage));
    if (userWords.size === 0) return false;
    const beatWords = tokenizeKeywords(beat.summary).filter((w) => w.length >= 4);
    let matches = 0;
    for (const bw of beatWords) {
        if (userWords.has(bw)) {
            matches += 1;
            if (matches >= 2) return true;
        }
    }
    return false;
}

function isFrontExpired(
    front: PressureFront,
    activeTurnIndex: number | undefined,
    msgIdToTurnIndex: ReadonlyMap<number, number> | undefined,
): boolean {
    if (front.created_msg_id <= 0) return false;
    if (activeTurnIndex === undefined || !msgIdToTurnIndex) return false;
    const createdIdx = msgIdToTurnIndex.get(front.created_msg_id);
    if (createdIdx === undefined) return true;
    return activeTurnIndex - createdIdx > front.ttl_turns;
}

/**
 * Deterministic fast token estimate (~3.5 chars/token for FR/EN prose + 4-token message framing).
 */
export function estimatePromptTokens(text: string): number {
    if (!text) return 4;
    return Math.ceil(text.length / 3.5) + 4;
}

/**
 * Strided history trimmer preserving:
 * - all leading system messages (static KV-cached prefix),
 * - any mid-chat `at_depth` system blocks,
 * - at least `minVerbatimTurns` (default 10) newest `user`/`assistant` turns,
 * - all trailing post-history system messages (including `<gm_context>`).
 *
 * Drops oldest history turns strictly in multiples of `stride` (default 4) so the
 * prompt prefix stays identical across `stride` consecutive turns for high KV-cache hit rates.
 */
export function trimHistoryStrided(
    messages: PromptMessage[],
    budgetTokens: number,
    opts?: {
        minVerbatimTurns?: number;
        stride?: number;
    },
): PromptMessage[] {
    if (!Array.isArray(messages) || messages.length === 0) return messages;
    if (!Number.isFinite(budgetTokens) || budgetTokens <= 0) return messages;

    const minVerbatim = Math.max(1, opts?.minVerbatimTurns ?? MIN_VERBATIM_TURNS);
    const stride = Math.max(1, opts?.stride ?? HISTORY_TRIM_STRIDE);

    const tokenCosts = messages.map((m) => estimatePromptTokens(typeof m.content === 'string' ? m.content : ''));
    const totalTokens = tokenCosts.reduce((sum, n) => sum + n, 0);
    if (totalTokens <= budgetTokens) return messages;

    let firstTurnIdx = -1;
    let lastTurnIdx = -1;
    for (let i = 0; i < messages.length; i++) {
        if (messages[i].role === 'user' || messages[i].role === 'assistant') {
            if (firstTurnIdx === -1) firstTurnIdx = i;
            lastTurnIdx = i;
        }
    }
    if (firstTurnIdx === -1) return messages;

    const turnIndices: number[] = [];
    for (let i = firstTurnIdx; i <= lastTurnIdx; i++) {
        if (messages[i].role === 'user' || messages[i].role === 'assistant') {
            turnIndices.push(i);
        }
    }

    const maxDroppable = Math.max(0, turnIndices.length - minVerbatim);
    if (maxDroppable === 0) return messages;

    let remaining = totalTokens;
    let neededDrop = 0;
    for (let k = 0; k < maxDroppable; k++) {
        remaining -= tokenCosts[turnIndices[k]];
        neededDrop = k + 1;
        if (remaining <= budgetTokens) break;
    }

    const stridedDrop = Math.min(maxDroppable, Math.ceil(neededDrop / stride) * stride);
    if (stridedDrop <= 0) return messages;

    const dropSet = new Set<number>(turnIndices.slice(0, stridedDrop));
    return messages.filter((_, idx) => !dropSet.has(idx));
}

/**
 * Renders up to MAX_GOLDEN_TURNS pinned Golden Turns as static pre-history style calibration anchors.
 */
export function renderStyleAnchors(
    goldenTurns: Array<{ seq: number; text: string; note: string }>,
    chatLang: ChatLang = 'en',
): string {
    const kept = goldenTurns.slice(0, MAX_GOLDEN_TURNS).filter((g) => g.text.trim());
    if (!kept.length) return '';

    const isFr = chatLang === 'fr';
    const lines: string[] = [
        '<style_anchors>',
        isFr
            ? 'Extraits de référence de la voix, du rythme et de la précision sensorielle de cette histoire (imite cette tenue littéraire sans jamais paraphraser) :'
            : 'Reference excerpts for this story\'s voice, cadence, and sensory precision (match this literary register without paraphrasing):',
    ];
    for (const g of kept) {
        const cleaned = g.text.trim();
        const excerpt = cleaned.length > MAX_GOLDEN_CHARS ? `${cleaned.slice(0, MAX_GOLDEN_CHARS - 1).trimEnd()}…` : cleaned;
        const turnWord = isFr ? 'Tour' : 'Turn';
        const header = g.note?.trim()
            ? `- [${turnWord} #${g.seq} — ${g.note.trim()}]`
            : `- [${turnWord} #${g.seq}]`;
        lines.push(header);
        const flat = excerpt.replace(/\n+/g, ' ');
        lines.push(isFr ? `  « ${flat} »` : `  "${flat}"`);
    }
    lines.push('</style_anchors>');
    return lines.join('\n');
}

/**
 * Renders completed `scene_summary` beats as a static pre-history chronicle.
 */
function summarySimilarity(a: string, b: string): number {
    const setA = new Set(tokenizeKeywords(a));
    const setB = new Set(tokenizeKeywords(b));
    if (setA.size === 0 || setB.size === 0) return 0;
    let inter = 0;
    for (const w of setA) {
        if (setB.has(w)) inter++;
    }
    const union = setA.size + setB.size - inter;
    return union > 0 ? inter / union : 0;
}

export function renderArchive(sceneSummaries: BeatRow[], chatLang: ChatLang = 'en'): string {
    const valid = sceneSummaries.filter((b) => b.summary.trim());
    if (!valid.length) return '';

    // Collapse near-duplicate summaries (keep the latest phrasing in any duplicate cluster)
    const deduped: BeatRow[] = [];
    for (const b of valid) {
        const last = deduped[deduped.length - 1];
        if (last && (last.summary.trim().toLowerCase() === b.summary.trim().toLowerCase() || summarySimilarity(last.summary, b.summary) >= 0.65)) {
            deduped[deduped.length - 1] = b;
        } else {
            deduped.push(b);
        }
    }

    // Pin the earliest origin summary alongside the newest summaries so early premise/memories never scroll off > 200 turns
    const kept =
        deduped.length > MAX_ARCHIVE_SUMMARIES
            ? [deduped[0], ...deduped.slice(-(MAX_ARCHIVE_SUMMARIES - 1))]
            : deduped;

    const isFr = chatLang === 'fr';
    const turnWord = isFr ? 'Tour' : 'Turn';
    const lines: string[] = [
        '<story_archive>',
        isFr ? 'Chronique des scènes accomplies :' : 'Chronicle of completed scenes:',
    ];
    for (const b of kept) {
        lines.push(`- [${turnWord} #${b.seq}] ${b.summary.trim()}`);
    }
    lines.push('</story_archive>');
    return lines.join('\n');
}

function escapeRegExp(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scarMatchesAnyBan(scar: string, bans: readonly string[]): boolean {
    const foldedScar = foldText(scar);
    if (!foldedScar) return false;

    for (const rawBan of bans) {
        const cleanBan = foldText(cleanMotifLabel(rawBan));
        if (cleanBan.length < 4) continue;
        if (foldedScar.includes(cleanBan)) return true;

        const banWords = tokenizeKeywords(cleanBan);
        if (banWords.length === 0) continue;
        if (banWords.length === 1) {
            const w = banWords[0];
            if (w.length >= 5 && new RegExp(`\\b${escapeRegExp(w)}\\b`).test(foldedScar)) {
                return true;
            }
        } else if (banWords.every((w) => new RegExp(`\\b${escapeRegExp(w)}\\b`).test(foldedScar))) {
            return true;
        }
    }
    return false;
}

/**
 * Self-hygiene filter for `physical_scars`:
 * - When `filterByBans` is true, drops any scar containing an active banned/overused motif.
 * - Deduplicates near-duplicate scars sharing >= 45% of non-stopword content tokens (keeping the shorter tag).
 * - Caps output at `maxItems` (default 5).
 */
export function dedupeAndFilterScars(
    scars: readonly string[],
    effectiveBans: readonly string[],
    filterByBans: boolean,
    maxItems: number = MAX_DISPLAYED_SCARS,
): string[] {
    const kept: Array<{ text: string; tokens: Set<string> }> = [];

    for (const raw of scars) {
        const text = String(raw || '').trim();
        if (!text) continue;
        if (filterByBans && effectiveBans.length > 0 && scarMatchesAnyBan(text, effectiveBans)) {
            continue;
        }

        const tokens = new Set(tokenizeKeywords(text));
        let merged = false;
        for (let i = 0; i < kept.length; i++) {
            const existing = kept[i];
            if (foldText(existing.text) === foldText(text)) {
                merged = true;
                break;
            }
            const minSize = Math.min(tokens.size, existing.tokens.size);
            if (minSize > 0) {
                let overlap = 0;
                for (const t of tokens) {
                    if (existing.tokens.has(t)) overlap += 1;
                }
                if (overlap / minSize >= 0.45) {
                    if (text.length < existing.text.length) {
                        kept[i] = { text, tokens };
                    }
                    merged = true;
                    break;
                }
            }
        }
        if (!merged) {
            kept.push({ text, tokens });
        }
    }

    return kept.slice(0, maxItems).map((k) => k.text);
}

/**
 * Selects up to `maxMotifs` (default 4) high-signal, non-noisy overused motifs from `slop_state`
 * to rest on cloud models (NanoGPT / Kimi) where local `logit_bias` isn't sent.
 * Filters out suppressed bans, pure syntax/contractions, bare article+noun fragments, and character names.
 */
export function selectCloudRestMotifs(
    slopState: SlopState | undefined | null,
    suppressedBans: readonly string[] | undefined,
    actorNames: readonly string[],
    maxMotifs: number = MAX_CLOUD_REST_MOTIFS,
): string[] {
    if (!slopState) return [];

    const suppressedSet = new Set(
        (suppressedBans ?? []).map((b) => foldText(cleanMotifLabel(b))).filter(Boolean),
    );
    const actorTokenSet = buildTokenSet(actorNames);

    const ngramCounts = new Map<string, number>();
    for (const ng of slopState.repeated_ngrams ?? []) {
        const key = foldText(cleanMotifLabel(ng.phrase));
        if (key) ngramCounts.set(key, Math.max(ngramCounts.get(key) ?? 0, ng.count));
    }

    const microTropeSet = new Set<string>();
    for (const trope of slopState.micro_tropes ?? []) {
        const key = foldText(cleanMotifLabel(trope));
        if (key) microTropeSet.add(key);
    }


    const chosen: string[] = [];
    const seenKeys = new Set<string>();

    const tryPush = (raw: string, allowBareArticleNoun: boolean, isUserExplicit: boolean): void => {
        if (chosen.length >= maxMotifs) return;
        const cleaned = cleanMotifLabel(raw);
        const key = foldText(cleaned);
        if (!key || suppressedSet.has(key) || seenKeys.has(key)) return;
        if (!isUserExplicit && isNoisyMotif(cleaned, allowBareArticleNoun, actorTokenSet)) return;
        if (isUserExplicit && cleaned.length < 3) return;
        seenKeys.add(key);
        chosen.push(cleaned);
    };

    // Tier 1: User-explicitly-added custom bans (present in dynamic_bans, not auto-generated from repeated_ngrams)
    for (const ban of slopState.dynamic_bans ?? []) {
        const key = foldText(cleanMotifLabel(ban));
        if (!key || ngramCounts.has(key) || microTropeSet.has(key)) continue;
        tryPush(ban, true, true);
    }

    // Tier 2: Scribe-flagged recurring micro_tropes
    for (const trope of slopState.micro_tropes ?? []) {
        tryPush(trope, true, false);
    }

    // Tier 3: Strong recurring n-grams (count >= 3) present in dynamic_bans (sorted by highest count)
    const strongNgrams = [...(slopState.repeated_ngrams ?? [])]
        .filter((ng) => ng.count >= 3)
        .sort((a, b) => b.count - a.count);
    const activeBanKeys = new Set(
        (slopState.dynamic_bans ?? []).map((b) => foldText(cleanMotifLabel(b))).filter(Boolean),
    );
    for (const ng of strongNgrams) {
        const key = foldText(cleanMotifLabel(ng.phrase));
        if (!key || (activeBanKeys.size > 0 && !activeBanKeys.has(key))) continue;
        tryPush(ng.phrase, false, false);
    }

    return chosen;
}

/**
 * Builds a concise FTS5 / keyword retrieval query from the latest user message + active scene context.
 */
const SPEECH_VERBS_EN =
    'says|said|whispers|whispered|murmurs|murmured|replies|replied|adds|added|asks|asked|continues|continued|breathes|breathed|answers|answered|mutters|muttered|purrs|purred|teases|teased|admits|admitted|exhales|exhaled|laughs|laughed|sighs|sighed';
const SPEECH_VERBS_FR =
    'dit|répond|répondit|murmure|murmura|souffle|souffla|ajoute|ajouta|demande|demanda|chuchote|chuchota|lance|lança|reprend|reprit|avoue|avoua|soupire|soupira';
const SPEAKER = "\\p{Lu}[\\p{L}'’-]*|[Ss]he|[Hh]e|[Tt]hey|[Ee]lle|[Ii]l";
const VOICED_TAG_RES: readonly RegExp[] = [
    // a closing quote (glued to the line it ends, so not an opening one): "...," she says   /   "..." *Aoi whispered*
    new RegExp(`(?:»|(?<=\\S)["”'’])\\s*,?\\s*\\*?\\s*(${SPEAKER})\\s+(?:${SPEECH_VERBS_EN}|${SPEECH_VERBS_FR})(?!\\p{L})`, 'gu'),
    // « ... », dit-elle
    new RegExp(`(?:»|(?<=\\S)["”'’])\\s*,?\\s*\\*?\\s*(?:${SPEECH_VERBS_FR})(?:-t)?-(elle|il)(?!\\p{L})`, 'gu'),
    // She says, "..."   /   *Chris replies* "..."   /   Aoi murmure : « ... » (the quote must follow at once)
    new RegExp(`(?:^|[\\s*.!?])(${SPEAKER})\\s+(?:${SPEECH_VERBS_EN}|${SPEECH_VERBS_FR})(?!\\p{L})\\s*[:,]?\\s*\\*?\\s*-?\\s*["“«]`, 'gu'),
];
const MAX_VOICED_EXAMPLES = 2;

/**
 * Lines the player's message hands to other characters through a speech tag, as short excerpts.
 * Tags naming the player (their persona name, I, je) are skipped; he/she stay, since the excerpt
 * lets the narrator see whom the tag names.
 */
export function findVoicedLines(text: string, userName = ''): string[] {
    const self = new Set(['i', 'je', 'you', 'tu', 'vous', 'we', 'nous', userName.trim().toLowerCase()].filter(Boolean));
    const found: { at: number; excerpt: string }[] = [];
    for (const re of VOICED_TAG_RES) {
        for (const m of text.matchAll(re)) {
            if (self.has(m[1].toLowerCase())) continue;
            const end = m.index + m[0].length;
            const start = Math.max(0, m.index - 40);
            const excerpt = text.slice(start, Math.min(text.length, end + 40)).replace(/\s+/g, ' ').trim();
            if (!found.some((f) => Math.abs(f.at - m.index) < 60)) found.push({ at: m.index, excerpt: `${start > 0 ? '…' : ''}${excerpt}…` });
        }
    }
    return found
        .sort((a, b) => a.at - b.at)
        .slice(0, MAX_VOICED_EXAMPLES)
        .map((f) => f.excerpt);
}

const RETRIEVAL_GENERIC_WORDS = new Set([
    'don', 'aren', 'isn', 'wasn', 'weren', 'doesn', 'didn', 'won', 'couldn', 'wouldn', 'shouldn',
    'one', 'two', 'who', 'what', 'when', 'why', 'how', 'his', 'her', 'him', 'she', 'you', 'they',
    'know', 'like', 'just', 'really', 'think', 'feel', 'make', 'makes', 'made', 'want', 'wants',
    'people', 'person', 'thing', 'things', 'something', 'anything', 'nothing', 'everything',
    'usually', 'always', 'never', 'still', 'again', 'maybe', 'probably', 'actually', 'honestly',
    'around', 'about', 'through', 'before', 'after', 'being', 'going', 'doing', 'getting',
    'would', 'could', 'should', 'might', 'there', 'their', 'these', 'those', 'where', 'which',
    'smile', 'smiles', 'laugh', 'laughs', 'nods', 'looks', 'turns', 'says', 'asks', 'shrug',
    'rare', 'most', 'very', 'much', 'more', 'some', 'good', 'nice', 'well', 'yeah', 'okay',
    'sais', 'pense', 'crois', 'veux', 'faire', 'fait', 'gens', 'chose', 'choses', 'toujours',
    'jamais', 'encore', 'vraiment', 'peut', 'etre', 'avoir', 'comme', 'dans', 'avec', 'pour',
]);

export function buildRetrievalQuery(latestUserMessage: string, snapshot: SnapshotRow | null): string {
    const terms: string[] = [];
    const seen = new Set<string>();
    const pushTerms = (text: string, max: number, filterGeneric = false) => {
        const raw = tokenizeKeywords(text);
        const candidates = filterGeneric
            ? [
                  // Prefer concrete >= 4-char words not in the generic filler set (preserving tail anchors like "lemon tart")
                  ...raw.filter((w) => w.length >= 4 && !RETRIEVAL_GENERIC_WORDS.has(w)),
                  ...raw.filter((w) => w.length < 4 && !RETRIEVAL_GENERIC_WORDS.has(w)),
                  ...raw.filter((w) => RETRIEVAL_GENERIC_WORDS.has(w)),
              ]
            : raw;
        for (const w of candidates) {
            if (seen.has(w)) continue;
            seen.add(w);
            terms.push(w);
            if (terms.length >= max) break;
        }
    };

    // Keep up to 14 concrete keywords from the player's latest message so late-sentence anchors (e.g. "lemon tart") are never truncated
    pushTerms(latestUserMessage, 14, true);
    if (snapshot) {
        if (snapshot.scene.location) pushTerms(snapshot.scene.location, 16);
        for (const actor of snapshot.scene.present_actors) {
            pushTerms(actor, 18);
        }
    }
    return terms.join(' ');
}

/**
 * Renders the compact, plain-prose post-history `<gm_context>` tail block.
 * - Strictly matches `chatLang` ('en' | 'fr') to prevent cross-language bleed.
 * - Prepends a passive-reference & single-beat pacing header to prevent over-long replies.
 * - Positive-first epistemic framing; explicit secret guardrails ONLY on entity overlap with `latestUserMessage`.
 * - Auto-skips expired TTL Fronts; marks `[Spotlight due]` when `turns_since_spoke >= 2`.
 * - Compact 1-line Casting Ready Bench so models never force new entrances.
 * - Respects modular feature toggles (`enablePresenceBlock: false` cleanly coexists with `presence-ledger`).
 */
const DIRECT_ACTION_PREFIX_RE =
    '(?:to|at|with|for|toward|towards|facing|face|greet|ask|asks|asking|tell|tells|telling|meet|meets|meeting|approach|approaches|approaching|confront|confronts|hand|hands|handing|give|gives|giving|call|calls|calling|visit|visits|visiting|hug|hugs|kiss|kisses|grab|grabs|parle\\s+à|parler\\s+à|demande\\s+à|demander\\s+à|regarde|regarder|rejoins|rejoindre|appelle|appeler|croise|face\\s+à|vers|avec|embrasse|serre)';

/**
 * Extracts the primary character name from a card title like
 * "Celia | THE PERFECT WIFE, THE WRONG HUSBAND" -> "Celia".
 */
export function extractPrimaryCharName(charName: string): string {
    const raw = String(charName || '').trim();
    if (!raw) return '';
    return raw.split(/\s*(?:\||:|—|–|\s-\s|\()\s*/)[0]?.trim() || raw;
}

function actorSearchTokens(name: string): string[] {
    const clean = String(name || '').trim();
    if (!clean) return [];
    const tokens = [clean];
    const parts = clean.split(/\s+/).filter((p) => p.length >= 3);
    const titles = new Set([
        'mr', 'mrs', 'ms', 'dr', 'prof', 'officer', 'detective', 'captain',
        'sergeant', 'lord', 'lady', 'sir', 'madame', 'monsieur', 'docteur',
        'inspecteur', 'capitaine',
    ]);
    for (const p of parts) {
        const bare = p.replace(/\.$/, '').toLowerCase();
        if (titles.has(bare)) continue;
        if (!tokens.includes(p)) tokens.push(p);
    }
    return tokens;
}

function extractDialogueAndNarration(text: string): { dialogues: string[]; narration: string } {
    const dialogues: string[] = [];
    const quoteRe = /"([^"\n]{1,400})"|“([^”\n]{1,400})”|«([^»\n]{1,400})»/g;
    let m: RegExpExecArray | null;
    while ((m = quoteRe.exec(text)) !== null) {
        const inner = (m[1] ?? m[2] ?? m[3] ?? '').trim();
        if (inner) dialogues.push(inner);
    }
    const narration = text.replace(quoteRe, ' ');
    return { dialogues, narration };
}

function isNameAddressedInDialogue(name: string, dialogues: string[]): boolean {
    if (!dialogues.length) return false;
    for (const tok of actorSearchTokens(name)) {
        if (tok.length < 3) continue;
        const esc = escapeRegExp(tok);
        const vocativeRe = new RegExp(
            `(?:^|\\b(?:hey|hi|hello|mr\\.?|mrs\\.?|ms\\.?|dr\\.?|salut|bonjour|bonsoir|dis|écoute|ecoute)\\s+|,\\s*)${esc}(?:[.,!?\\s]|$)`,
            'i',
        );
        for (const d of dialogues) {
            if (vocativeRe.test(d)) return true;
        }
    }
    return false;
}

function isNameEngagedInNarration(name: string, narration: string): boolean {
    if (!narration.trim()) return false;
    for (const tok of actorSearchTokens(name)) {
        if (tok.length < 3) continue;
        const esc = escapeRegExp(tok);
        const actionRe = new RegExp(`\\b${DIRECT_ACTION_PREFIX_RE}\\s+(?:the\\s+|le\\s+|la\\s+)?${esc}\\b`, 'i');
        const placeRe = new RegExp(`\\b${esc}(?:'s|’s)\\s+(?:office|desk|door|room|study|apartment|house|car|bureau|porte|chambre|appartement)\\b`, 'i');
        if (actionRe.test(narration) || placeRe.test(narration)) return true;
    }
    return false;
}

/**
 * Detects when the player's latest message directly addresses or interacts with a third-party NPC
 * while NOT directly engaging the primary character card (e.g. split scenes where the player walks
 * into Preston's office and speaks to Preston while Celia is in the kitchen).
 */
export function detectThirdPartySceneFocus(input: {
    latestUserMessage: string;
    userName?: string;
    charName?: string;
    cast: CastNpcRow[];
    presentActors?: string[];
}): { targets: string[]; mainCharName: string } | null {
    const msg = String(input.latestUserMessage || '').trim();
    if (!msg) return null;

    const mainChar = extractPrimaryCharName(input.charName || '');
    if (!mainChar) return null;

    const user = String(input.userName || '').trim();
    const { dialogues, narration } = extractDialogueAndNarration(msg);

    // If the player is directly addressing or interacting with the main character, don't override focus
    if (isNameAddressedInDialogue(mainChar, dialogues) || isNameEngagedInNarration(mainChar, narration)) {
        return null;
    }

    const candidateNames: string[] = [];
    const addCandidate = (raw: string) => {
        const clean = String(raw || '').trim();
        if (!clean || clean.length < 2) return;
        if (user && actorMatchesName(clean, user)) return;
        if (actorMatchesName(clean, mainChar) || (input.charName && actorMatchesName(clean, input.charName))) return;
        if (candidateNames.some((c) => actorMatchesName(c, clean))) return;
        candidateNames.push(clean);
    };
    for (const c of input.cast) {
        if (c.status === 'active') addCandidate(c.name);
    }
    for (const a of input.presentActors ?? []) {
        addCandidate(a);
    }

    const targets: string[] = [];
    for (const npc of candidateNames) {
        if (isNameAddressedInDialogue(npc, dialogues) || isNameEngagedInNarration(npc, narration)) {
            targets.push(npc);
        }
    }

    if (targets.length === 0) return null;
    return { targets: targets.slice(0, 3), mainCharName: mainChar };
}

export function renderGmContext(input: RenderGmContextInput): string {
    const {
        settings,
        snapshot,
        fronts,
        cast,
        bench,
        retrievedBeats,
        latestUserMessage,
        userName = '',
        charName = '',
        chatLang = 'en',
        pendingDirective,
        suppressedBans,
        activeTurnIndex,
        msgIdToTurnIndex,
    } = input;

    const isFr = chatLang === 'fr';
    const sections: string[] = [];
    const presentActors = snapshot?.scene.present_actors ?? [];

    const suppressedSet = new Set(
        (suppressedBans ?? []).map((b) => foldText(cleanMotifLabel(b))).filter(Boolean),
    );
    const effectiveBans = (snapshot?.slop_state.dynamic_bans ?? [])
        .map((b) => cleanMotifLabel(b))
        .filter((b) => b && !suppressedSet.has(foldText(b)));

    // 0. One-Shot Director Directive (/cmd & Spotlight) — highest priority for THIS turn only
    const directiveText = pendingDirective?.trim() || '';
    if (directiveText) {
        sections.push(
            isFr
                ? `Directive immédiate du MJ (pour CE tour uniquement) : ${directiveText}`
                : `Immediate director cue (for THIS turn only): ${directiveText}`,
        );
    }

    // 0b. The player wrote lines for other characters ("'Come home,' she says"): the narrator tends to
    // replay them or have the character answer her own line as if the player had said it.
    const voiced = findVoicedLines(latestUserMessage, userName);
    if (voiced.length) {
        const examples = voiced.map((v) => `“${v}”`).join(', ');
        sections.push(
            isFr
                ? `Le dernier message du joueur écrit aussi des répliques pour d'autres personnages (${examples}). Attribue chaque réplique à celui que son incise désigne : ces répliques ont DÉJÀ été dites. Ne les répète pas, et aucun personnage ne répond à sa propre réplique comme si le joueur l'avait dite. Enchaîne après elles.`
                : `The player's last message also writes lines for other characters (${examples}). Each line belongs to whoever its speech tag names, and has ALREADY been said: do not repeat it, and no character answers their own line as if the player had said it. Continue from after them.`,
        );
    }

    // 0c. Split-scene focus: when the player directly interacts with a third-party NPC away from the main character,
    // keep the reply in the player's scene playing that NPC instead of cutting back to the main character alone.
    const thirdPartyFocus = detectThirdPartySceneFocus({
        latestUserMessage,
        userName,
        charName,
        cast,
        presentActors,
    });
    if (thirdPartyFocus) {
        const userLabel = userName.trim() || (isFr ? 'le joueur' : 'the player');
        const targetList = thirdPartyFocus.targets.join(', ');
        const mainChar = thirdPartyFocus.mainCharName;
        sections.push(
            isFr
                ? `Focus de scène (IMPORTANT) : ${userLabel} interagit directement avec ${targetList} (séparément de ${mainChar}). Reste dans la scène de ${userLabel} et joue la réaction et le dialogue directs de ${targetList} — ne bascule PAS sur ${mainChar} seul(e) dans un autre lieu.`
                : `Scene focus (IMPORTANT): ${userLabel} is currently interacting directly with ${targetList} (separate from ${mainChar}). Stay in ${userLabel}'s scene and write ${targetList}'s direct reaction and dialogue — do NOT cut away to ${mainChar} alone elsewhere.`,
        );
    }

    // 1. Scene & Physical Presence (optional — disable to coexist with presence-ledger)
    if (settings.enablePresenceBlock && snapshot) {
        const sceneLines: string[] = [];
        const placeParts = [
            snapshot.scene.location ? (isFr ? `Lieu : ${snapshot.scene.location}` : `Location: ${snapshot.scene.location}`) : '',
            snapshot.scene.time ? (isFr ? `Moment : ${snapshot.scene.time}` : `Time: ${snapshot.scene.time}`) : '',
            snapshot.scene.weather
                ? (isFr ? `Ambiance/Météo : ${snapshot.scene.weather}` : `Atmosphere/Weather: ${snapshot.scene.weather}`)
                : '',
        ].filter(Boolean);
        if (placeParts.length) sceneLines.push(placeParts.join(' | '));
        if (presentActors.length) {
            sceneLines.push(
                isFr
                    ? `Présents en scène : ${presentActors.join(', ')}.`
                    : `Present in scene: ${presentActors.join(', ')}.`,
            );
        }
        if (snapshot.scene.physical_scars.length) {
            const cleanScars = dedupeAndFilterScars(
                snapshot.scene.physical_scars,
                effectiveBans,
                settings.enableSlopAuditor,
                MAX_DISPLAYED_SCARS,
            );
            if (cleanScars.length) {
                sceneLines.push(
                    isFr
                        ? `État physique & traces durables : ${cleanScars.join(' ; ')}.`
                        : `Physical state & lasting marks: ${cleanScars.join('; ')}.`,
                );
            }
        }
        if (snapshot.entities.inventory.length) {
            sceneLines.push(
                isFr
                    ? `Objets notables portés : ${snapshot.entities.inventory.join(', ')}.`
                    : `Notable carried items: ${snapshot.entities.inventory.join(', ')}.`,
            );
        }
        if (sceneLines.length) {
            const title = isFr ? 'Scène actuelle :' : 'Current scene:';
            sections.push(`${title}\n${sceneLines.map((l) => `- ${l}`).join('\n')}`);
        }
    }

    // 2. Active Cast: Agendas, Subtext Triplets (versioned overlay), Positive Epistemic Framing & [Spotlight due]
    const activeCast = cast.filter((c) => c.status === 'active');
    if (activeCast.length) {
        let relevantCast = presentActors.length
            ? activeCast.filter((c) => listContainsActor(presentActors, c.name))
            : activeCast.slice(0, 6);
        // When the player is in a separate scene with a third-party NPC, hide the absent main character's
        // agenda/subtext from this turn's cast block so the model doesn't gravitate back to them.
        if (thirdPartyFocus) {
            const withoutMain = relevantCast.filter(
                (c) =>
                    !actorMatchesName(c.name, thirdPartyFocus.mainCharName) &&
                    !(charName && actorMatchesName(c.name, charName)),
            );
            if (withoutMain.length > 0) relevantCast = withoutMain;
        }
        const versionedPsych = fronts?.fronts.npc_psychology;

        const castLines: string[] = [];
        for (const npc of relevantCast) {
            const psych = resolveVersionedPsychology(npc, versionedPsych);
            const spotlightTag = npc.turns_since_spoke >= 2 ? ' [Spotlight due]' : '';
            const details: string[] = [];
            if (psych.agenda) details.push(isFr ? `objectif : ${psych.agenda}` : `goal: ${psych.agenda}`);
            if (psych.surface_mask) details.push(isFr ? `masque : ${psych.surface_mask}` : `mask: ${psych.surface_mask}`);
            if (psych.hidden_motive) {
                details.push(isFr ? `mobile caché : ${psych.hidden_motive}` : `hidden motive: ${psych.hidden_motive}`);
            }
            if (settings.enablePresenceBlock && psych.epistemic_blindspot) {
                details.push(
                    isFr
                        ? `perspective limitée : ${psych.epistemic_blindspot}`
                        : `limited perspective: ${psych.epistemic_blindspot}`,
                );
            }
            if (npc.seed.voice_tic && !details.length) {
                details.push(isFr ? `voix : ${npc.seed.voice_tic}` : `voice: ${npc.seed.voice_tic}`);
            }
            if (details.length || spotlightTag) {
                const sep = isFr ? ' ; ' : '; ';
                castLines.push(`- ${npc.name}${spotlightTag}${details.length ? ` — ${details.join(sep)}` : ''}`);
            }
        }
        if (castLines.length) {
            const title = isFr ? 'Dynamique des personnages en scène :' : 'Active characters in scene:';
            sections.push(`${title}\n${castLines.join('\n')}`);
        }
    }

    // 3. Retrieved Memory Beats & Conditional Epistemic Secret Guardrail
    if (retrievedBeats.length) {
        const publicLines: string[] = [];
        const secretGuardrails: string[] = [];
        const turnWord = isFr ? 'Tour' : 'Turn';

        for (const beat of retrievedBeats.slice(0, MAX_RETRIEVED_BEATS)) {
            if (!beat.summary.trim()) continue;
            if (beat.visibility === 'secret' || beat.visibility === 'private') {
                if (settings.enablePresenceBlock && hasEntityOverlap(beat, latestUserMessage)) {
                    const oblivious = presentActors.filter((actor) => !listContainsActor(beat.witnesses, actor));
                    if (oblivious.length > 0) {
                        if (isFr) {
                            const witnessesLabel = beat.witnesses.length ? beat.witnesses.join(', ') : 'personne en scène';
                            secretGuardrails.push(
                                `- ⚠ Garde-fou épistémique : « ${beat.summary.trim()} » (connu uniquement de : ${witnessesLabel}). ${oblivious.join(', ')} l'ignorent et agissent strictement selon leurs propres perceptions.`,
                            );
                        } else {
                            const witnessesLabel = beat.witnesses.length ? beat.witnesses.join(', ') : 'nobody in scene';
                            secretGuardrails.push(
                                `- ⚠ Epistemic boundary: "${beat.summary.trim()}" (known only to: ${witnessesLabel}). ${oblivious.join(', ')} do not know this and act strictly on their own knowledge.`,
                            );
                        }
                    }
                }
            } else {
                const witnessSuffix = beat.witnesses.length
                    ? (isFr ? ` [témoins : ${beat.witnesses.join(', ')}]` : ` [witnesses: ${beat.witnesses.join(', ')}]`)
                    : '';
                publicLines.push(`- [${turnWord} #${beat.seq}] ${beat.summary.trim()}${witnessSuffix}`);
            }
        }

        if (publicLines.length) {
            const title = isFr
                ? 'Faits et souvenirs établis liés à cette scène :'
                : 'Relevant established facts & memories:';
            sections.push(`${title}\n${publicLines.join('\n')}`);
        }
        if (secretGuardrails.length) {
            const title = isFr ? 'Frontières de connaissance :' : 'Knowledge boundaries:';
            sections.push(`${title}\n${secretGuardrails.join('\n')}`);
        }
    }

    // 4. Showrunner Clocks, Conditional Pressures (auto-skipping expired TTL Fronts) & Offscreen Events
    let activeClocksOrPressures = 0;
    if (settings.enableShowrunner && fronts) {
        const frontLines: string[] = [];
        for (const clock of fronts.fronts.clocks) {
            activeClocksOrPressures += 1;
            frontLines.push(
                isFr
                    ? `- Horloge « ${clock.title} » (${clock.progress}/${clock.max}) — Enjeu : ${clock.stakes}`
                    : `- Clock "${clock.title}" (${clock.progress}/${clock.max}) — Stakes: ${clock.stakes}`,
            );
        }
        for (const pressure of fronts.fronts.pressures) {
            if (isFrontExpired(pressure, activeTurnIndex, msgIdToTurnIndex)) continue;
            activeClocksOrPressures += 1;
            frontLines.push(
                isFr
                    ? `- Pression « ${pressure.title} » — Si ${pressure.precondition} → ${pressure.effect}`
                    : `- Pressure "${pressure.title}" — If ${pressure.precondition} → ${pressure.effect}`,
            );
        }
        const recentOffscreen = fronts.fronts.offscreen_log.slice(-2);
        for (const ev of recentOffscreen) {
            const actorsTag = ev.actors.length ? ` (${ev.actors.join(', ')})` : '';
            frontLines.push(
                isFr
                    ? `- Hors-champ${actorsTag} : ${ev.summary}`
                    : `- Off-screen${actorsTag}: ${ev.summary}`,
            );
        }
        if (frontLines.length) {
            const title = isFr ? 'Tensions et fronts actifs :' : 'Active tensions & fronts:';
            sections.push(`${title}\n${frontLines.join('\n')}`);
        }
    }

    // 4b. Scene-Momentum Cue (Anti-Loop ONLY when scene is genuinely stalled & small cast)
    if (
        settings.enableShowrunner &&
        snapshot &&
        snapshot.scene.turns_since_delta >= 4 &&
        snapshot.scene.present_actors.length <= 3 &&
        activeClocksOrPressures > 0
    ) {
        const turns = snapshot.scene.turns_since_delta;
        sections.push(
            isFr
                ? `Dynamique de scène : Cette scène stagne depuis ${turns} tours — si cela reste naturel, introduis une légère interruption extérieure, une arrivée ou un signe d'une pression active pour faire avancer l'histoire.`
                : `Scene momentum: This scene has stayed static for ${turns} turns—if natural, introduce a small outside interruption, arrival, or nudge from an active pressure to move the story forward.`,
        );
    }

    // 5. Role-Free Casting Ready Bench (up to 5 bare names — never traps the LLM in a mismatched profession)
    if (settings.enableCastingOracle && bench.length > 0) {
        const maxBench = Math.max(5, CAST_BENCH_SIZE);
        const bareNames = bench
            .slice(0, maxBench)
            .map((npc) => npc.name.trim())
            .filter(Boolean);
        if (bareNames.length > 0) {
            sections.push(
                isFr
                    ? `Règle de nommage (si un nouvel inconnu/figurant est nommé, choisis un de ces noms au lieu d'en inventer — ne force aucune entrée) : ${bareNames.join(', ')}.`
                    : `Naming rule (if ANY new unnamed extra/reporter/bystander is named, pick from these instead of inventing a surname — do NOT force an entrance): ${bareNames.join(', ')}.`,
            );
        }
    }

    // 6. Positive Craft Nudge & Cloud-Effective Motif Rest (Anti-Slop for NanoGPT/cloud models)
    if (settings.enableSlopAuditor && snapshot?.slop_state) {
        if (snapshot.slop_state.craft_nudge?.trim()) {
            const nudge = snapshot.slop_state.craft_nudge.trim();
            if (isFr || detectChatLanguage([nudge], 'en') !== 'fr') {
                sections.push(
                    isFr
                        ? `Note de rythme : ${nudge}`
                        : `Pacing note: ${nudge}`,
                );
            }
        }

        const actorNames = [
            ...presentActors,
            ...cast.filter((c) => c.status === 'active').map((c) => c.name),
        ];
        const activeMotifs = selectCloudRestMotifs(
            snapshot.slop_state,
            suppressedBans,
            actorNames,
            MAX_CLOUD_REST_MOTIFS,
        );
        if (activeMotifs.length > 0) {
            sections.push(
                isFr
                    ? `Détails surexploités à mettre au repos pour les prochains tours (utilise des images neuves) : ${activeMotifs.join(', ')}.`
                    : `Overused details to rest for the next few turns (use fresh imagery instead): ${activeMotifs.join(', ')}.`,
            );
        }
    }

    if (!sections.length) return '';
    const passiveHeader = isFr ? PASSIVE_HEADER_FR : PASSIVE_HEADER_EN;
    return `<gm_context>\n${passiveHeader}\n\n${sections.join('\n\n')}\n</gm_context>`;
}

export interface ImpersonatePromptOptions {
    userName: string;
    charName: string;
    chatLang: ChatLang;
    /** Real in-scene NPC names (e.g. "Clara" on a card titled "ANOTHER CUP OF TEA"). */
    otherActors?: string[];
    /** Optional user direction extracted from Sigma's impersonate prompt or provided directly. */
    userDirection?: string;
    /** Hint whether recent player turns use first-person ("I"/"je"). */
    preferFirstPerson?: boolean;
    /** Optional Casting Ready Bench names to prevent slop names (e.g. Eleanor Vance) in impersonate drafts. */
    benchNames?: string[];
}

const IMPERSONATE_STRIP_BLOCK_RE = /<(?:gm_context|style_anchors)>[\s\S]*?<\/(?:gm_context|style_anchors)>/g;
const SIGMA_DIRECTION_RE = /^Follow this direction for what to write, without quoting it back:\s*([\s\S]+)$/im;

function detectUserFirstPerson(messages: PromptMessage[], chatLang: ChatLang): boolean {
    const recentUser = messages
        .filter((m) => m.role === 'user' && typeof m.content === 'string')
        .slice(-5);
    if (recentUser.length === 0) return false;
    const sample = recentUser.map((m) => String(m.content)).join('\n');
    if (chatLang === 'fr') {
        return /\b(?:je|j'|moi|mon|ma|mes)\b/i.test(sample);
    }
    return /\b(?:I|I'm|I've|I'd|I'll|my|me)\b/.test(sample);
}

function uniqueForbiddenActors(userName: string, charName: string, otherActors?: string[]): string[] {
    const userFold = foldText(userName).trim();
    const seen = new Set<string>();
    const result: string[] = [];
    const add = (raw: string | undefined) => {
        const clean = String(raw || '').trim();
        if (!clean) return;
        const f = foldText(clean).trim();
        if (!f || (userFold && f === userFold) || seen.has(f)) return;
        seen.add(f);
        result.push(clean);
    };
    for (const actor of otherActors ?? []) add(actor);
    add(charName);
    return result;
}

export function buildImpersonateGuard(opts: ImpersonatePromptOptions): string {
    const isFr = opts.chatLang === 'fr';
    const userLabel = opts.userName.trim() || (isFr ? 'le joueur' : 'the user');
    const forbidden = uniqueForbiddenActors(opts.userName, opts.charName, opts.otherActors);
    const forbiddenLabel = forbidden.length
        ? forbidden.join(', ')
        : (isFr ? 'le personnage' : 'the character');
    const primaryTarget = forbidden[0] || (isFr ? 'le personnage' : 'the character');
    const direction = opts.userDirection?.trim() || '';
    const benchNames = (opts.benchNames ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 5);

    if (isFr) {
        const lines = [
            `[OOC — Tour du joueur pour ${userLabel}]`,
            '<impersonate_guard>',
            `VERROU POV — ÉCRIS STRICTEMENT EN TANT QUE ${userLabel} (LE JOUEUR), JAMAIS EN TANT QUE ${forbiddenLabel}.`,
            `- Ignore pour ce tour uniquement les consignes précédentes demandant d'incarner ${forbiddenLabel} : tu rédiges UNIQUEMENT le prochain message de ${userLabel} en réponse à ${primaryTarget}.`,
            `- Décris UNIQUEMENT les paroles, actions et pensées de ${userLabel}.`,
            `- N'écris JAMAIS les dialogues, réactions, gestes ou pensées de ${forbiddenLabel} ni d'aucun autre PNJ — arrête-toi dès que ${userLabel} a fini d'agir ou de parler.`,
            opts.preferFirstPerson
                ? `- Écris à la première personne (« je ») et garde la longueur habituellement concise des précédents messages de ${userLabel}.`
                : `- Reprends la personne narrative et la longueur habituellement concise des précédents messages de ${userLabel}.`,
        ];
        if (benchNames.length > 0) {
            lines.push(`- Si ton message nomme un nouvel inconnu, collègue ou figurant, choisis un nom dans cette liste : ${benchNames.join(', ')}.`);
        }
        if (direction) {
            lines.push(`- DIRECTIVE DU JOUEUR (OBLIGATOIRE, sans la reciter) : ${direction}`);
        }
        lines.push('</impersonate_guard>');
        return lines.join('\n');
    }

    const lines = [
        `[OOC — Player Turn for ${userLabel}]`,
        '<impersonate_guard>',
        `POV OVERRIDE — WRITE STRICTLY AS ${userLabel} (THE PLAYER), NEVER AS ${forbiddenLabel}.`,
        `- Ignore earlier GM/character-role instructions to play ${forbiddenLabel} for this turn only: you are drafting ONLY ${userLabel}'s next message in reply to ${primaryTarget}.`,
        `- Describe ONLY ${userLabel}'s own words, actions, and internal thoughts.`,
        `- NEVER write dialogue, reactions, movements, or thoughts for ${forbiddenLabel} or any other NPC — stop as soon as ${userLabel} finishes acting or speaking.`,
        opts.preferFirstPerson
            ? `- Write in first person ("I" / "my") and match the typical concise length of ${userLabel}'s previous messages.`
            : `- Match the narrative person (first/third person) and typical concise length of ${userLabel}'s previous messages.`,
    ];
    if (benchNames.length > 0) {
        lines.push(`- If your message names any new bystander, colleague, or unnamed extra, pick a name from: ${benchNames.join(', ')}.`);
    }
    if (direction) {
        lines.push(`- USER DIRECTION (MANDATORY — follow this without quoting it back): ${direction}`);
    }
    lines.push('</impersonate_guard>');
    return lines.join('\n');
}

/**
 * Shapes the assembled prompt for Project Sigma's "Write my next message for me" (`impersonate`) trigger:
 * 1. Strips `<gm_context>` (which instructs "never act/decide for the user" and leaks NPC agendas/hidden motives)
 *    and `<style_anchors>` (NPC-voice Golden Turns) from `system` messages, even when `joinSystem` merged them.
 * 2. Extracts Sigma's user direction (`Follow this direction...`) so it isn't buried inside a late `system` block.
 * 3. Appends an unambiguous `<impersonate_guard>` as a final `role: 'user'` OOC turn naming all present NPCs
 *    (not just the card title) and placing the user's own direction last for maximum model obedience (GLM-4.7, etc.).
 */
export function prepareImpersonatePrompt(
    messages: PromptMessage[],
    opts: ImpersonatePromptOptions,
): PromptMessage[] {
    let extractedDirection = opts.userDirection?.trim() || '';
    const cleaned: PromptMessage[] = [];

    for (const msg of messages) {
        if (msg.role === 'system' && typeof msg.content === 'string') {
            let text = msg.content.replace(IMPERSONATE_STRIP_BLOCK_RE, '');
            const dirMatch = text.match(SIGMA_DIRECTION_RE);
            if (dirMatch) {
                if (!extractedDirection) extractedDirection = dirMatch[1].trim();
                text = text.replace(SIGMA_DIRECTION_RE, '');
            }
            const stripped = text.replace(/\n{3,}/g, '\n\n').trim();
            if (!stripped) continue;
            cleaned.push(stripped === msg.content ? msg : { ...msg, content: stripped });
        } else {
            cleaned.push(msg);
        }
    }

    const preferFirstPerson =
        opts.preferFirstPerson !== undefined
            ? opts.preferFirstPerson
            : detectUserFirstPerson(cleaned, opts.chatLang);

    const guard = buildImpersonateGuard({
        ...opts,
        userDirection: extractedDirection,
        preferFirstPerson,
    });

    cleaned.push({ role: 'user', content: guard });
    return cleaned;
}

/**
 * Appends a high-authority trailing `role: 'user'` OOC override when the player is in a split scene
 * interacting directly with a third-party NPC, overriding the top-level "write only {{char}}'s turn" prompt.
 */
export function applyThirdPartySceneOverride(
    messages: PromptMessage[],
    opts: {
        targets: string[];
        mainCharName: string;
        userName: string;
        chatLang: ChatLang;
    },
): PromptMessage[] {
    if (!opts.targets.length || !opts.mainCharName.trim()) return messages;
    const isFr = opts.chatLang === 'fr';
    const userLabel = opts.userName.trim() || (isFr ? 'le joueur' : 'the player');
    const targetList = opts.targets.join(', ');
    const mainChar = opts.mainCharName.trim();

    const content = isFr
        ? [
              `[OOC — Focus de scène : ${targetList}]`,
              '<scene_focus_override>',
              `CHANGEMENT DE SCÈNE — POUR CE TOUR UNIQUEMENT, JOUE ${targetList} (PAS ${mainChar}).`,
              `- Ignore pour ce tour la consigne initiale demandant de ne jouer que ${mainChar} : ${userLabel} est dans une scène séparée et parle directement à ${targetList}, ${mainChar} n'est PAS dans la pièce.`,
              `- Écris UNIQUEMENT la réaction directe, les gestes et les répliques de ${targetList} en réponse au dernier message de ${userLabel}.`,
              `- Ne bascule PAS sur ${mainChar}, ne raconte pas ce que ${mainChar} fait ailleurs, et n'écris ni actions ni paroles pour ${userLabel}.`,
              '</scene_focus_override>',
          ].join('\n')
        : [
              `[OOC — Scene Focus: ${targetList}]`,
              '<scene_focus_override>',
              `SCENE OVERRIDE — FOR THIS TURN ONLY, PLAY ${targetList} (NOT ${mainChar}).`,
              `- Ignore the earlier instruction to write only ${mainChar}'s turn: ${userLabel} is in a separate scene talking directly to ${targetList}, and ${mainChar} is NOT in the room.`,
              `- Write ONLY ${targetList}'s direct reaction, body language, and spoken dialogue replying to ${userLabel}'s last message.`,
              `- Do NOT cut back to ${mainChar}, do NOT narrate what ${mainChar} is doing elsewhere, and do NOT write actions or dialogue for ${userLabel}.`,
              '</scene_focus_override>',
          ].join('\n');

    return [...messages, { role: 'user', content }];
}

/**
 * When the user hits Send with an empty composer box (`trigger === 'normal'` right after an `assistant` reply),
 * LLMs often try to fill the missing player turn by speaking/acting for `userName`.
 * Adds a crisp 1-line guard keeping the consecutive bubble strictly on the character/NPCs.
 */
export function applyConsecutiveBeatGuard(
    messages: PromptMessage[],
    opts: { userName: string; charName: string; chatLang: ChatLang; otherActors?: string[] },
): PromptMessage[] {
    let lastTurnRole: string | null = null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const r = messages[i].role;
        if (r === 'user' || r === 'assistant') {
            lastTurnRole = r;
            break;
        }
    }
    if (lastTurnRole !== 'assistant') return messages;

    const isFr = opts.chatLang === 'fr';
    const userLabel = opts.userName.trim() || (isFr ? 'le joueur' : 'the user');
    const actors = uniqueForbiddenActors(opts.userName, opts.charName, opts.otherActors);
    const charList = actors.length ? actors.join(', ') : (isFr ? 'le personnage' : 'the character');

    const note = isFr
        ? `Tour consécutif du personnage : ${userLabel} reste silencieux et laisse la scène avancer. Écris UNIQUEMENT la suite du côté de ${charList} / des PNJ (geste, pensée, ambiance) — n'écris JAMAIS de paroles, d'actions, de pensées ni de décisions pour ${userLabel}.`
        : `Consecutive character beat: ${userLabel} stays silent and lets the scene continue. Write ONLY ${charList} / NPCs continuing the moment (a follow-up thought, gesture, or ambient shift) — NEVER write dialogue, actions, thoughts, or decisions for ${userLabel}.`;

    const out = messages.slice();
    // Prefer inserting inside the trailing <gm_context> block if present
    for (let i = out.length - 1; i >= 0; i--) {
        const m = out[i];
        if (m.role === 'system' && typeof m.content === 'string' && m.content.includes('</gm_context>')) {
            out[i] = {
                ...m,
                content: m.content.replace('</gm_context>', `\n${note}\n</gm_context>`),
            };
            return out;
        }
    }
    const last = out[out.length - 1];
    if (last && last.role === 'system' && typeof last.content === 'string') {
        out[out.length - 1] = { ...last, content: `${last.content}\n\n${note}` };
    } else {
        out.push({ role: 'system', content: note });
    }
    return out;
}

export function registerPromptPipeline(ctx: ServerContext, deps: PromptPipelineDeps): void {
    const detectLangForChat = (db: Database, chatId: string, upTo?: number): ChatLang => {
        const recentTexts: string[] = [];
        try {
            const rows = ctx.stores.chats.listMessageRows(db, chatId) as Array<{ seq: number; msg: Message }> | undefined;
            if (Array.isArray(rows) && rows.length > 0) {
                for (let i = rows.length - 1; i >= 0 && recentTexts.length < LANG_DETECT_WINDOW; i--) {
                    const row = rows[i];
                    if (upTo !== undefined && row.seq > upTo) continue;
                    if (!row.msg || row.msg.is_system) continue;
                    const shown = ctx.messages.shown(row.msg).trim();
                    if (shown) recentTexts.push(shown);
                }
            }
        } catch {
            // Fall back to ctx.prompt.read below
        }

        if (recentTexts.length === 0) {
            const promptChat = ctx.prompt.read(db, chatId);
            if (promptChat?.history?.length) {
                for (let i = promptChat.history.length - 1; i >= 0 && recentTexts.length < LANG_DETECT_WINDOW; i--) {
                    const h = promptChat.history[i];
                    if (upTo !== undefined && h.seq > upTo) continue;
                    const shown = ctx.messages.shown(h.msg).trim();
                    if (shown) recentTexts.push(shown);
                }
            }
        }

        return detectChatLanguage(recentTexts, 'en');
    };

    const buildStyleAnchorsText = (db: Database, chatId: string | null, lastSeq: number | null): string => {
        if (!chatId) return '';
        const upTo = lastSeq ?? undefined;
        const goldenTurns = deps.listGoldenTurns(db, chatId, upTo);
        if (!goldenTurns.length) return '';
        const chatLang = detectLangForChat(db, chatId, upTo);
        return renderStyleAnchors(goldenTurns, chatLang);
    };

    const buildArchiveText = (db: Database, chatId: string | null, lastSeq: number | null): string => {
        if (!chatId) return '';
        const upTo = lastSeq ?? undefined;
        const summaries = deps.listSceneSummaries(db, chatId, upTo);
        if (!summaries.length) return '';
        const chatLang = detectLangForChat(db, chatId, upTo);
        return renderArchive(summaries, chatLang);
    };

    const buildGmContextText = (db: Database, chatId: string | null, lastSeq: number | null): string => {
        if (!chatId) return '';
        const settings = deps.getSettings(db);
        const upTo = lastSeq ?? undefined;
        const chatLang = detectLangForChat(db, chatId, upTo);
        const snapshot = deps.stateAsOf(db, chatId, upTo);
        const fronts = settings.enableShowrunner ? deps.frontsAsOf(db, chatId, upTo) : null;
        const cast = deps.listCast(db, chatId);

        let bench: CastNpcRow[] = [];
        if (settings.enableCastingOracle) {
            const explicitCulture = deps.getChatCultureExplicit
                ? deps.getChatCultureExplicit(db, chatId)
                : (ctx.chatSlot.get<MaestroChatSlot>(db, chatId)?.culturePool ?? null);
            const culture: CulturePoolId = explicitCulture ?? (chatLang === 'en' ? 'en_modern' : settings.culturePool);
            const existingBench = cast.filter((c) => c.status === 'bench');
            const benchMatchesCultureAndSize =
                existingBench.length >= CAST_BENCH_SIZE &&
                existingBench.every((c) => c.culture === culture);
            bench = benchMatchesCultureAndSize
                ? existingBench
                : deps.ensureBench(db, chatId, culture, chatLang);
        }

        const chatSlot = ctx.chatSlot.get<MaestroChatSlot>(db, chatId);
        const pendingDirectiveObj = deps.getPendingDirective
            ? deps.getPendingDirective(db, chatId)
            : (chatSlot?.pendingDirective ?? null);
        const pendingDirective = pendingDirectiveObj?.text?.trim() || null;
        const suppressedBans = Array.isArray(chatSlot?.suppressedBans) ? chatSlot.suppressedBans : [];
        const manualBans = Array.isArray(chatSlot?.manualBans) ? chatSlot.manualBans : [];
        const effectiveSnapshot =
            snapshot && manualBans.length > 0
                ? {
                      ...snapshot,
                      slop_state: {
                          ...snapshot.slop_state,
                          dynamic_bans: Array.from(
                              new Set([...manualBans, ...(snapshot.slop_state.dynamic_bans ?? [])]),
                          ),
                      },
                  }
                : snapshot;

        const latestUserMessage = deps.getLatestUserMessage(db, chatId, upTo);
        const query = buildRetrievalQuery(latestUserMessage, snapshot);
        const retrievedBeats = query
            ? deps.searchBeats(db, chatId, query, upTo, MAX_RETRIEVED_BEATS)
            : [];

        // Build immutable message-id -> active-turn-index map for Front TTL expiry
        let activeTurnIndex: number | undefined;
        let msgIdToTurnIndex: Map<number, number> | undefined;
        if (settings.enableShowrunner && fronts && fronts.fronts.pressures.length > 0) {
            const promptChat = ctx.prompt.read(db, chatId);
            if (promptChat) {
                const filtered = upTo !== undefined
                    ? promptChat.history.filter((h) => h.seq <= upTo)
                    : promptChat.history;
                msgIdToTurnIndex = new Map<number, number>();
                filtered.forEach((h, idx) => {
                    msgIdToTurnIndex!.set(h.id, idx);
                });
                activeTurnIndex = Math.max(0, filtered.length - 1);
            }
        }

        const chatNames = ctx.prompt.names(db, chatId);
        return renderGmContext({
            settings,
            snapshot: effectiveSnapshot,
            fronts,
            cast,
            bench,
            retrievedBeats,
            latestUserMessage,
            userName: chatNames?.userName ?? '',
            charName: chatNames?.charName ?? '',
            chatLang,
            pendingDirective,
            suppressedBans,
            activeTurnIndex,
            msgIdToTurnIndex,
        });
    };

    // Double-expansion safe pattern: blocks return macro names only; macros resolve dynamic text
    ctx.prompt.addBlock({
        id: 'maestro-style-anchors',
        position: 'pre_history',
        role: 'system',
        order: 50,
        text: ({ db, chatId, lastSeq }) => (buildStyleAnchorsText(db, chatId, lastSeq) ? '{{maestro_style_anchors}}' : ''),
    });

    ctx.prompt.addBlock({
        id: 'maestro-archive',
        position: 'pre_history',
        role: 'system',
        order: 90,
        text: ({ db, chatId, lastSeq }) => (buildArchiveText(db, chatId, lastSeq) ? '{{maestro_archive}}' : ''),
    });

    ctx.prompt.addBlock({
        id: 'maestro-context',
        position: 'post_history',
        role: 'system',
        order: 100,
        text: ({ db, chatId, lastSeq }) => (buildGmContextText(db, chatId, lastSeq) ? '{{maestro_context}}' : ''),
    });

    ctx.macros.add('maestro_style_anchors', ({ db, chatId, lastSeq }) =>
        buildStyleAnchorsText(db, chatId, lastSeq),
    );

    ctx.macros.add('maestro_archive', ({ db, chatId, lastSeq }) =>
        buildArchiveText(db, chatId, lastSeq),
    );

    ctx.macros.add('maestro_context', ({ db, chatId, lastSeq }) =>
        buildGmContextText(db, chatId, lastSeq),
    );

    // Impersonate POV guard, history de-slop, then strided trimming in `prompt.final` (priority -50 runs after other prompt hooks)
    ctx.hooks.add(
        'prompt.final',
        (messages, facts) => {
            const settings = deps.getSettings(facts.db);
            let out = messages;
            if (facts.trigger === 'impersonate') {
                const names = facts.chatId ? ctx.prompt.names(facts.db, facts.chatId) : null;
                const chatLang = facts.chatId ? detectLangForChat(facts.db, facts.chatId) : 'en';
                const snap = facts.chatId ? deps.stateAsOf(facts.db, facts.chatId) : null;
                const otherActors = snap?.scene.present_actors ?? [];
                const benchNames =
                    settings.enableCastingOracle && facts.chatId
                        ? deps.listCast(facts.db, facts.chatId).filter((c) => c.status === 'bench').map((c) => c.name)
                        : [];
                out = prepareImpersonatePrompt(out, {
                    userName: names?.userName ?? '',
                    charName: names?.charName ?? '',
                    chatLang,
                    otherActors,
                    benchNames,
                });
            } else if (
                facts.trigger === 'normal' ||
                facts.trigger === 'regenerate' ||
                facts.trigger === 'swipe'
            ) {
                const names = facts.chatId ? ctx.prompt.names(facts.db, facts.chatId) : null;
                const chatLang = facts.chatId ? detectLangForChat(facts.db, facts.chatId) : 'en';
                const snap = facts.chatId ? deps.stateAsOf(facts.db, facts.chatId) : null;
                const otherActors = snap?.scene.present_actors ?? [];
                if (facts.trigger === 'normal') {
                    out = applyConsecutiveBeatGuard(out, {
                        userName: names?.userName ?? '',
                        charName: names?.charName ?? '',
                        chatLang,
                        otherActors,
                    });
                }
                // Check the last conversational message actually in `out` (accurate for normal, regenerate, and swipe)
                let lastConv: PromptMessage | null = null;
                for (let i = out.length - 1; i >= 0; i--) {
                    if (out[i].role === 'user' || out[i].role === 'assistant') {
                        lastConv = out[i];
                        break;
                    }
                }
                if (lastConv && lastConv.role === 'user' && typeof lastConv.content === 'string') {
                    const cast = facts.chatId ? deps.listCast(facts.db, facts.chatId) : [];
                    const focus = detectThirdPartySceneFocus({
                        latestUserMessage: lastConv.content,
                        userName: names?.userName ?? '',
                        charName: names?.charName ?? '',
                        cast,
                        presentActors: otherActors,
                    });
                    if (focus) {
                        out = applyThirdPartySceneOverride(out, {
                            targets: focus.targets,
                            mainCharName: focus.mainCharName,
                            userName: names?.userName ?? '',
                            chatLang,
                        });
                    }
                }
            }
            if (settings.enableHistoryScrub) {
                const extra =
                    facts.chatId && deps.getScrubPhrases
                        ? deps.getScrubPhrases(facts.db, facts.chatId)
                        : { learned: [], recent: [] };
                out = scrubHistory(out, [...STATIC_SCRUB_PHRASES, ...extra.learned], extra.recent, {
                    keepLastAssistant: facts.trigger === 'continue',
                });
            }
            if (!settings.enableHistoryTrim) return out;
            return trimHistoryStrided(out, settings.contextBudgetTokens, {
                minVerbatimTurns: MIN_VERBATIM_TURNS,
                stride: HISTORY_TRIM_STRIDE,
            });
        },
        { priority: -50 },
    );
}
