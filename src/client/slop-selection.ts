import type { ExtensionContext } from 'sigma-extensions';
import { ROUTES } from '../shared/constants.ts';
import { t } from '../shared/i18n.ts';
import { showToast, type ClientRuntime } from './actions.ts';

const STYLE_ID = 'rpm-slop-selection-style';
const MIN_PHRASE_LEN = 3;
const MAX_PHRASE_LEN = 120;

const POPUP_CSS = `
.rpm-slop-pop {
    position: fixed;
    z-index: 9999;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    border-radius: 999px;
    border: 1px solid var(--cl-border, rgba(255, 255, 255, 0.16));
    background: var(--cl-surface-raised, #1c1e26);
    color: var(--cl-text, #f0f2f8);
    font-size: 12px;
    font-weight: 600;
    line-height: 1.2;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
    transition: transform 0.12s ease, opacity 0.12s ease, border-color 0.12s ease;
}
.rpm-slop-pop:hover {
    border-color: var(--cl-danger, #e55353);
    color: var(--cl-danger, #ff7b7b);
    transform: translateY(-1px);
}
.rpm-slop-pop.rpm-hidden {
    display: none;
}
`;

export function cleanSelectedSlopPhrase(raw: string): string {
    const cleaned = String(raw || '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim()
        .replace(/^[*_"«»“”'‘’`(\[\s]+/, '')
        .replace(/[*_"«»“”'‘’`)\],.;:!?\s]+$/, '')
        .trim();
    if (cleaned.length < MIN_PHRASE_LEN || cleaned.length > MAX_PHRASE_LEN) return '';
    return cleaned;
}

function closestAssistantBubbleText(node: Node | null): Element | null {
    if (!node) return null;
    const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
    if (!el || typeof el.closest !== 'function') return null;
    const textEl = el.closest('.chat-conv-msg-text');
    if (!textEl) return null;
    const msgEl = textEl.closest('.chat-conv-msg');
    if (!msgEl || msgEl.classList.contains('user')) return null;
    return textEl;
}

/**
 * Floating 1-click "Flag as slop" pill when the user highlights text inside an assistant bubble.
 */
export function registerSlopSelection(
    ctx: ExtensionContext,
    runtime: ClientRuntime,
): () => void {
    if (
        typeof document === 'undefined' ||
        typeof window === 'undefined' ||
        typeof document.addEventListener !== 'function'
    ) {
        return () => {};
    }

    let styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
    if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ID;
        styleEl.textContent = POPUP_CSS;
        document.head?.appendChild(styleEl);
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rpm-slop-pop rpm-hidden';
    document.body?.appendChild(btn);

    let activePhrase = '';
    let pendingTimer: ReturnType<typeof setTimeout> | null = null;
    let busy = false;

    const tr = (key: Parameters<typeof t>[1], vars?: Record<string, string | number>) =>
        t(runtime.getUiLang(), key, vars);

    const hide = () => {
        activePhrase = '';
        btn.classList.add('rpm-hidden');
    };

    const updateFromSelection = () => {
        if (busy) return;
        const chatId = runtime.getCurrentChatId();
        if (!chatId) {
            hide();
            return;
        }
        const sel = window.getSelection?.();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
            hide();
            return;
        }
        const range = sel.getRangeAt(0);
        const startBubble = closestAssistantBubbleText(range.startContainer);
        const endBubble = closestAssistantBubbleText(range.endContainer);
        if (!startBubble || !endBubble || startBubble !== endBubble) {
            hide();
            return;
        }
        const phrase = cleanSelectedSlopPhrase(sel.toString());
        if (!phrase) {
            hide();
            return;
        }
        const rect = range.getBoundingClientRect();
        if (!rect || (rect.width === 0 && rect.height === 0)) {
            hide();
            return;
        }

        activePhrase = phrase;
        btn.innerHTML = `<i class="fa-solid fa-ban" aria-hidden="true"></i> <span>${tr('slop.flagSelectionBtn')}</span>`;
        btn.title = tr('slop.flagSelectionTitle', { phrase });
        btn.classList.remove('rpm-hidden');

        // Measure & position centered above the selection, clamped inside the viewport
        const popW = btn.offsetWidth || 140;
        const popH = btn.offsetHeight || 28;
        const vw = window.innerWidth || 1024;
        const margin = 8;
        const left = Math.max(margin, Math.min(vw - popW - margin, rect.left + rect.width / 2 - popW / 2));
        const top = rect.top > popH + 12 ? rect.top - popH - 8 : rect.bottom + 8;

        btn.style.left = `${Math.round(left)}px`;
        btn.style.top = `${Math.round(top)}px`;
    };

    const scheduleUpdate = () => {
        if (pendingTimer) clearTimeout(pendingTimer);
        pendingTimer = setTimeout(() => {
            pendingTimer = null;
            updateFromSelection();
        }, 70);
    };

    const onMouseDownBtn = (ev: MouseEvent) => {
        // Keep the browser selection alive until click finishes
        ev.preventDefault();
        ev.stopPropagation();
    };

    const onClickBtn = async (ev: MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        const phrase = activePhrase;
        const chatId = runtime.getCurrentChatId();
        if (!phrase || !chatId || busy) return;

        busy = true;
        hide();
        try {
            window.getSelection?.()?.removeAllRanges();
        } catch {
            // ignore
        }

        try {
            await ctx.server.call(ROUTES.slopBans(chatId), 'PATCH', { add: phrase });
            showToast(ctx, tr('toast.slopFlagged', { phrase }), 'success');
            runtime.notifyStateChanged(chatId);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            showToast(ctx, `Slop: ${msg}`, 'error');
        } finally {
            busy = false;
        }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') hide();
    };

    const onScroll = () => {
        if (!btn.classList.contains('rpm-hidden')) hide();
    };

    btn.addEventListener('mousedown', onMouseDownBtn);
    btn.addEventListener('click', onClickBtn);
    document.addEventListener('selectionchange', scheduleUpdate);
    document.addEventListener('mouseup', scheduleUpdate);
    document.addEventListener('keyup', scheduleUpdate);
    document.addEventListener('keydown', onKeyDown);
    if (typeof window.addEventListener === 'function') {
        window.addEventListener('scroll', onScroll, true);
    }

    return () => {
        if (pendingTimer) clearTimeout(pendingTimer);
        btn.removeEventListener('mousedown', onMouseDownBtn);
        btn.removeEventListener('click', onClickBtn);
        document.removeEventListener('selectionchange', scheduleUpdate);
        document.removeEventListener('mouseup', scheduleUpdate);
        document.removeEventListener('keyup', scheduleUpdate);
        document.removeEventListener('keydown', onKeyDown);
        if (typeof window.removeEventListener === 'function') {
            window.removeEventListener('scroll', onScroll, true);
        }
        btn.remove();
        styleEl?.remove();
    };
}
