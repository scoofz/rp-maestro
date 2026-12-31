import type { Database, Message, PromptMessage, ServerContext } from 'sigma-extensions';
import { detectChatLanguage, type ChatLang } from '../shared/lang.ts';
import type {
    BeatRow,
    CardDigestData,
    CastNpcRow,
    FrontsRow,
    MaestroSettings,
    NextBeatStyle,
    NextBeatSuggestion,
    SnapshotRow,
} from '../shared/types.ts';
import {
    callLocalWithMacFallback,
    callSigmaBackgroundChat,
    canUseLocalBackground,
    localModel,
    MAC_EXTRA_BODY,
} from './local-route.ts';
import { renderArchive } from './prompt.ts';
import { callDirectLinuxShowrunner, repairTruncatedJson } from './showrunner.ts';

export const NEXT_BEAT_STYLES: readonly NextBeatStyle[] = ['stakes', 'crossroads', 'character', 'twist'];

const MAX_RECENT_MESSAGES = 6;
const MAX_MESSAGE_CHARS = 1_200;
const MAX_SUGGESTIONS = 3;

export interface NextBeatsDeps {
    getSettings(db: Database): MaestroSettings;
    stateAsOf(db: Database, chatId: string, upToSeq?: number): SnapshotRow | null;
    frontsAsOf(db: Database, chatId: string, upToSeq?: number): FrontsRow | null;
    listSceneSummaries(db: Database, chatId: string, upToSeq?: number): BeatRow[];
    listCast(db: Database, chatId: string): CastNpcRow[];
    getStoryBible?(db: Database, chatId: string): CardDigestData | null;
}

export interface NextBeatsEngine {
    generateNextBeats(
        db: Database,
        chatId: string,
        style: NextBeatStyle,
        signal?: AbortSignal,
    ): Promise<{ style: NextBeatStyle; lang: ChatLang; beats: NextBeatSuggestion[] }>;
}

export interface BuildNextBeatsInput {
    style: NextBeatStyle;
    chatLang: ChatLang;
    charName: string;
    userName: string;
    storyBible: CardDigestData | null;
    archiveSummaries: BeatRow[];
    snapshot: SnapshotRow | null;
    fronts: FrontsRow | null;
    activeCast: CastNpcRow[];
    recentTranscript: string;
    fence: (text: string) => string;
}

function normalizeSuggestion(item: unknown): NextBeatSuggestion | null {
    if (!item || typeof item !== 'object') return null;
    const rec = item as Record<string, unknown>;
    const title = String(rec.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const beat = String(rec.beat ?? rec.summary ?? rec.description ?? '').trim().slice(0, 500);
    if (!title && !beat) return null;
    const emojiRaw = String(rec.emoji ?? '').trim();
    const emoji = emojiRaw && emojiRaw.length <= 8 ? emojiRaw : '✨';
    const directiveRaw = String(rec.directive ?? '').replace(/\s+/g, ' ').trim();
    const directive = (directiveRaw || beat || title).slice(0, 260);
    return {
        title: title || directive.slice(0, 48),
        emoji,
        beat: beat || directive,
        directive,
    };
}

/**
 * Parses Maestro Next Beats JSON output from local or cloud LLMs,
 * tolerating `<think>` blocks, markdown fences, mild truncation, or top-level arrays.
 */
export function parseNextBeatsJson(raw: string): NextBeatSuggestion[] {
    if (!raw || !raw.trim()) return [];
    let list: unknown[] = [];

    const obj = repairTruncatedJson(raw);
    if (obj) {
        if (Array.isArray(obj.beats)) list = obj.beats;
        else if (Array.isArray(obj.suggestions)) list = obj.suggestions;
        else if (Array.isArray(obj.options)) list = obj.options;
    }

    if (list.length === 0) {
        const cleaned = raw
            .replace(/<think\b[^>]*>[\s\S]*?<\/think\s*>/gi, '')
            .replace(/^```(?:json)?\s*\n?/i, '')
            .replace(/\n?```\s*$/i, '')
            .trim();
        const arrStart = cleaned.indexOf('[');
        const arrEnd = cleaned.lastIndexOf(']');
        if (arrStart >= 0 && arrEnd > arrStart) {
            try {
                const parsed = JSON.parse(cleaned.slice(arrStart, arrEnd + 1));
                if (Array.isArray(parsed)) list = parsed;
            } catch {
                // ignore
            }
        }
    }

    const out: NextBeatSuggestion[] = [];
    for (const item of list) {
        const norm = normalizeSuggestion(item);
        if (!norm) continue;
        out.push(norm);
        if (out.length >= MAX_SUGGESTIONS) break;
    }
    return out;
}

function lensInstruction(style: NextBeatStyle, lang: ChatLang): string {
    if (lang === 'fr') {
        switch (style) {
            case 'stakes':
                return 'Angle : MONTER LA TENSION — fais avancer une horloge active, active une pression existante, ou provoque une conséquence concrète des événements récents ou hors-champ.';
            case 'crossroads':
                return 'Angle : CARREFOUR — propose 3 directions narratives nettement différentes qui obligent les personnages à choisir une voie (sans répéter le passé).';
            case 'character':
                return 'Angle : INTIME & PNJ — exploite les objectifs, masques, mobiles cachés ou angles morts des personnages actifs (ou ramène un PNJ négligé).';
            case 'twist':
                return 'Angle : IMPRÉVU — introduis une surprise crédible et cohérente avec le monde, les preuves, ou les événements hors-champ déjà posés (jamais un délire sorti de nulle part).';
        }
    }
    switch (style) {
        case 'stakes':
            return 'Lens: RAISE THE STAKES — advance an active clock, trigger an existing pressure, or surface a concrete consequence from recent or off-screen events.';
        case 'crossroads':
            return 'Lens: CROSSROADS — propose 3 sharply distinct narrative directions that force a meaningful choice (grounded in the current plot, never generic filler).';
        case 'character':
            return 'Lens: CHARACTER — lean into active characters’ goals, masks, hidden motives, or blindspots (or bring back an underused cast member).';
        case 'twist':
            return 'Lens: WILDCARD — introduce a plausible surprise tied strictly to established facts, props, threats, or off-screen events (never random nonsense).';
    }
}

export function buildNextBeatsMessages(input: BuildNextBeatsInput): PromptMessage[] {
    const isFr = input.chatLang === 'fr';
    const systemPrompt = isFr
        ? [
              'Tu es le Showrunner de RP Maestro. Tu proposes 3 pistes concrètes pour la suite immédiate de l’histoire, strictement ancrées dans la chronique, les Fronts/Horloges et le Cast actif.',
              lensInstruction(input.style, 'fr'),
              'Réponds UNIQUEMENT par un objet JSON valide (aucun texte autour) :',
              '{',
              '  "beats": [',
              '    {',
              '      "title": "Titre court (2 à 5 mots)",',
              '      "emoji": "1 emoji",',
              '      "beat": "Ce qui se passe concrètement au prochain tour (2 à 3 phrases vivantes).",',
              '      "directive": "Consigne concise (1 phrase impérative) destinée au MJ pour le prochain tour."',
              '    }',
              '  ]',
              '}',
              'Règles strictes : exactement 3 pistes, zéro cliché générique, ne contredis aucun fait établi, tout en FRANÇAIS.',
          ].join('\n')
        : [
              'You are the RP Maestro Showrunner. Propose 3 concrete next-beat directions for the immediate next turn, strictly grounded in the Story Archive, active Fronts/Clocks, and Active Cast.',
              lensInstruction(input.style, 'en'),
              'Respond ONLY with a single valid JSON object (no surrounding prose):',
              '{',
              '  "beats": [',
              '    {',
              '      "title": "Short headline (2 to 5 words)",',
              '      "emoji": "1 emoji",',
              '      "beat": "What concretely happens next (2-3 vivid sentences).",',
              '      "directive": "Concise 1-sentence imperative cue for the narrator next turn."',
              '    }',
              '  ]',
              '}',
              'Strict rules: exactly 3 beats, zero generic tropes, never contradict established facts, write everything in ENGLISH.',
          ].join('\n');

    const sections: string[] = [];

    if (input.storyBible?.premise?.trim()) {
        const label = isFr ? 'PRÉMISSE DE LA FICHE' : 'STORY BIBLE PREMISE';
        sections.push(`${label}:\n${input.storyBible.premise.trim()}`);
    }

    const archive = renderArchive(input.archiveSummaries, input.chatLang);
    if (archive) {
        sections.push(archive);
    }

    if (input.snapshot) {
        const sc = input.snapshot.scene;
        const inv = input.snapshot.entities.inventory;
        const lines = [
            isFr
                ? `Lieu : ${sc.location || '?'} | Moment : ${sc.time || '?'}${sc.weather ? ` | Ambiance : ${sc.weather}` : ''}`
                : `Location: ${sc.location || '?'} | Time: ${sc.time || '?'}${sc.weather ? ` | Weather: ${sc.weather}` : ''}`,
            isFr
                ? `Présents : ${sc.present_actors.join(', ') || '?'}`
                : `Present: ${sc.present_actors.join(', ') || '?'}`,
        ];
        if (inv.length) {
            lines.push(isFr ? `Inventaire : ${inv.join(', ')}` : `Inventory: ${inv.join(', ')}`);
        }
        sections.push(`${isFr ? 'SCÈNE ACTUELLE' : 'CURRENT SCENE'}:\n${lines.join('\n')}`);
    }

    if (input.fronts?.fronts) {
        const f = input.fronts.fronts;
        const fLines: string[] = [];
        for (const c of f.clocks) {
            fLines.push(
                isFr
                    ? `- Horloge « ${c.title} » (${c.progress}/${c.max}) : ${c.stakes}`
                    : `- Clock "${c.title}" (${c.progress}/${c.max}): ${c.stakes}`,
            );
        }
        for (const p of f.pressures) {
            fLines.push(
                isFr
                    ? `- Pression « ${p.title} » : Si ${p.precondition} → ${p.effect}`
                    : `- Pressure "${p.title}": If ${p.precondition} → ${p.effect}`,
            );
        }
        for (const ev of f.offscreen_log.slice(-3)) {
            const actorsTag = ev.actors.length ? ` (${ev.actors.join(', ')})` : '';
            fLines.push(isFr ? `- Hors-champ${actorsTag} : ${ev.summary}` : `- Off-screen${actorsTag}: ${ev.summary}`);
        }
        if (fLines.length) {
            sections.push(`${isFr ? 'FRONTS, HORLOGES & HORS-CHAMP' : 'FRONTS, CLOCKS & OFF-SCREEN'}:\n${fLines.join('\n')}`);
        }
    }

    if (input.activeCast.length) {
        const cLines = input.activeCast.slice(0, 8).map((npc) => {
            const psych = input.fronts?.fronts.npc_psychology?.[npc.name.toLowerCase()];
            const parts: string[] = [];
            const agenda = psych?.agenda || npc.agenda;
            const hidden = psych?.hidden_motive || npc.hidden_motive;
            if (agenda) parts.push(isFr ? `objectif : ${agenda}` : `goal: ${agenda}`);
            if (hidden) parts.push(isFr ? `mobile caché : ${hidden}` : `hidden: ${hidden}`);
            if (npc.turns_since_spoke >= 2) {
                parts.push(isFr ? `silencieux depuis ${npc.turns_since_spoke} tours` : `silent ${npc.turns_since_spoke} turns`);
            }
            return parts.length ? `- ${npc.name} — ${parts.join(' | ')}` : `- ${npc.name}`;
        });
        sections.push(`${isFr ? 'CAST ACTIF' : 'ACTIVE CAST'}:\n${cLines.join('\n')}`);
    }

    const header = isFr
        ? `PERSONNAGES : ${input.charName} / ${input.userName}`
        : `CHARACTERS: ${input.charName} / ${input.userName}`;
    sections.push(`${header}\n\n${isFr ? 'DERNIERS MESSAGES' : 'LATEST MESSAGES'}:\n${input.fence(input.recentTranscript)}`);

    return [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: sections.join('\n\n') },
    ];
}

export function createNextBeatsEngine(ctx: ServerContext, deps: NextBeatsDeps): NextBeatsEngine {
    async function generateNextBeats(
        db: Database,
        chatId: string,
        style: NextBeatStyle,
        signal?: AbortSignal,
    ): Promise<{ style: NextBeatStyle; lang: ChatLang; beats: NextBeatSuggestion[] }> {
        const settings = deps.getSettings(db);
        const rows = ctx.stores.chats.listMessageRows(db, chatId) as Array<{ id: number; seq: number; msg: Message }>;
        const visible = rows.filter((r) => ctx.prompt.visible(r.msg));
        const names = ctx.prompt.names(db, chatId) ?? { charName: 'Character', userName: 'Player' };

        const recentShown = visible.slice(-8).map((r) => ctx.messages.shown(r.msg));
        const chatLang = detectChatLanguage(recentShown, 'en');

        const recentTranscript = visible
            .slice(-MAX_RECENT_MESSAGES)
            .map((r) => {
                const speaker = r.msg.name || (r.msg.is_user ? names.userName : names.charName);
                const raw = ctx.messages.shown(r.msg).trim();
                const clipped = raw.length > MAX_MESSAGE_CHARS ? `${raw.slice(0, MAX_MESSAGE_CHARS - 1)}…` : raw;
                return `${speaker}: ${clipped}`;
            })
            .join('\n\n');

        const msgs = buildNextBeatsMessages({
            style,
            chatLang,
            charName: names.charName,
            userName: names.userName,
            storyBible: deps.getStoryBible?.(db, chatId) ?? null,
            archiveSummaries: deps.listSceneSummaries(db, chatId),
            snapshot: deps.stateAsOf(db, chatId),
            fronts: deps.frontsAsOf(db, chatId),
            activeCast: deps.listCast(db, chatId).filter((c) => c.status === 'active'),
            recentTranscript,
            fence: (t) => ctx.prompt.fence(t),
        });

        const callLocal = async (): Promise<string> => {
            const routed = await callLocalWithMacFallback(
                settings.linuxUrl,
                settings.macFallbackUrl,
                (url, budget, viaMac) =>
                    callDirectLinuxShowrunner(url, localModel(settings, viaMac), msgs, signal, {
                        ...(viaMac ? MAC_EXTRA_BODY : { apiKey: settings.linuxApiKey }),
                        forceJsonObject: true,
                        ...budget,
                    }),
                signal,
            );
            return routed.content;
        };
        let rawOutput = '';
        if (settings.showrunnerProfile) {
            try {
                const answer = await callSigmaBackgroundChat(
                    ctx,
                    db,
                    {
                        messages: msgs,
                        profileSetting: 'showrunnerProfile',
                        chatId,
                        params: { json: true, temperature: 0.7, maxTokens: 1200 },
                    },
                    signal,
                );
                rawOutput = answer.content;
            } catch (err) {
                if (!signal?.aborted && canUseLocalBackground(settings)) {
                    rawOutput = await callLocal();
                } else {
                    throw err;
                }
            }
        } else if (canUseLocalBackground(settings)) {
            rawOutput = await callLocal();
        } else {
            const answer = await callSigmaBackgroundChat(
                ctx,
                db,
                {
                    messages: msgs,
                    chatId,
                    params: { json: true, temperature: 0.7, maxTokens: 1200 },
                },
                signal,
            );
            rawOutput = answer.content;
        }

        const beats = parseNextBeatsJson(rawOutput);
        if (!beats.length) {
            throw new Error('Model returned no usable next-beat suggestions');
        }
        return { style, lang: chatLang, beats };
    }

    return { generateNextBeats };
}
