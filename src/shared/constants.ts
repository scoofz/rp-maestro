import type { CulturePoolId, MaestroSettings } from './types.ts';

export const EXT_ID = 'rp-maestro' as const;
export const ADAPTER_KIND = 'rp-maestro' as const;
export const ADAPTER_DISPLAY_NAME = 'RP Maestro (NanoGPT + Linux Fallback)' as const;

export const NANOGPT_SUBSCRIPTION_URL = 'https://api.nano-gpt.com/api/subscription/v1' as const;
export const DEFAULT_LINUX_URL = 'http://127.0.0.1:8081/v1' as const;

export const STATE_UPDATE_FIELD = 'rp-maestro.state' as const;

export const TABLES = {
    snapshots: 'x_rp_maestro_snapshots',
    beats: 'x_rp_maestro_beats',
    beatsFts: 'x_rp_maestro_beats_fts',
    cast: 'x_rp_maestro_cast',
    goldenTurns: 'x_rp_maestro_golden_turns',
    fronts: 'x_rp_maestro_fronts',
    generated: 'x_rp_maestro_generated',
    phraseStats: 'x_rp_maestro_phrase_stats',
} as const;

export const ROUTES = {
    status: '/status',
    chatState: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/state`,
    localMode: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/local-mode`,
    snapshot: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/snapshot`,
    scribeRun: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/scribe`,
    showrunnerRun: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/showrunner`,
    catchupRun: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/catchup`,
    cardDigest: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/card-digest`,
    castReroll: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/cast/reroll`,
    castUpdate: (chatId: string, npcId: string) =>
        `/chats/${encodeURIComponent(chatId)}/cast/${encodeURIComponent(npcId)}`,
    castCulture: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/cast/culture`,
    beatInvalidate: (chatId: string, beatId: number) =>
        `/chats/${encodeURIComponent(chatId)}/beats/${beatId}/invalidate`,
    beatDelete: (chatId: string, beatId: number) =>
        `/chats/${encodeURIComponent(chatId)}/beats/${beatId}`,
    tidyMemory: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/memory/tidy`,
    goldenToggle: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/golden`,
    frontsUpdate: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/fronts`,
    slopBans: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/slop/bans`,
    directive: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/directive`,
    nextBeats: (chatId: string) => `/chats/${encodeURIComponent(chatId)}/next-beats`,
} as const;

export const CULTURE_LABELS: Record<CulturePoolId, string> = {
    en_modern: 'English (Modern)',
    fr_modern: 'Français contemporain',
    fr_historical: 'Français historique',
    european_noir: 'Noir européen',
    fantasy_grounded: 'Fantasy réaliste',
    scifi_grounded: 'Sci-Fi réaliste',
};

export const SETTING_KEYS = [
    'uiLanguage',
    'linuxUrl',
    'linuxModel',
    'linuxApiKey',
    'macFallbackUrl',
    'macFallbackModel',
    'autoFailover',
    'refusalCatch',
    'scribeUseDirectLinux',
    'scribeProfile',
    'showrunnerProfile',
    'contextBudgetTokens',
    'showrunnerIntervalTurns',
    'stagnationThresholdTurns',
    'culturePool',
    'enableRouting',
    'enableScribe',
    'enablePresenceBlock',
    'enableCastingOracle',
    'enableSlopAuditor',
    'enableShowrunner',
    'enableResearch',
    'enableHistoryTrim',
    'enableHistoryScrub',
    'enableSwipeLearning',
    'localMinP',
    'localDryMultiplier',
    'localDryBase',
    'localDryAllowedLength',
    'localXtcProbability',
    'localXtcThreshold',
    'localTopNSigma',
    'localAdaptiveTarget',
    'localSoftLogitBias',
] as const;

export const DEFAULT_SETTINGS: Readonly<MaestroSettings> = {
    uiLanguage: 'auto',
    linuxUrl: DEFAULT_LINUX_URL,
    linuxModel: '',
    linuxApiKey: '',
    macFallbackUrl: '',
    macFallbackModel: '',
    autoFailover: true,
    refusalCatch: true,
    scribeUseDirectLinux: true,
    scribeProfile: '',
    showrunnerProfile: '',
    contextBudgetTokens: 20000,
    showrunnerIntervalTurns: 8,
    stagnationThresholdTurns: 6,
    culturePool: 'en_modern',
    enableRouting: true,
    enableScribe: true,
    enablePresenceBlock: true,
    enableCastingOracle: true,
    enableSlopAuditor: true,
    enableShowrunner: true,
    enableResearch: true,
    enableHistoryTrim: true,
    enableHistoryScrub: true,
    enableSwipeLearning: true,
    localMinP: 0.06,
    localDryMultiplier: 0.8,
    localDryBase: 1.75,
    localDryAllowedLength: 2,
    localXtcProbability: 0.45,
    localXtcThreshold: 0.12,
    localTopNSigma: 1.5,
    localAdaptiveTarget: 0,
    localSoftLogitBias: -2.2,
};

export const DRY_PENALTY_LAST_N = 1536;
export const REFUSAL_BUFFER_VISIBLE_CHARS = 140;
export const REFUSAL_BUFFER_MAX_BYTES = 24 * 1024;
export const CAST_BENCH_SIZE = 5;
export const MAX_GOLDEN_TURNS = 3;
export const MIN_VERBATIM_TURNS = 10;
export const HISTORY_TRIM_STRIDE = 4;
