import type { Database, Message, PromptMessage, ServerContext } from 'sigma-extensions';
import { STATE_UPDATE_FIELD } from '../shared/constants.ts';
import { detectChatLanguage, type ChatLang } from '../shared/lang.ts';
import type { BeatRow, MaestroSettings, SnapshotRow } from '../shared/types.ts';
import {
    callLocalWithMacFallback,
    callSigmaBackgroundChat,
    canUseLocalBackground,
    localModel,
    MAC_EXTRA_BODY,
} from './local-route.ts';
import { callDirectLinuxShowrunner, repairTruncatedJson } from './showrunner.ts';

export const TIDY_BATCH_SIZE = 50;

export interface MemoryTidyDeps {
    getSettings(db: Database): MaestroSettings;
    stateAsOf(db: Database, chatId: string, upToSeq?: number): SnapshotRow | null;
    listActiveBeats(db: Database, chatId: string, upToSeq?: number): BeatRow[];
    expireStaleSceneBeats(db: Database, chatId: string, anchorSeq: number, anchorMsgId: number): number;
    invalidateBeat(db: Database, chatId: string, beatId: number, msgId: number | null): boolean;
}

export interface MemoryTidyEngine {
    enqueueTidy(db: Database, chatId: string): void;
    runTidy(
        db: Database,
        chatId: string,
        opts?: { signal?: AbortSignal; onProgress?: (done: number, total: number, note: string) => void },
    ): Promise<{ expired: number; batches: number }>;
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

/**
 * Parses `expire_beat_ids` (or `expire_ids` / `ids`) from a Showrunner memory-tidy JSON response,
 * strictly keeping only unique positive integers present in `allowedIds`.
 */
export function parseTidyExpireIds(raw: string, allowedIds: ReadonlySet<number>): number[] {
    if (!raw || !raw.trim()) return [];
    const obj = repairTruncatedJson(raw);
    if (!obj) return [];

    const rawList = Array.isArray(obj.expire_beat_ids)
        ? obj.expire_beat_ids
        : Array.isArray(obj.expire_ids)
          ? obj.expire_ids
          : Array.isArray(obj.ids)
            ? obj.ids
            : [];

    const out: number[] = [];
    const seen = new Set<number>();
    for (const item of rawList) {
        const n = typeof item === 'number' ? item : Number(item);
        if (!Number.isInteger(n) || n <= 0 || seen.has(n) || !allowedIds.has(n)) continue;
        seen.add(n);
        out.push(n);
    }
    return out;
}

export function buildTidyBatchMessages(
    batch: ReadonlyArray<{ id: number; seq: number; kind: string; summary: string }>,
    currentLocation: string,
    chatLang: ChatLang,
    fence: (text: string) => string,
): PromptMessage[] {
    const isFr = chatLang === 'fr';
    const systemPrompt = isFr
        ? [
              'Tu es le Showrunner de RP Maestro chargé de trier la mémoire d’un long jeu de rôle.',
              'Réponds UNIQUEMENT par un objet JSON valide (aucun texte autour) :',
              '{"expire_beat_ids": [123, 456]}',
              'RÈGLES STRICTES :',
              '- EXPIRE (ajoute son id à `expire_beat_ids`) tout détail banal, temporaire, sans impact à long terme ou doublon d’une entrée déjà présente : rincer une tasse, boire un café/vin, défaire sa cravate, prendre une douche, sourire, clin d’œil, gestes de transition, petits déplacements locaux ou logistique dépassée.',
              '- GARDE ABSOLUMENT (ne mets PAS son id dans `expire_beat_ids`) : décisions d’intrigue, promesses, secrets, révélations, tournants émotionnels ou relationnels, blessures durables, objets clés de l’histoire.',
              '- En cas de doute, garde l’entrée. S’il n’y a rien à expirer, renvoie {"expire_beat_ids": []}.',
          ].join('\n')
        : [
              'You are the RP Maestro Showrunner curating the memory log of a long roleplay.',
              'Respond ONLY with a valid JSON object (no surrounding prose):',
              '{"expire_beat_ids": [123, 456]}',
              'STRICT RULES:',
              '- EXPIRE (include its id in `expire_beat_ids`) any mundane, temporary, low-impact, or duplicate entry: rinsing cups, drinking coffee/wine, loosening a tie, showering, smiling, winking, routine transitions, local movement, or superseded logistics.',
              '- ALWAYS KEEP (do NOT include its id in `expire_beat_ids`): lasting plot decisions, promises, secrets, reveals, emotional or relationship turning points, lasting injuries, and key plot items.',
              '- When in doubt, keep the entry. If nothing should expire, return {"expire_beat_ids": []}.',
          ].join('\n');

    const lines = batch.map((b) => `[id=${b.id} | #${b.seq} | ${b.kind}] ${b.summary}`);
    const header = isFr
        ? `Lieu actuel : ${currentLocation || 'inconnu'}\nENTRÉES À TRIER (${batch.length}) :`
        : `Current location: ${currentLocation || 'unknown'}\nENTRIES TO CURATE (${batch.length}):`;

    return [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `${header}\n${fence(lines.join('\n'))}` },
    ];
}

export function createMemoryTidyEngine(ctx: ServerContext, deps: MemoryTidyDeps): MemoryTidyEngine {
    async function callTidyBatch(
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
                        params: { json: true, temperature: 0.2, maxTokens: 600 },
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
                params: { json: true, temperature: 0.2, maxTokens: 600 },
            },
            signal,
        );
        return answer.content;
    }

    async function runTidy(
        db: Database,
        chatId: string,
        opts?: { signal?: AbortSignal; onProgress?: (done: number, total: number, note: string) => void },
    ): Promise<{ expired: number; batches: number }> {
        const settings = deps.getSettings(db);
        if (!ctx.stores.chats.chatExists(db, chatId)) {
            return { expired: 0, batches: 0 };
        }

        const allRows = ctx.stores.chats.listMessageRows(db, chatId) as StoredMessageRow[];
        let anchor: StoredMessageRow | null = null;
        for (let i = allRows.length - 1; i >= 0; i--) {
            if (isCompletedAssistantRow(ctx, allRows[i])) {
                anchor = allRows[i];
                break;
            }
        }
        if (!anchor) return { expired: 0, batches: 0 };

        const visible = allRows.filter((r) => r.seq <= anchor!.seq && ctx.prompt.visible(r.msg));
        const chatLang = detectChatLanguage(
            visible.slice(-8).map((r) => ctx.messages.shown(r.msg)),
            'en',
        );
        const isFr = chatLang === 'fr';

        // Step 1: Deterministic expiration of stale ephemeral `kind = 'beat'` entries
        let expired = 0;
        db.transaction(() => {
            expired += deps.expireStaleSceneBeats(db, chatId, anchor!.seq, anchor!.id);
        })();

        // Step 2: Load remaining active non-scene_summary beats & triage in batches
        const candidates = deps
            .listActiveBeats(db, chatId, anchor.seq)
            .filter((b) => b.kind !== 'scene_summary');
        if (!candidates.length) {
            db.transaction(() => {
                ctx.report(db, {
                    entity: 'chat',
                    op: 'updated',
                    ids: [chatId],
                    fields: [STATE_UPDATE_FIELD],
                });
            })();
            return { expired, batches: 0 };
        }

        const snapshot = deps.stateAsOf(db, chatId, anchor.seq);
        const currentLocation = snapshot?.scene.location ?? '';

        const batches: BeatRow[][] = [];
        for (let i = 0; i < candidates.length; i += TIDY_BATCH_SIZE) {
            batches.push(candidates.slice(i, i + TIDY_BATCH_SIZE));
        }

        const total = batches.length;
        for (let i = 0; i < batches.length; i++) {
            if (opts?.signal?.aborted) break;
            const batch = batches[i];
            const note = isFr
                ? `Tri de la mémoire (${i + 1}/${total})…`
                : `Curating memory (${i + 1}/${total})…`;
            opts?.onProgress?.(i, total, note);

            try {
                const msgs = buildTidyBatchMessages(
                    batch,
                    currentLocation,
                    chatLang,
                    (t) => ctx.prompt.fence(t),
                );
                const raw = await callTidyBatch(db, chatId, settings, msgs, opts?.signal, (n) =>
                    opts?.onProgress?.(i, total, n),
                );
                const allowedIds = new Set(batch.map((b) => b.id));
                const ids = parseTidyExpireIds(raw, allowedIds);
                if (ids.length > 0) {
                    db.transaction(() => {
                        for (const id of ids) {
                            if (deps.invalidateBeat(db, chatId, id, anchor!.id)) {
                                expired++;
                            }
                        }
                    })();
                }
            } catch (err) {
                if (opts?.signal?.aborted) break;
                console.warn(
                    `[rp-maestro] memory tidy batch ${i + 1} skipped: ${err instanceof Error ? err.message : String(err)}`,
                );
            }
        }

        db.transaction(() => {
            ctx.report(db, {
                entity: 'chat',
                op: 'updated',
                ids: [chatId],
                fields: [STATE_UPDATE_FIELD],
            });
        })();
        opts?.onProgress?.(
            total,
            total,
            isFr ? `Nettoyage terminé (${expired} expirés)` : `Memory tidy complete (${expired} expired)`,
        );
        return { expired, batches: total };
    }

    function enqueueTidy(db: Database, chatId: string): void {
        ctx.jobs.run(db, {
            key: `maestro-tidy:${chatId}`,
            label: 'RP Maestro : Nettoyage de la mémoire',
            run: async ({ db: jobDb, signal, progress }) => {
                progress({ done: 0, total: 1, note: 'Tri des détails de mémoire…' });
                await runTidy(jobDb, chatId, {
                    signal,
                    onProgress: (done, total, note) => progress({ done, total, note }),
                });
            },
        });
    }

    return {
        enqueueTidy,
        runTidy,
    };
}
