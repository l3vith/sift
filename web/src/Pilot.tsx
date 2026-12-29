import {
  Component,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import {
  ArrowUp,
  ChartBar,
  Network,
  RotateCcw,
  Square,
  Table2,
} from "lucide-react";
import {
  BuiltinActionType,
  Renderer,
  type ActionEvent,
  type OpenUIError,
  type ParseResult,
} from "@openuidev/react-lang";
import {
  readCall,
  sample,
  answer,
  type Widget,
  type View,
} from "./pilotEvents";
import {
  OpenUITurnContext,
  SIFT_OPENUI_LIBRARY_PROMPT,
  siftOpenUILibrary,
} from "./openuiLibrary";
import {
  MAX_INPUT_CHARS,
  buildOpenUIHistory,
  formatOpenUIActionMessage,
  hasMarkdownFence,
  isAbortError,
  streamOpenUI,
  type OpenUITurnStatus,
  type PilotMode,
} from "./openuiProtocol";
import { receipt } from "./replay";
import type { Plan } from "./trace";
import "./pilot.css";

function Visual({
  plan,
  view,
  graph,
}: {
  plan: Plan;
  view: View;
  graph: () => void;
}) {
  const excluded =
    view === "Hide original paper"
      ? ["src:original"]
      : view === "Exclude shared transit"
        ? ["obs:miri-2722"]
        : [];
  const { scenario: b, evidence } = receipt(plan, excluded);
  const values = [
    ["Papers", b.documents],
    ["Analyses", b.usable],
    ["Distinct transits", b.observations],
  ] as const;
  const label = (id: string) =>
    evidence.find((n) => n.id === id)?.shortLabel.split("\n")[0];
  return (
    <figure className="pilotVisual">
      <figcaption>
        K2-18 b · Sample {excluded.length ? "simulation · " + view : "baseline"}
      </figcaption>
      {view === "Graph" ? (
        b.routes.map((r) => (
          <div key={r.claim}>
            {label(r.source)} <span>→</span> {label(r.observation)}
          </div>
        ))
      ) : (
        <table>
          <tbody>
            {values.map(([key, n]) => (
              <tr key={key}>
                <th scope="row">{key}</th>
                {view !== "Table" && (
                  <td>
                    <i
                      style={{
                        width:
                          (100 * n) / Math.max(1, ...values.map((v) => v[1])) +
                          "%",
                      }}
                    />
                  </td>
                )}
                <td>{n}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {excluded.length > 0 && (
        <small>
          {b.routes.map((r) => label(r.source) + " — " + r.state).join(" · ")}
        </small>
      )}
      <button type="button" onClick={graph}>
        Inspect evidence ↗
      </button>
    </figure>
  );
}

class OpenUIErrorBoundary extends Component<
  { fallback: ReactNode; resetKey: string; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error is surfaced through the inline fallback UI without crashing the chat pane.
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

type ToolTurn = {
  kind: "tool";
  mode: "agui" | "sample";
  input: string;
  widget: Widget;
  id: string;
  reply?: string;
};

type OpenUITurn = {
  kind: "openui";
  mode: "openui";
  id: string;
  /** Short user-facing label shown in the bubble. */
  promptLabel: string;
  /** Exact input sent to POST /api/pilot/openui (used for history & Retry). */
  input: string;
  response: string;
  status: OpenUITurnStatus;
  error?: string;
  reply?: string;
};

type Turn = ToolTurn | OpenUITurn;

function OpenUITurnView({
  turn,
  busy,
  isLatestOpenUI,
  onAction,
  onRetry,
  onGraph,
  onSwitchSample,
}: {
  turn: OpenUITurn;
  busy: boolean;
  isLatestOpenUI: boolean;
  onAction: (turnId: string, event: ActionEvent) => void;
  onRetry: (turnId: string) => void;
  onGraph: () => void;
  onSwitchSample: () => void;
}) {
  const [parseErrors, setParseErrors] = useState<OpenUIError[]>([]);
  const [hasRoot, setHasRoot] = useState(false);

  const streaming = turn.status === "streaming";
  const blockingErrors = parseErrors.filter((e) => e.severity !== "warning");
  const showParseProblem =
    !streaming &&
    turn.response.trim().length > 0 &&
    (blockingErrors.length > 0 || !hasRoot);
  const showError = turn.status === "error" || (turn.status === "done" && !hasRoot && !turn.response.trim());

  const handleParseResult = useCallback((result: ParseResult | null) => {
    setHasRoot(Boolean(result?.root));
  }, []);

  const handleAction = (event: ActionEvent) => {
    if (streaming || busy) return;
    if (event.type !== BuiltinActionType.ContinueConversation) return;
    onAction(turn.id, event);
  };

  const contextValue = {
    interactive:
      !busy && turn.status === "done" && !turn.reply && isLatestOpenUI,
    allowFollowUps: !busy && turn.status === "done",
    reply: turn.reply,
  };

  const fallback = (
    <div className="pilotOpenUIFallback" role="alert">
      <p>Could not render this generated interface safely.</p>
      <div className="pilotOpenUIFallbackActions">
        <button type="button" disabled={busy} onClick={() => onRetry(turn.id)}>
          <RotateCcw />
          Retry
        </button>
        <button type="button" disabled={busy} onClick={onSwitchSample}>
          Switch to Sample
        </button>
      </div>
    </div>
  );

  return (
    <div className="pilotOpenUI">
      {turn.promptLabel && <div className="prompt">{turn.promptLabel}</div>}

      <div className="pilotOpenUISurface">
        {turn.response ? (
          <OpenUITurnContext.Provider value={contextValue}>
            <OpenUIErrorBoundary
              resetKey={`${turn.id}:${turn.status}:${turn.response.length}`}
              fallback={fallback}
            >
              <Renderer
                response={turn.response}
                library={siftOpenUILibrary}
                isStreaming={streaming}
                onAction={handleAction}
                onError={setParseErrors}
                onParseResult={handleParseResult}
              />
            </OpenUIErrorBoundary>
          </OpenUITurnContext.Provider>
        ) : streaming ? (
          <p className="pilotOpenUIWaiting" aria-live="polite">
            <span className="pilotPulse" aria-hidden="true" />
            Generating interface…
          </p>
        ) : null}

        {showError && (
          <div className="pilotOpenUIFallback" role="alert">
            <p>{turn.error || "Codex could not generate a view."}</p>
            <div className="pilotOpenUIFallbackActions">
              <button
                type="button"
                disabled={busy}
                onClick={() => onRetry(turn.id)}
              >
                <RotateCcw />
                Retry
              </button>
              <button type="button" disabled={busy} onClick={onSwitchSample}>
                Switch to Sample
              </button>
            </div>
          </div>
        )}

        {showParseProblem && turn.status !== "error" && (
          <div className="pilotOpenUIWarn" role="status">
            <span>
              {hasMarkdownFence(turn.response)
                ? "Response included markdown fences instead of raw OpenUI Lang."
                : !hasRoot
                  ? "Output did not produce a valid OpenUI root layout."
                  : `${blockingErrors.length} syntax issue${blockingErrors.length === 1 ? "" : "s"} in generated view.`}
            </span>
            <div className="pilotOpenUIFallbackActions">
              <button
                type="button"
                disabled={busy}
                onClick={() => onRetry(turn.id)}
              >
                <RotateCcw />
                Retry
              </button>
            </div>
            <details className="pilotRaw">
              <summary>Inspect raw OpenUI output</summary>
              <pre>{turn.response}</pre>
            </details>
          </div>
        )}

        {turn.status === "stopped" && (
          <div className="pilotOpenUIWarn" role="status">
            <span>Generation stopped. Showing partial output.</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => onRetry(turn.id)}
            >
              <RotateCcw />
              Retry
            </button>
          </div>
        )}

        <footer className="pilotOpenUIMeta">
          <span>
            {streaming
              ? "Streaming OpenUI · unverified until linked to run evidence"
              : "Generated UI · unverified unless linked to run evidence"}
          </span>
          <button type="button" onClick={onGraph}>
            Inspect sample evidence ↗
          </button>
        </footer>
      </div>
    </div>
  );
}

const MODE_LABELS: Record<PilotMode, string> = {
  openui: "OpenUI",
  agui: "AG-UI",
  sample: "Sample",
};

export default function Pilot({
  children,
  plan,
  graph,
}: {
  children: ReactNode;
  plan: Plan;
  graph: () => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, write] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const turnsRef = useRef<Turn[]>([]);
  turnsRef.current = turns;

  const [mode, setMode] = useState<PilotMode>("openui");
  const [busy, wait] = useState(false);
  const [error, report] = useState("");

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const last = turns[turns.length - 1];
  const pendingTool =
    last?.kind === "tool" && last.widget.name === "ask" && last.mode === mode;

  const latestOpenUIId = [...turns]
    .reverse()
    .find((t): t is OpenUITurn => t.kind === "openui")?.id;

  const nextId = () => {
    seqRef.current += 1;
    return `pilot-${seqRef.current}`;
  };

  function scrollToBottom() {
    requestAnimationFrame(() =>
      end.current?.scrollIntoView({ block: "nearest" }),
    );
  }

  function stopGeneration() {
    abortRef.current?.abort();
  }

  async function runOpenUI({
    input,
    promptLabel,
    historySource,
    replaceTurnId,
    markReplyOnTurnId,
    replyLabel,
  }: {
    input: string;
    promptLabel: string;
    historySource: Turn[];
    replaceTurnId?: string;
    markReplyOnTurnId?: string;
    replyLabel?: string;
  }) {
    if (busy) return;
    const trimmed = input.trim().slice(0, MAX_INPUT_CHARS);
    if (!trimmed) return;

    const id = replaceTurnId ?? nextId();
    const historyTurns = historySource.map((t) =>
      t.kind === "openui"
        ? {
            mode: t.mode,
            input: t.input,
            response: t.response,
            reply: t.id === markReplyOnTurnId ? replyLabel : t.reply,
            status: t.status,
          }
        : {
            mode: t.mode,
            input: t.input,
          },
    );
    const history = buildOpenUIHistory(historyTurns);

    const newTurn: OpenUITurn = {
      kind: "openui",
      mode: "openui",
      id,
      promptLabel,
      input: trimmed,
      response: "",
      status: "streaming",
    };

    const controller = new AbortController();
    abortRef.current = controller;
    wait(true);
    report("");
    write("");

    setTurns((prev) => {
      const updated = prev.map((t) =>
        t.kind === "openui" && t.id === markReplyOnTurnId && replyLabel
          ? { ...t, reply: replyLabel }
          : t,
      );
      if (replaceTurnId) {
        return updated.map((t) => (t.id === replaceTurnId ? newTurn : t));
      }
      return [...updated, newTurn];
    });
    scrollToBottom();

    try {
      const accumulated = await streamOpenUI({
        input: trimmed,
        history,
        libraryPrompt: SIFT_OPENUI_LIBRARY_PROMPT,
        signal: controller.signal,
        onDelta: (_delta, total) => {
          setTurns((prev) =>
            prev.map((t) =>
              t.kind === "openui" && t.id === id
                ? { ...t, response: total }
                : t,
            ),
          );
          scrollToBottom();
        },
      });

      if (!accumulated.trim()) {
        setTurns((prev) =>
          prev.map((t) =>
            t.kind === "openui" && t.id === id
              ? {
                  ...t,
                  status: "error",
                  error: "Codex returned an empty OpenUI response.",
                }
              : t,
          ),
        );
        report("Empty OpenUI response. Retry or switch to Sample.");
      } else {
        setTurns((prev) =>
          prev.map((t) =>
            t.kind === "openui" && t.id === id
              ? { ...t, response: accumulated, status: "done", error: undefined }
              : t,
          ),
        );
      }
    } catch (err) {
      if (isAbortError(err)) {
        setTurns((prev) =>
          prev.map((t) =>
            t.kind === "openui" && t.id === id
              ? { ...t, status: "stopped" }
              : t,
          ),
        );
        report("Generation stopped.");
      } else {
        const message =
          err instanceof Error && err.message
            ? err.message
            : "Codex could not stream an OpenUI view.";
        setTurns((prev) =>
          prev.map((t) =>
            t.kind === "openui" && t.id === id
              ? { ...t, status: "error", error: message }
              : t,
          ),
        );
        report("Codex could not respond. Retry or switch to Sample.");
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      wait(false);
      scrollToBottom();
    }
  }

  async function runToolTurn(value: string, toolMode: "agui" | "sample") {
    if (busy) return;
    const input = value.trim();
    if (!input) return;
    const id = nextId();
    const isPending =
      last?.kind === "tool" && last.widget.name === "ask" && last.mode === toolMode;
    const result = isPending && last.kind === "tool" ? answer(last.id, input) : null;

    wait(true);
    report("");
    try {
      const context = turns
        .filter((t): t is ToolTurn => t.kind === "tool" && t.mode === "agui")
        .slice(-4)
        .map((t) => JSON.stringify(t).slice(0, 4000));
      const events =
        toolMode === "agui"
          ? await fetch("/api/pilot", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                input: result?.content ?? input,
                history: context,
              }),
              signal: AbortSignal.timeout(65000),
            }).then((r) => {
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              return r.json();
            })
          : null;
      const widget =
        toolMode === "agui"
          ? readCall(events)
          : sample(result ? String(result.content) : input, id);
      const callId = toolMode === "agui" ? events[0].toolCallId : id;

      setTurns((prev) => {
        const nextPrev =
          result && prev.length > 0 && prev[prev.length - 1].kind === "tool"
            ? [
                ...prev.slice(0, -1),
                { ...(prev[prev.length - 1] as ToolTurn), reply: input },
              ]
            : prev;
        return [
          ...nextPrev,
          {
            kind: "tool",
            mode: toolMode,
            id: callId,
            input: isPending ? "" : input,
            widget,
          },
        ];
      });
      write("");
    } catch {
      report("Codex could not respond. Retry or switch to Sample.");
    } finally {
      wait(false);
    }
    scrollToBottom();
  }

  function submit(value: string) {
    if (busy) return;
    if (mode === "openui") {
      const input = value.trim();
      if (!input) return;
      void runOpenUI({
        input,
        promptLabel: input,
        historySource: turnsRef.current,
      });
    } else {
      void runToolTurn(value, mode);
    }
  }

  function handleOpenUIAction(turnId: string, event: ActionEvent) {
    if (busy) return;
    const formatted = formatOpenUIActionMessage(event);
    if (!formatted) return;
    void runOpenUI({
      input: formatted.input,
      promptLabel: formatted.label,
      historySource: turnsRef.current,
      markReplyOnTurnId: turnId,
      replyLabel: formatted.label,
    });
  }

  function handleRetry(turnId: string) {
    if (busy) return;
    const index = turnsRef.current.findIndex(
      (t): t is OpenUITurn => t.kind === "openui" && t.id === turnId,
    );
    if (index === -1) return;
    const target = turnsRef.current[index] as OpenUITurn;
    void runOpenUI({
      input: target.input,
      promptLabel: target.promptLabel,
      historySource: turnsRef.current.slice(0, index),
      replaceTurnId: turnId,
    });
  }

  function handleQuickAction(kind: "visualize" | "graph" | "table") {
    if (busy) return;
    if (mode === "openui") {
      const prompts = {
        visualize:
          "Visualize an overview of the K2-18 b evidence layers with key metrics, a bar chart, and a short caution noting unverified illustrative figures.",
        graph:
          "Compare the two K2-18 b analyses side by side showing how they share the same underlying observation, with a follow-up choice.",
        table:
          "Show a concise comparison table of papers, analytical routes, distinct observations, and explicit gaps, noting what is illustrative.",
      };
      submit(prompts[kind]);
      return;
    }
    const labels = {
      visualize: "Visualize evidence",
      graph: "Graph",
      table: "Table",
    };
    submit(labels[kind]);
  }

  const statusCopy = busy
    ? mode === "openui"
      ? "Streaming OpenUI view from Codex…"
      : "Codex is choosing a view…"
    : error ||
      (mode === "openui"
        ? "Codex OpenUI · sends prompt, recent OpenUI turns & schema"
        : mode === "agui"
          ? "Codex AG-UI · evidence tool calls · Sample evidence"
          : "Local sample · No model");

  return (
    <aside>
      <div className="scroll">
        <div className="thread">
          {children}
          <div aria-live="polite">
            {turns.map((turn) =>
              turn.kind === "openui" ? (
                <div className="pilotTurn" key={turn.id}>
                  <OpenUITurnView
                    turn={turn}
                    busy={busy}
                    isLatestOpenUI={turn.id === latestOpenUIId}
                    onAction={handleOpenUIAction}
                    onRetry={handleRetry}
                    onGraph={graph}
                    onSwitchSample={() => {
                      setMode("sample");
                      report("");
                    }}
                  />
                </div>
              ) : (
                <div className="pilotTurn" key={turn.id}>
                  {turn.input && <div className="prompt">{turn.input}</div>}
                  {turn.widget.name === "ask" ? (
                    <>
                      {turn.widget.question}
                      {turn.reply ? (
                        <div className="prompt">{turn.reply}</div>
                      ) : last?.id !== turn.id || turn.mode !== mode ? (
                        <small> · Unanswered</small>
                      ) : (
                        <div className="pilotOptions">
                          {turn.widget.options.map((o) => (
                            <button
                              type="button"
                              disabled={busy}
                              key={o}
                              onClick={() => submit(o)}
                            >
                              {o}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  ) : (
                    <Visual plan={plan} view={turn.widget.view} graph={graph} />
                  )}
                </div>
              ),
            )}
          </div>
          <div ref={end} />
        </div>
      </div>
      <div className="composer">
        <small role="status">{statusCopy}</small>
        <textarea
          disabled={busy}
          maxLength={MAX_INPUT_CHARS}
          placeholder={
            pendingTool
              ? "Choose an option or type your preference…"
              : mode === "openui"
                ? "Ask for a comparison, chart, timeline, table, or checklist…"
                : "Try “chart the evidence” or “what if…”"
          }
          aria-label="Draft follow-up"
          value={draft}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              submit(draft);
            }
          }}
        />
        <div className="pilotComposerBar">
          <button
            type="button"
            onClick={() => handleQuickAction("visualize")}
            disabled={pendingTool || busy}
          >
            <ChartBar />
            Visualize
          </button>
          <div className="pilotModes" role="group" aria-label="Pilot mode">
            {(["openui", "agui", "sample"] as const).map((m) => (
              <button
                key={m}
                type="button"
                disabled={busy}
                aria-pressed={mode === m}
                onClick={() => {
                  setMode(m);
                  report("");
                }}
                title={
                  m === "openui"
                    ? "Live OpenUI generative interface via Codex"
                    : m === "agui"
                      ? "AG-UI evidence tools via Codex"
                      : "Offline deterministic sample mode"
                }
              >
                {MODE_LABELS[m]}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleQuickAction("graph")}
            aria-label="Graph"
            title="Compare dependencies"
          >
            <Network />
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleQuickAction("table")}
            aria-label="Table"
            title="Show table"
          >
            <Table2 />
          </button>
          {busy && mode === "openui" ? (
            <button
              type="button"
              className="send stop"
              onClick={stopGeneration}
              aria-label="Stop generation"
              title="Stop generation"
            >
              <Square />
            </button>
          ) : (
            <button
              type="button"
              className="send"
              disabled={busy || !draft.trim()}
              onClick={() => submit(draft)}
              aria-label="Send"
            >
              <ArrowUp />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
