# Mitosis feasibility spike: findings

Spike code is in `spike/`. Raw outputs go to `spike/out/` (gitignored). Dates are 2026-12-19, gg v1.5.2, on the Windows 11 laptop.

## Summary

| Risk | What it asks | Status | Chosen path |
|---|---|---|---|
| R1 | gg hosts Python and Java receivers, publishes Grafts, Node calls them remotely | **PASS** | Vendored tarballs; remote config `host=ws://…/ws` |
| R2 | Python and JVM run in-memory inside one Node process | **PASS** | `host=inMemory` + absolute `modules=`; `hypertube-binaries@3.1.3`; key and Python DLL env |
| R3 | The control plane runs inside gg with a live loop and child processes | **PASS** | `gg --modules <cp package.json> --GSMU=0`, no `--runApp`; fork workers with an explicit system-node `execPath` |
| R4 | Several copies of one Graft in one process | **PASS (rule)** | Aliased copies, each with a unique `GraftConfig.graftName`; client round-robin |
| R5 | A browser Graft polls the control plane at 10 Hz | **PASS** | Vite with an ES2022 target; no polyfills |
| R6 | The spaced repo path works | **PASS** | Absolute paths via `--modules` and in `modules=`; args arrays; no junction |
| R7 | MCP surface (receivers and facade) | **PASS** | Streamable HTTP, JSON responses, bare tool names, loose param types |
| R8 | Node, CPython and the JVM coexist in one process | **PASS** | Both runtimes in one worker; 128 MB RSS |
| R9 | Groq/OpenAI function calling | **PASS (Groq)** | Live on Groq `openai/gpt-oss-120b`: one valid `splitModule` call; OpenAI verified against a stub only |

### Values Phase B depends on

- **gg:**
  - `tools/gg/bin/gg.exe`.
  - `--modules <abs path>`; booleans in `=` form.
  - Runtime replicas use `--GMA=0 --GSMU=0` and are up in about 1 s.
  - The control plane uses `--GSMU=0` (about 4 s).
  - Python gg needs `HYPERTUBE_PYTHON_RUNTIME_PATH`.
- **Graft packages:** `@graft/pypi-<name>`, `@graft/maven-groupid_<g with . → ->_artifactid_<a>`, `@graft/npm-<name>`. Always read `GraftConfig.graftName` at runtime.
- **Cost per call:** a hop is about 1.6–2 ms p50 (p99 4–13 ms); embedded is about 0.12–0.17 ms p50. A cold embedded first call is 2.1–2.7 s.
- **In-memory environment:** `HYPERTUBE_KEY`, `HYPERTUBE_PYTHON_RUNTIME_PATH`, `JAVA_HOME`. The licence is `hypertube.lic` in the process cwd (repo root).
- **Java:** compile with `javac --release 21 -parameters`.
- **Tests:** `node --test` takes globs, not bare directories (Node 22.14).

## Task 1: gateway download and receiver hosting (R1, R6)

### Gateway install

- `node scripts/setup-gg.mjs` downloads the zip (97,689,036 bytes, checked) and extracts it.
- **The executable is `tools/gg/bin/gg.exe`**, not `tools/gg/gg.exe`.
- Extraction must use Windows' `C:\Windows\System32\tar.exe`. Git Bash's GNU `tar` reads `D:` as a remote host and fails.
- gg unpacks its runtimes into `.graftcode/1.5.2/` under **its working folder** (about 100 MB+). That folder is gitignored.

### Command line (differs from the docs)

- `gg --help` lists **no positional module argument**. Use `--modules <absolute path>`.
- **Boolean flags need the `=` form**: `--GMA=0`, `--GSMU=0`. `--GSMU 0` exits with code 109 ("argument was not expected: 0").
- `--verbosity info` prints the install commands and a timeline; the default `warning` doesn't.
- `--gatewayName <name>` exists (stable name sent to GSMU). Not needed yet.
- `GET /status` answered on the main `--port`. `/npm`, `/libraries` and `/mcp` are on the main port too.

### Python receiver (`spike/receivers/fraud_py`)

- **gg's bundled Python can't find its stdlib** (`ModuleNotFoundError: No module named 'encodings'`, exit 1).
- **Fix:** set `HYPERTUBE_PYTHON_RUNTIME_PATH=%LOCALAPPDATA%\Programs\Python\Python312\python312.dll` in gg's environment. Required for every Python gg.
- The first-ever start spends about 2 min in "Preparing GMA files for runtime: python" (one time, cached in `.graftcode/`).
- A warm start takes 16–20 s to `/status` 200, mostly module analysis (about 10 s) and the UGM upload.
- Install command: `npm install --registry https://grft.dev/<guid>__free @graft/pypi-spike-fraud@1.0.0`.
  - **The registry GUID changes on every gg start.** Vendoring (Task 2) is required.
  - The package name is `@graft/pypi-<pyproject name>`.
- `/libraries`: runtime `Python`, library `spike-fraud` 1.0.0, type `fraud_scorer.FraudScorer` (module `fraud_scorer`).
- MCP tools: `score`, `whoami`. The description is `Static method fraud_scorer.FraudScorer.score`.
  - `score` schema: `amount: number, items: integer, country: string|integer|number, account_age_days: integer, velocity: integer`, all required. Python type hints become the schema.

### Java receiver (`spike/receivers/pricing_java`)

- Works with no extra environment: gg finds `C:/Program Files/Java/jdk-22/bin/server/jvm.dll` through `JAVA_HOME`. A start takes about 3 s.
- **Compile with `javac -parameters`.** Without it, MCP parameter names are `arg0, arg1, arg2`. With it they are `sku, qty, tier`. Task 9's `build-java.mjs` must pass `-parameters`.
- Install command: `npm install --registry https://grft.dev/<guid>__free @graft/maven-groupid_dev-mitosis-spike_artifactid_spike-pricing@1.0.0`.
  - The package name is `@graft/maven-groupid_<groupId with . → ->_artifactid_<artifactId>`.
- `/libraries`: runtime `Jvm`, library `dev.mitosis.spike:spike-pricing:1.0.0`, type `spike.PricingEngine`.
- MCP tools: `quote(sku, qty:integer, tier)` and `whoami`.

### MCP transport (R7, receiver side)

- Streamable HTTP at `POST http://127.0.0.1:<port>/mcp`. Responses are **`application/json`** (not SSE).
- `initialize` returns `serverInfo {name: "graftcode-gateway", version: "0.1.0"}`, protocol `2025-06-18`, and an `Mcp-Session-Id` header.
- `tools/call` returns `{content:[{type:"text", text:"0.348625"}], structuredContent:{value:0.348625}}`.

### Fast replicas (important for scale-out timing)

Measured on fraud (Python), warm cache:

| Flags | `/status` up | First MCP call |
|---|---|---|
| (default) | 18.0 s | works with bare name `score` |
| `--GSMU=0` | 16.5 s | works with bare name |
| `--GMA=0 --GSMU=0` | **0.7–1.0 s** | bare name fails (`Invalid fully qualified member name`); works with `fraud_scorer.FraudScorer.score` or with `--mcpBaseClass fraud_scorer.FraudScorer` |

- **Chosen path:** for each module, one "primary" gg runs with analysis on and publishes the Graft once, at startup or at vendoring time. **Scale-out replicas start with `--GMA=0 --GSMU=0`.** That makes a split's new replica ready in about 1 s, well inside the 10 s target.
- Task 2 still has to confirm that Graft WebSocket calls reach a `--GMA=0` replica.

### R6 (spaced path)

PASS. `--modules "D:\downloads\graft hacks\spike\receivers\fraud_py"` and the jar path work as one argument when spawned from Node (`spawn` with an args array). No junction needed.

## Task 2: remote calls through vendored Grafts (R1)

**R1: PASS.**

### Vendoring

- `node scripts/vendor-graft.mjs "<install command>" spike/vendor` runs `npm pack` against the Graft registry. Unit tests: `node --test "scripts/test/*.test.mjs"` (3 pass).
  - **Use a glob.** On Node 22.14, `node --test scripts/test/` (a bare directory) fails.
- **The registry keeps serving a package after its gg has stopped.** Vendoring can run straight after a publishing gg run.
- On Windows `npm` is `npm.cmd` and needs `shell: true`. The shell joins arguments unquoted, so every argument is wrapped in `"…"` (the spaced path).
- Tarballs are about 12 KB: `config.cjs/js`, `<Class>.js`, `index.cjs/js`, `utils.js`, `dist/*`.
  - `"type": "module"`, with `exports.require` pointing at `./index.cjs`, so CommonJS `require` works.
  - No install scripts. The only dependency is `hypertube-nodejs-sdk@3.2.1` (no install scripts; it pulls in `ws`, `buffer`, `js-yaml`).
- The package name inside the tarball can differ from the install command. Pricing's install command says `@graft/maven-groupid_dev-mitosis-spike_…`, but its `package.json` says `…dev_mitosis_spike…`. Install it under an alias key (`"@graft/maven-spike-pricing": "file:…tgz"`); `require` follows the key.

### The generated `GraftConfig` (from `config.cjs`)

- Public static fields: `graftName`, `graftConfigEnvVar` (for example `GRAFTCODE_CONFIG_PYPI_SPIKE_FRAUD`), `runtimeName` (`python` or `jvm`), `module` (the library name, for example `spike-fraud`), `host` (default `"inmemory"`), `stateless` (default `false`), `headers`.
- `setConfig(str)` adds config at User priority.
- `init()` runs once, on the first call. It reads config in this order:
  1. env `<graftConfigEnvVar>`;
  2. env `GRAFTCODE_CONFIG`;
  3. the files `<graftName>-config.{json,yaml,txt}` and `graftcode-config.{json,yaml,txt}` in the cwd;
  4. a default built from the static fields: `name=<graftName>; runtime=…; [modules=…;] host=…; stateless=…`.
  - It then calls `RuntimeBridge.initializeRc(graftName)`. **The runtime context is keyed by `graftName`** (relevant to R4).
- For `inMemory`, `module` resolves against the installed package folder (`resources/<module>`). The vendored packages have no `resources/`, so in-memory needs an explicit absolute `modules=` (Task 3).
- **The SDK prints every config step to stdout** ("Adding config from source…"). Workers must silence or redirect it.
- The default response timeout is 180 s (`_responseTimeoutInSeconds`).

### Working remote config

```js
const { GraftConfig, FraudScorer } = require("@graft/pypi-spike-fraud");
GraftConfig.host = "ws://127.0.0.1:7901/ws";
GraftConfig.stateless = true;
await FraudScorer.score(250.5, 3, "IN", 12, 4); // 0.348625
```

All calls return Promises. `whoami()` returned the gg runtime PID, not the caller's.

### Hop cost (200 sequential calls each, warm, same laptop)

| Gateways | fraud p50 / p99 | pricing p50 / p99 | First call | 64 concurrent fraud calls |
|---|---|---|---|---|
| default | 1.63 / 4.33 ms | 1.82 / 13.0 ms | 124 / 26 ms | 75 ms |
| `--GMA=0 --GSMU=0` | 1.95 / 8.55 ms | 2.09 / 4.54 ms | 66 / 37 ms | 63 ms |

- **Graft WebSocket calls work against `--GMA=0 --GSMU=0` replicas.**
- **Chosen path:**
  - Every runtime gg (primary and replica) starts with `--GMA=0 --GSMU=0` (about 1 s).
  - Analysis and publishing happen only in `npm run vendor` (Task 10), which runs gg with defaults, reads `/npm` and packs the tarballs.
  - The registry is not on the demo's startup path.

## Task 3: in-memory Python and JVM inside one Node process (R2, R8)

**R2: PASS. R8: PASS.**

### Setup

- `npm install hypertube-binaries@3.1.3` in the caller (about 62 MB download).
  - Its `install` script only checks for the bundled `prebuilds/win32-x64/HypertubeNodejsRuntimeAddon.node` and exits; `node-gyp` is not needed.
  - Without it, the first in-memory call throws in `TransmitterWrapper.loadNativeLibrary`.
- Environment:
  - `HYPERTUBE_KEY=f7GZ-De6k-Mx4p-t7FN-q5DC` (the docs' tutorial key);
  - `HYPERTUBE_PYTHON_RUNTIME_PATH=%LOCALAPPDATA%\Programs\Python\Python312\python312.dll`;
  - `JAVA_HOME=C:\Program Files\Java\jdk-22` (already set; finds `bin/server/jvm.dll`).
- **Licence:** the first run wrote `hypertube.lic` into the **process working folder** (the repo root; gitignored by `*.lic`). Later runs reuse it without "Key already used" (3+ runs, separate processes). It is copied to `%LOCALAPPDATA%\mitosis\hypertube.lic` as a backup.
  - **Workers run with cwd = the repo root**, so they find the licence.

### Working in-memory config

Set with `setConfig` before the first call. The name must equal `GraftConfig.graftName`:

```js
fraud.GraftConfig.setConfig(`name=${fraud.GraftConfig.graftName};host=inMemory;runtime=python;modules=<absolute fraud_py dir>;stateless=true`);
pricing.GraftConfig.setConfig(`name=${pricing.GraftConfig.graftName};host=inMemory;runtime=jvm;modules=<absolute jar path or its dir>;stateless=true`);
```

- Spaces in `modules=` (the repo path) work unquoted inside the config string.
- `graftName` values: `@graft/pypi-spike-fraud` and `@graft/maven-spike-pricing`.
  - The second differs from the tarball's `package.json` name. Always read `GraftConfig.graftName` at runtime; don't derive it.
- The JVM accepts `modules=` as the jar or the `dist` folder.

### Results (`node spike/check-inmemory.mjs`)

| | Python (fraud) | JVM (pricing) |
|---|---|---|
| Parity with remote, 50 fixed inputs | 0 mismatches | 0 mismatches |
| `whoami()` = Node `process.pid` | yes | yes |
| Cold first call (first run ever) | 6.9 s | 2.3 s |
| Cold first call (warm disk cache) | 2.7 s | 2.1–2.2 s |
| Embedded call p50 / p99 (250 calls) | 0.17 / 0.88 ms | 0.12 / 0.56 ms |
| Remote hop p50 / p99 (Task 2), for comparison | 1.63 / 4.33 ms | 1.82 / 13.0 ms |

- RSS: Node alone is 43 MB. With Python it is 90 MB; with Python and JVM, 128 MB.
- Python-only and JVM-only processes both pass, so coexistence is not a problem.

### Consequences for Phase B

- **Embedded is about 10× cheaper per call than a hop.** This is the monolith-vs-split trade-off the demo shows.
- **A worker with in-memory modules needs about 2–5 s to warm up** (Python 2.7 s and JVM 2.1 s, run in parallel or one after another).
  - The rolling swap (Task 16) must start new workers, wait for their `ready` message after a warm-up call to each in-memory module, and only then move traffic.
  - Worker spawn timing in the spec already allows this. Split readiness (new gg replica about 1 s, plus new workers about 3 s) stays inside 10 s.

## Task 4: several copies of one Graft in one process (R4)

**R4: PASS, with one rule.** `node spike/check-copies.mjs <variant>`, aliases `fraud-a` and `fraud-b` both `file:` the same tarball:

| Variant | What differs between copies | Result |
|---|---|---|
| `plain` | only `GraftConfig.host` (7901 vs 7911) | **FAIL**: both copies reached replica 7901. The config registry is keyed by `graftName`, which both copies share (`@graft/pypi-spike-fraud`). |
| `rename` | each copy sets its own `GraftConfig.graftName` (`fraud-a`, `fraud-b`) before its first call | **PASS**: 20 calls each, each copy always reached its own replica PID |
| `mixed` | copy A `inMemory` (renamed), copy B `ws://` | **PASS**: A ran in the caller's PID, B in the gg PID |

- Aliased copies are distinct module objects (separate `GraftConfig` statics) and share one deduplicated `hypertube-nodejs-sdk`.
- **The rule:** each copy must get a unique `GraftConfig.graftName` before its first call. The name only has to be unique in the process, and the same name goes into `setConfig("name=…")`.
- **Chosen path: client-side round-robin.**
  - Each worker installs N aliased copies per module (`@mitosis-graft/<module>-<i>`, i = 1..6) and renames each to `<module>-<i>`.
  - A worker can hold replicas of a module in-memory and remote at the same time, but the plan only needs one mode per module per worker.
  - Workers no longer need to be ≥ max replicas.

## Task 5: the control plane inside gg (R3) and its MCP surface (R7)

**R3: PASS (no `--runApp` needed). R7: PASS.** Check: `node spike/check-cp.mjs [--runApp] [--mcpBaseClass]`; all three variants exit 0.

### Hosting a Node module

- Command: `gg.exe --modules "<repo>\spike\cp\package.json" --port 7920 --httpPort 7921` (CommonJS, `"main": "index.js"`).
- **gg runs the module in its own embedded Node: `process.execPath` is `tools\gg\bin\gg.exe`, `process.version` is v22.18.0.**
  - The module is loaded **once per gg run, in the gg process**, through `.graftcode/1.5.2/Binaries/Nodejs/dist/core/receiver/ReceiverNative.cjs`. Module analysis does not run it.
  - So the control plane can start its supervisor and timers at module load.
- **The event loop is live between calls.** A `setInterval(…, 100)` counter grew by about 10 per second while no call was in flight.
- **Async static methods work.** A method returning a Promise is awaited, and its resolved value is returned.
- **`child_process.fork` must pass an explicit `execPath`.** The default is `gg.exe`, so the child never starts (the call timed out).
  - With `fork(file, [], { execPath: <system node>, stdio: [..., "ipc"] })`, IPC round-trips work.
  - This confirms the constraint "workers run on the system `node`". The control plane gets the path from `MITOSIS_NODE`, set by `npm run demo` to `process.execPath` of the launcher.
- A thrown error comes back as an MCP result with `isError: true` and the text `Error: <message>` plus a stack. The facade still returns `{ok:false}` JSON for user errors, as the spec says.
- `--runApp=1` changed nothing observable here (live loop and children work either way). **Chosen path: no `--runApp`.**

### Start-up time and flags for the control-plane gg

| Flags | `/status` up | `tools/list` | `/npm` |
|---|---|---|---|
| (default) | 4.9–5.2 s | 4 tools, bare names | install command |
| `--GSMU=0` | 3.9–4.0 s | 4 tools, bare names | "GSMU is disabled…" |
| `--GMA=0 --GSMU=0 --mcpBaseClass SpikeCP` | 0.8 s | **empty** | disabled |

- **Chosen path:** the control-plane gg runs with `--GSMU=0`. MCP tools are still listed, and the browser Graft is vendored ahead of time.
- `--GMA=0` is not usable here, because the LLM architect and outside MCP clients need `tools/list`.

### MCP surface of a Node facade

- Tool names are bare method names: `ping`, `ticks`, `childEcho`, `execPath`. Descriptions are `Static method SpikeCP.<name>`. `--mcpBaseClass` is not needed.
- Parameter names come through (`childEcho` → `text`), all required. **Types are loose: every parameter is `["string","integer","number"]`.** JSDoc types are ignored.
  - The facade must validate and coerce its arguments.
  - The LLM architect's tool adapter (Task 21) should give the model tighter schemas, built from its own table, rather than passing gg's schemas through.
- `tools/call` result: `{content:[{type:"text", text:"\"pong\""}], structuredContent:{value:"pong"}}`. Read `structuredContent.value`.
- Facade Graft install command: `npm install --registry https://grft.dev/<guid>__free @graft/npm-spike-cp@1.0.0` (package `@graft/npm-<package.json name>`).

### Addendum to Tasks 3–4: full `setConfig` strings (verified)

The exact strings Task 13's `buildGraftConfig` must produce:

- Embedded: `name=<copyName>;host=inMemory;runtime=<python|jvm>;modules=<absolute receiver path>;stateless=true`
- Remote: `name=<copyName>;host=ws://127.0.0.1:<port>/ws;runtime=<python|jvm>;stateless=true`. **`modules=` is not needed for remote.**
- Before `setConfig`, the copy's `GraftConfig.graftName` must be set to the same `<copyName>`.
- Verified: two renamed copies (`fraud-0` → 7901, `fraud-1` → 7911) set with the remote string alternate replica PIDs on round-robin calls.
- The SDK's stdout noise is plain `console.log`. Swapping `console.log` while loading suppressed all 28 lines.

## Task 6: browser Graft (R5) and LLM probe (R9)

**R5: PASS. R9: PASS on Groq (2026-12-19, live key); the OpenAI path is verified against a local stub only.**

### Browser Graft (`node spike/check-web.mjs`)

- The `spike-cp` Graft is vendored into `spike/web/vendor/` (`@graft/npm-spike-cp`, `graftName` `@graft/npm-spike-cp`, runtime `nodejs`).
- The Vite page sets `GraftConfig.host = "ws://<hostname>:7920/ws"` and `stateless = true`, and polls `SpikeCP.ticks()` every 100 ms.
  - Headless Chromium saw **18 changes in 2 s**. The console showed only Vite's own messages and no errors.
  - No `--corsAllowedOrigins` was needed for the WebSocket from `http://127.0.0.1:5199`.
- **The one build fix needed:** the generated `config.js` uses top-level `await`, and Vite's default ES2020 target rejects it. Set `optimizeDeps.esbuildOptions.target`, `build.target` and `esbuild.target` to `"es2022"`.
  - **No `vite-plugin-node-polyfills` and no `crypto` shim** were needed.
- `vite build` succeeds. Its warnings are harmless: `node:module` and `node:url` are externalised (the Graft guards them behind a Node check), and `hypertube-nodejs-sdk` uses `eval`.
- Playwright 1.66.1 wants Chromium build 1260, but the machine has 1255 cached.
  - `check-web.mjs` falls back to `%LOCALAPPDATA%\ms-playwright\chromium_headless_shell-1255\…\chrome-headless-shell.exe`; `PW_CHROMIUM` overrides it.
  - Task 22 should reuse this fallback, or run `npx playwright install chromium` (about 150 MB) with the user's OK.

### LLM probe (`node spike/check-llm.mjs`)

- `.env.example` is written (all keys blank). There is no `.env`, so the probe prints `SKIPPED: no key` and exits 0.
- The `openai` npm SDK is **v7.79.0**. Against a local stub server (`LLM_BASE_URL=http://127.0.0.1:7990/v1`, fake key), both adapters sent the right shapes and parsed one tool call, and the rate-limit headers were read through `.withResponse()`:
  - Groq: `chat.completions.create({ tools, tool_choice: "required" })`.
  - OpenAI: `responses.create({ tools: [{type:"function", name, parameters, strict:true}], tool_choice: "required", parallel_tool_calls: false })`.
- **R9 result (2026-12-19):** with `GROQ_API_KEY` in `.env`, `node spike/check-llm.mjs` returned one `splitModule(fraud, 2)` call with a valid reason. Groq reported 100 requests and 8,000 tokens as its limits. `npm run test:llm` and `npm run rehearse -- --llm` also passed.
