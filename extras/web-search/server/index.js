// SPDX-License-Identifier: AGPL-3.0-or-later
// Web Search, the server half: runs the search, keeps the result per chat, places it in the prompt.
// Ported from SillyTavern/Extension-WebSearch and SillyTavern's src/endpoints/search.js (AGPL-3.0).
import { DEFAULT_TRIGGERS, extractSearchQuery, joinWithinBudget } from '../client/query.js';

const TABLE = 'x_web_search_results';
const TIMEOUT_MS = 15_000;
const MAX_QUERY = 200;

// append-only: an entry that ran is never edited, a change is a new entry
export const migrations = [
    `CREATE TABLE x_web_search_results (
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        anchor TEXT NOT NULL,
        query TEXT NOT NULL,
        source TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, anchor, query));
    CREATE INDEX x_web_search_results_query ON x_web_search_results(query, source, created_at);`,
];

async function getJson(url, init) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
        const body = (await res.text().catch(() => '')).slice(0, 200);
        const err = new Error(`HTTP ${res.status}${body ? `: ${body}` : ''}`);
        err.status = res.status;
        throw err;
    }
    return res.json();
}

/** Each source answers the snippets worth reading, best first. */
export const SOURCES = {
    async searxng(query, s) {
        if (!s.searxngUrl) throw new Error('set the SearXNG URL in the extension settings');
        const url = new URL('search', s.searxngUrl.replace(/\/?$/, '/'));
        url.searchParams.set('q', query);
        url.searchParams.set('format', 'json');
        if (s.searxngPreferences) url.searchParams.set('preferences', s.searxngPreferences);
        let data;
        try {
            data = await getJson(url);
        } catch (err) {
            if (err.status === 403) throw new Error('SearXNG refused JSON: add "json" to search.formats in its settings.yml');
            throw err;
        }
        const bits = [];
        for (const a of data.answers ?? []) bits.push(typeof a === 'string' ? a : a?.answer);
        for (const box of data.infoboxes ?? []) bits.push(box?.content);
        for (const r of data.results ?? []) bits.push(r?.content);
        return bits;
    },
    async tavily(query, s) {
        if (!s.tavilyKey) throw new Error('set your Tavily API key in the extension settings');
        const data = await getJson('https://api.tavily.com/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.tavilyKey}` },
            body: JSON.stringify({ query, search_depth: 'basic', topic: 'general', include_answer: true, max_results: 10 }),
        });
        return [data.answer, ...(data.results ?? []).map((x) => `${x.title}\n${x.content}`)];
    },
    async serper(query, s) {
        if (!s.serperKey) throw new Error('set your Serper API key in the extension settings');
        const data = await getJson('https://google.serper.dev/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-KEY': s.serperKey },
            body: JSON.stringify({ q: query }),
        });
        const bits = [];
        if (data.answerBox) bits.push(`${data.answerBox.title ?? ''} ${data.answerBox.answer ?? data.answerBox.snippet ?? ''}`.trim());
        if (data.knowledgeGraph) {
            bits.push(`${data.knowledgeGraph.title ?? ''} ${data.knowledgeGraph.type ?? ''}`.trim());
            for (const [k, v] of Object.entries(data.knowledgeGraph.attributes ?? {})) bits.push(`${k}: ${v}`);
        }
        for (const x of data.organic ?? []) bits.push(x.snippet);
        for (const x of data.peopleAlsoAsk ?? []) bits.push(`${x.question} ${x.snippet}`);
        return bits;
    },
};

export function register(router, ctx) {
    const str = (db, key) => String(ctx.setting(db, key) ?? '').trim();
    const num = (db, key, min, max) => {
        const n = Number(ctx.setting(db, key));
        return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : ctx.manifest.settings[key];
    };
    const settingsOf = (db) => ({
        source: str(db, 'source'),
        searxngUrl: str(db, 'searxngUrl'),
        searxngPreferences: str(db, 'searxngPreferences'),
        tavilyKey: str(db, 'tavilyKey'),
        serperKey: str(db, 'serperKey'),
        budget: num(db, 'budget', 200, 20000),
        cacheMs: num(db, 'cacheHours', 0, 24 * 365) * 3_600_000,
    });
    const queryOpts = (db) => {
        const custom = str(db, 'triggerPhrases').split('\n').map((x) => x.trim()).filter(Boolean);
        return {
            useBackticks: ctx.setting(db, 'useBackticks') !== false,
            useTriggerPhrases: ctx.setting(db, 'useTriggerPhrases') === true,
            triggerPhrases: custom.length ? custom : DEFAULT_TRIGGERS,
            maxWords: num(db, 'maxWords', 1, 50),
        };
    };

    /** The search's text: this account's fresh copy of the same query, else the source asked once. */
    async function searchText(db, query) {
        const s = settingsOf(db);
        const fn = SOURCES[s.source];
        if (!fn) throw new Error(`unknown source "${s.source}"`);
        const hit = db
            .prepare(`SELECT text FROM ${TABLE} WHERE query = ? COLLATE NOCASE AND source = ? AND created_at > ? ORDER BY created_at DESC LIMIT 1`)
            .get(query, s.source, Date.now() - s.cacheMs);
        if (hit) return { text: hit.text, source: s.source, cached: true };
        const text = joinWithinBudget(await fn(query, s), s.budget);
        return { text, source: s.source, cached: false };
    }

    // the visible messages the prompt is written from, newest first
    const visibleUpTo = (db, chatId, lastSeq) =>
        ctx.stores.chats
            .listMessageRows(db, chatId)
            .filter((r) => r.seq <= lastSeq && ctx.prompt.visible(r.msg))
            .reverse();

    /**
     * POST { query, forNext }: search now and keep the result for this chat.
     * forNext false (the composer): tied to the message being sent, found again from its own words.
     * forNext true (a command, another extension): tied to the chat's newest message, so it serves the
     * next reply and leaves with that message if it is swiped or edited away.
     */
    router.post('/chats/:chatId/search', ctx.requireChat, async (req, res) => {
        const { chatId } = req.params;
        const query = String(req.body?.query ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY);
        if (!query) return res.status(400).json({ error: 'query is empty' });
        let anchor = '';
        if (req.body?.forNext) {
            const newest = visibleUpTo(req.db, chatId, Infinity)[0];
            if (!newest) return res.status(400).json({ error: 'the chat has no message to attach the search to' });
            anchor = ctx.messages.digest(ctx.messages.shown(newest.msg));
        }
        try {
            const r = await searchText(req.db, query);
            if (!r.text) return res.json({ query, chars: 0, cached: r.cached, source: r.source });
            req.db
                .prepare(`INSERT OR REPLACE INTO ${TABLE} (chat_id, anchor, query, source, text, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
                .run(chatId, anchor, query, r.source, r.text, Date.now());
            res.json({ query, chars: r.text.length, cached: r.cached, source: r.source });
        } catch (err) {
            res.status(502).json({ error: `web search failed: ${err?.message ?? err}` });
        }
    });

    // whether a search can run: the source and what it still needs (no request is sent, a search costs credits)
    router.get('/status', (req, res) => {
        const s = settingsOf(req.db);
        const need = { searxng: s.searxngUrl ? '' : 'SearXNG URL', tavily: s.tavilyKey ? '' : 'Tavily API key', serper: s.serperKey ? '' : 'Serper API key' };
        const missing = need[s.source] ?? `unknown source "${s.source}"`;
        res.json({ source: s.source, ready: !missing, missing });
    });

    ctx.prompt.addBlock({
        id: 'results',
        position: 'at_depth',
        depth: 2,
        text: ({ db, chatId, lastSeq }) => {
            if (lastSeq == null) return '';
            const recent = visibleUpTo(db, chatId, lastSeq).slice(0, 2);
            const get = db.prepare(`SELECT query, text FROM ${TABLE} WHERE chat_id = ? AND anchor = ? AND query = ?`);
            const byAnchor = db.prepare(`SELECT query, text FROM ${TABLE} WHERE chat_id = ? AND anchor = ? ORDER BY created_at`);
            const found = [];
            // the newest reader turn's own search (as ST: only user messages trigger)
            const user = recent.find((r) => r.msg.is_user);
            const q = user ? extractSearchQuery(ctx.messages.shown(user.msg), queryOpts(db)) : '';
            const own = q && get.get(chatId, '', q);
            if (own) found.push(own);
            // searches asked for the next reply, tied to the newest messages
            for (const r of recent) found.push(...byAnchor.all(chatId, ctx.messages.digest(ctx.messages.shown(r.msg))));
            // one copy of a query asked both ways
            const seen = new Set();
            const unique = found.filter((f) => !seen.has(f.query.toLowerCase()) && seen.add(f.query.toLowerCase()));
            if (!unique.length) return '';
            const template = str(db, 'template') || ctx.manifest.settings.template;
            const text = unique
                .map((f) => (template.includes('{{text}}') ? template : `${template}\n{{text}}`)
                    .replaceAll('{{query}}', () => f.query)
                    .replaceAll('{{text}}', () => f.text))
                .join('\n');
            return { text, depth: num(db, 'depth', 0, 100) };
        },
    });
}
