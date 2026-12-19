import { useEffect, useMemo, useRef, useState } from "react";
import type { Act, Result } from "../graft";
import type { Snapshot } from "../types";
import { ms, mb, pct } from "../format";
import { cellAt, layoutCells, nucleusAt, VIEW, type Cell, type Nucleus } from "./layout";
import { Animator } from "./anim";
import { ParticleField } from "./particles";
import { drawScene, type Scene } from "./render";

type Props = { snap: Snapshot | null; act: Act; report: (what: string, p: Promise<Result>) => void };
type Pick = { cellId: string; module: string };
type Drag = { cell: Cell; nucleus: Nucleus; x: number; y: number; sx: number; sy: number; moved: boolean };
const CONTROL_PLANE_PORT = 7000;

const reduceMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// The live process topology: one membrane per OS process, nuclei for the modules it hosts, particles for calls.
export function Topology({ snap, act, report }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const anim = useRef(new Animator());
  const field = useRef(new ParticleField());
  const cellsRef = useRef<Cell[]>([]);
  const dragRef = useRef<Drag | null>(null);
  const hoverRef = useRef<string | undefined>(undefined);
  const view = useRef({ k: 1, ox: 0, oy: 0 });
  const [cells, setCells] = useState<Cell[]>([]);
  const [picked, setPicked] = useState<Pick | null>(null);
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);

  // Lay out on every snapshot; the React state only changes when the topology does.
  useEffect(() => {
    if (!snap) return;
    const next = layoutCells(snap, cellsRef.current);
    const key = (cs: Cell[]) => cs.map((c) => `${c.id}:${c.nuclei.map((n) => n.module).join("+")}`).join("|");
    const changed = key(next) !== key(cellsRef.current);
    cellsRef.current = next;
    anim.current.update(next, performance.now());
    if (changed) setCells(next);
  }, [snap]);

  // One animation loop for the component's lifetime.
  useEffect(() => {
    let raf = 0, last = performance.now();
    const still = reduceMotion();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const el = canvas.current, box = wrap.current, s = snapRef.current;
      if (!el || !box) return;
      const dpr = window.devicePixelRatio || 1;
      const w = box.clientWidth, h = box.clientHeight;
      if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) { el.width = Math.round(w * dpr); el.height = Math.round(h * dpr); }
      const k = Math.min(w / VIEW.w, h / VIEW.h);
      view.current = { k, ox: (w - VIEW.w * k) / 2, oy: (h - VIEW.h * k) / 2 };
      const ctx = el.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, el.width, el.height);
      ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * view.current.ox, dpr * view.current.oy);
      const frame = anim.current.frame(now);
      const dt = Math.min(100, now - last);
      last = now;
      if (s) {
        const steady = frame.cells.filter((c) => c.alpha > 0.6);
        const from = steady.filter((c) => c.kind === "worker").flatMap((c) => c.nuclei.filter((n) => n.module === "checkout"));
        for (const [m, mv] of Object.entries(s.modules)) {
          const to = steady.flatMap((c) => (c.kind === "replica" ? (c.module === m ? c.nuclei : []) : c.nuclei.filter((n) => n.module === m)));
          field.current.spawn(m, mv.ratePerS, mv.callP99Ms, dt, from, to, now);
        }
      }
      const d = dragRef.current;
      const scene: Scene = {
        cells: frame.cells, transitions: frame.transitions, particles: field.current.live(now), still, hoverId: hoverRef.current,
        drag: d && d.moved ? { nucleus: d.nucleus, x: d.x, y: d.y, ox: d.nucleus.x, oy: d.nucleus.y, valid: !!dropAction(d) } : undefined,
      };
      drawScene(ctx, scene, now);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const toView = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    const { k, ox, oy } = view.current;
    return { x: (e.clientX - r.left - ox) / k, y: (e.clientY - r.top - oy) / k };
  };

  // What dropping the dragged nucleus here would do: out of a worker splits it, into a worker merges it.
  function dropAction(d: Drag): "split" | "merge" | null {
    if (d.nucleus.module === "checkout") return null;
    const target = cellAt(cellsRef.current.filter((c) => c.id !== d.cell.id), d.x, d.y);
    const inSource = (d.cell.x - d.x) ** 2 + (d.cell.y - d.y) ** 2 <= d.cell.r ** 2;
    if (d.cell.kind === "worker" && !inSource && target?.kind !== "worker") return "split";
    if (d.cell.kind === "replica" && target?.kind === "worker") return "merge";
    return null;
  }

  const onDown = (e: React.PointerEvent) => {
    const p = toView(e);
    const hit = nucleusAt(cellsRef.current, p.x, p.y);
    if (!hit) { setPicked(null); return; }
    dragRef.current = { cell: hit.cell, nucleus: hit.nucleus, x: p.x, y: p.y, sx: p.x, sy: p.y, moved: false };
    (e.target as Element).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const p = toView(e);
    const d = dragRef.current;
    if (d) {
      d.x = p.x; d.y = p.y;
      if (Math.hypot(p.x - d.sx, p.y - d.sy) > 6) d.moved = true;
      return;
    }
    const c = cellAt(cellsRef.current, p.x, p.y);
    hoverRef.current = c?.id;
    const r = canvas.current!.getBoundingClientRect();
    setHover(c ? { id: c.id, x: e.clientX - r.left, y: e.clientY - r.top } : null);
  };
  const onUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    if (!d.moved) { setPicked({ cellId: d.cell.id, module: d.nucleus.module }); return; }
    const what = dropAction(d);
    if (what === "split") report(`split ${d.nucleus.module}`, act.split(d.nucleus.module, 2, "dragged in the UI"));
    if (what === "merge") report(`merge ${d.nucleus.module}`, act.merge(d.nucleus.module, "dragged in the UI"));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPicked(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const nuclei = useMemo(() => cells.flatMap((c) => c.nuclei.map((n) => ({ cell: c, n }))), [cells]);
  const hovered = hover && snap?.processes.find((p) => String(p.pid) === hover.id);
  const pickedCell = picked && cells.find((c) => c.id === picked.cellId);

  return (
    <div className="topology" ref={wrap} data-testid="topology" data-cells={cells.length}>
      <canvas
        ref={canvas}
        className="topology-canvas"
        role="img"
        aria-label={`${cells.filter((c) => c.kind === "worker").length} worker process(es) and ${cells.filter((c) => c.kind === "replica").length} replica process(es)`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerLeave={() => { hoverRef.current = undefined; setHover(null); }}
      />
      <ul className="nucleus-list" aria-label="Modules in the topology">
        {nuclei.map(({ cell, n }) => (
          <li key={`${cell.id}-${n.module}`}>
            <button type="button" onClick={() => setPicked({ cellId: cell.id, module: n.module })}>
              {n.module} nucleus, {cell.kind === "worker" ? `in worker ${cell.id}` : `replica on :${cell.port ?? "?"}`}
            </button>
          </li>
        ))}
      </ul>
      {hover && hovered && !picked && (
        <div className="cell-tip" style={{ left: hover.x + 14, top: hover.y + 14 }} role="tooltip">
          <b>{hovered.kind === "worker" ? "worker" : `${hovered.module} replica`}</b>
          <span>PID {hovered.pid}</span>
          <span>CPU {hovered.cpuPct == null ? "–" : `${hovered.cpuPct.toFixed(0)}%`}</span>
          <span>RSS {mb(hovered.rssBytes)}</span>
        </div>
      )}
      {picked && pickedCell && snap && (
        <NucleusDetails snap={snap} cell={pickedCell} module={picked.module} act={act} report={report} close={() => setPicked(null)} toScreen={(x, y) => ({ x: view.current.ox + x * view.current.k, y: view.current.oy + y * view.current.k })} />
      )}
    </div>
  );
}

function NucleusDetails({ snap, cell, module, act, report, close, toScreen }: {
  snap: Snapshot; cell: Cell; module: string; act: Act; report: Props["report"]; close: () => void; toScreen: (x: number, y: number) => { x: number; y: number };
}) {
  const n = cell.nuclei.find((x) => x.module === module) ?? cell.nuclei[0];
  const at = toScreen(n.x, n.y);
  const mv = snap.modules[module];
  const port = cell.kind === "replica" ? cell.port ?? CONTROL_PLANE_PORT : CONTROL_PLANE_PORT;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector<HTMLElement>("button, a")?.focus(); }, [cell.id, module]);
  const run = (what: string, p: Promise<Result>) => { report(what, p); close(); };
  return (
    <div className="nucleus-details" ref={ref} role="dialog" aria-label={`${module} details`} style={{ left: Math.max(8, at.x + 24), top: Math.max(8, at.y - 40) }}>
      <header><b>{module}</b><button type="button" className="close" aria-label="Close details" onClick={close}>×</button></header>
      {module === "checkout" ? (
        <p>The checkout flow itself, in Node. It runs in every worker and calls the modules around it.</p>
      ) : mv ? (
        <>
          <dl>
            <dt>Language</dt><dd>{mv.language} ({mv.runtime})</dd>
            <dt>Surface</dt><dd>{mv.classes.join(", ")}</dd>
            <dt>Service time</dt><dd>{ms(mv.serviceMs)}</dd>
            <dt>Placement</dt><dd>{mv.mode === "embedded" ? `in the worker, ${pct(mv.busyShare)} of its time` : `${mv.replicas} replica${mv.replicas > 1 ? "s" : ""}, ${pct(mv.replicaUtil)} busy`}</dd>
            <dt>Call p99</dt><dd>{ms(mv.callP99Ms)}</dd>
          </dl>
          <a href={`http://localhost:${port}/GV`} target="_blank" rel="noreferrer">Open in Vision</a>
          <div className="details-actions">
            {mv.mode === "embedded" ? (
              <button type="button" onClick={() => run(`split ${module}`, act.split(module, 2, "split from the UI"))}>Split into 2 replicas</button>
            ) : (
              <>
                <button type="button" onClick={() => run(`merge ${module}`, act.merge(module, "merged from the UI"))}>Merge back into the worker</button>
                {mv.replicas < 6 && <button type="button" onClick={() => run(`scale ${module}`, act.scale(module, mv.replicas + 1, "scaled from the UI"))}>Add a replica</button>}
              </>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
