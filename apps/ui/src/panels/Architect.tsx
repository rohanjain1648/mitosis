import { useState } from "react";
import type { Act, Result } from "../graft";
import type { Snapshot, Decision } from "../types";
import { clock, ms } from "../format";

type Report = (what: string, p: Promise<Result>) => void;
const MODES: [string, string][] = [["off", "Manual"], ["policy", "Policy"], ["llm", "LLM"]];

function Card({ d }: { d: Decision }) {
  const what = d.kind === "hold" ? "hold" : `${d.kind} ${d.module ?? ""}${d.replicas ? ` ×${d.replicas}` : ""}`;
  return (
    <li className={`decision by-${d.actor}`}>
      <div className="d-head"><time>{clock(d.at)}</time> <b>{what}</b> <span className="actor">{d.actor}</span></div>
      {d.reason && <p>{d.reason}</p>}
      {d.observed && <p className="observed">p99 {ms(d.observed.p99Before)} → {ms(d.observed.p99After)}, {Math.round(d.observed.tputBefore)} → {Math.round(d.observed.tputAfter)} orders/s</p>}
      {d.dropped != null && d.kind !== "hold" && <p className="observed">{d.durationMs} ms to migrate, {d.dropped} orders dropped</p>}
      {d.error && <p className="observed alarm">failed and rolled back: {d.error}. The autopilot waits before trying {d.module ?? "it"} again.</p>}
    </li>
  );
}

export function Architect({ snap, act, report }: { snap: Snapshot | null; act: Act; report: Report }) {
  const [q, setQ] = useState("");
  const a = snap?.architect;
  const mode = snap?.autopilot ?? "policy";
  const transcript = (a?.transcript ?? []).slice(-6);
  return (
    <aside className="architect" aria-label="Architect">
      <div className="modes" role="radiogroup" aria-label="Autopilot">
        {MODES.map(([m, label]) => (
          <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? "on" : ""}
            disabled={m === "llm" && !a?.enabled} title={m === "llm" && !a?.enabled ? "Put GROQ_API_KEY or OPENAI_API_KEY in .env to enable" : undefined}
            onClick={() => report(`autopilot ${label}`, act.setAutopilot(m))}>{label}</button>
        ))}
      </div>
      {a?.enabled
        ? <p className="badge">{a.provider} {a.model}{a.quota ? `, ${a.quota.callsLeft} calls left` : ""}{a.quota?.remainingTokens != null ? `, ${a.quota.remainingTokens} tokens` : ""}</p>
        : <p className="badge dim">No LLM key: the policy decides</p>}
      {snap && snap.advice.length > 0 && (
        <ul className="advice">
          {snap.advice.map((ad) => (
            <li key={ad.id}>
              <p><b>{ad.kind} {ad.module}</b> suggested{ad.rationale ? `: ${ad.rationale}` : ""}</p>
              <button onClick={() => report(`accept ${ad.kind} ${ad.module}`, act.acceptAdvice(ad.id))}>Accept and unpin</button>
            </li>
          ))}
        </ul>
      )}
      <ol className="decisions" aria-label="Decisions">
        {(snap?.decisions ?? []).slice(0, 8).map((d) => <Card key={d.id} d={d} />)}
        {snap && snap.decisions.length === 0 && <li className="empty">No decisions yet. Start a flash sale to watch the backend split.</li>}
      </ol>
      {transcript.length > 0 && (
        <ol className="transcript" aria-label="Architect transcript">
          {transcript.map((e) => <li key={e.id} className={`t-${e.role}`}><span>{e.role}</span> {e.text}{e.latencyMs ? <small> {e.latencyMs} ms</small> : null}</li>)}
        </ol>
      )}
      <form className="ask" onSubmit={(e) => { e.preventDefault(); if (q.trim()) { report("ask", act.ask(q.trim())); setQ(""); } }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} disabled={!a?.enabled}
          placeholder={a?.enabled ? "Ask the architect, e.g. keep pricing in-process" : "Asking needs an LLM key in .env"} aria-label="Ask the architect" />
      </form>
    </aside>
  );
}
