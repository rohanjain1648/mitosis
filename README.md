# Mitosis

**Service boundaries that move themselves.** Mitosis runs a checkout backend written in Node, Python and Java as one process, then splits its hot module into separate processes when a flash sale hits, and folds it back in when traffic falls. It does this under live load, without dropping an order in any migration, and with no integration code. The boundary is a Graftcode config string, and a policy or an LLM decides where it goes.

![A flash sale: the fraud module splits out of the monolith and p99 recovers](docs/media/mitosis.gif)

Built for [Graft Hacks](https://spaces.geekroom.co.in/hackathons/graft-hacks). The full run of the demo, about 2 minutes, is in [docs/media/mitosis-run.mp4](docs/media/mitosis-run.mp4).

## What you see

| | |
|---|---|
| ![monolith](docs/media/monolith.png) | **The monolith.** One OS process (the membrane) runs the Node checkout flow with the Python fraud and recommend modules and the Java pricing engine embedded in-process through Graftcode. |
| ![split](docs/media/split.png) | **Mitosis.** Under a flash sale, fraud takes most of the worker's time and p99 breaks the 150 ms SLO. The policy splits fraud into gateway replicas: same class, same call, new processes. p99 recovers, shedding stops, and the migration itself drops no order. |
| ![fusion](docs/media/fusion.png) | **Fusion.** Someone insists pricing should be its own service. The policy measures 2.2 ms on the network for 0.4 ms of work and advises a merge. Accepting it folds pricing back in. |
| ![night](docs/media/night.png) | **Night.** Load falls to 40 orders/s. Fraud would now use about 10% of a worker, so it folds back in. One PID again. |

The decisions in the right-hand panel come from a deterministic policy by default. With a Groq or OpenAI key, an LLM architect makes them through the same tools, and you can ask it to act in plain language.

## How it works

```
 Browser UI ──Graft (ws)──►  control plane, hosted by gg on :7000  ◄── MCP (/mcp) ── Claude Code, Cursor, VS Code…
                             facade · supervisor · placement engine · load generator · telemetry
                             policy autopilot · LLM architect (optional) ──► Groq / OpenAI
                                  │ IPC: orders in, results out           │ spawn / stop / heal
                                  ▼                                       ▼
            worker: Node checkout (flow.js)                     gg replicas
              PricingEngine (Java)    inMemory ─or─ ws ───────►  pricing   :7141…
              FraudScorer (Python)    inMemory ─or─ ws ───────►  fraud     :7101…7106
              Recommender (Python)    inMemory ─or─ ws ───────►  recommend :7121…
```

1. **Workers are the application.** A worker runs `flow.js` for each order. The flow calls `g.FraudScorer.score(...)` and knows nothing about where fraud runs.
2. **The control plane is the platform.** It generates open-loop traffic, measures latency and CPU, decides on a placement, and applies it.
3. **Moving a boundary is a migration.** The control plane starts replicas if needed, starts new workers whose Grafts point at the new place, moves traffic to them, and drains the old workers. It records every migration with how many orders it dropped (always 0 so far).

The IPC channel between the control plane and the workers is the load balancer in front of the app: it delivers orders and returns results. Every call between modules goes through a Graft.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) covers the components, the IPC protocol, the migration steps, the policy rules, the LLM loop and what is measured.

## How Graftcode is used

**1. One process, three languages.** In the monolith, each module's Graft is configured in-memory. Hypertube embeds CPython and the JVM in the Node worker:

```js
// apps/worker/src/graft-config.js
`name=${graftName};host=inMemory;runtime=python;modules=${absoluteReceiverPath};stateless=true`
```

**2. The same Graft, remote.** When a module splits out, the only change is the config string. Each replica is a Graftcode Gateway hosting the same receiver:

```js
`name=${graftName};host=ws://127.0.0.1:7101/ws;runtime=python;stateless=true`
```
```
gg --modules workloads/flashcart/modules/fraud --port 7101 --httpPort 7301 --GMA=0 --GSMU=0
```

**3. Business code that never changes.** The flow is the same in every placement:

```js
// workloads/flashcart/flow.js
const [score] = await Promise.all([
  amount > FRAUD_THRESHOLD ? g.FraudScorer.score(amount, items, order.country, order.accountAgeDays, order.velocity) : 0,
  order.id % 2 === 0 ? g.Recommender.suggest(order.lines[0].sku, 4) : null,
]);
```

**4. Generated, vendored Grafts.** `npm run grafts` starts gg for each receiver, reads the install command from `/npm`, and packs the generated package into `vendor/grafts/`. A worker loads up to 6 aliased copies of one Graft, so it can hold an in-memory copy and several remote ones at once:

```json
"@mitosis-graft/fraud-0": "file:../../vendor/grafts/fraud.tgz",
"@mitosis-graft/fraud-1": "file:../../vendor/grafts/fraud.tgz",
```

**5. The control plane's API is a Graft too.** The browser UI calls the control plane's static methods through its generated Graft, with no REST client and no DTOs:

```ts
// apps/ui/src/graft.ts
import { GraftConfig, Mitosis } from "@mitosis-graft/facade-0";
GraftConfig.host = "ws://localhost:7000/ws";
const snap = JSON.parse(await Mitosis.getSnapshot());
await Mitosis.splitModule("fraud", 2, "dragged in the UI");
```

**6. MCP for free.** The same static methods are MCP tools at `http://localhost:7000/mcp`. The LLM architect reads its tool list from there, and so can any agent:

```js
// apps/control-plane/src/facade.js
/** Extract a module into N gg replicas (1-6). @param {string} module @param {number} replicas @param {string} reason @returns {Promise<string>} JSON */
static async splitModule(module, replicas, reason) {
  return act("splitModule", (rt) => rt.commands.split(String(module), Number(replicas), ext(reason)));
}
```

**7. Vision.** gg's Vision at http://localhost:7000/GV shows the facade; each replica serves its own on its port. The details panel of every nucleus in the UI links to it.

The UI's zero-glue meter counts the integration code the project contains: 0 lines.

## Quickstart (Windows)

You need Node 22+, Python 3.12 (64-bit) and a JDK 21+.

```
git clone <this repo> mitosis
cd mitosis
npm run setup
npm run demo
```

- `npm run setup` checks the three runtimes and says exactly what is missing. It then downloads Graftcode Gateway 1.5.2 into `tools/gg/`, installs the packages and builds the Java pricing module.
- `npm run demo` starts everything in about 10 s and prints the URLs:
  - the UI at http://localhost:5173;
  - Vision at http://localhost:7000/GV;
  - MCP at http://localhost:7000/mcp.

  Ctrl+C stops every process it started.

In the UI, the keys **1–4** run the scenarios (steady, flash sale, night, chaos) and **R** resets to the monolith. Drag a nucleus out of the worker to split it, or into the worker to merge it, or click it for details and buttons. [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) is the five-minute run of show.

Other commands:

| Command | What it does |
|---|---|
| `npm run rehearse` | Drives the whole run of show over MCP and asserts every beat. It starts a demo if none is running. Add `-- --llm` to let the LLM drive the night beat (needs a key). |
| `npm test` | Unit tests: control plane, worker, Python receivers and the Java self-check. |
| `npm run test:integration` | Boots real gateways and workers: healing, MCP, migrations, parity and pins. |
| `npm test -w apps/ui` / `npm run e2e -w apps/ui` | UI unit tests / Playwright end-to-end tests (they start a demo). |
| `npm run grafts` | Regenerates the vendored Grafts (needs internet). |
| `npm run media` | Re-captures the screenshots, GIF and video from a running demo (needs ffmpeg). |

Python is found at `%LOCALAPPDATA%\Programs\Python\Python312\python312.dll` (where the python.org installer puts it) unless `HYPERTUBE_PYTHON_RUNTIME_PATH` points elsewhere, and Java at `C:\Program Files\Java\jdk-22` unless `JAVA_HOME` is set. The first run activates Hypertube's in-memory runtime and writes `hypertube.lic` into the repo root (gitignored); `npm run setup` keeps a copy in `%LOCALAPPDATA%\mitosis\`.

### Linux and macOS

Mitosis was built and tested on Windows 11 only. The code is portable, but the following differ and are untested:
- `scripts/setup-gg.mjs` downloads the Windows build of gg. Put the gg for your platform at `tools/gg/bin/gg` instead.
- Set `HYPERTUBE_PYTHON_RUNTIME_PATH` to your `libpython3.12` shared library and `JAVA_HOME` to your JDK.
- Process sampling falls back to `ps`.

## LLM architect (optional)

Copy `.env.example` to `.env` and fill in one key:

```
GROQ_API_KEY=...        # or OPENAI_API_KEY=...
```

- **Groq** uses `openai/gpt-oss-120b` through Chat Completions by default. **OpenAI** uses `gpt-6.2-sol` through the Responses API. `LLM_PROVIDER`, `LLM_MODEL` and `LLM_BASE_URL` override the choice.
- In **LLM** mode, the model makes the placement decisions. The policy still heals, and it acts itself if the model is slow or rate-limited. The ask box works in every mode.
- Calls are rate-limited (`LLM_MIN_INTERVAL_MS`, 8 s by default) and capped per session (`LLM_MAX_CALLS_PER_SESSION`, 60 by default).
- The key stays in `.env`. It never reaches the logs, the snapshots, the decision log or the browser.
- `npm run test:llm` checks the key with one real tool call.

Without a key, everything else works and the policy decides.

## Drive it from your own agent (MCP)

Mitosis needs no key for outside agents; they bring their own model. While the demo runs:

- **Claude Code:** the repo's `.mcp.json` already points at `http://localhost:7000/mcp`. Open the repo and ask, for example, "Isolate recommend into 2 replicas but keep pricing in-process."
- **Cursor** (`.cursor/mcp.json`):
  ```json
  { "mcpServers": { "mitosis": { "url": "http://localhost:7000/mcp" } } }
  ```
- **VS Code** (`.vscode/mcp.json`):
  ```json
  { "servers": { "mitosis": { "type": "http", "url": "http://localhost:7000/mcp" } } }
  ```
- **Clients that only speak stdio:**
  ```json
  { "mcpServers": { "mitosis": { "command": "npx", "args": ["-y", "mcp-remote", "http://localhost:7000/mcp"] } } }
  ```
- **No agent:** `npx @modelcontextprotocol/inspector`, then connect to `http://localhost:7000/mcp` (Streamable HTTP) to browse and call the tools.

The tools are `getSnapshot`, `describeSystem`, `getDecisionLog`, `splitModule`, `mergeModule`, `scaleModule`, `scaleWorkers`, `applyPlan`, `setLoad`, `runScenario`, `setAutopilot`, `pinModule`, `unpinModule`, `acceptAdvice`, `injectFault`, `askArchitect` and `resetDemo`. A change made by an outside agent pins the module, so the autopilot leaves it alone and posts advice instead.

## Measured results

Measured on one Windows 11 laptop (Node 22, Python 3.12, JDK 22) by `npm run rehearse`, the integration suite and the media capture, on 2026-12-19. The machine is fast enough that the load is scaled by ×0.86 at most; slower machines get proportionally lower rates.

| What | Result |
|---|---|
| `npm run demo`, from the command to a ready UI, MCP and Vision | 10–12.5 s (29 s on the first run of a fresh clone) |
| Flash sale: from the load spike to fraud split out | 13–18 s |
| p99 after the split (SLO 150 ms) | 39–58 ms, with 2 fraud replicas |
| Chaos: a killed fraud replica healed, on the same port | 1.0–1.4 s |
| One migration (start replicas, warm new workers, move traffic, drain) | 6.6–8.7 s |
| Pricing split out from outside: network cost per call vs. the work itself | 2.2–4.1 ms vs. 0.37–0.42 ms, so the policy advises a merge |
| Night: fraud's share of a worker when it folds back | 9–11% |
| Memory, monolith vs. split (all Mitosis processes) | 232 MB vs. 415 MB |
| Orders dropped across every migration (6–7 per rehearsal) | 0 |

Tests: control plane 162 unit tests, worker 21, UI 21 (Vitest), Python receivers and the Java self-check; 5 integration tests against real gateways; 2 Playwright end-to-end tests, including dragging a nucleus to merge it. The full rehearsal passes end to end, also from a fresh clone after `npm run setup`.

## Honest limitations

- **One machine.** Replicas are processes on localhost ports, not hosts. Moving across machines would need a placement layer over hosts and the same config strings with real addresses.
- **Windows only, as tested.** See the Linux and macOS notes above.
- **The LLM path is tested against Groq only.** With `openai/gpt-oss-120b`, `npm run test:llm` and `npm run rehearse -- --llm` pass (the LLM drives the night fold-back). The OpenAI Responses adapter is tested against a stub only. The LLM's written reasons can misstate numbers, for example a per-second total given as a per-call cost; the tool call it makes is checked, its prose is not.
- **The flash sale peaks at 400 orders/s, not the 900/s the design aimed for.** Scenario rates are also scaled down on slower machines, so the story plays the same everywhere.
- **A remote replica costs more than the module's own work.** Each fraud replica serves about 165 calls/s: about 6 ms per call, against 2–3 ms of scoring. The first split is sized from the embedded cost, so under a flash sale it is usually one replica short, and the scale-up rule adds one within about 10 s. Calls in that window may time out and count as errors.
- **Overload sheds orders.** Until the split lands, a flash sale above the monolith's capacity fills the 600 in-flight slots and the rest are turned away at the door, roughly 100–170 orders/s for those seconds. The header shows shed orders per second and in total; the "orders dropped" meter counts only orders lost by migrations, which is 0.
- **A migration takes 6–10 s,** mostly because each new worker warms its Grafts, including the embedded JVM and CPython. Orders keep flowing meanwhile.
- **Stateless modules only.** Moving a stateful module would need its state to move too.
- **The MCP endpoint has no authentication.** It listens on localhost for the demo.
- **Graft generation needs internet,** and the free registry's URLs change on every gg start. That is why the Grafts are vendored; running the demo needs no internet except for the LLM.

## Repository

```
apps/control-plane   the platform: facade (MCP + browser Graft), supervisor, engine, policy, architect
apps/worker          the checkout worker: loads Grafts, runs the workload flow
apps/ui              Vite + React demo UI (talks to the control plane only through its Graft)
workloads/flashcart  manifest, flow.js, receivers: fraud and recommend (Python), pricing (Java)
vendor/grafts        generated Grafts, vendored as tarballs
scripts              setup, demo, rehearse, grafts, media capture
docs                 architecture, demo script, spike findings, design spec and plan
```

MIT licence. See [LICENSE](LICENSE).
