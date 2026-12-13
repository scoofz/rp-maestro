# Web Search for Project Sigma

Adds web search results to a chat's prompt. A port of SillyTavern's official
[Extension-WebSearch](https://github.com/SillyTavern/Extension-WebSearch) (Cohee1207) and of the search
endpoints in SillyTavern's server, both AGPL-3.0, so this extension is AGPL-3.0 too.

## Use

- Put what to search in backticks: ``Tell me about `the latest Villeneuve film`.`` The search runs before
  the message is sent, and the results sit in that turn's prompt (2 messages back by default).
- A message starting with `!` or `.` never searches.
- Trigger phrases ("what is", "who was"…) work like in ST but are **off** by default: in a roleplay they
  fire all the time.
- Other extensions can ask for a search for the next reply with the `web-search.search` command
  (`{ chatId, query }`). The result is tied to the chat's newest message and leaves if that message is
  swiped or edited away.

## Sources

| Source | Needs |
|---|---|
| Tavily (default) | An API key from app.tavily.com (free tier, about 1,000 searches a month) |
| SearXNG | Your own instance, with `json` in `search.formats` of its `settings.yml` |
| Serper (Google) | An API key |

Results are cached per query (one week by default).

## Not ported

Search decided by the model itself (ST's function tool; Sigma has no tool API), reading the result pages,
images, the Data Bank, and the SerpApi, Z.AI, KoboldCpp, Selenium and Extras sources.

## Install

It ships inside RP Maestro: `npm run install:sigma` at RP Maestro's root copies both into
`ProjectSigma/extensions/installed/`. Then switch Web Search on in Settings > Extensions and paste your
Tavily key. Its tests run on a real Sigma server: `npm test` here.
