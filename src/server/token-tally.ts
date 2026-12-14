import type { PromptMessage, ServerContext } from 'sigma-extensions';
import { STATE_UPDATE_FIELD } from '../shared/constants.ts';
import type { RouteInfo, TokenTally } from '../shared/types.ts';
import { getChatSlot, setChatSlot } from './db.ts';

// ponytail: chars/4, the same estimate Sigma's own chips use; the OpenAI adapter streams without
// usage, so there is no real figure to read. Swap in reported usage if Sigma ever stores it.
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export function promptTokens(messages: PromptMessage[]): number {
    return messages.reduce((n, m) => n + estimateTokens(typeof m.content === 'string' ? m.content : ''), 0);
}

export function addTurn(tally: TokenTally | undefined, prompt: number, completion: number, now = Date.now()): TokenTally {
    const t = tally ?? { turns: 0, prompt: 0, completion: 0, lastPrompt: 0, lastCompletion: 0, since: now };
    return {
        turns: t.turns + 1,
        prompt: t.prompt + prompt,
        completion: t.completion + completion,
        lastPrompt: prompt,
        lastCompletion: completion,
        since: t.since,
    };
}

/** Counts what each real chat send costs the cloud model: the final prompt, then the reply. */
export function registerTokenTally(
    ctx: ServerContext,
    getLastRoute?: (chatId: string) => RouteInfo | null,
): void {
    const pending = new Map<string, { prompt: number; at: number }>();

    // last of all prompt hooks, so the trimmed prompt that is actually sent is the one counted
    ctx.hooks.add(
        'prompt.final',
        (messages, facts) => {
            if (!facts.chatId || facts.dryRun) return messages;
            if (facts.trigger === 'impersonate' || getChatSlot(ctx, facts.db, facts.chatId).localMode) {
                pending.delete(facts.chatId);
                return messages;
            }
            pending.set(facts.chatId, { prompt: promptTokens(messages), at: Date.now() });
            return messages;
        },
        { priority: -1000 },
    );

    ctx.hooks.add('reply.final', (text, facts) => {
        if (facts.surface !== 'chat' || !facts.chatId || !pending.has(facts.chatId)) return text;
        const entry = pending.get(facts.chatId)!;
        pending.delete(facts.chatId);
        // Skip if this reply actually ran on local Linux (failover or local mode)
        const route = getLastRoute?.(facts.chatId);
        if (route && route.timestamp >= entry.at - 1000 && route.route !== 'nanogpt') {
            return text;
        }
        try {
            const slot = getChatSlot(ctx, facts.db, facts.chatId);
            setChatSlot(ctx, facts.db, facts.chatId, {
                tokens: addTurn(slot.tokens, entry.prompt, estimateTokens(text)),
            });
            ctx.report(facts.db, { entity: 'chat', op: 'updated', ids: [facts.chatId], fields: [STATE_UPDATE_FIELD] });
        } catch {
            // never block reply delivery on a counter
        }
        return text;
    });
}
