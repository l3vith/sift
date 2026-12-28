import { useState } from "react";
import { ReactFlow, Background, MarkerType, type Node } from "@xyflow/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauri } from "@tauri-apps/api/core";
import "@xyflow/react/dist/style.css";
import "./App.css";

// Hand-authored display fixtures. Replace with T07 scenario snapshots before live use.
const scenarios = [
  { name: "All evidence", status: "Disputed", muted: [] as string[],
    text: "The teams interpret overlapping data differently. Two analyses do not establish two independent observations.",
    a: "Possible signal", b: "Insufficient evidence" },
  { name: "Hide first paper", status: "Challenge remains", muted: ["a"],
    text: "The second paper remains available. Hiding a publication changes what we can read, while the underlying transit is still admissible.",
    a: "Unavailable", b: "Insufficient evidence" },
  { name: "Exclude MIRI transit", status: "Requires reanalysis", muted: ["m","a","b"],
    text: "Both displayed results depend on the MIRI transit. Other observations remain, but we cannot infer a new result without repeating the analyses.",
    a: "Requires reanalysis", b: "Requires reanalysis" }
];

function Source({ id, page, children }: { id: string; page: number; children: string }) {
  const href = "https://arxiv.org/pdf/" + id + "#page=" + page;
  return <a href={href} target="_blank" rel="noreferrer" onClick={event => {
    if (isTauri()) {
      event.preventDefault();
      void openUrl(href).catch(() => window.prompt("Open this source in your browser", href));
    }
  }}>{children} · p. {page} ↗</a>;
}

export default function App() {
  const [selected, select] = useState(0);
  const s = scenarios[selected];
  const nodes: Node[] = [
    ["m", "Shared observation", "MIRI transit", 0, 0],
    ["n", "Additional observations", "NIRISS + NIRSpec", 284, 0],
    ["a", "Original analysis", s.a, 0, 155],
    ["b", "Joint reanalysis", s.b, 284, 155],
  ].map(([id, title, label, x, y]) => ({
    id: String(id), type: y ? "output" : "input",
    position: {x: Number(x), y: Number(y)},
    className: s.muted.includes(String(id)) ? "muted" : "",
    data: {label: <><small>{title}</small>{label}</>}
  }));
  const edges = [["m","a"],["m","b"],["n","b"]].map(([source,target]) => ({
    id: source + target, source, target, type: "straight",
    markerEnd: {type: MarkerType.ArrowClosed},
    style: {stroke: "#537967", strokeWidth: 2, strokeDasharray:
      s.muted.includes(source) || (selected === 1 && target === "a") ? "5 5" : undefined}
  }));
  return <main>
    <header><strong>✳ sift</strong><span>Evidence lab / Interactive example</span></header>
    <small>01 &nbsp; / &nbsp; K2-18 b</small>
    <h1>Two papers. How many independent observations?</h1>
    <p>Both teams used the same MIRI transit to study possible molecular signals. Change the evidence available to each analysis.</p>
    <div className="choices">{scenarios.map(({name}, i) =>
      <button key={name} aria-pressed={selected === i} onClick={() => select(i)}>{name}</button>)}</div>
    <section>
      <div className="canvas">
        <ReactFlow nodes={nodes} edges={edges} fitView fitViewOptions={{padding:0.12}}
          nodesDraggable={false} nodesConnectable={false} elementsSelectable={false}
          zoomOnScroll={false} panOnDrag={false} zoomOnDoubleClick={false} minZoom={0.2}>
          <Background color="#c6d1c9" gap={17}/>
        </ReactFlow>
      </div>
      <aside aria-live="polite"><small>What survives?</small><h2>{s.status}</h2>
        <p>{s.text}</p><b>Still true in every scenario</b>
        <p>The papers reported different interpretations. Neither establishes life.</p>
      </aside>
    </section>
    <footer><Source id="2504.12267" page={3}>Original methods</Source>
      <Source id="2505.13407" page={2}>Reanalysis methods</Source>
      <span>Curated scenarios · No live inference</span></footer>
  </main>;
}
