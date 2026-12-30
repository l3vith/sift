import { useState } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  Network,
  Pencil,
  Play,
  RotateCcw,
  Square,
  Workflow as Flow,
} from "lucide-react";
import type { ResearchPlan, RunLimits } from "../../shared/types.ts";
import type { LiveRunStatus } from "../../shared/live.ts";
import type { LiveInvestigationController } from "./useLiveInvestigation.ts";
import {
  approvalMatchesPlan,
  describeResearchEvent,
  formatElapsedMs,
  isRunningStatus,
} from "./liveProtocol.ts";
import { buildLiveInvestigationReceipt } from "./liveReplay.ts";
import "./live.css";

const LIMIT_FIELDS: ReadonlyArray<{
  key: keyof RunLimits;
  label: string;
  ceiling: number;
  help: string;
}> = [
  { key: "maxCitationHops", label: "Citation hops", ceiling: 4, help: "Follow-up reference depth" },
  { key: "maxDocuments", label: "Documents", ceiling: 16, help: "Maximum sources inspected" },
  { key: "maxSearchRequests", label: "Search requests", ceiling: 12, help: "Primary and challenge searches" },
  { key: "maxModelCalls", label: "Model calls", ceiling: 24, help: "Planner, extraction and verifier calls" },
  { key: "maxConcurrentFetches", label: "Concurrent fetches", ceiling: 4, help: "Parallel network fetches" },
  { key: "deadlineSeconds", label: "Deadline (s)", ceiling: 300, help: "Total wall-clock budget" },
];

function statusLabel(
  runStatus: LiveRunStatus | null,
  running: boolean,
  approvalValid: boolean,
): string {
  if (running) return "Researching";
  if (runStatus === "complete") return "Complete";
  if (runStatus === "partial") return "Partial result";
  if (runStatus === "canceled") return "Canceled";
  if (runStatus === "failed") return "Failed";
  return approvalValid ? "Approved" : "Awaiting approval";
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function planWorkflowSteps(plan: ResearchPlan) {
  return plan.workflow.nodes.map((node) => ({
    id: node.id,
    label: node.label,
    action: node.action,
  }));
}

export default function LiveResearch({
  live,
  onOpenEvidence,
  onOpenWorkflow,
}: {
  live: LiveInvestigationController;
  onOpenEvidence: () => void;
  onOpenWorkflow?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editScope, setEditScope] = useState("");
  const [editClauses, setEditClauses] = useState("");
  const [editTerms, setEditTerms] = useState("");
  const [editSettings, setEditSettings] = useState<ResearchPlan["settings"]>({
    setup: true,
    otherInstruments: true,
    earlyFilter: false,
  });
  const [editLimits, setEditLimits] = useState<RunLimits | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(true);

  const { plan, limits, approval, input } = live;
  const historical = Boolean(live.bundle && !live.bundle.live);
  const approved = !historical && approvalMatchesPlan(approval, plan);
  const running = live.running || isRunningStatus(live.runStatus);
  const hasRun = Boolean(live.runId);

  function beginEdit() {
    if (!plan || !limits) return;
    setEditScope(plan.scope);
    setEditClauses(plan.clauses.join("\n"));
    setEditTerms(plan.unresolvedTerms.join(", "));
    setEditSettings({ ...plan.settings });
    setEditLimits({ ...limits });
    setEditing(true);
  }

  async function saveEdit() {
    if (!editLimits) return;
    const clauses = editClauses
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const unresolvedTerms = editTerms
      .split(",")
      .map((term) => term.trim())
      .filter(Boolean);
    const ok = await live.revisePlan({
      scope: editScope,
      clauses,
      unresolvedTerms,
      settings: editSettings,
      limits: editLimits,
    });
    if (ok) setEditing(false);
  }

  const status = statusLabel(live.runStatus, running, approved);
  const latest = live.progress.latestEvent;
  const elapsed = live.progress.elapsedMs;
  const failures = live.progress.failures;
  const skipped = live.progress.skipped;
  const gaps = live.bundle?.gaps ?? [];
  const hasAnswer = live.sentences.length > 0 || Boolean(live.bundle?.answer);

  function exportInvestigation() {
    if (!live.bundle) return;
    const receipt = buildLiveInvestigationReceipt(live.bundle);
    downloadJson(
      `sift-investigation-${(live.runId ?? "run").replace(/[^a-zA-Z0-9_-]/g, "_")}.json`,
      receipt,
    );
  }

  return (
    <aside className="liveChat" data-mode={live.runId ? "live-run" : "live-idle"}>
      <div className="scroll">
        <div className="liveThread">
          <div className="liveHeader">
            <div className="liveBadges">
              <span className="liveBadge liveBadge-live">Live research</span>
              <span className="liveBadge liveBadge-muted">{live.liveBackend ? "Local backend · not sample data" : "Live backend unconfirmed"}</span>
            </div>
            <h1>Investigate a claim with verifiable evidence</h1>
            <p className="liveLead">
              Enter a fresh question, claim, or public source URL. Sift proposes a
              research plan and waits for your approval before any search or model
              call runs. Every result sentence links back to verified passages.
            </p>
          </div>

          <div className="liveComposer" role="form" aria-label="Start live research">
            <label className="liveField">
              <span>Research question or claim</span>
              <textarea
                value={live.question}
                onChange={(e) => live.setQuestion(e.target.value)}
                placeholder="e.g. Do two papers on this topic analyse the same underlying observation?"
                aria-label="Research question or claim"
                rows={3}
                maxLength={2000}
                disabled={live.busy || running}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    (e.ctrlKey || e.metaKey) &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    void live.propose();
                  }
                }}
              />
            </label>
            <label className="liveField">
              <span>Public source URL (optional)</span>
              <input
                type="url"
                value={live.url}
                onChange={(e) => live.setUrl(e.target.value)}
                placeholder="https://example.org/paper- or-video-link"
                aria-label="Public source URL"
                maxLength={2000}
                disabled={live.busy || running}
              />
            </label>
            <div className="liveActions">
              <button
                type="button"
                className="livePrimary"
                onClick={() => void live.propose()}
                disabled={live.busy || running || (!live.question.trim() && !live.url.trim())}
              >
                <ArrowUp />
                Propose research plan
              </button>
              <button
                type="button"
                onClick={() => {
                  setHistoryOpen((open) => !open);
                  if (!historyOpen) void live.loadHistory();
                }}
                aria-expanded={historyOpen}
              >
                <RotateCcw />
                Research history ({live.history.length})
              </button>
              {(plan || live.runId) && (
                <button
                  type="button"
                  className="liveSubtle"
                  onClick={() => {
                    setEditing(false);
                    live.resetAll();
                  }}
                  disabled={live.busy || running}
                >
                  New investigation
                </button>
              )}
            </div>
          </div>

          {live.error && (
            <div className="liveNotice liveNotice-error" role="alert">
              {live.error}
            </div>
          )}
          {live.notice && !live.error && (
            <div className="liveNotice" role="status">
              {live.notice}
            </div>
          )}
          {historical && (
            <div className="liveNotice" role="status">
              This saved plan is read-only. Propose a fresh plan, then review and approve it before starting another run.
            </div>
          )}

          {historyOpen && (
            <section className="liveHistory" aria-label="Saved investigations">
              <div className="liveSectionBar">
                <strong>Saved investigations</strong>
                <button
                  type="button"
                  onClick={() => void live.loadHistory()}
                  disabled={live.historyLoading}
                >
                  Refresh
                </button>
              </div>
              {live.historyLoading && <p className="liveMuted">Loading saved runs…</p>}
              {live.historyError && (
                <p className="liveNotice liveNotice-error" role="alert">
                  {live.historyError}
                </p>
              )}
              {!live.historyLoading &&
                !live.historyError &&
                live.history.length === 0 && (
                  <p className="liveMuted">
                    No saved investigations yet. Completed and partial live runs are
                    saved locally and will appear here.
                  </p>
                )}
              <ul className="liveHistoryList">
                {live.history.map((run) => (
                  <li key={run.runId}>
                    <div className="liveHistoryMeta">
                      <span className={`liveStatusDot liveStatus-${run.status}`} aria-hidden="true" />
                      <strong>{run.title || run.question || run.runId}</strong>
                    </div>
                    <span className="liveMuted">
                      {run.status}
                      {run.live ? " · running" : ""}
                      {run.verifiedCitationCount
                        ? ` · ${run.verifiedCitationCount} verified citation(s)`
                        : ""}
                      {run.startedAt ? ` · ${run.startedAt.replace("T", " ").slice(0, 19)}` : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => void live.openInvestigation(run.runId)}
                      disabled={live.busy}
                    >
                      Open saved investigation
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {plan && input && (
            <section className="livePlanCard" aria-label="Research plan">
              <div className="liveSectionBar">
                <span className="liveSectionTitle">
                  <Flow />
                  Research plan
                </span>
                <span
                  className={
                    approved
                      ? "livePlanStatus livePlanStatus-approved"
                      : "livePlanStatus"
                  }
                >
                  {status} · rev {plan.revision}
                </span>
              </div>

              <div className="livePlanQuestion">
                <small>Bound input</small>
                <p>{input.text}</p>
                {input.sourceUrl && (
                  <a
                    href={input.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="liveSourceLink"
                  >
                    {input.sourceUrl} <ArrowUpRight />
                  </a>
                )}
              </div>

              {editing ? (
                <div className="liveEditForm">
                  <label className="liveField">
                    <span>Research scope</span>
                    <textarea
                      value={editScope}
                      onChange={(e) => setEditScope(e.target.value)}
                      rows={3}
                      maxLength={1200}
                      aria-label="Research scope"
                    />
                  </label>
                  <label className="liveField">
                    <span>Clauses to assess (one per line)</span>
                    <textarea
                      value={editClauses}
                      onChange={(e) => setEditClauses(e.target.value)}
                      rows={3}
                      aria-label="Research clauses"
                    />
                  </label>
                  <label className="liveField">
                    <span>Unresolved terms (comma separated)</span>
                    <input
                      type="text"
                      value={editTerms}
                      onChange={(e) => setEditTerms(e.target.value)}
                      aria-label="Unresolved terms"
                    />
                  </label>
                  <fieldset className="liveSettings">
                    <legend>Plan settings</legend>
                    {(
                      [
                        ["setup", "Include filter/setup details"],
                        ["otherInstruments", "Include additional instruments"],
                        ["earlyFilter", "Filter early during comparison"],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key}>
                        <input
                          type="checkbox"
                          checked={editSettings[key]}
                          onChange={(e) =>
                            setEditSettings((prev) => ({
                              ...prev,
                              [key]: e.target.checked,
                            }))
                          }
                        />
                        {label}
                      </label>
                    ))}
                  </fieldset>
                  {editLimits && (
                    <div className="liveBudgetGrid">
                      {LIMIT_FIELDS.map((field) => (
                        <label key={field.key} className="liveBudgetField">
                          <span>{field.label}</span>
                          <input
                            type="number"
                            min={1}
                            max={field.ceiling}
                            value={editLimits[field.key]}
                            aria-label={`${field.label} budget`}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setEditLimits((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      [field.key]:
                                        Number.isFinite(val) ? val : prev[field.key],
                                    }
                                  : prev,
                              );
                            }}
                          />
                          <small>max {field.ceiling}</small>
                        </label>
                      ))}
                    </div>
                  )}
                  <p className="liveHint">
                    Saving scope, clause, setting, or budget changes creates a new
                    revision and invalidates any prior approval. Moving layout never
                    changes research scope.
                  </p>
                  <div className="liveActions">
                    <button
                      type="button"
                      className="livePrimary"
                      onClick={() => void saveEdit()}
                      disabled={live.busy}
                    >
                      <Check />
                      Save revision
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditing(false)}
                      disabled={live.busy}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="livePlanBlock">
                    <small>Scope</small>
                    <p>{plan.scope}</p>
                  </div>
                  <div className="livePlanGrid">
                    <div className="livePlanBlock">
                      <small>Clauses</small>
                      <ul className="liveClauseList">
                        {plan.clauses.map((clause) => (
                          <li key={clause}>{clause}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="livePlanBlock">
                      <small>Unresolved terms</small>
                      {plan.unresolvedTerms.length > 0 ? (
                        <div className="liveChips">
                          {plan.unresolvedTerms.map((term) => (
                            <span key={term} className="liveChip">
                              {term}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="liveMuted">None identified in the submitted input.</p>
                      )}
                    </div>
                  </div>

                  <div className="livePlanBlock">
                    <small>Research budget</small>
                    <div className="liveBudgetChips">
                      {LIMIT_FIELDS.map((field) => (
                        <span key={field.key} className="liveBudgetChip" title={field.help}>
                          <strong>{limits?.[field.key] ?? "—"}</strong>
                          {field.label}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="livePlanBlock">
                    <small>Workflow steps (method — separate from evidence graph)</small>
                    <ol className="liveWorkflowSteps">
                      {planWorkflowSteps(plan).map((step) => (
                        <li key={step.id}>
                          <span>{step.label}</span>
                          <code>{step.action}</code>
                        </li>
                      ))}
                    </ol>
                  </div>

                  <div className="liveApprovalRow">
                    <div>
                      <strong>Approval</strong>
                      <p className="liveMuted">
                        {approved
                          ? `Approved revision ${plan.revision} · digest ${plan.workflowDigest.slice(0, 23)}…`
                          : "No approval bound to this plan revision. Research never starts without explicit approval."}
                      </p>
                    </div>
                    <div className="liveActions">
                      <button
                        type="button"
                        onClick={beginEdit}
                        disabled={live.busy || running || historical}
                      >
                        <Pencil />
                        Edit plan
                      </button>
                      {live.approval && !historical && !approved && (
                        <span className="liveStaleBadge">Approval invalidated</span>
                      )}
                      {!running && !historical && (
                        <button
                          type="button"
                          className="livePrimary"
                          onClick={() => void live.approve()}
                          disabled={live.busy || approved}
                        >
                          <Check />
                          Approve plan
                        </button>
                      )}
                      {!running && !hasRun && (
                        <button
                          type="button"
                          className="livePrimary"
                          onClick={() => void live.start()}
                          disabled={live.busy || !approved}
                        >
                          <Play />
                          Start research
                        </button>
                      )}
                      {running && (
                        <button
                          type="button"
                          className="liveDanger"
                          onClick={() => void live.cancel()}
                          disabled={live.busy}
                        >
                          <Square />
                          Cancel research
                        </button>
                      )}
                      {live.bundle?.live && (live.runStatus === "failed" ||
                        live.runStatus === "canceled" ||
                        live.runStatus === "partial") &&
                        !running && (
                          <button
                            type="button"
                            onClick={() => void live.retry()}
                            disabled={live.busy}
                          >
                            <RotateCcw />
                            Retry (new approval)
                          </button>
                        )}
                      {onOpenWorkflow && (
                        <button type="button" onClick={onOpenWorkflow}>
                          <Flow />
                          View workflow
                        </button>
                      )}
                    </div>
                  </div>
                </>
              )}
            </section>
          )}

          {(hasRun || live.events.length > 0) && (
            <section className="liveProgress" aria-label="Live research progress">
              <div className="liveSectionBar">
                <button
                  type="button"
                  className="liveCollapseBtn"
                  aria-expanded={logOpen}
                  onClick={() => setLogOpen((open) => !open)}
                >
                  {logOpen ? <ChevronUp /> : <ChevronDown />}
                  Investigation log ({live.progress.eventCount} event
                  {live.progress.eventCount === 1 ? "" : "s"})
                </button>
                <span className={`livePlanStatus livePlanStatus-${live.runStatus ?? "running"}`}>
                  {running
                    ? "Running"
                    : live.runStatus
                      ? live.runStatus
                      : "Waiting"}
                  {elapsed !== null ? ` · ${formatElapsedMs(elapsed)}` : ""}
                </span>
              </div>

              <div className="liveProgressSummary" aria-live="polite">
                <div className="liveMetric">
                  <small>Current action</small>
                  <strong>{live.progress.latestAction || "Waiting for backend events"}</strong>
                  <span className="liveMuted">
                    {latest ? latest.safeSummary : "No events yet."}
                  </span>
                </div>
                <div className="liveMetric">
                  <small>Documents inspected</small>
                  <strong>{live.progress.counts.documentsInspected ?? "—"}</strong>
                  <span className="liveMuted">
                    Leads found: {live.progress.counts.leads ?? "—"}
                  </span>
                </div>
                <div className="liveMetric">
                  <small>Verified citations</small>
                  <strong>{live.progress.counts.verifiedCitations ?? "—"}</strong>
                  <span className="liveMuted">
                    Rejected: {live.progress.counts.rejectedCitations ?? "—"}
                  </span>
                </div>
                <div className="liveMetric">
                  <small>Remaining budget</small>
                  {live.progress.remaining ? (
                    <strong>
                      {live.progress.remaining.documents} docs ·{" "}
                      {live.progress.remaining.searchRequests} searches ·{" "}
                      {live.progress.remaining.modelCalls} calls ·{" "}
                      {live.progress.remaining.deadlineSeconds}s
                    </strong>
                  ) : (
                    <strong>—</strong>
                  )}
                  <span className="liveMuted">
                    {limits
                      ? `Budget: ${limits.maxDocuments} docs, ${limits.maxSearchRequests} searches, ${limits.maxModelCalls} calls, ${limits.deadlineSeconds}s`
                      : "Budget not available"}
                  </span>
                </div>
                <div className="liveMetric">
                  <small>Coverage gaps</small>
                  <strong>
                    {live.progress.counts.gaps ?? gaps.length}
                  </strong>
                  <span className="liveMuted">
                    Failures: {failures.length} · Skipped: {skipped.length}
                  </span>
                </div>
              </div>

              {live.streamError && (
                <div className="liveNotice liveNotice-error" role="alert">
                  {live.streamError}{" "}
                  {live.runId && (
                    <button type="button" onClick={live.reconnect}>
                      Reconnect
                    </button>
                  )}
                </div>
              )}

              {logOpen && (
                <div className="liveLog">
                  <ol className="liveEventList">
                    {live.events.map((event) => {
                      const described = describeResearchEvent(event);
                      return (
                        <li
                          key={event.sequence}
                          className={`liveEvent liveEvent-${event.status}`}
                        >
                          <span className="liveEventSeq">#{event.sequence}</span>
                          <div className="liveEventBody">
                            <div className="liveEventHead">
                              <strong>{described.headline}</strong>
                              <span className="liveEventStatus">
                                {described.statusLabel}
                              </span>
                              <span className="liveMuted">
                                {formatElapsedMs(event.metrics?.elapsedMs ?? event.elapsedMs)}
                              </span>
                            </div>
                            <p>{described.detail}</p>
                            {event.failureCode && (
                              <code className="liveCodeBadge">{event.failureCode}</code>
                            )}
                            {event.referencedRecords.length > 0 && (
                              <span className="liveMuted">
                                Records: {event.referencedRecords.map((r) => `${r.kind}:${r.id}`).join(", ")}
                              </span>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                  {live.events.length === 0 && (
                    <p className="liveMuted">
                      Waiting for the backend to emit the first research event…
                    </p>
                  )}

                  {failures.length > 0 && (
                    <div className="liveIssueList" aria-label="Failures and partial steps">
                      <strong>Failures and partial steps</strong>
                      <ul>
                        {failures.map((event) => (
                          <li key={`fail-${event.sequence}`}>
                            {describeResearchEvent(event).headline}: {event.safeSummary}
                            {event.failureCode ? ` (${event.failureCode})` : ""}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {skipped.length > 0 && (
                    <div className="liveIssueList" aria-label="Skipped steps">
                      <strong>Skipped steps and sources</strong>
                      <ul>
                        {skipped.map((event) => (
                          <li key={`skip-${event.sequence}`}>{event.safeSummary}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {gaps.length > 0 && (
                    <div className="liveIssueList" aria-label="Coverage gaps">
                      <strong>Coverage gaps</strong>
                      <ul>
                        {gaps.map((gap) => (
                          <li key={gap.id}>
                            [{gap.kind}] {gap.description}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {live.events.length > 0 &&
                    failures.length === 0 &&
                    skipped.length === 0 &&
                    gaps.length === 0 && (
                      <p className="liveMuted">No failures, skipped steps, or gaps reported.</p>
                    )}
                </div>
              )}
            </section>
          )}

          {hasAnswer && (
            <section className="liveAnswer" aria-label="Cited research answer">
              <div className="liveSectionBar">
                <span className="liveSectionTitle">Research answer</span>
                <span className="liveBadge liveBadge-live">
                  {live.bundle?.live ? "Live result" : "Saved investigation"}
                </span>
              </div>
              <p className="liveHint">
                {live.sentences.some((sentence) => sentence.anchorIds.length > 0)
                  ? "Select a cited sentence to inspect the passage and evidence path."
                  : "No verified citations are available. Review the coverage gaps before drawing a conclusion."}
              </p>
              <div className="liveAnswerSentences">
                {live.sentences.map((sentence) => (
                  <button
                    id={`live-answer-sentence-${sentence.index}`}
                    key={sentence.index}
                    type="button"
                    disabled={sentence.anchorIds.length === 0}
                    className={
                      live.selectedSentenceIndex === sentence.index
                        ? "liveAnswerSentence liveAnswerSentence-selected"
                        : "liveAnswerSentence"
                    }
                    onClick={() => live.selectSentence(sentence.index, true)}
                    aria-pressed={live.selectedSentenceIndex === sentence.index}
                  >
                    <span>{sentence.text}</span>
                    <span className="liveSentenceMeta">
                      {sentence.role} · {sentence.anchorIds.length} citation
                      {sentence.anchorIds.length === 1 ? "" : "s"}
                      {sentence.literalFallback ? " · literal fallback" : ""}
                    </span>
                  </button>
                ))}
              </div>
              {live.bundle?.answer && live.sentences.length === 0 && (
                <p>{live.bundle.answer}</p>
              )}
              {live.bundle &&
                live.bundle.rejectedAnswerClauses.length > 0 && (
                  <details className="liveRejected">
                    <summary>
                      Withheld clauses ({live.bundle.rejectedAnswerClauses.length})
                    </summary>
                    <ul>
                      {live.bundle.rejectedAnswerClauses.map((clause, index) => (
                        <li key={index}>
                          <strong>{clause.text}</strong> — {clause.reason}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              <div className="liveActions">
                <button type="button" onClick={onOpenEvidence}>
                  <Network />
                  Open evidence canvas
                </button>
                <button
                  type="button"
                  onClick={exportInvestigation}
                  disabled={!live.bundle}
                >
                  <Download />
                  Export investigation JSON
                </button>
              </div>
              {live.bundle && !live.bundle.snapshotValid && (
                <p className="liveNotice" role="status">
                  This run did not produce a validated investigation snapshot. The
                  evidence canvas is unavailable rather than substituting sample data.
                </p>
              )}
            </section>
          )}
        </div>
      </div>
    </aside>
  );
}
