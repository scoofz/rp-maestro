import type { ExtensionContext, Message } from 'sigma-extensions';
import { ROUTES } from '../shared/constants.ts';
import { t } from '../shared/i18n.ts';
import type { UiLang } from '../shared/i18n.ts';
import type { GoldenTurnRow, MaestroChatStatePayload } from '../shared/types.ts';

export interface ClientRuntime {
    getUiLang(): UiLang;
    getCurrentChatId(): string | null;
    getLocalMode(chatId: string | null): boolean;
    setLocalMode(chatId: string, enabled: boolean): void;
    isGolden(chatId: string, seq: number, digest: string): boolean;
    setGoldenTurns(chatId: string, turns: ReadonlyArray<GoldenTurnRow>): void;
    ingestState(payload: MaestroChatStatePayload | null): void;
    syncChat(chatId: string | null): Promise<MaestroChatStatePayload | null>;
    notifyStateChanged(chatId: string): void;
}

export interface ParsedComposerDirective {
    kind: 'cmd' | 'spotlight';
    directive: string;
    targetName?: string;
    remainingText: string;
}

export function buildSpotlightDirective(npcName: string): string {
    const clean = npcName.trim();
    return `Make ${clean} speak up, act, or react directly in this turn.`;
}

/**
 * Parses `/cmd <directive>` or `/spotlight <NPC>` either as the entire composer text
 * or on the final non-empty line of an RP message.
 */
export function parseComposerDirective(rawText: string): ParsedComposerDirective | null {
    if (typeof rawText !== 'string') return null;
    const trimmed = rawText.trim();
    if (!trimmed) return null;

    // Case 1: entire composer text starts with /cmd or /spotlight
    const fullMatch = /^\/(cmd|spotlight)\s+([\s\S]+)$/i.exec(trimmed);
    if (fullMatch) {
        const kind = fullMatch[1].toLowerCase() as 'cmd' | 'spotlight';
        const arg = fullMatch[2].trim();
        if (!arg) return null;
        if (kind === 'spotlight') {
            return {
                kind: 'spotlight',
                targetName: arg,
                directive: buildSpotlightDirective(arg),
                remainingText: '',
            };
        }
        return {
            kind: 'cmd',
            directive: arg,
            remainingText: '',
        };
    }

    // Case 2: trailing /cmd or /spotlight on the final non-empty line of an RP message
    const lines = rawText.split(/\r?\n/);
    let lastIdx = lines.length - 1;
    while (lastIdx >= 0 && !lines[lastIdx].trim()) {
        lastIdx--;
    }
    if (lastIdx <= 0) return null;

    const tailLine = lines[lastIdx].trim();
    const tailMatch = /^\/(cmd|spotlight)\s+(.+)$/i.exec(tailLine);
    if (!tailMatch) return null;

    const kind = tailMatch[1].toLowerCase() as 'cmd' | 'spotlight';
    const arg = tailMatch[2].trim();
    if (!arg) return null;

    const remainingText = lines.slice(0, lastIdx).join('\n').trimEnd();
    if (kind === 'spotlight') {
        return {
            kind: 'spotlight',
            targetName: arg,
            directive: buildSpotlightDirective(arg),
            remainingText,
        };
    }
    return {
        kind: 'cmd',
        directive: arg,
        remainingText,
    };
}

export function escapeHtml(ctx: ExtensionContext, value: unknown): string {
    const str = value == null ? '' : String(value);
    if (typeof ctx.CoreAPI?.escapeHtml === 'function') {
        return String(ctx.CoreAPI.escapeHtml(str));
    }
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function showToast(
    ctx: ExtensionContext,
    message: string,
    type: 'info' | 'success' | 'warning' | 'error' = 'info',
): void {
    if (typeof ctx.CoreAPI?.showToast === 'function') {
        ctx.CoreAPI.showToast(message, type);
    } else {
        ctx.log(`[${type}]`, message);
    }
}

export function isAssistantMessage(message: Readonly<Message> | null | undefined): boolean {
    return Boolean(message && !message.is_user && !message.is_system);
}

interface LocalModeResponse {
    ok?: boolean;
    localMode?: boolean;
    enabled?: boolean;
}

interface GoldenToggleResponse {
    ok?: boolean;
    pinned?: boolean;
    goldenTurns?: GoldenTurnRow[];
}

export function registerActions(ctx: ExtensionContext, runtime: ClientRuntime): Array<() => void> {
    const disposers: Array<() => void> = [];
    const initLang = runtime.getUiLang();

    async function toggleLocalMode(chatId: string, nextEnabled: boolean): Promise<void> {
        const lang = runtime.getUiLang();
        try {
            const res = await ctx.server.call<LocalModeResponse>(
                ROUTES.localMode(chatId),
                'POST',
                { localMode: nextEnabled },
            );
            const resolved =
                typeof res?.localMode === 'boolean'
                    ? res.localMode
                    : typeof res?.enabled === 'boolean'
                      ? res.enabled
                      : nextEnabled;
            runtime.setLocalMode(chatId, resolved);
            ctx.ui.refresh('composer.action');
            runtime.notifyStateChanged(chatId);
            showToast(ctx, t(lang, resolved ? 'toast.localOn' : 'toast.localOff'), 'info');
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            showToast(ctx, t(lang, 'toast.localErr', { error: msg }), 'error');
        }
    }

    // Two mutually exclusive composer.action buttons gated by when() (Sigma API 2.13 forbids pressed() on composer)
    ctx.ui.addAction('composer', {
        id: 'local-mode-off',
        label: t(initLang, 'action.localOff'),
        icon: 'fa-cloud',
        when: ({ chatId }) => Boolean(chatId) && !runtime.getLocalMode(chatId),
        run: ({ chatId }) => toggleLocalMode(chatId, true),
    });

    ctx.ui.addAction('composer', {
        id: 'local-mode-on',
        label: t(initLang, 'action.localOn'),
        icon: 'fa-lock',
        when: ({ chatId }) => Boolean(chatId) && runtime.getLocalMode(chatId),
        run: ({ chatId }) => toggleLocalMode(chatId, false),
    });

    // Assistant message action: toggle Golden Turn style anchor
    ctx.ui.addAction('message', {
        id: 'golden-toggle',
        label: t(initLang, 'action.goldenToggle'),
        icon: 'fa-star',
        when: ({ message }) => isAssistantMessage(message),
        run: async ({ chatId, seq, message }) => {
            const lang = runtime.getUiLang();
            const shownText = ctx.messages.shown(message);
            const digest = ctx.messages.digest(shownText);
            const wasPinned = runtime.isGolden(chatId, seq, digest);
            try {
                const res = await ctx.server.call<GoldenToggleResponse>(
                    ROUTES.goldenToggle(chatId),
                    'POST',
                    { seq, digest },
                );
                if (Array.isArray(res?.goldenTurns)) {
                    runtime.setGoldenTurns(chatId, res.goldenTurns);
                } else {
                    await runtime.syncChat(chatId);
                }
                ctx.messages.repaint(seq);
                runtime.notifyStateChanged(chatId);
                const nowPinned = typeof res?.pinned === 'boolean' ? res.pinned : !wasPinned;
                showToast(
                    ctx,
                    t(lang, nowPinned ? 'toast.goldenPinned' : 'toast.goldenUnpinned'),
                    'success',
                );
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                showToast(ctx, t(lang, 'toast.goldenErr', { error: msg }), 'error');
            }
        },
    });

    // Assistant message action: manually re-run Async Scribe at this message
    ctx.ui.addAction('message', {
        id: 'scribe-rerun',
        label: t(initLang, 'action.scribeRerun'),
        icon: 'fa-rotate',
        when: ({ message }) => isAssistantMessage(message),
        run: async ({ chatId, seq }) => {
            const lang = runtime.getUiLang();
            try {
                await ctx.server.call(ROUTES.scribeRun(chatId), 'POST', { seq, force: true });
                runtime.notifyStateChanged(chatId);
                showToast(ctx, t(lang, 'toast.scribeQueuedTurn', { seq }), 'info');
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                showToast(ctx, t(lang, 'toast.scribeErr', { error: msg }), 'error');
            }
        },
    });

    // Composer send hook: intercept `/cmd <directive>` and `/spotlight <NPC>`
    const uncompose = ctx.hooks.add('composer.send', async (text, { chatId }) => {
        const parsed = parseComposerDirective(text);
        if (!parsed || !chatId) return undefined;

        const lang = runtime.getUiLang();
        try {
            await ctx.server.call(ROUTES.directive(chatId), 'POST', { text: parsed.directive });
            runtime.notifyStateChanged(chatId);
            showToast(
                ctx,
                parsed.kind === 'spotlight'
                    ? t(lang, 'toast.spotlightArmed', { name: parsed.targetName || '' })
                    : t(lang, 'toast.directiveArmed'),
                'success',
            );
            return parsed.remainingText;
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            showToast(ctx, t(lang, 'toast.directiveErr', { error: msg }), 'error');
            return parsed.remainingText;
        }
    });
    disposers.push(uncompose);

    // Subtle inline badge on pinned Golden Turn messages
    const unenhance = ctx.hooks.add('message.enhance', ({ chatId, seq, el, message }) => {
        if (!el) return;
        const existing = el.querySelector<HTMLElement>('.rpm-golden-badge');
        if (!isAssistantMessage(message)) {
            existing?.remove();
            return;
        }
        const digest = ctx.messages.digest(ctx.messages.shown(message));
        const pinned = runtime.isGolden(chatId, seq, digest);
        if (!pinned) {
            existing?.remove();
            return;
        }
        const lang = runtime.getUiLang();
        const badgeText = t(lang, 'badge.golden');
        const badgeTitle = t(lang, 'badge.goldenTitle');
        if (existing) {
            existing.textContent = badgeText;
            existing.title = badgeTitle;
            return;
        }
        const badge = document.createElement('div');
        badge.className = 'rpm-golden-badge';
        badge.title = badgeTitle;
        badge.textContent = badgeText;
        el.appendChild(badge);
    });
    disposers.push(unenhance);

    return disposers;
}
