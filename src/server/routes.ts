import type { Database, ExtensionRouter, ServerContext } from 'sigma-extensions';
import { STATE_UPDATE_FIELD } from '../shared/constants.ts';
import { detectChatLanguage, type ChatLang } from '../shared/lang.ts';
import { NAME_POOLS } from '../shared/name-pools.ts';
import type {
    CulturePoolId,
    EntityState,
    FrontsState,
    MaestroChatStatePayload,
    NextBeatStyle,
    NextBeatSuggestion,
    RouteInfo,
    SceneState,
} from '../shared/types.ts';
import {
    createEmptyEntityState,
    createEmptyFrontsState,
    createEmptySceneState,
    createEmptySlopState,
} from '../shared/types.ts';
import { ensureBench, rerollBench } from './casting-oracle.ts';
import { isLinuxBenched, localModel, probeLocalServer } from './local-route.ts';
import {
    applyVersionedCastPsychology,
    deleteBeat,
    frontsAsOf,
    getActiveTimeline,
    getChatSlot,
    getSettings,
    invalidateBeat,
    listActiveBeats,
    listCast,
    listLiveCast,
    listGoldenTurns,
    setChatSlot,
    stateAsOf,
    toggleGoldenTurn,
    upsertCastNpc,
    upsertFronts,
    upsertSnapshot,
} from './db.ts';

export interface RouteDeps {
    getLearnedPhrases(db: Database, chatId: string): string[];
    getLastRoute(chatId: string): RouteInfo | null;
    enqueueScribe(db: Database, chatId: string, opts?: { force?: boolean; targetSeq?: number }): void;
    enqueueShowrunner(db: Database, chatId: string, opts?: { force?: boolean }): void;
    enqueueCatchup(db: Database, chatId: string): void;
    enqueueTidy(db: Database, chatId: string): void;
    generateNextBeats(
        db: Database,
        chatId: string,
        style: NextBeatStyle,
    ): Promise<{ style: NextBeatStyle; lang: string; beats: NextBeatSuggestion[] }>;
    cardDigestText(db: Database, chatId: string): { text: string; at: number } | null;
    runCardDigest(db: Database, chatId: string): void;
}

function reportStateUpdated(ctx: ServerContext, db: Database, chatId: string): void {
    ctx.report(db, {
        entity: 'chat',
        op: 'updated',
        ids: [chatId],
        fields: [STATE_UPDATE_FIELD],
    });
}

function isChatWorking(ctx: ServerContext, db: Database, chatId: string): boolean {
    const jobs = ctx.jobs.list(db);
    const scribeKey = `maestro-scribe:${chatId}`;
    const showrunnerKey = `maestro-showrunner:${chatId}`;
    const catchupKey = `maestro-catchup:${chatId}`;
    const tidyKey = `maestro-tidy:${chatId}`;
    return jobs.some(
        (j) =>
            (j.key === scribeKey || j.key === showrunnerKey || j.key === catchupKey || j.key === tidyKey) &&
            (j.status === 'queued' || j.status === 'running'),
    );
}

function findAnchor(ctx: ServerContext, db: Database, chatId: string) {
    const timeline = getActiveTimeline(ctx, db, chatId);
    if (!timeline.length) return null;
    for (let i = timeline.length - 1; i >= 0; i--) {
        if (!timeline[i].msg.is_user && !timeline[i].msg.is_system) {
            return timeline[i];
        }
    }
    return timeline[timeline.length - 1];
}

function detectLangForChat(ctx: ServerContext, db: Database, chatId: string): ChatLang {
    const timeline = getActiveTimeline(ctx, db, chatId);
    const recentTexts = timeline.slice(-8).map((e) => e.text);
    return detectChatLanguage(recentTexts, 'en');
}

export function registerMaestroRoutes(
    router: ExtensionRouter,
    ctx: ServerContext,
    deps: RouteDeps,
): void {
    // GET /status — the local servers at a glance, for the settings panel
    router.get('/status', async (req, res) => {
        const s = getSettings(ctx, req.db);
        const [linux, mac] = await Promise.all([
            s.linuxUrl ? probeLocalServer(s.linuxUrl, s.linuxModel, 3000, s.linuxApiKey) : null,
            s.macFallbackUrl ? probeLocalServer(s.macFallbackUrl, localModel(s, true)) : null,
        ]);
        res.json({ linux, linuxPaused: s.linuxUrl ? isLinuxBenched(s.linuxUrl.trim()) : false, mac });
    });

    // GET /chats/:chatId/state — full GM Screen payload
    router.get('/chats/:chatId/state', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const settings = getSettings(ctx, req.db);
        const slot = getChatSlot(ctx, req.db, chatId);
        const lang = detectLangForChat(ctx, req.db, chatId);
        const culturePool: CulturePoolId =
            slot.culturePool ??
            (lang === 'en' && settings.culturePool === 'fr_modern'
                ? 'en_modern'
                : settings.culturePool);

        if (settings.enableCastingOracle) {
            ensureBench(req.db, chatId, culturePool, lang);
        }

        const anchor = findAnchor(ctx, req.db, chatId);
        const snapshot = stateAsOf(ctx, req.db, chatId);
        const beats = listActiveBeats(ctx, req.db, chatId, undefined, { includeInvalidated: true });
        const fronts = frontsAsOf(ctx, req.db, chatId);
        const cast = applyVersionedCastPsychology(listLiveCast(ctx, req.db, chatId), fronts);
        const goldenTurns = listGoldenTurns(ctx, req.db, chatId).map(({ text: _text, ...rest }) => rest);

        const payload: MaestroChatStatePayload = {
            chatId,
            localMode: Boolean(slot.localMode),
            culturePool,
            suppressedBans: slot.suppressedBans ?? [],
            pendingDirective: slot.pendingDirective ?? null,
            lastRoute: deps.getLastRoute(chatId),
            anchorSeq: anchor?.seq ?? null,
            anchorDigest: anchor?.digest ?? null,
            working: isChatWorking(ctx, req.db, chatId),
            snapshot,
            beats,
            cast,
            goldenTurns,
            fronts,
            learnedPhrases: deps.getLearnedPhrases(req.db, chatId),
            tokens: slot.tokens ?? null,
            cardDigest: deps.cardDigestText(req.db, chatId),
        };
        res.json(payload);
    });

    // POST /chats/:chatId/directive — arm or clear a one-shot Director / Spotlight cue for next turn
    router.post('/chats/:chatId/directive', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const rawText = req.body?.text;
        const trimmed = typeof rawText === 'string' ? rawText.trim().slice(0, 500) : '';
        const pendingDirective = trimmed ? { text: trimmed, createdAt: Date.now() } : null;

        req.db.transaction(() => {
            setChatSlot(ctx, req.db, chatId, { pendingDirective });
            reportStateUpdated(ctx, req.db, chatId);
        })();

        res.json({ ok: true, pendingDirective });
    });

    // POST /chats/:chatId/local-mode — toggle or explicitly set per-chat Linux Private Mode
    router.post('/chats/:chatId/local-mode', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const current = getChatSlot(ctx, req.db, chatId);
        const localMode =
            typeof req.body?.localMode === 'boolean' ? req.body.localMode : !current.localMode;

        req.db.transaction(() => {
            setChatSlot(ctx, req.db, chatId, { localMode });
            reportStateUpdated(ctx, req.db, chatId);
        })();

        res.json({ ok: true, localMode });
    });

    // PATCH /chats/:chatId/snapshot — 1-click GM Screen manual edit/override of scene & entities
    router.patch('/chats/:chatId/snapshot', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const anchor = findAnchor(ctx, req.db, chatId);
        if (!anchor) {
            res.status(400).json({ error: 'Aucun message dans ce chat pour ancrer la scène.' });
            return;
        }

        const existing = stateAsOf(ctx, req.db, chatId);
        const scenePatch = (req.body?.scene ?? {}) as Partial<SceneState>;
        const entitiesPatch = (req.body?.entities ?? {}) as Partial<EntityState>;

        const nextScene: SceneState = {
            ...(existing?.scene ?? createEmptySceneState()),
            ...scenePatch,
        };
        const nextEntities: EntityState = {
            ...(existing?.entities ?? createEmptyEntityState()),
            ...entitiesPatch,
        };

        req.db.transaction(() => {
            upsertSnapshot(req.db, {
                chat_id: chatId,
                seq: anchor.seq,
                digest: anchor.digest,
                scene: nextScene,
                entities: nextEntities,
                slop_state: existing?.slop_state ?? createEmptySlopState(),
                scene_boundary: existing?.scene_boundary ?? false,
                scribe_model: existing?.scribe_model ?? 'manual-override',
                updated_at: Date.now(),
            });
            reportStateUpdated(ctx, req.db, chatId);
        })();

        res.json({ ok: true, seq: anchor.seq, digest: anchor.digest });
    });

    // POST /chats/:chatId/scribe — manual Scribe trigger (optionally targeting specific seq)
    router.post('/chats/:chatId/scribe', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const targetSeq =
            Number.isInteger(req.body?.seq) && req.body.seq >= 0 ? Number(req.body.seq) : undefined;
        deps.enqueueScribe(req.db, chatId, { force: true, targetSeq });
        res.json({ ok: true, queued: true });
    });

    // POST /chats/:chatId/showrunner — manual Showrunner trigger
    router.post('/chats/:chatId/showrunner', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        deps.enqueueShowrunner(req.db, chatId, { force: true });
        res.json({ ok: true, queued: true });
    });

    // POST /chats/:chatId/catchup — full history re-read (chunked Journal + Scribe + Showrunner)
    router.post('/chats/:chatId/catchup', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        deps.enqueueCatchup(req.db, chatId);
        res.json({ ok: true, queued: true });
    });

    // POST /chats/:chatId/memory/tidy — batch Showrunner curation of stale/mundane beats across the whole chat
    router.post('/chats/:chatId/memory/tidy', ctx.requireChat, (req, res) => {
        deps.enqueueTidy(req.db, req.params.chatId);
        res.json({ ok: true, queued: true });
    });

    // POST /chats/:chatId/next-beats — memory-grounded next-beat suggestions (Archive + Fronts + Cast)
    router.post('/chats/:chatId/next-beats', ctx.requireChat, async (req, res) => {
        const chatId = req.params.chatId;
        const rawStyle = typeof req.body?.style === 'string' ? req.body.style.trim() : 'stakes';
        const validStyles: readonly NextBeatStyle[] = ['stakes', 'crossroads', 'character', 'twist'];
        const style: NextBeatStyle = (validStyles as readonly string[]).includes(rawStyle)
            ? (rawStyle as NextBeatStyle)
            : 'stakes';
        try {
            const result = await deps.generateNextBeats(req.db, chatId, style);
            res.json({ ok: true, ...result });
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            res.status(502).json({ error: msg });
        }
    });

    // POST /chats/:chatId/card-digest — re-sort the character card and persona
    router.post('/chats/:chatId/card-digest', ctx.requireChat, (req, res) => {
        deps.runCardDigest(req.db, req.params.chatId);
        res.json({ ok: true, queued: true });
    });

    // POST /chats/:chatId/cast/reroll — re-roll Ready Bench
    router.post('/chats/:chatId/cast/reroll', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const settings = getSettings(ctx, req.db);
        const slot = getChatSlot(ctx, req.db, chatId);
        const culture = (
            req.body?.culture && req.body.culture in NAME_POOLS
                ? req.body.culture
                : slot.culturePool ?? settings.culturePool
        ) as CulturePoolId;
        const lang = detectLangForChat(ctx, req.db, chatId);

        const bench = req.db.transaction(() => {
            const fresh = rerollBench(req.db, chatId, culture, lang);
            reportStateUpdated(ctx, req.db, chatId);
            return fresh;
        })();

        res.json({ ok: true, bench });
    });

    // POST /chats/:chatId/cast/culture — change chat's Casting Oracle culture pool & reroll bench
    router.post('/chats/:chatId/cast/culture', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const culture = req.body?.culture;
        if (typeof culture !== 'string' || !(culture in NAME_POOLS)) {
            res.status(400).json({ error: 'Culture invalide.' });
            return;
        }
        const lang = detectLangForChat(ctx, req.db, chatId);

        const bench = req.db.transaction(() => {
            setChatSlot(ctx, req.db, chatId, { culturePool: culture as CulturePoolId });
            const fresh = rerollBench(req.db, chatId, culture as CulturePoolId, lang);
            reportStateUpdated(ctx, req.db, chatId);
            return fresh;
        })();

        res.json({ ok: true, culturePool: culture, bench });
    });

    // PATCH /chats/:chatId/cast/:npcId — manual edit of NPC agenda / subtext / blindspot / status
    router.patch('/chats/:chatId/cast/:npcId', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const npcId = req.params.npcId;
        const existing = listCast(req.db, chatId).find((c) => c.npc_id === npcId);
        if (!existing) {
            res.status(404).json({ error: 'PNJ introuvable.' });
            return;
        }

        const body = req.body ?? {};
        const updated = {
            ...existing,
            name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : existing.name,
            status:
                body.status === 'bench' || body.status === 'active' || body.status === 'retired'
                    ? body.status
                    : existing.status,
            agenda: body.agenda !== undefined ? (body.agenda ? String(body.agenda) : null) : existing.agenda,
            surface_mask:
                body.surface_mask !== undefined
                    ? body.surface_mask
                        ? String(body.surface_mask)
                        : null
                    : existing.surface_mask,
            hidden_motive:
                body.hidden_motive !== undefined
                    ? body.hidden_motive
                        ? String(body.hidden_motive)
                        : null
                    : existing.hidden_motive,
            epistemic_blindspot:
                body.epistemic_blindspot !== undefined
                    ? body.epistemic_blindspot
                        ? String(body.epistemic_blindspot)
                        : null
                    : existing.epistemic_blindspot,
        };

        req.db.transaction(() => {
            upsertCastNpc(req.db, updated);
            // Keep versioned fronts.npc_psychology in sync so manual GM edits aren't shadowed by Showrunner overlay
            const psychTouched =
                body.agenda !== undefined ||
                body.surface_mask !== undefined ||
                body.hidden_motive !== undefined ||
                body.epistemic_blindspot !== undefined;
            if (psychTouched) {
                const anchor = findAnchor(ctx, req.db, chatId);
                const existingFrontsRow = frontsAsOf(ctx, req.db, chatId);
                if (anchor && existingFrontsRow?.fronts.npc_psychology) {
                    const nextPsych = { ...existingFrontsRow.fronts.npc_psychology };
                    const key = updated.name.trim().toLowerCase();
                    // Remove any old key matching previous name if renamed
                    const prevKey = existing.name.trim().toLowerCase();
                    if (prevKey !== key) delete nextPsych[prevKey];
                    nextPsych[key] = {
                        name: updated.name,
                        agenda: updated.agenda ?? '',
                        surface_mask: updated.surface_mask ?? '',
                        hidden_motive: updated.hidden_motive ?? '',
                        epistemic_blindspot: updated.epistemic_blindspot ?? '',
                    };
                    upsertFronts(req.db, {
                        chat_id: chatId,
                        seq: anchor.seq,
                        digest: anchor.digest,
                        fronts: {
                            ...existingFrontsRow.fronts,
                            npc_psychology: nextPsych,
                        },
                        updated_at: Date.now(),
                    });
                }
            }
            reportStateUpdated(ctx, req.db, chatId);
        })();

        res.json({ ok: true, npc: updated });
    });

    // POST /chats/:chatId/beats/:beatId/invalidate — bi-temporal invalidate (or restore)
    router.post('/chats/:chatId/beats/:beatId/invalidate', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const beatId = Number(req.params.beatId);
        if (!Number.isInteger(beatId)) {
            res.status(400).json({ error: 'beatId invalide.' });
            return;
        }

        const restore = Boolean(req.body?.restore);
        const anchor = findAnchor(ctx, req.db, chatId);
        const msgId = restore ? null : anchor?.msgId ?? 0;

        const changed = req.db.transaction(() => {
            const ok = invalidateBeat(req.db, chatId, beatId, msgId);
            if (ok) reportStateUpdated(ctx, req.db, chatId);
            return ok;
        })();

        if (!changed) {
            res.status(404).json({ error: 'Beat introuvable.' });
            return;
        }
        res.json({ ok: true, invalidated_at_msg_id: msgId });
    });

    // DELETE /chats/:chatId/beats/:beatId — hard delete beat
    router.delete('/chats/:chatId/beats/:beatId', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const beatId = Number(req.params.beatId);
        if (!Number.isInteger(beatId)) {
            res.status(400).json({ error: 'beatId invalide.' });
            return;
        }

        const deleted = req.db.transaction(() => {
            const ok = deleteBeat(req.db, chatId, beatId);
            if (ok) reportStateUpdated(ctx, req.db, chatId);
            return ok;
        })();

        if (!deleted) {
            res.status(404).json({ error: 'Beat introuvable.' });
            return;
        }
        res.json({ ok: true });
    });

    // POST /chats/:chatId/golden — toggle Golden Turn at `seq`
    router.post('/chats/:chatId/golden', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const seq = Number(req.body?.seq);
        if (!Number.isInteger(seq) || seq < 0) {
            res.status(400).json({ error: 'seq invalide.' });
            return;
        }
        const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';

        const result = req.db.transaction(() => {
            const toggled = toggleGoldenTurn(ctx, req.db, chatId, seq, note);
            if (toggled) reportStateUpdated(ctx, req.db, chatId);
            return toggled;
        })();

        if (!result) {
            res.status(404).json({ error: 'Message introuvable.' });
            return;
        }
        const goldenTurns = listGoldenTurns(ctx, req.db, chatId).map(({ text: _text, ...rest }) => rest);
        res.json({ ok: true, ...result, goldenTurns });
    });

    // PATCH /chats/:chatId/fronts — manual edit of Consequence Clocks & Conditional Fronts
    router.patch('/chats/:chatId/fronts', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const anchor = findAnchor(ctx, req.db, chatId);
        if (!anchor) {
            res.status(400).json({ error: 'Aucun message dans ce chat.' });
            return;
        }

        const existing = frontsAsOf(ctx, req.db, chatId)?.fronts ?? createEmptyFrontsState();
        const body = ((req.body?.fronts && typeof req.body.fronts === 'object' ? req.body.fronts : req.body) ??
            {}) as Partial<FrontsState>;
        const nextFronts: FrontsState = {
            clocks: Array.isArray(body.clocks) ? body.clocks : existing.clocks,
            pressures: Array.isArray(body.pressures) ? body.pressures : existing.pressures,
            offscreen_log: Array.isArray(body.offscreen_log)
                ? body.offscreen_log
                : existing.offscreen_log,
            npc_psychology:
                body.npc_psychology &&
                typeof body.npc_psychology === 'object' &&
                !Array.isArray(body.npc_psychology)
                    ? body.npc_psychology
                    : (existing.npc_psychology ?? {}),
        };

        req.db.transaction(() => {
            upsertFronts(req.db, {
                chat_id: chatId,
                seq: anchor.seq,
                digest: anchor.digest,
                fronts: nextFronts,
                updated_at: Date.now(),
            });
            reportStateUpdated(ctx, req.db, chatId);
        })();

        res.json({ ok: true, fronts: nextFronts });
    });

    // PATCH /chats/:chatId/slop/bans — add or remove dynamic soft-ban phrases
    router.patch('/chats/:chatId/slop/bans', ctx.requireChat, (req, res) => {
        const chatId = req.params.chatId;
        const addPhrase = typeof req.body?.add === 'string' ? req.body.add.trim().toLowerCase() : '';
        const removePhrase =
            typeof req.body?.remove === 'string' ? req.body.remove.trim().toLowerCase() : '';

        const anchor = findAnchor(ctx, req.db, chatId);
        const existing = stateAsOf(ctx, req.db, chatId);
        const slot = getChatSlot(ctx, req.db, chatId);

        const suppressed = new Set(slot.suppressedBans ?? []);
        const manual = new Set(slot.manualBans ?? []);
        const currentBans = new Set([...(existing?.slop_state.dynamic_bans ?? []), ...manual]);

        if (addPhrase) {
            suppressed.delete(addPhrase);
            manual.add(addPhrase);
            currentBans.add(addPhrase);
        }
        if (removePhrase) {
            manual.delete(removePhrase);
            currentBans.delete(removePhrase);
            suppressed.add(removePhrase);
        }

        const nextManual = Array.from(manual).slice(-40);

        req.db.transaction(() => {
            setChatSlot(ctx, req.db, chatId, {
                suppressedBans: Array.from(suppressed),
                manualBans: nextManual,
            });
            if (anchor) {
                const slopState = {
                    ...(existing?.slop_state ?? createEmptySlopState()),
                    dynamic_bans: Array.from(currentBans),
                };
                upsertSnapshot(req.db, {
                    chat_id: chatId,
                    seq: anchor.seq,
                    digest: anchor.digest,
                    scene: existing?.scene ?? createEmptySceneState(),
                    entities: existing?.entities ?? createEmptyEntityState(),
                    slop_state: slopState,
                    scene_boundary: existing?.scene_boundary ?? false,
                    scribe_model: existing?.scribe_model ?? null,
                    updated_at: Date.now(),
                });
            }
            reportStateUpdated(ctx, req.db, chatId);
        })();

        res.json({
            ok: true,
            dynamicBans: Array.from(currentBans),
            suppressedBans: Array.from(suppressed),
        });
    });
}
