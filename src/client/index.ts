import type { ClientExtension, ExtensionContext } from 'sigma-extensions';
import { EXT_ID, ROUTES, STATE_UPDATE_FIELD } from '../shared/constants.ts';
import { resolveUiLang } from '../shared/i18n.ts';
import type { GoldenTurnRow, MaestroChatStatePayload } from '../shared/types.ts';
import { registerActions } from './actions.ts';
import type { ClientRuntime } from './actions.ts';
import { registerGmWindow } from './gm-window.ts';
import type { GmWindowHandle } from './gm-window.ts';
import { registerNextBeatsWindow } from './next-beats-window.ts';
import { registerSettings } from './settings.ts';
import { registerSlopSelection } from './slop-selection.ts';

function goldenKey(seq: number, digest: string): string {
    return `${seq}:${digest}`;
}

function setsEqual(a: Set<string> | undefined, b: Set<string>): boolean {
    if (!a) return b.size === 0;
    if (a.size !== b.size) return false;
    for (const item of a) {
        if (!b.has(item)) return false;
    }
    return true;
}

let cleanupFns: Array<() => void> = [];

const extension: ClientExtension = {
    init(ctx: ExtensionContext) {
        cleanupFns = [];

        let currentChatId: string | null = null;
        let syncCounter = 0;
        const localModeByChat = new Map<string, boolean>();
        const goldenKeysByChat = new Map<string, Set<string>>();
        let gmWindow: GmWindowHandle | null = null;
        // Showrunner searches already handed to web-search (chat:seq:digest:query), so a re-read never repeats one
        const researched = new Set<string>();

        // The Showrunner's research runs through the web-search extension's command, only for the reply it read
        const runResearch = (payload: MaestroChatStatePayload) => {
            const query = payload.fronts?.fronts.research;
            if (!query || ctx.settings.get('enableResearch') === false) return;
            if (payload.fronts!.seq !== payload.anchorSeq || payload.fronts!.digest !== payload.anchorDigest) return;
            const key = `${payload.chatId}:${payload.anchorSeq}:${payload.anchorDigest}:${query}`;
            if (researched.has(key)) return;
            if (!ctx.commands.list().some((c) => c.id === 'web-search.search')) return;
            researched.add(key);
            void ctx.commands.run('web-search.search', { chatId: payload.chatId, query });
        };

        const runtime: ClientRuntime = {
            getUiLang: () => resolveUiLang(ctx.settings.get('uiLanguage')),
            getCurrentChatId: () => currentChatId,
            getLocalMode: (chatId) => (chatId ? Boolean(localModeByChat.get(chatId)) : false),
            setLocalMode: (chatId, enabled) => {
                localModeByChat.set(chatId, enabled);
            },
            isGolden: (chatId, seq, digest) => {
                const set = goldenKeysByChat.get(chatId);
                return set ? set.has(goldenKey(seq, digest)) : false;
            },
            setGoldenTurns: (chatId, turns) => {
                const nextSet = new Set<string>(turns.map((t) => goldenKey(t.seq, t.digest)));
                goldenKeysByChat.set(chatId, nextSet);
            },
            ingestState: (payload) => {
                if (!payload) return;
                runResearch(payload);
                const prevLocal = localModeByChat.get(payload.chatId);
                localModeByChat.set(payload.chatId, Boolean(payload.localMode));

                const nextGolden = new Set<string>(
                    (payload.goldenTurns ?? []).map((t: GoldenTurnRow) =>
                        goldenKey(t.seq, t.digest),
                    ),
                );
                const prevGolden = goldenKeysByChat.get(payload.chatId);
                const goldenChanged = !setsEqual(prevGolden, nextGolden);
                goldenKeysByChat.set(payload.chatId, nextGolden);

                if (prevLocal !== Boolean(payload.localMode)) {
                    ctx.ui.refresh('composer.action');
                }
                if (goldenChanged && payload.chatId === currentChatId) {
                    ctx.messages.repaint();
                }
            },
            syncChat: async (chatId) => {
                if (!chatId) return null;
                const token = ++syncCounter;
                try {
                    const payload = await ctx.server.call<MaestroChatStatePayload>(
                        ROUTES.chatState(chatId),
                    );
                    if (token !== syncCounter && chatId !== currentChatId) return null;
                    runtime.ingestState(payload);
                    ctx.ui.refresh('composer.action');
                    return payload;
                } catch {
                    return null;
                }
            },
            notifyStateChanged: (chatId) => {
                if (gmWindow?.isOpen() && gmWindow.chatId() === chatId) {
                    gmWindow.reloadSoon();
                }
            },
        };

        registerSettings(ctx, () => {
            gmWindow?.repaint();
            ctx.messages.repaint();
        });
        cleanupFns.push(...registerActions(ctx, runtime));
        cleanupFns.push(registerSlopSelection(ctx, runtime));
        gmWindow = registerGmWindow(ctx, runtime);
        const nextBeatsWin = registerNextBeatsWindow(ctx, runtime);
        cleanupFns.push(() => {
            nextBeatsWin.dispose();
            gmWindow?.dispose();
            gmWindow = null;
        });

        // Conversation switched: keep composer toggle, golden-turn badges & open GM screen synced
        const onConversationChanged = ({ chatId }: Readonly<{ chatId: string | null }>) => {
            currentChatId = chatId;
            ctx.ui.refresh('composer.action');
            if (gmWindow?.isOpen()) {
                if (chatId !== gmWindow.chatId()) {
                    void gmWindow.show(chatId);
                }
            } else if (chatId) {
                void runtime.syncChat(chatId);
            }
        };
        ctx.events.on('conversation.changed', onConversationChanged);
        cleanupFns.push(() => ctx.events.off('conversation.changed', onConversationChanged));

        // Server reported RP Maestro state updates via ctx.report({ entity: 'chat', op: 'updated', fields: ['rp-maestro.state'] })
        const onChatUpdated = ({
            ids,
            fields,
        }: Readonly<{ ids: readonly string[]; fields: readonly string[] }>) => {
            const relevant =
                fields.includes(STATE_UPDATE_FIELD) ||
                fields.some((f) => f.startsWith(`${EXT_ID}.`));
            if (!relevant) return;

            if (gmWindow?.isOpen()) {
                const openId = gmWindow.chatId();
                if (openId && ids.includes(openId)) {
                    void gmWindow.reload();
                    return;
                }
            }
            if (currentChatId && ids.includes(currentChatId)) {
                void runtime.syncChat(currentChatId);
            }
        };
        ctx.events.on('chat.updated', onChatUpdated);
        cleanupFns.push(() => ctx.events.off('chat.updated', onChatUpdated));

        // Message swiped: digest changes -> re-resolve timeline snapshot & Golden Turn star badges
        const onMessageSwiped = ({ chatId, seq }: Readonly<{ chatId: string; seq: number }>) => {
            if (gmWindow?.isOpen() && gmWindow.chatId() === chatId) {
                gmWindow.reloadSoon();
            } else if (chatId === currentChatId) {
                void runtime.syncChat(chatId).then(() => {
                    ctx.messages.repaint(seq);
                });
            }
        };
        ctx.events.on('message.swiped', onMessageSwiped);
        cleanupFns.push(() => ctx.events.off('message.swiped', onMessageSwiped));

        // Message mutations while GM Screen is open
        const onMessageMutated = ({ chatId }: Readonly<{ chatId: string | null }>) => {
            if (chatId && gmWindow?.isOpen() && gmWindow.chatId() === chatId) {
                gmWindow.reloadSoon();
            }
        };
        for (const evName of ['message.created', 'message.updated', 'message.deleted'] as const) {
            ctx.events.on(evName, onMessageMutated);
            cleanupFns.push(() => ctx.events.off(evName, onMessageMutated));
        }

        // Library resync / reconnect
        const onLibraryChanged = () => {
            if (gmWindow?.isOpen()) {
                gmWindow.reloadSoon();
            } else if (currentChatId) {
                void runtime.syncChat(currentChatId);
            }
        };
        ctx.events.on('library.changed', onLibraryChanged);
        cleanupFns.push(() => ctx.events.off('library.changed', onLibraryChanged));

        // Settings updated elsewhere (including live UI language changes)
        const onSettingsChanged = ({
            keys,
            all,
        }: Readonly<{ keys: readonly string[]; all: boolean }>) => {
            const langChanged = all || keys.includes(`ext:${EXT_ID}:uiLanguage`);
            if (langChanged) {
                gmWindow?.repaint();
                ctx.messages.repaint();
            }
            if (!all && !keys.some((k) => k.startsWith(`ext:${EXT_ID}:`))) return;
            if (gmWindow?.isOpen()) {
                gmWindow.reloadSoon();
            }
        };
        ctx.events.on('settings.changed', onSettingsChanged);
        cleanupFns.push(() => ctx.events.off('settings.changed', onSettingsChanged));

        cleanupFns.push(() => {
            localModeByChat.clear();
            goldenKeysByChat.clear();
            currentChatId = null;
        });
    },

    dispose() {
        for (const fn of cleanupFns.splice(0)) {
            try {
                fn();
            } catch {
                // ignore teardown errors
            }
        }
    },
};

export default extension;
