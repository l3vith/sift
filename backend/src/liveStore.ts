import { EventEmitter } from "node:events";
import type { ResearchRunResult } from "./research.ts";
import type { LiveInvestigationBundle, LiveInvestigationSummary, LiveRunStatus } from "../../shared/live.ts";
import type { PlanApproval, ResearchPlan, RunEvent, RunInput, RunLimits } from "../../shared/types.ts";

export interface LiveRunState {
  id: string;
  result: ResearchRunResult | null;
  status: LiveRunStatus;
  startedAt: string;
  completedAt: string | null;
  events: RunEvent[];
  controller: AbortController;
  done: boolean;
  emitter: EventEmitter;
  input: RunInput;
  plan: ResearchPlan;
  approval: PlanApproval;
  limits: RunLimits;
}

export class LiveRunStore {
  private readonly runs = new Map<string, LiveRunState>();

  create(id: string, input: RunInput, plan: ResearchPlan, approval: PlanApproval, limits: RunLimits, startedAt = new Date().toISOString()): LiveRunState {
    const state: LiveRunState = {
      id, result: null, status: "queued", startedAt, completedAt: null,
      events: [], controller: new AbortController(), done: false, emitter: new EventEmitter(),
      input, plan, approval, limits,
    };
    this.runs.set(id, state);
    return state;
  }

  get(id: string): LiveRunState | null { return this.runs.get(id) ?? null; }

  emit(state: LiveRunState, event: RunEvent): void {
    if (state.events.some((item) => item.sequence === event.sequence)) return;
    state.events.push(event);
    state.events.sort((a, b) => a.sequence - b.sequence);
    state.emitter.emit("event", event);
  }

  finish(state: LiveRunState, result: ResearchRunResult | null, status: LiveRunStatus): void {
    state.result = result;
    state.status = status;
    state.completedAt = new Date().toISOString();
    state.done = true;
    state.emitter.emit("done");
  }

  summaries(): LiveInvestigationSummary[] {
    return [...this.runs.values()]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((run) => ({
        runId: run.id, status: run.status, startedAt: run.startedAt,
        completedAt: run.completedAt,
        question: run.input.text,
        title: run.result?.sources[0]?.title ?? run.input.text.slice(0, 100),
        live: !run.done,
        sourceCount: run.result?.sources.length ?? 0,
        eventCount: run.events.length,
        verifiedCitationCount: run.result?.verifiedCitations.length ?? 0,
      }));
  }
}

export function bundleLiveRun(state: LiveRunState): LiveInvestigationBundle {
  const result = state.result;
  return {
    runId: state.id,
    status: state.status,
    live: !state.done,
    ...(result ? {
      input: result.run.input,
      plan: result.plan,
      approval: result.approval,
      limits: result.run.limits,
      run: result.run,
      snapshot: result.snapshot ?? null,
      answer: result.answer,
      verifiedCitations: result.verifiedCitations,
      rejectedCitations: result.rejectedCitations,
      gaps: result.gaps,
      scores: result.scores,
      gate: result.gate,
      t05Gate: result.t05Gate ?? null,
      comparison: result.comparison ?? [],
      originMatches: result.originMatches ?? [],
      independentOrigins: result.independentOrigins ?? null,
      answerClauses: result.answerClauses ?? [],
      rejectedAnswerClauses: result.rejectedAnswerClauses ?? [],
      unknowns: result.unknowns ?? [],
      cuts: result.cuts ?? [],
      snapshotValid: result.snapshotValidation?.ok ?? false,
    } : {
      input: state.input,
      plan: state.plan,
      approval: state.approval,
      limits: state.limits,
      answer: null, verifiedCitations: [], rejectedCitations: [], gaps: [],
      comparison: [], answerClauses: [], rejectedAnswerClauses: [], unknowns: [], cuts: [], snapshotValid: false,
    }),
    events: state.events,
  };
}
