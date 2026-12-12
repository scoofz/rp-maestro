import type {
    Database,
    Message,
    PromptMessage,
    ServerContext,
} from 'sigma-extensions';
import {
    HISTORY_TRIM_STRIDE,
    MAX_GOLDEN_TURNS,
    MIN_VERBATIM_TURNS,
} from '../shared/constants.ts';
import { detectChatLanguage, type ChatLang } from '../shared/lang.ts';
import { NAME_POOLS } from '../shared/name-pools.ts';
import { STOPWORDS } from '../shared/slop-lists.ts';
import type {
    BeatRow,
    CastNpcRow,
    CulturePoolId,
    FrontsRow,
    MaestroChatSlot,
    MaestroSettings,
    PressureFront,
    ShowrunnerNpcUpdate,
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
}

export interface RenderGmContextInput {
    settings: MaestroSettings;
    snapshot: SnapshotRow | null;
    fronts: FrontsRow | null;
    cast: CastNpcRow[];
    bench: CastNpcRow[];
    retrievedBeats: BeatRow[];
    latestUserMessage: string;
    chatLang?: ChatLang;
    pendingDirective?: string | null;
    activeTurnIndex?: number;
    msgIdToTurnIndex?: ReadonlyMap<number, number>;
}

const MAX_GOLDEN_CHARS = 520;
const MAX_ARCHIVE_SUMMARIES = 12;
const MAX_RETRIEVED_BEATS = 6;
const LANG_DETECT_WINDOW = 8;

const PASSIVE_HEADER_EN =
    'Passive GM reference only — do NOT recite it or try to use every item. Advance only one immediate dramatic beat, match the typical length of recent replies, and hand back to the user.';
const PASSIVE_HEADER_FR =
    'Référence passive du MJ uniquement — ne la récite pas et n\'essaie pas de tout utiliser. Ne joue qu\'un seul temps dramatique immédiat, respecte la longueur habituelle des réponses précédentes et rends la main au joueur.';

const LEGACY_FR_ROLE_TO_EN = new Map<string, string>();
const LEGACY_FR_ROLES = new Set<string>();
for (const pool of Object.values(NAME_POOLS)) {
    const frList = pool.rolesFr ?? pool.roles;
    const enList = pool.rolesEn ?? [];
    for (let i = 0; i < frList.length; i++) {
        const frKey = frList[i].trim().toLowerCase();
        if (!frKey) continue;
        const enVal = enList[i]?.trim();
        if (enVal && enVal.toLowerCase() === frKey) continue;
        LEGACY_FR_ROLES.add(frKey);
        if (enVal) LEGACY_FR_ROLE_TO_EN.set(frKey, enVal);
    }
}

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

function foldText(input: string): string {
    return String(input || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
}

function tokenizeKeywords(text: string): string[] {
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
export function renderArchive(sceneSummaries: BeatRow[], chatLang: ChatLang = 'en'): string {
    const kept = sceneSummaries
        .filter((b) => b.summary.trim())
        .slice(-MAX_ARCHIVE_SUMMARIES);
    if (!kept.length) return '';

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

/**
 * Builds a concise FTS5 / keyword retrieval query from the latest user message + active scene context.
 */
export function buildRetrievalQuery(latestUserMessage: string, snapshot: SnapshotRow | null): string {
    const terms: string[] = [];
    const seen = new Set<string>();
    const pushTerms = (text: string, max: number) => {
        for (const w of tokenizeKeywords(text)) {
            if (seen.has(w)) continue;
            seen.add(w);
            terms.push(w);
            if (terms.length >= max) break;
        }
    };

    pushTerms(latestUserMessage, 6);
    if (snapshot) {
        if (snapshot.scene.location) pushTerms(snapshot.scene.location, 8);
        for (const actor of snapshot.scene.present_actors) {
            pushTerms(actor, 10);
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
export function renderGmContext(input: RenderGmContextInput): string {
    const {
        settings,
        snapshot,
        fronts,
        cast,
        bench,
        retrievedBeats,
        latestUserMessage,
        chatLang = 'en',
        pendingDirective,
        activeTurnIndex,
        msgIdToTurnIndex,
    } = input;

    const isFr = chatLang === 'fr';
    const sections: string[] = [];
    const presentActors = snapshot?.scene.present_actors ?? [];

    // 0. One-Shot Director Directive (/cmd & Spotlight) — highest priority for THIS turn only
    const directiveText = pendingDirective?.trim() || '';
    if (directiveText) {
        sections.push(
            isFr
                ? `Directive immédiate du MJ (pour CE tour uniquement) : ${directiveText}`
                : `Immediate director cue (for THIS turn only): ${directiveText}`,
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
            sceneLines.push(
                isFr
                    ? `État physique & traces durables : ${snapshot.scene.physical_scars.join(' ; ')}.`
                    : `Physical state & lasting marks: ${snapshot.scene.physical_scars.join('; ')}.`,
            );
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
        const relevantCast = presentActors.length
            ? activeCast.filter((c) => listContainsActor(presentActors, c.name))
            : activeCast.slice(0, 6);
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

    // 4b. Scene-Momentum Cue (Anti-Loop when scene stays static for >= 5 turns with active pressures/clocks)
    if (
        settings.enableShowrunner &&
        snapshot &&
        snapshot.scene.turns_in_scene >= 5 &&
        activeClocksOrPressures > 0
    ) {
        const turns = snapshot.scene.turns_in_scene;
        sections.push(
            isFr
                ? `Dynamique de scène : Cette scène est restée dans le même lieu depuis ${turns} tours — si cela reste naturel, introduis une légère interruption extérieure, une arrivée ou un signe d'une pression active pour faire avancer l'histoire.`
                : `Scene momentum: This scene has stayed in the same setting for ${turns} turns—if natural, introduce a small outside interruption, arrival, or nudge from an active pressure to move the story forward.`,
        );
    }

    // 5. Ultra-Compact Casting Ready Bench (Zero-Slop NPC Oracle)
    if (settings.enableCastingOracle && bench.length > 0) {
        const compactItems = bench.slice(0, 3).map((npc) => {
            const role = npc.seed.role_hint?.trim();
            if (!role) return npc.name;
            if (!isFr) {
                const lower = role.toLowerCase();
                const mappedEn = LEGACY_FR_ROLE_TO_EN.get(lower);
                if (mappedEn) return `${npc.name} (${mappedEn})`;
                if (LEGACY_FR_ROLES.has(lower) || detectChatLanguage([role], 'en') === 'fr') {
                    return npc.name;
                }
            }
            return `${npc.name} (${role})`;
        });
        sections.push(
            isFr
                ? `Noms de réserve optionnels (UNIQUEMENT si un nouvel inconnu apparaît naturellement — ne force aucune entrée) : ${compactItems.join(', ')}.`
                : `Optional spare names (ONLY if a new unnamed extra naturally appears — do NOT force an entrance): ${compactItems.join(', ')}.`,
        );
    }

    // 6. Positive Craft Nudge (ONLY when structural monotony detected; never lists banned words)
    if (settings.enableSlopAuditor && snapshot?.slop_state.craft_nudge?.trim()) {
        const nudge = snapshot.slop_state.craft_nudge.trim();
        if (isFr || detectChatLanguage([nudge], 'en') !== 'fr') {
            sections.push(
                isFr
                    ? `Note de rythme : ${nudge}`
                    : `Pacing note: ${nudge}`,
            );
        }
    }

    if (!sections.length) return '';
    const passiveHeader = isFr ? PASSIVE_HEADER_FR : PASSIVE_HEADER_EN;
    return `<gm_context>\n${passiveHeader}\n\n${sections.join('\n\n')}\n</gm_context>`;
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
            const existingBench = cast.filter((c) => c.status === 'bench');
            if (existingBench.length > 0) {
                bench = existingBench;
            } else {
                const explicitCulture = deps.getChatCultureExplicit
                    ? deps.getChatCultureExplicit(db, chatId)
                    : (ctx.chatSlot.get<MaestroChatSlot>(db, chatId)?.culturePool ?? null);
                const culture: CulturePoolId = explicitCulture ?? (chatLang === 'en' ? 'en_modern' : settings.culturePool);
                bench = deps.ensureBench(db, chatId, culture, chatLang);
            }
        }

        const pendingDirectiveObj = deps.getPendingDirective
            ? deps.getPendingDirective(db, chatId)
            : (ctx.chatSlot.get<MaestroChatSlot>(db, chatId)?.pendingDirective ?? null);
        const pendingDirective = pendingDirectiveObj?.text?.trim() || null;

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

        return renderGmContext({
            settings,
            snapshot,
            fronts,
            cast,
            bench,
            retrievedBeats,
            latestUserMessage,
            chatLang,
            pendingDirective,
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

    // Strided history trimming in `prompt.final` (priority -50 runs after other prompt hooks)
    ctx.hooks.add(
        'prompt.final',
        (messages, facts) => {
            const settings = deps.getSettings(facts.db);
            if (!settings.enableHistoryTrim) return messages;
            return trimHistoryStrided(messages, settings.contextBudgetTokens, {
                minVerbatimTurns: MIN_VERBATIM_TURNS,
                stride: HISTORY_TRIM_STRIDE,
            });
        },
        { priority: -50 },
    );
}
