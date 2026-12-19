# Mitosis demo script

Five minutes, live. Everything below was checked by `npm run rehearse`, which runs the same beats over MCP and fails on the first one that does not happen.

## Before you go live

1. `npm run demo`. Wait for `Mitosis is ready in … s` (about 10 s on the dev laptop), then open http://localhost:5173.
2. Run `npm run rehearse` once against the running demo. It ends with the demo back at the monolith, so press **R** afterwards anyway.
3. Check the top right of the screen. With a Groq or OpenAI key in `.env`, the architect panel shows the provider and model. Without one it says "No LLM key: the policy decides", and every LLM beat below has a no-key path.
4. Open Vision (http://localhost:7000/GV) in a second tab.
5. Keep the recorded backup video open in a third tab.

Keys on the demo screen: **1** steady, **2** flash sale, **3** night, **4** chaos (kills a fraud replica), **R** resets to the monolith.

## Run of show

| Time | Beat | Do | Point at |
|---|---|---|---|
| 0:00 | Hook | Say: "Architecture diagrams are guesses. What if service boundaries moved themselves?" | The single membrane in the eyepiece |
| 0:20 | The monolith | Hover the worker membrane to show its PID, CPU and memory. Click the fraud nucleus: Python, its surface, its service time. Open Vision from the details. | One OS process running Node, Python and Java through Graftcode in-memory. The checkout flow has no networking code. |
| 0:50 | Flash sale | Press **2**. Load ramps to 400 orders/s. | p99 crosses the 150 ms line in the chart; the fraud nucleus swells and glows. |
| 1:20 | Split | Wait for it (usually 10–15 s). | The decision card with its reason. The mitosis animation: fraud buds off into replica cells with new PIDs and ports. p99 drops back under the SLO. The counters read 0 integration lines and 0 orders dropped by migrations; the header's shed counter, which climbed during the overload, falls back to 0. If the first replica is not enough, a second decision adds one ("queueing into the timeout"). |
| 2:00 | Chaos | Press **4**. | Errors blip; the killed replica is back on the same port with a new PID within about a second. |
| 2:30 | Microservices zeal | Press **1** to bring load back to steady. Then, with a key, type into the ask box: "Pricing should be its own service. Extract it." Without one, drag the pricing nucleus out of the worker, or click it and choose **Split into 2 replicas**. | Pricing splits and is pinned (a person asked). Latency per order rises: each order makes several remote pricing hops. |
| | | Wait about 30 s for the advice card. | Measured numbers: about 4 ms on the network for 0.4 ms of work. Suggests a merge. |
| | | Say "Fine, take the advice." Click **Accept and unpin**, or ask the architect to accept it. | The fusion animation. Pricing is back in-process. |
| 3:20 | Night shift | With a key, click **LLM** in the architect panel. Press **3**: load falls to 40 orders/s. | Fraud folds back into the worker in one migration. The decision card gives the reason, for example "at 28/s fraud would use only 12% of a worker…", and, in LLM mode, how long the model took. One PID again. |
| 3:50 | Under the hood | Show three snippets: the Graft config string that flips `host=inMemory` to `host=ws://…`; `workloads/flashcart/flow.js` (it calls `g.FraudScorer.score` the same way wherever fraud runs); the facade's static methods, which are the MCP tools. | `.mcp.json` points any MCP client at http://localhost:7000/mcp. |
| 4:30 | Close | Say: "Kubernetes scales copies. Mitosis moves boundaries. Graftcode made the boundary a config value." | |

On a fast machine the night decision can come from the "chatty" rule instead: "each fraud call spends 4.6 ms on the network for 1.7 ms of work". It folds fraud back all the same, so read whichever reason appears.

## Backup plan

- **Something looks stuck:** press **R** (`resetDemo`). It migrates back to the monolith, restarts steady load, clears pins and advice, and resets the counters.
- **The LLM is slow, rate-limited or offline:** click **Policy**. The deterministic policy takes the same decisions from the same measurements, and the decision cards say "policy". The LLM mode also falls back to the policy by itself and labels those cards "LLM unavailable, policy acted".
- **No internet at all:** everything except the LLM runs locally. For the ask-box beat, drag the nucleus or use its details panel.
- **An MCP client instead of the ask box:** with this repo open in Claude Code (it reads `.mcp.json`), ask it to "split pricing out" or "accept the advice". It calls the same tools.
- **The demo will not start:** run `npm run setup`; it prints exactly what is missing. Leftover processes from a crashed run are killed on the next start.
- **Worst case:** play the recorded video and narrate over it.

## Q&A prep for the mentor round

**Is this just autoscaling?** No. Autoscaling adds copies of a service that already exists. Mitosis decides where the service boundary is: the same Python class runs inside the Node worker one minute and as two separate processes the next, with no code change.

**What does Graftcode do here, exactly?** Each module has a generated Graft (an npm package). Its config string decides where calls go: `host=inMemory` runs the Python or Java code in the worker's own process; `host=ws://127.0.0.1:7101/ws` sends the same call to a Graftcode Gateway process. Moving a boundary means starting new workers with different config strings and draining the old ones.

**How do you lose no orders during a migration?** New workers start alongside the old ones, the router sends new orders to the new workers, and the old ones finish what they hold before they exit. Every migration records how many orders were dropped; the counter has stayed at 0 in every rehearsal and integration run.

**Why not always split?** A hop costs about 4 ms here. Fraud scoring takes about 2–3 ms of CPU, so a split only pays when the worker is saturated. Pricing takes 0.4 ms, so it never pays, which is the point of the "microservices zeal" beat.

**What does the LLM add over the policy?** Explanations in plain language, answers to free-form requests ("extract pricing"), and judgement on trade-offs the rules do not encode. It can only act through the same validated tools as everyone else, it has a per-session call budget, and if it is unavailable the policy acts.

**Are the results the same wherever a module runs?** Yes. At every boot each module answers 50 fixed inputs embedded and remote, and the digests must match. The "results identical in every placement" line on the screen shows it.

**What would production need?** Placement across machines rather than ports on one host, persistent state handling (the demo modules are stateless), and authentication on the MCP endpoint, which is local-only here.

**Which languages?** Node runs the checkout flow; fraud scoring and recommendations are Python; pricing is Java. The flow calls all of them through Graftcode.
