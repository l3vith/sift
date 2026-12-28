import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Handle,
  Position,
  MarkerType,
  useReactFlow,
  useNodesState,
  useViewport,
  ReactFlowProvider,
  type Node,
  type NodeProps,
  type Edge,
  type FitViewOptions,
} from "@xyflow/react";
import {
  BookOpen,
  Files,
  GitMerge,
  FileText,
  MessageSquareText,
  Maximize,
  Plus,
  Minus,
  Check,
  ScanSearch,
  ShieldCheck,
  Network,
  ArrowUpRight,
  RotateCcw,
  PackageOpen,
} from "lucide-react";
import { steps } from "./trace";
import "./pipeline.css";

export const icons = [BookOpen, Files, GitMerge, FileText, MessageSquareText];
export const colors = ["#90b5ff", "#c6a0fa", "#64ceac", "#f1bd77", "#ff997e"];

type LayoutMode = "quad" | "medium" | "portrait";

type FlowData = {
  index: number; // -1 renders the non-interactive local-pack provenance card
  label: string;
  layout: LayoutMode;
  done: boolean;
  onGraph: () => void;
};
type Block = Node<FlowData>;

type HandleDef = readonly [
  id: string,
  type: "source" | "target",
  side: Position,
  offset: number,
];

const P = Position;

// Card size is fixed at 184x116 in pipeline.css. Handle offsets and routes below are
// verified with getBezierPath(curvature: 0.3) to avoid card hits and edge crossings.
const handleSets: Record<LayoutMode, Record<number, HandleDef[]>> = {
  quad: {
    4: [["s-b", "source", P.Bottom, 0.5]],
    5: [
      ["t-t", "target", P.Top, 0.5],
      ["s-r", "source", P.Right, 0.5],
    ],
    6: [
      ["t-l", "target", P.Left, 0.5],
      ["s-t", "source", P.Top, 0.5],
      ["s-r", "source", P.Right, 0.5],
    ],
    0: [
      ["t-b", "target", P.Bottom, 0.5],
      ["s-r", "source", P.Right, 0.5],
    ],
    1: [
      ["t-l", "target", P.Left, 0.5],
      ["s-t", "source", P.Top, 0.5],
    ],
    2: [
      ["t-l", "target", P.Left, 0.5],
      ["t-b", "target", P.Bottom, 0.5],
      ["s-r1", "source", P.Right, 0.26],
      ["s-r2", "source", P.Right, 0.74],
    ],
    3: [["t-l", "target", P.Left, 0.5]],
    7: [["t-l", "target", P.Left, 0.5]],
  },
  medium: {
    4: [["s-b", "source", P.Bottom, 0.5]],
    5: [
      ["t-t", "target", P.Top, 0.5],
      ["s-r", "source", P.Right, 0.5],
    ],
    6: [
      ["t-l", "target", P.Left, 0.5],
      ["s-t", "source", P.Top, 0.5],
      ["s-b", "source", P.Bottom, 0.5],
    ],
    0: [
      ["t-b", "target", P.Bottom, 0.5],
      ["s-r", "source", P.Right, 0.5],
    ],
    1: [
      ["t-t", "target", P.Top, 0.5],
      ["s-r", "source", P.Right, 0.5],
    ],
    2: [
      ["t-l1", "target", P.Left, 0.26],
      ["t-l2", "target", P.Left, 0.74],
      ["s-t", "source", P.Top, 0.5],
      ["s-b", "source", P.Bottom, 0.5],
    ],
    3: [["t-b", "target", P.Bottom, 0.5]],
    7: [["t-t", "target", P.Top, 0.5]],
  },
  portrait: {
    4: [["s-r", "source", P.Right, 0.5]],
    5: [
      ["t-l", "target", P.Left, 0.5],
      ["s-b", "source", P.Bottom, 0.5],
    ],
    6: [
      ["t-t", "target", P.Top, 0.5],
      ["s-l", "source", P.Left, 0.32],
      ["s-b", "source", P.Bottom, 0.5],
    ],
    0: [
      ["t-r", "target", P.Right, 0.5],
      ["s-b", "source", P.Bottom, 0.5],
    ],
    1: [
      ["t-t", "target", P.Top, 0.5],
      ["s-l", "source", P.Left, 0.5],
    ],
    2: [
      ["t-t", "target", P.Top, 0.5],
      ["t-r", "target", P.Right, 0.5],
      ["s-b1", "source", P.Bottom, 0.28],
      ["s-b2", "source", P.Bottom, 0.78],
    ],
    3: [["t-t", "target", P.Top, 0.5]],
    7: [["t-t", "target", P.Top, 0.6]],
  },
};

type RouteDef = readonly [
  from: number,
  to: number,
  sourceHandle: string,
  targetHandle: string,
];

const routes: Record<LayoutMode, RouteDef[]> = {
  quad: [
    [4, 5, "s-b", "t-t"],
    [5, 6, "s-r", "t-l"],
    [6, 0, "s-t", "t-b"],
    [6, 1, "s-r", "t-l"],
    [0, 2, "s-r", "t-l"],
    [1, 2, "s-t", "t-b"],
    [2, 3, "s-r1", "t-l"],
    [2, 7, "s-r2", "t-l"],
  ],
  medium: [
    [4, 5, "s-b", "t-t"],
    [5, 6, "s-r", "t-l"],
    [6, 0, "s-t", "t-b"],
    [6, 1, "s-b", "t-t"],
    [0, 2, "s-r", "t-l1"],
    [1, 2, "s-r", "t-l2"],
    [2, 3, "s-t", "t-b"],
    [2, 7, "s-b", "t-t"],
  ],
  portrait: [
    [4, 5, "s-r", "t-l"],
    [5, 6, "s-b", "t-t"],
    [6, 0, "s-l", "t-r"],
    [6, 1, "s-b", "t-t"],
    [0, 2, "s-b", "t-t"],
    [1, 2, "s-l", "t-r"],
    [2, 3, "s-b1", "t-t"],
    [2, 7, "s-b2", "t-t"],
  ],
};

const positionSets: Record<LayoutMode, Record<number, [number, number]>> = {
  quad: {
    4: [0, 0],
    0: [214, 0],
    2: [428, 0],
    3: [642, 0],
    5: [0, 142],
    6: [214, 142],
    1: [428, 142],
    7: [642, 142],
  },
  medium: {
    4: [0, 0],
    0: [210, 0],
    3: [420, 0],
    5: [0, 142],
    6: [210, 142],
    2: [420, 142],
    [-1]: [0, 284], // local-pack provenance card tucked in bottom-left, clear of all routes
    1: [210, 284],
    7: [420, 284],
  },
  portrait: {
    4: [0, 0],
    5: [210, 0],
    0: [0, 142],
    6: [210, 142],
    2: [0, 284],
    1: [210, 284],
    3: [0, 426],
    7: [210, 426],
  },
};

const layoutSpecs: Record<
  LayoutMode,
  {
    world: { w: number; h: number };
    fit: FitViewOptions;
    padding: { top: number; right: number; bottom: number; left: number };
  }
> = {
  quad: {
    world: { w: 826, h: 258 },
    padding: { top: 46, right: 22, bottom: 50, left: 22 },
    fit: {
      padding: { top: 46, right: 22, bottom: 50, left: 22 },
      maxZoom: 1.2,
      minZoom: 0.15,
    },
  },
  medium: {
    world: { w: 604, h: 400 },
    padding: { top: 46, right: 18, bottom: 50, left: 18 },
    fit: {
      padding: { top: 46, right: 18, bottom: 50, left: 18 },
      maxZoom: 1.14,
      minZoom: 0.15,
    },
  },
  portrait: {
    world: { w: 394, h: 542 },
    padding: { top: 46, right: 18, bottom: 50, left: 18 },
    fit: {
      padding: { top: 46, right: 18, bottom: 50, left: 18 },
      maxZoom: 1.12,
      minZoom: 0.15,
    },
  },
};

function expectedFitScale(mode: LayoutMode, width: number, height: number): number {
  const { world, padding } = layoutSpecs[mode];
  const availW = Math.max(40, width - padding.left - padding.right);
  const availH = Math.max(40, height - padding.top - padding.bottom);
  return Math.min(
    availW / world.w,
    availH / world.h,
    layoutSpecs[mode].fit.maxZoom ?? 1.1,
  );
}

// Pick whichever non-crossing layout renders largest (most legible) for the panel's
// current size, including dockview splits and sash drags — not just window size.
function chooseLayout(width: number, height: number, current: LayoutMode): LayoutMode {
  if (width <= 0 || height <= 0) return current;
  const order: LayoutMode[] = ["quad", "medium", "portrait"];
  let best = current;
  let bestScore = expectedFitScale(current, width, height) * 1.03; // hysteresis against flip-flopping
  for (const mode of order) {
    const score = expectedFitScale(mode, width, height);
    if (score > bestScore) {
      best = mode;
      bestScore = score;
    }
  }
  return best;
}

type Meta = {
  title: string;
  fallback: string;
  color: string;
  icon: typeof BookOpen;
  tag?: string;
  tagTone?: "arxiv" | "check";
  hint: string;
};
const meta: Record<number, Meta> = {
  4: {
    title: "Question",
    fallback: "K2-18 b biosignature claim",
    color: "#ff9b80",
    icon: MessageSquareText,
    tag: "Claim",
    hint: "Question: Do the studies on K2-18 b independently confirm signs of life?",
  },
  5: {
    title: "Source discovery",
    fallback: "Local arXiv pack · 2 papers",
    color: "#8ecae6",
    icon: ScanSearch,
    tag: "arXiv",
    hint: "Search the local sample collection of two arXiv methods excerpts. No live web search.",
  },
  6: {
    title: "Citation checks",
    fallback: "Pages 3 & 2 · scope & reuse",
    color: "#7cd8aa",
    icon: ShieldCheck,
    tag: "Page checks",
    tagTone: "check",
    hint: "Check arXiv IDs, cited pages (p. 3 and p. 2), instrument scope and observation reuse.",
  },
  0: {
    title: steps[0]?.title ?? "Original study",
    fallback: "Read methods",
    color: colors[0],
    icon: BookOpen,
    tag: "arXiv · p. 3",
    tagTone: "arxiv",
    hint: "Original study · arXiv 2504.12267, page 3 methods excerpt.",
  },
  1: {
    title: steps[1]?.title ?? "Reanalysis",
    fallback: "Read methods",
    color: colors[1],
    icon: Files,
    tag: "arXiv · p. 2",
    tagTone: "arxiv",
    hint: "Joint reanalysis · arXiv 2505.13407, page 2 methods excerpt.",
  },
  2: {
    title: steps[2]?.title ?? "Compare methods",
    fallback: "Check overlap",
    color: colors[2],
    icon: GitMerge,
    tag: "Overlap",
    hint: "Match shared observations and flag repeated programme data.",
  },
  3: {
    title: steps[3]?.title ?? "Research brief",
    fallback: "Summarize",
    color: colors[3],
    icon: FileText,
    tag: "Brief",
    hint: "Separate independent measurements from repeated analyses in the brief.",
  },
  7: {
    title: "Knowledge graph",
    fallback: "Link claims to evidence",
    color: "#d8a7f8",
    icon: Network,
    tag: "Graph",
    hint: "Connect claims to source passages and open the interactive evidence graph.",
  },
};

function BlockView({ data }: NodeProps<Block>) {
  const { index, label, layout, done, onGraph } = data;
  const isNote = index < 0;
  const m = meta[index] ?? meta[4];
  const Icon = m.icon;
  const title = steps[index]?.title ?? m.title;
  const handles = handleSets[layout][index] ?? [];
  const style = { "--pl-accent": m.color } as CSSProperties;

  if (isNote) {
    return (
      <div className="block pl-block pl-note" style={style}>
        <div className="pl-top">
          <span className="pl-icon pl-note-icon">
            <PackageOpen size={14} strokeWidth={1.8} />
          </span>
          <span className="pl-tag">Local fixture</span>
        </div>
        <strong className="pl-title">Sample arXiv pack</strong>
        <small className="pl-sub">2 local methods excerpts</small>
        <div className="pl-ids">2504.12267 · 2505.13407</div>
      </div>
    );
  }

  return (
    <div
      className={"block pl-block" + (index === 7 ? " pl-graph-node" : "")}
      style={style}
      title={m.hint}
    >
      {handles.map(([id, type, side, offset]) => (
        <Handle
          key={id}
          id={id}
          type={type}
          position={side}
          isConnectable={false}
          style={
            side === P.Left || side === P.Right
              ? { top: `${offset * 100}%` }
              : { left: `${offset * 100}%` }
          }
        />
      ))}
      <div className="pl-top">
        <span className="pl-icon" style={{ background: m.color + "1f", color: m.color }}>
          <Icon size={14} strokeWidth={1.9} />
        </span>
        <span className="pl-badges">
          {m.tag && (
            <span
              className={
                "pl-tag" +
                (m.tagTone === "arxiv" ? " pl-tag-arxiv" : "") +
                (m.tagTone === "check" ? " pl-tag-check" : "")
              }
            >
              {m.tag}
            </span>
          )}
          {done && (
            <Check className="pl-tick" size={14} strokeWidth={2.5} aria-label="Completed in sample" />
          )}
        </span>
      </div>
      <strong className="pl-title">{title}</strong>
      <small className="pl-sub">{label}</small>
      {index === 7 && (
        <button
          type="button"
          className="pl-open-graph nodrag"
          onClick={(event) => {
            event.stopPropagation();
            onGraph();
          }}
          title="Open knowledge graph"
        >
          Open graph
          <ArrowUpRight size={12} strokeWidth={2.2} />
        </button>
      )}
    </div>
  );
}
const nodeTypes = { block: BlockView };

type Props = {
  labels: string[];
  trail: number[];
  active: number;
  inspect: (i: number) => void;
  done: boolean;
  onGraph: () => void;
};

function initialNodes(
  layout: LayoutMode,
  done: boolean,
  onGraph: () => void,
): Block[] {
  const positions = positionSets[layout];
  return Object.keys(positions)
    .map(Number)
    .map((index) => {
      const [x, y] = positions[index];
      const isNote = index < 0;
      return {
        id: isNote ? "pack-note" : String(index),
        type: "block",
        position: { x, y },
        draggable: true,
        selectable: !isNote,
        focusable: !isNote,
        connectable: false,
        ariaLabel: isNote
          ? "Sample arXiv pack: two local arXiv papers, no live web"
          : (steps[index]?.title ?? meta[index].title) + " step (Enter to inspect)",
        data: { index, label: "", layout, done, onGraph },
      };
    });
}

function Canvas({
  labels,
  trail,
  active,
  inspect,
  done,
  onGraph,
  layout,
  compactOverlay,
}: Props & { layout: LayoutMode; compactOverlay: boolean }) {
  const { fitView, zoomIn, zoomOut } = useReactFlow();
  const { zoom } = useViewport();
  const ref = useRef<HTMLDivElement>(null);
  const [nodes, setNodes, change] = useNodesState<Block>(
    initialNodes(layout, done, onGraph),
  );

  const fitOptions = layoutSpecs[layout].fit;

  // Re-fit when the surrounding panel (e.g. dockview split or sash drag) changes size.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    let first = true;
    const observer = new ResizeObserver(() => {
      if (!el.clientWidth || !el.clientHeight) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        void fitView({ ...fitOptions, duration: first ? 0 : 180 });
        first = false;
      });
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [fitView, fitOptions]);

  const routeDefs = routes[layout];
  const trailActive = trail.length > 0;

  const flowNodes = useMemo(
    () =>
      nodes.map((n) => {
        const idx = n.data.index;
        const isNote = idx < 0;
        const label = isNote
          ? ""
          : idx >= 0 && idx <= 3
            ? labels[idx] ?? meta[idx].fallback
            : meta[idx].fallback;
        const dimmed = trailActive && !isNote && !trail.includes(idx);
        return {
          ...n,
          selected: !isNote && idx === active,
          className: dimmed ? "dimmed" : "",
          data: { ...n.data, done, label, layout, onGraph },
        };
      }),
    [nodes, labels, trail, trailActive, active, done, onGraph, layout],
  );

  const edges: Edge[] = useMemo(
    () =>
      routeDefs.map(([a, b, sourceHandle, targetHandle]) => {
        const onTrail = trailActive && trail.includes(a) && trail.includes(b);
        const touchesActive = !trailActive && (a === active || b === active);
        const stroke = onTrail
          ? "#ff9b80"
          : trailActive
            ? "#2a2a31"
            : touchesActive
              ? "rgba(255, 155, 128, 0.62)"
              : done
                ? "#4e8a75"
                : "#494954";
        const markerColor = onTrail
          ? "#ff9b80"
          : trailActive
            ? "#2a2a31"
            : touchesActive
              ? "#c97d68"
              : done
                ? "#4e8a75"
                : "#494954";
        return {
          id: `${a}-${b}`,
          source: String(a),
          target: String(b),
          sourceHandle,
          targetHandle,
          type: "default",
          pathOptions: { curvature: 0.3 },
          animated: false,
          selectable: false,
          focusable: false,
          interactionWidth: 14,
          style: {
            stroke,
            strokeWidth: onTrail ? 2.1 : touchesActive ? 1.8 : 1.55,
            strokeDasharray: !done && !onTrail ? "5 4" : undefined,
            transition: "stroke 0.18s, stroke-width 0.18s, opacity 0.18s",
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 12,
            height: 12,
            color: markerColor,
          },
        };
      }),
    [routeDefs, trail, trailActive, active, done],
  );

  // React Flow's default Enter handler only toggles selection without firing onNodeClick;
  // map Enter/Space on a focused node wrapper to inspect() so keyboard users get the inspector too.
  const onStageKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target as HTMLElement | null;
    if (!target || target.closest("button, a, input, textarea, select")) return;
    const nodeEl = target.closest(".react-flow__node");
    if (!nodeEl) return;
    const idx = Number(nodeEl.getAttribute("data-id"));
    if (Number.isInteger(idx) && idx >= 0) {
      event.preventDefault();
      inspect(idx);
    }
  };

  return (
    <div className="stage pipeline-stage" ref={ref} onKeyDown={onStageKeyDown}>
      <ReactFlow
        nodes={flowNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={change}
        onNodeClick={(_, n) => {
          if (n.data.index >= 0) inspect(n.data.index);
        }}
        deleteKeyCode={null}
        nodesConnectable={false}
        nodesDraggable
        elementsSelectable
        edgesFocusable={false}
        zoomOnDoubleClick={false}
        fitView
        fitViewOptions={fitOptions}
        minZoom={0.15}
        maxZoom={2}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.2} color="#23232b" />
      </ReactFlow>

      <div className="pl-status">
        <span className={"pl-dot" + (done ? " is-done" : "")} />
        <span>{done ? "Sample run · local arXiv pack" : "Proposed · local arXiv pack"}</span>
        {!compactOverlay && <small className="pl-offline">Offline sample, no live web</small>}
      </div>

      <div className="tools pl-tools">
        <button type="button" title="Zoom out" aria-label="Zoom out" onClick={() => zoomOut({ duration: 160 })}>
          <Minus />
        </button>
        <span className="pl-zoom" aria-live="off">{Math.round(zoom * 100)}%</span>
        <button type="button" title="Zoom in" aria-label="Zoom in" onClick={() => zoomIn({ duration: 160 })}>
          <Plus />
        </button>
        <span className="pl-divider" />
        <button
          type="button"
          title="Fit workflow"
          aria-label="Fit workflow"
          onClick={() => fitView({ ...fitOptions, duration: 220 })}
        >
          <Maximize />
        </button>
        <button
          type="button"
          title="Reset node positions"
          aria-label="Reset node positions"
          onClick={() => {
            setNodes(initialNodes(layout, done, onGraph));
            requestAnimationFrame(() => fitView({ ...fitOptions, duration: 220 }));
          }}
        >
          <RotateCcw />
        </button>
      </div>

      {!compactOverlay && (
        <div className="pl-hint" aria-hidden="true">
          Click a step to inspect · Drag to rearrange
        </div>
      )}
    </div>
  );
}

export default function Workflow(props: Props) {
  const [size, setSize] = useState({ width: 1440, height: 421 });
  const [layout, setLayout] = useState<LayoutMode>("quad");
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) {
        setSize((prev) =>
          Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
            ? prev
            : { width, height },
        );
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setLayout((prev) => chooseLayout(size.width, size.height, prev));
  }, [size]);

  return (
    <div className="graph pipeline" ref={host} data-layout={layout}>
      <ReactFlowProvider>
        <Canvas
          key={layout}
          {...props}
          layout={layout}
          compactOverlay={size.width < 680 || size.height < 210}
        />
      </ReactFlowProvider>
    </div>
  );
}
