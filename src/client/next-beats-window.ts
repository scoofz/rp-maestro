import type { Dialog, ExtensionContext } from 'sigma-extensions';
import { ROUTES } from '../shared/constants.ts';
import { t, type I18nKey } from '../shared/i18n.ts';
import type { NextBeatStyle, NextBeatSuggestion } from '../shared/types.ts';
import { escapeHtml, showToast, type ClientRuntime } from './actions.ts';

const STYLE_ID = 'rpm-next-beats-style';

const BEATS_CSS = `
.rpm-beats-panel {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 4px 2px;
}
.rpm-beats-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
}
.rpm-beats-lens {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: 8px;
    border: 1px solid var(--cl-border, rgba(255, 255, 255, 0.14));
    background: var(--cl-surface, rgba(255, 255, 255, 0.04));
    color: var(--cl-text, #f0f2f8);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
}
.rpm-beats-lens.is-active {
    border-color: var(--cl-accent, #6ea8fe);
    background: rgba(110, 168, 254, 0.16);
}
.rpm-beats-refresh {
    margin-left: auto;
}
.rpm-beats-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
}
.rpm-beat-card {
    border: 1px solid var(--cl-border, rgba(255, 255, 255, 0.12));
    background: var(--cl-surface-raised, rgba(255, 255, 255, 0.03));
    border-radius: 10px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
}
.rpm-beat-title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 700;
}
.rpm-beat-body {
    font-size: 13px;
    line-height: 1.45;
    opacity: 0.92;
}
.rpm-beat-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
}
.rpm-beats-status {
    padding: 16px 8px;
    text-align: center;
    font-size: 13px;
    opacity: 0.8;
}
.rpm-beats-status.is-error {
    color: var(--cl-danger, #ff7b7b);
    opacity: 1;
}
`;

const LENSES: ReadonlyArray<{ id: NextBeatStyle; icon: string; key: I18nKey }> = [
    { id: 'stakes', icon: 'fa-arrow-trend-up', key: 'beats.style.stakes' },
    { id: 'crossroads', icon: 'fa-signs-post', key: 'beats.style.crossroads' },
    { id: 'character', icon: 'fa-masks-theater', key: 'beats.style.character' },
    { id: 'twist', icon: 'fa-bolt', key: 'beats.style.twist' },
];

export interface NextBeatsWindowHandle {
    open(chatId: string): void;
    dispose(): void;
}

interface NextBeatsApiResponse {
    ok?: boolean;
    style?: NextBeatStyle;
    beats?: NextBeatSuggestion[];
    error?: string;
}

export function registerNextBeatsWindow(
    ctx: ExtensionContext,
    runtime: ClientRuntime,
): NextBeatsWindowHandle {
    const esc = (v: unknown) => escapeHtml(ctx, v);
    const tr = (key: I18nKey, vars?: Record<string, string | number>) =>
        t(runtime.getUiLang(), key, vars);

    let styleEl: HTMLStyleElement | null = null;
    if (typeof document !== 'undefined' && document.head) {
        styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = STYLE_ID;
            styleEl.textContent = BEATS_CSS;
            document.head.appendChild(styleEl);
        }
    }

    let dialog: Dialog | null = null;
    if (typeof ctx.ui?.dialog === 'function') {
        dialog = ctx.ui.dialog({
            id: 'next-beats',
            label: tr('beats.winTitle'),
            icon: 'fa-compass',
            size: true,
            min: { w: 420, h: 320 },
        });
    }

    let activeChatId: string | null = null;
    let activeStyle: NextBeatStyle = 'stakes';
    let beats: NextBeatSuggestion[] = [];
    let loading = false;
    let errorMsg: string | null = null;
    let reqSeq = 0;

    function renderInto(body: HTMLElement | null): void {
        if (!body) return;
        const lensButtons = LENSES.map(
            (l) => `
            <button type="button" class="rpm-beats-lens ${activeStyle === l.id ? 'is-active' : ''}" data-rpm-beat-style="${l.id}" ${loading ? 'disabled' : ''}>
                <i class="fa-solid ${l.icon}" aria-hidden="true"></i>
                <span>${esc(tr(l.key))}</span>
            </button>`,
        ).join('');

        let content = '';
        if (loading) {
            content = `<div class="rpm-beats-status"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> ${esc(tr('beats.loading'))}</div>`;
        } else if (errorMsg) {
            content = `<div class="rpm-beats-status is-error">${esc(tr('beats.error', { error: errorMsg }))}</div>`;
        } else if (!beats.length) {
            content = `<div class="rpm-beats-status">${esc(tr('beats.empty'))}</div>`;
        } else {
            content = `<div class="rpm-beats-list">${beats
                .map(
                    (b, idx) => `
                <article class="rpm-beat-card">
                    <div class="rpm-beat-title"><span>${esc(b.emoji)}</span><span>${esc(b.title)}</span></div>
                    <div class="rpm-beat-body">${esc(b.beat)}</div>
                    <div class="rpm-beat-actions">
                        <button type="button" class="rpm-beats-lens is-active" data-rpm-beat-arm="${idx}">
                            <i class="fa-solid fa-bullhorn" aria-hidden="true"></i>
                            <span>${esc(tr('beats.armBtn'))}</span>
                        </button>
                        <button type="button" class="rpm-beats-lens" data-rpm-beat-draft="${idx}">
                            <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
                            <span>${esc(tr('beats.draftBtn'))}</span>
                        </button>
                    </div>
                </article>`,
                )
                .join('')}</div>`;
        }

        body.innerHTML = `
            <div class="rpm-beats-panel">
                <div class="rpm-beats-bar">
                    ${lensButtons}
                    <button type="button" class="rpm-beats-lens rpm-beats-refresh" data-rpm-beat-refresh="1" ${loading ? 'disabled' : ''}>
                        <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                        <span>${esc(tr('beats.refresh'))}</span>
                    </button>
                </div>
                ${content}
            </div>
        `;
    }

    async function fetchBeats(chatId: string, style: NextBeatStyle, body: HTMLElement | null): Promise<void> {
        const mySeq = ++reqSeq;
        activeStyle = style;
        loading = true;
        errorMsg = null;
        renderInto(body);

        try {
            const res = await ctx.server.call<NextBeatsApiResponse>(ROUTES.nextBeats(chatId), 'POST', {
                style,
            });
            if (mySeq !== reqSeq) return;
            beats = Array.isArray(res?.beats) ? res.beats : [];
        } catch (err) {
            if (mySeq !== reqSeq) return;
            beats = [];
            errorMsg = err instanceof Error ? err.message : String(err);
        } finally {
            if (mySeq === reqSeq) {
                loading = false;
                renderInto(body);
            }
        }
    }

    function bindBody(body: HTMLElement, chatId: string): void {
        body.addEventListener('click', (ev) => {
            const target = ev.target as HTMLElement | null;
            if (!target || typeof target.closest !== 'function') return;

            const styleBtn = target.closest<HTMLElement>('[data-rpm-beat-style]');
            if (styleBtn) {
                const nextStyle = styleBtn.dataset.rpmBeatStyle as NextBeatStyle;
                if (nextStyle && !loading) {
                    void fetchBeats(chatId, nextStyle, body);
                }
                return;
            }

            if (target.closest('[data-rpm-beat-refresh]') && !loading) {
                void fetchBeats(chatId, activeStyle, body);
                return;
            }

            const armBtn = target.closest<HTMLElement>('[data-rpm-beat-arm]');
            if (armBtn) {
                const idx = Number(armBtn.dataset.rpmBeatArm);
                const beat = beats[idx];
                if (!beat) return;
                void (async () => {
                    try {
                        await ctx.server.call(ROUTES.directive(chatId), 'POST', {
                            text: beat.directive || beat.beat,
                        });
                        runtime.notifyStateChanged(chatId);
                        showToast(ctx, tr('beats.armedToast'), 'success');
                        await dialog?.close();
                    } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err);
                        showToast(ctx, `${tr('action.nextBeats')}: ${msg}`, 'error');
                    }
                })();
                return;
            }

            const draftBtn = target.closest<HTMLElement>('[data-rpm-beat-draft]');
            if (draftBtn) {
                const idx = Number(draftBtn.dataset.rpmBeatDraft);
                const beat = beats[idx];
                if (!beat) return;
                void (async () => {
                    try {
                        await ctx.commands.run('chat.compose', {
                            text: beat.beat,
                            mode: 'replace',
                        });
                        showToast(ctx, tr('beats.draftedToast'), 'success');
                        await dialog?.close();
                    } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err);
                        showToast(ctx, `${tr('action.nextBeats')}: ${msg}`, 'error');
                    }
                })();
            }
        });
    }

    function open(chatId: string): void {
        if (!dialog || !chatId) return;
        activeChatId = chatId;
        const body = dialog.open({ title: tr('beats.winTitle') });
        bindBody(body, chatId);
        void fetchBeats(chatId, activeStyle, body);
    }

    // Composer action button (Sigma API 2.13: no pressed() on composer actions)
    ctx.ui.addAction('composer', {
        id: 'maestro-next-beats',
        label: tr('action.nextBeats'),
        icon: 'fa-compass',
        when: ({ chatId }) => Boolean(chatId),
        run: ({ chatId }) => {
            if (chatId) open(chatId);
        },
    });

    return {
        open,
        dispose() {
            reqSeq++;
            if (dialog?.isOpen()) {
                void dialog.close();
            }
            activeChatId = null;
            styleEl?.remove();
        },
    };
}
