# Mitosis: design

*A polyglot backend that rewires its own architecture under live load, with zero code changes.*

- Date: 2026-12-18
- Event: Graft Hacks (Geek Room × Graftcode). Build phase Jan 15–31 2027, mentor round Feb 20, livestreamed final Feb 27.
- Status: draft for approval
- Revisions: builder-check fixes (merging in both directions, pins and advice); the LLM architect moved from Anthropic to **Groq or OpenAI** at the user's request.

---

## 1. Intent and why

Every architecture diagram is a guess made months before the traffic arrives. Teams pick "monolith" or "microservices" up front. Then they live with that choice, because moving a service boundary means writing APIs, clients, DTOs and deployment plumbing.

Graftcode turns the boundary into a configuration value. The same installed Graft (generated client package) calls a module **in memory**, inside the caller's process, or **remotely**, through a Graftcode Gateway (`gg`). One config key selects which. This also works across languages: Python and the JVM can be loaded inside a Node process.

**Mitosis** uses that property for something no one has shown: an architecture that **moves its own boundaries while traffic is flowing**.

- A flash-sale checkout (Node + Python + Java) starts as **one process**.
- When load spikes, an **AI architect** sees the Python fraud model saturating the process. It **splits** that model into its own replicas ("mitosis").
- When traffic falls, it **merges** cheap, chatty modules back in-process, because the network hop costs more than the work.
- No line of application code changes. Every move is a Graftcode config change, applied with a zero-drop rolling restart.
- The architect's tools are just static methods on the control plane. Graftcode turns them into **MCP tools automatically**. The optional LLM architect (Groq or OpenAI) sees exactly those tools, and so does any MCP client: Claude Code, Cursor, VS Code or the MCP Inspector.

Why this should win the hackathon:

- **It is only possible because of Graftcode.** Without it, every split or merge is a rewrite. That is the strongest sponsor-fit story available.
- **It uses all of Graftcode's headline features at once:**
  - cross-language in-memory execution
  - remote gateway calls
  - config-driven monolith ⇄ microservices
  - auto-generated typed Grafts, including in the browser
  - built-in MCP hosting
  - Vision
- **It covers all three hackathon themes:** AI agents, polyglot apps and modular systems.
- **It is real-time and demoable live.** The numbers are measured, not animated.

**Who it is for:** the Graftcode jury and mentors (technical, dev-tool minded), and the livestream audience. Secondary: engineers who want "autoscaling for service boundaries".

The user chose this idea (option A of three) and chose to **build it fully now**, before the official build phase. Risks they accepted:
- the Jan 15 problem statements may not match;
- prep code may be questioned.

Mitigation: the workload is swappable (§5.2), so the project can be re-skinned to a problem statement. The user may confirm the prep-code rule on the Graftcode Discord.

## 2. Goals, non-goals, anti-goals

**Goals**

1. Bring up the whole system with one command (`npm run demo`) on this Windows 11 laptop. Ready in under 60 s.
2. Visibly, measurably reshape the architecture under live load, in both directions:
   - **split** the hot module (fraud) out of the monolith;
   - **consolidate** it back when load is low;
   - **merge** an over-split chatty module (pricing) back when its network hop costs more than its work;
   - zero dropped orders during migrations;
   - a split takes 10 s or less from decision to traffic on the new topology.
3. A deterministic **policy autopilot** that makes those moves on its own, without any API key or internet at demo time.
4. An optional **LLM architect** on **Groq or OpenAI**, switched on when `GROQ_API_KEY` or `OPENAI_API_KEY` is in a local `.env` file. It reasons in natural language, sees exactly the tools Graftcode generates on the auto-MCP endpoint, and works inside the same guard rails as the policy (§5.5). Without a key, everything else still works.
5. Outside MCP clients (Claude Code, Cursor, VS Code, the MCP Inspector) can inspect the system and act on it. They bring their own model; Mitosis needs no key for this.
6. A real-time UI:
   - topology at about 60 fps;
   - polled through a **browser Graft** at 10 Hz or more (no REST API);
   - charts with decision markers.
7. A swappable workload, so the demo domain can be re-skinned for the Jan 15 problem statements.
8. Submission-ready repo: README (pitch, GIF/screenshots, architecture, quickstart), a demo run-of-show, honest notes on what is measured.

**Non-goals (v1)**

- Production-grade orchestration: Kubernetes, multi-host, autoscaling across machines.
- Auth, persistence, multi-tenant concerns.
- .NET, PHP or Ruby modules (no .NET SDK here; three runtimes are enough). Possible stretch.
- Message-queue transports (RabbitMQ and similar Graftcode plugins). Stretch only.
- Docker-based runner. Stretch: a Linux compose mode for judges' machines.
- Mobile layout.

**Anti-goals** (failure even if it "works")

- Fake metrics, or animations not backed by real measurements.
- Hand-written REST, RPC or glue between workload modules. That contradicts the pitch.
- A live demo that depends on an LLM key, the Graftcode cloud or internet at demo time.
- Claiming Graftcode capabilities it does not have: no callbacks, streams or built-in load balancing.
- A fragile demo with no reset or backup.
- An API key anywhere except the local, gitignored `.env`: never in the repo, logs, snapshots or the browser.

## 3. Constraints

**Hackathon**
- Must use Graftcode for at least one integration between modules, services or runtimes. We use it for every one.
- Judging criteria are unpublished. Assume innovation, technical depth, sponsor-tech use, impact and demo quality.
- Rounds: mentor walkthrough (Feb 20), live demo (Feb 27).

**Graftcode realities** (from docs.graftcode.com, read 2026-12-18)

- **Request/response only.** No callbacks, events or streams across runtimes.
- **Portable types only:** primitives, strings, homogeneous arrays, plain models.
  - Python `dict` and `tuple` hints, and framework collections, fail generation (HTTP 422).
  - Use JSON strings for rich payloads.
- **Graft config is resolved once, at the first call, then cached.** Changing a module's placement means restarting the caller process.
- **One host per Graft per process.** No built-in load balancing, retries or metrics.
- **Gateway CLI:**
  - `gg <module> --port P --httpPort Q`
  - Optional: `--runApp`, `--mcpBaseClass <FQN>`, `--corsAllowedOrigins`.
  - Default ports 80/81. Port 80 is taken on this machine, so we always pass ports.
  - The main port serves WebSocket `/ws`, Vision `/GV`, MCP `/mcp`, `/status`, `/npm` (prints the exact install command) and `/libraries` (surface metadata).
- **Static methods with value-type args become MCP tools automatically.**
- **In-memory cross-runtime execution needs:**
  - the npm `hypertube-binaries` package;
  - a Hypertube licence key (`HYPERTUBE_KEY`; the docs publish a tutorial key; the first activation writes `hypertube.lic`);
  - the receiver's native runtime: `python312.dll` (via `HYPERTUBE_PYTHON_RUNTIME_PATH` or version) and `JAVA_HOME` for the JVM.
- **Graft generation runs in the Graftcode cloud** (grft.dev). Without a Project Key the registry ID changes on every gateway restart. Hence we vendor generated packages (§5.6).
- **Naming differs by language.** Node Grafts use camelCase; Python Grafts use snake_case. Java package names are long and come from Maven coordinates.

**LLM providers** (from the providers' docs, read 2026-12-18; re-check at build time)

- **Groq** serves an OpenAI-compatible API at `https://api.groq.com/openai/v1`.
  - Chat Completions supports function tools. Groq's Responses API is in beta and keeps no conversation state.
  - Production models include `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `llama-3.3-70b-versatile` and `llama-3.1-8b-instant`, all with 131K context. The gpt-oss models make one tool call at a time (no parallel calls).
  - The rate-limits page lists 10 requests/min, 8K tokens/min, 100 requests/day and 200K tokens/day for `openai/gpt-oss-120b`. The models page shows far higher limits, so which plan each figure belongs to is unclear. We design for the tight figures.
  - A 429 response carries `retry-after`. Every response carries `x-ratelimit-remaining-requests` and `x-ratelimit-remaining-tokens`.
- **OpenAI** recommends `gpt-6.3-astra` (flagship), `gpt-6.2-sol` (balance of quality and cost) and `gpt-6-luna` (cheapest), all through the Responses API.
  - Its function-calling guide says the flagship models need the Responses API for tool calling, and recommends strict function schemas.

**Machine**
- Installed: Windows 11, Node 22.14, Python 3.12.10 (classic install, `python3.dll` present), JDK 22 (`JAVA_HOME` set), Docker, Git.
- Not installed: .NET, Maven, `gg`. No LLM key is set in the environment; the user will put a Groq and/or OpenAI key in `.env`.
- Hardware: i5-13420H (8 cores / 12 threads), 13.7 GB RAM.
- The workspace path contains a space (`d:\downloads\graft hacks`). See risk R6.

## 4. Approaches considered

**Ideas** (what to build). The user picked A.

| | Idea | Trade-off |
|---|---|---|
| **A** | **Mitosis**: a self-rewiring polyglot backend driven by an AI architect over auto-MCP | Unique to Graftcode, uses every feature, all three themes. Medium technical risk (in-process polyglot on Windows): spike first. |
| B | Babel War-Room: LLM agents in different runtimes calling each other as typed functions | On-theme, but agent-to-agent demos are common. Polyglot is not essential. Depends on live LLM behaviour. |
| C | Polyglot Arena: real-time bot battle; audience submits bots | Most fun to watch, but a weak real-world story. Reads as a toy. |

**Key technical approaches.** These are builder calls, recorded here with reasons.

- **Process runner, not Docker, for v1.**
  - Spawning a gateway takes milliseconds to a second; a container takes several seconds.
  - Docker on Windows adds VM overhead and makes per-process CPU and memory sampling harder.
  - A Docker runner stays a stretch goal (useful if judges run it on Linux).
- **Replica routing.** A worker process can only point one Graft at one host.
  - *Preferred:* load several isolated copies of the same Graft package in a worker, one per replica, and round-robin across them on the client side. This fills a real Graftcode gap.
  - *Fallback:* pin each worker to one replica and have the planner keep workers ≥ replicas.
  - The spike decides which.
- **Control-plane hosting.**
  - *Preferred:* the control plane is itself a Graftcode module run by `gg --runApp`. Its entry point runs the supervisor and loops. Its static facade is the MCP and browser surface.
  - *Fallback ("blackboard"):* the control plane runs as a plain Node process. A tiny passive facade module hosted by `gg` holds the latest snapshot and a command queue. The control plane, the UI and MCP clients all talk to that facade **through Grafts**, so it is still glue-free.
  - The spike decides which.
- **LLM architect integration** (changed at the user's request: Groq or OpenAI keys, not Anthropic).
  - *Chosen:* one loop with two thin adapters on the official `openai` npm SDK. Groq goes through Chat Completions and OpenAI through the Responses API, so each provider uses its documented tool-calling path. The loop, validation, budget and logging are shared.
  - *Responses API for both:* one code path, but Groq's version is beta and stateless.
  - *Chat Completions for both:* simplest, but OpenAI's flagship models need the Responses API for tool calling.
  - *A framework (Vercel AI SDK, LangChain):* covers both providers, but adds a large dependency and its own tool layer around a loop of about 150 lines.

## 5. The system

### 5.1 Overview

```
                ┌────────────────────────── control plane (Node) ─────────────────────────────┐
 Browser UI ──Graft(ws)──►  Mitosis facade (static methods)  ◄──MCP (http /mcp)── any MCP client
 (Vite+React)             │  getSnapshot, splitModule, …     │                   (Claude Code, Cursor,
                          │                                   │                    VS Code, Inspector)
                          │  Supervisor · Placement engine · Load generator · Telemetry
                          │  Brains: policy autopilot · LLM architect ──HTTPS──► Groq or OpenAI API
                          └──────┬──────────────────────────────────────────────┬──────────────────┘
                     IPC (orders, results, telemetry)                 spawn/stop/health (/status)
                                 ▼                                              ▼
              ┌── worker process(es): Node "checkout" ──┐        ┌── gateway replicas (gg) ──────────┐
              │ flow.js calls Grafts only:               │  ws    │ fraud (Python)   :7101, :7102, …   │
              │  PricingEngine (Java)   inMemory | ws ───┼──────► │ recommend (Python) :7121, …        │
              │  FraudScorer (Python)   inMemory | ws    │        │ pricing (Java)   :7141, …          │
              │  Recommender (Python)   inMemory | ws    │        └────────────────────────────────────┘
              │ (JVM + CPython embedded when inMemory)   │
              └──────────────────────────────────────────┘
```

- **Workers are the application.** They only ever make Graft calls. Placement lives entirely in environment config the control plane passes at spawn time.
- **The control plane is the platform.** It plays the role Kubernetes plays: it generates traffic, measures, decides and re-spawns.
- **IPC between the control plane and workers is the traffic ingress.** It is the equivalent of a load balancer in front of the app, not inter-module integration. The design and README must say this plainly.

### 5.2 Workload: FlashCart (swappable)

A workload is a folder: `workloads/<name>/`. It contains:
- `workload.json`, the manifest: modules, languages, paths, Graft package names, SLO, scenarios;
- `flow.js`, the per-order business flow;
- `modules/`, one receiver per module.

The control plane, UI, policy engine and MCP surface are **workload-agnostic**. They read the manifest. Re-skinning for a problem statement means a new workload folder.

FlashCart modules (all static, stateless, deterministic):

| Module | Language | Public surface | Cost (target on this CPU) | Role in the story |
|---|---|---|---|---|
| `pricing` | Java | `PricingEngine.quote(String sku, int qty, String tier): double`; `PricingEngine.shippingCost(String zone, int grams): double` | ~20–60 µs | Light and **chatty** (one call per order line). Network hop > compute, so it is a **merge** candidate. |
| `fraud` | Python | `FraudScorer.score(amount: float, items: int, country: str, account_age_days: int, velocity: int) -> float`; `FraudScorer.model_card() -> str` | ~2–3 ms pure-Python CPU (tree-ensemble/MLP; size set by env `MITOSIS_FRAUD_TREES` and calibrated) | Heavy. Saturates the monolith under a flash sale, so it is the **split + scale** candidate. |
| `recommend` | Python | `Recommender.suggest(sku: str, count: int) -> str` (comma-separated SKUs; `list[str]` if the spike shows arrays generate cleanly) | ~0.3–0.6 ms | Medium. Either placement is defensible; the policy decides from data. |

Order flow (`flow.js`, Node):
1. Price each line with `PricingEngine.quote`, then add `shippingCost`.
2. Call `FraudScorer.score` when the amount is above the threshold (about 70% of orders).
3. Call `Recommender.suggest` for about 50% of orders.
4. Return a decision (`approved` or `review`) plus per-call timings.

Orders are synthetic, from a seeded generator:
- 1–5 lines;
- tiers basic/silver/gold;
- 20 countries;
- realistic amount distribution;
- a small fraction of risky profiles.

The fraud model is a fixed, seeded ensemble. Same inputs, same score, in every placement. The system should check this equivalence (a test, plus a "parity" indicator in the UI).

### 5.3 Placement model

```
Placement = {
  workers: n,                                   // checkout worker processes (≥1)
  modules: { [name]: { mode: "embedded" } | { mode: "extracted", replicas: k } }
}
```

- **Embedded:** every worker's Graft for that module uses `host=inMemory`, with `runtime` and `modules=<absolute receiver path>`. The receiver runs inside the worker (CPython or the JVM embedded via Hypertube).
- **Extracted:** the module is hosted by `k` gateway processes. Each runs `gg <receiver> --port P --httpPort Q`, on ports from per-module ranges. Workers point at them with `host=ws://127.0.0.1:P/ws`. Distribution follows §4: client-side round-robin, or worker pinning as the fallback.
- **The monolith** = 1 worker with every module embedded: one PID hosting Node + CPython + JVM. The UI and README show this as Graftcode's "one process, many languages".

**Applying a plan (desired ≠ current)**

1. **Diff the plans** into actions: start or stop replicas, swap workers, change the worker count.
2. **Start new replicas.** Wait for `GET /status` 200 and one warm-up call.
3. **Rolling worker swap.** For each worker slot:
   1. spawn a new worker with the new placement env;
   2. wait for `ready` (it warms up each Graft once);
   3. route new orders to it;
   4. send `drain` to the old worker; it finishes in-flight orders (max 3 s), then exits.
4. **Stop surplus replicas** once no worker references them.
5. Record a **migration**: plan before and after, duration, orders in flight, orders dropped (target 0), who triggered it (UI, policy autopilot, LLM autopilot, ask box or an MCP client) and their `reason`.

**Healing.** A replica's port and PID are tracked. When a replica dies, the control plane respawns it **on the same port**. Workers reconnect on their next call. The docs show Hypertube reconnecting once the gateway is back. Calls in the gap fail fast (per-call timeout) and count as errors. Repeated failures make the policy **merge** the module back in-process as a fallback.

**Worker spawning.** When the control plane runs inside `gg`, `process.execPath` is gg's embedded runtime, not Node. Workers are therefore spawned with the system `node` (resolved at startup, overridable via `MITOSIS_NODE`), with an `ipc` stdio channel. Workers need the system Node because `hypertube-binaries` is a native addon.

### 5.4 Telemetry

**Per worker, per order**, measured with `performance.now()` around each Graft call:
- per-module call time as the caller sees it, plus mode;
- total flow time.

Results go back to the control plane over IPC.

**Every 500 ms each worker also reports:**
- event-loop delay (`monitorEventLoopDelay`, p99);
- its own `process.cpuUsage()` and RSS.

**End-to-end latency** is measured by the control plane, from the **intended** dispatch time to the result. This captures queueing, including a blocked worker event loop, and avoids coordinated omission.

**Aggregation:**
- 1 s windows on log-bucketed histograms (HDR-style, 1 µs to 60 s) per series;
- the series are: end-to-end, per-module call, per-replica.
- Percentiles (p50/p95/p99/max), rates and error rates are computed over sliding 5 s and 15 s windows.

**Process sampling** covers gateway replicas, whose PIDs and children we don't control:
- On Windows: one persistent PowerShell child loop. Each second it reads the list of PIDs to sample and prints JSON lines, `{pid, cpuSeconds, workingSet}`, for each tree (using `Win32_Process.ParentProcessId`, refreshed every 5 s).
- On POSIX: a `ps` equivalent.
- CPU% = Δcpu / Δwall / cores.
- No `pidusage` (it depends on `wmic`, deprecated on Windows 11).

**Derived signals** the policy and agents use:
- module **share of worker busy time** (Σ embedded call time ÷ wall time);
- replica utilisation (Σ service time ÷ wall time per replica);
- **hop overhead** (remote call time minus embedded service time, from calibration);
- **SLO status** (default p99 ≤ 150 ms, set in the manifest);
- memory per topology.

**Calibration.** At startup, each module is called N times embedded to estimate its service time. The planner uses this to size replicas: `replicas = ceil(rate × serviceTime / targetUtil)`, with targetUtil 0.6.

### 5.5 The AI architect

**Three modes,** toggled in the UI or via `setAutopilot`:

1. **Manual.** The human drags modules between process cells, or uses buttons. Every action still goes through `applyPlan`. The policy runs in advisory-only mode (it heals and posts advice).
2. **Policy autopilot** (default for the live demo; deterministic, needs no key).
   - Runs every 2 s on the 5 s/15 s windows.
   - Never has more than one migration in flight.
   - Each module has a 30 s cooldown after it migrates.
   - Rules, in priority order (first match acts):
     1. **Heal.** A replica died: respawn it on the same port. Error rate > 5% for 10 s despite respawns: merge the module back. Applies to pinned modules too, because healing doesn't change placement.
     2. **Split.** Module is embedded **and** under pressure (SLO violated, or worker CPU > 85%, or loop lag p99 > 50 ms) **and** its busy share > 40%. Extract with `replicas = ceil(rate × serviceTime / 0.6)`, clamped to 1..6.
     3. **Scale up.** Extracted **and** replica utilisation > 0.75: +1 replica (max 6).
     4. **Merge: chatty.** Extracted **and** hop overhead per call > 2 × service time **and** the projected embedded busy share < 30% **and** worker CPU < 60%. This catches cheap, chatty modules (pricing), where the network costs more than the work.
     5. **Consolidate: idle.** Extracted (any replica count) **and** the projected embedded busy share at current load < 25% for 20 s **and** worker CPU < 60%. At low load the extra processes (memory) and the hop on every call no longer pay for themselves, so the module folds back into the monolith in one migration. This is how fraud comes home at night.
     6. **Scale down.** Extracted **and** utilisation < 0.25 for 20 s: shrink to `max(1, ceil(rate × serviceTime / 0.6))` replicas in one step.
   - The **dead band** between consolidate (< 25%) and split (> 40%), plus cooldowns, prevents flapping. Thresholds are tuned after calibration, so steady load (≈120–150/s) sits inside the band.
   - Every decision emits a **decision record**: a trigger metric snapshot, the action, a one-sentence rationale from templates, and the expected effect. After the migration, it gets the **observed effect** (p99 and throughput before and after).
3. **LLM architect** (optional; needs `GROQ_API_KEY` or `OPENAI_API_KEY` in `.env`).
   - **Role.** The LLM makes the placement decisions. The policy drops to **safety + advisory** mode: it still heals at once, and its would-be decisions become hints the LLM sees.
   - **When it is called.** Calls are event-driven and sized for Groq's tight published limits (§3).
     - An *episode* starts when the policy has a would-be action, or when a watched signal crosses a band: p99 above 80% of the SLO, a module's busy share crossing 30% or 45%, or load changing by more than 30% within 15 s.
     - At most one episode runs at a time, none starts during a migration, and calls are at least `LLM_MIN_INTERVAL_MS` apart (default 8 s).
   - **One call per episode.**
     - The request carries `describeSystem()` (capped at about 2.5 KB), pins, cooldowns, and the policy's would-be action as a hint: the LLM may do something else, or hold. About 2.5K tokens in all.
     - `tool_choice: "required"`: the model answers with exactly one tool call, either an action or the local `hold(reason)` tool. If a model rejects `required`, the loop uses `auto` and treats a text-only answer as a hold.
     - Every mutating tool takes a `reason` argument (§5.7), so the rationale arrives with the action and no second call is needed.
     - If the arguments fail validation, the loop sends the error back once. After that it holds.
   - **Its tools are the Graftcode surface.**
     - At startup the control plane reads `tools/list` from its own gateway's `/mcp` endpoint. Each tool becomes a function definition, with names sanitised to `[A-Za-z0-9_-]` and a reverse map. The LLM sees exactly what an outside MCP client sees.
     - Calls run through the same command layer the facade methods wrap, tagged `actor: llm`. The control plane doesn't call itself over HTTP, and it can tell autopilot moves from outside calls (this matters for pins, below).
     - Autopilot tools: `splitModule`, `mergeModule`, `scaleModule`, `scaleWorkers`, plus `hold`. Never offered: `setLoad`, `runScenario`, `injectFault`, `resetDemo`, `setAutopilot`, `askArchitect`.
     - Before anything runs, the arguments are checked against the schema and the domain rules: known module, replicas 1..6, not pinned, not cooling down, no migration in flight.
   - **Providers.** One loop, two thin adapters, both on the official `openai` npm SDK.
     - *Groq:* Chat Completions at `https://api.groq.com/openai/v1`, with `tools`, `tool_choice`, and `parallel_tool_calls: false` where the model accepts it. Groq's Responses API is skipped: it is beta and stateless.
     - *OpenAI:* the Responses API, which OpenAI's guide requires for tool calling on its flagship models. Function schemas are sent with `strict: true` (normalised: every field required, no extra properties). A tool round continues with `previous_response_id`. Only synthetic metrics are sent.
     - `LLM_PROVIDER` picks the provider. Without it, the key present decides; Groq wins if both are set. `LLM_MODEL` overrides the model. `LLM_BASE_URL` can point the chat adapter at any OpenAI-compatible server (an untested stretch).
     - Default models come from the providers' model pages and are confirmed by a timing test in the spike (R9): Groq `openai/gpt-oss-120b` (fallback `llama-3.3-70b-versatile`); OpenAI `gpt-6.2-sol` (faster or cheaper: `gpt-6.1-terra`, `gpt-6-luna`).
   - **Limits and failures.** SDK auto-retries are off (`maxRetries: 0`), so the loop sees every error at once.
     - On a 429 it holds, and makes no call until `retry-after` has passed. It reads the `x-ratelimit-remaining-*` headers, and the UI shows the remaining quota.
     - On a timeout (15 s) or a second invalid answer, it also holds.
     - If it holds while the SLO is being violated, the policy acts instead, and the decision record says "LLM unavailable, policy acted".
     - Session budget: `LLM_MAX_CALLS_PER_SESSION` (default 60). LLM mode returns to policy after 15 minutes, or when the budget is spent.
     - Rough cost of a 5-minute run (10–20 calls of about 2.5K tokens): about $0.02 at Groq's paid rates for `openai/gpt-oss-120b` ($0.33 in / $0.71 out per MTok), and nothing within the free tier's daily limits; about $0.15 on `gpt-6.2-sol` ($2 / $10 per MTok).
   - **Ask the architect.** A free-text box, available in every mode while a key is set.
     - The question goes with `describeSystem()` up front, so most answers take one or two calls: up to 4 tool rounds with `tool_choice: "auto"`, one tool call at a time, then a plain-text answer.
     - It can read (`describeSystem`, `getDecisionLog`) and act (the autopilot tools plus `pinModule`, `unpinModule` and `acceptAdvice`).
     - Changes made this way pin the module, because a person asked for them.
   - **Transcript.** Questions, tool calls, results and answers stream into the architect transcript in the snapshot. The UI shows the text as it arrives, on its 10 Hz poll. Each entry shows the provider, model, latency and tokens.
   - **Keys.** Loaded from `.env` with Node's built-in `process.loadEnvFile()`. `.env` is gitignored; `.env.example` is committed and lists `GROQ_API_KEY`, `OPENAI_API_KEY`, `LLM_PROVIDER`, `LLM_MODEL`, `LLM_BASE_URL`, `LLM_MIN_INTERVAL_MS` and `LLM_MAX_CALLS_PER_SESSION`, all blank. Keys never appear in logs, snapshots, the decision log or the browser. `describeSystem` names only the provider and model.

**Pins and advice.** Who wins when the policy disagrees with an explicit decision:

- **Every explicit mutating call pins the affected module's placement.** This covers UI actions, calls from outside MCP clients, and changes the LLM makes because a person asked for them in the ask box: split, merge, scale, applyPlan, pinModule.
- **Autopilot moves don't pin.** Actions by the policy autopilot or the LLM autopilot leave pins as they are.
- **Neither autopilot moves a pinned module.** The policy still heals it.
- When a rule *would* act on a pinned module, the policy posts an **advice** record instead, with rationale and expected effect. Example: "extracting pricing added 1.2 ms per order (4 hops × 0.31 ms vs 0.04 ms compute) — suggest merge".
- Advice can be accepted with one click or `acceptAdvice(id)`. Accepting applies the action and unpins.
- Pins clear on `unpinModule` or `resetDemo`.
- "Keep pricing in-process" is expressed as `pinModule("pricing")`.
- Pins show as a pin icon on the module in the UI.

**Outside agents.** They bring their own model; Mitosis needs no key for them. The repo ships:
- a `.mcp.json` for Claude Code (`http://localhost:7000/mcp`);
- README snippets for Cursor, VS Code and clients that only speak stdio (`npx -y mcp-remote http://localhost:7000/mcp`);
- a note on browsing the tools in the MCP Inspector, with no agent at all.

Live-demo moment, typed into the ask box or any MCP client: "Isolate recommend into 2 replicas but keep pricing in-process."

### 5.6 Graft generation and vendoring (build time)

`npm run grafts`, a Node script. For each receiver in the manifest, plus the control-plane facade:

1. Start `gg <receiver> --port P --httpPort Q` on temporary ports.
2. Poll `/status`.
3. Fetch `/npm` to get the exact install command (registry + `@graft/<name>@<version>`).
4. Run `npm pack <pkg>@<ver> --registry <reg>` into `vendor/grafts/`.
5. Stop `gg`.

Workspaces depend on the tarballs via `file:` specs. Installs are then reproducible and offline-capable, even though free registry IDs change on every restart.

Optional: `GC_PROJECT_KEY` gives stable registry URLs.

The generated surface (`/libraries`) is saved to `vendor/grafts/*.surface.json`. The UI and docs use it for an honest "what's on the contract" view.

Generation needs internet. Running the demo does not.

### 5.7 Public surface: the `Mitosis` facade

Static methods. Every argument and result is a string, number or boolean. Rich data travels as JSON strings. Each method is simultaneously:
- a browser-Graft method for the UI;
- an MCP tool for agents.

| Method | Returns | Purpose |
|---|---|---|
| `getSnapshot()` | JSON | Full live state for the UI (§5.4 metrics, placement, processes, recent decisions, migrations, architect transcript). |
| `describeSystem()` | Markdown | Agent-oriented summary: modules and languages, placement, key metrics, SLO status, pins, cooldowns, open advice, available actions and their costs. |
| `getDecisionLog(limit)` | JSON | Recent decision records with caller, reason and observed effect. |
| `splitModule(module, replicas, reason)` | JSON result | Extract a module to N replicas. |
| `mergeModule(module, reason)` | JSON result | Bring a module back in-process. |
| `scaleModule(module, replicas, reason)` | JSON result | Change the replica count of an extracted module. |
| `scaleWorkers(count, reason)` | JSON result | Change the checkout worker count. |
| `applyPlan(planJson, reason)` | JSON result | Apply a whole placement in one migration. |
| `setLoad(ordersPerSecond)` | JSON result | Open-loop arrival rate. |
| `runScenario(name)` | JSON result | `steady`, `flash-sale`, `night`, `chaos`. |
| `setAutopilot(mode)` | JSON result | `off`, `policy`, `llm` (`llm` needs a key). |
| `pinModule(module, reason)` | JSON result | Freeze a module's current placement; autopilots leave it alone, and the policy only advises on it. |
| `unpinModule(module)` | JSON result | Let the autopilot manage the module again. |
| `acceptAdvice(adviceId)` | JSON result | Apply a policy advice record and unpin the module. |
| `injectFault(module, kind)` | JSON result | `kill-replica`, `slow-replica` (adds latency via a receiver env knob on respawn), `clear`. |
| `askArchitect(question)` | JSON (transcript id) | Ask the LLM architect; works in every mode while a key is set. |
| `resetDemo()` | JSON result | Back to the monolith, steady load, cleared stats and pins. |

`reason` is free text and may be empty. It is stored in the decision log with the caller, so a change made by an outside agent records why.

Mutating methods validate their inputs. They return `{ok, message, migrationId?}` and never throw for user errors.

MCP tool descriptions come from the method names and parameters as Graftcode generates them. The spike checks whether JSDoc or TypeScript types improve the schema.

### 5.8 UI

**Stack:** Vite + React + TypeScript.
- The topology is custom Canvas 2D, for animation control.
- Charts are lightweight canvas time series.
- The UI imports the **control-plane facade's Graft** and polls `getSnapshot()` at 10 Hz. It accumulates its own 3-minute series for charts.
- Production build is served as static files: by the control plane if it runs `--runApp`, otherwise by `vite preview`.

**Visual direction: "dark-field microscopy".**
- Each OS process is a translucent cell membrane.
- Modules are nuclei inside it, coloured by language (Node, Python, Java).
- Calls are particles flowing along edges; density = rate, colour = latency.
- A split is drawn as a real mitosis animation (the membrane pinches, a daughter cell buds off, new PIDs appear). A merge is drawn as fusion.
- Final styling follows the frontend-design / impeccable guidance during build. It must not look like a stock admin dashboard.

**Layout (desktop, 16:9 for the stream):**

```
┌ MITOSIS ── flash-sale ▶ 812/900 orders/s ── p99 64 ms (SLO 150) ✓ ── errors 0.0% ── RSS 612 MB ─┐
│ ┌ Controls ─────┐ ┌──────────────── topology (canvas) ────────────────┐ ┌ Architect ────────┐ │
│ │ load ◄──●──►  │ │   ( worker pid 4120 · node )                       │ │ mode: ◉ policy    │ │
│ │ [Steady]      │ │    ◍ checkout   ◍ pricing·java   ◍ recommend·py    │ │ ○ manual ○ LLM    │ │
│ │ [Flash sale]  │ │        ╲  particles ⇢⇢⇢                            │ │ 14:02:11 SPLIT    │ │
│ │ [Night]       │ │   ( fraud·py :7101 ) ( fraud·py :7102 ) ( :7103 )   │ │ fraud ×3: 78% of  │ │
│ │ [Chaos ☠]     │ │                                                   │ │ worker CPU, p99   │ │
│ │ faults ▾      │ │                                                   │ │ 380>150 → est 1k/s│ │
│ │ [Reset]       │ │                                                   │ │ observed p99 64ms │ │
│ └───────────────┘ └───────────────────────────────────────────────────┘ │ [ask architect… ] │ │
│ ┌ throughput / p99 (3 min, decision markers) ─────────┐ ┌ zero-glue ──┐ └───────────────────┘ │
│ │ ▁▂▃▅▇▇▇▆▅▃▂  ┊split fraud×3   ┊merge recommend     │ │ glue lines 0│  migrations 4, drops 0 │
│ └──────────────────────────────────────────────────────┘ │ config Δ 4  │  Vision ↗  MCP ⧉      │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

**Interactions:**
- Drag a module nucleus out of a cell to split it, or into a cell to merge it.
- Click a module for details: surface, language, service time, a link to its Vision page.
- Hover a process for PID, CPU, RSS.
- Keyboard shortcuts for the stream: 1 steady, 2 flash, 3 night, 4 chaos, R reset.

**The "zero-glue" meter:**
- Integration lines written: **0**.
- Config changes applied.
- Migrations, and orders dropped (target 0).
- Optional: "equivalent REST layer ≈ N lines". A script generates a conventional Express + fetch + DTO version of the exposed surface into `docs/rest-equivalent/` and counts its lines, so the number is reproducible, not invented.

### 5.9 Demo run-of-show (5 min, livestream)

1. **0:00 Hook.** "Architecture diagrams are guesses. What if service boundaries moved themselves?"
2. **0:20 The monolith.** One PID running Node + Python + Java via Graftcode in-memory. Quick look at Vision. The flow code contains no networking.
3. **0:50 Flash sale.** Load ramps to about 900/s. p99 breaks the SLO and the fraud nucleus glows hot.
4. **1:20 Split.** Autopilot decision card, mitosis animation, new PIDs, p99 recovers. Counters show glue 0, drops 0.
5. **2:00 Chaos.** Kill a replica, errors blip, it heals by respawn.
6. **2:30 Microservices zeal.**
   - The presenter types into the ask box: "Pricing should be its own service. Extract it." The LLM architect does it and states the expected cost in one sentence. Fallbacks: any MCP client, or drag it out by hand (no key or internet needed).
   - Pricing splits out and is pinned (a person asked). Per-order latency rises, because every order now makes 4–5 remote pricing hops.
   - The policy posts advice with measured numbers: hop vs compute, suggest merge.
   - "Fine, take the advice." One click, or ask the architect to accept it. Fusion animation; pricing is back in-process.
7. **3:20 Night shift.** "For the night, the LLM drives." The autopilot switches to the LLM architect; with no key it stays on policy. Load falls to about 40/s, and fraud **consolidates** back into the monolith in one migration. The decision card shows the reason and how long the model took. (Expected reason: at 40/s fraud would use about 7% of a core, while the replicas cost memory and a hop on every order.) Full circle: one PID again.
8. **3:50 Under the hood.** Three Graftcode features, three snippets. The MCP tools are just static methods.
9. **4:30 Close.** "Kubernetes scales copies. Mitosis moves boundaries. Graftcode made the boundary a config value."

**Backup:** a recorded video of the same run, `resetDemo()`, and the deterministic policy mode. Every LLM beat has a no-key path.

## 6. Repository layout

```
/                       npm workspaces root (package.json, README.md, LICENSE, .mcp.json, .gitignore, .env.example)
apps/control-plane/     Node (CommonJS). index.js exports { Mitosis } facade; main.js = runApp entry;
                        src/{supervisor,placement,loadgen,telemetry,histogram,sampler,policy,snapshot,config}.js;
                        src/architect/{loop,tools,prompt,budget}.js, src/architect/adapters/{chat-completions,responses}.js; test/
apps/worker/            Node. worker.js (IPC loop), grafts.js (placement → GraftConfig), flow loader; test/
apps/ui/                Vite + React + TS. src/{graft.ts, topology/, charts/, panels/}
workloads/flashcart/    workload.json, flow.js, modules/{fraud,recommend}/ (Python), modules/pricing/ (Java src + build script)
vendor/grafts/          generated Graft tarballs + surface JSON (committed)
scripts/                setup (download gg), grafts (generate+vendor), build-java, calibrate, demo (orchestrates), rest-equivalent
tools/                  gg binary (gitignored)
docs/                   superpowers/specs/, ARCHITECTURE.md, DEMO_SCRIPT.md, spike-findings.md, rest-equivalent/
```

**Java build without Maven:** `javac` + `jar`. The jar includes `META-INF/maven/<group>/<artifact>/pom.properties` and `pom.xml`, so Graftcode derives a sane package name. If `gg` insists on a Maven layout, fall back to a portable Maven download in `tools/`.

**Ports:**
- control-plane gateway: 7000 (main) / 7001 (http);
- UI dev: 5173;
- replicas: fraud 7101–7106 (http 7301+), recommend 7121–7126 (http 7321+), pricing 7141–7146 (http 7341+).

## 7. Risks and fallbacks: spike first

Implementation starts with a feasibility spike. Findings go in `docs/spike-findings.md`. Each item records a pass/fail and the chosen path.

| # | Assumption | If it fails |
|---|---|---|
| R1 | `gg` v1.5.2 (latest stable) on Windows hosts the Python and Java receivers; `/npm` gives install commands; Node Grafts call them remotely. | Run receivers in Linux Docker containers (documented path). Keep the process runner for workers. |
| R2 | In-memory Node → Python and Node → JVM work on Windows with `hypertube-binaries` + the tutorial `HYPERTUBE_KEY`. | Run the monolith inside one Linux container where the docs' in-memory path is proven. Or, last resort, the "monolith" = all modules co-located behind one local gateway, presented honestly as same-machine rather than in-process. |
| R3 | `gg --runApp` runs the control plane's entry point with a live event loop (timers, child processes, IPC). | Blackboard facade (§4). |
| R4 | Several isolated copies of one Graft package in one Node process can each target a different host. | Worker pinning; the planner keeps W ≥ max replicas. |
| R5 | The browser Graft works under Vite (polyfills as in grft-dev starters). | Follow the grft-dev React/Vite starter config. If still blocked, serve the UI from the control-plane gateway's origin. Still a Graft, no REST. |
| R6 | Paths with spaces (`d:\downloads\graft hacks`) work in `modules=` and the gateway args. | Run artefacts from a no-space runtime directory (`%LOCALAPPDATA%\mitosis\run`) or a directory junction. |
| R7 | MCP tools for a Node module carry usable parameter schemas; `--mcpBaseClass` naming for Node; which MCP transport `/mcp` speaks (streamable HTTP or SSE), so the control plane can read its own `tools/list`. | Add JSDoc or TypeScript types, or type-hinted wrappers. Document the correct FQN. If `tools/list` can't be read, build the architect's tool list from the saved surface JSON (§5.6). |
| R8 | Hypertube licence activation doesn't fail with "key already used". | Keep the activated `hypertube.lic` (gitignored, outside the repo). Document how to get a key from Graftcode. |
| R9 | Function calling works with our tool schemas on Groq (`openai/gpt-oss-120b`, Chat Completions) and OpenAI (`gpt-6.2-sol`, Responses API). An autopilot episode takes under 3 s. A full rehearsal fits Groq's free-tier limits. Tested with whichever key the user provides. | Try the alternative models (`llama-3.3-70b-versatile`; `gpt-6.1-terra` or `gpt-6-luna`). If limits bite, widen the call interval or keep the LLM to the ask box. The policy stays the demo brain either way. |

**Calibration of the story to reality.** The policy is data-driven, so the demo narrative follows **measured** numbers. If in-memory turns out slower than expected, the merge rule simply won't fire for that module, and we tell the true story. We never hard-code outcomes.

## 8. Testing and verification

- **Unit** (`node:test`, no gg needed):
  - histogram and percentile maths;
  - scenario curves;
  - policy engine (table-driven: telemetry window → expected action, including hysteresis and cooldowns);
  - plan diff and action ordering;
  - placement → Graft config builder;
  - snapshot shape;
  - sampler output parsing;
  - the architect loop, against a fake provider adapter: MCP tool → function conversion (names, strict schemas), argument and domain checks, one-call episodes and `hold`, 429 with `retry-after`, timeout → the policy covers, pins respected, keys never in snapshots or logs.
  - TDD for these.
- **Receivers:**
  - Python `unittest`: determinism, score range, cost budget.
  - Java: a self-check `main` (no JUnit/Maven): quote rules and determinism.
- **Integration** (needs `gg` + vendored Grafts; `npm run test:integration`):
  - each module gives identical results embedded vs remote;
  - control-plane boot → monolith → flash-sale split of fraud → night consolidation back, under continuous load, with **0 dropped orders**;
  - explicit pricing split → pinned → advice posted → `acceptAdvice` → merged back;
  - kill replica → heal;
  - an MCP client lists the `Mitosis` tools and can call `describeSystem` and `splitModule`.
- **Live LLM** (`npm run test:llm`, skipped when no key is set): for each provider with a key, one autopilot episode and one ask-box question return valid tool calls within the session budget.
- **UI:** a Playwright smoke run. The dashboard renders; the snapshot ticks; a manual split changes the topology. It also captures screenshots and a GIF for the README.
- **Demo rehearsal:** scripted full run-of-show (`npm run rehearse`) that asserts the success criteria in §2.

## 9. Deliverables

- Working system plus `npm run setup`, `npm run grafts`, `npm run demo`.
- `README.md`:
  - pitch, GIF;
  - architecture diagram;
  - "how Graftcode is used" (all features, with code);
  - quickstart (Windows + Linux/macOS notes);
  - LLM setup (a Groq or OpenAI key in `.env`) and MCP setup for Claude Code, Cursor and VS Code;
  - measured results table;
  - honest limitations.
- `docs/ARCHITECTURE.md`, `docs/DEMO_SCRIPT.md` (run-of-show + backup plan + Q&A prep for mentors), `docs/spike-findings.md`.
- MIT licence.

## 10. Calls I made (please check), and what's left to the builder

**Decided by the user:** idea A (Mitosis); full build now; the LLM architect uses **Groq or OpenAI keys, not Anthropic**.

**My calls from the builder review:**
- **Merging, in both directions.**
  - Fraud comes home by an *idle-consolidation* rule (night).
  - Pricing comes home by the *hop vs compute* rule, after a deliberate over-split beat in the demo.
  - A dead band plus cooldowns prevent flapping.
- **Explicit decisions pin a module.** Both autopilots respect pins; the policy still heals and posts advice that can be accepted. In LLM mode the policy drops to safety + advisory.
- **Night consolidation in one move.** Consolidate-idle now works from any replica count, and scale-down jumps straight to the computed size. Stepping down one replica at a time behind 30 s cooldowns took over a minute, which didn't fit the 30 s night beat.

**My calls for the Groq/OpenAI architect:**
- **Provider from the key.** Detected from the key in `.env`; Groq wins if both are set (free tier, fast responses). `LLM_PROVIDER` and `LLM_MODEL` override.
- **Two thin adapters, one loop,** on the official `openai` npm SDK: Groq through Chat Completions, OpenAI through the Responses API (its documented tool-calling path).
- **Default models:** `openai/gpt-oss-120b` (Groq) and `gpt-6.2-sol` (OpenAI), confirmed by a timing test in the spike.
- **Sized for Groq's tight published limits:** event-driven episodes, one call each, and a `reason` argument on every mutating method so the rationale arrives with the action.
- **The same tools as everyone, minus the risky ones.** The LLM gets the Graftcode-generated tools from `/mcp`, without load, fault, reset or mode controls. Its calls run in-process and are tagged, so autopilot moves don't pin and outside calls do.
- **The demo never waits on the LLM.** If it is slow, rate-limited or wrong twice, it holds, and the policy acts if the SLO is being violated.

**My earlier calls:**
- **Runtimes.** Node (control plane, workers, UI), Python (fraud, recommend), Java (pricing). No .NET.
- **Execution.** Process runner, not Docker. Workers are forked Node processes; the IPC traffic ingress is disclosed honestly.
- **Brains.**
  - The deterministic policy autopilot is the default demo brain.
  - The LLM architect (Groq or OpenAI) is optional, when a key is present.
  - Outside MCP clients are supported.
- **UI.** Browser Graft polling at 10 Hz (no REST); dark-field microscopy look; Vite + React + TS.
- **Grafts.** Vendored as tarballs for reproducibility; generation needs internet, the demo doesn't.
- **SLO.** p99 ≤ 150 ms.
- **Load.** Flash-sale peak about 900 orders/s. Calibrated so the monolith breaks and the split recovers on this laptop; the numbers are tuned after calibration.
- **Repo.** Root = workspace root (`d:\downloads\graft hacks`), project name `mitosis`, MIT licence.

**Left to the builder:**
- exact animation physics and colours;
- chart library details;
- histogram bucket layout;
- PowerShell sampler implementation details;
- naming of internal modules;
- prompt wording and the exact trigger bands for LLM episodes;
- scenario curve shapes.
