import type { ExtensionContext } from 'sigma-extensions';
import { CULTURE_LABELS, DEFAULT_SETTINGS, ROUTES } from '../shared/constants.ts';
import { getCultureLabel, resolveUiLang, t } from '../shared/i18n.ts';
import type { I18nKey, UiLang, UiLanguageSetting } from '../shared/i18n.ts';
import type { CulturePoolId, MaestroSettings } from '../shared/types.ts';
import { escapeHtml } from './actions.ts';

interface NumberBounds {
    min: number;
    max: number;
    step: number;
    integer?: boolean;
}

const NUMBER_LIMITS: Partial<Record<keyof MaestroSettings, NumberBounds>> = {
    contextBudgetTokens: { min: 12000, max: 32000, step: 1000, integer: true },
    showrunnerIntervalTurns: { min: 2, max: 30, step: 1, integer: true },
    stagnationThresholdTurns: { min: 2, max: 20, step: 1, integer: true },
    localMinP: { min: 0, max: 1, step: 0.01 },
    localDryMultiplier: { min: 0, max: 2, step: 0.05 },
    localDryBase: { min: 1, max: 3, step: 0.05 },
    localDryAllowedLength: { min: 1, max: 10, step: 1, integer: true },
    localXtcProbability: { min: 0, max: 1, step: 0.05 },
    localXtcThreshold: { min: 0, max: 0.5, step: 0.01 },
    localTopNSigma: { min: 0, max: 5, step: 0.1 },
    localAdaptiveTarget: { min: 0, max: 1, step: 0.05 },
    localSoftLogitBias: { min: -5, max: 0, step: 0.1 },
};

function clampNumber(key: keyof MaestroSettings, raw: unknown): number {
    const fallback = Number(DEFAULT_SETTINGS[key]);
    const parsed = typeof raw === 'number' ? raw : Number(raw);
    const val = Number.isFinite(parsed) ? parsed : fallback;
    const bounds = NUMBER_LIMITS[key];
    if (!bounds) return val;
    const clamped = Math.min(bounds.max, Math.max(bounds.min, val));
    return bounds.integer ? Math.round(clamped) : Math.round(clamped * 1000) / 1000;
}

function getBool(ctx: ExtensionContext, key: keyof MaestroSettings): boolean {
    const val = ctx.settings.get<boolean | undefined>(key);
    return typeof val === 'boolean' ? val : Boolean(DEFAULT_SETTINGS[key]);
}

function getStr(ctx: ExtensionContext, key: keyof MaestroSettings): string {
    const val = ctx.settings.get<string | undefined>(key);
    return typeof val === 'string' ? val : String(DEFAULT_SETTINGS[key] ?? '');
}

function getNum(ctx: ExtensionContext, key: keyof MaestroSettings): number {
    return clampNumber(key, ctx.settings.get(key));
}

function renderSwitchRow(
    ctx: ExtensionContext,
    key: keyof MaestroSettings,
    label: string,
    hint: string,
    checked: boolean,
    strongHint = false,
): string {
    const esc = (v: unknown) => escapeHtml(ctx, v);
    return `
        <div class="settings-row rpm-setting-switch">
            <label>
                <input type="checkbox" class="cl-switch-input" data-rpm-bool="${esc(key)}"${checked ? ' checked' : ''}>
                <span class="cl-switch" aria-hidden="true"></span>
                <span>${esc(label)}</span>
            </label>
            ${
                hint
                    ? `<span class="settings-hint">${strongHint ? `<strong>${esc(hint)}</strong>` : esc(hint)}</span>`
                    : ''
            }
        </div>
    `;
}

function renderNumberField(
    ctx: ExtensionContext,
    key: keyof MaestroSettings,
    label: string,
    hint?: string,
): string {
    const esc = (v: unknown) => escapeHtml(ctx, v);
    const bounds = NUMBER_LIMITS[key] ?? { min: 0, max: 100, step: 1 };
    const val = getNum(ctx, key);
    return `
        <div class="rpm-sampler-field">
            <label for="rpm-set-${esc(key)}">${esc(label)}</label>
            <input
                id="rpm-set-${esc(key)}"
                type="number"
                class="glass-input rpm-num-input"
                data-rpm-num="${esc(key)}"
                min="${bounds.min}"
                max="${bounds.max}"
                step="${bounds.step}"
                value="${esc(val)}"
            >
            ${hint ? `<span class="settings-hint">${esc(hint)}</span>` : ''}
        </div>
    `;
}

export function registerSettings(
    ctx: ExtensionContext,
    onLanguageChanged?: () => void,
): void {
    const esc = (v: unknown) => escapeHtml(ctx, v);

    function renderInto(el: HTMLElement): void {
        const uiLangSetting = (getStr(ctx, 'uiLanguage') || 'auto') as UiLanguageSetting;
        const lang: UiLang = resolveUiLang(uiLangSetting);
        const tr = (key: I18nKey, vars?: Record<string, string | number>) => t(lang, key, vars);

        const budget = getNum(ctx, 'contextBudgetTokens');
        const currentCulture = (getStr(ctx, 'culturePool') ||
            DEFAULT_SETTINGS.culturePool) as CulturePoolId;
        const cultureOptions = (Object.keys(CULTURE_LABELS) as CulturePoolId[])
            .map(
                (id) =>
                    `<option value="${esc(id)}"${id === currentCulture ? ' selected' : ''}>${esc(getCultureLabel(lang, id))}</option>`,
            )
            .join('');

        el.innerHTML = `
            <div class="rpm-settings">
                <section class="rpm-settings-group">
                    <h4 class="rpm-settings-title">
                        <i class="fa-solid fa-language" aria-hidden="true"></i>
                        ${esc(tr('set.group.interface'))}
                    </h4>
                    <div class="settings-row">
                        <label for="rpm-set-uiLanguage">${esc(tr('set.uiLanguage.label'))}</label>
                        <select id="rpm-set-uiLanguage" class="cl-select-fluid" data-rpm-select="uiLanguage">
                            <option value="auto"${uiLangSetting === 'auto' ? ' selected' : ''}>${esc(tr('set.uiLanguage.auto'))}</option>
                            <option value="en"${uiLangSetting === 'en' ? ' selected' : ''}>${esc(tr('set.uiLanguage.en'))}</option>
                            <option value="fr"${uiLangSetting === 'fr' ? ' selected' : ''}>${esc(tr('set.uiLanguage.fr'))}</option>
                        </select>
                        <span class="settings-hint">${esc(tr('set.uiLanguage.hint'))}</span>
                    </div>
                </section>

                <section class="rpm-settings-group">
                    <h4 class="rpm-settings-title">
                        <i class="fa-solid fa-route" aria-hidden="true"></i>
                        ${esc(tr('set.group.routing'))}
                    </h4>
                    <div class="settings-row">
                        <label>${esc(tr('set.status.title'))}</label>
                        <div data-rpm-status class="settings-hint">…</div>
                        <button type="button" class="cl-cwin-btn-text rpm-mini-btn" data-rpm-status-check>${esc(tr('set.status.check'))}</button>
                    </div>
                    <div class="settings-row">
                        <label for="rpm-set-linuxUrl">${esc(tr('set.linuxUrl.label'))}</label>
                        <input
                            id="rpm-set-linuxUrl"
                            type="text"
                            class="glass-input"
                            data-rpm-text="linuxUrl"
                            placeholder="${esc(tr('set.linuxUrl.placeholder'))}"
                            value="${esc(getStr(ctx, 'linuxUrl'))}"
                        >
                        <span class="settings-hint">${esc(tr('set.linuxUrl.hint'))}</span>
                    </div>
                    <div class="settings-row">
                        <label for="rpm-set-linuxModel">${esc(tr('set.linuxModel.label'))}</label>
                        <input
                            id="rpm-set-linuxModel"
                            type="text"
                            class="glass-input"
                            data-rpm-text="linuxModel"
                            placeholder="${esc(tr('set.linuxModel.placeholder'))}"
                            value="${esc(getStr(ctx, 'linuxModel'))}"
                        >
                        <span class="settings-hint">${esc(tr('set.linuxModel.hint'))}</span>
                    </div>
                    <div class="settings-row">
                        <label for="rpm-set-linuxApiKey">${esc(tr('set.linuxApiKey.label'))}</label>
                        <input
                            id="rpm-set-linuxApiKey"
                            type="password"
                            autocomplete="off"
                            class="glass-input"
                            data-rpm-text="linuxApiKey"
                            placeholder="${esc(tr('set.linuxApiKey.placeholder'))}"
                            value="${esc(getStr(ctx, 'linuxApiKey'))}"
                        >
                        <span class="settings-hint">${esc(tr('set.linuxApiKey.hint'))}</span>
                    </div>
                    <div class="settings-row">
                        <label for="rpm-set-macFallbackUrl">${esc(tr('set.macFallbackUrl.label'))}</label>
                        <input
                            id="rpm-set-macFallbackUrl"
                            type="text"
                            class="glass-input"
                            data-rpm-text="macFallbackUrl"
                            placeholder="${esc(tr('set.macFallbackUrl.placeholder'))}"
                            value="${esc(getStr(ctx, 'macFallbackUrl'))}"
                        >
                        <span class="settings-hint">${esc(tr('set.macFallbackUrl.hint'))}</span>
                    </div>
                    <div class="settings-row">
                        <label for="rpm-set-macFallbackModel">${esc(tr('set.macFallbackModel.label'))}</label>
                        <input
                            id="rpm-set-macFallbackModel"
                            type="text"
                            class="glass-input"
                            data-rpm-text="macFallbackModel"
                            placeholder="${esc(tr('set.macFallbackModel.placeholder'))}"
                            value="${esc(getStr(ctx, 'macFallbackModel'))}"
                        >
                        <span class="settings-hint">${esc(tr('set.macFallbackModel.hint'))}</span>
                    </div>
                    ${renderSwitchRow(
                        ctx,
                        'autoFailover',
                        tr('set.autoFailover.label'),
                        tr('set.autoFailover.hint'),
                        getBool(ctx, 'autoFailover'),
                    )}
                    ${renderSwitchRow(
                        ctx,
                        'refusalCatch',
                        tr('set.refusalCatch.label'),
                        tr('set.refusalCatch.hint'),
                        getBool(ctx, 'refusalCatch'),
                    )}
                </section>

                <section class="rpm-settings-group">
                    <h4 class="rpm-settings-title">
                        <i class="fa-solid fa-feather-pointed" aria-hidden="true"></i>
                        ${esc(tr('set.group.scribe'))}
                    </h4>
                    ${renderSwitchRow(
                        ctx,
                        'scribeUseDirectLinux',
                        tr('set.scribeDirect.label'),
                        tr('set.scribeDirect.hint'),
                        getBool(ctx, 'scribeUseDirectLinux'),
                    )}
                    <div class="settings-row">
                        <label for="rpm-set-scribeProfile">${esc(tr('set.scribeProfile.label'))}</label>
                        <select id="rpm-set-scribeProfile" class="cl-select-fluid" data-rpm-conn="scribeProfile">
                            <option value="">${esc(tr('set.profileDefault'))}</option>
                        </select>
                        <span class="settings-hint cl-hidden" data-rpm-conn-gone="scribeProfile">${esc(tr('set.profileGone'))}</span>
                    </div>
                    <div class="settings-row">
                        <label for="rpm-set-showrunnerProfile">${esc(tr('set.showrunnerProfile.label'))}</label>
                        <select id="rpm-set-showrunnerProfile" class="cl-select-fluid" data-rpm-conn="showrunnerProfile">
                            <option value="">${esc(tr('set.profileDefault'))}</option>
                        </select>
                        <span class="settings-hint cl-hidden" data-rpm-conn-gone="showrunnerProfile">${esc(tr('set.profileGone'))}</span>
                        <span class="settings-hint">${esc(tr('set.showrunnerProfile.hint'))}</span>
                    </div>
                    <div class="settings-row">
                        <label for="rpm-set-contextBudgetTokens">
                            ${esc(tr('set.budget.label'))} <strong data-rpm-budget-val>${esc(tr('set.budget.unit', { k: Math.round(budget / 1000) }))}</strong> (${esc(budget)})
                        </label>
                        <input
                            id="rpm-set-contextBudgetTokens"
                            type="range"
                            class="rpm-range"
                            data-rpm-range="contextBudgetTokens"
                            min="12000"
                            max="32000"
                            step="1000"
                            value="${esc(budget)}"
                        >
                        <span class="settings-hint">${esc(tr('set.budget.hint'))}</span>
                    </div>
                    <div class="rpm-sampler-grid">
                        ${renderNumberField(ctx, 'showrunnerIntervalTurns', tr('set.showrunnerInterval.label'), tr('set.showrunnerInterval.hint'))}
                        ${renderNumberField(ctx, 'stagnationThresholdTurns', tr('set.stagnation.label'), tr('set.stagnation.hint'))}
                    </div>
                    <div class="settings-row">
                        <label for="rpm-set-culturePool">${esc(tr('set.culturePool.label'))}</label>
                        <select id="rpm-set-culturePool" class="cl-select-fluid" data-rpm-select="culturePool">
                            ${cultureOptions}
                        </select>
                    </div>
                </section>

                <section class="rpm-settings-group">
                    <h4 class="rpm-settings-title">
                        <i class="fa-solid fa-sliders" aria-hidden="true"></i>
                        ${esc(tr('set.group.samplers'))}
                    </h4>
                    <span class="settings-hint rpm-group-hint">${esc(tr('set.samplers.hint'))}</span>
                    <div class="rpm-sampler-grid">
                        ${renderNumberField(ctx, 'localMinP', 'Min-P')}
                        ${renderNumberField(ctx, 'localDryMultiplier', 'DRY Multiplier')}
                        ${renderNumberField(ctx, 'localDryBase', 'DRY Base')}
                        ${renderNumberField(ctx, 'localDryAllowedLength', 'DRY Allowed Length')}
                        ${renderNumberField(ctx, 'localXtcProbability', 'XTC Probability')}
                        ${renderNumberField(ctx, 'localXtcThreshold', 'XTC Threshold')}
                        ${renderNumberField(ctx, 'localTopNSigma', 'Top-nσ')}
                        ${renderNumberField(ctx, 'localAdaptiveTarget', 'Adaptive-P Target', tr('set.adaptive.hint'))}
                        ${renderNumberField(ctx, 'localSoftLogitBias', 'Soft Logit Bias', tr('set.logitBias.hint'))}
                    </div>
                </section>

                <section class="rpm-settings-group">
                    <h4 class="rpm-settings-title">
                        <i class="fa-solid fa-cubes" aria-hidden="true"></i>
                        ${esc(tr('set.group.modules'))}
                    </h4>
                    ${renderSwitchRow(
                        ctx,
                        'enableRouting',
                        tr('set.mod.routing.label'),
                        tr('set.mod.routing.hint'),
                        getBool(ctx, 'enableRouting'),
                    )}
                    ${renderSwitchRow(
                        ctx,
                        'enableScribe',
                        tr('set.mod.scribe.label'),
                        tr('set.mod.scribe.hint'),
                        getBool(ctx, 'enableScribe'),
                    )}
                    ${renderSwitchRow(
                        ctx,
                        'enablePresenceBlock',
                        tr('set.mod.presence.label'),
                        tr('set.mod.presence.hint'),
                        getBool(ctx, 'enablePresenceBlock'),
                        true,
                    )}
                    ${renderSwitchRow(
                        ctx,
                        'enableCastingOracle',
                        tr('set.mod.oracle.label'),
                        tr('set.mod.oracle.hint'),
                        getBool(ctx, 'enableCastingOracle'),
                    )}
                    ${renderSwitchRow(
                        ctx,
                        'enableSlopAuditor',
                        tr('set.mod.slop.label'),
                        tr('set.mod.slop.hint'),
                        getBool(ctx, 'enableSlopAuditor'),
                    )}
                    ${renderSwitchRow(
                        ctx,
                        'enableShowrunner',
                        tr('set.mod.showrunner.label'),
                        tr('set.mod.showrunner.hint'),
                        getBool(ctx, 'enableShowrunner'),
                    )}
                    ${renderSwitchRow(
                        ctx,
                        'enableResearch',
                        tr('set.mod.research.label'),
                        tr('set.mod.research.hint'),
                        getBool(ctx, 'enableResearch'),
                    )}
                    ${renderSwitchRow(
                        ctx,
                        'enableHistoryTrim',
                        tr('set.mod.trim.label'),
                        tr('set.mod.trim.hint'),
                        getBool(ctx, 'enableHistoryTrim'),
                    )}
                    ${renderSwitchRow(
                        ctx,
                        'enableHistoryScrub',
                        tr('set.mod.scrub.label'),
                        tr('set.mod.scrub.hint'),
                        getBool(ctx, 'enableHistoryScrub'),
                    )}
                    ${renderSwitchRow(
                        ctx,
                        'enableSwipeLearning',
                        tr('set.mod.learn.label'),
                        tr('set.mod.learn.hint'),
                        getBool(ctx, 'enableSwipeLearning'),
                    )}
                </section>
            </div>
        `;

        // Bind UI language selector (live re-render Settings + GM screen)
        const langSelect = el.querySelector<HTMLSelectElement>('[data-rpm-select="uiLanguage"]');
        if (langSelect) {
            langSelect.value = uiLangSetting;
            langSelect.addEventListener('change', () => {
                ctx.settings.set('uiLanguage', langSelect.value);
                renderInto(el);
                onLanguageChanged?.();
            });
            if (typeof ctx.CoreAPI?.initCustomSelect === 'function') {
                ctx.CoreAPI.initCustomSelect(langSelect);
            }
        }

        // Bind boolean switches
        const statusEl = el.querySelector<HTMLElement>('[data-rpm-status]');
        const checkStatus = async () => {
            if (!statusEl) return;
            statusEl.textContent = '…';
            type Probe = { ok: boolean; detail: string } | null;
            const local = await ctx.server
                .call<{ linux: Probe; linuxPaused: boolean; mac: Probe }>(ROUTES.status)
                .catch(() => null);
            const hasWeb = ctx.commands.list().some((c) => c.id === 'web-search.status');
            const web = hasWeb
                ? ((await ctx.commands.run('web-search.status', {})) as { source: string; ready: boolean; missing: string } | undefined)
                : undefined;
            const line = (label: string, probe: Probe, extra = '') =>
                !probe
                    ? `➖ ${label}: ${tr('set.status.off')}`
                    : `${probe.ok ? '✅' : '❌'} ${label}: ${probe.detail}${extra}`;
            const lines = [
                line(tr('set.status.linux'), local?.linux ?? null, local?.linuxPaused ? ` (${tr('set.status.paused')})` : ''),
                line(tr('set.status.mac'), local?.mac ?? null),
                !hasWeb
                    ? `➖ ${tr('set.status.web')}: ${tr('set.status.webMissing')}`
                    : web?.ready
                      ? `✅ ${tr('set.status.web')}: ${web.source}`
                      : `❌ ${tr('set.status.web')}: ${web?.missing || '?'}`,
            ];
            statusEl.innerHTML = lines.map((l) => esc(l)).join('<br>');
        };
        el.querySelector('[data-rpm-status-check]')?.addEventListener('click', () => void checkStatus());
        void checkStatus();

        for (const input of el.querySelectorAll<HTMLInputElement>('[data-rpm-bool]')) {
            const key = input.dataset.rpmBool as keyof MaestroSettings | undefined;
            if (!key) continue;
            input.addEventListener('change', () => {
                ctx.settings.set(key, input.checked);
            });
        }

        // Bind text inputs
        for (const input of el.querySelectorAll<HTMLInputElement>('[data-rpm-text]')) {
            const key = input.dataset.rpmText as keyof MaestroSettings | undefined;
            if (!key) continue;
            input.addEventListener('change', () => {
                ctx.settings.set(key, input.value.trim());
            });
        }

        // Bind numeric inputs
        for (const input of el.querySelectorAll<HTMLInputElement>('[data-rpm-num]')) {
            const key = input.dataset.rpmNum as keyof MaestroSettings | undefined;
            if (!key) continue;
            input.addEventListener('change', () => {
                const clamped = clampNumber(key, input.value);
                input.value = String(clamped);
                ctx.settings.set(key, clamped);
            });
        }

        // Bind context budget range slider
        const rangeInput = el.querySelector<HTMLInputElement>('[data-rpm-range="contextBudgetTokens"]');
        const budgetValEl = el.querySelector<HTMLElement>('[data-rpm-budget-val]');
        if (rangeInput) {
            const syncBudgetLabel = (raw: string) => {
                const val = clampNumber('contextBudgetTokens', raw);
                if (budgetValEl) {
                    budgetValEl.textContent = tr('set.budget.unit', { k: Math.round(val / 1000) });
                }
                return val;
            };
            rangeInput.addEventListener('input', () => {
                syncBudgetLabel(rangeInput.value);
            });
            rangeInput.addEventListener('change', () => {
                const val = syncBudgetLabel(rangeInput.value);
                ctx.settings.set('contextBudgetTokens', val);
            });
        }

        // Bind culturePool select
        const cultureSelect = el.querySelector<HTMLSelectElement>('[data-rpm-select="culturePool"]');
        if (cultureSelect) {
            cultureSelect.value = currentCulture;
            cultureSelect.addEventListener('change', () => {
                ctx.settings.set('culturePool', cultureSelect.value);
            });
            if (typeof ctx.CoreAPI?.initCustomSelect === 'function') {
                ctx.CoreAPI.initCustomSelect(cultureSelect);
            }
        }

        // Wire native Sigma connectionSelect pickers
        for (const key of ['scribeProfile', 'showrunnerProfile'] as const) {
            const selectEl = el.querySelector<HTMLSelectElement>(`[data-rpm-conn="${key}"]`);
            const goneEl = el.querySelector<HTMLElement>(`[data-rpm-conn-gone="${key}"]`);
            if (!selectEl) continue;
            void ctx.ui.connectionSelect(selectEl, { key }).then(({ gone }) => {
                if (goneEl) goneEl.classList.toggle('cl-hidden', !gone);
            });
        }
    }

    ctx.ui.addSettingsSection((el: HTMLElement) => {
        renderInto(el);
    });
}
