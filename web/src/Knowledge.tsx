import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import cytoscape, { type Core, type StylesheetJson } from "cytoscape";
import {
  Search,
  X,
  Plus,
  Minus,
  Maximize,
  RotateCcw,
  GitFork,
  List,
  Network,
  ChevronDown,
  ChevronUp,
  Download,
  Info,
  Check,
  Ban,
} from "lucide-react";
import { Source } from "./Evidence";
import type { Plan } from "./trace";
import {
  buildKnowledgeGraph,
  clearCachedGraph,
  countByFilter,
  extractPositions,
  formatRelation,
  formatRetention,
  formatVerification,
  loadCachedGraph,
  matchesFilter,
  planKey,
  saveCachedGraph,
  type FilterKey,
  type GraphEdgeData,
  type GraphNodeData,
  type Position,
  type SerializedGraph,
} from "./knowledgeGraph";
import "./knowledge.css";

type Selection =
  { kind: "node"; id: string } | { kind: "edge"; id: string } | null;

type LayoutMode = "wide" | "narrow" | "compact";

const GRAPH_STYLE: StylesheetJson = [
  {
    selector: "node",
    style: {
      shape: "round-rectangle",
      width: 158,
      height: 54,
      padding: "10px",
      label: "data(shortLabel)",
      "font-family": '"Inter Variable", Inter, system-ui, sans-serif',
      "font-size": 12,
      "font-weight": 500,
      "text-valign": "center",
      "text-halign": "center",
      "text-wrap": "wrap",
      "text-max-width": "138px",
      "line-height": 1.28,
      "background-color": "#16161a",
      "border-width": 1.5,
      "border-color": "#6d6d78",
      color: "#ececef",
      "transition-property":
        "opacity, border-color, border-width, background-color",
      "transition-duration": 140,
    },
  },
  {
    selector: 'node[kind = "source"]',
    style: {
      shape: "cut-rectangle",
      width: 168,
      height: 56,
      "background-color": "#17171c",
      "border-color": "#7b7c8a",
      "border-width": 1.8,
      color: "#ededf2",
    },
  },
  {
    selector: 'node[kind = "observation"]',
    style: {
      shape: "round-hexagon",
      width: 166,
      height: 64,
      "background-color": "#141922",
      "border-color": "#7086a6",
      "border-width": 1.8,
      color: "#e6ecf7",
    },
  },
  {
    selector: 'node[verification = "verified"]',
    style: {
      "background-color": "#0e2219",
      "border-color": "#3ec483",
      "border-width": 1.8,
      color: "#e8f7ef",
    },
  },
  {
    selector: 'node[verification = "verified"][retention = "dropped"]',
    style: {
      "border-style": "dashed",
      "border-color": "#3aa673",
      opacity: 0.82,
    },
  },
  {
    selector:
      'node[verification = "verified"][retention = "preview"][plannedRetention = "dropped"]',
    style: {
      "border-style": "dashed",
      "border-color": "#3aa673",
      opacity: 0.85,
    },
  },
  {
    selector: 'node[verification = "unverified"]',
    style: {
      "background-color": "#261114",
      "border-color": "#ef6262",
      "border-style": "dashed",
      "border-width": 1.8,
      color: "#fdeaea",
    },
  },
  {
    selector: "edge",
    style: {
      width: 1.5,
      "curve-style": "bezier",
      "target-arrow-shape": "triangle",
      "arrow-scale": 0.82,
      "line-color": "#555660",
      "target-arrow-color": "#555660",
      label: "data(label)",
      "font-family": '"Inter Variable", Inter, system-ui, sans-serif',
      "font-size": 10,
      "font-weight": 500,
      color: "#b4b4bf",
      "text-background-color": "#080809",
      "text-background-opacity": 0.92,
      "text-background-padding": "2px",
      "text-background-shape": "roundrectangle",
      "text-border-width": 0,
      "transition-property": "opacity, line-color, width",
      "transition-duration": 140,
    },
  },
  {
    selector: 'edge[relation = "reports"]',
    style: {
      "line-color": "#646572",
      "target-arrow-color": "#646572",
    },
  },
  {
    selector: 'edge[relation = "supports"]',
    style: {
      "line-color": "#3d9b6f",
      "target-arrow-color": "#3d9b6f",
    },
  },
  {
    selector: 'edge[relation = "shares_data"]',
    style: {
      "line-color": "#648fc7",
      "target-arrow-color": "#648fc7",
    },
  },
  {
    selector: 'edge[relation = "duplicates"]',
    style: {
      "line-color": "#d4a25e",
      "target-arrow-color": "#d4a25e",
      "line-style": "dashed",
    },
  },
  {
    selector: 'edge[relation = "challenges"]',
    style: {
      "line-color": "#db6363",
      "target-arrow-color": "#db6363",
      "line-style": "dashed",
    },
  },
  {
    selector: 'edge[relation = "lacks_support"]',
    style: {
      "line-color": "#a84646",
      "target-arrow-color": "#a84646",
      "line-style": "dotted",
    },
  },
  {
    selector: "node:selected",
    style: {
      "border-width": 2.6,
      "border-color": "#ff9b80",
      "overlay-color": "#ff9b80",
      "overlay-opacity": 0.08,
      "overlay-padding": 4,
    },
  },
  {
    selector: "edge:selected",
    style: {
      width: 2.6,
      "line-color": "#ff9b80",
      "target-arrow-color": "#ff9b80",
      color: "#ffd1c4",
    },
  },
  {
    selector: ".kg-neighbor",
    style: {
      opacity: 1,
    },
  },
  {
    selector: ".kg-edge-active",
    style: {
      opacity: 1,
      width: 2.2,
    },
  },
  {
    selector: ".kg-dimmed",
    style: {
      opacity: 0.18,
    },
  },
  {
    selector: ".kg-filtered-out",
    style: {
      opacity: 0.12,
    },
  },
];

const FILTER_LABELS: ReadonlyArray<{
  key: FilterKey;
  label: string;
  dot?: string;
}> = [
  { key: "all", label: "All" },
  { key: "verified", label: "Verified", dot: "verified" },
  { key: "unverified", label: "Unverified", dot: "unverified" },
  { key: "sources", label: "Sources", dot: "source" },
  { key: "dropped", label: "Dropped", dot: "dropped" },
];

export default function Knowledge({
  plan,
  approved,
  onTrace,
}: {
  plan: Plan;
  approved: boolean;
  onTrace: (factId: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const cyHostRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<Core | null>(null);
  const currentGraphRef = useRef<SerializedGraph | null>(null);
  const planKeyRef = useRef<string>("");
  const approvedRef = useRef<boolean | null>(null);

  const [graph, setGraph] = useState<SerializedGraph>(
    () => loadCachedGraph(plan, approved).graph,
  );
  const [cacheNotice, setCacheNotice] = useState<string>("Fresh layout");
  const [selection, setSelection] = useState<Selection>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [modeView, setModeView] = useState<"graph" | "list">("graph");
  const [legendOpen, setLegendOpen] = useState(true);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("wide");

  const activePlanKey = useMemo(() => planKey(plan), [plan]);

  const counts = useMemo(
    () => countByFilter(graph.elements.nodes),
    [graph.elements.nodes],
  );

  const visibleNodeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const node of graph.elements.nodes) {
      if (matchesFilter(node.data, filter, search)) {
        ids.add(node.data.id);
      }
    }
    return ids;
  }, [graph.elements.nodes, filter, search]);

  const nodeMap = useMemo(() => {
    const map = new Map<string, GraphNodeData>();
    for (const n of graph.elements.nodes) map.set(n.data.id, n.data);
    return map;
  }, [graph.elements.nodes]);

  const edgeMap = useMemo(() => {
    const map = new Map<string, GraphEdgeData>();
    for (const e of graph.elements.edges) map.set(e.data.id, e.data);
    return map;
  }, [graph.elements.edges]);

  const selectedNode =
    selection?.kind === "node" ? (nodeMap.get(selection.id) ?? null) : null;
  const selectedEdge =
    selection?.kind === "edge" ? (edgeMap.get(selection.id) ?? null) : null;

  const connectedEdges = useMemo(() => {
    if (!selectedNode) return [];
    return graph.elements.edges
      .map((e) => e.data)
      .filter(
        (e) => e.source === selectedNode.id || e.target === selectedNode.id,
      );
  }, [graph.elements.edges, selectedNode]);

  const getFitPadding = useCallback(() => {
    if (layoutMode === "compact") return 18;
    if (layoutMode === "narrow") return 26;
    return 36;
  }, [layoutMode]);

  const persistFromCy = useCallback(
    (cy: Core, baseGraph: SerializedGraph, label: string) => {
      const positions: Record<string, Position> = {};
      cy.nodes().forEach((n) => {
        const pos = n.position();
        positions[n.id()] = {
          x: Math.round(pos.x * 100) / 100,
          y: Math.round(pos.y * 100) / 100,
        };
      });
      const updated = buildKnowledgeGraph(
        baseGraph.meta.plan,
        baseGraph.meta.mode === "approved",
        positions,
      );
      currentGraphRef.current = updated;
      const saved = saveCachedGraph(updated);
      setGraph(updated);
      if (saved) setCacheNotice(label);
    },
    [],
  );

  // Sync graph state when plan key or approval state actually changes.
  useEffect(() => {
    const isPlanSwitch = planKeyRef.current !== activePlanKey;
    const isApprovalChange = approvedRef.current !== approved;
    if (isPlanSwitch) {
      const loaded = loadCachedGraph(plan, approved);
      planKeyRef.current = activePlanKey;
      approvedRef.current = approved;
      currentGraphRef.current = loaded.graph;
      setGraph(loaded.graph);
      if (loaded.warning) {
        setCacheNotice("Cache reset");
      } else if (loaded.restored) {
        setCacheNotice("Restored layout");
      } else {
        setCacheNotice("Default layout");
      }
      saveCachedGraph(loaded.graph);
    } else if (isApprovalChange && currentGraphRef.current) {
      // Same plan, approval flag toggled: preserve current positions.
      approvedRef.current = approved;
      const positions = extractPositions(currentGraphRef.current);
      const nextGraph = buildKnowledgeGraph(plan, approved, positions);
      currentGraphRef.current = nextGraph;
      setGraph(nextGraph);
      saveCachedGraph(nextGraph);
    }
  }, [activePlanKey, approved, plan]);

  // Initialize Cytoscape instance once when graph host is mounted.
  useEffect(() => {
    const container = cyHostRef.current;
    if (!container || modeView !== "graph") return;

    const initial =
      currentGraphRef.current ?? loadCachedGraph(plan, approved).graph;
    currentGraphRef.current = initial;

    const cy = cytoscape({
      container,
      elements: {
        nodes: initial.elements.nodes.map((n) => ({
          data: { ...n.data },
          position: { ...n.position },
        })),
        edges: initial.elements.edges.map((e) => ({
          data: { ...e.data },
        })),
      },
      style: GRAPH_STYLE,
      layout: { name: "preset", fit: false },
      minZoom: 0.14,
      maxZoom: 2.4,
      wheelSensitivity: 0.25,
      selectionType: "single",
      boxSelectionEnabled: false,
    });

    cyRef.current = cy;

    cy.on("tap", "node", (evt) => {
      setSelection({ kind: "node", id: evt.target.id() });
    });

    cy.on("tap", "edge", (evt) => {
      setSelection({ kind: "edge", id: evt.target.id() });
    });

    cy.on("tap", (evt) => {
      if (evt.target === cy) {
        setSelection(null);
      }
    });

    cy.on("dragfree", "node", () => {
      if (currentGraphRef.current) {
        persistFromCy(cy, currentGraphRef.current, "Saved positions");
      }
    });

    cy.on("mouseover", "node, edge", () => {
      container.style.cursor = "pointer";
    });

    cy.on("mouseout", "node, edge", () => {
      container.style.cursor = "grab";
    });

    if (container.clientWidth > 0 && container.clientHeight > 0) {
      cy.resize();
      cy.fit(undefined, 32);
    }

    return () => {
      cy.destroy();
      cyRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modeView, persistFromCy]);

  // Apply latest graph data & positions to existing Cytoscape instance.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;

    cy.batch(() => {
      for (const node of graph.elements.nodes) {
        const el = cy.getElementById(node.data.id);
        if (el.length > 0) {
          el.data({ ...node.data });
          const currentPos = el.position();
          if (
            Math.abs(currentPos.x - node.position.x) > 0.5 ||
            Math.abs(currentPos.y - node.position.y) > 0.5
          ) {
            el.position({ ...node.position });
          }
        }
      }
      for (const edge of graph.elements.edges) {
        const el = cy.getElementById(edge.data.id);
        if (el.length > 0) {
          el.data({ ...edge.data });
        }
      }
    });
  }, [graph]);

  // Sync visual selection, neighborhood highlight, search & filters.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;

    const isFiltered = filter !== "all" || search.trim().length > 0;

    cy.batch(() => {
      cy.elements().removeClass(
        "kg-dimmed kg-neighbor kg-edge-active kg-filtered-out",
      );

      if (isFiltered) {
        cy.nodes().forEach((n) => {
          if (!visibleNodeIds.has(n.id())) {
            n.addClass("kg-filtered-out");
          }
        });
        cy.edges().forEach((e) => {
          if (
            !visibleNodeIds.has(e.source().id()) ||
            !visibleNodeIds.has(e.target().id())
          ) {
            e.addClass("kg-filtered-out");
          }
        });
      }

      if (!selection) {
        cy.elements().unselect();
        return;
      }

      const target = cy.getElementById(selection.id);
      if (target.length === 0) return;

      cy.elements().unselect();
      target.select();

      if (selection.kind === "node") {
        const incidentEdges = target.connectedEdges();
        const neighbors = incidentEdges.connectedNodes();
        cy.nodes().not(neighbors).not(target).addClass("kg-dimmed");
        cy.edges().not(incidentEdges).addClass("kg-dimmed");
        neighbors.addClass("kg-neighbor");
        incidentEdges.addClass("kg-edge-active");
      } else {
        const ends = target.connectedNodes();
        cy.nodes().not(ends).addClass("kg-dimmed");
        cy.edges().not(target).addClass("kg-dimmed");
        ends.addClass("kg-neighbor");
        target.addClass("kg-edge-active");
      }
    });
  }, [selection, filter, search, visibleNodeIds, modeView]);

  // ResizeObserver for dockview panel resizing & responsive layout mode.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    let raf = 0;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width <= 0 || height <= 0) return;
      setLayoutMode(width < 480 ? "compact" : width < 740 ? "narrow" : "wide");
      if (width < 480) setLegendOpen(false);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const cy = cyRef.current;
        if (!cy) return;
        cy.resize();
        cy.fit(undefined, width < 480 ? 18 : width < 740 ? 26 : 36);
      });
    });

    observer.observe(root);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  // Re-resize Cytoscape when details drawer opens/closes or legend toggles.
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const cy = cyRef.current;
      if (cy) cy.resize();
    });
    return () => cancelAnimationFrame(raf);
  }, [selection, legendOpen, layoutMode]);

  const handleFit = useCallback(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.resize();
    cy.fit(undefined, getFitPadding());
  }, [getFitPadding]);

  const handleZoom = useCallback((factor: number) => {
    const cy = cyRef.current;
    if (!cy) return;
    const nextZoom = Math.min(2.4, Math.max(0.32, cy.zoom() * factor));
    cy.zoom({
      level: nextZoom,
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    });
  }, []);

  const handleResetLayout = useCallback(() => {
    clearCachedGraph(plan);
    const reset = buildKnowledgeGraph(plan, approved);
    currentGraphRef.current = reset;
    saveCachedGraph(reset);
    setGraph(reset);
    setCacheNotice("Reset to default");
    const cy = cyRef.current;
    if (cy) {
      cy.batch(() => {
        for (const n of reset.elements.nodes) {
          cy.getElementById(n.data.id).position({ ...n.position });
        }
      });
      cy.fit(undefined, getFitPadding());
    }
  }, [approved, getFitPadding, plan]);

  const handleExportJson = useCallback(() => {
    const json = JSON.stringify(graph, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `sift-knowledge-${graph.meta.mode}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [graph]);

  const handleSelectNode = useCallback((nodeId: string) => {
    setSelection({ kind: "node", id: nodeId });
    const cy = cyRef.current;
    if (cy) {
      const el = cy.getElementById(nodeId);
      if (el.length > 0) {
        cy.animate({ center: { eles: el }, duration: 180 });
      }
    }
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Escape" && selection) {
        setSelection(null);
      }
    },
    [selection],
  );

  const matchCount = visibleNodeIds.size;

  return (
    <div
      ref={rootRef}
      className="kg-root"
      data-layout={layoutMode}
      data-mode={approved ? "approved" : "preview"}
      onKeyDown={handleKeyDown}
    >
      <div className="kg-header">
        <div className="kg-title-group">
          <strong className="kg-title">Knowledge graph</strong>
          <span
            className={
              approved
                ? "kg-mode-badge kg-mode-approved"
                : "kg-mode-badge kg-mode-preview"
            }
          >
            {approved ? "Approved sample trace" : "Reference preview"}
          </span>
          {layoutMode !== "compact" && (
            <span className="kg-subtitle">K2-18 b · {cacheNotice}</span>
          )}
        </div>
        <div className="kg-header-actions">
          <div className="kg-segmented" role="group" aria-label="View mode">
            <button
              type="button"
              className="kg-icon-btn"
              aria-pressed={modeView === "graph"}
              onClick={() => setModeView("graph")}
              title="Graph canvas view"
            >
              <Network className="kg-icon" />
              {layoutMode !== "compact" && <span>Graph</span>}
            </button>
            <button
              type="button"
              className="kg-icon-btn"
              aria-pressed={modeView === "list"}
              onClick={() => setModeView("list")}
              title="Accessible list view"
            >
              <List className="kg-icon" />
              {layoutMode !== "compact" && <span>List</span>}
            </button>
          </div>
          <button
            type="button"
            className="kg-icon-btn kg-subtle-btn"
            onClick={handleExportJson}
            title="Export typed graph JSON"
          >
            <Download className="kg-icon" />
            {layoutMode === "wide" && <span>JSON</span>}
          </button>
        </div>
      </div>

      <div className="kg-banner" role="status">
        <Info className="kg-icon" />
        <span>
          {approved
            ? "Sample trace active: plan settings control brief retention, not verification. No live search."
            : "Reference preview: explore the example claim graph before approving the plan. No live search."}
        </span>
      </div>

      <div className="kg-toolbar">
        <div className="kg-search-wrap">
          <Search className="kg-icon kg-search-icon" />
          <input
            type="search"
            className="kg-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search claims, facts, arXiv ID…"
            aria-label="Search knowledge graph nodes"
          />
          {search && (
            <button
              type="button"
              className="kg-clear-btn"
              onClick={() => setSearch("")}
              aria-label="Clear search"
            >
              <X className="kg-icon-sm" />
            </button>
          )}
        </div>
        <div
          className="kg-filters"
          role="group"
          aria-label="Filter graph nodes"
        >
          {FILTER_LABELS.map((item) => (
            <button
              key={item.key}
              type="button"
              className="kg-filter-btn"
              aria-pressed={filter === item.key}
              onClick={() => setFilter(item.key)}
            >
              {item.dot && (
                <span
                  className={`kg-dot kg-dot-${item.dot}`}
                  aria-hidden="true"
                />
              )}
              <span>{item.label}</span>
              <span className="kg-count">{counts[item.key]}</span>
            </button>
          ))}
        </div>
        {(search.trim() || filter !== "all") && (
          <span className="kg-match-label">
            {matchCount}/{graph.elements.nodes.length} shown
          </span>
        )}
      </div>

      <div className="kg-body">
        <div className="kg-stage">
          {modeView === "graph" ? (
            <>
              <div
                ref={cyHostRef}
                className="kg-canvas"
                aria-label="Interactive knowledge graph canvas"
              />
              <div
                className="kg-zoom-bar"
                role="group"
                aria-label="Canvas controls"
              >
                <button
                  type="button"
                  className="kg-tool-btn"
                  title="Zoom out"
                  aria-label="Zoom out"
                  onClick={() => handleZoom(1 / 1.25)}
                >
                  <Minus className="kg-icon" />
                </button>
                <button
                  type="button"
                  className="kg-tool-btn"
                  title="Zoom in"
                  aria-label="Zoom in"
                  onClick={() => handleZoom(1.25)}
                >
                  <Plus className="kg-icon" />
                </button>
                <button
                  type="button"
                  className="kg-tool-btn"
                  title="Fit graph"
                  aria-label="Fit graph"
                  onClick={handleFit}
                >
                  <Maximize className="kg-icon" />
                </button>
                <button
                  type="button"
                  className="kg-tool-btn"
                  title="Reset saved node positions"
                  aria-label="Reset layout"
                  onClick={handleResetLayout}
                >
                  <RotateCcw className="kg-icon" />
                </button>
              </div>
              {!selection && (
                <div className="kg-hint-chip" aria-hidden="true">
                  Select a node or edge · Drag nodes to arrange
                </div>
              )}
            </>
          ) : (
            <div
              className="kg-list-view"
              role="list"
              aria-label="Knowledge graph nodes"
            >
              {graph.elements.nodes
                .filter((n) => visibleNodeIds.has(n.data.id))
                .map(({ data }) => (
                  <button
                    key={data.id}
                    type="button"
                    role="listitem"
                    className={
                      selection?.kind === "node" && selection.id === data.id
                        ? "kg-list-item kg-list-selected"
                        : "kg-list-item"
                    }
                    onClick={() => setSelection({ kind: "node", id: data.id })}
                  >
                    <div className="kg-list-badges">
                      <span className={`kg-pill kg-pill-${data.verification}`}>
                        {formatVerification(data.verification)}
                      </span>
                      {data.kind === "claim" && (
                        <span className={`kg-pill kg-ret-${data.retention}`}>
                          {formatRetention(
                            data.retention,
                            data.plannedRetention,
                          )}
                        </span>
                      )}
                    </div>
                    <div className="kg-list-title">{data.label}</div>
                    <div className="kg-list-text">{data.statement}</div>
                  </button>
                ))}
              {matchCount === 0 && (
                <div className="kg-empty">
                  No nodes match the current filter.
                </div>
              )}
            </div>
          )}

          <div className="kg-legend-wrap">
            <button
              type="button"
              className="kg-legend-toggle"
              aria-expanded={legendOpen}
              onClick={() => setLegendOpen((open) => !open)}
            >
              <span>Legend</span>
              {legendOpen ? (
                <ChevronDown className="kg-icon-sm" />
              ) : (
                <ChevronUp className="kg-icon-sm" />
              )}
            </button>
            {legendOpen && (
              <div className="kg-legend-body">
                <div className="kg-legend-group">
                  <span className="kg-legend-item">
                    <span className="kg-swatch kg-swatch-verified" />
                    Verified claim
                  </span>
                  <span className="kg-legend-item">
                    <span className="kg-swatch kg-swatch-dropped" />
                    Verified · dropped from brief
                  </span>
                  <span className="kg-legend-item">
                    <span className="kg-swatch kg-swatch-unverified" />
                    Unverified candidate
                  </span>
                  <span className="kg-legend-item">
                    <span className="kg-swatch kg-swatch-source" />
                    Evidence source
                  </span>
                  <span className="kg-legend-item">
                    <span className="kg-swatch kg-swatch-obs" />
                    Shared observation
                  </span>
                </div>
                <div className="kg-legend-group">
                  <span className="kg-legend-item">
                    <span className="kg-line kg-line-reports" />
                    Reports
                  </span>
                  <span className="kg-legend-item">
                    <span className="kg-line kg-line-shares" />
                    Shared data
                  </span>
                  <span className="kg-legend-item">
                    <span className="kg-line kg-line-dup" />
                    Same ID
                  </span>
                  <span className="kg-legend-item">
                    <span className="kg-line kg-line-challenge" />
                    Challenges
                  </span>
                  <span className="kg-legend-item">
                    <span className="kg-line kg-line-lacks" />
                    Lacks support
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        {(selectedNode || selectedEdge) && (
          <aside className="kg-details" aria-label="Selected element details">
            <div className="kg-details-head">
              <div className="kg-details-badges">
                {selectedNode && (
                  <>
                    <span
                      className={`kg-pill kg-pill-${selectedNode.verification}`}
                    >
                      {formatVerification(selectedNode.verification)}
                    </span>
                    <span
                      className={`kg-pill kg-ret-${
                        selectedNode.retention === "preview" &&
                        selectedNode.plannedRetention === "dropped"
                          ? "dropped"
                          : selectedNode.retention
                      }`}
                    >
                      {formatRetention(
                        selectedNode.retention,
                        selectedNode.plannedRetention,
                      )}
                    </span>
                  </>
                )}
                {selectedEdge && (
                  <span
                    className={`kg-pill kg-edge-pill-${selectedEdge.relation}`}
                  >
                    Edge · {formatRelation(selectedEdge.relation)}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="kg-close-btn"
                aria-label="Close details"
                onClick={() => setSelection(null)}
              >
                <X className="kg-icon" />
              </button>
            </div>

            {selectedNode && (
              <div className="kg-details-scroll">
                <h3 className="kg-details-title">{selectedNode.label}</h3>
                <p className="kg-details-statement">{selectedNode.statement}</p>

                <div className="kg-section">
                  <div className="kg-section-label">
                    Epistemic note & reason
                  </div>
                  <p className="kg-section-text">{selectedNode.reason}</p>
                </div>

                <div className="kg-section">
                  <div className="kg-section-label">Sources</div>
                  <div className="kg-sources">
                    {selectedNode.sources.map((src) => (
                      <div
                        key={`${src.id}-${src.page}`}
                        className="kg-source-row"
                      >
                        <Source id={src.id} page={src.page}>
                          {src.label}
                        </Source>
                        <span className="kg-source-meta">
                          arXiv:{src.id} · {src.section}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {selectedNode.stepTrace && selectedNode.factId && (
                  <div className="kg-section">
                    <div className="kg-section-head">
                      <span className="kg-section-label">
                        {approved
                          ? "Workflow trace"
                          : "Planned trace (if approved)"}
                      </span>
                      <button
                        type="button"
                        className="kg-trace-btn"
                        onClick={() => onTrace(selectedNode.factId!)}
                      >
                        <GitFork className="kg-icon-sm" />
                        <span>Trace in workflow</span>
                      </button>
                    </div>
                    <ol className="kg-trace-list">
                      {selectedNode.stepTrace.map((st) => (
                        <li key={st.stepIndex} className="kg-trace-item">
                          <div className="kg-trace-row">
                            <strong className="kg-trace-step">
                              {st.stepTitle}
                            </strong>
                            <span
                              className={
                                st.kept
                                  ? "kg-trace-status kg-status-kept"
                                  : "kg-trace-status kg-status-dropped"
                              }
                            >
                              {st.kept ? (
                                <>
                                  <Check className="kg-icon-xs" />
                                  {approved ? "Kept" : "Would keep"}
                                </>
                              ) : (
                                <>
                                  <Ban className="kg-icon-xs" />
                                  {approved ? "Dropped" : "Would drop"}
                                </>
                              )}
                            </span>
                          </div>
                          <div className="kg-trace-why">{st.why}</div>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {connectedEdges.length > 0 && (
                  <div className="kg-section">
                    <div className="kg-section-label">
                      Connections ({connectedEdges.length})
                    </div>
                    <div className="kg-connections">
                      {connectedEdges.map((edge) => {
                        const outgoing = edge.source === selectedNode.id;
                        const peerId = outgoing ? edge.target : edge.source;
                        const peer = nodeMap.get(peerId);
                        return (
                          <button
                            key={edge.id}
                            type="button"
                            className="kg-conn-btn"
                            onClick={() => handleSelectNode(peerId)}
                          >
                            <span className="kg-conn-rel">
                              {outgoing ? "→" : "←"} {edge.label}
                            </span>
                            <span className="kg-conn-peer">
                              {peer?.label ?? peerId}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {selectedEdge && (
              <div className="kg-details-scroll">
                <h3 className="kg-details-title">
                  {formatRelation(selectedEdge.relation)}
                </h3>
                <p className="kg-details-statement">{selectedEdge.note}</p>
                <div className="kg-section">
                  <div className="kg-section-label">Endpoints</div>
                  <div className="kg-connections">
                    <button
                      type="button"
                      className="kg-conn-btn"
                      onClick={() => handleSelectNode(selectedEdge.source)}
                    >
                      <span className="kg-conn-rel">From</span>
                      <span className="kg-conn-peer">
                        {nodeMap.get(selectedEdge.source)?.label ??
                          selectedEdge.source}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="kg-conn-btn"
                      onClick={() => handleSelectNode(selectedEdge.target)}
                    >
                      <span className="kg-conn-rel">To</span>
                      <span className="kg-conn-peer">
                        {nodeMap.get(selectedEdge.target)?.label ??
                          selectedEdge.target}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
