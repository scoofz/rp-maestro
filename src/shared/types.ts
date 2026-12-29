export type CulturePoolId =
    | 'en_modern'
    | 'fr_modern'
    | 'fr_historical'
    | 'european_noir'
    | 'fantasy_grounded'
    | 'scifi_grounded';

export type UiLanguageSetting = 'auto' | 'en' | 'fr';

export interface PendingDirective {
    text: string;
    createdAt: number;
}

export interface MaestroSettings {
    uiLanguage: UiLanguageSetting;
    linuxUrl: string;
    linuxModel: string;
    linuxApiKey: string;
    macFallbackUrl: string;
    /** Model name on the Mac fallback (Ollama needs one); blank = linuxModel. */
    macFallbackModel: string;
    autoFailover: boolean;
    refusalCatch: boolean;
    scribeUseDirectLinux: boolean;
    scribeProfile: string;
    showrunnerProfile: string;
    contextBudgetTokens: number;
    showrunnerIntervalTurns: number;
    stagnationThresholdTurns: number;
    culturePool: CulturePoolId;
    enableRouting: boolean;
    enableScribe: boolean;
    enablePresenceBlock: boolean;
    enableCastingOracle: boolean;
    enableSlopAuditor: boolean;
    enableShowrunner: boolean;
    enableResearch: boolean;
    enableHistoryTrim: boolean;
    enableHistoryScrub: boolean;
    enableSwipeLearning: boolean;
    localMinP: number;
    localDryMultiplier: number;
    localDryBase: number;
    localDryAllowedLength: number;
    localXtcProbability: number;
    localXtcThreshold: number;
    localTopNSigma: number;
    localAdaptiveTarget: number;
    localSoftLogitBias: number;
}

export interface MaestroChatSlot {
    localMode?: boolean;
    culturePool?: CulturePoolId;
    suppressedBans?: string[];
    manualBans?: string[];
    pendingDirective?: PendingDirective | null;
    tokens?: TokenTally;
    cardDigest?: CardDigest;
}

/** The character card and player persona, sorted by the local model into what the story needs. */
export interface CardDigestData {
    premise: string;
    character: { identity: string; personality: string; wants: string; secrets: string; voice: string };
    player: { role: string; relationship: string; known_facts: string };
    world: string;
    npcs: Array<{ name: string; role: string }>;
    threads: string[];
    rules: string[];
}

export interface CardDigest {
    /** Hash of the card + persona text it was made from: a different hash means it is stale. */
    hash: string;
    at: number;
    data: CardDigestData;
}

/** Estimated tokens the cloud model was sent and wrote in this chat, since RP Maestro started counting. */
export interface TokenTally {
    turns: number;
    prompt: number;
    completion: number;
    lastPrompt: number;
    lastCompletion: number;
    since: number;
}

export interface SceneState {
    location: string;
    time: string;
    weather: string;
    present_actors: string[];
    physical_scars: string[];
    turns_in_scene: number;
    turns_since_delta: number;
    turns_since_showrunner: number;
}

export interface EntityRelationship {
    target: string;
    attitude: string;
    trust: number;
    tension: number;
}

export interface EntityRecord {
    name: string;
    status: string;
    inventory: string[];
    notes: string;
    relationships?: EntityRelationship[];
}

export interface EntityState {
    inventory: string[];
    items_in_scene: string[];
    characters: Record<string, EntityRecord>;
}

export interface NgramCount {
    phrase: string;
    count: number;
}

export interface SlopState {
    repeated_ngrams: NgramCount[];
    opener_skew: number;
    top_opener: string;
    avg_paragraph_len: number;
    paragraph_variance: number;
    ending_streak: number;
    micro_tropes: string[];
    dynamic_bans: string[];
    craft_nudge: string | null;
}

export interface SnapshotRow {
    chat_id: string;
    seq: number;
    digest: string;
    scene: SceneState;
    entities: EntityState;
    slop_state: SlopState;
    scene_boundary: boolean;
    scribe_model: string | null;
    updated_at: number;
}

export type BeatKind = 'beat' | 'fact' | 'scene_summary';
export type FactVisibility = 'public' | 'scene' | 'private' | 'secret';

/**
 * Bi-temporal beat/fact row.
 * Uses cascaded `seq` (FK ON UPDATE CASCADE) and immutable `invalidated_at_msg_id`
 * so earlier message deletions never cause off-by-one drift.
 */
export interface BeatRow {
    id: number;
    chat_id: string;
    seq: number;
    digest: string;
    kind: BeatKind;
    summary: string;
    evidence_quote: string;
    entities: string[];
    visibility: FactVisibility;
    witnesses: string[];
    invalidated_at_msg_id: number | null;
    created_at: number;
}

export type CastStatus = 'bench' | 'active' | 'retired';

export interface NpcSeed {
    age_hint: string;
    role_hint: string;
    quirk: string;
    voice_tic: string;
}

export interface CastNpcRow {
    chat_id: string;
    npc_id: string;
    name: string;
    status: CastStatus;
    culture: CulturePoolId;
    seed: NpcSeed;
    agenda: string | null;
    surface_mask: string | null;
    hidden_motive: string | null;
    epistemic_blindspot: string | null;
    turns_since_spoke: number;
    introduced_msg_id: number | null;
    introduced_digest: string | null;
}

export interface GoldenTurnRow {
    chat_id: string;
    seq: number;
    digest: string;
    note: string;
    created_at: number;
    preview?: string;
}

export interface ClockItem {
    id: string;
    title: string;
    progress: number;
    max: number;
    stakes: string;
}

export interface PressureFront {
    id: string;
    title: string;
    precondition: string;
    effect: string;
    created_msg_id: number;
    ttl_turns: number;
}

export interface OffscreenEvent {
    msg_id: number;
    summary: string;
    actors: string[];
}

export interface FrontsState {
    clocks: ClockItem[];
    pressures: PressureFront[];
    offscreen_log: OffscreenEvent[];
    npc_psychology?: Record<string, ShowrunnerNpcUpdate>;
    /** The Showrunner's web search for this anchor (run by the web-search extension, if installed). */
    research?: string | null;
}

export interface FrontsRow {
    chat_id: string;
    seq: number;
    digest: string;
    fronts: FrontsState;
    updated_at: number;
}

export interface ScribeBeatInput {
    kind: 'beat' | 'fact';
    summary: string;
    evidence_quote: string;
    entities: string[];
    visibility: FactVisibility;
    witnesses: string[];
}

export interface ScribeOutput {
    scene: {
        location: string;
        time: string;
        weather: string;
        present_actors: string[];
        physical_scars_added: string[];
        physical_scars_resolved: string[];
    };
    inventory_added: string[];
    inventory_removed: string[];
    beats: ScribeBeatInput[];
    used_bench_npc_names: string[];
    speaking_actors: string[];
    scene_boundary: boolean;
    state_changed: boolean;
    micro_tropes: string[];
}

export interface ShowrunnerNpcUpdate {
    name: string;
    agenda: string;
    surface_mask: string;
    hidden_motive: string;
    epistemic_blindspot: string;
}

export interface ShowrunnerOutput {
    scene_summary: string | null;
    clocks: ClockItem[];
    pressures: Array<{
        id: string;
        title: string;
        precondition: string;
        effect: string;
        ttl_turns: number;
    }>;
    npc_updates: ShowrunnerNpcUpdate[];
    offscreen_events: Array<{
        summary: string;
        actors: string[];
    }>;
    /** One web search query for a real-world fact the next reply depends on, else null. */
    research: string | null;
    /** Optional numeric beat/fact IDs the Showrunner flagged as stale or low-value to soft-expire. */
    expire_beat_ids?: number[];
}

export type RouteKind = 'nanogpt' | 'linux' | 'linux-failover';

export interface RouteInfo {
    route: RouteKind;
    reason: string;
    model: string;
    timestamp: number;
}

export interface LocalSamplerConfig {
    min_p: number;
    dry_multiplier: number;
    dry_base: number;
    dry_allowed_length: number;
    dry_penalty_last_n: number;
    xtc_probability: number;
    xtc_threshold: number;
    top_nsigma: number;
    adaptive_target: number;
    soft_logit_bias: number;
}

export interface MaestroRequestMeta {
    route: 'nanogpt' | 'linux';
    chatId: string;
    linuxUrl: string;
    linuxModel: string;
    linuxApiKey: string;
    localSamplers: LocalSamplerConfig;
    dynamicBans: string[];
    staticBans: string[];
    failoverEnabled: boolean;
    refusalCatchEnabled: boolean;
}

export interface MaestroChatStatePayload {
    chatId: string;
    localMode: boolean;
    culturePool: CulturePoolId;
    suppressedBans: string[];
    pendingDirective: PendingDirective | null;
    lastRoute: RouteInfo | null;
    anchorSeq: number | null;
    anchorDigest: string | null;
    working: boolean;
    snapshot: SnapshotRow | null;
    beats: BeatRow[];
    cast: CastNpcRow[];
    goldenTurns: GoldenTurnRow[];
    fronts: FrontsRow | null;
    /** Phrases learned from the user's swipes/edits, minus this chat's suppressed bans. */
    learnedPhrases: string[];
    tokens: TokenTally | null;
    cardDigest: { text: string; at: number } | null;
}

export function createEmptySceneState(): SceneState {
    return {
        location: '',
        time: '',
        weather: '',
        present_actors: [],
        physical_scars: [],
        turns_in_scene: 0,
        turns_since_delta: 0,
        turns_since_showrunner: 0,
    };
}

export function createEmptyEntityState(): EntityState {
    return {
        inventory: [],
        items_in_scene: [],
        characters: {},
    };
}

export function createEmptySlopState(): SlopState {
    return {
        repeated_ngrams: [],
        opener_skew: 0,
        top_opener: '',
        avg_paragraph_len: 0,
        paragraph_variance: 0,
        ending_streak: 0,
        micro_tropes: [],
        dynamic_bans: [],
        craft_nudge: null,
    };
}

export function createEmptyFrontsState(): FrontsState {
    return {
        clocks: [],
        pressures: [],
        offscreen_log: [],
        npc_psychology: {},
    };
}

/**
 * Strict JSON Schema for llama.cpp / OpenAI structured outputs (Async Scribe).
 */
export const SCRIBE_JSON_SCHEMA = {
    name: 'rp_maestro_scribe_delta',
    strict: true,
    schema: {
        type: 'object',
        additionalProperties: false,
        required: [
            'scene',
            'inventory_added',
            'inventory_removed',
            'beats',
            'used_bench_npc_names',
            'speaking_actors',
            'scene_boundary',
            'state_changed',
            'micro_tropes',
        ],
        properties: {
            scene: {
                type: 'object',
                additionalProperties: false,
                required: [
                    'location',
                    'time',
                    'weather',
                    'present_actors',
                    'physical_scars_added',
                    'physical_scars_resolved',
                ],
                properties: {
                    location: { type: 'string' },
                    time: { type: 'string' },
                    weather: { type: 'string' },
                    present_actors: { type: 'array', items: { type: 'string' } },
                    physical_scars_added: { type: 'array', items: { type: 'string' } },
                    physical_scars_resolved: { type: 'array', items: { type: 'string' } },
                },
            },
            inventory_added: { type: 'array', items: { type: 'string' } },
            inventory_removed: { type: 'array', items: { type: 'string' } },
            beats: {
                type: 'array',
                items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['kind', 'summary', 'evidence_quote', 'entities', 'visibility', 'witnesses'],
                    properties: {
                        kind: { type: 'string', enum: ['beat', 'fact'] },
                        summary: { type: 'string' },
                        evidence_quote: { type: 'string' },
                        entities: { type: 'array', items: { type: 'string' } },
                        visibility: { type: 'string', enum: ['public', 'scene', 'private', 'secret'] },
                        witnesses: { type: 'array', items: { type: 'string' } },
                    },
                },
            },
            used_bench_npc_names: { type: 'array', items: { type: 'string' } },
            speaking_actors: { type: 'array', items: { type: 'string' } },
            scene_boundary: { type: 'boolean' },
            state_changed: { type: 'boolean' },
            micro_tropes: { type: 'array', items: { type: 'string' } },
        },
    },
} as const;

/**
 * Strict JSON Schema for the Slow-Loop Showrunner pass.
 */
export const SHOWRUNNER_JSON_SCHEMA = {
    name: 'rp_maestro_showrunner_update',
    strict: true,
    schema: {
        type: 'object',
        additionalProperties: false,
        required: ['scene_summary', 'clocks', 'pressures', 'npc_updates', 'offscreen_events'],
        properties: {
            scene_summary: { type: ['string', 'null'] },
            clocks: {
                type: 'array',
                items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['id', 'title', 'progress', 'max', 'stakes'],
                    properties: {
                        id: { type: 'string' },
                        title: { type: 'string' },
                        progress: { type: 'integer', minimum: 0 },
                        max: { type: 'integer', minimum: 1 },
                        stakes: { type: 'string' },
                    },
                },
            },
            pressures: {
                type: 'array',
                items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['id', 'title', 'precondition', 'effect', 'ttl_turns'],
                    properties: {
                        id: { type: 'string' },
                        title: { type: 'string' },
                        precondition: { type: 'string' },
                        effect: { type: 'string' },
                        ttl_turns: { type: 'integer', minimum: 1, maximum: 30 },
                    },
                },
            },
            npc_updates: {
                type: 'array',
                items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['name', 'agenda', 'surface_mask', 'hidden_motive', 'epistemic_blindspot'],
                    properties: {
                        name: { type: 'string' },
                        agenda: { type: 'string' },
                        surface_mask: { type: 'string' },
                        hidden_motive: { type: 'string' },
                        epistemic_blindspot: { type: 'string' },
                    },
                },
            },
            offscreen_events: {
                type: 'array',
                items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['summary', 'actors'],
                    properties: {
                        summary: { type: 'string' },
                        actors: { type: 'array', items: { type: 'string' } },
                    },
                },
            },
            expire_beat_ids: {
                type: 'array',
                items: { type: 'integer' },
            },
        },
    },
} as const;

export type NextBeatStyle = 'stakes' | 'crossroads' | 'character' | 'twist';

export interface NextBeatSuggestion {
    title: string;
    emoji: string;
    beat: string;
    directive: string;
}
