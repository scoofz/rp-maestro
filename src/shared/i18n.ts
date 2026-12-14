export type UiLang = 'en' | 'fr';
export type UiLanguageSetting = 'auto' | 'en' | 'fr';

const EN = {
    // Window & tabs
    'win.label': 'GM Screen — RP Maestro',
    'win.tabsAria': 'RP Maestro tabs',
    'win.tab.scene': 'Scene & World',
    'win.tab.cast': 'Cast & Oracle',
    'win.tab.memory': 'Memory & Clocks',
    'win.tab.slop': 'Anti-Slop Radar',
    'win.empty.noChat': 'Open a conversation to view the GM Screen.',
    'win.empty.loading': 'Loading GM Screen…',
    'win.empty.error': 'Could not load RP Maestro state: {error}',

    // Header & routes
    'route.failover.label': 'Linux Failover',
    'route.failover.defaultReason': 'automatic failover',
    'route.linux.label': 'Linux (Local)',
    'route.linux.defaultReason': 'local scene',
    'route.linux.defaultDetail': 'Routed to local Linux llama-server',
    'route.nanogpt.label': 'NanoGPT',
    'route.nanogpt.defaultReason': 'cloud',
    'route.auto.label': 'NanoGPT (Auto)',
    'route.auto.detail': 'Waiting for generation',
    'header.anchor': 'Turn #{seq}',
    'header.noAnchor': 'No turn analyzed yet',
    'header.working': 'Working',
    'header.tokens': '≈{last} / turn · {total} total',
    'header.tokensTitle': 'Estimated cloud tokens (characters ÷ 4). Last turn: {prompt} sent + {completion} written. This chat: {total} over {turns} replies, swipes included, since {since}. Local mode is not counted.',
    'header.scribeBtn': 'Scribe',
    'header.scribeTitle': 'Re-run Scribe on the latest turn',
    'header.showrunnerBtn': 'Showrunner',
    'header.showrunnerTitle': 'Run a Showrunner pass now',

    // Pending directive banner
    'directive.label': 'Next-turn directive',
    'directive.clear': 'Clear pending directive',
    'directive.cleared': 'Pending directive cleared.',

    // Actions (keep <= 40 chars!)
    'action.localOff': 'Cloud Mode (NanoGPT)',
    'action.localOn': 'Local Scene (Linux)',
    'action.goldenToggle': '⭐ Pin Golden Turn',
    'action.scribeRerun': '↻ Re-run Scribe',
    'badge.golden': '⭐ Style Anchor',
    'badge.goldenTitle': 'Message pinned as an RP Maestro style anchor',

    // Toasts
    'toast.localOn': 'Scene switched to Local mode (Linux).',
    'toast.localOff': 'Scene switched to Cloud mode (NanoGPT).',
    'toast.localErr': 'Could not switch local mode: {error}',
    'toast.goldenPinned': 'Turn pinned as Style Anchor (Golden Turn).',
    'toast.goldenUnpinned': 'Style Anchor removed.',
    'toast.goldenErr': 'Golden Turn toggle failed: {error}',
    'toast.scribeQueued': 'Scribe queued.',
    'toast.scribeQueuedTurn': 'Scribe re-run queued for turn #{seq}.',
    'toast.scribeErr': 'Could not run Scribe: {error}',
    'toast.showrunnerQueued': 'Showrunner queued.',
    'toast.cardQueued': 'Card analysis queued.',
    'toast.sceneSaved': 'Scene saved.',
    'toast.npcSaved': 'NPC card saved.',
    'toast.npcRetired': 'NPC retired from active cast.',
    'toast.npcActivated': 'NPC reactivated.',
    'toast.benchRerolled': 'Ready Bench re-rolled.',
    'toast.cultureChanged': 'Culture pool: {culture}.',
    'toast.clockAdded': 'Clock "{title}" added.',
    'toast.clockDeleted': 'Clock deleted.',
    'toast.pressureAdded': 'Front "{title}" added.',
    'toast.pressureDeleted': 'Pressure front removed.',
    'toast.beatInvalidated': 'Beat invalidated.',
    'toast.beatRestored': 'Beat restored.',
    'toast.beatDeleted': 'Beat deleted.',
    'toast.banRemoved': 'Soft-ban lifted: "{phrase}".',
    'toast.banRestored': 'Soft-ban re-enabled: "{phrase}".',
    'toast.banAdded': 'Soft-ban added: "{phrase}".',
    'toast.directiveArmed': 'Director cue armed for next turn.',
    'toast.spotlightArmed': 'Spotlight armed for {name} (next turn).',
    'toast.directiveErr': 'Could not set directive: {error}',

    // Mutation labels
    'mut.scribe': 'Scribe',
    'mut.showrunner': 'Showrunner',
    'mut.cardDigest': 'Card analysis',
    'mut.localMode': 'Local mode',
    'mut.reroll': 'Casting Oracle re-roll',
    'mut.culture': 'Culture pool',
    'mut.npcRetire': 'Retire NPC',
    'mut.npcActivate': 'Reactivate NPC',
    'mut.npcUpdate': 'Update NPC',
    'mut.npcSpotlight': 'Spotlight',
    'mut.clearDirective': 'Clear directive',
    'mut.sceneSave': 'Save scene',
    'mut.clock': 'Clock',
    'mut.clockAdd': 'Add clock',
    'mut.clockDelete': 'Delete clock',
    'mut.pressureAdd': 'Add front',
    'mut.pressureDelete': 'Delete front',
    'mut.beatInvalidate': 'Invalidate beat',
    'mut.beatRestore': 'Restore beat',
    'mut.beatDelete': 'Delete beat',
    'mut.goldenRemove': 'Remove Golden Turn',
    'mut.softBan': 'Soft-ban',

    // Scene tab
    'scene.switchCloud': 'Switch to Cloud',
    'scene.forceLocal': 'Force Local',
    'scene.locationLabel': 'Current location',
    'scene.locationPlaceholder': 'e.g. Harbor Tavern, back room',
    'scene.timeLabel': 'Time / Moment',
    'scene.timePlaceholder': 'e.g. Tuesday night, 10:15 PM',
    'scene.weatherLabel': 'Weather / Atmosphere',
    'scene.weatherPlaceholder': 'e.g. Light rain, dim lamps',
    'scene.actorsLabel': 'Present actors (comma-separated)',
    'scene.actorsPlaceholder': 'e.g. Claire, Inspector Moreau',
    'scene.scarsLabel': 'Persistent physical scars & states (1 per line)',
    'scene.scarsPlaceholder': 'e.g. Cut on left forearm\nSoaked coat',
    'scene.saveBtn': 'Save scene',
    'scene.statTurns': 'Scene turns',
    'scene.statNoDelta': 'No delta',
    'scene.statShowrunner': 'Since Showrunner',
    'scene.statScribe': 'Scribe',
    'scene.inventoryTitle': 'Inventory & Scene Items',
    'scene.inventoryLabel': 'Inventory:',
    'scene.itemsLabel': 'In scene:',
    'scene.cardTitle': 'Card digest',
    'scene.cardEmpty': 'Not analysed yet: the local model sorts the card and your persona when the chat starts (Showrunner on).',
    'scene.cardBtn': 'Re-analyse',
    'scene.cardAt': 'Sorted {date}. The narrator receives this before the history.',

    // Cast tab
    'cast.activeTitle': 'Active NPCs ({count})',
    'cast.activeEmpty':
        'No active NPCs yet. Present scene actors and used Ready Bench names are enrolled automatically.',
    'cast.spotlightDue': 'Spotlight due',
    'cast.turnsSilent': '{count}t quiet',
    'cast.turnsSilentTitle': 'Turns since last spoke',
    'cast.spotlightBtn': 'Spotlight',
    'cast.spotlightTitle': 'Arm Spotlight for this NPC on the next turn',
    'cast.retireTitle': 'Retire this NPC from active cast',
    'cast.npcFallbackRole': 'NPC',
    'cast.agendaLabel': 'Active agenda',
    'cast.agendaPlaceholder': 'Immediate NPC objective',
    'cast.maskLabel': 'Surface mask',
    'cast.maskPlaceholder': 'Outward demeanor',
    'cast.motiveLabel': 'Hidden motive',
    'cast.motivePlaceholder': 'Underlying subtext',
    'cast.blindspotLabel': 'Epistemic blind spot (what they do not know)',
    'cast.blindspotPlaceholder': 'Information outside their knowledge',
    'cast.saveNpcBtn': 'Save NPC',
    'cast.benchTitle': 'Ready Bench (Casting Oracle)',
    'cast.cultureAria': 'Casting Oracle culture pool',
    'cast.rerollBtn': 'Re-roll',
    'cast.rerollTitle': 'Roll fresh cliché-free NPC seeds',
    'cast.benchEmpty': 'Bench is empty — click Re-roll to generate 3 seeds.',
    'cast.roleLabel': 'Role:',
    'cast.quirkLabel': 'Quirk:',
    'cast.voiceLabel': 'Voice:',
    'cast.retiredSummary': 'Retired NPCs ({count})',
    'cast.reactivateTitle': 'Reactivate',

    // Memory & Clocks tab
    'memory.clocksTitle': 'Consequence Clocks ({count})',
    'memory.clocksEmpty': 'No active clocks.',
    'memory.research': 'Showrunner web research for the next reply: {query}',
    'memory.clockStepDown': 'Decrease by one segment',
    'memory.clockStepUp': 'Advance by one segment',
    'memory.clockDelete': 'Delete clock',
    'memory.clockTitlePlaceholder': 'New clock (e.g. Watch investigation)',
    'memory.clockMaxTitle': 'Max segments',
    'memory.clockStakesPlaceholder': 'Stakes when filled',
    'memory.addBtn': 'Add',
    'memory.pressuresTitle': 'Conditional Pressures / Fronts ({count})',
    'memory.pressuresEmpty': 'No active conditional pressures.',
    'memory.ttlBadge': 'TTL {turns}t',
    'memory.pressureDelete': 'Remove front',
    'memory.ifLabel': 'If:',
    'memory.thenLabel': 'Then:',
    'memory.pressureTitlePlaceholder': 'Front title',
    'memory.pressureTtlTitle': 'Time to live (turns)',
    'memory.pressurePrecondPlaceholder': 'Precondition (If...)',
    'memory.pressureEffectPlaceholder': 'Effect (Then...)',
    'memory.addFrontBtn': 'Front',
    'memory.offscreenSummary': 'Offscreen log ({count})',
    'memory.offscreenWorld': 'World',
    'memory.beatsTitle': 'Bi-temporal Beats & Facts ({count})',
    'memory.beatsEmpty': 'No beats recorded on this branch.',
    'memory.beatInvalidated': 'Invalidated',
    'memory.beatInvalidateBtn': 'Invalidate',
    'memory.beatInvalidateTitle': 'Mark as obsolete (bi-temporal)',
    'memory.beatRestoreBtn': 'Restore',
    'memory.beatRestoreTitle': 'Restore invalidated beat',
    'memory.beatDeleteTitle': 'Delete permanently',
    'memory.entitiesLabel': 'Entities: {list}',
    'memory.witnessesLabel': 'Witnesses: {list}',
    'memory.goldenTitle': 'Pinned Golden Turns ({count} / 3)',
    'memory.goldenEmpty':
        'Pin up to 3 assistant replies from the message menu ("⭐ Pin Golden Turn").',
    'memory.goldenJumpTitle': 'Jump to message #{seq}',
    'memory.goldenTurnLabel': 'Turn #{seq}',
    'memory.goldenRemoveBtn': 'Remove',
    'memory.goldenDefaultPreview': 'Active style anchor',

    // Beat kinds & visibility
    'beat.kind.beat': 'Beat',
    'beat.kind.fact': 'Fact',
    'beat.kind.scene_summary': 'Summary',
    'beat.vis.public': 'Public',
    'beat.vis.scene': 'Scene',
    'beat.vis.private': 'Private',
    'beat.vis.secret': 'Secret',

    // Slop tab
    'slop.openerSkew': 'Opener skew',
    'slop.endingStreak': 'Theatrical endings',
    'slop.consecutive': 'in a row',
    'slop.avgParagraph': 'Avg. paragraph',
    'slop.wordsUnit': '{count} w.',
    'slop.variance': 'var. {count}',
    'slop.nudgeTitle': 'Active Craft Nudge',
    'slop.nudgeHealthy': 'Healthy cadence — no style nudge injected.',
    'slop.ngramsTitle': 'Repeated n-grams ({count})',
    'slop.ngramsEmpty': 'No notable repetitions across recent turns.',
    'slop.tropesTitle': 'Scribe-flagged micro-tropes',
    'slop.bansTitle': 'Active dynamic soft-bans ({count})',
    'slop.bansEmpty': 'No active dynamic soft-bans.',
    'slop.banRemoveTitle': 'Lift this soft-ban',
    'slop.banPlaceholder': 'Add a word or tic to dampen (Linux logit_bias)…',
    'slop.banAddBtn': 'Add',
    'slop.suppressedLabel': 'Manually lifted:',
    'slop.banRestoreTitle': 'Re-enable this soft-ban',

    // Culture labels
    'culture.en_modern': 'English (Modern)',
    'culture.fr_modern': 'French (Modern)',
    'culture.fr_historical': 'French (Historical)',
    'culture.european_noir': 'European Noir',
    'culture.fantasy_grounded': 'Grounded Fantasy',
    'culture.scifi_grounded': 'Grounded Sci-Fi',

    // Settings
    'set.group.interface': 'Interface & Language',
    'set.uiLanguage.label': 'Interface language',
    'set.uiLanguage.auto': 'Auto (browser)',
    'set.uiLanguage.en': 'English',
    'set.uiLanguage.fr': 'Français',
    'set.uiLanguage.hint':
        'Controls the GM Screen, Settings, and toasts. Prompt language still adapts automatically to each chat.',

    'set.group.routing': 'NanoGPT / Linux VM Routing',
    'set.linuxUrl.label': 'Linux server URL (llama-server)',
    'set.linuxUrl.placeholder': 'http://127.0.0.1:8081/v1',
    'set.linuxUrl.hint':
        'OpenAI-compatible endpoint for your local llama-server. Your NanoGPT key stays in Sigma’s native "RP Maestro" connection profile.',
    'set.linuxModel.label': 'Local Linux model (optional)',
    'set.linuxModel.placeholder': 'Blank = active model loaded by llama-server',
    'set.linuxModel.hint':
        'Leave empty to use whatever model is currently loaded on llama-server.',
    'set.macFallbackUrl.label': 'Mac fallback URL (llama-server or Ollama, optional)',
    'set.macFallbackUrl.placeholder': 'http://127.0.0.1:8082/v1',
    'set.macFallbackUrl.hint':
        'Scribe & Showrunner switch here for 10 min when the Linux server is unreachable or too slow (no first token within 40s). Blank = disabled.',
    'set.status.title': 'Status',
    'set.status.check': 'Check again',
    'set.status.linux': 'Linux server',
    'set.status.mac': 'Mac fallback',
    'set.status.web': 'Web search',
    'set.status.off': 'not set',
    'set.status.paused': 'paused, too slow',
    'set.status.webMissing': 'Web Search extension not switched on',
    'set.macFallbackModel.label': 'Mac fallback model (optional)',
    'set.macFallbackModel.placeholder': 'e.g. qwen3.5:4b',
    'set.macFallbackModel.hint':
        'Model name on the Mac server (required for Ollama). Thinking is turned off. Blank = same as the Linux model.',
    'set.autoFailover.label': 'Auto-Failover to Linux',
    'set.autoFailover.hint':
        'Automatically fails over to Linux llama-server on NanoGPT HTTP 429/5xx, timeout, or network failure.',
    'set.refusalCatch.label': 'Early Refusal Catcher',
    'set.refusalCatch.hint':
        'Buffers early visible characters (after <think>) and silently fails over to Linux if a refusal is detected.',

    'set.group.scribe': 'Scribe, Showrunner & Context Budget',
    'set.scribeDirect.label': 'Direct Linux Scribe (local llama-server)',
    'set.scribeDirect.hint':
        'Calls llama-server directly with structured JSON output & no-think kwargs. Disable to use a dedicated Sigma connection profile.',
    'set.scribeProfile.label': 'Scribe connection profile (fallback / non-direct)',
    'set.showrunnerProfile.label': 'Showrunner connection profile (slow loop)',
    'set.profileDefault': 'Active chat connection',
    'set.profileGone':
        'The selected connection was deleted: the active chat connection will be used instead.',
    'set.showrunnerProfile.hint':
        'A frontier reasoning model (e.g. NanoGPT) works great: ~1 call every N turns.',
    'set.budget.label': 'Target context budget:',
    'set.budget.unit': '{k}k tokens',
    'set.budget.hint':
        'Tip: set your Sigma preset context budget higher (≥ 32k) so RP Maestro’s strided trim preserves KV prefix caching.',
    'set.showrunnerInterval.label': 'Showrunner interval (turns)',
    'set.showrunnerInterval.hint': 'Periodic trigger cadence',
    'set.stagnation.label': 'Stagnation threshold (turns)',
    'set.stagnation.hint': 'Turns without physical scene change',
    'set.culturePool.label': 'Default culture pool (Casting Oracle)',

    'set.group.samplers': 'Linux Samplers (llama-server)',
    'set.samplers.hint':
        'Applied only to turns routed to Linux (strictly stripped on NanoGPT requests).',
    'set.adaptive.hint': '0 = disabled',
    'set.logitBias.hint': 'e.g. -2.2',

    'set.group.modules': 'Toggleable Modules',
    'set.mod.routing.label': 'Hybrid Routing & Failover',
    'set.mod.routing.hint': 'Enables NanoGPT ↔ Linux routing inside the RP Maestro adapter.',
    'set.mod.scribe.label': 'Async Scribe',
    'set.mod.scribe.hint':
        'Automatically extracts scene state, beats, and inventory after each assistant reply.',
    'set.mod.presence.label': 'Presence / Epistemic Block',
    'set.mod.presence.hint':
        'Disable if you use Presence Ledger (presence-ledger) to avoid duplicate location and present-actor headers.',
    'set.mod.oracle.label': 'Casting Oracle (Ready Bench)',
    'set.mod.oracle.hint':
        'Maintains 3 culturally grounded, cliché-free NPC seeds ready to promote.',
    'set.mod.slop.label': 'Anti-Slop & Cadence Radar',
    'set.mod.slop.hint':
        'Tracks repeated n-grams, opener skew, contrast loops, and theatrical endings (presence-ledger safe).',
    'set.mod.showrunner.label': 'Showrunner, Clocks & Fronts',
    'set.mod.showrunner.hint':
        'Updates consequence clocks, conditional fronts, and versioned NPC agendas/subtext.',
    'set.mod.research.label': 'Showrunner web research',
    'set.mod.research.hint':
        'The Showrunner may ask for ONE web search when the next reply hinges on a real-world fact (place, period, technique). Needs the Web Search extension switched on.',
    'set.mod.trim.label': 'Strided History Trimming',
    'set.mod.trim.hint':
        'Trims oldest turns in 4-turn strides to fit the budget while maximizing KV prefix cache hits.',
    'set.mod.scrub.label': 'History De-Slop',
    'set.mod.scrub.hint':
        'Removes cliché narration from past assistant replies in the prompt copy only (stored messages untouched), so the narrator stops imitating its own slop. Dialogue and your messages are never touched.',
    'set.mod.learn.label': 'Learn From Swipes & Edits',
    'set.mod.learn.hint':
        'Phrases that keep appearing in swipes you reject or text you edit out (but not in what you keep) are learned and de-slopped from history.',
    'slop.learnedTitle': 'Learned from your swipes & edits ({count})',
    'slop.learnedEmpty': 'Nothing learned yet: keep swiping and editing, phrases appear after 3 rejections.',
} as const;

export type I18nKey = keyof typeof EN;

const FR: Record<I18nKey, string> = {
    // Window & tabs
    'win.label': 'Écran du MJ — RP Maestro',
    'win.tabsAria': 'Onglets RP Maestro',
    'win.tab.scene': 'Scène & Monde',
    'win.tab.cast': 'Cast & Oracle',
    'win.tab.memory': 'Mémoire & Horloges',
    'win.tab.slop': 'Radar Anti-Slop',
    'win.empty.noChat': 'Ouvrez une conversation pour afficher l’Écran du MJ.',
    'win.empty.loading': 'Chargement de l’Écran du MJ…',
    'win.empty.error': 'Impossible de lire l’état RP Maestro : {error}',

    // Header & routes
    'route.failover.label': 'Failover Linux',
    'route.failover.defaultReason': 'repli automatique',
    'route.linux.label': 'Linux (Local)',
    'route.linux.defaultReason': 'scène locale',
    'route.linux.defaultDetail': 'Routé vers la VM Linux locale',
    'route.nanogpt.label': 'NanoGPT',
    'route.nanogpt.defaultReason': 'cloud',
    'route.auto.label': 'NanoGPT (Auto)',
    'route.auto.detail': 'En attente de génération',
    'header.anchor': 'Tour #{seq}',
    'header.noAnchor': 'Aucun tour analysé',
    'header.working': 'En cours',
    'header.tokens': '≈{last} / tour · {total} au total',
    'header.tokensTitle': 'Tokens cloud estimés (caractères ÷ 4). Dernier tour : {prompt} envoyés + {completion} écrits. Ce chat : {total} sur {turns} réponses, swipes compris, depuis le {since}. Le mode local n\'est pas compté.',
    'header.scribeBtn': 'Scribe',
    'header.scribeTitle': 'Relancer le Scribe sur le dernier tour',
    'header.showrunnerBtn': 'Showrunner',
    'header.showrunnerTitle': 'Déclencher une passe Showrunner maintenant',

    // Pending directive banner
    'directive.label': 'Directive prochain tour',
    'directive.clear': 'Effacer la directive en attente',
    'directive.cleared': 'Directive effacée.',

    // Actions (keep <= 40 chars!)
    'action.localOff': 'Mode Cloud (NanoGPT)',
    'action.localOn': 'Scène Locale (Linux)',
    'action.goldenToggle': '⭐ Épingler Golden Turn',
    'action.scribeRerun': '↻ Relancer Scribe',
    'badge.golden': '⭐ Ancre de style',
    'badge.goldenTitle': 'Tour épinglé comme ancre de style RP Maestro',

    // Toasts
    'toast.localOn': 'Scène basculée en mode Local (Linux).',
    'toast.localOff': 'Scène basculée en mode Cloud (NanoGPT).',
    'toast.localErr': 'Impossible de changer le mode local : {error}',
    'toast.goldenPinned': 'Tour épinglé comme Ancre de style (Golden Turn).',
    'toast.goldenUnpinned': 'Ancre de style retirée.',
    'toast.goldenErr': 'Échec de l’épinglage Golden Turn : {error}',
    'toast.scribeQueued': 'Scribe lancé.',
    'toast.scribeQueuedTurn': 'Scribe relancé pour le tour #{seq}.',
    'toast.scribeErr': 'Impossible de relancer le Scribe : {error}',
    'toast.showrunnerQueued': 'Showrunner lancé.',
    'toast.cardQueued': 'Analyse de la fiche lancée.',
    'toast.sceneSaved': 'Scène enregistrée.',
    'toast.npcSaved': 'Fiche PNJ enregistrée.',
    'toast.npcRetired': 'PNJ retiré du cast actif.',
    'toast.npcActivated': 'PNJ réactivé.',
    'toast.benchRerolled': 'Banc de réserve renouvelé.',
    'toast.cultureChanged': 'Pool culturel : {culture}.',
    'toast.clockAdded': 'Horloge « {title} » ajoutée.',
    'toast.clockDeleted': 'Horloge supprimée.',
    'toast.pressureAdded': 'Front « {title} » ajouté.',
    'toast.pressureDeleted': 'Pression retirée.',
    'toast.beatInvalidated': 'Beat invalidé.',
    'toast.beatRestored': 'Beat restauré.',
    'toast.beatDeleted': 'Beat supprimé.',
    'toast.banRemoved': 'Soft-ban levé : « {phrase} ».',
    'toast.banRestored': 'Soft-ban réactivé : « {phrase} ».',
    'toast.banAdded': 'Soft-ban ajouté : « {phrase} ».',
    'toast.directiveArmed': 'Directive armée pour le prochain tour.',
    'toast.spotlightArmed': 'Spotlight armé pour {name} (prochain tour).',
    'toast.directiveErr': 'Impossible de définir la directive : {error}',

    // Mutation labels
    'mut.scribe': 'Scribe',
    'mut.showrunner': 'Showrunner',
    'mut.cardDigest': 'Analyse de la fiche',
    'mut.localMode': 'Mode local',
    'mut.reroll': 'Re-roll Casting Oracle',
    'mut.culture': 'Pool culturel',
    'mut.npcRetire': 'Retrait PNJ',
    'mut.npcActivate': 'Réactivation PNJ',
    'mut.npcUpdate': 'Mise à jour PNJ',
    'mut.npcSpotlight': 'Spotlight',
    'mut.clearDirective': 'Effacement directive',
    'mut.sceneSave': 'Enregistrement scène',
    'mut.clock': 'Horloge',
    'mut.clockAdd': 'Ajout horloge',
    'mut.clockDelete': 'Suppression horloge',
    'mut.pressureAdd': 'Ajout pression',
    'mut.pressureDelete': 'Suppression front',
    'mut.beatInvalidate': 'Invalidation beat',
    'mut.beatRestore': 'Restauration beat',
    'mut.beatDelete': 'Suppression beat',
    'mut.goldenRemove': 'Retrait Golden Turn',
    'mut.softBan': 'Soft-ban',

    // Scene tab
    'scene.switchCloud': 'Passer Cloud',
    'scene.forceLocal': 'Forcer Local',
    'scene.locationLabel': 'Lieu actuel',
    'scene.locationPlaceholder': 'Ex. Taverne du Vieux Port, arrière-salle',
    'scene.timeLabel': 'Temps / Moment',
    'scene.timePlaceholder': 'Ex. Mardi soir, 22h15',
    'scene.weatherLabel': 'Météo / Ambiance',
    'scene.weatherPlaceholder': 'Ex. Pluie fine, lampes basses',
    'scene.actorsLabel': 'Acteurs présents (séparés par des virgules)',
    'scene.actorsPlaceholder': 'Ex. Camille, Inspecteur Moreau',
    'scene.scarsLabel': 'Cicatrices & états physiques persistants (1 par ligne)',
    'scene.scarsPlaceholder': 'Ex. Entaille à l’avant-bras gauche\nManteau trempé',
    'scene.saveBtn': 'Enregistrer la scène',
    'scene.statTurns': 'Tours scène',
    'scene.statNoDelta': 'Sans delta',
    'scene.statShowrunner': 'Depuis Showrunner',
    'scene.statScribe': 'Scribe',
    'scene.inventoryTitle': 'Inventaire & Objets en scène',
    'scene.inventoryLabel': 'Inventaire :',
    'scene.itemsLabel': 'En scène :',
    'scene.cardTitle': 'Fiche analysée',
    'scene.cardEmpty': "Pas encore analysée : le modèle local trie la fiche et ton persona au début du chat (Showrunner activé).",
    'scene.cardBtn': 'Réanalyser',
    'scene.cardAt': 'Triée le {date}. Le narrateur la reçoit avant l’historique.',

    // Cast tab
    'cast.activeTitle': 'PNJ actifs ({count})',
    'cast.activeEmpty':
        'Aucun PNJ actif pour l’instant. Les acteurs en scène et noms du Banc de Réserve sont promus automatiquement.',
    'cast.spotlightDue': 'Spotlight dû',
    'cast.turnsSilent': '{count}t silence',
    'cast.turnsSilentTitle': 'Tours depuis la dernière prise de parole',
    'cast.spotlightBtn': 'Spotlight',
    'cast.spotlightTitle': 'Armer un Spotlight sur ce PNJ pour le prochain tour',
    'cast.retireTitle': 'Retirer ce PNJ du cast actif',
    'cast.npcFallbackRole': 'PNJ',
    'cast.agendaLabel': 'Agenda actif',
    'cast.agendaPlaceholder': 'Objectif immédiat du PNJ',
    'cast.maskLabel': 'Masque de surface',
    'cast.maskPlaceholder': 'Attitude affichée',
    'cast.motiveLabel': 'Mobile caché',
    'cast.motivePlaceholder': 'Sous-texte réel',
    'cast.blindspotLabel': 'Angle mort épistémique (ce qu’il ignore)',
    'cast.blindspotPlaceholder': 'Information hors de sa portée',
    'cast.saveNpcBtn': 'Enregistrer PNJ',
    'cast.benchTitle': 'Banc de Réserve (Casting Oracle)',
    'cast.cultureAria': 'Pool culturel du Casting Oracle',
    'cast.rerollBtn': 'Re-roll',
    'cast.rerollTitle': 'Tirer de nouveaux PNJ sans clichés',
    'cast.benchEmpty': 'Banc vide — cliquez sur Re-roll pour générer 3 profils.',
    'cast.roleLabel': 'Rôle :',
    'cast.quirkLabel': 'Trait :',
    'cast.voiceLabel': 'Voix :',
    'cast.retiredSummary': 'PNJ retirés ({count})',
    'cast.reactivateTitle': 'Réactiver',

    // Memory & Clocks tab
    'memory.clocksTitle': 'Horloges de Conséquences ({count})',
    'memory.clocksEmpty': 'Aucune horloge active.',
    'memory.research': 'Recherche web du Showrunner pour la prochaine réponse : {query}',
    'memory.clockStepDown': 'Reculer d’un segment',
    'memory.clockStepUp': 'Avancer d’un segment',
    'memory.clockDelete': 'Supprimer l’horloge',
    'memory.clockTitlePlaceholder': 'Nouvelle horloge (ex. Enquête de la garde)',
    'memory.clockMaxTitle': 'Segments max',
    'memory.clockStakesPlaceholder': 'Enjeu si remplie',
    'memory.addBtn': 'Ajouter',
    'memory.pressuresTitle': 'Pressions conditionnelles / Fronts ({count})',
    'memory.pressuresEmpty': 'Aucune pression conditionnelle active.',
    'memory.ttlBadge': 'TTL {turns}t',
    'memory.pressureDelete': 'Retirer ce front',
    'memory.ifLabel': 'Si :',
    'memory.thenLabel': 'Alors :',
    'memory.pressureTitlePlaceholder': 'Titre du front',
    'memory.pressureTtlTitle': 'Durée de vie (tours)',
    'memory.pressurePrecondPlaceholder': 'Condition (Si...)',
    'memory.pressureEffectPlaceholder': 'Conséquence (Alors...)',
    'memory.addFrontBtn': 'Front',
    'memory.offscreenSummary': 'Journal hors-champ ({count})',
    'memory.offscreenWorld': 'Monde',
    'memory.beatsTitle': 'Beats & Faits bi-temporels ({count})',
    'memory.beatsEmpty': 'Aucun beat enregistré pour cette branche.',
    'memory.beatInvalidated': 'Invalidé',
    'memory.beatInvalidateBtn': 'Invalider',
    'memory.beatInvalidateTitle': 'Marquer comme obsolète (bi-temporel)',
    'memory.beatRestoreBtn': 'Restaurer',
    'memory.beatRestoreTitle': 'Restaurer ce beat invalidé',
    'memory.beatDeleteTitle': 'Supprimer définitivement',
    'memory.entitiesLabel': 'Entités : {list}',
    'memory.witnessesLabel': 'Témoins : {list}',
    'memory.goldenTitle': 'Golden Turns épinglés ({count} / 3)',
    'memory.goldenEmpty':
        'Épinglez jusqu’à 3 réponses de l’assistant via le menu du message (« ⭐ Épingler Golden Turn »).',
    'memory.goldenJumpTitle': 'Aller au message #{seq}',
    'memory.goldenTurnLabel': 'Tour #{seq}',
    'memory.goldenRemoveBtn': 'Retirer',
    'memory.goldenDefaultPreview': 'Ancre de style active',

    // Beat kinds & visibility
    'beat.kind.beat': 'Beat',
    'beat.kind.fact': 'Fait',
    'beat.kind.scene_summary': 'Résumé',
    'beat.vis.public': 'Public',
    'beat.vis.scene': 'Scène',
    'beat.vis.private': 'Privé',
    'beat.vis.secret': 'Secret',

    // Slop tab
    'slop.openerSkew': 'Biais d’ouverture',
    'slop.endingStreak': 'Fins théâtrales',
    'slop.consecutive': 'consécutives',
    'slop.avgParagraph': 'Moy. paragraphe',
    'slop.wordsUnit': '{count} m.',
    'slop.variance': 'var. {count}',
    'slop.nudgeTitle': 'Craft Nudge actif',
    'slop.nudgeHealthy': 'Cadence saine — aucun ajustement stylistique injecté.',
    'slop.ngramsTitle': 'N-grammes répétés ({count})',
    'slop.ngramsEmpty': 'Aucune répétition marquée sur les derniers tours.',
    'slop.tropesTitle': 'Micro-tropes relevés par le Scribe',
    'slop.bansTitle': 'Soft-bans dynamiques actifs ({count})',
    'slop.bansEmpty': 'Aucun soft-ban dynamique actif.',
    'slop.banRemoveTitle': 'Lever ce soft-ban',
    'slop.banPlaceholder': 'Ajouter un mot ou tic à freiner (Linux logit_bias)…',
    'slop.banAddBtn': 'Ajouter',
    'slop.suppressedLabel': 'Levés manuellement :',
    'slop.banRestoreTitle': 'Réactiver ce soft-ban',

    // Culture labels
    'culture.en_modern': 'Anglais contemporain',
    'culture.fr_modern': 'Français contemporain',
    'culture.fr_historical': 'Français historique',
    'culture.european_noir': 'Noir européen',
    'culture.fantasy_grounded': 'Fantasy réaliste',
    'culture.scifi_grounded': 'Sci-Fi réaliste',

    // Settings
    'set.group.interface': 'Interface & Langue',
    'set.uiLanguage.label': 'Langue de l’interface',
    'set.uiLanguage.auto': 'Auto (navigateur)',
    'set.uiLanguage.en': 'English',
    'set.uiLanguage.fr': 'Français',
    'set.uiLanguage.hint':
        'Contrôle l’Écran du MJ, les réglages et les notifications. La langue des prompts s’adapte toujours automatiquement à chaque chat.',

    'set.group.routing': 'Routage NanoGPT / VM Linux',
    'set.linuxUrl.label': 'URL du serveur Linux (llama-server)',
    'set.linuxUrl.placeholder': 'http://127.0.0.1:8081/v1',
    'set.linuxUrl.hint':
        'Endpoint OpenAI-compatible de votre serveur llama-server. La clé NanoGPT reste gérée dans le profil de connexion natif « RP Maestro ».',
    'set.linuxModel.label': 'Modèle local Linux (optionnel)',
    'set.linuxModel.placeholder': 'Vide = modèle actif sur llama-server',
    'set.linuxModel.hint':
        'Laissez vide pour utiliser directement le modèle actuellement chargé par llama-server.',
    'set.macFallbackUrl.label': 'URL de secours Mac (llama-server ou Ollama, optionnel)',
    'set.macFallbackUrl.placeholder': 'http://127.0.0.1:8082/v1',
    'set.macFallbackUrl.hint':
        'Le Scribe et le Showrunner basculent ici pendant 10 min quand le serveur Linux est injoignable ou trop lent (aucun token en 40 s). Vide = désactivé.',
    'set.status.title': 'État',
    'set.status.check': 'Vérifier à nouveau',
    'set.status.linux': 'Serveur Linux',
    'set.status.mac': 'Secours Mac',
    'set.status.web': 'Recherche web',
    'set.status.off': 'non configuré',
    'set.status.paused': 'en pause, trop lent',
    'set.status.webMissing': 'extension Web Search non activée',
    'set.macFallbackModel.label': 'Modèle de secours Mac (optionnel)',
    'set.macFallbackModel.placeholder': 'ex. qwen3.5:4b',
    'set.macFallbackModel.hint':
        'Nom du modèle sur le serveur Mac (obligatoire pour Ollama). La réflexion est désactivée. Vide = même modèle que Linux.',
    'set.autoFailover.label': 'Auto-Failover vers Linux',
    'set.autoFailover.hint':
        'Bascule automatiquement vers Linux en cas d’erreur HTTP 429/5xx, timeout ou coupure réseau sur NanoGPT.',
    'set.refusalCatch.label': 'Détecteur de refus précoce (Refusal Catch)',
    'set.refusalCatch.hint':
        'Met en tampon les premiers caractères visibles (après <think>) et bascule silencieusement vers Linux en cas de refus.',

    'set.group.scribe': 'Scribe, Showrunner & Budget Contexte',
    'set.scribeDirect.label': 'Scribe direct sur Linux (llama-server)',
    'set.scribeDirect.hint':
        'Appelle directement llama-server en JSON structuré (sans thinking). Désactivez pour utiliser un profil de connexion Sigma dédié.',
    'set.scribeProfile.label': 'Profil de connexion Scribe (repli / hors direct Linux)',
    'set.showrunnerProfile.label': 'Profil de connexion Showrunner (boucle lente)',
    'set.profileDefault': 'Connexion du chat actif',
    'set.profileGone':
        'La connexion choisie n’existe plus : le profil du chat sera utilisé à la place.',
    'set.showrunnerProfile.hint':
        'Un modèle de raisonnement frontalier (ex. NanoGPT) est idéal : ~1 appel tous les N tours.',
    'set.budget.label': 'Budget contexte cible :',
    'set.budget.unit': '{k}k tokens',
    'set.budget.hint':
        'Conseil : réglez le budget de votre preset Sigma au-dessus (≥ 32k) afin que le trim par paliers de RP Maestro préserve le cache KV.',
    'set.showrunnerInterval.label': 'Intervalle Showrunner (tours)',
    'set.showrunnerInterval.hint': 'Déclenchement périodique',
    'set.stagnation.label': 'Seuil de stagnation (tours)',
    'set.stagnation.hint': 'Tours sans changement physique de scène',
    'set.culturePool.label': 'Pool culturel par défaut (Casting Oracle)',

    'set.group.samplers': 'Samplers Linux (llama-server)',
    'set.samplers.hint':
        'Appliqués uniquement aux requêtes routées vers Linux (strictement filtrés sur NanoGPT).',
    'set.adaptive.hint': '0 = désactivé',
    'set.logitBias.hint': 'Ex. -2.2',

    'set.group.modules': 'Modules activables',
    'set.mod.routing.label': 'Routage Hybride & Failover',
    'set.mod.routing.hint':
        'Active le routage intelligent NanoGPT ↔ Linux dans l’adaptateur RP Maestro.',
    'set.mod.scribe.label': 'Scribe asynchrone',
    'set.mod.scribe.hint':
        'Extrait automatiquement scène, beats et inventaire après chaque réponse de l’assistant.',
    'set.mod.presence.label': 'Bloc Présence / Épistémique',
    'set.mod.presence.hint':
        'Désactiver si vous utilisez Registre de présence (presence-ledger) afin d’éviter toute redondance sur le lieu et les acteurs présents.',
    'set.mod.oracle.label': 'Casting Oracle (Banc de réserve)',
    'set.mod.oracle.hint':
        'Maintient 3 PNJ prêts à l’emploi culturellement cohérents et sans clichés.',
    'set.mod.slop.label': 'Radar Anti-Slop & Cadence',
    'set.mod.slop.hint':
        'Analyse n-grammes répétés, biais d’ouverture, boucles de contraste et fins théâtrales (compatible presence-ledger).',
    'set.mod.showrunner.label': 'Showrunner, Horloges & Fronts',
    'set.mod.showrunner.hint':
        'Met à jour les horloges de conséquences, fronts conditionnels et mobiles cachés versionnés des PNJ.',
    'set.mod.research.label': 'Recherche web du Showrunner',
    'set.mod.research.hint':
        'Le Showrunner peut demander UNE recherche web quand la prochaine réponse dépend d’un fait réel (lieu, époque, technique). Nécessite l’extension Web Search activée.',
    'set.mod.trim.label': 'Trim d’historique par paliers',
    'set.mod.trim.hint':
        'Élague l’historique par blocs de 4 tours pour rester dans le budget tout en maximisant le cache KV.',
    'set.mod.scrub.label': 'Nettoyage anti-slop de l’historique',
    'set.mod.scrub.hint':
        'Retire la narration clichée des anciennes réponses dans la copie envoyée au modèle uniquement (messages stockés intacts), pour que le narrateur cesse d’imiter son propre slop. Les dialogues et vos messages ne sont jamais touchés.',
    'set.mod.learn.label': 'Apprendre des swipes et éditions',
    'set.mod.learn.hint':
        'Les tournures qui reviennent dans les swipes que vous rejetez ou le texte que vous supprimez en éditant (mais pas dans ce que vous gardez) sont apprises et nettoyées de l’historique.',
    'slop.learnedTitle': 'Appris de vos swipes et éditions ({count})',
    'slop.learnedEmpty': 'Rien d’appris pour l’instant : continuez à swiper et éditer, une tournure apparaît après 3 rejets.',
};

export function resolveUiLang(setting: unknown): UiLang {
    if (setting === 'en' || setting === 'fr') return setting;
    const nav = (
        globalThis as { navigator?: { language?: string; languages?: readonly string[] } }
    ).navigator;
    const raw = String(nav?.language || nav?.languages?.[0] || '').trim();
    if (/^fr\b/i.test(raw)) return 'fr';
    return 'en';
}

export function t(
    lang: UiLang,
    key: I18nKey,
    vars?: Record<string, string | number>,
): string {
    const table = lang === 'fr' ? FR : EN;
    let out: string = table[key] ?? EN[key] ?? key;
    if (vars) {
        for (const [k, v] of Object.entries(vars)) {
            out = out.replaceAll(`{${k}}`, String(v));
        }
    }
    return out;
}

export function getCultureLabel(lang: UiLang, cultureId: string): string {
    const key = `culture.${cultureId}` as I18nKey;
    const table = lang === 'fr' ? FR : EN;
    return table[key] ?? EN[key] ?? cultureId;
}
