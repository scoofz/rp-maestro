# RP Maestro

**A roleplay companion for [Project Sigma](https://github.com/Sillyanonymous/ProjectSigma) (v1.6.0, extension API 2.13) that gives long stories a memory and fights AI "slop".**

Long roleplays usually break down the same way: after a hundred turns the model forgets who is in the room, NPCs agree with everything you say, and the prose fills up with the same clichés (*a shiver down her spine*, *Elara Voss*, *the air thick with tension*). RP Maestro tackles both problems without slowing down your turns.

---

## The idea in 30 seconds

RP Maestro splits the work between two models:

- **The narrator** (usually a strong cloud model, e.g. through NanoGPT) does what big models do best: write the story.
- **The scribe** (a local model on `llama-server`) works in the background, like a clerk: it keeps notes on where everyone is, what happened, who knows what, and what the NPCs want.

The narrator never has to reread the whole chat. Each turn it gets a short, up-to-date briefing instead, plus a cleaned-up history.

![RP Maestro architecture](docs/rp-maestro-architecture.svg)

It also works fully local (both roles on `llama-server`) or fully cloud.

---

## What happens on each turn

1. **You send your message.** RP Maestro builds the prompt: the recent chat, cleaned of clichés, plus a short *GM briefing* (current scene, who is present, relevant past events, NPC goals, spare names for new characters).
2. **The narrator replies**, through the cloud or locally depending on the chat's mode.
3. **While you read and type**, the **Scribe** reads the new reply and updates the scene notes: location, time, who is present, items gained or lost, lasting injuries, key events (each backed by a quote from the text).
4. **Every few turns** (and on scene changes, or when the story has stalled), the **Showrunner** looks at the bigger picture: it advances consequence clocks, sets up looming threats, and updates each NPC's agenda.

Steps 3 and 4 run in the background, so you never wait for them.

---

## Features

### A memory that survives swipes, edits and branches
Everything RP Maestro knows is tied to the exact message it came from. Swipe a reply, edit it, delete earlier turns or fork the chat, and the scene state and NPC moods roll back to match. Nothing gets out of sync.

### NPCs with their own agenda
For each important NPC, the Showrunner keeps a public face, a hidden motive and a blind spot (what they don't know). The narrator is reminded of these, so NPCs push back, lie, and want things instead of simply agreeing with you.

**Web research.** When the story touches a real-world fact the narrator could get wrong (a real place, a date, a price, a technique), the Showrunner can ask for one web search. It runs in the background through the **Web Search** extension shipped alongside it (`extras/web-search`, a port of SillyTavern's), and the results reach the narrator on the next reply. In a fictional setting it asks for nothing. Without that extension switched on, this does nothing.

### Fighting slop
- **History de-slop.** Models imitate their own past replies, so clichés pile up turn after turn. Before each turn, RP Maestro removes cliché narration from the narrator's **past** replies, in the copy sent to the model only. Your stored chat is never changed, and dialogue and your own messages are never touched.
- **Learning from your swipes and edits.** When you swipe a reply away, or edit a phrase out, RP Maestro notes it. Phrases you keep rejecting (3 times or more) but never keep are learned and cleaned out too. You can see and remove them in the GM Screen.
- **Clean endings.** The narrator is told never to close a reply with a meta choice question ("Does she stay or leave?"), and to stop naturally on dialogue or action instead. Such endings are also removed from past replies.
- **Casting Oracle.** A bench of ready-made names, grounded in a chosen culture (modern English, modern French, historical French, European noir, grounded fantasy, grounded sci-fi), so new characters stop being called Vance, Voss or Elara.
- **Slop radar.** Tracks repeated phrases, replies that always open the same way, theatrical endings and paragraph rhythm. It gives the narrator gentle, positive style nudges, and adds soft word bans when writing locally.
- **Golden Turns.** Pin up to 3 replies you love (⭐) as style examples for the narrator.

### Cloud, local, and staying up when things go wrong
- **Per-chat mode.** A composer button switches a chat between **Cloud** and **Local Scene** (everything stays on your `llama-server`, handy for private scenes).
- **Automatic failover.** If the cloud provider errors out, times out, or refuses (in English or French), the reply quietly continues on your local server.
- **Slow or offline local server.** If `llama-server` is unreachable or too slow (for example because a game is using the GPU), it is paused for 10 minutes. Background jobs are skipped instead of piling up, and the story keeps going on the cloud. Once it is back, the Scribe catches up on the turns it missed.
- **Optional backup server.** You can point RP Maestro at a second server (`llama-server` or Ollama, for example on your Mac) that takes over the background jobs while the main one is paused. It can run a smaller model.

### Director controls
- **`/cmd <instruction>`** in the composer: a one-time note to the narrator for the next reply (*"/cmd Have the guard notice the forged papers"*).
- **`/spotlight <NPC>`**: give a character the focus for the next reply (also available as a 🎤 button on NPC cards).
- **GM Screen** (a panel in the conversation) with four tabs you can read and edit:
  - **Scene**: location, time, weather, who is present, inventory, lasting details, and the **card digest** (see below, with a Re-analyse button);
  - **Cast**: active NPCs and their agendas, the spare-name bench;
  - **Memory**: consequence clocks, looming threats, off-screen events, key events (which you can mark as no longer true), Golden Turns;
  - **Slop**: the radar, the active bans, and the phrases learned from your swipes.
  - Its header also shows a **token counter**: roughly how many tokens the last turn and the whole chat sent to the cloud model (an estimate, characters ÷ 4, counted from the moment RP Maestro is installed).
- Message buttons: **⭐ Pin Golden Turn** and **↻ Re-run Scribe**.
- **Card digest**: cards from different sites bury plot hooks anywhere (inside appearance, backstory, creator notes, the greeting). When a chat starts, the local model (the Showrunner's) sorts the card and your persona into premise, character, your role, world, side characters, plot threads and the author's rules. The narrator gets it before the history (about 1,000 tokens a turn, stable, so prompt caching keeps working) and the Showrunner seeds its clocks from the plot threads. It runs again when the card or the persona changes; needs the Showrunner on and a local model or Showrunner profile set.

English and French are detected automatically for each chat, so the briefing always matches the story's language. The interface itself is available in English and French.

---

## Installation

**Requirements:** Node.js ≥ 22.15, Project Sigma v1.6.0+ (extension API 2.13), and optionally a `llama-server` and/or an OpenAI-compatible cloud subscription.

```bash
npm install
npm run build
npm test
npm run install:sigma   # copies RP Maestro and Web Search into Project Sigma
```

To install somewhere else: `node scripts/install.mjs --target "/path/to/ProjectSigma/extensions/installed/rp-maestro"`.

> The extension is always **copied**, never symlinked: Project Sigma does not load symlinked extensions.

### Setup in Project Sigma
1. **Restart Project Sigma**, then enable **RP Maestro** in *Settings → Extensions*.
2. In *Settings → Connections*, create a connection of type **RP Maestro (NanoGPT + Linux Fallback)** with your cloud URL, API key and model (e.g. `https://api.nano-gpt.com/api/subscription/v1`).
3. In *Settings → Extensions → RP Maestro*, enter your `llama-server` URL and pick the modules you want.
4. Set your Project Sigma preset's context size to **32k or more**. RP Maestro trims the history itself to its own budget (20k by default).
5. Optional: enable **Web Search** too and paste a free [Tavily](https://app.tavily.com) API key in its settings, so the Showrunner can look up real-world facts.
6. Open the **GM Screen** in a conversation to watch it work. The *Status* line at the top of RP Maestro's routing settings tells you at a glance whether the Linux server, the Mac fallback and web search are ready.

---

## Settings at a glance

| Setting | What it does |
|---|---|
| **Linux server URL** | Your main `llama-server` (Scribe, local scenes, failover). |
| **Mac fallback URL** | Optional second server (`llama-server` or Ollama) that takes over background jobs when the main one is paused. Leave blank to disable. |
| **Mac fallback model** | Model name on that server (required for Ollama, e.g. `qwen3.5:4b`). Blank = same as the Linux model. |
| **Auto-Failover / Early Refusal Catcher** | Continue on the local server when the cloud errors out or refuses. |
| **Direct Linux Scribe** | The Scribe calls `llama-server` directly (recommended). Turn off to use a Sigma connection profile instead. |
| **Scribe / Showrunner profile** | Which connection those jobs use when they don't go straight to `llama-server`. A strong cloud model is a good choice for the Showrunner (one call every few turns). |
| **Context budget** | How much history RP Maestro keeps in the prompt (20k by default). |
| **Showrunner interval / Stagnation threshold** | How often the Showrunner runs (every 8 turns by default), and after how many turns without anything happening it steps in (6 by default). |
| **Default culture pool** | Name style for the Casting Oracle. |
| **Linux samplers** | Min-P, DRY, XTC and other samplers, applied only to replies written locally. |
| **Modules** | Turn each part on or off: routing, Scribe, presence block, Casting Oracle, slop radar, Showrunner, Showrunner web research, history trimming, history de-slop, learning from swipes. |

---

## Good to know

- **After updating the extension, restart Project Sigma.** Its server-side code is only loaded at startup.
- **Using `presence-ledger`?** Turn off the *Presence / Epistemic Block* module so the location and present characters are not shown twice.
- **Local server feels slow?** Make sure the model fits comfortably in memory. If something else (a game, another model) needs the same GPU or RAM, the server can slow to a crawl. RP Maestro will pause it and carry on, but answers stay fastest when it has room. Using a single slot (`-np 1`) on `llama-server` also saves memory: RP Maestro sends its requests one at a time anyway.
- **Learning needs a little time.** Nothing is learned until you have rejected the same phrase about three times.

---

## Development

```bash
npm run typecheck   # strict TypeScript check against the Project Sigma API types
npm run build       # typecheck + bundles into dist/
npm run lint:sigma  # Project Sigma's extension linter
npm test            # unit tests + a real Project Sigma host test
```

The code lives in `src/server` (prompt building, Scribe, Showrunner, routing, anti-slop), `src/client` (GM Screen, buttons, settings) and `src/shared` (types, word lists, translations). Everything RP Maestro stores sits in Project Sigma's own database, in tables prefixed `x_rp_maestro_`.

## License

[PolyForm Noncommercial 1.0.0](./LICENSE) (personal and non-commercial use only). The Web Search extension in `extras/web-search` is a port of SillyTavern's and keeps its [AGPL-3.0](./extras/web-search/LICENSE) licence.


## Like my Work? 
Buy me a coffee : https://buymeacoffee.com/vplavacm
