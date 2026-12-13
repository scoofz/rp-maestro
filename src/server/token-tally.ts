import type { PromptMessage, ServerContext } from 'sigma-extensions';
import { STATE_UPDATE_FIELD } from '../shared/constants.ts';
import type { TokenTally } from '../shared/types.ts';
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
export function registerTokenTally(ctx: ServerContext): void {
    const pending = new Map<string, number>();

    // last of all prompt hooks, so the trimmed prompt that is actually sent is the one counted
    ctx.hooks.add(
        'prompt.final',
        (messages, facts) => {
            if (!facts.dryRun && facts.chatId && !getChatSlot(ctx, facts.db, facts.chatId).localMode) {
                pending.set(facts.chatId, promptTokens(messages));
            }
            return messages;
        },
        { priority: -1000 },
    );

    ctx.hooks.add('reply.final', (text, facts) => {
        if (facts.surface !== 'chat' || !facts.chatId || !pending.has(facts.chatId)) return text;
        const prompt = pending.get(facts.chatId)!;
        pending.delete(facts.chatId);
        try {
            const slot = getChatSlot(ctx, facts.db, facts.chatId);
            setChatSlot(ctx, facts.db, facts.chatId, { tokens: addTurn(slot.tokens, prompt, estimateTokens(text)) });
            ctx.report(facts.db, { entity: 'chat', op: 'updated', ids: [facts.chatId], fields: [STATE_UPDATE_FIELD] });
        } catch {
            // never block reply delivery on a counter
        }
        return text;
    });
}
