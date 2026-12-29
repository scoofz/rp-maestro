import type { ExtensionContext, Follower } from 'sigma-extensions';
import { CULTURE_LABELS, ROUTES } from '../shared/constants.ts';
import { getCultureLabel, t } from '../shared/i18n.ts';
import type { I18nKey, UiLang } from '../shared/i18n.ts';
import type {
    BeatRow,
    CastNpcRow,
    ClockItem,
    CulturePoolId,
    FrontsState,
    GoldenTurnRow,
    MaestroChatStatePayload,
    PressureFront,
    RouteInfo,
} from '../shared/types.ts';
import {
    createEmptyFrontsState,
    createEmptySceneState,
    createEmptySlopState,
} from '../shared/types.ts';
import { buildSpotlightDirective, escapeHtml, showToast } from './actions.ts';
import type { ClientRuntime } from './actions.ts';

type GmTabId = 'scene' | 'cast' | 'memory' | 'slop';

export interface GmWindowHandle {
    show(chatId: string | null): Promise<void>;
    reload(): Promise<void>;
    reloadSoon(): void;
    repaint(): void;
    rest(): void;
    isOpen(): boolean;
    chatId(): string | null;
    dispose(): void;
}

const POLL_MS = 2000;
const SOON_MS = 400;

function parseListInput(raw: string): string[] {
    return raw
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
}

function makeClientId(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function routePresentation(
    lang: UiLang,
    lastRoute: RouteInfo | null,
    localMode: boolean,
): { label: string; icon: string; tone: 'is-cloud' | 'is-linux' | 'is-failover'; detail: string } {
    if (lastRoute?.route === 'linux-failover') {
        return {
            label: t(lang, 'route.failover.label'),
            icon: 'fa-triangle-exclamation',
            tone: 'is-failover',
            detail: `${lastRoute.model || 'Linux'} — ${lastRoute.reason || t(lang, 'route.failover.defaultReason')}`,
        };
    }
    if (lastRoute?.route === 'linux' || localMode) {
        return {
            label: t(lang, 'route.linux.label'),
            icon: 'fa-lock',
            tone: 'is-linux',
            detail: lastRoute?.model
                ? `${lastRoute.model} — ${lastRoute.reason || t(lang, 'route.linux.defaultReason')}`
                : t(lang, 'route.linux.defaultDetail'),
        };
    }
    if (lastRoute?.route === 'nanogpt') {
        return {
            label: t(lang, 'route.nanogpt.label'),
            icon: 'fa-cloud',
            tone: 'is-cloud',
            detail: `${lastRoute.model || 'NanoGPT'} — ${lastRoute.reason || t(lang, 'route.nanogpt.defaultReason')}`,
        };
    }
    return {
        label: t(lang, 'route.auto.label'),
        icon: 'fa-cloud',
        tone: 'is-cloud',
        detail: t(lang, 'route.auto.detail'),
    };
}

export function registerGmWindow(ctx: ExtensionContext, runtime: ClientRuntime): GmWindowHandle {
    const esc = (v: unknown) => escapeHtml(ctx, v);
    const tr = (key: I18nKey, vars?: Record<string, string | number>) =>
        t(runtime.getUiLang(), key, vars);

    let rootEl: HTMLElement | null = null;
    let follower: Follower | null = null;
    let activeTab: GmTabId = 'scene';
    let currentChatId: string | null = null;
    let state: MaestroChatStatePayload | null = null;
    let loadError: string | null = null;
    let busyAction = false;

    function isEditingTabBody(): boolean {
        if (!rootEl || typeof document === 'undefined') return false;
        const body = rootEl.querySelector<HTMLElement>('[data-rpm-tab-body]');
        if (!body) return false;
        const active = document.activeElement;
        if (!active || !body.contains(active)) return false;
        const tag = active.tagName.toUpperCase();
        return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    }

    function getFronts(): FrontsState {
        return state?.fronts?.fronts ?? createEmptyFrontsState();
    }

    async function runMutation(
        labelKey: I18nKey,
        fn: () => Promise<void>,
        opts: { toast?: string; repaintAll?: boolean } = {},
    ): Promise<void> {
        if (busyAction || !currentChatId) return;
        busyAction = true;
        paintHeader();
        try {
            await fn();
            if (opts.toast) showToast(ctx, opts.toast, 'success');
            if (opts.repaintAll) ctx.messages.repaint();
            await follower?.reload();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            showToast(ctx, `${tr(labelKey)}: ${msg}`, 'error');
        } finally {
            busyAction = false;
            paintHeader();
        }
    }

    function paintHeader(): void {
        if (!rootEl) return;
        const headerEl = rootEl.querySelector<HTMLElement>('[data-rpm-header]');
        const directiveEl = rootEl.querySelector<HTMLElement>('[data-rpm-directive]');
        if (!headerEl) return;
        if (!currentChatId || !state) {
            headerEl.classList.add('cl-hidden');
            directiveEl?.classList.add('cl-hidden');
            return;
        }
        headerEl.classList.remove('cl-hidden');
        const lang = runtime.getUiLang();
        const route = routePresentation(lang, state.lastRoute, state.localMode);
        const anchorText =
            state.anchorSeq != null
                ? tr('header.anchor', { seq: state.anchorSeq })
                : tr('header.noAnchor');
        const isWorking = Boolean(state.working || busyAction);

        headerEl.innerHTML = `
            <div class="rpm-head-left">
                <span class="rpm-route-badge ${route.tone}" title="${esc(route.detail)}">
                    <i class="fa-solid ${route.icon}" aria-hidden="true"></i>
                    <span>${esc(route.label)}</span>
                </span>
                <span class="rpm-anchor">${esc(anchorText)}</span>
                ${tokensChip(state.tokens)}
                ${
                    isWorking
                        ? `<span class="rpm-working-pill"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> ${esc(tr('header.working'))}</span>`
                        : ''
                }
            </div>
            <div class="rpm-head-actions">
                <button type="button" class="cl-cwin-btn-text rpm-mini-btn" data-rpm-action="scribe" ${isWorking ? 'disabled' : ''} title="${esc(tr('header.scribeTitle'))}">
                    <i class="fa-solid fa-rotate" aria-hidden="true"></i> ${esc(tr('header.scribeBtn'))}
                </button>
                <button type="button" class="cl-cwin-btn-text rpm-mini-btn" data-rpm-action="showrunner" ${isWorking ? 'disabled' : ''} title="${esc(tr('header.showrunnerTitle'))}">
                    <i class="fa-solid fa-clapperboard" aria-hidden="true"></i> ${esc(tr('header.showrunnerBtn'))}
                </button>
                <button type="button" class="cl-cwin-btn-text rpm-mini-btn" data-rpm-action="catchup" ${isWorking ? 'disabled' : ''} title="${esc(tr('header.catchupTitle'))}">
                    <i class="fa-solid fa-book-open-reader" aria-hidden="true"></i> ${esc(tr('header.catchupBtn'))}
                </button>
            </div>
        `;

        if (directiveEl) {
            const pendingText = state.pendingDirective?.text?.trim();
            if (pendingText) {
                directiveEl.classList.remove('cl-hidden');
                directiveEl.innerHTML = `
                    <div class="rpm-directive-text">
                        <i class="fa-solid fa-bullhorn" aria-hidden="true"></i>
                        <span><strong>${esc(tr('directive.label'))}:</strong> ${esc(pendingText)}</span>
                    </div>
                    <button type="button" class="cl-cwin-btn-text is-danger rpm-icon-btn" data-rpm-action="clear-directive" title="${esc(tr('directive.clear'))}" aria-label="${esc(tr('directive.clear'))}">
                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    </button>
                `;
            } else {
                directiveEl.classList.add('cl-hidden');
                directiveEl.innerHTML = '';
            }
        }
    }

    function paintTabs(): void {
        if (!rootEl) return;
        const tabsEl = rootEl.querySelector<HTMLElement>('[data-rpm-tabs]');
        if (!tabsEl) return;
        tabsEl.setAttribute('aria-label', tr('win.tabsAria'));
        const defs: Array<{ id: GmTabId; label: string; icon: string }> = [
            { id: 'scene', label: tr('win.tab.scene'), icon: 'fa-map-location-dot' },
            { id: 'cast', label: tr('win.tab.cast'), icon: 'fa-users' },
            { id: 'memory', label: tr('win.tab.memory'), icon: 'fa-hourglass-half' },
            { id: 'slop', label: tr('win.tab.slop'), icon: 'fa-shield-halved' },
        ];
        tabsEl.innerHTML = defs
            .map(
                (tab) => `
                <button
                    type="button"
                    class="rpm-tab${activeTab === tab.id ? ' is-on' : ''}"
                    role="tab"
                    aria-selected="${activeTab === tab.id ? 'true' : 'false'}"
                    data-rpm-tab="${tab.id}"
                >
                    <i class="fa-solid ${tab.icon}" aria-hidden="true"></i>
                    <span>${esc(tab.label)}</span>
                </button>`,
            )
            .join('');
    }

    function tokensChip(t: MaestroChatStatePayload['tokens']): string {
        if (!t || !t.turns) return '';
        const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
        const total = t.prompt + t.completion;
        const title = tr('header.tokensTitle', {
            prompt: k(t.lastPrompt),
            completion: k(t.lastCompletion),
            total: k(total),
            turns: t.turns,
            since: new Date(t.since).toLocaleDateString(),
        });
        return `<span class="rpm-anchor" title="${esc(title)}"><i class="fa-solid fa-coins" aria-hidden="true"></i> ${esc(tr('header.tokens', { last: k(t.lastPrompt + t.lastCompletion), total: k(total) }))}</span>`;
    }

    function renderSceneTab(s: MaestroChatStatePayload): string {
        const lang = runtime.getUiLang();
        const scene = s.snapshot?.scene ?? createEmptySceneState();
        const entities = s.snapshot?.entities;
        const route = routePresentation(lang, s.lastRoute, s.localMode);
        const actorsStr = (scene.present_actors ?? []).join(', ');
        const scarsStr = (scene.physical_scars ?? []).join('\n');
        const inv = entities?.inventory ?? [];
        const sceneItems = entities?.items_in_scene ?? [];

        return `
            <div class="rpm-section">
                <div class="rpm-route-banner ${route.tone}">
                    <div class="rpm-route-banner-info">
                        <strong><i class="fa-solid ${route.icon}" aria-hidden="true"></i> ${esc(route.label)}</strong>
                        <span>${esc(route.detail)}</span>
                    </div>
                    <button type="button" class="cl-cwin-btn-text rpm-mini-btn" data-rpm-action="toggle-local">
                        <i class="fa-solid ${s.localMode ? 'fa-cloud' : 'fa-lock'}" aria-hidden="true"></i>
                        ${esc(s.localMode ? tr('scene.switchCloud') : tr('scene.forceLocal'))}
                    </button>
                </div>

                <form class="rpm-form" data-rpm-form="scene">
                    <div class="rpm-field">
                        <label for="rpm-scene-location">${esc(tr('scene.locationLabel'))}</label>
                        <input id="rpm-scene-location" name="location" type="text" class="glass-input" value="${esc(scene.location)}" placeholder="${esc(tr('scene.locationPlaceholder'))}">
                    </div>
                    <div class="rpm-field-row">
                        <div class="rpm-field">
                            <label for="rpm-scene-time">${esc(tr('scene.timeLabel'))}</label>
                            <input id="rpm-scene-time" name="time" type="text" class="glass-input" value="${esc(scene.time)}" placeholder="${esc(tr('scene.timePlaceholder'))}">
                        </div>
                        <div class="rpm-field">
                            <label for="rpm-scene-weather">${esc(tr('scene.weatherLabel'))}</label>
                            <input id="rpm-scene-weather" name="weather" type="text" class="glass-input" value="${esc(scene.weather)}" placeholder="${esc(tr('scene.weatherPlaceholder'))}">
                        </div>
                    </div>
                    <div class="rpm-field">
                        <label for="rpm-scene-actors">${esc(tr('scene.actorsLabel'))}</label>
                        <input id="rpm-scene-actors" name="present_actors" type="text" class="glass-input" value="${esc(actorsStr)}" placeholder="${esc(tr('scene.actorsPlaceholder'))}">
                    </div>
                    <div class="rpm-field">
                        <label for="rpm-scene-scars">${esc(tr('scene.scarsLabel'))}</label>
                        <textarea id="rpm-scene-scars" name="physical_scars" class="glass-input rpm-textarea" rows="3" placeholder="${esc(tr('scene.scarsPlaceholder'))}">${esc(scarsStr)}</textarea>
                    </div>
                    <div class="rpm-form-foot">
                        <button type="submit" class="cl-cwin-btn-text is-primary">
                            <i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> ${esc(tr('scene.saveBtn'))}
                        </button>
                    </div>
                </form>

                <div class="rpm-stats-strip">
                    <div class="rpm-stat">
                        <span class="rpm-stat-label">${esc(tr('scene.statTurns'))}</span>
                        <strong>${esc(scene.turns_in_scene)}</strong>
                    </div>
                    <div class="rpm-stat">
                        <span class="rpm-stat-label">${esc(tr('scene.statNoDelta'))}</span>
                        <strong>${esc(scene.turns_since_delta)}</strong>
                    </div>
                    <div class="rpm-stat">
                        <span class="rpm-stat-label">${esc(tr('scene.statShowrunner'))}</span>
                        <strong>${esc(scene.turns_since_showrunner)}</strong>
                    </div>
                    <div class="rpm-stat">
                        <span class="rpm-stat-label">${esc(tr('scene.statScribe'))}</span>
                        <strong>${esc(s.snapshot?.scribe_model || '—')}</strong>
                    </div>
                </div>

                <details class="rpm-card">
                    <summary class="rpm-card-title">${esc(tr('scene.cardTitle'))}</summary>
                    ${
                        s.cardDigest
                            ? `<p class="rpm-muted">${esc(tr('scene.cardAt', { date: new Date(s.cardDigest.at).toLocaleString() }))}</p>
                               <div style="white-space: pre-wrap">${esc(s.cardDigest.text.replace(/^<\/?story_bible>\n?/gm, ''))}</div>`
                            : `<p class="rpm-muted">${esc(tr('scene.cardEmpty'))}</p>`
                    }
                    <button type="button" class="cl-cwin-btn-text rpm-mini-btn" data-rpm-action="card-digest">
                        <i class="fa-solid fa-id-card" aria-hidden="true"></i> ${esc(tr('scene.cardBtn'))}
                    </button>
                </details>

                ${
                    inv.length || sceneItems.length
                        ? `
                    <div class="rpm-card">
                        <h5 class="rpm-card-title">${esc(tr('scene.inventoryTitle'))}</h5>
                        ${
                            inv.length
                                ? `<div class="rpm-chip-row"><span class="rpm-muted">${esc(tr('scene.inventoryLabel'))}</span> ${inv.map((i) => `<span class="rpm-chip">${esc(i)}</span>`).join('')}</div>`
                                : ''
                        }
                        ${
                            sceneItems.length
                                ? `<div class="rpm-chip-row"><span class="rpm-muted">${esc(tr('scene.itemsLabel'))}</span> ${sceneItems.map((i) => `<span class="rpm-chip">${esc(i)}</span>`).join('')}</div>`
                                : ''
                        }
                    </div>
                `
                        : ''
                }
            </div>
        `;
    }

    function renderNpcCard(npc: CastNpcRow): string {
        const spotlightDue = npc.turns_since_spoke >= 2;
        return `
            <div class="rpm-card rpm-npc-card">
                <div class="rpm-card-head">
                    <div class="rpm-npc-title">
                        <strong>${esc(npc.name)}</strong>
                        <span class="rpm-pill${spotlightDue ? ' is-warn' : ''}" title="${esc(tr('cast.turnsSilentTitle'))}">
                            ${esc(spotlightDue ? tr('cast.spotlightDue') : tr('cast.turnsSilent', { count: npc.turns_since_spoke }))}
                        </span>
                    </div>
                    <div class="rpm-clock-btns">
                        <button type="button" class="cl-cwin-btn-text rpm-mini-btn rpm-spotlight-btn" data-rpm-npc-spotlight="${esc(npc.name)}" title="${esc(tr('cast.spotlightTitle'))}">
                            <i class="fa-solid fa-microphone" aria-hidden="true"></i> ${esc(tr('cast.spotlightBtn'))}
                        </button>
                        <button type="button" class="cl-cwin-btn-text is-danger rpm-icon-btn" data-rpm-npc-retire="${esc(npc.npc_id)}" title="${esc(tr('cast.retireTitle'))}">
                            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                        </button>
                    </div>
                </div>
                <div class="rpm-npc-seed">
                    <span>${esc(npc.seed.role_hint || tr('cast.npcFallbackRole'))}</span>
                    ${npc.seed.age_hint ? `· <span>${esc(npc.seed.age_hint)}</span>` : ''}
                    ${npc.seed.quirk ? `· <span>${esc(npc.seed.quirk)}</span>` : ''}
                    ${npc.seed.voice_tic ? `· <em>« ${esc(npc.seed.voice_tic)} »</em>` : ''}
                </div>
                <form class="rpm-form rpm-npc-form" data-rpm-npc-form="${esc(npc.npc_id)}">
                    <div class="rpm-field">
                        <label>${esc(tr('cast.agendaLabel'))}</label>
                        <input name="agenda" type="text" class="glass-input" value="${esc(npc.agenda ?? '')}" placeholder="${esc(tr('cast.agendaPlaceholder'))}">
                    </div>
                    <div class="rpm-field-row">
                        <div class="rpm-field">
                            <label>${esc(tr('cast.maskLabel'))}</label>
                            <input name="surface_mask" type="text" class="glass-input" value="${esc(npc.surface_mask ?? '')}" placeholder="${esc(tr('cast.maskPlaceholder'))}">
                        </div>
                        <div class="rpm-field">
                            <label>${esc(tr('cast.motiveLabel'))}</label>
                            <input name="hidden_motive" type="text" class="glass-input" value="${esc(npc.hidden_motive ?? '')}" placeholder="${esc(tr('cast.motivePlaceholder'))}">
                        </div>
                    </div>
                    <div class="rpm-field">
                        <label>${esc(tr('cast.blindspotLabel'))}</label>
                        <input name="epistemic_blindspot" type="text" class="glass-input" value="${esc(npc.epistemic_blindspot ?? '')}" placeholder="${esc(tr('cast.blindspotPlaceholder'))}">
                    </div>
                    <div class="rpm-form-foot">
                        <button type="submit" class="cl-cwin-btn-text is-primary rpm-mini-btn">
                            <i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> ${esc(tr('cast.saveNpcBtn'))}
                        </button>
                    </div>
                </form>
            </div>
        `;
    }

    function renderCastTab(s: MaestroChatStatePayload): string {
        const lang = runtime.getUiLang();
        const activeNpcs = s.cast.filter((c) => c.status === 'active');
        const benchNpcs = s.cast.filter((c) => c.status === 'bench');
        const retiredNpcs = s.cast.filter((c) => c.status === 'retired');

        const cultureOptions = (Object.keys(CULTURE_LABELS) as CulturePoolId[])
            .map(
                (id) =>
                    `<option value="${esc(id)}"${id === s.culturePool ? ' selected' : ''}>${esc(getCultureLabel(lang, id))}</option>`,
            )
            .join('');

        return `
            <div class="rpm-section">
                <div class="rpm-subhead">
                    <h4>${esc(tr('cast.activeTitle', { count: activeNpcs.length }))}</h4>
                </div>
                ${
                    activeNpcs.length
                        ? activeNpcs.map(renderNpcCard).join('')
                        : `<p class="rpm-empty-note">${esc(tr('cast.activeEmpty'))}</p>`
                }

                <div class="rpm-subhead rpm-subhead-bench">
                    <h4>${esc(tr('cast.benchTitle'))}</h4>
                    <div class="rpm-bench-controls">
                        <select class="glass-input rpm-culture-select" data-rpm-culture aria-label="${esc(tr('cast.cultureAria'))}">
                            ${cultureOptions}
                        </select>
                        <button type="button" class="cl-cwin-btn-text is-primary rpm-mini-btn" data-rpm-action="cast-reroll" title="${esc(tr('cast.rerollTitle'))}">
                            <i class="fa-solid fa-dice" aria-hidden="true"></i> ${esc(tr('cast.rerollBtn'))}
                        </button>
                    </div>
                </div>
                <div class="rpm-bench-grid">
                    ${
                        benchNpcs.length
                            ? benchNpcs
                                  .map(
                                      (npc) => `
                                <div class="rpm-card rpm-bench-card">
                                    <div class="rpm-card-head">
                                        <strong>${esc(npc.name)}</strong>
                                        <span class="rpm-pill">${esc(getCultureLabel(lang, npc.culture))}</span>
                                    </div>
                                    <div class="rpm-bench-meta">
                                        <div><span class="rpm-muted">${esc(tr('cast.roleLabel'))}</span> ${esc(npc.seed.role_hint || '—')} (${esc(npc.seed.age_hint || '—')})</div>
                                        <div><span class="rpm-muted">${esc(tr('cast.quirkLabel'))}</span> ${esc(npc.seed.quirk || '—')}</div>
                                        <div><span class="rpm-muted">${esc(tr('cast.voiceLabel'))}</span> <em>${esc(npc.seed.voice_tic || '—')}</em></div>
                                    </div>
                                </div>`,
                                  )
                                  .join('')
                            : `<p class="rpm-empty-note">${esc(tr('cast.benchEmpty'))}</p>`
                    }
                </div>

                ${
                    retiredNpcs.length
                        ? `
                    <details class="rpm-retired">
                        <summary>${esc(tr('cast.retiredSummary', { count: retiredNpcs.length }))}</summary>
                        <div class="rpm-chip-row">
                            ${retiredNpcs
                                .map(
                                    (npc) => `
                                <span class="rpm-chip">
                                    ${esc(npc.name)}
                                    <button type="button" class="rpm-chip-btn" data-rpm-npc-activate="${esc(npc.npc_id)}" title="${esc(tr('cast.reactivateTitle'))}">+</button>
                                </span>`,
                                )
                                .join('')}
                        </div>
                    </details>
                `
                        : ''
                }
            </div>
        `;
    }

    function renderClockCard(clock: ClockItem): string {
        const max = Math.max(1, clock.max);
        const progress = Math.min(max, Math.max(0, clock.progress));
        const pips = Array.from({ length: max }, (_, idx) => {
            const filled = idx < progress;
            const targetVal = filled && idx + 1 === progress ? idx : idx + 1;
            return `<button type="button" class="rpm-pip${filled ? ' is-filled' : ''}" data-rpm-clock-set="${esc(clock.id)}" data-rpm-clock-val="${targetVal}" aria-label="${esc(clock.title)} ${idx + 1}/${max}"></button>`;
        }).join('');

        return `
            <div class="rpm-card rpm-clock-card">
                <div class="rpm-card-head">
                    <div>
                        <strong>${esc(clock.title)}</strong>
                        <span class="rpm-pill${progress >= max ? ' is-danger' : ''}">${esc(progress)} / ${esc(max)}</span>
                    </div>
                    <div class="rpm-clock-btns">
                        <button type="button" class="cl-cwin-btn-text rpm-icon-btn" data-rpm-clock-step="${esc(clock.id)}" data-rpm-delta="-1" title="${esc(tr('memory.clockStepDown'))}"><i class="fa-solid fa-minus" aria-hidden="true"></i></button>
                        <button type="button" class="cl-cwin-btn-text rpm-icon-btn" data-rpm-clock-step="${esc(clock.id)}" data-rpm-delta="1" title="${esc(tr('memory.clockStepUp'))}"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
                        <button type="button" class="cl-cwin-btn-text is-danger rpm-icon-btn" data-rpm-clock-del="${esc(clock.id)}" title="${esc(tr('memory.clockDelete'))}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                    </div>
                </div>
                <div class="rpm-pips">${pips}</div>
                ${clock.stakes ? `<div class="rpm-clock-stakes">${esc(clock.stakes)}</div>` : ''}
            </div>
        `;
    }

    function beatKindLabel(kind: BeatRow['kind']): string {
        const key = `beat.kind.${kind}` as I18nKey;
        return tr(key);
    }

    function beatVisLabel(vis: BeatRow['visibility']): string {
        const key = `beat.vis.${vis}` as I18nKey;
        return tr(key);
    }

    function renderMemoryTab(s: MaestroChatStatePayload): string {
        const fronts = s.fronts?.fronts ?? createEmptyFrontsState();
        const clocks = fronts.clocks ?? [];
        const pressures = fronts.pressures ?? [];
        const offscreen = fronts.offscreen_log ?? [];
        const beats = s.beats ?? [];
        const golden = s.goldenTurns ?? [];

        return `
            ${fronts.research ? `<p class="rpm-empty-note">🔎 ${esc(tr('memory.research', { query: fronts.research }))}</p>` : ''}
            <div class="rpm-section">
                <div class="rpm-subhead">
                    <h4>${esc(tr('memory.clocksTitle', { count: clocks.length }))}</h4>
                </div>
                ${
                    clocks.length
                        ? clocks.map(renderClockCard).join('')
                        : `<p class="rpm-empty-note">${esc(tr('memory.clocksEmpty'))}</p>`
                }
                <form class="rpm-inline-add" data-rpm-form="add-clock">
                    <input name="title" type="text" class="glass-input" placeholder="${esc(tr('memory.clockTitlePlaceholder'))}" required>
                    <input name="max" type="number" class="glass-input rpm-small-num" min="2" max="12" value="4" title="${esc(tr('memory.clockMaxTitle'))}">
                    <input name="stakes" type="text" class="glass-input" placeholder="${esc(tr('memory.clockStakesPlaceholder'))}">
                    <button type="submit" class="cl-cwin-btn-text is-primary rpm-mini-btn"><i class="fa-solid fa-plus" aria-hidden="true"></i> ${esc(tr('memory.addBtn'))}</button>
                </form>

                <div class="rpm-subhead">
                    <h4>${esc(tr('memory.pressuresTitle', { count: pressures.length }))}</h4>
                </div>
                ${
                    pressures.length
                        ? pressures
                              .map(
                                  (p: PressureFront) => `
                            <div class="rpm-card rpm-pressure-card">
                                <div class="rpm-card-head">
                                    <strong>${esc(p.title)}</strong>
                                    <div class="rpm-clock-btns">
                                        <span class="rpm-pill">${esc(tr('memory.ttlBadge', { turns: p.ttl_turns }))}</span>
                                        <button type="button" class="cl-cwin-btn-text is-danger rpm-icon-btn" data-rpm-pressure-del="${esc(p.id)}" title="${esc(tr('memory.pressureDelete'))}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                                    </div>
                                </div>
                                <div class="rpm-pressure-body">
                                    <div><span class="rpm-muted">${esc(tr('memory.ifLabel'))}</span> ${esc(p.precondition)}</div>
                                    <div><span class="rpm-muted">${esc(tr('memory.thenLabel'))}</span> ${esc(p.effect)}</div>
                                </div>
                            </div>`,
                              )
                              .join('')
                        : `<p class="rpm-empty-note">${esc(tr('memory.pressuresEmpty'))}</p>`
                }
                <form class="rpm-inline-add rpm-inline-add-stack" data-rpm-form="add-pressure">
                    <div class="rpm-field-row">
                        <input name="title" type="text" class="glass-input" placeholder="${esc(tr('memory.pressureTitlePlaceholder'))}" required>
                        <input name="ttl_turns" type="number" class="glass-input rpm-small-num" min="1" max="30" value="8" title="${esc(tr('memory.pressureTtlTitle'))}">
                    </div>
                    <input name="precondition" type="text" class="glass-input" placeholder="${esc(tr('memory.pressurePrecondPlaceholder'))}" required>
                    <div class="rpm-field-row">
                        <input name="effect" type="text" class="glass-input" placeholder="${esc(tr('memory.pressureEffectPlaceholder'))}" required>
                        <button type="submit" class="cl-cwin-btn-text is-primary rpm-mini-btn"><i class="fa-solid fa-plus" aria-hidden="true"></i> ${esc(tr('memory.addFrontBtn'))}</button>
                    </div>
                </form>

                ${
                    offscreen.length
                        ? `
                    <details class="rpm-retired">
                        <summary>${esc(tr('memory.offscreenSummary', { count: offscreen.length }))}</summary>
                        <ul class="rpm-offscreen-list">
                            ${offscreen
                                .map(
                                    (ev) =>
                                        `<li><strong>${esc(ev.actors.join(', ') || tr('memory.offscreenWorld'))}</strong>: ${esc(ev.summary)}</li>`,
                                )
                                .join('')}
                        </ul>
                    </details>
                `
                        : ''
                }

                <div class="rpm-subhead">
                    <h4>${esc(tr('memory.beatsTitle', { count: beats.length }))}</h4>
                    <button type="button" class="cl-cwin-btn-text rpm-mini-btn" data-rpm-action="tidy-memory" ${s.working || busyAction ? 'disabled' : ''} title="${esc(tr('memory.tidyTitle'))}">
                        <i class="fa-solid fa-broom" aria-hidden="true"></i> ${esc(tr('memory.tidyBtn'))}
                    </button>
                </div>
                ${
                    beats.length
                        ? beats
                              .map((b) => {
                                  const invalidated = b.invalidated_at_msg_id != null;
                                  return `
                                <div class="rpm-card rpm-beat-card${invalidated ? ' is-invalidated' : ''}">
                                    <div class="rpm-card-head">
                                        <div class="rpm-beat-badges">
                                            <span class="rpm-pill">${esc(beatKindLabel(b.kind))}</span>
                                            <span class="rpm-vis-badge is-${esc(b.visibility)}">${esc(beatVisLabel(b.visibility))}</span>
                                            <span class="rpm-muted">#${esc(b.seq)}</span>
                                            ${invalidated ? `<span class="rpm-pill is-warn">${esc(tr('memory.beatInvalidated'))}</span>` : ''}
                                        </div>
                                        <div class="rpm-clock-btns">
                                            ${
                                                !invalidated
                                                    ? `<button type="button" class="cl-cwin-btn-text rpm-mini-btn" data-rpm-beat-invalidate="${esc(b.id)}" title="${esc(tr('memory.beatInvalidateTitle'))}">${esc(tr('memory.beatInvalidateBtn'))}</button>`
                                                    : `<button type="button" class="cl-cwin-btn-text rpm-mini-btn" data-rpm-beat-restore="${esc(b.id)}" title="${esc(tr('memory.beatRestoreTitle'))}">${esc(tr('memory.beatRestoreBtn'))}</button>`
                                            }
                                            <button type="button" class="cl-cwin-btn-text is-danger rpm-icon-btn" data-rpm-beat-delete="${esc(b.id)}" title="${esc(tr('memory.beatDeleteTitle'))}">
                                                <i class="fa-solid fa-trash" aria-hidden="true"></i>
                                            </button>
                                        </div>
                                    </div>
                                    <div class="rpm-beat-summary">${esc(b.summary)}</div>
                                    ${
                                        b.evidence_quote
                                            ? `<blockquote class="rpm-evidence">« ${esc(b.evidence_quote)} »</blockquote>`
                                            : ''
                                    }
                                    ${
                                        b.entities.length || b.witnesses.length
                                            ? `<div class="rpm-beat-meta">
                                                ${b.entities.length ? `<span>${esc(tr('memory.entitiesLabel', { list: b.entities.join(', ') }))}</span>` : ''}
                                                ${b.witnesses.length ? `<span>${esc(tr('memory.witnessesLabel', { list: b.witnesses.join(', ') }))}</span>` : ''}
                                            </div>`
                                            : ''
                                    }
                                </div>`;
                              })
                              .join('')
                        : `<p class="rpm-empty-note">${esc(tr('memory.beatsEmpty'))}</p>`
                }

                <div class="rpm-subhead">
                    <h4>${esc(tr('memory.goldenTitle', { count: golden.length }))}</h4>
                </div>
                ${
                    golden.length
                        ? golden
                              .map(
                                  (g: GoldenTurnRow) => `
                            <div class="rpm-card rpm-golden-card">
                                <div class="rpm-card-head">
                                    <button type="button" class="rpm-link-btn" data-rpm-jump-seq="${esc(g.seq)}" title="${esc(tr('memory.goldenJumpTitle', { seq: g.seq }))}">
                                        <i class="fa-solid fa-star" aria-hidden="true"></i> ${esc(tr('memory.goldenTurnLabel', { seq: g.seq }))}
                                        <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                                    </button>
                                    <button type="button" class="cl-cwin-btn-text is-danger rpm-mini-btn" data-rpm-unpin-seq="${esc(g.seq)}" data-rpm-unpin-digest="${esc(g.digest)}">
                                        ${esc(tr('memory.goldenRemoveBtn'))}
                                    </button>
                                </div>
                                <div class="rpm-golden-preview">${esc(g.preview || g.note || tr('memory.goldenDefaultPreview'))}</div>
                            </div>`,
                              )
                              .join('')
                        : `<p class="rpm-empty-note">${esc(tr('memory.goldenEmpty'))}</p>`
                }
            </div>
        `;
    }

    function renderSlopTab(s: MaestroChatStatePayload): string {
        const slop = s.snapshot?.slop_state ?? createEmptySlopState();
        const openerPct = Math.round((slop.opener_skew || 0) * 100);
        const avgLen = Math.round(slop.avg_paragraph_len || 0);
        const variance = Math.round(slop.paragraph_variance || 0);
        const suppressed = new Set((s.suppressedBans ?? []).map((x) => x.toLowerCase()));
        const activeBans = (slop.dynamic_bans ?? []).filter(
            (b) => !suppressed.has(b.toLowerCase()),
        );

        return `
            <div class="rpm-section">
                <div class="rpm-stats-strip">
                    <div class="rpm-stat${openerPct >= 40 ? ' is-warn' : ''}">
                        <span class="rpm-stat-label">${esc(tr('slop.openerSkew'))}</span>
                        <strong>${esc(openerPct)}%</strong>
                        ${slop.top_opener ? `<small>« ${esc(slop.top_opener)} »</small>` : ''}
                    </div>
                    <div class="rpm-stat${slop.ending_streak >= 2 ? ' is-warn' : ''}">
                        <span class="rpm-stat-label">${esc(tr('slop.endingStreak'))}</span>
                        <strong>${esc(slop.ending_streak)}</strong>
                        <small>${esc(tr('slop.consecutive'))}</small>
                    </div>
                    <div class="rpm-stat">
                        <span class="rpm-stat-label">${esc(tr('slop.avgParagraph'))}</span>
                        <strong>${esc(tr('slop.wordsUnit', { count: avgLen }))}</strong>
                        <small>${esc(tr('slop.variance', { count: variance }))}</small>
                    </div>
                </div>

                <div class="rpm-card rpm-nudge-card${slop.craft_nudge ? ' is-active' : ''}">
                    <h5 class="rpm-card-title">${esc(tr('slop.nudgeTitle'))}</h5>
                    <p>${
                        slop.craft_nudge
                            ? esc(slop.craft_nudge)
                            : `<span class="rpm-muted">${esc(tr('slop.nudgeHealthy'))}</span>`
                    }</p>
                </div>

                <div class="rpm-card">
                    <h5 class="rpm-card-title">${esc(tr('slop.ngramsTitle', { count: slop.repeated_ngrams.length }))}</h5>
                    ${
                        slop.repeated_ngrams.length
                            ? `<div class="rpm-chip-row">
                                ${slop.repeated_ngrams
                                    .map(
                                        (ng) =>
                                            `<span class="rpm-chip">${esc(ng.phrase)} <strong>×${esc(ng.count)}</strong></span>`,
                                    )
                                    .join('')}
                            </div>`
                            : `<p class="rpm-empty-note">${esc(tr('slop.ngramsEmpty'))}</p>`
                    }
                </div>

                ${
                    slop.micro_tropes.length
                        ? `
                    <div class="rpm-card">
                        <h5 class="rpm-card-title">${esc(tr('slop.tropesTitle'))}</h5>
                        <div class="rpm-chip-row">
                            ${slop.micro_tropes.map((mt) => `<span class="rpm-chip">${esc(mt)}</span>`).join('')}
                        </div>
                    </div>
                `
                        : ''
                }

                <div class="rpm-card">
                    <h5 class="rpm-card-title">${esc(tr('slop.learnedTitle', { count: (s.learnedPhrases ?? []).length }))}</h5>
                    ${
                        (s.learnedPhrases ?? []).length
                            ? `<div class="rpm-chip-row">
                                ${(s.learnedPhrases ?? [])
                                    .map(
                                        (phrase) => `
                                    <span class="rpm-chip is-ban">
                                        ${esc(phrase)}
                                        <button type="button" class="rpm-chip-btn" data-rpm-ban-remove="${esc(phrase)}" title="${esc(tr('slop.banRemoveTitle'))}">×</button>
                                    </span>`,
                                    )
                                    .join('')}
                            </div>`
                            : `<p class="rpm-empty-note">${esc(tr('slop.learnedEmpty'))}</p>`
                    }
                </div>

                <div class="rpm-card">
                    <h5 class="rpm-card-title">${esc(tr('slop.bansTitle', { count: activeBans.length }))}</h5>
                    ${
                        activeBans.length
                            ? `<div class="rpm-chip-row">
                                ${activeBans
                                    .map(
                                        (phrase) => `
                                    <span class="rpm-chip is-ban">
                                        ${esc(phrase)}
                                        <button type="button" class="rpm-chip-btn" data-rpm-ban-remove="${esc(phrase)}" title="${esc(tr('slop.banRemoveTitle'))}">×</button>
                                    </span>`,
                                    )
                                    .join('')}
                            </div>`
                            : `<p class="rpm-empty-note">${esc(tr('slop.bansEmpty'))}</p>`
                    }
                    <form class="rpm-inline-add" data-rpm-form="add-ban">
                        <input name="phrase" type="text" class="glass-input" placeholder="${esc(tr('slop.banPlaceholder'))}" required>
                        <button type="submit" class="cl-cwin-btn-text is-primary rpm-mini-btn">
                            <i class="fa-solid fa-ban" aria-hidden="true"></i> ${esc(tr('slop.banAddBtn'))}
                        </button>
                    </form>

                    ${
                        s.suppressedBans.length
                            ? `
                        <div class="rpm-suppressed">
                            <span class="rpm-muted">${esc(tr('slop.suppressedLabel'))}</span>
                            <div class="rpm-chip-row">
                                ${s.suppressedBans
                                    .map(
                                        (phrase) => `
                                    <span class="rpm-chip is-muted">
                                        ${esc(phrase)}
                                        <button type="button" class="rpm-chip-btn" data-rpm-ban-restore="${esc(phrase)}" title="${esc(tr('slop.banRestoreTitle'))}">+</button>
                                    </span>`,
                                    )
                                    .join('')}
                            </div>
                        </div>
                    `
                            : ''
                    }
                </div>
            </div>
        `;
    }

    function paint(forceRebuild = false): void {
        if (!rootEl) return;
        const emptyEl = rootEl.querySelector<HTMLElement>('[data-rpm-empty]');
        const emptyTextEl = rootEl.querySelector<HTMLElement>('[data-rpm-empty-text]');
        const tabsEl = rootEl.querySelector<HTMLElement>('[data-rpm-tabs]');
        const bodyEl = rootEl.querySelector<HTMLElement>('[data-rpm-tab-body]');
        if (!emptyEl || !emptyTextEl || !tabsEl || !bodyEl) return;

        const blankMsg = !currentChatId
            ? tr('win.empty.noChat')
            : loadError
              ? tr('win.empty.error', { error: loadError })
              : !state
                ? tr('win.empty.loading')
                : null;

        emptyEl.classList.toggle('cl-hidden', !blankMsg);
        emptyEl.classList.toggle('is-error', Boolean(loadError));
        emptyTextEl.textContent = blankMsg ?? '';
        tabsEl.classList.toggle('cl-hidden', Boolean(blankMsg));
        bodyEl.classList.toggle('cl-hidden', Boolean(blankMsg));
        paintHeader();

        if (blankMsg || !state) return;

        paintTabs();
        if (!forceRebuild && isEditingTabBody()) return;

        switch (activeTab) {
            case 'scene':
                bodyEl.innerHTML = renderSceneTab(state);
                break;
            case 'cast':
                bodyEl.innerHTML = renderCastTab(state);
                break;
            case 'memory':
                bodyEl.innerHTML = renderMemoryTab(state);
                break;
            case 'slop':
                bodyEl.innerHTML = renderSlopTab(state);
                break;
        }
    }

    function bindEvents(container: HTMLElement): void {
        container.addEventListener('click', (ev) => {
            const target = ev.target as HTMLElement | null;
            if (!target || !currentChatId) return;

            const tabBtn = target.closest<HTMLElement>('[data-rpm-tab]');
            if (tabBtn?.dataset.rpmTab) {
                activeTab = tabBtn.dataset.rpmTab as GmTabId;
                paint(true);
                return;
            }

            const actionBtn = target.closest<HTMLElement>('[data-rpm-action]');
            if (actionBtn?.dataset.rpmAction) {
                const action = actionBtn.dataset.rpmAction;
                const chatId = currentChatId;
                if (action === 'scribe') {
                    void runMutation(
                        'mut.scribe',
                        async () => {
                            await ctx.server.call(ROUTES.scribeRun(chatId), 'POST', { force: true });
                        },
                        { toast: tr('toast.scribeQueued') },
                    );
                } else if (action === 'showrunner') {
                    void runMutation(
                        'mut.showrunner',
                        async () => {
                            await ctx.server.call(ROUTES.showrunnerRun(chatId), 'POST', {
                                force: true,
                            });
                        },
                        { toast: tr('toast.showrunnerQueued') },
                    );
                } else if (action === 'catchup') {
                    void runMutation(
                        'mut.catchup',
                        async () => {
                            await ctx.server.call(ROUTES.catchupRun(chatId), 'POST', {});
                        },
                        { toast: tr('toast.catchupQueued') },
                    );
                } else if (action === 'tidy-memory') {
                    void runMutation(
                        'mut.tidyMemory',
                        async () => {
                            await ctx.server.call(ROUTES.tidyMemory(chatId), 'POST', {});
                        },
                        { toast: tr('toast.tidyQueued') },
                    );
                } else if (action === 'card-digest') {
                    void runMutation(
                        'mut.cardDigest',
                        async () => {
                            await ctx.server.call(ROUTES.cardDigest(chatId), 'POST', {});
                        },
                        { toast: tr('toast.cardQueued') },
                    );
                } else if (action === 'toggle-local') {
                    const nextMode = !state?.localMode;
                    void runMutation(
                        'mut.localMode',
                        async () => {
                            await ctx.server.call(ROUTES.localMode(chatId), 'POST', {
                                localMode: nextMode,
                            });
                            runtime.setLocalMode(chatId, nextMode);
                            ctx.ui.refresh('composer.action');
                        },
                        {
                            toast: tr(nextMode ? 'toast.localOn' : 'toast.localOff'),
                        },
                    );
                } else if (action === 'cast-reroll') {
                    const culture = state?.culturePool;
                    void runMutation(
                        'mut.reroll',
                        async () => {
                            await ctx.server.call(ROUTES.castReroll(chatId), 'POST', { culture });
                        },
                        { toast: tr('toast.benchRerolled') },
                    );
                } else if (action === 'clear-directive') {
                    void runMutation(
                        'mut.clearDirective',
                        async () => {
                            await ctx.server.call(ROUTES.directive(chatId), 'POST', { text: null });
                        },
                        { toast: tr('directive.cleared') },
                    );
                }
                return;
            }

            const spotlightBtn = target.closest<HTMLElement>('[data-rpm-npc-spotlight]');
            if (spotlightBtn?.dataset.rpmNpcSpotlight) {
                const npcName = spotlightBtn.dataset.rpmNpcSpotlight;
                const chatId = currentChatId;
                void runMutation(
                    'mut.npcSpotlight',
                    async () => {
                        await ctx.server.call(ROUTES.directive(chatId), 'POST', {
                            text: buildSpotlightDirective(npcName),
                        });
                    },
                    { toast: tr('toast.spotlightArmed', { name: npcName }) },
                );
                return;
            }

            const retireBtn = target.closest<HTMLElement>('[data-rpm-npc-retire]');
            if (retireBtn?.dataset.rpmNpcRetire) {
                const npcId = retireBtn.dataset.rpmNpcRetire;
                const chatId = currentChatId;
                void runMutation(
                    'mut.npcRetire',
                    async () => {
                        await ctx.server.call(ROUTES.castUpdate(chatId, npcId), 'PATCH', {
                            status: 'retired',
                        });
                    },
                    { toast: tr('toast.npcRetired') },
                );
                return;
            }

            const activateBtn = target.closest<HTMLElement>('[data-rpm-npc-activate]');
            if (activateBtn?.dataset.rpmNpcActivate) {
                const npcId = activateBtn.dataset.rpmNpcActivate;
                const chatId = currentChatId;
                void runMutation(
                    'mut.npcActivate',
                    async () => {
                        await ctx.server.call(ROUTES.castUpdate(chatId, npcId), 'PATCH', {
                            status: 'active',
                        });
                    },
                    { toast: tr('toast.npcActivated') },
                );
                return;
            }

            const clockSetBtn = target.closest<HTMLElement>('[data-rpm-clock-set]');
            if (clockSetBtn?.dataset.rpmClockSet) {
                const clockId = clockSetBtn.dataset.rpmClockSet;
                const val = Number(clockSetBtn.dataset.rpmClockVal ?? 0);
                const chatId = currentChatId;
                const fronts = getFronts();
                const nextClocks = fronts.clocks.map((c) =>
                    c.id === clockId
                        ? { ...c, progress: Math.min(c.max, Math.max(0, val)) }
                        : c,
                );
                void runMutation('mut.clock', async () => {
                    await ctx.server.call(ROUTES.frontsUpdate(chatId), 'PATCH', {
                        clocks: nextClocks,
                        pressures: fronts.pressures,
                        offscreen_log: fronts.offscreen_log,
                    });
                });
                return;
            }

            const clockStepBtn = target.closest<HTMLElement>('[data-rpm-clock-step]');
            if (clockStepBtn?.dataset.rpmClockStep) {
                const clockId = clockStepBtn.dataset.rpmClockStep;
                const delta = Number(clockStepBtn.dataset.rpmDelta ?? 0);
                const chatId = currentChatId;
                const fronts = getFronts();
                const nextClocks = fronts.clocks.map((c) =>
                    c.id === clockId
                        ? { ...c, progress: Math.min(c.max, Math.max(0, c.progress + delta)) }
                        : c,
                );
                void runMutation('mut.clock', async () => {
                    await ctx.server.call(ROUTES.frontsUpdate(chatId), 'PATCH', {
                        clocks: nextClocks,
                        pressures: fronts.pressures,
                        offscreen_log: fronts.offscreen_log,
                    });
                });
                return;
            }

            const clockDelBtn = target.closest<HTMLElement>('[data-rpm-clock-del]');
            if (clockDelBtn?.dataset.rpmClockDel) {
                const clockId = clockDelBtn.dataset.rpmClockDel;
                const chatId = currentChatId;
                const fronts = getFronts();
                const nextClocks = fronts.clocks.filter((c) => c.id !== clockId);
                void runMutation(
                    'mut.clockDelete',
                    async () => {
                        await ctx.server.call(ROUTES.frontsUpdate(chatId), 'PATCH', {
                            clocks: nextClocks,
                            pressures: fronts.pressures,
                            offscreen_log: fronts.offscreen_log,
                        });
                    },
                    { toast: tr('toast.clockDeleted') },
                );
                return;
            }

            const pressureDelBtn = target.closest<HTMLElement>('[data-rpm-pressure-del]');
            if (pressureDelBtn?.dataset.rpmPressureDel) {
                const pressureId = pressureDelBtn.dataset.rpmPressureDel;
                const chatId = currentChatId;
                const fronts = getFronts();
                const nextPressures = fronts.pressures.filter((p) => p.id !== pressureId);
                void runMutation(
                    'mut.pressureDelete',
                    async () => {
                        await ctx.server.call(ROUTES.frontsUpdate(chatId), 'PATCH', {
                            clocks: fronts.clocks,
                            pressures: nextPressures,
                            offscreen_log: fronts.offscreen_log,
                        });
                    },
                    { toast: tr('toast.pressureDeleted') },
                );
                return;
            }

            const beatInvBtn = target.closest<HTMLElement>('[data-rpm-beat-invalidate]');
            if (beatInvBtn?.dataset.rpmBeatInvalidate) {
                const beatId = Number(beatInvBtn.dataset.rpmBeatInvalidate);
                const chatId = currentChatId;
                void runMutation(
                    'mut.beatInvalidate',
                    async () => {
                        await ctx.server.call(ROUTES.beatInvalidate(chatId, beatId), 'POST', {});
                    },
                    { toast: tr('toast.beatInvalidated') },
                );
                return;
            }

            const beatRestoreBtn = target.closest<HTMLElement>('[data-rpm-beat-restore]');
            if (beatRestoreBtn?.dataset.rpmBeatRestore) {
                const beatId = Number(beatRestoreBtn.dataset.rpmBeatRestore);
                const chatId = currentChatId;
                void runMutation(
                    'mut.beatRestore',
                    async () => {
                        await ctx.server.call(ROUTES.beatInvalidate(chatId, beatId), 'POST', {
                            restore: true,
                        });
                    },
                    { toast: tr('toast.beatRestored') },
                );
                return;
            }

            const beatDelBtn = target.closest<HTMLElement>('[data-rpm-beat-delete]');
            if (beatDelBtn?.dataset.rpmBeatDelete) {
                const beatId = Number(beatDelBtn.dataset.rpmBeatDelete);
                const chatId = currentChatId;
                void runMutation(
                    'mut.beatDelete',
                    async () => {
                        await ctx.server.call(ROUTES.beatDelete(chatId, beatId), 'DELETE');
                    },
                    { toast: tr('toast.beatDeleted') },
                );
                return;
            }

            const jumpBtn = target.closest<HTMLElement>('[data-rpm-jump-seq]');
            if (jumpBtn?.dataset.rpmJumpSeq) {
                const seq = Number(jumpBtn.dataset.rpmJumpSeq);
                if (Number.isInteger(seq)) {
                    void ctx.chats.open(currentChatId, { seq });
                }
                return;
            }

            const unpinBtn = target.closest<HTMLElement>('[data-rpm-unpin-seq]');
            if (unpinBtn?.dataset.rpmUnpinSeq) {
                const seq = Number(unpinBtn.dataset.rpmUnpinSeq);
                const digest = unpinBtn.dataset.rpmUnpinDigest;
                const chatId = currentChatId;
                void runMutation(
                    'mut.goldenRemove',
                    async () => {
                        await ctx.server.call(ROUTES.goldenToggle(chatId), 'POST', { seq, digest });
                    },
                    { toast: tr('toast.goldenUnpinned'), repaintAll: true },
                );
                return;
            }

            const banRemoveBtn = target.closest<HTMLElement>('[data-rpm-ban-remove]');
            if (banRemoveBtn?.dataset.rpmBanRemove) {
                const phrase = banRemoveBtn.dataset.rpmBanRemove;
                const chatId = currentChatId;
                void runMutation(
                    'mut.softBan',
                    async () => {
                        await ctx.server.call(ROUTES.slopBans(chatId), 'PATCH', { remove: phrase });
                    },
                    { toast: tr('toast.banRemoved', { phrase }) },
                );
                return;
            }

            const banRestoreBtn = target.closest<HTMLElement>('[data-rpm-ban-restore]');
            if (banRestoreBtn?.dataset.rpmBanRestore) {
                const phrase = banRestoreBtn.dataset.rpmBanRestore;
                const chatId = currentChatId;
                void runMutation(
                    'mut.softBan',
                    async () => {
                        await ctx.server.call(ROUTES.slopBans(chatId), 'PATCH', { add: phrase });
                    },
                    { toast: tr('toast.banRestored', { phrase }) },
                );
            }
        });

        container.addEventListener('change', (ev) => {
            const target = ev.target as HTMLElement | null;
            if (!target || !currentChatId) return;
            if (target.matches('[data-rpm-culture]')) {
                const select = target as HTMLSelectElement;
                const culture = select.value as CulturePoolId;
                const chatId = currentChatId;
                const label = getCultureLabel(runtime.getUiLang(), culture);
                void runMutation(
                    'mut.culture',
                    async () => {
                        await ctx.server.call(ROUTES.castCulture(chatId), 'POST', { culture });
                    },
                    { toast: tr('toast.cultureChanged', { culture: label }) },
                );
            }
        });

        container.addEventListener('submit', (ev) => {
            const form = ev.target as HTMLFormElement | null;
            if (!form || !currentChatId) return;
            ev.preventDefault();
            const chatId = currentChatId;

            if (form.dataset.rpmForm === 'scene') {
                const fd = new FormData(form);
                const scenePatch = {
                    location: String(fd.get('location') ?? '').trim(),
                    time: String(fd.get('time') ?? '').trim(),
                    weather: String(fd.get('weather') ?? '').trim(),
                    present_actors: parseListInput(String(fd.get('present_actors') ?? '')),
                    physical_scars: parseListInput(String(fd.get('physical_scars') ?? '')),
                };
                void runMutation(
                    'mut.sceneSave',
                    async () => {
                        await ctx.server.call(ROUTES.snapshot(chatId), 'PATCH', {
                            scene: scenePatch,
                        });
                    },
                    { toast: tr('toast.sceneSaved') },
                );
                return;
            }

            if (form.dataset.rpmNpcForm) {
                const npcId = form.dataset.rpmNpcForm;
                const fd = new FormData(form);
                void runMutation(
                    'mut.npcUpdate',
                    async () => {
                        await ctx.server.call(ROUTES.castUpdate(chatId, npcId), 'PATCH', {
                            agenda: String(fd.get('agenda') ?? '').trim(),
                            surface_mask: String(fd.get('surface_mask') ?? '').trim(),
                            hidden_motive: String(fd.get('hidden_motive') ?? '').trim(),
                            epistemic_blindspot: String(fd.get('epistemic_blindspot') ?? '').trim(),
                        });
                    },
                    { toast: tr('toast.npcSaved') },
                );
                return;
            }

            if (form.dataset.rpmForm === 'add-clock') {
                const fd = new FormData(form);
                const title = String(fd.get('title') ?? '').trim();
                if (!title) return;
                const max = Math.min(12, Math.max(2, Number(fd.get('max') ?? 4) || 4));
                const stakes = String(fd.get('stakes') ?? '').trim();
                const fronts = getFronts();
                const nextClocks: ClockItem[] = [
                    ...fronts.clocks,
                    { id: makeClientId('clk'), title, progress: 0, max, stakes },
                ];
                void runMutation(
                    'mut.clockAdd',
                    async () => {
                        await ctx.server.call(ROUTES.frontsUpdate(chatId), 'PATCH', {
                            clocks: nextClocks,
                            pressures: fronts.pressures,
                            offscreen_log: fronts.offscreen_log,
                        });
                    },
                    { toast: tr('toast.clockAdded', { title }) },
                );
                return;
            }

            if (form.dataset.rpmForm === 'add-pressure') {
                const fd = new FormData(form);
                const title = String(fd.get('title') ?? '').trim();
                const precondition = String(fd.get('precondition') ?? '').trim();
                const effect = String(fd.get('effect') ?? '').trim();
                if (!title || !precondition || !effect) return;
                const ttl = Math.min(30, Math.max(1, Number(fd.get('ttl_turns') ?? 8) || 8));
                const fronts = getFronts();
                const nextPressures: PressureFront[] = [
                    ...fronts.pressures,
                    {
                        id: makeClientId('prs'),
                        title,
                        precondition,
                        effect,
                        created_msg_id: 0,
                        ttl_turns: ttl,
                    },
                ];
                void runMutation(
                    'mut.pressureAdd',
                    async () => {
                        await ctx.server.call(ROUTES.frontsUpdate(chatId), 'PATCH', {
                            clocks: fronts.clocks,
                            pressures: nextPressures,
                            offscreen_log: fronts.offscreen_log,
                        });
                    },
                    { toast: tr('toast.pressureAdded', { title }) },
                );
                return;
            }

            if (form.dataset.rpmForm === 'add-ban') {
                const fd = new FormData(form);
                const phrase = String(fd.get('phrase') ?? '').trim();
                if (!phrase) return;
                void runMutation(
                    'mut.softBan',
                    async () => {
                        await ctx.server.call(ROUTES.slopBans(chatId), 'PATCH', { add: phrase });
                    },
                    { toast: tr('toast.banAdded', { phrase }) },
                );
            }
        });
    }

    function mount(bodyEl: HTMLElement): void {
        rootEl = bodyEl;
        bodyEl.innerHTML = `
            <div class="rpm-win">
                <div class="rpm-header cl-hidden" data-rpm-header></div>
                <div class="rpm-directive-banner cl-hidden" data-rpm-directive></div>
                <div class="rpm-tabs cl-hidden" data-rpm-tabs role="tablist" aria-label="${esc(tr('win.tabsAria'))}"></div>
                <div class="rpm-tab-body cl-hidden" data-rpm-tab-body></div>
                <div class="cl-cwin-empty cl-hidden" data-rpm-empty>
                    <i class="fa-solid fa-scroll" aria-hidden="true"></i>
                    <p data-rpm-empty-text></p>
                </div>
            </div>
        `;
        bindEvents(bodyEl);

        follower = ctx.chats.follow<MaestroChatStatePayload>({
            read: (id) => ctx.server.call<MaestroChatStatePayload>(ROUTES.chatState(id)),
            moved: (id) => {
                currentChatId = id;
                state = null;
                loadError = null;
                paint(true);
            },
            apply: (next, id) => {
                currentChatId = id;
                state = next;
                loadError = null;
                runtime.ingestState(next);
                paint(false);
            },
            fail: (err) => {
                loadError = err.message || 'unknown error';
                paint(true);
            },
            working: (next) => Boolean(next?.working),
            soonMs: SOON_MS,
            pollMs: POLL_MS,
        });
    }

    ctx.ui.addChatWindow({
        id: 'gm-screen',
        label: tr('win.label'),
        icon: 'fa-scroll',
        min: { w: 28, h: 36 },
        size: { w: 36, h: 74 },
        render(body) {
            mount(body);
        },
        onOpen({ chatId }) {
            void follower?.show(chatId);
        },
        onClose() {
            follower?.rest();
        },
    });

    return {
        show: (chatId) => (follower ? follower.show(chatId) : Promise.resolve()),
        reload: () => (follower ? follower.reload() : Promise.resolve()),
        reloadSoon: () => follower?.reloadSoon(),
        repaint: () => paint(true),
        rest: () => follower?.rest(),
        isOpen: () => Boolean(follower?.isOpen()),
        chatId: () => follower?.chatId() ?? null,
        dispose: () => {
            follower?.rest();
            follower = null;
            rootEl = null;
            state = null;
            currentChatId = null;
        },
    };
}
