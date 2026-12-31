import type { Database, Message, PromptMessage, ServerContext } from 'sigma-extensions';
import { STATE_UPDATE_FIELD } from '../shared/constants.ts';
import { detectChatLanguage, type ChatLang } from '../shared/lang.ts';
import type { BeatRow, MaestroSettings } from '../shared/types.ts';
import {
    callLocalWithMacFallback,
    callSigmaBackgroundChat,
    canUseLocalBackground,
    localModel,
    MAC_EXTRA_BODY,
} from './local-route.ts';
import { callDirectLinuxShowrunner, repairTruncatedJson } from './showrunner.ts';

export const CATCHUP_MAX_CHUNK_CHARS = 14_000;
export const CATCHUP_MAX_MSG_CHARS = 1_200;
export const CATCHUP_MAX_CHUNKS = 8;
export const CATCHUP_TAIL_MESSAGES = 10;

export interface CatchupTranscriptItem {
    id: number;
    seq: number;
    isAssistant: boolean;
    digest: string;
    speaker: string;
    text: string;
}

export interface CatchupChunk {
    index: number;
    startSeq: number;
    endSeq: number;
    anchorSeq: number;
    anchorMsgId: number;
    anchorDigest: string;
    transcript: string;
}

export interface CatchupChunkParsed {
    scene_summary: string;
    key_facts: Array<{ summary: string; entities: string[] }>;
    actors: string[];
}

export interface CatchupDeps {
    getSettings(db: Database): MaestroSettings;
    insertBeats(db: Database, rows: Array<Omit<BeatRow, 'id'>>): void;
    listSceneSummaries(db: Database, chatId: string, upToSeq?: number): BeatRow[];
    autoEnrollSceneActors?(
        db: Database,
        chatId: string,
        presentActors: string[],
        anchorMsgId: number,
        digest: string,
        lang: ChatLang,
    ): void;
    runScribeForAnchor(
        db: Database,
        chatId: string,
        opts?: { force?: boolean; targetSeq?: number; signal?: AbortSignal; onProgress?: (note: string) => void },
    ): Promise<boolean>;
    runShowrunner(
        db: Database,
        chatId: string,
        opts?: { force?: boolean; signal?: AbortSignal; onProgress?: (note: string) => void },
    ): Promise<boolean>;
}

export interface CatchupEngine {
    enqueueCatchup(db: Database, chatId: string): void;
    runCatchup(
        db: Database,
        chatId: string,
        opts?: { signal?: AbortSignal; onProgress?: (done: number, total: number, note: string) => void },
    ): Promise<{ chunksProcessed: number; scribeOk: boolean; showrunnerOk: boolean }>;
}

interface StoredMessageRow {
    id: number;
    seq: number;
    msg: Message;
}

function isCompletedAssistantRow(ctx: ServerContext, row: StoredMessageRow): boolean {
    if (!row?.msg) return false;
    if (row.msg.is_user || row.msg.is_system) return false;
    if (row.msg.extra?.interrupted) return false;
    return ctx.messages.shown(row.msg).trim().length > 0;
}

function clipMessage(text: string, maxChars: number): string {
    const clean = text.trim();
    if (clean.length <= maxChars) return clean;
    return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Splits historical messages (excluding the live tail that Scribe + Showrunner already inspect)
 * into bounded, contiguous chunks anchored to each chunk's final completed assistant message.
 */
export function chunkTranscriptRows(
    items: CatchupTranscriptItem[],
    opts?: { maxChunkChars?: number; maxMsgChars?: number; maxChunks?: number; keepTail?: number },
): CatchupChunk[] {
    const maxChunkChars = opts?.maxChunkChars ?? CATCHUP_MAX_CHUNK_CHARS;
    const maxMsgChars = opts?.maxMsgChars ?? CATCHUP_MAX_MSG_CHARS;
    const maxChunks = opts?.maxChunks ?? CATCHUP_MAX_CHUNKS;
    const keepTail = opts?.keepTail ?? CATCHUP_TAIL_MESSAGES;

    if (items.length <= keepTail + 2) return [];
    const historical = items.slice(0, items.length - keepTail);
    const rawChunks: CatchupTranscriptItem[][] = [];

    let current: CatchupTranscriptItem[] = [];
    let currentChars = 0;

    for (const item of historical) {
        const lineLen = item.speaker.length + 2 + Math.min(item.text.length, maxMsgChars) + 2;
        if (current.length > 0 && currentChars + lineLen > maxChunkChars) {
            rawChunks.push(current);
            current = [];
            currentChars = 0;
        }
        current.push(item);
        currentChars += lineLen;
    }
    if (current.length > 0) rawChunks.push(current);

    // If the chat is huge and exceeds maxChunks, keep the earliest chunk (origin) + newest chunks
    let selected = rawChunks;
    if (rawChunks.length > maxChunks) {
        selected = [rawChunks[0], ...rawChunks.slice(-(maxChunks - 1))];
    }

    const result: CatchupChunk[] = [];
    for (let i = 0; i < selected.length; i++) {
        const group = selected[i];
        let anchor: CatchupTranscriptItem | null = null;
        for (let j = group.length - 1; j >= 0; j--) {
            if (group[j].isAssistant) {
                anchor = group[j];
                break;
            }
        }
        if (!anchor) continue;
        const transcript = group
            .map((m) => `${m.speaker}: ${clipMessage(m.text, maxMsgChars)}`)
            .join('\n\n');
        result.push({
            index: result.length,
            startSeq: group[0].seq,
            endSeq: group[group.length - 1].seq,
            anchorSeq: anchor.seq,
            anchorMsgId: anchor.id,
            anchorDigest: anchor.digest,
            transcript,
        });
    }
    return result;
}

/**
 * Parses a chunk summary JSON payload from the local model, tolerating `<think>` blocks,
 * markdown fences, and mild truncation.
 */
export function parseCatchupChunkJson(raw: string): CatchupChunkParsed | null {
    if (!raw || !raw.trim()) return null;
    const obj = repairTruncatedJson(raw);
    if (!obj) return null;

    const summaryRaw =
        typeof obj.scene_summary === 'string'
            ? obj.scene_summary
            : typeof obj.summary === 'string'
              ? obj.summary
              : '';
    const scene_summary = summaryRaw.trim().slice(0, 600);

    const key_facts: Array<{ summary: string; entities: string[] }> = [];
    const rawFacts = Array.isArray(obj.key_facts)
        ? obj.key_facts
        : Array.isArray(obj.facts)
          ? obj.facts
          : [];
    for (const item of rawFacts) {
        if (key_facts.length >= 3) break;
        if (typeof item === 'string' && item.trim()) {
            key_facts.push({ summary: item.trim().slice(0, 260), entities: [] });
        } else if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            const s = typeof rec.summary === 'string' ? rec.summary.trim() : '';
            if (!s) continue;
            const ents = Array.isArray(rec.entities)
                ? rec.entities.map((e) => String(e || '').trim()).filter(Boolean).slice(0, 5)
                : [];
            key_facts.push({ summary: s.slice(0, 260), entities: ents });
        }
    }

    const actors: string[] = [];
    const seenActors = new Set<string>();
    const rawActors = Array.isArray(obj.actors)
        ? obj.actors
        : Array.isArray(obj.npcs)
          ? obj.npcs
          : [];
    for (const a of rawActors) {
        const clean = String(a || '').trim();
        if (!clean || clean.length > 60) continue;
        const key = clean.toLowerCase();
        if (seenActors.has(key)) continue;
        seenActors.add(key);
        actors.push(clean);
        if (actors.length >= 10) break;
    }

    if (!scene_summary && key_facts.length === 0) return null;
    return { scene_summary, key_facts, actors };
}

function buildCatchupChunkMessages(
    chunk: CatchupChunk,
    totalChunks: number,
    priorSummaries: string[],
    chatLang: ChatLang,
    fence: (text: string) => string,
): PromptMessage[] {
    const isFr = chatLang === 'fr';
    const systemPrompt = isFr
        ? [
              'Tu es le chroniqueur de RP Maestro. Tu lis une tranche passée d’un jeu de rôle pour reconstruire le journal d’histoire.',
              'Réponds UNIQUEMENT par un objet JSON valide (aucun texte autour) avec exactement ces clés :',
              '{',
              '  "scene_summary": "Résumé factuel de 2 à 3 phrases de ce qui s’est passé dans cet extrait (lieux, décisions, révélations, évolution des relations).",',
              '  "key_facts": [{"summary": "Fait marquant ou promesse/secret à retenir", "entities": ["Nom1", "Nom2"]}],',
              '  "actors": ["Prénoms ou noms des personnages actifs dans cet extrait"]',
              '}',
              'Règles : maximum 3 key_facts, reste strictement factuel, rédige tout en FRANÇAIS.',
          ].join('\n')
        : [
              'You are the RP Maestro archivist reading a past chapter of an ongoing roleplay to rebuild the story journal.',
              'Respond ONLY with a single valid JSON object (no surrounding prose) with these exact keys:',
              '{',
              '  "scene_summary": "2-3 sentence factual summary of what happened in this excerpt (places, decisions, reveals, relationship shifts).",',
              '  "key_facts": [{"summary": "Important fact, promise, or secret worth remembering", "entities": ["Name1", "Name2"]}],',
              '  "actors": ["Names of active characters in this excerpt"]',
              '}',
              'Rules: at most 3 key_facts, stay strictly factual, write everything in ENGLISH.',
          ].join('\n');

    const parts: string[] = [];
    if (priorSummaries.length > 0) {
        const priorLabel = isFr ? 'RÉSUMÉS DES TRANCHES PRÉCÉDENTES' : 'PRIOR CHAPTER SUMMARIES';
        parts.push(`${priorLabel}:\n${fence(priorSummaries.map((s, idx) => `${idx + 1}. ${s}`).join('\n'))}`);
    }
    const header = isFr
        ? `TRANCHE ${chunk.index + 1}/${totalChunks} (tours #${chunk.startSeq}–#${chunk.endSeq})`
        : `CHAPTER ${chunk.index + 1}/${totalChunks} (turns #${chunk.startSeq}–#${chunk.endSeq})`;
    parts.push(`${header}:\n${fence(chunk.transcript)}`);

    return [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: parts.join('\n\n') },
    ];
}

export function createCatchupEngine(ctx: ServerContext, deps: CatchupDeps): CatchupEngine {
    async function callChunkSummarizer(
        db: Database,
        chatId: string,
        settings: MaestroSettings,
        msgs: PromptMessage[],
        signal?: AbortSignal,
        onProgress?: (note: string) => void,
    ): Promise<string> {
        const callLocal = async (): Promise<string> => {
            const routed = await callLocalWithMacFallback(
                settings.linuxUrl,
                settings.macFallbackUrl,
                (url, budget, viaMac) =>
                    callDirectLinuxShowrunner(url, localModel(settings, viaMac), msgs, signal, {
                        ...(viaMac ? MAC_EXTRA_BODY : { apiKey: settings.linuxApiKey }),
                        forceJsonObject: true,
                        ...budget,
                        onProgress,
                    }),
                signal,
                onProgress,
            );
            return routed.content;
        };
        if (settings.showrunnerProfile) {
            try {
                const answer = await callSigmaBackgroundChat(
                    ctx,
                    db,
                    {
                        messages: msgs,
                        profileSetting: 'showrunnerProfile',
                        chatId,
                        params: { json: true, temperature: 0.3, maxTokens: 900 },
                    },
                    signal,
                );
                return answer.content;
            } catch (err) {
                if (!signal?.aborted && canUseLocalBackground(settings)) return callLocal();
                throw err;
            }
        }
        if (canUseLocalBackground(settings)) return callLocal();
        const answer = await callSigmaBackgroundChat(
            ctx,
            db,
            {
                messages: msgs,
                chatId,
                params: { json: true, temperature: 0.3, maxTokens: 900 },
            },
            signal,
        );
        return answer.content;
    }

    async function runCatchup(
        db: Database,
        chatId: string,
        opts?: { signal?: AbortSignal; onProgress?: (done: number, total: number, note: string) => void },
    ): Promise<{ chunksProcessed: number; scribeOk: boolean; showrunnerOk: boolean }> {
        const settings = deps.getSettings(db);
        if (!ctx.stores.chats.chatExists(db, chatId)) {
            return { chunksProcessed: 0, scribeOk: false, showrunnerOk: false };
        }

        const allRows = ctx.stores.chats.listMessageRows(db, chatId) as StoredMessageRow[];
        const names = ctx.prompt.names(db, chatId) ?? { charName: 'Assistant', userName: 'User' };
        const visibleRows = allRows.filter((r) => ctx.prompt.visible(r.msg));
        const recentTexts = visibleRows.slice(-8).map((r) => ctx.messages.shown(r.msg));
        const chatLang = detectChatLanguage(recentTexts, 'en');
        const isFr = chatLang === 'fr';

        const items: CatchupTranscriptItem[] = visibleRows.map((r) => {
            const shown = ctx.messages.shown(r.msg);
            const speaker = r.msg.name || (r.msg.is_user ? names.userName : names.charName);
            return {
                id: r.id,
                seq: r.seq,
                isAssistant: isCompletedAssistantRow(ctx, r),
                digest: ctx.messages.digest(shown),
                speaker,
                text: shown,
            };
        });

        const chunks = chunkTranscriptRows(items);
        const totalSteps = chunks.length + 2; // historical chunks + Scribe + Showrunner
        let completedSteps = 0;

        // Track existing scene_summary seqs to avoid duplicating journal entries on repeated runs
        const existingSummarySeqs = new Set(deps.listSceneSummaries(db, chatId).map((b) => b.seq));
        const priorSummaries: string[] = [];
        let chunksProcessed = 0;

        for (const chunk of chunks) {
            if (opts?.signal?.aborted) break;
            const note = isFr
                ? `Relecture de l’historique (${chunk.index + 1}/${chunks.length})…`
                : `Reading history chapter (${chunk.index + 1}/${chunks.length})…`;
            opts?.onProgress?.(completedSteps, totalSteps, note);

            try {
                const msgs = buildCatchupChunkMessages(
                    chunk,
                    chunks.length,
                    priorSummaries.slice(-4),
                    chatLang,
                    ctx.prompt.fence,
                );
                const raw = await callChunkSummarizer(db, chatId, settings, msgs, opts?.signal, (n) =>
                    opts?.onProgress?.(completedSteps, totalSteps, n),
                );
                const parsed = parseCatchupChunkJson(raw);
                if (parsed) {
                    const now = Date.now();
                    const beatsToInsert: Array<Omit<BeatRow, 'id'>> = [];
                    if (parsed.scene_summary && !existingSummarySeqs.has(chunk.anchorSeq)) {
                        existingSummarySeqs.add(chunk.anchorSeq);
                        beatsToInsert.push({
                            chat_id: chatId,
                            seq: chunk.anchorSeq,
                            digest: chunk.anchorDigest,
                            kind: 'scene_summary',
                            summary: parsed.scene_summary,
                            evidence_quote: '',
                            entities: parsed.actors,
                            visibility: 'scene',
                            witnesses: parsed.actors,
                            invalidated_at_msg_id: null,
                            created_at: now,
                        });
                    }
                    if (parsed.scene_summary) {
                        priorSummaries.push(parsed.scene_summary);
                    }
                    for (const fact of parsed.key_facts) {
                        beatsToInsert.push({
                            chat_id: chatId,
                            seq: chunk.anchorSeq,
                            digest: chunk.anchorDigest,
                            kind: 'fact',
                            summary: fact.summary,
                            evidence_quote: '',
                            entities: fact.entities.length ? fact.entities : parsed.actors.slice(0, 4),
                            visibility: 'scene',
                            witnesses: parsed.actors,
                            invalidated_at_msg_id: null,
                            created_at: now,
                        });
                    }
                    if (beatsToInsert.length > 0) {
                        deps.insertBeats(db, beatsToInsert);
                    }
                    if (deps.autoEnrollSceneActors && parsed.actors.length > 0) {
                        deps.autoEnrollSceneActors(
                            db,
                            chatId,
                            parsed.actors,
                            chunk.anchorMsgId,
                            chunk.anchorDigest,
                            chatLang,
                        );
                    }
                    chunksProcessed++;
                }
            } catch (err) {
                if (opts?.signal?.aborted) break;
                // Continue with remaining chunks + Scribe + Showrunner even if one historical chunk fails
                console.warn(`[rp-maestro] catch-up chunk ${chunk.index + 1} skipped: ${err instanceof Error ? err.message : String(err)}`);
            }
            completedSteps++;
        }

        if (opts?.signal?.aborted) {
            return { chunksProcessed, scribeOk: false, showrunnerOk: false };
        }

        opts?.onProgress?.(
            completedSteps,
            totalSteps,
            isFr ? 'Scribe : reconstruction de la scène actuelle…' : 'Scribe: rebuilding current scene…',
        );
        let scribeOk = false;
        try {
            scribeOk = await deps.runScribeForAnchor(db, chatId, {
                force: true,
                signal: opts?.signal,
                onProgress: (n) => opts?.onProgress?.(completedSteps, totalSteps, n),
            });
        } catch (err) {
            if (!opts?.signal?.aborted) {
                console.warn(`[rp-maestro] catch-up Scribe failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        completedSteps++;

        if (opts?.signal?.aborted) {
            return { chunksProcessed, scribeOk, showrunnerOk: false };
        }

        opts?.onProgress?.(
            completedSteps,
            totalSteps,
            isFr ? 'Showrunner : création des Fronts et Sous-textes…' : 'Showrunner: building Fronts & Subtext…',
        );
        let showrunnerOk = false;
        try {
            showrunnerOk = await deps.runShowrunner(db, chatId, {
                force: true,
                signal: opts?.signal,
                onProgress: (n) => opts?.onProgress?.(completedSteps, totalSteps, n),
            });
        } catch (err) {
            if (!opts?.signal?.aborted) {
                console.warn(`[rp-maestro] catch-up Showrunner failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        completedSteps++;

        db.transaction(() => {
            ctx.report(db, {
                entity: 'chat',
                op: 'updated',
                ids: [chatId],
                fields: [STATE_UPDATE_FIELD],
            });
        })();
        opts?.onProgress?.(totalSteps, totalSteps, isFr ? 'Relecture terminée' : 'Full re-read complete');

        return { chunksProcessed, scribeOk, showrunnerOk };
    }

    function enqueueCatchup(db: Database, chatId: string): void {
        ctx.jobs.run(db, {
            key: `maestro-catchup:${chatId}`,
            label: 'RP Maestro : Relecture complète du chat',
            run: async ({ db: jobDb, signal, progress }) => {
                progress({ done: 0, total: 1, note: 'Analyse complète de l’historique…' });
                await runCatchup(jobDb, chatId, {
                    signal,
                    onProgress: (done, total, note) => progress({ done, total, note }),
                });
            },
        });
    }

    return {
        enqueueCatchup,
        runCatchup,
    };
}
