import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PlanApproval,
  ResearchPlan,
  RunInput,
  RunLimits,
  RunStatus,
} from "../../shared/types.ts";
import type {
  AnchorInspection,
  LiveInvestigationBundle,
  LiveInvestigationSummary,
  LiveRunStatus,
  LiveRunEvent,
} from "../../shared/live.ts";
import {
  LiveApiError,
  approvalMatchesPlan,
  approveResearchPlan,
  cancelResearchRun,
  extractAnswerSentences,
  getAnchorInspection,
  getResearchInvestigation,
  isRunningStatus,
  listResearchRuns,
  mergeRunEvents,
  proposeResearch,
  reviseResearchPlan,
  startStreamingResearch,
  streamRunEvents,
  summarizeResearchProgress,
  type AnswerSentence,
  type ProgressSummary,
} from "./liveProtocol.ts";

export type PlanEditInput = {
  scope?: string;
  clauses?: string[];
  unresolvedTerms?: string[];
  settings?: Partial<ResearchPlan["settings"]>;
  limits?: Partial<RunLimits>;
};

export interface AnchorContextState {
  status: "idle" | "loading" | "loaded" | "unavailable" | "error";
  remote: AnchorInspection | null;
  error: string | null;
}

function errorMessage(err: unknown): string {
  if (err instanceof LiveApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "Unexpected research error.";
}

function initialClaimId(bundle: LiveInvestigationBundle | null): string | null {
  if (!bundle) return null;
  const claimIds = new Set((bundle.snapshot?.claims ?? []).map((c) => c.id));
  for (const clause of bundle.answerClauses) {
    if (clause.claimId && claimIds.has(clause.claimId)) return clause.claimId;
  }
  return bundle.snapshot?.claims[0]?.id ?? null;
}

export default function useLiveInvestigation(options: {
  active: boolean;
  onOpenEvidence?: () => void;
}) {
  const { onOpenEvidence } = options;

  const [question, setQuestion] = useState("");
  const [url, setUrl] = useState("");
  const [input, setInput] = useState<RunInput | null>(null);
  const [plan, setPlan] = useState<ResearchPlan | null>(null);
  const [limits, setLimits] = useState<RunLimits | null>(null);
  const [approval, setApproval] = useState<PlanApproval | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<LiveRunStatus | null>(null);
  const [events, setEvents] = useState<LiveRunEvent[]>([]);
  const [bundle, setBundle] = useState<LiveInvestigationBundle | null>(null);
  const [busy, setBusy] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<LiveInvestigationSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [liveBackend, setLiveBackend] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(null);
  const [selectedAnchorId, setSelectedAnchorId] = useState<string | null>(null);
  const [selectedSentenceIndex, setSelectedSentenceIndex] = useState<number | null>(null);
  const [anchorStates, setAnchorStates] = useState<Record<string, AnchorContextState>>({});

  const streamAbortRef = useRef<AbortController | null>(null);
  const anchorRequestRef = useRef(0);
  const activeRunRef = useRef<string | null>(null);
  const viewRequestRef = useRef(0);
  const historyRequestRef = useRef(0);

  const stopStream = useCallback(() => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setStreaming(false);
  }, []);

  const refreshInvestigation = useCallback(async (targetRunId: string) => {
    if (activeRunRef.current !== targetRunId) return null;
    try {
      const res = await getResearchInvestigation(targetRunId);
      if (activeRunRef.current !== targetRunId) return null;
      const inv = res.investigation;
      setBundle(inv);
      setEvents((prev) => mergeRunEvents(prev, inv.events));
      setRunStatus(inv.status);
      if (inv.plan) setPlan(inv.plan);
      if (inv.limits) setLimits(inv.limits);
      if (inv.approval) setApproval(inv.approval);
      if (inv.input) setInput(inv.input);
      setSelectedClaimId((prev) => {
        if (prev && inv.snapshot?.claims.some((c) => c.id === prev)) return prev;
        return initialClaimId(inv);
      });
      return inv;
    } catch {
      return null;
    }
  }, []);

  const attachStream = useCallback(
    (targetRunId: string, afterSequence: number) => {
      streamAbortRef.current?.abort();
      const controller = new AbortController();
      streamAbortRef.current = controller;
      setStreaming(true);
      setStreamError(null);
      void streamRunEvents({
        runId: targetRunId,
        afterSequence,
        signal: controller.signal,
        onEvent: (event) => {
          if (activeRunRef.current !== targetRunId || streamAbortRef.current !== controller) return;
          setEvents((prev) => mergeRunEvents(prev, [event]));
          setRunStatus((prev) =>
            prev === null || isRunningStatus(prev) ? "running" : prev,
          );
        },
        onDone: (payload) => {
          if (activeRunRef.current !== targetRunId || streamAbortRef.current !== controller) return;
          setStreaming(false);
          const endedStatus = payload.status;
          setRunStatus((prev) => {
            if (
              endedStatus === "complete" ||
              endedStatus === "partial" ||
              endedStatus === "canceled" ||
              endedStatus === "failed" ||
              endedStatus === "investigating" ||
              endedStatus === "verifying" ||
              endedStatus === "queued" ||
              endedStatus === "drafting" ||
              endedStatus === "awaiting_approval"
            ) {
              return endedStatus as RunStatus;
            }
            return prev ?? "partial";
          });
          void refreshInvestigation(targetRunId);
        },
        onError: (err) => {
          if (activeRunRef.current !== targetRunId || streamAbortRef.current !== controller) return;
          setStreaming(false);
          setStreamError(
            `${err.message} You can reconnect to continue observing this investigation.`,
          );
        },
      });
    },
    [refreshInvestigation],
  );

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
    };
  }, []);

  const loadHistory = useCallback(async () => {
    const requestId = ++historyRequestRef.current;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await listResearchRuns();
      if (historyRequestRef.current !== requestId) return;
      setLiveBackend(res.executionMode === "live");
      if (res.executionMode !== "live") {
        setHistory([]);
        throw new Error("Live history unavailable. Start the current Sift backend instead of a test server.");
      }
      setHistory(res.runs);
    } catch (err) {
      if (historyRequestRef.current === requestId) setHistoryError(errorMessage(err));
    } finally {
      if (historyRequestRef.current === requestId) setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (options.active) void loadHistory();
  }, [loadHistory, options.active]);

  const clearRunView = useCallback(() => {
    viewRequestRef.current += 1;
    activeRunRef.current = null;
    stopStream();
    setRunId(null);
    setRunStatus(null);
    setEvents([]);
    setBundle(null);
    setSelectedAnchorId(null);
    setSelectedSentenceIndex(null);
    setSelectedClaimId(null);
    setAnchorStates({});
    setStreamError(null);
  }, [stopStream]);

  const resetAll = useCallback(() => {
    clearRunView();
    setInput(null);
    setPlan(null);
    setLimits(null);
    setApproval(null);
    setBusy(false);
    setError(null);
    setNotice(null);
    setQuestion("");
    setUrl("");
  }, [clearRunView]);

  const propose = useCallback(async () => {
    const q = question.trim();
    const u = url.trim();
    if (!q && !u) {
      setError("Enter a research question, claim, or public URL.");
      return;
    }
    setBusy(true);
    let requestId = ++viewRequestRef.current;
    setError(null);
    setNotice(null);
    try {
      const res = await proposeResearch({
        ...(q ? { question: q } : {}),
        ...(u ? { url: u } : {}),
      });
      if (viewRequestRef.current !== requestId) return;
      setLiveBackend(res.executionMode === "live");
      if (res.executionMode !== "live") {
        throw new Error("This server cannot confirm live execution. Start the current Sift backend to continue.");
      }
      clearRunView();
      requestId = ++viewRequestRef.current;
      setInput(res.input);
      setPlan(res.plan);
      setLimits(res.limits);
      setApproval(null);
      setQuestion(res.input.text);
      setUrl(res.input.sourceUrl ?? "");
      setNotice(
        "Plan proposed. Review the scope and budget, edit if needed, and approve before research starts.",
      );
    } catch (err) {
      if (viewRequestRef.current === requestId) setError(errorMessage(err));
    } finally {
      if (viewRequestRef.current === requestId) setBusy(false);
    }
  }, [question, url, clearRunView]);

  const revisePlan = useCallback(
    async (edits: PlanEditInput): Promise<boolean> => {
      if (!plan) return false;
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const res = await reviseResearchPlan(plan.id, {
          planRevision: plan.revision,
          workflowDigest: plan.workflowDigest,
          ...edits,
        });
        const changed =
          res.plan.workflowDigest !== plan.workflowDigest ||
          res.invalidatedApprovals > 0;
        setPlan(res.plan);
        setLimits(res.limits);
        if (changed) {
          setApproval(null);
          clearRunView();
          setNotice(
            "Plan revised with a new revision and workflow digest. Prior approval is invalidated; review and approve the new plan.",
          );
        } else {
          setNotice("No executable plan changes. Current approval remains valid.");
        }
        return true;
      } catch (err) {
        setError(errorMessage(err));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [plan, clearRunView],
  );

  const approve = useCallback(async (): Promise<PlanApproval | null> => {
    if (!plan) return null;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await approveResearchPlan({
        planId: plan.id,
        planRevision: plan.revision,
        workflowDigest: plan.workflowDigest,
      });
      setApproval(res.approval);
      setNotice(
        `Plan approved (revision ${plan.revision}, digest ${plan.workflowDigest.slice(0, 19)}…). Start research when ready.`,
      );
      return res.approval;
    } catch (err) {
      setApproval(null);
      setError(errorMessage(err));
      return null;
    } finally {
      setBusy(false);
    }
  }, [plan]);

  const startWithApproval = useCallback(
    async (activePlan: ResearchPlan, activeInput: RunInput, activeApproval: PlanApproval) => {
      const requestId = ++viewRequestRef.current;
      activeRunRef.current = null;
      setBusy(true);
      setError(null);
      setStreamError(null);
      setNotice(null);
      stopStream();
      setBundle(null);
      setEvents([]);
      setRunId(null);
      setRunStatus("running");
      setSelectedAnchorId(null);
      setSelectedSentenceIndex(null);
      setSelectedClaimId(null);
      setAnchorStates({});
      try {
        const res = await startStreamingResearch({
          input: activeInput,
          plan: activePlan,
          approval: activeApproval,
          mode: "agent",
        });
        if (viewRequestRef.current !== requestId) return;
        activeRunRef.current = res.runId;
        setRunId(res.runId);
        setLimits(res.limits);
        setRunStatus("running");
        attachStream(res.runId, 0);
      } catch (err) {
        if (viewRequestRef.current === requestId) {
          setRunStatus(null);
          setError(errorMessage(err));
        }
      } finally {
        if (viewRequestRef.current === requestId) setBusy(false);
      }
    },
    [attachStream, stopStream],
  );

  const start = useCallback(async () => {
    if (!plan || !input) return;
    if (!approvalMatchesPlan(approval, plan)) {
      setError("Approve the current plan revision before starting research.");
      return;
    }
    await startWithApproval(plan, input, approval!);
  }, [plan, input, approval, startWithApproval]);

  const retry = useCallback(async () => {
    if (!plan || !input) return;
    setBusy(true);
    setError(null);
    try {
      const res = await approveResearchPlan({
        planId: plan.id,
        planRevision: plan.revision,
        workflowDigest: plan.workflowDigest,
      });
      setApproval(res.approval);
      setBusy(false);
      await startWithApproval(plan, input, res.approval);
    } catch (err) {
      setApproval(null);
      setError(errorMessage(err));
      setBusy(false);
    }
  }, [plan, input, startWithApproval]);

  const cancel = useCallback(async () => {
    if (!runId) return;
    const targetRunId = runId;
    setError(null);
    try {
      const res = await cancelResearchRun(targetRunId);
      if (activeRunRef.current !== targetRunId) return;
      setNotice(
        res.canceled
          ? "Cancellation requested. Waiting for the backend to stop and retain partial findings."
          : `Run is already ${res.status}.`,
      );
    } catch (err) {
      if (activeRunRef.current === targetRunId) setError(errorMessage(err));
    }
  }, [runId]);

  const reconnect = useCallback(() => {
    if (!runId) return;
    const lastSequence = events.reduce(
      (max, event) => Math.max(max, event.sequence),
      0,
    );
    attachStream(runId, lastSequence);
  }, [runId, events, attachStream]);

  const openInvestigation = useCallback(
    async (targetRunId: string) => {
      const requestId = ++viewRequestRef.current;
      const previousRunId = activeRunRef.current;
      activeRunRef.current = null;
      setBusy(true);
      setError(null);
      setStreamError(null);
      setNotice(null);
      stopStream();
      setAnchorStates({});
      setSelectedAnchorId(null);
      setSelectedSentenceIndex(null);
      try {
        const res = await getResearchInvestigation(targetRunId);
        if (viewRequestRef.current !== requestId) return;
        const inv = res.investigation;
        activeRunRef.current = inv.runId;
        setBundle(inv);
        setRunId(inv.runId);
        setRunStatus(inv.status);
        setEvents(inv.events);
        setPlan(inv.plan);
        setLimits(inv.limits);
        setApproval(inv.approval);
        setInput(inv.input);
        setQuestion(inv.input?.text ?? inv.run?.input?.text ?? "");
        setUrl(inv.input?.sourceUrl ?? "");
        setSelectedClaimId(initialClaimId(inv));
        if (inv.live && isRunningStatus(inv.status)) {
          const lastSequence = inv.events.reduce(
            (max, event) => Math.max(max, event.sequence),
            0,
          );
          attachStream(inv.runId, lastSequence);
        }
        setNotice(
          inv.live
            ? "Reopened live investigation."
            : "Opened saved investigation snapshot.",
        );
      } catch (err) {
        if (viewRequestRef.current === requestId) {
          activeRunRef.current = previousRunId;
          setError(errorMessage(err));
        }
      } finally {
        if (viewRequestRef.current === requestId) setBusy(false);
      }
    },
    [attachStream, stopStream],
  );

  const selectClaim = useCallback((claimId: string) => {
    setSelectedClaimId(claimId);
    setSelectedSentenceIndex(null);
    setSelectedAnchorId(null);
    setAnchorStates({});
  }, []);

  const loadAnchorContext = useCallback(
    async (targetRunId: string, anchorId: string) => {
      const key = `${targetRunId}:${anchorId}`;
      const requestId = anchorRequestRef.current + 1;
      anchorRequestRef.current = requestId;
      setAnchorStates((prev) => ({
        ...prev,
        [key]: { status: "loading", remote: prev[key]?.remote ?? null, error: null },
      }));
      try {
        const res = await getAnchorInspection(targetRunId, anchorId);
        if (anchorRequestRef.current !== requestId || activeRunRef.current !== targetRunId) return;
        setAnchorStates((prev) => ({
          ...prev,
          [key]: { status: "loaded", remote: res.inspection, error: null },
        }));
      } catch (err) {
        if (anchorRequestRef.current !== requestId || activeRunRef.current !== targetRunId) return;
        const isMissing =
          err instanceof LiveApiError && (err.status === 404 || err.status === 409);
        setAnchorStates((prev) => ({
          ...prev,
          [key]: {
            status: isMissing ? "unavailable" : "error",
            remote: null,
            error: errorMessage(err),
          },
        }));
      }
    },
    [],
  );

  const selectAnchor = useCallback(
    (anchorId: string | null) => {
      setSelectedAnchorId(anchorId);
      if (!anchorId) return;
      if (runId) {
        const key = `${runId}:${anchorId}`;
        const existing = anchorStates[key];
        if (existing && existing.status === "loaded") return;
        void loadAnchorContext(runId, anchorId);
      }
    },
    [runId, anchorStates, loadAnchorContext],
  );

  const selectSentence = useCallback(
    (index: number, navigate = true) => {
      const sentences = extractAnswerSentences(bundle);
      const sentence = sentences[index];
      setSelectedSentenceIndex(index);
      if (!sentence) return;
      if (
        sentence.claimId &&
        bundle?.snapshot?.claims.some((c) => c.id === sentence.claimId)
      ) {
        setSelectedClaimId(sentence.claimId);
      }
      const anchorId = sentence.anchorIds[0] ?? null;
      if (anchorId) {
        selectAnchor(anchorId);
      }
      if (navigate) {
        onOpenEvidence?.();
      }
    },
    [bundle, selectAnchor, onOpenEvidence],
  );

  const progress: ProgressSummary = summarizeResearchProgress(events, limits);
  const sentences: AnswerSentence[] = extractAnswerSentences(bundle);
  const running =
    streaming ||
    isRunningStatus(runStatus) ||
    runStatus === "running";

  const selectedAnchorState: AnchorContextState =
    runId && selectedAnchorId
      ? anchorStates[`${runId}:${selectedAnchorId}`] ?? {
          status: "idle",
          remote: null,
          error: null,
        }
      : { status: "idle", remote: null, error: null };

  return {
    liveBackend,
    question,
    setQuestion,
    url,
    setUrl,
    input,
    plan,
    limits,
    approval,
    runId,
    runStatus,
    events,
    bundle,
    busy,
    streaming,
    running,
    error,
    streamError,
    notice,
    history,
    historyLoading,
    historyError,
    progress,
    sentences,
    selectedClaimId,
    selectedAnchorId,
    selectedSentenceIndex,
    selectedAnchorState,
    selectClaim,
    selectAnchor,
    selectSentence,
    propose,
    revisePlan,
    approve,
    start,
    retry,
    cancel,
    reconnect,
    loadHistory,
    openInvestigation,
    resetAll,
    clearRunView,
  };
}

export type LiveInvestigationController = ReturnType<typeof useLiveInvestigation>;
