# RP Maestro

**A Dual-LLM Hybrid Roleplay Engine & Anti-Slop Suite for [Project Sigma](https://github.com/Sillyanonymous/ProjectSigma) (`v1.6.0` / Extension API `2.13`).**

RP Maestro solves the two core failure modes of long-horizon AI roleplay: **context rot / memory amnesia** over 100+ turns, and **LLM prose slop** (cliché names like *Vance/Voss/Elara*, repetitive contrast cadences, sycophantic NPCs, and frozen scenes) — with **near-zero added latency** on the critical path.

---

## Architecture: The Dual-LLM Hybrid Loop

Instead of asking a small local model to brute-force 128k raw chat logs synchronously before every turn, RP Maestro splits responsibilities across three specialized layers:

![RP Maestro Dual-LLM Architecture](docs/rp-maestro-architecture.png)

<details>
<summary>Technical data-flow diagram (ASCII)</summary>

```text
┌────────────────────────────────────┐      ┌──────────────────────────────────────────┐
│  Control Plane (0% GPU / Silent)   │      │  Local llama.cpp Node (0 Cloud Quota)    │
│  Project Sigma + RP Maestro Core   │◄────►│  • Async Post-Turn Scribe (JSON deltas)  │
│  • Event-Sourced SQLite + FTS5     │ LAN  │  • Qwen4/Qwen3 No-Think SSE + Fast-Abort │
│  • Casting Oracle + Slop Auditor   │      │  • Shared Per-Endpoint FIFO Queue        │
│  • Prefix-Stable Prompt Compiler   │      │  • Seamless Uncensored / Private Fallback│
│  • Smart Router & Refusal Shield   │      └──────────────────────────────────────────┘
└─────────────────┬──────────────────┘
                  │ Sync Critical Path (<100ms overhead, lean 16k–24k ctx)
                  ▼
┌────────────────────────────────────┐
│  Cloud Frontier Pen (e.g. NanoGPT) │
│  • Fast Loop: Literary Narration   │
│  • Slow Loop (async, 1x / 8 turns):│
│    Showrunner Clocks & Fronts      │
└────────────────────────────────────┘
```

</details>

*(Works equally well in **100% Local mode** or **Hybrid Cloud + Local** mode — no external proxy daemon required.)*

---

## Key Features

- **Swipe-, Edit-, and Branch-Proof Versioned Memory:** All snapshots, bi-temporal beats, Golden Turns, and Showrunner Fronts live in Project Sigma's SQLite library (`x_rp_maestro_*`) keyed by `(chat_id, seq, digest)` with `ON DELETE CASCADE ON UPDATE CASCADE` and immutable `chat_messages.id` anchors. Swiping, deleting earlier turns, or forking a chat rolls back world state and NPC psychology with zero corruption.
- **Zero-Latency Async Scribe + Periodic Showrunner:**
  - **Fast Background Loop (Local Scribe):** Runs during human read/type time after each completed assistant turn, extracting literal scene deltas, inventory changes, physical scars, and quote-verified episodic beats indexed in SQLite FTS5 (`unicode61 remove_diacritics 2`). Includes a 5-tier Qwen4/Qwen3 no-think fallback ladder, SSE streaming progress, runaway-thinking fast-abort, and a shared per-endpoint FIFO queue for `-np 1` servers.
  - **Slow Background Loop (Showrunner):** Runs every *N* turns, on scene boundaries, or when physical scene stagnation is detected — updating *Blades in the Dark*-style **Consequence Clocks**, **Conditional Fronts** (with TTL auto-expiry), off-screen events, and versioned **NPC Agendas & Subtext Triplets** (`Surface Mask | Hidden Motive | Epistemic Blind Spot`).
- **First-Class `rp-maestro` Routing Adapter:**
  - Cleanly routes main narration to your cloud subscription endpoint (strictly stripping `llama.cpp`-only samplers and PAYG cache headers) while forwarding full local samplers (`Min-P`, `DRY`, `XTC`, `Top-nσ`, `Adaptive-P`, `cache_prompt`, and `/tokenize`-resolved soft `logit_bias`) + Qwen4-safe `foldLinuxMessages` to local `llama-server`.
  - **Automatic Failover & `<think>`-Aware Refusal Catcher:** Silently catches HTTP 429/5xx errors or EN/FR refusals (even after `<think>...</think>` blocks) before yielding visible text and streams seamlessly from your local Linux node.
  - **Per-Chat 🔒 Local / Private Scene Toggle** right in the chat composer.
- **Anti-Slop Suite & Casting Oracle:**
  - **Deterministic Casting Oracle:** Pre-rolls culturally grounded, phonetically collision-checked spare NPC names across 6 pools (`en_modern`, `fr_modern`, `fr_historical`, `european_noir`, `fantasy_grounded`, `scifi_grounded`), banning 100+ RLHF cliché names (*Chen, Vance, Voss, Elara, Thorne, Blackwood…*).
  - **Cadence & Cloud Slop Auditor:** Detects repeated n-grams, paragraph opener skew, theatrical endings, `"Not X, just Y"` contrast loops, and isolated `*italic*` emphasis crutches — feeding dynamic soft-bans locally and positive-only craft nudges to cloud models.
  - **Golden Turn Style Anchors:** Pin up to 3 favorite replies (`⭐`) into the static KV-cached prefix for few-shot prose calibration.
- **Director Controls (`/cmd`, `/spotlight`, & GM Screen):**
  - Type `/cmd <directive>` or `/spotlight <NPC>` directly in the composer (standalone or on a trailing line) — or click **🎤 Spotlight** on any NPC card in the GM Screen — to inject a clean, one-shot director cue that auto-clears after the reply.
  - Auto-detects English vs. French per chat for zero language bleed in `<gm_context>`, plus full **EN / FR UI i18n** (`Auto / English / Français`) and modular toggles for clean coexistence with extensions like `presence-ledger`.

---

## Quick Start (Project Sigma `v1.6.0` / API `2.13`)

### Requirements
- Node.js `>= 22.15`
- Project Sigma `v1.6.0+` (Extension API `2.13`)
- Optional: a local `llama-server` endpoint (e.g. `http://127.0.0.1:8081/v1`) and/or a cloud OpenAI-compatible subscription endpoint (e.g. NanoGPT).

### Build, Test & Install

```bash
npm install
npm run build
npm run lint:sigma
npm test

# Install into Project Sigma (mirrors dist/ as a real directory — never symlinks)
npm run install:sigma
# Or specify a custom Project Sigma extensions path:
node scripts/install.mjs --target "/path/to/ProjectSigma/extensions/installed/rp-maestro"
```

### Configure in Project Sigma
1. Restart Project Sigma and enable **RP Maestro** in **Settings → Extensions**.
2. In **Settings → Connections**, create a connection of kind **RP Maestro (NanoGPT + Linux Fallback)** with your primary cloud URL, API key, and model (e.g., `https://api.nano-gpt.com/api/subscription/v1`).
3. In **Settings → Extensions → RP Maestro**, set your local `llama-server` URL (`http://127.0.0.1:8081/v1` or your LAN host), select your UI language (`Auto / English / Français`), pick your Showrunner profile, and toggle any modules you want active.
4. Set your Project Sigma preset context limit to `>= 32k` so RP Maestro's strided history trimmer (`16k–24k`) controls prefix-cache-friendly trimming.
5. Open the **GM Screen** panel in any conversation to inspect/edit scene state, clocks, NPC agendas, Golden Turns, and the Anti-Slop Radar.

---

## Development

```bash
npm run typecheck   # strict tsc --noEmit against Project Sigma API 2.13 types
npm run build       # typecheck + zero-dependency ESM bundles -> dist/
npm run lint:sigma  # Project Sigma official extension-kit linter
npm test            # unit + live Project Sigma host & client harness tests
```

## License

[MIT](./LICENSE)
