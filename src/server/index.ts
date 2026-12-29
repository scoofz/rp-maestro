import type { Database, ExtensionRouter, Message, ServerContext } from 'sigma-extensions';
import { STATE_UPDATE_FIELD } from '../shared/constants.ts';
import { detectChatLanguage, type ChatLang } from '../shared/lang.ts';
import { registerMaestroAdapter } from './adapter.ts';
import { ensureBench, promoteBenchNpc } from './casting-oracle.ts';
import {
    autoEnrollSceneActors,
    copyBranchState,
    expireStaleSceneBeats,
    frontsAsOf,
    getActiveTimeline,
    getChatSlot,
    getLatestUserMessage,
    getSettings,
    hasSnapshotAt,
    insertBeats,
    invalidateBeat,
    listActiveBeats,
    listLiveCast,
    listGoldenTurns,
    listSceneSummaries,
    pruneDuplicateBeatsAtAnchor,
    searchBeats,
    setChatSlot,
    stateAsOf,
    updateCastPsychology,
    updateCastSpeakingTurns,
    upsertFronts,
    upsertSnapshot,
} from './db.ts';
import { migrations } from './migrations.ts';
import { registerPromptPipeline } from './prompt.ts';
import { registerTokenTally } from './token-tally.ts';
import { createCardDigestEngine, registerCardDigestBlock } from './card-digest.ts';
import { registerMaestroRoutes } from './routes.ts';
import { createScribeEngine } from './scribe.ts';
import { createShowrunnerEngine } from './showrunner.ts';
import { createCatchupEngine } from './catchup.ts';
import { createMemoryTidyEngine } from './memory-tidy.ts';
import { createNextBeatsEngine } from './next-beats.ts';
import { selectScrubbableBans } from './history-scrub.ts';
import { analyzeSlopAndCadence } from './slop-auditor.ts';
import { listLearnedPhrases, recordGenerated, relearnChat } from './swipe-learning.ts';

export { migrations };

export function register(router: ExtensionRouter, ctx: ServerContext): void {
    const readSettings = (db: Database) => getSettings(ctx, db);
    const learnedFor = (db: Database, chatId: string): string[] => {
        if (!readSettings(db).enableSwipeLearning) return [];
        const suppressed = new Set((getChatSlot(ctx, db, chatId).suppressedBans ?? []).map((s) => s.toLowerCase()));
        return listLearnedPhrases(db).filter((p) => !suppressed.has(p));
    };
    const detectLang = (db: Database, chatId: string): ChatLang => {
        const timeline = getActiveTimeline(ctx, db, chatId);
        return detectChatLanguage(
            timeline.slice(-8).map((e) => e.text),
            'en',
        );
    };

    // 1. First-class `rp-maestro` LLM Routing Adapter (NanoGPT Subscription + Linux Fallback)
    const adapterHandle = registerMaestroAdapter(ctx, {
        getSettings: readSettings,
        getLocalMode: (db, chatId) => Boolean(getChatSlot(ctx, db, chatId).localMode),
        getDynamicBans: (db, chatId) => {
            const snap = stateAsOf(ctx, db, chatId);
            const suppressed = new Set(
                (getChatSlot(ctx, db, chatId).suppressedBans ?? []).map((s) => s.toLowerCase()),
            );
            return (snap?.slop_state.dynamic_bans ?? []).filter(
                (b) => !suppressed.has(b.toLowerCase()),
            );
        },
    });

    const cardDigest = createCardDigestEngine(ctx);

    // 2. Slow-Loop Showrunner Engine (Consequence Clocks, Conditional Fronts, NPC Agendas/Subtext)
    const showrunnerEngine = createShowrunnerEngine(ctx, {
        getSettings: readSettings,
        stateAsOf: (db, chatId, upToSeq) => stateAsOf(ctx, db, chatId, upToSeq),
        frontsAsOf: (db, chatId, upToSeq) => frontsAsOf(ctx, db, chatId, upToSeq),
        upsertFronts,
        upsertSnapshot,
        listActiveBeats: (db, chatId, upToSeq) => listActiveBeats(ctx, db, chatId, upToSeq),
        insertBeats,
        invalidateBeat,
        listCast: (db, chatId) => listLiveCast(ctx, db, chatId),
        updateCastPsychology,
        getStoryBible: (db, chatId) => cardDigest.get(db, chatId)?.data ?? null,
    });

    // 3. Async Post-Turn Scribe + Deterministic Slop & Cadence Auditor
    const scribeEngine = createScribeEngine(ctx, {
        getSettings: readSettings,
        stateAsOf: (db, chatId, upToSeq) => stateAsOf(ctx, db, chatId, upToSeq),
        frontsAsOf: (db, chatId, upToSeq) => frontsAsOf(ctx, db, chatId, upToSeq),
        hasSnapshotAt,
        upsertSnapshot,
        insertBeats,
        replaceBeatsAtAnchor: pruneDuplicateBeatsAtAnchor,
        expireStaleSceneBeats,
        listCast: (db, chatId) => listLiveCast(ctx, db, chatId),
        ensureBench: (db, chatId, culture, lang) => {
            const effectiveLang = lang ?? detectLang(db, chatId);
            const explicitCulture = getChatSlot(ctx, db, chatId).culturePool;
            const effectiveCulture =
                explicitCulture ??
                (effectiveLang === 'en' && culture === 'fr_modern' ? 'en_modern' : culture);
            return ensureBench(db, chatId, effectiveCulture, effectiveLang);
        },
        promoteBenchNpc,
        autoEnrollSceneActors: (db, chatId, presentActors, anchorMsgId, digest, lang) =>
            autoEnrollSceneActors(
                ctx,
                db,
                chatId,
                presentActors,
                anchorMsgId,
                digest,
                lang ?? detectLang(db, chatId),
            ),
        updateCastSpeakingTurns,
        analyzeSlop: (replies, prev, microTropes, lang) =>
            analyzeSlopAndCadence(replies, prev, microTropes, lang ?? 'en'),
        onAfterScribeCommit: (db, chatId, anchor, sceneBoundary, turnsSinceDelta) => {
            const settings = readSettings(db);
            if (!settings.enableShowrunner) return;
            if (
                showrunnerEngine.shouldTriggerShowrunner(
                    db,
                    chatId,
                    anchor.seq,
                    sceneBoundary,
                    turnsSinceDelta,
                )
            ) {
                showrunnerEngine.enqueueShowrunner(db, chatId);
            }
        },
    });

    // 3b. Full History Catch-up Engine (chunked Journal summaries + Scribe + Showrunner)
    const catchupEngine = createCatchupEngine(ctx, {
        getSettings: readSettings,
        insertBeats,
        listSceneSummaries: (db, chatId, upToSeq) => listSceneSummaries(ctx, db, chatId, upToSeq),
        autoEnrollSceneActors: (db, chatId, presentActors, anchorMsgId, digest, lang) =>
            autoEnrollSceneActors(
                ctx,
                db,
                chatId,
                presentActors,
                anchorMsgId,
                digest,
                lang ?? detectLang(db, chatId),
            ),
        runScribeForAnchor: (db, chatId, opts) => scribeEngine.runScribeForAnchor(db, chatId, opts),
        runShowrunner: (db, chatId, opts) => showrunnerEngine.runShowrunner(db, chatId, opts),
    });

    // 3b-2. Batch Memory Tidy Engine (deterministic stale beat expiry + batched Showrunner curation)
    const memoryTidyEngine = createMemoryTidyEngine(ctx, {
        getSettings: readSettings,
        stateAsOf: (db, chatId, upToSeq) => stateAsOf(ctx, db, chatId, upToSeq),
        listActiveBeats: (db, chatId, upToSeq) => listActiveBeats(ctx, db, chatId, upToSeq),
        expireStaleSceneBeats,
        invalidateBeat,
    });

    // 3c. Memory-grounded Maestro Next Beats generator
    const nextBeatsEngine = createNextBeatsEngine(ctx, {
        getSettings: readSettings,
        stateAsOf: (db, chatId, upToSeq) => stateAsOf(ctx, db, chatId, upToSeq),
        frontsAsOf: (db, chatId, upToSeq) => frontsAsOf(ctx, db, chatId, upToSeq),
        listSceneSummaries: (db, chatId, upToSeq) => listSceneSummaries(ctx, db, chatId, upToSeq),
        listCast: (db, chatId) => listLiveCast(ctx, db, chatId),
        getStoryBible: (db, chatId) => cardDigest.get(db, chatId)?.data ?? null,
    });

    registerTokenTally(ctx, (chatId) => adapterHandle.getLastRoute(chatId));
    registerCardDigestBlock(ctx, cardDigest);

    // 4. Prefix-Stability Prompt Pipeline (Golden Turns + Scene Archive + Strided Trim + <gm_context>)
    registerPromptPipeline(ctx, {
        getSettings: readSettings,
        stateAsOf: (db, chatId, upToSeq) => stateAsOf(ctx, db, chatId, upToSeq),
        frontsAsOf: (db, chatId, upToSeq) => frontsAsOf(ctx, db, chatId, upToSeq),
        listGoldenTurns: (db, chatId, upToSeq) => listGoldenTurns(ctx, db, chatId, upToSeq),
        listSceneSummaries: (db, chatId, upToSeq) => listSceneSummaries(ctx, db, chatId, upToSeq),
        listCast: (db, chatId) => listLiveCast(ctx, db, chatId),
        ensureBench: (db, chatId, culture, lang) => {
            const effectiveLang = lang ?? detectLang(db, chatId);
            const explicitCulture = getChatSlot(ctx, db, chatId).culturePool;
            const effectiveCulture =
                explicitCulture ??
                (effectiveLang === 'en' && culture === 'fr_modern' ? 'en_modern' : culture);
            return ensureBench(db, chatId, effectiveCulture, effectiveLang);
        },
        searchBeats: (db, chatId, query, upToSeq, limit) =>
            searchBeats(ctx, db, chatId, query, upToSeq, limit),
        getLatestUserMessage: (db, chatId, upToSeq) => getLatestUserMessage(ctx, db, chatId, upToSeq),
        getPendingDirective: (db, chatId) => getChatSlot(ctx, db, chatId).pendingDirective ?? null,
        getChatCultureExplicit: (db, chatId) => getChatSlot(ctx, db, chatId).culturePool ?? null,
        getScrubPhrases: (db, chatId) => {
            const snap = stateAsOf(ctx, db, chatId);
            const slot = getChatSlot(ctx, db, chatId);
            const manual = slot.manualBans ?? [];
            let recent: string[] = [];
            if (snap && readSettings(db).enableSlopAuditor) {
                const names = ctx.prompt.names(db, chatId);
                const actorNames = [
                    ...snap.scene.present_actors,
                    ...listLiveCast(ctx, db, chatId).map((c) => c.name),
                    names?.charName ?? '',
                    names?.userName ?? '',
                ];
                recent = selectScrubbableBans(
                    snap.slop_state.dynamic_bans ?? [],
                    slot.suppressedBans ?? [],
                    actorNames,
                    snap.scene.location ?? '',
                );
            }
            return { learned: [...learnedFor(db, chatId), ...manual], recent };
        },
    });

    // 4b. Auto-clear one-shot pendingDirective after a completed chat reply
    ctx.hooks.add('reply.final', (text, facts) => {
        // Remember what was generated, so a later user edit can be diffed against it.
        if (facts.surface === 'chat' && facts.chatId && !facts.interrupted && facts.mode !== 'continue') {
            try {
                const generated = text.trim();
                if (generated && readSettings(facts.db).enableSwipeLearning) {
                    recordGenerated(facts.db, facts.chatId, ctx.messages.digest(generated), generated);
                }
            } catch {
                // Never block reply delivery on learning storage
            }
        }
        if (facts.surface === 'chat' && facts.chatId && !facts.interrupted) {
            try {
                const slot = getChatSlot(ctx, facts.db, facts.chatId);
                if (slot.pendingDirective) {
                    facts.db.transaction(() => {
                        setChatSlot(ctx, facts.db, facts.chatId, { pendingDirective: null });
                        ctx.report(facts.db, {
                            entity: 'chat',
                            op: 'updated',
                            ids: [facts.chatId],
                            fields: [STATE_UPDATE_FIELD],
                        });
                    })();
                }
            } catch {
                // Never block reply delivery if directive clear fails
            }
        }
        return text;
    });

    // 5. Optional OOC Assistant Context Source
    ctx.assistant.addSource({
        id: 'rp-maestro-state',
        label: 'RP Maestro (Scène & Mémoire)',
        defaultOn: false,
        read: ({ db, chatId }) => {
            const snap = stateAsOf(ctx, db, chatId);
            const fronts = frontsAsOf(ctx, db, chatId);
            if (!snap && !fronts) return '';
            const lang = detectLang(db, chatId);
            const lines: string[] = [];
            if (snap) {
                lines.push(
                    lang === 'fr'
                        ? `Scène: ${snap.scene.location || '?'} | Temps: ${snap.scene.time || '?'} | Présents: ${snap.scene.present_actors.join(', ') || '?'}`
                        : `Scene: ${snap.scene.location || '?'} | Time: ${snap.scene.time || '?'} | Present: ${snap.scene.present_actors.join(', ') || '?'}`,
                );
                if (snap.scene.physical_scars.length) {
                    lines.push(
                        lang === 'fr'
                            ? `Détails persistants: ${snap.scene.physical_scars.join('; ')}`
                            : `Persistent details: ${snap.scene.physical_scars.join('; ')}`,
                    );
                }
            }
            if (fronts?.fronts.clocks.length) {
                lines.push(
                    lang === 'fr'
                        ? `Horloges: ${fronts.fronts.clocks.map((c) => `${c.title} (${c.progress}/${c.max})`).join('; ')}`
                        : `Clocks: ${fronts.fronts.clocks.map((c) => `${c.title} (${c.progress}/${c.max})`).join('; ')}`,
                );
            }
            return lines.join('\n');
        },
    });

    // 6. REST API Routes (/api/ext/rp-maestro/...)
    registerMaestroRoutes(router, ctx, {
        getLastRoute: (chatId) => adapterHandle.getLastRoute(chatId),
        getLearnedPhrases: learnedFor,
        enqueueScribe: (db, chatId, opts) => scribeEngine.enqueueScribe(db, chatId, opts),
        enqueueShowrunner: (db, chatId, opts) => showrunnerEngine.enqueueShowrunner(db, chatId, opts),
        enqueueCatchup: (db, chatId) => catchupEngine.enqueueCatchup(db, chatId),
        enqueueTidy: (db, chatId) => memoryTidyEngine.enqueueTidy(db, chatId),
        generateNextBeats: (db, chatId, style) => nextBeatsEngine.generateNextBeats(db, chatId, style),
        cardDigestText: (db, chatId) => {
            const d = cardDigest.get(db, chatId);
            return d ? { text: cardDigest.text(db, chatId), at: d.at } : null;
        },
        runCardDigest: (db, chatId) => cardDigest.ensure(db, chatId, true),
    });

    // 7. Library Change Feed Listener (Branch Inheritance + Auto-Trigger Async Scribe)
    ctx.events.on((records, { db }) => {
        const chatsToCheck = new Set<string>();

        for (const r of records) {
            // Fork / branch inheritance
            if (r.entity === 'chat' && r.op === 'created' && r.branchOf) {
                const newChatId = r.ids?.[0];
                if (typeof newChatId === 'string' && newChatId) {
                    try {
                        copyBranchState(ctx, db, r.branchOf.chatId, r.branchOf.seq, newChatId);
                        const parentDigest = getChatSlot(ctx, db, r.branchOf.chatId).cardDigest;
                        if (parentDigest) setChatSlot(ctx, db, newChatId, { cardDigest: parentDigest });
                    } catch {
                        // Never disrupt chat creation on non-critical copy failure
                    }
                }
                continue;
            }

            // A new chat: sort its card while the player reads the greeting
            if (r.entity === 'chat' && r.op === 'created' && typeof r.ids?.[0] === 'string') {
                try {
                    cardDigest.ensure(db, r.ids[0]);
                } catch {
                    // best-effort; the prompt block retries
                }
                continue;
            }

            // Completed assistant message trigger (and re-learn on message delete too)
            if (
                r.entity === 'message' &&
                (r.op === 'created' || r.op === 'updated' || r.op === 'deleted') &&
                typeof r.chatId === 'string' &&
                r.chatId
            ) {
                chatsToCheck.add(r.chatId);
            }
        }

        if (!chatsToCheck.size) return;
        const settings = readSettings(db);
        if (settings.enableSwipeLearning) {
            for (const chatId of chatsToCheck) {
                try {
                    const rows = ctx.stores.chats.listMessageRows(db, chatId) as Array<{ seq: number; msg: Message }>;
                    relearnChat(db, chatId, rows, (t) => ctx.messages.digest(t.trim()));
                } catch {
                    // Learning is best-effort; never disrupt the change feed
                }
            }
        }
        if (!settings.enableScribe && !settings.enableSlopAuditor) return;

        for (const chatId of chatsToCheck) {
            const promptData = ctx.prompt.read(db, chatId);
            if (!promptData || !promptData.history.length) continue;

            // Check the newest visible message: auto-trigger only on a completed assistant reply
            const newest = promptData.history[promptData.history.length - 1];
            const msg: Message = newest.msg;
            if (msg.is_user || msg.is_system) continue;
            if (msg.extra?.interrupted) continue;

            const text = ctx.messages.shown(msg);
            if (!text.trim()) continue;
            const digest = ctx.messages.digest(text);

            if (!hasSnapshotAt(db, chatId, newest.seq, digest)) {
                scribeEngine.enqueueScribe(db, chatId);
            }
        }
    });
}
