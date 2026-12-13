// SPDX-License-Identifier: AGPL-3.0-or-later
// Web Search, the client half: searches before a send that asks for it, a command other extensions
// call, and the settings. Ported from SillyTavern/Extension-WebSearch (Cohee1207, AGPL-3.0).
import { DEFAULT_TRIGGERS, extractSearchQuery } from './query.js';

export default {
    init(ctx) {
        const { CoreAPI } = ctx;
        const esc = (s) => CoreAPI.escapeHtml(String(s ?? ''));
        const get = (key) => ctx.settings.get(key);

        const queryOpts = () => {
            const custom = String(get('triggerPhrases') ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
            return {
                useBackticks: get('useBackticks') !== false,
                useTriggerPhrases: get('useTriggerPhrases') === true,
                triggerPhrases: custom.length ? custom : DEFAULT_TRIGGERS,
                maxWords: Number(get('maxWords')) || 10,
            };
        };

        const search = (chatId, query, forNext) =>
            ctx.server.call(`/chats/${encodeURIComponent(chatId)}/search`, 'POST', { query, forNext });

        // a send that asks for a search waits for it; any other send passes straight through
        ctx.hooks.add('composer.send', (text, { chatId }) => {
            const query = extractSearchQuery(text, queryOpts());
            if (!query || !chatId) return undefined;
            return search(chatId, query, false).then(
                (r) => {
                    if (!r.chars) CoreAPI.showToast(`Web search: nothing found for "${query}"`, 'warning');
                    return undefined;
                },
                (err) => {
                    CoreAPI.showToast(err.message, 'warning');
                    return undefined; // the message still goes out, without results
                },
            );
        });

        // web-search.search { chatId, query }: results for the chat's next reply (RP Maestro calls this)
        ctx.commands.register(
            'search',
            async ({ chatId, query } = {}) => {
                if (!chatId || !String(query ?? '').trim()) throw new Error('web-search.search needs { chatId, query }');
                return search(chatId, String(query), true);
            },
            { title: 'Web search for the next reply' },
        );

        // web-search.status: { source, ready, missing } for a status panel (RP Maestro shows it)
        ctx.commands.register('status', () => ctx.server.call('/status'), { title: 'Web search status' });

        ctx.ui.addSettingsSection((el) => {
            const source = get('source') || 'tavily';
            const text = (key, label, hint, type = 'text') => `
                <div class="settings-row" data-ws-for="${key}">
                    <label>${esc(label)}</label>
                    <input type="${type}" class="glass-input" data-ws-text="${key}" value="${esc(get(key))}" autocomplete="off">
                    ${hint ? `<span class="settings-hint">${esc(hint)}</span>` : ''}
                </div>`;
            const check = (key, label, hint) => `
                <div class="settings-row">
                    <label><input type="checkbox" data-ws-check="${key}" ${get(key) ? 'checked' : ''}> ${esc(label)}</label>
                    <span class="settings-hint">${esc(hint)}</span>
                </div>`;
            const number = (key, label, hint) => `
                <div class="settings-row">
                    <label>${esc(label)}</label>
                    <input type="number" class="glass-input settings-input-sm" data-ws-num="${key}" value="${esc(get(key))}">
                    ${hint ? `<span class="settings-hint">${esc(hint)}</span>` : ''}
                </div>`;
            el.innerHTML = `
                <div class="settings-row">
                    <label>Source</label>
                    <select class="cl-select-fluid" data-ws-source>
                        <option value="tavily">Tavily (API key, free tier)</option>
                        <option value="searxng">SearXNG (self-hosted)</option>
                        <option value="serper">Serper / Google (API key)</option>
                    </select>
                </div>
                ${text('searxngUrl', 'SearXNG URL', 'Your instance, e.g. http://127.0.0.1:8888. JSON must be on in its settings.yml (search.formats).')}
                ${text('searxngPreferences', 'SearXNG preferences (optional)', 'The preferences hash from SearXNG > Preferences > Cookies.')}
                ${text('tavilyKey', 'Tavily API key', 'From app.tavily.com. Stored in your settings like the others.', 'password')}
                ${text('serperKey', 'Serper API key', 'From serper.dev.', 'password')}
                ${check('useBackticks', 'Search what you put in `backticks`', 'Tell me about `the latest Villeneuve film` searches "the latest villeneuve film". Start a message with ! or . to never search.')}
                ${check('useTriggerPhrases', 'Search after trigger phrases', 'Off by default: in a roleplay, "can you" or "what is" come up all the time.')}
                <div class="settings-row" data-ws-triggers>
                    <label>Trigger phrases (one per line, blank = the defaults)</label>
                    <textarea class="glass-input" rows="4" data-ws-text="triggerPhrases">${esc(get('triggerPhrases'))}</textarea>
                </div>
                ${number('maxWords', 'Words kept after a trigger phrase')}
                ${number('budget', 'Characters of results at most', 'About 4 characters per token.')}
                ${number('depth', 'Messages back from the newest', 'Where the results sit in the conversation.')}
                ${number('cacheHours', 'Keep a search for (hours)', 'The same query within this time is not asked again.')}
                <div class="settings-row">
                    <label>Template</label>
                    <textarea class="glass-input" rows="3" data-ws-text="template">${esc(get('template'))}</textarea>
                    <span class="settings-hint">{{query}} and {{text}} are the search and its results.</span>
                </div>`;

            const sourceSelect = el.querySelector('[data-ws-source]');
            const showFields = () => {
                const s = sourceSelect.value;
                for (const [key, owner] of [['searxngUrl', 'searxng'], ['searxngPreferences', 'searxng'], ['tavilyKey', 'tavily'], ['serperKey', 'serper']]) {
                    el.querySelector(`[data-ws-for="${key}"]`).hidden = s !== owner;
                }
                el.querySelector('[data-ws-triggers]').hidden = !el.querySelector('[data-ws-check="useTriggerPhrases"]').checked;
            };
            sourceSelect.value = source;
            sourceSelect.addEventListener('change', () => { ctx.settings.set('source', sourceSelect.value); showFields(); });
            CoreAPI.initCustomSelect(sourceSelect);
            for (const input of el.querySelectorAll('[data-ws-text]')) {
                input.addEventListener('change', () => ctx.settings.set(input.dataset.wsText, input.value.trim()));
            }
            for (const input of el.querySelectorAll('[data-ws-check]')) {
                input.addEventListener('change', () => { ctx.settings.set(input.dataset.wsCheck, input.checked); showFields(); });
            }
            for (const input of el.querySelectorAll('[data-ws-num]')) {
                input.addEventListener('change', () => {
                    const n = Number(input.value);
                    if (Number.isFinite(n) && n >= 0) ctx.settings.set(input.dataset.wsNum, Math.round(n));
                    else input.value = String(get(input.dataset.wsNum));
                });
            }
            showFields();
        });
    },
};
