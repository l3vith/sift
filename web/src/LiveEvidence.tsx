import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import cytoscape, { type Core, type StylesheetJson } from "cytoscape";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Download,
  Maximize,
  Minus,
  Network,
  Plus,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauri } from "@tauri-apps/api/core";
import type { InvestigationSnapshot } from "../../shared/types.ts";
import type { LiveInvestigationController } from "./useLiveInvestigation.ts";
import {
  buildLiveGraph,
  claimStatusLabel,
  computeLiveLayout,
  computeVisibleNodeIds,
  filterLiveGraph,
  formatRelationLabel,
  highlightEvidencePath,
  highlightSharedObservations,
  resolveAnchorInspectorView,
  type LiveEdgeData,
  type LiveGraphModel,
  type LiveNodeData,
  type LiveKindFilter,
  type Position,
} from "./liveGraph.ts";
import LiveCompare from "./LiveCompare.tsx";
import { buildLiveInvestigationReceipt } from "./liveReplay.ts";
import "./live.css";

type ViewMode = "graph" | "list" | "compare";

const LIVE_GRAPH_STYLE: StylesheetJson = [
  {
    selector: "node",
    style: {
      shape: "round-rectangle",
      width: 150,
      height: 52,
      padding: "8px",
      label: "data(shortLabel)",
      "font-family": '"Inter Variable", Inter, system-ui, sans-serif',
      "font-size": 11,
      "font-weight": 500,
      "text-valign": "center",
      "text-halign": "center",
      "text-wrap": "wrap",
      "text-max-width": "132px",
      "line-height": 1.25,
      "background-color": "#16161a",
      "border-width": 1.5,
      "border-color": "#6d6d78",
      color: "#ececef",
      "transition-property": "opacity, border-color, border-width, background-color",
      "transition-duration": 120,
    },
  },
  {
    selector: 'node[kind = "source"]',
    style: {
      shape: "cut-rectangle",
      width: 160,
      height: 54,
      "background-color": "#17171c",
      "border-color": "#7b7c8a",
    },
  },
  {
    selector: 'node[kind = "anchor"]',
    style: {
      width: 162,
      height: 58,
      "background-color": "#121a24",
      "border-color": "#5f8bc4",
    },
  },
  {
    selector: 'node[kind = "observation"]',
    style: {
      shape: "round-hexagon",
      width: 160,
      height: 62,
      "background-color": "#141922",
      "border-color": "#7086a6",
    },
  },
  {
    selector: 'node[kind = "analysis"]',
    style: {
      "background-color": "#1b1526",
      "border-color": "#9c7bd8",
    },
  },
  {
    selector: 'node[kind = "claim"]',
    style: {
      width: 168,
      height: 60,
      "background-color": "#1d1714",
      "border-color": "#c58a62",
    },
  },
  {
    selector: 'node[status = "supported"]',
    style: { "border-color": "#3ec483", "background-color": "#0e2219", color: "#e8f7ef" },
  },
  {
    selector: 'node[status = "challenged"]',
    style: { "border-color": "#db6363", "background-color": "#261114", color: "#fdeaea" },
  },
  {
    selector: 'node[status = "disputed"]',
    style: { "border-color": "#d4a25e", "background-color": "#241b0e", color: "#fdf3e3" },
  },
  {
    selector: 'node[sharedFlag = "yes"]',
    style: { "border-color": "#6fa8ff", "background-color": "#101a2a", "border-width": 2.2 },
  },
  {
    selector: 'node[unavailableFlag = "yes"]',
    style: { "border-style": "dashed", opacity: 0.78 },
  },
  {
    selector: 'node[provisionalFlag = "yes"]',
    style: { "border-style": "dashed" },
  },
  {
    selector: "edge",
    style: {
      width: 1.5,
      "curve-style": "bezier",
      "target-arrow-shape": "triangle",
      "arrow-scale": 0.8,
      "line-color": "#555660",
      "target-arrow-color": "#555660",
      label: "data(label)",
      "font-family": '"Inter Variable", Inter, system-ui, sans-serif',
      "font-size": 10,
      color: "#b4b4bf",
      "text-background-color": "#080809",
      "text-background-opacity": 0.9,
      "text-background-padding": "2px",
      "text-background-shape": "roundrectangle",
      "transition-property": "opacity, line-color, width",
      "transition-duration": 120,
    },
  },
  {
    selector: 'edge[relation = "supports"]',
    style: { "line-color": "#3d9b6f", "target-arrow-color": "#3d9b6f" },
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
    selector: 'edge[relation = "uses"]',
    style: { "line-color": "#648fc7", "target-arrow-color": "#648fc7" },
  },
  {
    selector: 'edge[relation = "depends_on"]',
    style: { "line-color": "#c69a5d", "target-arrow-color": "#c69a5d" },
  },
  {
    selector: 'edge[relation = "reuses"]',
    style: {
      "line-color": "#d4a25e",
      "target-arrow-color": "#d4a25e",
      "line-style": "dashed",
    },
  },
  {
    selector: 'edge[provisionalFlag = "yes"]',
    style: { "line-style": "dashed", opacity: 0.75 },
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
    selector: ".live-hidden",
    style: { display: "none" },
  },
  {
    selector: ".live-dimmed",
    style: { opacity: 0.16 },
  },
  {
    selector: ".live-path",
    style: {
      "border-width": 2.6,
      "border-color": "#ff9b80",
      "line-color": "#ff9b80",
      "target-arrow-color": "#ff9b80",
      width: 2.4,
      color: "#ffe0d6",
    },
  },
  {
    selector: ".live-shared",
    style: {
      "border-width": 2.8,
      "border-color": "#6fa8ff",
      "overlay-color": "#6fa8ff",
      "overlay-opacity": 0.08,
    },
  },
];

function toCyNodeData(node: LiveNodeData) {
  return {
    id: node.id,
    kind: node.kind,
    shortLabel: node.shortLabel,
    label: node.label,
    status: node.status ?? "none",
    verification: node.verification || "",
    access: node.access || "",
    sharedFlag: node.shared ? "yes" : "no",
    provisionalFlag: node.provisional ? "yes" : "no",
    unavailableFlag: node.unavailable ? "yes" : "no",
  };
}

function toCyEdgeData(edge: LiveEdgeData) {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    relation: edge.relation,
    label: edge.label,
    note: edge.note,
    provisionalFlag: edge.provisional ? "yes" : "no",
    routeId: edge.routeId ?? "",
  };
}

function safeCamera(cy: Core) {
  try {
    return { zoom: cy.zoom(), pan: { ...cy.pan() } };
  } catch {
    return null;
  }
}

function ExternalAnchor({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={className}
      onClick={(event) => {
        if (isTauri()) {
          event.preventDefault();
          void openUrl(href).catch(() =>
            window.prompt("Open this source in your browser", href),
          );
        }
      }}
    >
      {children}
    </a>
  );
}

function MediaPlayback({
  url,
  mediaType,
  startMs,
  label,
}: {
  url: string;
  mediaType: string | null;
  startMs: number;
  label: string;
}) {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  if (!loaded) {
    return (
      <button type="button" onClick={() => setLoaded(true)}>
        Load media player from original URL
      </button>
    );
  }
  if (error) {
    return (
      <p className="liveMuted" role="status">
        Media playback could not be loaded from this URL ({error}). Use the source
        link to open the recording at the cited timestamp.
      </p>
    );
  }
  const sharedProps = {
    controls: true,
    preload: "metadata" as const,
    src: `${url.split("#")[0]}#t=${(startMs / 1000).toFixed(3)}`,
    "aria-label": label,
    onError: () => setError("unsupported media or blocked request"),
    onLoadedMetadata: () => {
      try {
        if (ref.current) ref.current.currentTime = startMs / 1000;
      } catch {
        // Ignore seek failure; native timestamp fragment still applies.
      }
    },
  };
  return mediaType?.startsWith("audio/") ? (
    <audio ref={ref as RefObject<HTMLAudioElement>} {...sharedProps} />
  ) : (
    <video
      ref={ref as RefObject<HTMLVideoElement>}
      {...sharedProps}
      style={{ width: "100%", maxHeight: 220, borderRadius: 8 }}
    />
  );
}

function AnchorInspector({
  snapshot,
  anchorId,
  live,
}: {
  snapshot: InvestigationSnapshot;
  anchorId: string;
  live: LiveInvestigationController;
}) {
  const remote =
    live.selectedAnchorId === anchorId ? live.selectedAnchorState.remote : null;
  const status =
    live.selectedAnchorId === anchorId ? live.selectedAnchorState.status : "idle";
  const view = resolveAnchorInspectorView(snapshot, anchorId, {
    remote,
    selectedClaimId: live.selectedClaimId,
    contextStatus: status,
  });
  if (!view) {
    return (
      <div className="liveInspectorEmpty" role="status">
        This passage is not present in the validated snapshot.
      </div>
    );
  }
  const hasContext =
    view.context ||
    view.cues ||
    view.table ||
    status === "loading";
  return (
    <div className="liveInspectorBody">
      <div className="liveInspectorBadges">
        <span
          className={
            view.verified
              ? "livePill livePill-verified"
              : "livePill livePill-warning"
          }
        >
          {view.verified ? "Verified passage" : "Not verified / limited access"}
        </span>
        <span className="liveChip">{view.locatorLabel}</span>
      </div>

      <h3 className="liveInspectorTitle">{view.sourceTitle}</h3>
      <dl className="liveMetaList">
        <div>
          <dt>Publisher</dt>
          <dd>{view.publisher ?? "Not recorded"}</dd>
        </div>
        <div>
          <dt>Author</dt>
          <dd>{view.author ?? (status === "loading" ? "Loading…" : "Not recorded")}</dd>
        </div>
        <div>
          <dt>Published</dt>
          <dd>{view.publishedAt ?? "Not recorded"}</dd>
        </div>
        <div>
          <dt>Verification</dt>
          <dd>
            {view.verification} · {view.access} access · source {view.accessStatus}
          </dd>
        </div>
        {view.mediaType && (
          <div>
            <dt>Media type</dt>
            <dd>{view.mediaType}</dd>
          </div>
        )}
        {view.rightsNote && (
          <div>
            <dt>Rights note</dt>
            <dd>{view.rightsNote}</dd>
          </div>
        )}
      </dl>

      {(view.sourceUrl || view.openUrl) && (
        <div className="liveInspectorLinks">
          {view.openUrl && (
            <ExternalAnchor href={view.openUrl} className="liveSourceLink">
              Open source at recorded locator <ArrowUpRight />
            </ExternalAnchor>
          )}
          {view.sourceUrl && view.sourceUrl !== view.openUrl && (
            <ExternalAnchor href={view.sourceUrl} className="liveSourceLink">
              Original source URL <ArrowUpRight />
            </ExternalAnchor>
          )}
        </div>
      )}

      {view.limitations.length > 0 && (
        <ul className="liveLimitations" aria-label="Access and verification limitations">
          {view.limitations.map((limitation) => (
            <li key={limitation}>{limitation}</li>
          ))}
        </ul>
      )}

      <div className="liveExcerpt">
        <small>Exact verified passage</small>
        <blockquote>{view.excerpt}</blockquote>
      </div>

      {status === "loading" && (
        <p className="liveMuted" role="status">
          Loading stored source context from the local backend…
        </p>
      )}
      {view.context && (view.context.before || view.context.after) && (
        <div className="liveContext">
          <small>
            Surrounding context{view.context.section ? ` · ${view.context.section}` : ""}
          </small>
          {view.context.before && <p className="liveContextBefore">{view.context.before}</p>}
          <p className="liveContextExcerpt">{view.excerpt}</p>
          {view.context.after && <p className="liveContextAfter">{view.context.after}</p>}
        </div>
      )}

      {view.pdf && (
        <div className="liveLocatorBlock">
          <small>PDF locator</small>
          <p>
            <strong>PDF page position (1-based file page): {view.pdf.page}</strong>
            {view.pdf.printedFolio ? (
              <>
                {" "}
                · Printed folio: {view.pdf.printedFolio}
                {view.pdf.folioDistinctFromPage
                  ? " (differs from the PDF page index)"
                  : " (matches the PDF page index)"}
              </>
            ) : (
              " · No printed folio recorded"
            )}
          </p>
          {view.pdf.box ? (
            <div
              className="livePdfPreview"
              role="img"
              aria-label={`Approximate page preview highlighting normalized box x ${view.pdf.box.x}, y ${view.pdf.box.y}, width ${view.pdf.box.width}, height ${view.pdf.box.height}`}
            >
              <div
                className="livePdfBox"
                style={{
                  left: `${view.pdf.box.x * 100}%`,
                  top: `${view.pdf.box.y * 100}%`,
                  width: `${view.pdf.box.width * 100}%`,
                  height: `${view.pdf.box.height * 100}%`,
                }}
              />
            </div>
          ) : (
            <p className="liveMuted">
              No coordinate box was recorded for this PDF passage; use the page
              locator link to open it at the correct page.
            </p>
          )}
        </div>
      )}

      {view.html && (
        <div className="liveLocatorBlock">
          <small>HTML locator</small>
          <p>
            Section: <strong>{view.html.heading}</strong> · offsets{" "}
            {view.html.startOffset}–{view.html.endOffset}
          </p>
        </div>
      )}

      {view.media && (
        <div className="liveLocatorBlock">
          <small>Media locator</small>
          <p>
            Timestamp: <strong>{view.media.timestampLabel}</strong>
            {view.media.sourceTimeMs !== null
              ? ` · source time ${view.media.sourceTimeMs} ms`
              : ""}
            {view.media.frameTimeMs !== null
              ? ` · frame ${view.media.frameTimeMs} ms`
              : ""}
            {view.media.channel ? ` · ${view.media.channel}` : ""}
          </p>
          {view.media.openUrl && (
            <ExternalAnchor href={view.media.openUrl} className="liveSourceLink">
              Open source at this timestamp <ArrowUpRight />
            </ExternalAnchor>
          )}
          {view.sourceUrl && view.mediaType && (
            <MediaPlayback
              key={anchorId}
              url={view.sourceUrl}
              mediaType={view.mediaType}
              startMs={view.media.startMs}
              label={`Media excerpt at ${view.media.timestampLabel}`}
            />
          )}
          {view.cues && (
            <div className="liveCues">
              <small>Stored caption / transcript cues</small>
              {view.cues.previous && (
                <p className="liveMuted">Previous: {view.cues.previous}</p>
              )}
              {view.cues.matched.length > 0 && (
                <div>
                  <strong>Cited cue(s):</strong> {view.cues.matched.join(" ")}
                </div>
              )}
              {view.cues.next && <p className="liveMuted">Next: {view.cues.next}</p>}
            </div>
          )}
        </div>
      )}

      {view.table && (
        <div className="liveLocatorBlock">
          <small>Table context</small>
          {view.table.caption && <p className="liveTableCaption">{view.table.caption}</p>}
          <div className="liveTableWrap">
            <table>
              {view.table.headers.length > 0 && (
                <thead>
                  <tr>
                    {view.table.headers.map((header) => (
                      <th key={header} scope="col">
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
              )}
              <tbody>
                <tr>
                  <th scope="row">{view.table.rowHeader ?? "Row"}</th>
                  <td>
                    {view.table.value}
                    {view.table.units ? ` ${view.table.units}` : ""}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <dl className="liveMetaList">
            <div>
              <dt>Column</dt>
              <dd>{view.table.columnHeader || "Not recorded"}</dd>
            </div>
            <div>
              <dt>Units</dt>
              <dd>{view.table.units ?? "Not recorded"}</dd>
            </div>
            <div>
              <dt>Denominator</dt>
              <dd>{view.table.denominator ?? "Not recorded"}</dd>
            </div>
          </dl>
          {view.table.footnotes.length > 0 && (
            <ul className="liveFootnotes">
              {view.table.footnotes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {!hasContext && (
        <p className="liveMuted">
          No surrounding context is available beyond the stored verified excerpt and
          locator.
        </p>
      )}

      <div className="liveRelationship">
        <small>Relationship to selected claim</small>
        <p>{view.relationshipSummary}</p>
        {view.relatedRoutes.length > 0 && (
          <ul>
            {view.relatedRoutes.map((route) => (
              <li key={route.routeId}>
                {route.side} · {route.routeKind} · {route.groundingStatus} ({route.routeId})
              </li>
            ))}
          </ul>
        )}
        {view.relatedLinks.length > 0 && (
          <ul>
            {view.relatedLinks.map((link) => (
              <li key={link.linkId}>
                {link.label} · {link.validationState} — {link.rationale}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export default function LiveEvidence({
  live,
  onBackToChat,
  initialView = "graph",
}: {
  live: LiveInvestigationController;
  onBackToChat?: () => void;
  initialView?: ViewMode;
}) {
  const [viewMode, setViewMode] = useState<ViewMode>(initialView);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<LiveKindFilter>("all");
  const [highlightShared, setHighlightShared] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const [layoutMode, setLayoutMode] = useState<"wide" | "narrow" | "compact">("wide");

  const rootRef = useRef<HTMLDivElement>(null);
  const cyHostRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<Core | null>(null);
  const positionsRef = useRef<Record<string, Record<string, Position>>>({});
  const cameraRef = useRef<{
    runId: string;
    zoom: number;
    pan: { x: number; y: number };
  } | null>(null);
  const lastRunRef = useRef<string | null>(null);
  const fittedRunRef = useRef<string | null>(null);

  useEffect(() => {
    if (live.selectedSentenceIndex === null) return;
    const frame = requestAnimationFrame(() => rootRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [live.selectedSentenceIndex]);

  const handleBackToChat = useCallback(() => {
    const sentenceId = live.selectedSentenceIndex === null
      ? null
      : `live-answer-sentence-${live.selectedSentenceIndex}`;
    onBackToChat?.();
    if (!sentenceId) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById(sentenceId)?.focus({ preventScroll: true });
    }));
  }, [live.selectedSentenceIndex, onBackToChat]);

  const snapshot = live.bundle?.snapshot ?? null;
  const model = useMemo(
    () =>
      snapshot
        ? buildLiveGraph(snapshot, {
            independentOrigins: live.bundle?.independentOrigins ?? null,
          })
        : null,
    [snapshot, live.bundle?.independentOrigins],
  );
  const modelRef = useRef<LiveGraphModel | null>(null);
  modelRef.current = model;

  const nodeMap = useMemo(() => {
    const map = new Map<string, LiveNodeData>();
    for (const node of model?.nodes ?? []) map.set(node.id, node);
    return map;
  }, [model]);
  const edgeMap = useMemo(() => {
    const map = new Map<string, LiveEdgeData>();
    for (const edge of model?.edges ?? []) map.set(edge.id, edge);
    return map;
  }, [model]);

  const sharedSets = useMemo(
    () => (model ? highlightSharedObservations(model) : { nodeIds: new Set<string>(), edgeIds: new Set<string>() }),
    [model],
  );

  const selectedSentence =
    live.selectedSentenceIndex !== null
      ? live.sentences[live.selectedSentenceIndex] ?? null
      : null;
  const sentencePath = useMemo(() => {
    if (!model || !selectedSentence) return null;
    return highlightEvidencePath(model, {
      claimId: selectedSentence.claimId ?? live.selectedClaimId,
      clauseAnchorIds: selectedSentence.anchorIds,
      clauseRouteIds: selectedSentence.routeIds,
    });
  }, [model, selectedSentence, live.selectedClaimId]);

  const filtering = search.trim() !== "" || kindFilter !== "all";
  const shownNodeIds = useMemo(() => {
    if (!model) return new Set<string>();
    if (filtering) {
      return filterLiveGraph(model, { query: search, kind: kindFilter });
    }
    const visible = computeVisibleNodeIds(model, {
      focusId: live.selectedClaimId,
      expandedIds,
      showAll,
    });
    if (highlightShared) {
      for (const id of sharedSets.nodeIds) {
        visible.add(id);
        for (const edge of model.edges) {
          if (edge.source === id) visible.add(edge.target);
          if (edge.target === id) visible.add(edge.source);
        }
      }
    }
    return visible;
  }, [
    model,
    filtering,
    search,
    kindFilter,
    live.selectedClaimId,
    expandedIds,
    showAll,
    highlightShared,
    sharedSets,
  ]);

  const selectedNode = selectedNodeId ? nodeMap.get(selectedNodeId) ?? null : null;
  const selectedEdge = selectedEdgeId ? edgeMap.get(selectedEdgeId) ?? null : null;

  const neighborCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const edge of model?.edges ?? []) {
      map.set(edge.source, (map.get(edge.source) ?? 0) + 1);
      map.set(edge.target, (map.get(edge.target) ?? 0) + 1);
    }
    return map;
  }, [model]);

  // Reset local view state when the active investigation changes.
  useEffect(() => {
    if (lastRunRef.current === live.runId) return;
    lastRunRef.current = live.runId;
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setExpandedIds(new Set());
    setShowAll(false);
    setSearch("");
    setKindFilter("all");
    setHighlightShared(false);
    cameraRef.current = null;
    fittedRunRef.current = null;
  }, [live.runId]);

  // Keep selection in sync when a sentence/citation selects an anchor elsewhere.
  useEffect(() => {
    if (live.selectedAnchorId) {
      setSelectedNodeId(live.selectedAnchorId);
      setSelectedEdgeId(null);
      if (viewMode !== "graph") return;
      const cy = cyRef.current;
      if (cy) {
        const el = cy.getElementById(live.selectedAnchorId);
        if (el.length > 0 && el.visible()) {
          cy.animate({ center: { eles: el }, duration: 160 });
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.selectedAnchorId]);

  const handlersRef = useRef<{
    onNodeTap: (id: string) => void;
    onEdgeTap: (id: string) => void;
    onCanvasTap: () => void;
    onDragFree: (id: string, pos: Position) => void;
  }>({
    onNodeTap: () => undefined,
    onEdgeTap: () => undefined,
    onCanvasTap: () => undefined,
    onDragFree: () => undefined,
  });

  const handleNodeSelect = useCallback(
    (node: LiveNodeData) => {
      setSelectedEdgeId(null);
      setSelectedNodeId(node.id);
      if (node.kind === "claim" && node.claimId) {
        live.selectClaim(node.claimId);
      } else if (node.kind === "anchor" && node.anchorId) {
        live.selectAnchor(node.anchorId);
      } else {
        live.selectAnchor(null);
      }
    },
    [live],
  );

  handlersRef.current.onNodeTap = (id: string) => {
    const node = modelRef.current?.nodes.find((n) => n.id === id);
    if (!node) return;
    if (node.kind === "claim" && node.claimId) {
      live.selectClaim(node.claimId);
    } else if (node.kind === "anchor" && node.anchorId) {
      live.selectAnchor(node.anchorId);
    } else {
      live.selectAnchor(null);
    }
    setSelectedEdgeId(null);
    setSelectedNodeId(id);
  };
  handlersRef.current.onEdgeTap = (id: string) => {
    setSelectedNodeId(null);
    setSelectedEdgeId(id);
    live.selectAnchor(null);
  };
  handlersRef.current.onCanvasTap = () => {
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    live.selectAnchor(null);
  };
  handlersRef.current.onDragFree = (id: string, pos: Position) => {
    const runId = modelRef.current?.runId;
    if (!runId) return;
    const current = positionsRef.current[runId] ?? {};
    current[id] = { x: Math.round(pos.x * 100) / 100, y: Math.round(pos.y * 100) / 100 };
    positionsRef.current[runId] = current;
  };

  // Create Cytoscape instance while the graph view is active.
  useEffect(() => {
    if (viewMode !== "graph" || !model) return;
    const container = cyHostRef.current;
    if (!container) return;
    const cy = cytoscape({
      container,
      elements: [],
      style: LIVE_GRAPH_STYLE,
      layout: { name: "preset", fit: false },
      minZoom: 0.14,
      maxZoom: 2.4,
      wheelSensitivity: 0.25,
      selectionType: "single",
      boxSelectionEnabled: false,
    });
    cyRef.current = cy;
    cy.on("tap", "node", (evt) => handlersRef.current.onNodeTap(evt.target.id()));
    cy.on("tap", "edge", (evt) => handlersRef.current.onEdgeTap(evt.target.id()));
    cy.on("tap", (evt) => {
      if (evt.target === cy) handlersRef.current.onCanvasTap();
    });
    cy.on("dragfree", "node", (evt) => {
      const pos = evt.target.position();
      handlersRef.current.onDragFree(evt.target.id(), { x: pos.x, y: pos.y });
    });
    cy.on("mouseover", "node, edge", () => {
      container.style.cursor = "pointer";
    });
    cy.on("mouseout", "node, edge", () => {
      container.style.cursor = "grab";
    });
    return () => {
      const camera = safeCamera(cy);
      if (camera && modelRef.current) {
        cameraRef.current = { runId: modelRef.current.runId, ...camera };
      }
      fittedRunRef.current = null;
      cy.destroy();
      cyRef.current = null;
    };
  }, [viewMode, Boolean(model)]);

  // Sync model elements, visibility, highlighting, and selection into Cytoscape.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || !model) return;
    const desiredNodeIds = new Set(model.nodes.map((n) => n.id));
    const desiredEdgeIds = new Set(model.edges.map((e) => e.id));
    const savedPositions = positionsRef.current[model.runId] ?? {};
    const layout = computeLiveLayout(model);
    const needsInitialView = fittedRunRef.current !== model.runId;

    cy.batch(() => {
      cy.edges().forEach((el) => {
        if (!desiredEdgeIds.has(el.id())) el.remove();
      });
      cy.nodes().forEach((el) => {
        if (!desiredNodeIds.has(el.id())) el.remove();
      });
      for (const node of model.nodes) {
        const existing = cy.getElementById(node.id);
        if (existing.length === 0) {
          const pos = savedPositions[node.id] ?? layout[node.id] ?? { x: 0, y: 0 };
          cy.add({
            group: "nodes",
            data: toCyNodeData(node),
            position: { ...pos },
          });
        } else {
          existing.data(toCyNodeData(node));
        }
      }
      for (const edge of model.edges) {
        if (!desiredNodeIds.has(edge.source) || !desiredNodeIds.has(edge.target)) {
          continue;
        }
        const existing = cy.getElementById(edge.id);
        if (existing.length === 0) {
          cy.add({ group: "edges", data: toCyEdgeData(edge) });
        } else {
          existing.data(toCyEdgeData(edge));
        }
      }

      cy.elements().removeClass(
        "live-hidden live-dimmed live-path live-shared",
      );
      cy.nodes().forEach((el) => {
        if (!shownNodeIds.has(el.id())) {
          el.addClass("live-hidden");
        }
      });
      cy.edges().forEach((el) => {
        const sourceId = el.source().id();
        const targetId = el.target().id();
        if (!shownNodeIds.has(sourceId) || !shownNodeIds.has(targetId)) {
          el.addClass("live-hidden");
        }
      });

      for (const id of sharedSets.nodeIds) {
        const el = cy.getElementById(id);
        if (el.length > 0) el.addClass("live-shared");
      }

      if (sentencePath) {
        cy.nodes().forEach((el) => {
          if (sentencePath.nodeIds.has(el.id())) el.addClass("live-path");
          else if (!el.hasClass("live-hidden")) el.addClass("live-dimmed");
        });
        cy.edges().forEach((el) => {
          if (sentencePath.edgeIds.has(el.id())) el.addClass("live-path");
          else if (!el.hasClass("live-hidden")) el.addClass("live-dimmed");
        });
      }

      if (highlightShared) {
        cy.nodes().forEach((el) => {
          if (sharedSets.nodeIds.has(el.id())) {
            el.addClass("live-path");
          } else if (!sentencePath?.nodeIds.has(el.id())) {
            el.addClass("live-dimmed");
          }
        });
        cy.edges().forEach((el) => {
          if (
            sharedSets.edgeIds.has(el.id()) ||
            (sharedSets.nodeIds.has(el.source().id()) &&
              sharedSets.nodeIds.has(el.target().id()))
          ) {
            el.addClass("live-path");
          } else if (!sentencePath?.edgeIds.has(el.id())) {
            el.addClass("live-dimmed");
          }
        });
      }

      cy.elements().unselect();
      const targetId = selectedNodeId ?? selectedEdgeId;
      if (targetId) {
        const target = cy.getElementById(targetId);
        if (target.length > 0 && !target.hasClass("live-hidden")) {
          target.select();
        }
      }
    });

    if (needsInitialView) {
      fittedRunRef.current = model.runId;
      const savedCamera =
        cameraRef.current && cameraRef.current.runId === model.runId
          ? cameraRef.current
          : null;
      if (savedCamera) {
        cameraRef.current = null;
        cy.zoom(savedCamera.zoom);
        cy.pan(savedCamera.pan);
      } else if (cy.width() > 0 && cy.height() > 0) {
        requestAnimationFrame(() => {
          if (cyRef.current !== cy) return;
          cy.resize();
          const visible = cy.elements().filter((el) => el.visible());
          if (visible.length > 0) {
            cy.fit(
              visible,
              layoutMode === "compact" ? 18 : layoutMode === "narrow" ? 24 : 34,
            );
          }
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    viewMode,
    model,
    shownNodeIds,
    sharedSets,
    sentencePath,
    highlightShared,
    selectedNodeId,
    selectedEdgeId,
  ]);

  // Resize observer: keep Cytoscape sized without resetting the user's camera.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let raf = 0;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width } = entry.contentRect;
      if (width <= 0) return;
      setLayoutMode(width < 480 ? "compact" : width < 740 ? "narrow" : "wide");
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const cy = cyRef.current;
        if (!cy) return;
        cy.resize();
        if (cameraRef.current && modelRef.current && cameraRef.current.runId === modelRef.current.runId) {
          cy.zoom(cameraRef.current.zoom);
          cy.pan(cameraRef.current.pan);
        }
      });
    });
    observer.observe(root);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  // Resize after switching back to graph/compare/list layout changes.
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const cy = cyRef.current;
      if (cy) cy.resize();
    });
    return () => cancelAnimationFrame(raf);
  }, [viewMode, selectedNode, selectedEdge, legendOpen, layoutMode]);

  const handleFit = useCallback(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.resize();
    const visible = cy.elements().filter((el) => el.visible());
    if (visible.length > 0) {
      cy.fit(visible, layoutMode === "compact" ? 18 : 28);
    }
  }, [layoutMode]);

  const handleZoom = useCallback((factor: number) => {
    const cy = cyRef.current;
    if (!cy) return;
    const level = Math.min(2.4, Math.max(0.14, cy.zoom() * factor));
    cy.zoom({ level, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
  }, []);

  const handleResetLayout = useCallback(() => {
    const cy = cyRef.current;
    if (!cy || !model) return;
    delete positionsRef.current[model.runId];
    const layout = computeLiveLayout(model);
    cy.batch(() => {
      for (const node of model.nodes) {
        const el = cy.getElementById(node.id);
        if (el.length > 0) el.position({ ...layout[node.id] });
      }
    });
    handleFit();
  }, [model, handleFit]);

  const toggleExpanded = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleClaimChange = useCallback(
    (claimId: string) => {
      live.selectClaim(claimId);
      setSelectedNodeId(claimId);
      setSelectedEdgeId(null);
      setExpandedIds(new Set());
      setShowAll(false);
      const cy = cyRef.current;
      if (cy) {
        const el = cy.getElementById(claimId);
        if (el.length > 0) cy.animate({ center: { eles: el }, duration: 160 });
      }
    },
    [live],
  );

  const handleSelectNodeById = useCallback(
    (id: string) => {
      const node = nodeMap.get(id);
      if (node) handleNodeSelect(node);
    },
    [nodeMap, handleNodeSelect],
  );

  const handleSelectEdgeById = useCallback(
    (id: string) => {
      setSelectedNodeId(null);
      setSelectedEdgeId(id);
      live.selectAnchor(null);
    },
    [live],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape") {
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
        live.selectAnchor(null);
      }
    },
    [live],
  );

  function exportInvestigation() {
    if (!live.bundle) return;
    const receipt = buildLiveInvestigationReceipt(live.bundle);
    const blob = new Blob([JSON.stringify(receipt, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `sift-investigation-${live.runId?.replace(/[^a-zA-Z0-9_-]/g, "_") ?? "run"}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  if (!live.bundle || !snapshot || !model) {
    return (
      <div className="liveEvidenceEmpty" ref={rootRef}>
        <div className="liveBadges">
          <span className="liveBadge liveBadge-live">Live evidence canvas</span>
        </div>
        <h2>No live investigation loaded</h2>
        <p className="liveMuted">
          Ask a fresh research question in Chat, review and approve the proposed plan,
          then open the cited answer or evidence canvas. Sample data lives in Sample
          mode and is never substituted for a failed live run.
        </p>
        {live.bundle && !live.bundle.snapshotValid && (
          <p className="liveNotice" role="status">
            This run has no validated snapshot. The canvas cannot show unvalidated
            evidence.
          </p>
        )}
        {onBackToChat && (
          <button type="button" onClick={handleBackToChat}>
            Back to chat
          </button>
        )}
      </div>
    );
  }

  const claimState = live.selectedClaimId
    ? model.baselineByClaim[live.selectedClaimId]
    : null;
  const selectedClaim = live.selectedClaimId
    ? snapshot.claims.find((c) => c.id === live.selectedClaimId) ?? null
    : null;
  const visibleListNodes = model.nodes.filter((n) => shownNodeIds.has(n.id));
  const selectedNodeIsClaim = selectedNode?.kind === "claim";
  const selectedAnchorIdForInspector =
    selectedNode?.kind === "anchor" ? selectedNode.id : null;
  const selectedClaimsAnswer =
    selectedSentence && selectedSentence.claimId
      ? selectedSentence
      : null;

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="liveEvidence"
      data-layout={layoutMode}
      onKeyDown={handleKeyDown}
    >
      <div className="liveEvidenceHeader">
        <div className="liveEvidenceTitleGroup">
          <div className="liveBadges">
            <span className="liveBadge liveBadge-live">
              {live.bundle.live ? "Live investigation" : "Saved investigation"}
            </span>
            {snapshot.run.status && (
              <span className="liveBadge liveBadge-muted">
                Run {snapshot.run.status} · snapshot v{snapshot.run.snapshotVersion}
              </span>
            )}
          </div>
          <strong className="liveEvidenceTitle">
            {selectedClaim?.normalizedProposition ??
              live.input?.text ??
              "Investigation evidence"}
          </strong>
          {selectedClaim && claimState && (
            <div className="liveEvidenceBadges">
              <span className="liveStatusBadge">{claimStatusLabel(claimState)}</span>
              {claimState.requiresReanalysis && (
                <span className="liveStatusBadge liveStatusBadge-warn">
                  Requires reanalysis
                </span>
              )}
              <span className="liveMuted">
                {claimState.survivingSupportRouteIds.length} support ·{" "}
                {claimState.survivingChallengeRouteIds.length} challenge route(s)
              </span>
            </div>
          )}
        </div>
        <div className="liveEvidenceActions">
          <div className="liveSegmented" role="group" aria-label="Evidence view">
            {(
              [
                ["graph", "Graph", Network],
                ["list", "List", Search],
                ["compare", "Compare", ChevronDown],
              ] as const
            ).map(([mode, label, Icon]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={viewMode === mode}
                onClick={() => setViewMode(mode)}
              >
                <Icon />
                {label}
              </button>
            ))}
          </div>
          <button type="button" onClick={exportInvestigation} title="Export live investigation receipt">
            <Download />
            Export
          </button>
          {onBackToChat && (
            <button type="button" onClick={handleBackToChat}>
              Back to chat
            </button>
          )}
        </div>
      </div>

      {viewMode !== "compare" && (
        <div className="liveToolbar">
          <div className="liveSearchWrap">
            <Search className="liveIcon" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search claims, sources, passages, observations…"
              aria-label="Search evidence graph nodes"
            />
            {search && (
              <button
                type="button"
                className="liveIconBtn"
                aria-label="Clear search"
                onClick={() => setSearch("")}
              >
                <X />
              </button>
            )}
          </div>
          <div className="liveKindFilters" role="group" aria-label="Filter by node kind">
            {(
              [
                ["all", "All"],
                ["claim", "Claims"],
                ["source", "Sources"],
                ["anchor", "Passages"],
                ["observation", "Observations"],
                ["analysis", "Analyses"],
              ] as const
            ).map(([kind, label]) => (
              <button
                key={kind}
                type="button"
                aria-pressed={kindFilter === kind}
                onClick={() => setKindFilter(kind)}
              >
                {label}
              </button>
            ))}
          </div>
          {viewMode === "graph" && (
            <div className="liveGraphToggles">
              <button
                type="button"
                aria-pressed={showAll}
                onClick={() => {
                  setShowAll((prev) => !prev);
                  if (!showAll) setExpandedIds(new Set());
                }}
              >
                {showAll ? "Focused view" : "Show all nodes"}
              </button>
              <button
                type="button"
                aria-pressed={highlightShared}
                onClick={() => setHighlightShared((prev) => !prev)}
                disabled={sharedSets.nodeIds.size === 0}
                title={
                  sharedSets.nodeIds.size === 0
                    ? "No shared underlying observations were detected"
                    : undefined
                }
              >
                Highlight shared observations ({model.sharedObservationIds.length})
              </button>
            </div>
          )}
          {live.selectedClaimId && model.claimIds.length > 1 && (
            <label className="liveClaimSelect">
              <span>Focus claim</span>
              <select
                value={live.selectedClaimId}
                aria-label="Focus claim"
                onChange={(e) => handleClaimChange(e.target.value)}
              >
                {snapshot.claims.map((claim) => {
                  const state = model.baselineByClaim[claim.id];
                  return (
                    <option key={claim.id} value={claim.id}>
                      {claim.normalizedProposition.slice(0, 70)}
                      {state ? ` · ${claimStatusLabel(state)}` : ""}
                    </option>
                  );
                })}
              </select>
            </label>
          )}
          {filtering && (
            <span className="liveMuted">
              {shownNodeIds.size}/{model.nodes.length} nodes match
            </span>
          )}
        </div>
      )}

      {viewMode === "compare" ? (
        <div className="liveCompareScroll">
          <LiveCompare live={live} onSelectAnchor={(id) => {
            setViewMode("list");
            live.selectAnchor(id);
          }} />
        </div>
      ) : (
        <div className="liveEvidenceBody">
          <div className="liveStage">
            {viewMode === "graph" ? (
              <>
                <div
                  key="cytoscape-host"
                  ref={cyHostRef}
                  className="liveCanvas"
                  aria-label="Interactive live evidence graph canvas. Select nodes or edges to inspect; use the accessible list view for keyboard navigation."
                />
                <div className="liveZoomBar" role="group" aria-label="Canvas controls">
                  <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => handleZoom(1 / 1.25)}>
                    <Minus />
                  </button>
                  <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => handleZoom(1.25)}>
                    <Plus />
                  </button>
                  <button type="button" aria-label="Fit graph" title="Fit graph" onClick={handleFit}>
                    <Maximize />
                  </button>
                  <button
                    type="button"
                    aria-label="Reset node positions"
                    title="Reset layout"
                    onClick={handleResetLayout}
                  >
                    <RotateCcw />
                  </button>
                </div>
                <div className="liveGraphHint">
                  Select a node or edge to inspect · Expand neighbors from the inspector
                  · Drag nodes to rearrange (layout only)
                </div>
                <div className="liveLegendWrap">
                  <button
                    type="button"
                    className="liveLegendToggle"
                    aria-expanded={legendOpen}
                    onClick={() => setLegendOpen((open) => !open)}
                  >
                    Legend {legendOpen ? <ChevronUp /> : <ChevronDown />}
                  </button>
                  {legendOpen && (
                    <div className="liveLegend">
                      <span><i className="liveSwatch liveSwatch-claim" />Claim</span>
                      <span><i className="liveSwatch liveSwatch-source" />Source</span>
                      <span><i className="liveSwatch liveSwatch-anchor" />Passage</span>
                      <span><i className="liveSwatch liveSwatch-obs" />Observation</span>
                      <span><i className="liveSwatch liveSwatch-analysis" />Analysis</span>
                      <span>Solid: accepted · Dashed: provisional/unverified/unavailable</span>
                      <span>Blue outline: shared observation · Orange outline: selected sentence path</span>
                      <span>
                        Labels: {["Supports", "Challenges", "Reports", "Uses", "Depends on", "Reuses"].join(" · ")}
                      </span>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div
                key="accessible-list"
                className="liveList"
                role="list"
                aria-label="Evidence nodes list"
              >
                {visibleListNodes.length === 0 && (
                  <p className="liveMuted">No nodes match the current filter.</p>
                )}
                {visibleListNodes.map((node) => {
                  const isSelected = selectedNodeId === node.id;
                  const neighbors = neighborCounts.get(node.id) ?? 0;
                  const isExpanded = expandedIds.has(node.id);
                  return (
                    <div
                      role="listitem"
                      key={node.id}
                      className={
                        isSelected ? "liveListItem liveListItem-selected" : "liveListItem"
                      }
                    >
                      <button
                        type="button"
                        className="liveListSelect"
                        onClick={() => handleSelectNodeById(node.id)}
                        aria-pressed={isSelected}
                      >
                        <span className="liveListBadges">
                          <span className="liveChip">{node.kind}</span>
                          <span className="liveChip">{node.badge}</span>
                          {node.shared && (
                            <span className="liveChip liveChip-shared">shared</span>
                          )}
                          {node.provisional && <span className="liveChip">provisional</span>}
                        </span>
                        <strong>{node.label}</strong>
                        <span className="liveMuted">{node.statement}</span>
                      </button>
                      {neighbors > 0 && (
                        <button
                          type="button"
                          onClick={() => toggleExpanded(node.id)}
                          aria-expanded={isExpanded}
                        >
                          {isExpanded ? "Collapse neighbors" : `Expand neighbors (${neighbors})`}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <aside className="liveInspector" aria-label="Source and element inspector">
            {!selectedNode && !selectedEdge && (
              <div className="liveInspectorEmpty">
                <h3>Source inspector</h3>
                <p className="liveMuted">
                  Click a graph node, edge, list item, or cited answer sentence to
                  inspect its verified excerpt, source locator, and relationship to the
                  selected claim.
                </p>
                {selectedSentence && (
                  <p className="liveMuted">
                    Selected sentence: “{selectedSentence.text}”
                  </p>
                )}
              </div>
            )}
            {selectedEdge && (
              <div className="liveInspectorBody">
                <div className="liveInspectorBadges">
                  <span className="liveChip">{formatRelationLabel(selectedEdge.relation)}</span>
                  <span className="liveChip">{selectedEdge.validationState}</span>
                  {selectedEdge.provisional && (
                    <span className="livePill livePill-warning">Provisional</span>
                  )}
                </div>
                <h3 className="liveInspectorTitle">{selectedEdge.label}</h3>
                <p>{selectedEdge.note}</p>
                {selectedEdge.anchorIds.length > 0 && (
                  <div className="liveRelationship">
                    <small>Supporting anchor(s)</small>
                    <ul>
                      {selectedEdge.anchorIds.map((anchorId) => (
                        <li key={anchorId}>
                          <button type="button" onClick={() => handleSelectNodeById(anchorId)}>
                            Inspect passage {anchorId}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="liveRelationship">
                  <small>Endpoints</small>
                  <ul>
                    <li>
                      <button type="button" onClick={() => handleSelectNodeById(selectedEdge.source)}>
                        From: {nodeMap.get(selectedEdge.source)?.label ?? selectedEdge.source}
                      </button>
                    </li>
                    <li>
                      <button type="button" onClick={() => handleSelectNodeById(selectedEdge.target)}>
                        To: {nodeMap.get(selectedEdge.target)?.label ?? selectedEdge.target}
                      </button>
                    </li>
                  </ul>
                </div>
              </div>
            )}
            {selectedNode && selectedAnchorIdForInspector && (
              <>
                <div className="liveInspectorHead">
                  <strong>Source inspector</strong>
                  <button
                    type="button"
                    aria-label="Close inspector"
                    onClick={() => {
                      live.selectAnchor(null);
                      setSelectedNodeId(null);
                    }}
                  >
                    <X />
                  </button>
                </div>
                <AnchorInspector
                  snapshot={snapshot}
                  anchorId={selectedAnchorIdForInspector}
                  live={live}
                />
              </>
            )}
            {selectedNode && !selectedAnchorIdForInspector && (
              <div className="liveInspectorBody">
                <div className="liveInspectorHead">
                  <div className="liveInspectorBadges">
                    <span className="liveChip">{selectedNode.kind}</span>
                    <span className="liveChip">{selectedNode.badge}</span>
                    {selectedNode.shared && (
                      <span className="liveChip liveChip-shared">shared observation</span>
                    )}
                    {selectedNode.requiresReanalysis && (
                      <span className="livePill livePill-warning">Requires reanalysis</span>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label="Close inspector"
                    onClick={() => {
                      setSelectedNodeId(null);
                      live.selectAnchor(null);
                    }}
                  >
                    <X />
                  </button>
                </div>
                <h3 className="liveInspectorTitle">{selectedNode.label}</h3>
                <p>{selectedNode.statement}</p>
                <p className="liveMuted">{selectedNode.reason}</p>
                {selectedNode.sourceUrl && (
                  <ExternalAnchor href={selectedNode.sourceUrl} className="liveSourceLink">
                    Open source URL <ArrowUpRight />
                  </ExternalAnchor>
                )}
                {(neighborCounts.get(selectedNode.id) ?? 0) > 0 && (
                  <div className="liveInspectorLinks">
                    <button
                      type="button"
                      onClick={() => toggleExpanded(selectedNode.id)}
                      aria-expanded={expandedIds.has(selectedNode.id)}
                    >
                      {expandedIds.has(selectedNode.id)
                        ? "Collapse neighboring evidence"
                        : `Expand neighboring evidence (${neighborCounts.get(selectedNode.id)})`}
                    </button>
                  </div>
                )}
                {selectedNodeIsClaim && claimState && (
                  <div className="liveRelationship">
                    <small>Evidence status (from backend baseline scenario)</small>
                    <p>
                      {claimStatusLabel(claimState)}
                      {claimState.requiresReanalysis ? " · Requires reanalysis" : ""} ·{" "}
                      {claimState.routeCount} compiled route(s), {claimState.brokenRouteCount} broken
                    </p>
                  </div>
                )}
                {selectedClaimsAnswer && (
                  <div className="liveRelationship">
                    <small>Selected answer sentence</small>
                    <p>“{selectedClaimsAnswer.text}”</p>
                  </div>
                )}
                <div className="liveRelationship">
                  <small>Connections</small>
                  <ul>
                    {model.edges
                      .filter(
                        (edge) =>
                          edge.source === selectedNode.id ||
                          edge.target === selectedNode.id,
                      )
                      .slice(0, 14)
                      .map((edge) => {
                        const outgoing = edge.source === selectedNode.id;
                        const peerId = outgoing ? edge.target : edge.source;
                        return (
                          <li key={edge.id}>
                            <button
                              type="button"
                              onClick={() => {
                                if (edgeMap.has(edge.id)) handleSelectEdgeById(edge.id);
                              }}
                            >
                              {outgoing ? "→" : "←"} {edge.label} ·{" "}
                              {nodeMap.get(peerId)?.shortLabel ?? peerId}
                            </button>
                          </li>
                        );
                      })}
                  </ul>
                </div>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
