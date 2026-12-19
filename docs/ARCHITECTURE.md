# Mitosis architecture

Mitosis runs a polyglot checkout backend and moves its service boundaries while it serves live traffic. The same Python and Java classes run inside a Node process, or as separate processes behind a Graftcode Gateway, depending on one config string. A control plane measures the load and decides where each module should run. It decides through a deterministic policy, an LLM, or a person.

This document covers the components, the IPC protocol, how a placement is applied, the policy rules, the LLM architect, and what is measured and how. The design rationale is in [the design spec](superpowers/specs/2026-12-18-mitosis-design.md). The spike that proved each Graftcode assumption is in [spike-findings.md](spike-findings.md).

## Components

```
                ┌────────────────────────── control plane (Node, hosted by gg :7000) ─────────────┐
 Browser UI ──Graft(ws)──►  Mitosis facade (static methods)  ◄──MCP (http /mcp)── any MCP client
 (Vite+React)             │  getSnapshot, splitModule, …     │
                          │  Supervisor · Placement engine · Load generator · Router · Telemetry
                          │  Brains: policy autopilot · LLM architect ──HTTPS──► Groq or OpenAI
                          └──────┬──────────────────────────────────────────────┬──────────────────┘
                     IPC (orders, results, stats)                     spawn/stop/health (/status)
                                 ▼                                              ▼
              ┌── worker process(es): Node checkout ─────┐        ┌── gateway replicas (gg) ──────────┐
              │ flow.js calls Grafts only:               │  ws    │ fraud (Python)     :7101 … :7106  │
              │  PricingEngine (Java)   inMemory | ws ───┼──────► │ recommend (Python) :7121 …        │
              │  FraudScorer (Python)   inMemory | ws    │        │ pricing (Java)     :7141 …        │
              │  Recommender (Python)   inMemory | ws    │        └────────────────────────────────────┘
              │ (CPython and the JVM embedded in-process) │
              └──────────────────────────────────────────┘
```

| Component | Where | Job |
|---|---|---|
| Facade | `apps/control-plane/src/facade.js` | The public surface: static methods that are a browser Graft for the UI and MCP tools for agents at once. Reads are synchronous and return JSON strings. Mutations return `{ok, message}` and record their outcome in `snapshot.results`. |
| Boot | `apps/control-plane/main.js` | Loads `.env`, the manifest and the calibration, kills processes left by a crashed run, boots the monolith, and starts the autopilot tick. |
| Supervisor | `src/supervisor.js` | Spawns and stops gg replicas (`gg --modules <receiver> --port P --httpPort Q --GMA=0 --GSMU=0`) and worker processes. Waits for `/status`, records PIDs in `run/pids.json` and respawns replicas on their port. |
| Placement engine | `src/engine.js` | Applies a placement plan as one migration, heals dead replicas (one respawn per slot at a time), and records every migration. |
| Router | `src/router.js` | The traffic ingress. It sends orders round-robin to ready workers over IPC and sheds above 2000 in flight. |
| Load generator | `src/loadgen.js` | Open loop: every order has its own intended send time, whatever the responses do. Scenarios are constants or ramps from the manifest. |
| Telemetry | `src/telemetry.js`, `window.js`, `histogram.js`, `sampler.js` | Turns results, worker stats and process samples into the signals the policy reads. |
| Policy | `src/policy.js` | Pure rules that map signals and state to at most one action, plus heals and advice. |
| Commands | `src/commands.js` | The single command layer behind the facade, the policy and the LLM: validation, pins, cooldowns, advice and the decision log. |
| LLM architect | `src/architect/` | The optional LLM loop with Groq and OpenAI adapters. Its tools are the gateway's own MCP tool list. |
| Worker | `apps/worker/` | A Node process that loads one Graft copy per module placement and runs the workload's `flow.js` for each order. |
| Workload | `workloads/flashcart/` | The manifest, the flow and the receivers: pricing (Java), fraud and recommend (Python). Everything above reads the manifest, so a new workload is a new folder. |
| UI | `apps/ui/` | Vite + React. It talks to the control plane only through the generated facade Graft. |

**Why IPC between the control plane and workers is not cheating.** The IPC channel is the load balancer in front of the application: it delivers orders and returns results. Every call between modules goes through a Graft, and the flow code contains no networking.

## The placement model

```
Placement = { workers: n, modules: { [name]: { mode: "embedded" } | { mode: "extracted", replicas: k } } }
```

- **Embedded.** Each worker's Graft copy for the module is configured as `name=<graft>;host=inMemory;runtime=python|jvm;modules=<absolute receiver path>;stateless=true`. The receiver runs inside the worker, in CPython or a JVM that Hypertube embeds.
- **Extracted.** The module runs in `k` gg processes. A worker loads one Graft copy per replica, each configured as `name=<graft>;host=ws://127.0.0.1:<port>/ws;runtime=…;stateless=true`, and round-robins calls over the copies. The round-robin cursor persists across orders.
- **The monolith** is one worker with every module embedded: one PID running Node, CPython and the JVM.

The config strings are built in `apps/worker/src/graft-config.js`. They are the only thing that changes when a boundary moves.

## Applying a plan

`engine.apply(desired, {actor, reason})` runs one migration at a time:

1. **Diff** the current and desired plans into actions: start or stop replicas, swap workers, change the worker count.
2. **Start new replicas** concurrently. Port allocation is serialised so two replicas never share a port. Each replica must answer `GET /status`.
3. **Rolling worker swap**, one slot at a time:
   1. Spawn a worker with the new Graft configs.
   2. Wait for `ready`. The worker warms every Graft copy and digests 50 fixed inputs per module.
   3. Route new orders to it.
   4. Send `drain` to the old worker. It finishes its in-flight orders and exits; it is stopped if it makes no progress for 3 s.
4. **Stop surplus replicas** once no worker references them.
5. **Record the migration**: plans before and after, duration, orders dropped and errors, actor and reason. If a worker fails to start, the migration rolls back to the old placement.

**Healing.** When a replica dies, the engine respawns it on the same port, and workers reconnect on their next call. Calls in the gap fail fast (2 s per-call timeout) and count as errors. Concurrent heal requests for one slot share a single respawn, and a slot that a live replica already holds is not respawned. A new worker that warms up while a replica is down skips that copy instead of failing the migration.

**Lost workers and failed migrations.** A worker that crashes is replaced; if it crashed while a migration owned the slots, it is replaced when the migration ends, and a failed restart is retried every 2 s. A migration that fails rolls back, appears in the decision log with its error, and backs the module off from the autopilot for 30 s, doubling per consecutive failure up to 5 minutes. Shed orders count against the SLO, so a system that serves nothing is never "within SLO".

## IPC protocol (control plane ↔ worker)

Node `child_process.fork` IPC with JSON messages. The types are in `apps/worker/src/protocol.js`.

| Message | Direction | Payload |
|---|---|---|
| `init` | CP → worker | `workerId`, `manifestPath`, `grafts: { [module]: { copyName, config }[] }` |
| `ready` | worker → CP | `warmupMs`, `digests: { [module]: sha1 }` (parity across placements) |
| `order` | CP → worker | `id`, `order` (lines, tier, country, …) |
| `result` | worker → CP | `id`, `ok`, `decision`, `amount`, `timings: { [module]: ms[] }`, `flowMs`, `error?`, `errorModule?` |
| `stats` | worker → CP, every 500 ms | event-loop delay p99, `process.cpuUsage()`, RSS |
| `calibrate` / `calibration` | CP ↔ worker | measured embedded service time per module |
| `drain` / `drained` | CP ↔ worker | stop taking orders, finish in-flight ones, report completed count |
| `fatal` | worker → CP | start-up error text |

## What is measured, and how

- **End-to-end latency** runs from an order's *intended* send time to its result, so queueing and a blocked event loop count (no coordinated omission).
- **Per-module call time** is measured in the worker around each Graft call. For an embedded call, only its synchronous part counts. Remote calls are timed until they settle.
- **Histograms** are log-bucketed (1 µs to 60 s) in 1 s slices, aggregated over sliding 5 s and 15 s windows. Rates divide by the time a window actually covers, which excludes the unelapsed part of the newest slice.
- **Process CPU and memory** come from a persistent PowerShell sampler on Windows (`ps` on POSIX). It samples the worker and replica process trees every second.
- **Calibration.** At boot, each module is called 200 times embedded to measure its service time. Scenario rates are then scaled by `Σ reference cost / Σ measured cost`, clamped to 0.25..1, so the story plays the same on slower machines.
- **Parity.** Every worker digests 50 fixed inputs per module when it starts. The digests must match across placements, and the UI shows "results identical in every placement".

Derived signals the policy reads:
- **busy share:** embedded call time ÷ wall time, floored by rate × calibrated service time;
- **projected share:** the same, for an extracted module, if it ran embedded;
- **replica utilisation:** demand × service time ÷ replicas;
- **hop overhead:** remote call time minus calibrated service time;
- **error rate**;
- **SLO status:** p99 ≤ 150 ms and errors ≤ 1%.

## Policy rules

The policy is evaluated every 2 s. It allows at most one migration in flight and a 30 s cooldown per module, except where noted. The first rule that matches acts.

| # | Rule | Condition | Action |
|---|---|---|---|
| 1 | Heal | A replica died. | Respawn it on the same port (pinned modules too). |
| 1 | Heal-merge | Error rate > 5% for 10 s and not overloaded. | Merge back in-process. Skips the cooldown. |
| 2 | Split | Embedded, under pressure (SLO broken, worker CPU > 85% or loop lag > 50 ms), busy share > 40%, and the work worth a hop (service time ≥ 2 × the 0.5 ms hop estimate). | Extract with `ceil(demand × serviceMs / 0.6)` replicas, clamped to 1..6. |
| 3 | Scale up | Replica utilisation > 75%, or median call ≥ 1 s (calls queueing into the timeout). | Add one replica (max 6). Skips the cooldown while errors exceed 5%. |
| 4 | Merge chatty | Hop overhead > 2 × service time, projected share < 30%, worker CPU < 60%. | Merge back in-process. |
| 5 | Consolidate | Projected share < 25% for 20 s and worker CPU < 60%. | Fold the module back into the worker. |
| 6 | Scale down | Utilisation < 25% for 20 s. | Shrink to the replicas the demand needs, in one step. |

- The dead band between consolidate (< 25%) and split (> 40%), plus the cooldowns, prevents flapping.
- **Pins.** An explicit call pins the module: from the UI, an MCP client, or the ask box. The autopilots never move a pinned module. When a rule would act on one, the policy posts **advice** instead, and `acceptAdvice` applies it and unpins.
- **Decision records.** Each decision carries the trigger metrics, a one-sentence rationale, the expected effect and, after the migration, the observed effect.

## The LLM architect

The LLM architect is optional. It needs `GROQ_API_KEY` or `OPENAI_API_KEY` in `.env`.

- **Autopilot mode.**
  - **Episodes.** An episode starts when the policy has a would-be action or a watched signal crosses a band. One episode runs at a time, never during a migration, and episodes are at least `LLM_MIN_INTERVAL_MS` apart (8 s by default).
  - **The call.** One call per episode. The request carries `describeSystem()`, pins and cooldowns, with the policy's action as a hint. `tool_choice` is `required`. The model answers with one tool call: an action, or `hold(reason)`.
  - **Safety.** The policy still heals. If the LLM cannot answer while the SLO is broken (a 429 back-off, the call budget spent, a timeout or invalid answers), the policy acts, and the decision record says "LLM unavailable, policy acted". A deliberate LLM decision, a hold included, stands until the LLM is asked again (at most every `LLM_MIN_INTERVAL_MS`).
- **Tools.** The tools are the gateway's own MCP list (`tools/list` from `/mcp`), mapped to function definitions. Before anything runs, every call is validated against the schema and the domain rules: known module, replicas 1..6, not pinned, not cooling down, no migration in flight.
- **Ask the architect.** Up to 4 tool rounds with `tool_choice: auto`. Changes made this way pin the module, because a person asked for them.
- **Providers.**
  - Groq uses Chat Completions.
  - OpenAI uses the Responses API with strict schemas.
  - Both run on the `openai` SDK with retries off and a 15 s timeout.
  - A 429 holds the loop until `retry-after` has passed.
  - A session is capped at `LLM_MAX_CALLS_PER_SESSION` calls (60 by default).
- **Secrets.** Keys stay in `.env` and are redacted from logs, snapshots, the decision log and the transcript.

## Graft generation

`npm run grafts` starts gg for each receiver and for the facade, reads `/npm` for the install command, and runs `npm pack` on the generated package. The result goes into `vendor/grafts/` together with the `/libraries` surface. The workspaces depend on those tarballs, so installs work offline, even though gg's free registry URL changes on every start. Generation needs internet; running the demo does not.

Workers load each module up to 6 times under aliases (`@mitosis-graft/<module>-<i>`), each with a unique `GraftConfig.graftName`. This lets one process hold an in-memory copy and several remote copies of the same Graft.
