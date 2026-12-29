import type { Database, Message, ServerContext } from 'sigma-extensions';
import {
    DEFAULT_SETTINGS,
    MAX_GOLDEN_TURNS,
    TABLES,
} from '../shared/constants.ts';
import type { ChatLang } from '../shared/lang.ts';
import { NAME_POOLS } from '../shared/name-pools.ts';
import type {
    BeatKind,
    BeatRow,
    CastNpcRow,
    CulturePoolId,
    EntityState,
    FactVisibility,
    FrontsRow,
    FrontsState,
    GoldenTurnRow,
    MaestroChatSlot,
    MaestroSettings,
    NpcSeed,
    PendingDirective,
    SceneState,
    ShowrunnerNpcUpdate,
    SlopState,
    SnapshotRow,
    UiLanguageSetting,
} from '../shared/types.ts';
import {
    createEmptyEntityState,
    createEmptyFrontsState,
    createEmptySceneState,
    createEmptySlopState,
} from '../shared/types.ts';
import { normalizeForMatch } from './casting-oracle.ts';

export interface ActiveMessageEntry {
    seq: number;
    msgId: number;
    digest: string;
    msg: Message;
    text: string;
}

function safeJson<T>(raw: unknown, fallback: T): T {
    if (typeof raw !== 'string' || !raw.trim()) return fallback;
    try {
        const parsed = JSON.parse(raw);
        return parsed !== null && parsed !== undefined ? (parsed as T) : fallback;
    } catch {
        return fallback;
    }
}

function coerceBool(val: unknown, fallback: boolean): boolean {
    if (typeof val === 'boolean') return val;
    if (val === 'true' || val === 1) return true;
    if (val === 'false' || val === 0) return false;
    return fallback;
}

function coerceNum(val: unknown, fallback: number, min?: number, max?: number): number {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    let out = n;
    if (min !== undefined && out < min) out = min;
    if (max !== undefined && out > max) out = max;
    return out;
}

function coerceCulture(val: unknown, fallback: CulturePoolId): CulturePoolId {
    return typeof val === 'string' && val in NAME_POOLS ? (val as CulturePoolId) : fallback;
}

function coerceUiLanguage(val: unknown, fallback: UiLanguageSetting): UiLanguageSetting {
    return val === 'auto' || val === 'en' || val === 'fr' ? val : fallback;
}

export function getSettings(ctx: ServerContext, db: Database): MaestroSettings {
    const read = <K extends keyof MaestroSettings>(key: K): unknown => ctx.setting(db, key);
    return {
        uiLanguage: coerceUiLanguage(read('uiLanguage'), DEFAULT_SETTINGS.uiLanguage),
        linuxUrl: String(read('linuxUrl') || DEFAULT_SETTINGS.linuxUrl).trim(),
        linuxModel: String(read('linuxModel') ?? DEFAULT_SETTINGS.linuxModel).trim(),
        linuxApiKey: String(read('linuxApiKey') ?? DEFAULT_SETTINGS.linuxApiKey).trim(),
        macFallbackUrl: String(read('macFallbackUrl') ?? '').trim(),
        macFallbackModel: String(read('macFallbackModel') ?? '').trim(),
        autoFailover: coerceBool(read('autoFailover'), DEFAULT_SETTINGS.autoFailover),
        refusalCatch: coerceBool(read('refusalCatch'), DEFAULT_SETTINGS.refusalCatch),
        scribeUseDirectLinux: coerceBool(
            read('scribeUseDirectLinux'),
            DEFAULT_SETTINGS.scribeUseDirectLinux,
        ),
        scribeProfile: String(read('scribeProfile') ?? '').trim(),
        showrunnerProfile: String(read('showrunnerProfile') ?? '').trim(),
        contextBudgetTokens: coerceNum(
            read('contextBudgetTokens'),
            DEFAULT_SETTINGS.contextBudgetTokens,
            4000,
            64000,
        ),
        showrunnerIntervalTurns: coerceNum(
            read('showrunnerIntervalTurns'),
            DEFAULT_SETTINGS.showrunnerIntervalTurns,
            2,
            30,
        ),
        stagnationThresholdTurns: coerceNum(
            read('stagnationThresholdTurns'),
            DEFAULT_SETTINGS.stagnationThresholdTurns,
            2,
            20,
        ),
        culturePool: coerceCulture(read('culturePool'), DEFAULT_SETTINGS.culturePool),
        enableRouting: coerceBool(read('enableRouting'), DEFAULT_SETTINGS.enableRouting),
        enableScribe: coerceBool(read('enableScribe'), DEFAULT_SETTINGS.enableScribe),
        enablePresenceBlock: coerceBool(
            read('enablePresenceBlock'),
            DEFAULT_SETTINGS.enablePresenceBlock,
        ),
        enableCastingOracle: coerceBool(
            read('enableCastingOracle'),
            DEFAULT_SETTINGS.enableCastingOracle,
        ),
        enableSlopAuditor: coerceBool(read('enableSlopAuditor'), DEFAULT_SETTINGS.enableSlopAuditor),
        enableShowrunner: coerceBool(read('enableShowrunner'), DEFAULT_SETTINGS.enableShowrunner),
        enableResearch: coerceBool(read('enableResearch'), DEFAULT_SETTINGS.enableResearch),
        enableHistoryTrim: coerceBool(read('enableHistoryTrim'), DEFAULT_SETTINGS.enableHistoryTrim),
        enableHistoryScrub: coerceBool(read('enableHistoryScrub'), DEFAULT_SETTINGS.enableHistoryScrub),
        enableSwipeLearning: coerceBool(read('enableSwipeLearning'), DEFAULT_SETTINGS.enableSwipeLearning),
        localMinP: coerceNum(read('localMinP'), DEFAULT_SETTINGS.localMinP, 0, 1),
        localDryMultiplier: coerceNum(
            read('localDryMultiplier'),
            DEFAULT_SETTINGS.localDryMultiplier,
            0,
            5,
        ),
        localDryBase: coerceNum(read('localDryBase'), DEFAULT_SETTINGS.localDryBase, 1, 4),
        localDryAllowedLength: Math.round(
            coerceNum(read('localDryAllowedLength'), DEFAULT_SETTINGS.localDryAllowedLength, 1, 10),
        ),
        localXtcProbability: coerceNum(
            read('localXtcProbability'),
            DEFAULT_SETTINGS.localXtcProbability,
            0,
            1,
        ),
        localXtcThreshold: coerceNum(
            read('localXtcThreshold'),
            DEFAULT_SETTINGS.localXtcThreshold,
            0,
            0.5,
        ),
        localTopNSigma: coerceNum(read('localTopNSigma'), DEFAULT_SETTINGS.localTopNSigma, 0, 5),
        localAdaptiveTarget: coerceNum(
            read('localAdaptiveTarget'),
            DEFAULT_SETTINGS.localAdaptiveTarget,
            0,
            1,
        ),
        localSoftLogitBias: coerceNum(
            read('localSoftLogitBias'),
            DEFAULT_SETTINGS.localSoftLogitBias,
            -10,
            0,
        ),
    };
}

export function getChatSlot(ctx: ServerContext, db: Database, chatId: string): MaestroChatSlot {
    try {
        const raw = ctx.chatSlot.get<MaestroChatSlot>(db, chatId) ?? {};
        const rawDir = raw.pendingDirective;
        const pendingDirective: PendingDirective | null =
            rawDir &&
            typeof rawDir === 'object' &&
            typeof rawDir.text === 'string' &&
            rawDir.text.trim()
                ? {
                      text: rawDir.text.trim(),
                      createdAt: Number.isFinite(Number(rawDir.createdAt))
                          ? Number(rawDir.createdAt)
                          : Date.now(),
                  }
                : null;
        return {
            localMode: Boolean(raw.localMode),
            culturePool:
                raw.culturePool && raw.culturePool in NAME_POOLS ? raw.culturePool : undefined,
            suppressedBans: Array.isArray(raw.suppressedBans)
                ? raw.suppressedBans.filter((s): s is string => typeof s === 'string')
                : [],
            manualBans: Array.isArray(raw.manualBans)
                ? raw.manualBans.filter((s): s is string => typeof s === 'string')
                : [],
            pendingDirective,
            tokens: raw.tokens && typeof raw.tokens === 'object' && Number.isFinite(raw.tokens.turns) ? raw.tokens : undefined,
            cardDigest:
                raw.cardDigest && typeof raw.cardDigest.hash === 'string' && raw.cardDigest.data
                    ? raw.cardDigest
                    : undefined,
        };
    } catch {
        return { localMode: false, suppressedBans: [], pendingDirective: null };
    }
}

export function setChatSlot(
    ctx: ServerContext,
    db: Database,
    chatId: string,
    patch: Partial<MaestroChatSlot>,
): MaestroChatSlot {
    const current = getChatSlot(ctx, db, chatId);
    const next: MaestroChatSlot = { ...current, ...patch };
    ctx.chatSlot.set(db, chatId, next);
    return next;
}

/**
 * Reads the active prompt-visible timeline for `chatId` (up to `upToSeq` if provided),
 * computing each message's shown text and swipe-specific FNV-1a digest.
 */
export function getActiveTimeline(
    ctx: ServerContext,
    db: Database,
    chatId: string,
    upToSeq?: number,
): ActiveMessageEntry[] {
    const promptData = ctx.prompt.read(db, chatId);
    if (!promptData) return [];

    const out: ActiveMessageEntry[] = [];
    for (const item of promptData.history) {
        if (upToSeq !== undefined && item.seq > upToSeq) break;
        const text = ctx.messages.shown(item.msg);
        const digest = ctx.messages.digest(text);
        out.push({
            seq: item.seq,
            msgId: item.id,
            digest,
            msg: item.msg,
            text,
        });
    }
    return out;
}

export function getLatestUserMessage(
    ctx: ServerContext,
    db: Database,
    chatId: string,
    upToSeq?: number,
): string {
    const timeline = getActiveTimeline(ctx, db, chatId, upToSeq);
    for (let i = timeline.length - 1; i >= 0; i--) {
        if (timeline[i].msg.is_user) return timeline[i].text;
    }
    return '';
}

function buildActiveDigestMap(timeline: readonly ActiveMessageEntry[]): Map<number, string> {
    const map = new Map<number, string>();
    for (const entry of timeline) {
        map.set(entry.seq, entry.digest);
    }
    return map;
}

function parseSnapshotRow(raw: Record<string, any>): SnapshotRow {
    const scene = { ...createEmptySceneState(), ...safeJson<Partial<SceneState>>(raw.scene_json, {}) };
    const entities = {
        ...createEmptyEntityState(),
        ...safeJson<Partial<EntityState>>(raw.entities_json, {}),
    };
    const slop_state = {
        ...createEmptySlopState(),
        ...safeJson<Partial<SlopState>>(raw.slop_state_json, {}),
    };
    return {
        chat_id: String(raw.chat_id),
        seq: Number(raw.seq),
        digest: String(raw.digest),
        scene,
        entities,
        slop_state,
        scene_boundary: Boolean(raw.scene_boundary),
        scribe_model: raw.scribe_model ?? null,
        updated_at: Number(raw.updated_at),
    };
}

export function stateAsOf(
    ctx: ServerContext,
    db: Database,
    chatId: string,
    upToSeq?: number,
): SnapshotRow | null {
    const timeline = getActiveTimeline(ctx, db, chatId, upToSeq);
    if (!timeline.length) return null;

    const maxSeq = timeline[timeline.length - 1].seq;
    const digestMap = buildActiveDigestMap(timeline);

    const rows = db
        .prepare(`
            SELECT * FROM ${TABLES.snapshots}
            WHERE chat_id = ? AND seq <= ?
            ORDER BY seq DESC, updated_at DESC
        `)
        .all(chatId, maxSeq);

    for (const raw of rows) {
        const expected = digestMap.get(Number(raw.seq));
        if (expected && expected === String(raw.digest)) {
            return parseSnapshotRow(raw);
        }
    }
    return null;
}

export function hasSnapshotAt(db: Database, chatId: string, seq: number, digest: string): boolean {
    return Boolean(
        db
            .prepare(
                `SELECT 1 FROM ${TABLES.snapshots} WHERE chat_id = ? AND seq = ? AND digest = ?`,
            )
            .get(chatId, seq, digest),
    );
}

export function upsertSnapshot(db: Database, row: SnapshotRow): void {
    db.prepare(`
        INSERT INTO ${TABLES.snapshots} (
            chat_id, seq, digest, scene_json, entities_json, slop_state_json,
            scene_boundary, scribe_model, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chat_id, seq, digest) DO UPDATE SET
            scene_json = excluded.scene_json,
            entities_json = excluded.entities_json,
            slop_state_json = excluded.slop_state_json,
            scene_boundary = excluded.scene_boundary,
            scribe_model = excluded.scribe_model,
            updated_at = excluded.updated_at
    `).run(
        row.chat_id,
        row.seq,
        row.digest,
        JSON.stringify(row.scene),
        JSON.stringify(row.entities),
        JSON.stringify(row.slop_state),
        row.scene_boundary ? 1 : 0,
        row.scribe_model,
        row.updated_at,
    );
}

function parseBeatRow(raw: Record<string, any>): BeatRow {
    const kind: BeatKind =
        raw.kind === 'fact' || raw.kind === 'scene_summary' ? raw.kind : 'beat';
    const visibility: FactVisibility =
        raw.visibility === 'public' ||
        raw.visibility === 'private' ||
        raw.visibility === 'secret'
            ? raw.visibility
            : 'scene';
    return {
        id: Number(raw.id),
        chat_id: String(raw.chat_id),
        seq: Number(raw.seq),
        digest: String(raw.digest),
        kind,
        summary: String(raw.summary),
        evidence_quote: String(raw.evidence_quote ?? ''),
        entities: safeJson<string[]>(raw.entities_json, []),
        visibility,
        witnesses: safeJson<string[]>(raw.witnesses_json, []),
        invalidated_at_msg_id:
            raw.invalidated_at_msg_id !== null && raw.invalidated_at_msg_id !== undefined
                ? Number(raw.invalidated_at_msg_id)
                : null,
        created_at: Number(raw.created_at),
    };
}

export function insertBeats(db: Database, rows: ReadonlyArray<Omit<BeatRow, 'id'>>): void {
    if (!rows.length) return;
    const stmt = db.prepare(`
        INSERT INTO ${TABLES.beats} (
            chat_id, seq, digest, kind, summary, evidence_quote,
            entities_json, visibility, witnesses_json, invalidated_at_msg_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of rows) {
        stmt.run(
            r.chat_id,
            r.seq,
            r.digest,
            r.kind,
            r.summary,
            r.evidence_quote,
            JSON.stringify(r.entities),
            r.visibility,
            JSON.stringify(r.witnesses),
            r.invalidated_at_msg_id,
            r.created_at,
        );
    }
}

export function listActiveBeats(
    ctx: ServerContext,
    db: Database,
    chatId: string,
    upToSeq?: number,
    opts?: { kind?: BeatKind; includeInvalidated?: boolean },
): BeatRow[] {
    const timeline = getActiveTimeline(ctx, db, chatId, upToSeq);
    if (!timeline.length) return [];

    const maxSeq = timeline[timeline.length - 1].seq;
    const activeMsgIds = new Set(timeline.map((e) => e.msgId));
    const digestMap = buildActiveDigestMap(timeline);

    const sql = opts?.kind
        ? `SELECT * FROM ${TABLES.beats} WHERE chat_id = ? AND seq <= ? AND kind = ? ORDER BY seq ASC, id ASC`
        : `SELECT * FROM ${TABLES.beats} WHERE chat_id = ? AND seq <= ? ORDER BY seq ASC, id ASC`;

    const rawRows = opts?.kind
        ? db.prepare(sql).all(chatId, maxSeq, opts.kind)
        : db.prepare(sql).all(chatId, maxSeq);

    const out: BeatRow[] = [];
    for (const raw of rawRows) {
        const expected = digestMap.get(Number(raw.seq));
        if (!expected || expected !== String(raw.digest)) continue;
        const beat = parseBeatRow(raw);
        if (
            !opts?.includeInvalidated &&
            beat.invalidated_at_msg_id !== null &&
            activeMsgIds.has(beat.invalidated_at_msg_id)
        ) {
            continue;
        }
        out.push(beat);
    }
    return out;
}

export function listSceneSummaries(
    ctx: ServerContext,
    db: Database,
    chatId: string,
    upToSeq?: number,
): BeatRow[] {
    return listActiveBeats(ctx, db, chatId, upToSeq, { kind: 'scene_summary' });
}

function buildFtsQuery(query: string): string | null {
    const tokens = query
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3);

    const unique = Array.from(new Set(tokens)).slice(0, 12);
    if (!unique.length) return null;
    return unique.map((t) => `"${t}"*`).join(' OR ');
}

export function searchBeats(
    ctx: ServerContext,
    db: Database,
    chatId: string,
    query: string,
    upToSeq: number | undefined,
    limit: number = 5,
): BeatRow[] {
    const timeline = getActiveTimeline(ctx, db, chatId, upToSeq);
    if (!timeline.length || !query.trim()) return [];

    const maxSeq = timeline[timeline.length - 1].seq;
    const activeMsgIds = new Set(timeline.map((e) => e.msgId));
    const digestMap = buildActiveDigestMap(timeline);

    const ftsQuery = buildFtsQuery(query);
    if (ftsQuery) {
        try {
            const rawRows = db
                .prepare(`
                    SELECT b.*, bm25(${TABLES.beatsFts}) AS rank
                    FROM ${TABLES.beatsFts} f
                    JOIN ${TABLES.beats} b ON b.id = f.rowid
                    WHERE ${TABLES.beatsFts} MATCH ?
                      AND b.chat_id = ?
                      AND b.seq <= ?
                      AND b.kind != 'scene_summary'
                    ORDER BY rank ASC, b.seq DESC
                    LIMIT ?
                `)
                .all(ftsQuery, chatId, maxSeq, limit * 4);

            const hits: BeatRow[] = [];
            for (const raw of rawRows) {
                const expected = digestMap.get(Number(raw.seq));
                if (!expected || expected !== String(raw.digest)) continue;
                const beat = parseBeatRow(raw);
                if (
                    beat.invalidated_at_msg_id !== null &&
                    activeMsgIds.has(beat.invalidated_at_msg_id)
                ) {
                    continue;
                }
                hits.push(beat);
                if (hits.length >= limit) break;
            }
            if (hits.length) return hits;
        } catch {
            // Fall through to JS token-overlap fallback
        }
    }

    // Fallback: normalized token overlap over active non-summary beats
    const queryTokens = new Set(
        normalizeForMatch(query)
            .split(/\s+/)
            .filter((t) => t.length >= 3),
    );
    if (!queryTokens.size) return [];

    const candidates = listActiveBeats(ctx, db, chatId, upToSeq).filter(
        (b) => b.kind !== 'scene_summary',
    );
    const scored = candidates
        .map((beat) => {
            const hay = normalizeForMatch(
                `${beat.summary} ${beat.evidence_quote} ${beat.entities.join(' ')}`,
            );
            let score = 0;
            for (const tok of queryTokens) {
                if (hay.includes(tok)) score++;
            }
            return { beat, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || b.beat.seq - a.beat.seq)
        .slice(0, limit);

    return scored.map((x) => x.beat);
}

export function invalidateBeat(
    db: Database,
    chatId: string,
    beatId: number,
    msgId: number | null,
): boolean {
    const res = db
        .prepare(`UPDATE ${TABLES.beats} SET invalidated_at_msg_id = ? WHERE chat_id = ? AND id = ?`)
        .run(msgId, chatId, beatId);
    return res.changes > 0;
}

/**
 * Removes non-`scene_summary` beats previously recorded at the exact `(chat_id, seq, digest)`
 * anchor before Scribe re-inserts fresh beats on a re-run (prevents duplicate entries).
 */
export function pruneDuplicateBeatsAtAnchor(
    db: Database,
    chatId: string,
    seq: number,
    digest: string,
): void {
    db.prepare(
        `DELETE FROM ${TABLES.beats} WHERE chat_id = ? AND seq = ? AND digest = ? AND kind != 'scene_summary'`,
    ).run(chatId, seq, digest);
}

/**
 * Soft-expires ephemeral `kind = 'beat'` scene-local details once `maxSceneChanges` distinct
 * scene boundaries / location changes (or `maxFallbackSeqGap` turns) have passed.
 * NEVER touches lasting `kind = 'fact'` or `kind = 'scene_summary'` rows.
 */
export function expireStaleSceneBeats(
    db: Database,
    chatId: string,
    anchorSeq: number,
    anchorMsgId: number,
    maxSceneChanges = 2,
    maxFallbackSeqGap = 26,
): number {
    const rows = db
        .prepare(
            `SELECT seq, scene_json, scene_boundary FROM ${TABLES.snapshots}
             WHERE chat_id = ? AND seq <= ?
             ORDER BY seq DESC`,
        )
        .all(chatId, anchorSeq) as Array<{ seq: number; scene_json: string; scene_boundary: number }>;

    let changesSeen = 0;
    let prevLoc: string | null = null;
    let cutoffSeq: number | null = null;

    for (const r of rows) {
        let loc = '';
        try {
            const parsed = JSON.parse(r.scene_json) as { location?: unknown };
            loc = String(parsed?.location ?? '').trim().toLowerCase();
        } catch {
            loc = '';
        }

        const locationChanged = prevLoc !== null && loc !== '' && prevLoc !== '' && loc !== prevLoc;
        const boundaryFlag = Number(r.scene_boundary) === 1 && r.seq < anchorSeq;
        if (locationChanged || boundaryFlag) {
            changesSeen++;
            if (changesSeen >= maxSceneChanges) {
                cutoffSeq = r.seq;
                break;
            }
        }
        if (loc) prevLoc = loc;
    }

    const effectiveCutoff = cutoffSeq !== null ? cutoffSeq : anchorSeq - maxFallbackSeqGap;
    if (effectiveCutoff < 0) return 0;

    const res = db
        .prepare(
            `UPDATE ${TABLES.beats}
             SET invalidated_at_msg_id = ?
             WHERE chat_id = ? AND kind = 'beat' AND invalidated_at_msg_id IS NULL AND seq <= ?`,
        )
        .run(anchorMsgId, chatId, effectiveCutoff);
    return res.changes;
}

export function deleteBeat(db: Database, chatId: string, beatId: number): boolean {
    const res = db
        .prepare(`DELETE FROM ${TABLES.beats} WHERE chat_id = ? AND id = ?`)
        .run(chatId, beatId);
    return res.changes > 0;
}

function parseCastRow(raw: Record<string, any>): CastNpcRow {
    return {
        chat_id: String(raw.chat_id),
        npc_id: String(raw.npc_id),
        name: String(raw.name),
        status: raw.status === 'active' || raw.status === 'retired' ? raw.status : 'bench',
        culture: coerceCulture(raw.culture, 'fr_modern'),
        seed: safeJson<NpcSeed>(raw.seed_json, {
            age_hint: '',
            role_hint: '',
            quirk: '',
            voice_tic: '',
        }),
        agenda: raw.agenda ?? null,
        surface_mask: raw.surface_mask ?? null,
        hidden_motive: raw.hidden_motive ?? null,
        epistemic_blindspot: raw.epistemic_blindspot ?? null,
        turns_since_spoke: Number(raw.turns_since_spoke ?? 0),
        introduced_msg_id:
            raw.introduced_msg_id !== null && raw.introduced_msg_id !== undefined
                ? Number(raw.introduced_msg_id)
                : null,
        introduced_digest: raw.introduced_digest ?? null,
    };
}

export function listCast(db: Database, chatId: string): CastNpcRow[] {
    return db
        .prepare(`SELECT * FROM ${TABLES.cast} WHERE chat_id = ? ORDER BY status ASC, name ASC`)
        .all(chatId)
        .map(parseCastRow);
}

/** Cast minus NPCs first seen in a message that has since left the chat (deleted or hidden turn). */
export function listLiveCast(ctx: ServerContext, db: Database, chatId: string): CastNpcRow[] {
    const cast = listCast(db, chatId);
    if (!cast.some((c) => c.introduced_msg_id !== null)) return cast;
    const live = new Set(getActiveTimeline(ctx, db, chatId).map((e) => e.msgId));
    // ponytail: message id only, so an NPC from a discarded swipe of a kept message stays; add a digest check if that bites
    return cast.filter((c) => c.introduced_msg_id === null || live.has(c.introduced_msg_id));
}

export function upsertCastNpc(db: Database, row: CastNpcRow): void {
    db.prepare(`
        INSERT INTO ${TABLES.cast} (
            chat_id, npc_id, name, status, culture, seed_json,
            agenda, surface_mask, hidden_motive, epistemic_blindspot,
            turns_since_spoke, introduced_msg_id, introduced_digest
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chat_id, npc_id) DO UPDATE SET
            name = excluded.name,
            status = excluded.status,
            culture = excluded.culture,
            seed_json = excluded.seed_json,
            agenda = excluded.agenda,
            surface_mask = excluded.surface_mask,
            hidden_motive = excluded.hidden_motive,
            epistemic_blindspot = excluded.epistemic_blindspot,
            turns_since_spoke = excluded.turns_since_spoke,
            introduced_msg_id = excluded.introduced_msg_id,
            introduced_digest = excluded.introduced_digest
    `).run(
        row.chat_id,
        row.npc_id,
        row.name,
        row.status,
        row.culture,
        JSON.stringify(row.seed),
        row.agenda,
        row.surface_mask,
        row.hidden_motive,
        row.epistemic_blindspot,
        row.turns_since_spoke,
        row.introduced_msg_id,
        row.introduced_digest,
    );
}

/**
 * Story-born NPCs named by the Showrunner join the cast, tied to the turn that named them so they
 * leave with it. Psychology for NPCs already in the cast is NOT written here: it lives in the
 * versioned `fronts.npc_psychology` overlay, so deleting or swiping a turn rolls it back.
 */
export function updateCastPsychology(
    db: Database,
    chatId: string,
    updates: readonly ShowrunnerNpcUpdate[],
    anchorMsgId: number | null = null,
    digest: string | null = null,
): void {
    if (!updates.length) return;
    const cast = listCast(db, chatId);

    for (const upd of updates) {
        const norm = normalizeForMatch(upd.name);
        if (!norm) continue;
        const existing = cast.find(
            (c) =>
                normalizeForMatch(c.name) === norm ||
                normalizeForMatch(c.name).split(' ')[0] === norm,
        );
        if (existing) continue;
        const npcId = `npc_${norm.replace(/\s+/g, '_').slice(0, 28)}`;
        upsertCastNpc(db, {
            chat_id: chatId,
            npc_id: npcId,
            name: upd.name.trim(),
            status: 'active',
            culture: 'fr_modern',
            seed: { age_hint: '', role_hint: '', quirk: '', voice_tic: '' },
            agenda: upd.agenda || null,
            surface_mask: upd.surface_mask || null,
            hidden_motive: upd.hidden_motive || null,
            epistemic_blindspot: upd.epistemic_blindspot || null,
            turns_since_spoke: 0,
            introduced_msg_id: anchorMsgId,
            introduced_digest: digest,
        });
    }
}

export function updateCastSpeakingTurns(
    db: Database,
    chatId: string,
    presentNames: readonly string[],
    spokeNames: readonly string[],
): void {
    const presentNorms = new Set(presentNames.map(normalizeForMatch).filter(Boolean));
    const spokeNorms = new Set(spokeNames.map(normalizeForMatch).filter(Boolean));
    if (!presentNorms.size && !spokeNorms.size) return;

    const cast = listCast(db, chatId).filter((c) => c.status === 'active');
    const stmt = db.prepare(
        `UPDATE ${TABLES.cast} SET turns_since_spoke = ? WHERE chat_id = ? AND npc_id = ?`,
    );

    const matchesSet = (name: string, set: Set<string>): boolean => {
        const full = normalizeForMatch(name);
        if (set.has(full)) return true;
        const first = full.split(' ')[0];
        return first.length >= 3 && set.has(first);
    };

    for (const npc of cast) {
        if (matchesSet(npc.name, spokeNorms)) {
            stmt.run(0, chatId, npc.npc_id);
        } else if (matchesSet(npc.name, presentNorms)) {
            stmt.run(npc.turns_since_spoke + 1, chatId, npc.npc_id);
        }
    }
}

const EXCLUDED_ACTOR_NORMS = new Set([
    'user',
    'you',
    'player',
    'protagonist',
    'narrator',
    'moi',
    'joueur',
    'mj',
    'gm',
    'everyone',
    'nobody',
    'none',
]);

/**
 * Automatically enrolls non-player scene actors reported by Scribe into `x_rp_maestro_cast`
 * as `status = 'active'` so pre-existing scenario NPCs receive speaking-turn tracking and `[Spotlight due]`.
 */
export function autoEnrollSceneActors(
    ctx: ServerContext,
    db: Database,
    chatId: string,
    presentActors: readonly string[],
    anchorMsgId: number,
    digest: string,
    lang: ChatLang = 'en',
): void {
    if (!presentActors.length) return;

    const excluded = new Set(EXCLUDED_ACTOR_NORMS);
    try {
        const names = ctx.prompt.names(db, chatId);
        if (names?.userName) {
            const normUser = normalizeForMatch(names.userName);
            if (normUser) {
                excluded.add(normUser);
                const first = normUser.split(' ')[0];
                if (first && first.length >= 2) excluded.add(first);
            }
        }
    } catch {
        // Ignore if prompt.names unavailable
    }
    try {
        const chatRow = ctx.stores.chats.getChatRow?.(db, chatId) as
            | { user_name?: string }
            | null
            | undefined;
        if (chatRow?.user_name) {
            const normUser = normalizeForMatch(chatRow.user_name);
            if (normUser) excluded.add(normUser);
        }
    } catch {
        // Ignore if getChatRow unavailable
    }

    const cast = listLiveCast(ctx, db, chatId);
    const existingNorms = new Set<string>();
    const existingFirsts = new Set<string>();
    for (const c of cast) {
        const full = normalizeForMatch(c.name);
        if (full) {
            existingNorms.add(full);
            // a spare bench name sharing a first name must not block the real character
            const first = full.split(' ')[0];
            if (c.status !== 'bench' && first && first.length >= 3) existingFirsts.add(first);
        }
    }

    const defaultCulture: CulturePoolId = lang === 'fr' ? 'fr_modern' : 'en_modern';

    for (const rawActor of presentActors) {
        const cleaned = String(rawActor ?? '').trim();
        if (!cleaned || cleaned.length > 60) continue;
        const norm = normalizeForMatch(cleaned);
        if (!norm || excluded.has(norm)) continue;
        const first = norm.split(' ')[0];
        if (first && excluded.has(first) && norm.split(' ').length === 1) continue;
        if (existingNorms.has(norm) || (first.length >= 3 && existingFirsts.has(first))) continue;

        const npcId = `scene_${norm.replace(/\s+/g, '_').slice(0, 28)}`;
        upsertCastNpc(db, {
            chat_id: chatId,
            npc_id: npcId,
            name: cleaned,
            status: 'active',
            culture: defaultCulture,
            seed: { age_hint: '', role_hint: '', quirk: '', voice_tic: '' },
            agenda: null,
            surface_mask: null,
            hidden_motive: null,
            epistemic_blindspot: null,
            turns_since_spoke: 0,
            introduced_msg_id: anchorMsgId,
            introduced_digest: digest,
        });
        existingNorms.add(norm);
        if (first.length >= 3) existingFirsts.add(first);
    }
}

/**
 * Overlays versioned `fronts.fronts.npc_psychology` (stored per `(chat_id, seq, digest)`)
 * onto `cast` so swipes and deleted turns cleanly roll back NPC agendas/subtext/blindspots.
 */
export function applyVersionedCastPsychology(
    cast: readonly CastNpcRow[],
    fronts: FrontsRow | null,
): CastNpcRow[] {
    const psychMap = fronts?.fronts.npc_psychology;
    if (!psychMap || !Object.keys(psychMap).length) {
        return [...cast];
    }

    const entries = Object.entries(psychMap).map(([key, upd]) => ({
        keyNorm: normalizeForMatch(key),
        nameNorm: normalizeForMatch(upd.name || key),
        upd,
    }));

    return cast.map((npc) => {
        const npcFull = normalizeForMatch(npc.name);
        const npcFirst = npcFull.split(' ')[0];
        const match = entries.find(
            (e) =>
                (e.nameNorm && e.nameNorm === npcFull) ||
                (e.keyNorm && e.keyNorm === npcFull) ||
                (npcFirst.length >= 3 &&
                    (e.nameNorm === npcFirst ||
                        e.keyNorm === npcFirst ||
                        e.nameNorm.split(' ')[0] === npcFirst)),
        );
        if (!match) return npc;
        return {
            ...npc,
            agenda: match.upd.agenda || npc.agenda,
            surface_mask: match.upd.surface_mask || npc.surface_mask,
            hidden_motive: match.upd.hidden_motive || npc.hidden_motive,
            epistemic_blindspot: match.upd.epistemic_blindspot || npc.epistemic_blindspot,
        };
    });
}

export function listGoldenTurns(
    ctx: ServerContext,
    db: Database,
    chatId: string,
    upToSeq?: number,
): Array<GoldenTurnRow & { text: string }> {
    const timeline = getActiveTimeline(ctx, db, chatId, upToSeq);
    if (!timeline.length) return [];

    const maxSeq = timeline[timeline.length - 1].seq;
    const entryMap = new Map<number, ActiveMessageEntry>();
    for (const e of timeline) entryMap.set(e.seq, e);

    const rows = db
        .prepare(`
            SELECT * FROM ${TABLES.goldenTurns}
            WHERE chat_id = ? AND seq <= ?
            ORDER BY created_at DESC
            LIMIT ?
        `)
        .all(chatId, maxSeq, MAX_GOLDEN_TURNS * 4);

    const out: Array<GoldenTurnRow & { text: string }> = [];
    for (const raw of rows) {
        const entry = entryMap.get(Number(raw.seq));
        if (!entry || entry.digest !== String(raw.digest)) continue;
        out.push({
            chat_id: String(raw.chat_id),
            seq: Number(raw.seq),
            digest: String(raw.digest),
            note: String(raw.note ?? ''),
            created_at: Number(raw.created_at),
            preview: entry.text.slice(0, 140),
            text: entry.text,
        });
        if (out.length >= MAX_GOLDEN_TURNS) break;
    }
    return out;
}

export function toggleGoldenTurn(
    ctx: ServerContext,
    db: Database,
    chatId: string,
    seq: number,
    note: string = '',
): { pinned: boolean; seq: number; digest: string } | null {
    const msg = ctx.stores.chats.readMessageRow(db, chatId, seq) as Message | null;
    if (!msg) return null;
    const text = ctx.messages.shown(msg);
    const digest = ctx.messages.digest(text);

    const exists = db
        .prepare(
            `SELECT 1 FROM ${TABLES.goldenTurns} WHERE chat_id = ? AND seq = ? AND digest = ?`,
        )
        .get(chatId, seq, digest);

    if (exists) {
        db.prepare(
            `DELETE FROM ${TABLES.goldenTurns} WHERE chat_id = ? AND seq = ? AND digest = ?`,
        ).run(chatId, seq, digest);
        return { pinned: false, seq, digest };
    }

    db.prepare(`
        INSERT INTO ${TABLES.goldenTurns} (chat_id, seq, digest, note, created_at)
        VALUES (?, ?, ?, ?, ?)
    `).run(chatId, seq, digest, note, Date.now());
    return { pinned: true, seq, digest };
}

export function frontsAsOf(
    ctx: ServerContext,
    db: Database,
    chatId: string,
    upToSeq?: number,
): FrontsRow | null {
    const timeline = getActiveTimeline(ctx, db, chatId, upToSeq);
    if (!timeline.length) return null;

    const maxSeq = timeline[timeline.length - 1].seq;
    const digestMap = buildActiveDigestMap(timeline);

    const rows = db
        .prepare(`
            SELECT * FROM ${TABLES.fronts}
            WHERE chat_id = ? AND seq <= ?
            ORDER BY seq DESC, updated_at DESC
        `)
        .all(chatId, maxSeq);

    for (const raw of rows) {
        const expected = digestMap.get(Number(raw.seq));
        if (expected && expected === String(raw.digest)) {
            const fronts = {
                ...createEmptyFrontsState(),
                ...safeJson<Partial<FrontsState>>(raw.fronts_json, {}),
            };
            return {
                chat_id: String(raw.chat_id),
                seq: Number(raw.seq),
                digest: String(raw.digest),
                fronts,
                updated_at: Number(raw.updated_at),
            };
        }
    }
    return null;
}

export function upsertFronts(db: Database, row: FrontsRow): void {
    db.prepare(`
        INSERT INTO ${TABLES.fronts} (chat_id, seq, digest, fronts_json, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(chat_id, seq, digest) DO UPDATE SET
            fronts_json = excluded.fronts_json,
            updated_at = excluded.updated_at
    `).run(row.chat_id, row.seq, row.digest, JSON.stringify(row.fronts), row.updated_at);
}

/**
 * Copies all RP Maestro state up to `fromSeq` when Project Sigma forks/branches a chat.
 */
export function copyBranchState(
    ctx: ServerContext,
    db: Database,
    fromChatId: string,
    fromSeq: number,
    toChatId: string,
): void {
    const sourceTimeline = getActiveTimeline(ctx, db, fromChatId, fromSeq);
    const destTimeline = getActiveTimeline(ctx, db, toChatId);
    const activeSourceMsgIds = new Set(sourceTimeline.map((e) => e.msgId));
    const destMsgIdBySeq = new Map(destTimeline.map((e) => [e.seq, e.msgId]));
    const msgIdMap = new Map<number, number>();
    for (const entry of sourceTimeline) {
        const mapped = destMsgIdBySeq.get(entry.seq);
        if (mapped !== undefined) msgIdMap.set(entry.msgId, mapped);
    }
    const remapMsgId = (id: number | null): number | null => {
        if (id === null) return null;
        return msgIdMap.get(id) ?? null;
    };

    const tx = db.transaction(() => {
        db.prepare(`
            INSERT OR IGNORE INTO ${TABLES.snapshots} (
                chat_id, seq, digest, scene_json, entities_json, slop_state_json,
                scene_boundary, scribe_model, updated_at
            )
            SELECT ?, seq, digest, scene_json, entities_json, slop_state_json,
                   scene_boundary, scribe_model, updated_at
            FROM ${TABLES.snapshots}
            WHERE chat_id = ? AND seq <= ?
        `).run(toChatId, fromChatId, fromSeq);

        const sourceBeats = db
            .prepare(
                `SELECT seq, digest, kind, summary, evidence_quote,
                        entities_json, visibility, witnesses_json, invalidated_at_msg_id, created_at
                 FROM ${TABLES.beats}
                 WHERE chat_id = ? AND seq <= ?`,
            )
            .all(fromChatId, fromSeq) as Array<Record<string, unknown>>;
        const insBeat = db.prepare(`
            INSERT INTO ${TABLES.beats} (
                chat_id, seq, digest, kind, summary, evidence_quote,
                entities_json, visibility, witnesses_json, invalidated_at_msg_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const b of sourceBeats) {
            const rawInv =
                b.invalidated_at_msg_id !== null && b.invalidated_at_msg_id !== undefined
                    ? Number(b.invalidated_at_msg_id)
                    : null;
            insBeat.run(
                toChatId,
                b.seq,
                b.digest,
                b.kind,
                b.summary,
                b.evidence_quote,
                b.entities_json,
                b.visibility,
                b.witnesses_json,
                remapMsgId(rawInv),
                b.created_at,
            );
        }

        db.prepare(`
            INSERT OR IGNORE INTO ${TABLES.goldenTurns} (chat_id, seq, digest, note, created_at)
            SELECT ?, seq, digest, note, created_at
            FROM ${TABLES.goldenTurns}
            WHERE chat_id = ? AND seq <= ?
        `).run(toChatId, fromChatId, fromSeq);

        const sourceFronts = db
            .prepare(
                `SELECT seq, digest, fronts_json, updated_at
                 FROM ${TABLES.fronts}
                 WHERE chat_id = ? AND seq <= ?`,
            )
            .all(fromChatId, fromSeq) as Array<{
            seq: number;
            digest: string;
            fronts_json: string;
            updated_at: number;
        }>;
        const insFront = db.prepare(`
            INSERT OR IGNORE INTO ${TABLES.fronts} (chat_id, seq, digest, fronts_json, updated_at)
            VALUES (?, ?, ?, ?, ?)
        `);
        for (const f of sourceFronts) {
            const parsed = safeJson<FrontsState>(f.fronts_json, createEmptyFrontsState());
            const remapped: FrontsState = {
                ...parsed,
                pressures: (parsed.pressures ?? []).map((p) => ({
                    ...p,
                    created_msg_id: msgIdMap.get(p.created_msg_id) ?? p.created_msg_id,
                })),
                offscreen_log: (parsed.offscreen_log ?? []).map((ev) => ({
                    ...ev,
                    msg_id: msgIdMap.get(ev.msg_id) ?? ev.msg_id,
                })),
            };
            insFront.run(toChatId, f.seq, f.digest, JSON.stringify(remapped), f.updated_at);
        }

        const sourceCast = listCast(db, fromChatId);
        for (const npc of sourceCast) {
            const keep =
                npc.status === 'bench' ||
                npc.introduced_msg_id === null ||
                activeSourceMsgIds.has(npc.introduced_msg_id);
            if (!keep) continue;
            upsertCastNpc(db, {
                ...npc,
                chat_id: toChatId,
                introduced_msg_id: remapMsgId(npc.introduced_msg_id),
            });
        }

        const slot = getChatSlot(ctx, db, fromChatId);
        ctx.chatSlot.set(db, toChatId, slot);
    });

    tx();
}
