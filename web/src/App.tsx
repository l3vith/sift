import Pilot from "./Pilot";
import { useState } from "react";
import {
  ChevronsUpDown,
  ChevronRight,
  RotateCcw,
  Network,
  Workflow as Flow,
  Columns2,
  Check,
  ArrowUpRight,
  Pencil,
  PanelRightClose,
  Play,
  GitFork,
  BookMarked,
} from "lucide-react";
import "@fontsource-variable/inter/index.css";
import "@xyflow/react/dist/style.css";
import Workspace, { reset, show, split } from "./Workspace";
import type { DockviewApi } from "dockview-react";
import { Methods, operations } from "./Methods";
import Knowledge from "./Knowledge";
import "./App.css";
import Evidence, { Source } from "./Evidence";
import Workflow, { icons, colors } from "./Workflow";
import { steps, trace, type Plan } from "./trace";
import LiveResearch from "./LiveResearch";
import LiveEvidence from "./LiveEvidence";
import LiveCompare from "./LiveCompare";
import LiveWorkflow from "./LiveWorkflow";
import useLiveInvestigation from "./useLiveInvestigation";
import "./live.css";

function Mark() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <path
          key={i}
          stroke="currentColor"
          strokeWidth="2.6"
          d="M12 1v7"
          transform={"rotate(" + i * 40 + " 12 12)"}
        />
      ))}
    </svg>
  );
}
const question =
  "Do the studies on K2-18 b independently confirm signs of life?";
const allSteps = [...steps, ...operations];
function Citation({ source }: { source: number }) {
  return source === 0 ? (
    <Source id="2504.12267" page={3}>
      Original study
    </Source>
  ) : (
    <Source id="2505.13407" page={2}>
      Reanalysis
    </Source>
  );
}
export default function App() {
  const [dock, ready] = useState<DockviewApi>();
  const [appMode, setAppMode] = useState<"live" | "sample">("sample");
  const live = useLiveInvestigation({
    active: appMode === "live",
    onOpenEvidence: () => {
      if (dock) show(dock, "knowledge");
    },
  });
  const graph = () => show(dock, "knowledge");
  const [plan, setPlan] = useState<Plan>({
    setup: false,
    other: true,
    earlyFilter: false,
  });
  const [last, setLast] = useState<Plan | null>(null);
  const [approved, approve] = useState(false);
  const [focusFact, focus] = useState<string | null>(null);
  const [edit, editing] = useState(false);
  const [expanded, expand] = useState(false);
  const [active, select] = useState(2);

  const [filter, filterBy] = useState("All");
  const records = trace(plan);
  const labels = records.map((rows, i) =>
    approved
      ? rows.length + " in · " + rows.filter((r) => r.kept).length + " kept"
      : i < 2
        ? "Read methods"
        : i === 2
          ? "Check overlap"
          : "Summarize",
  );
  const rows = records[active] ?? [];
  const trail = focusFact
    ? records.flatMap((entries, i) =>
        entries.some((f) => f.id === focusFact) ? [i] : [],
      )
    : [];
  const focused = rows.find((f) => f.id === focusFact);
  function inspect(i: number) {
    select(i);
    focus(null);
    filterBy("All");

    document.querySelector(".details")?.scrollTo(0, 0);
  }
  function open(i: number) {
    expand(false);
    inspect(i);
    show(dock, "workflow");
  }
  function changePlan() {
    editing(true);
    approve(false);
    inspect(2);
    requestAnimationFrame(() =>
      document
        .querySelector(
          dock?.activePanel?.id === "chat"
            ? ".plan .settings"
            : ".details .settings",
        )
        ?.scrollIntoView({ block: "nearest" }),
    );
  }
  function path(id: string) {
    return (
      <div className="route">
        {records.map((list, i) => {
          const entry = list.find((f) => f.id === id);
          return (
            entry && (
              <button
                key={i}
                aria-current={i === active ? "step" : undefined}
                onClick={() => {
                  inspect(i);
                  focus(id);
                }}
              >
                {steps[i].title} · {entry.kept ? "Kept" : "Dropped"}
              </button>
            )
          );
        })}
      </div>
    );
  }
  function confirm() {
    setLast(plan);
    approve(true);
    editing(false);
    inspect(2);
  }
  const settings = (
    <div className="settings">
      <strong>When should Sift filter details?</strong>
      <select
        aria-label="Filter stage"
        value={plan.earlyFilter ? "compare" : "brief"}
        onChange={(e) =>
          setPlan({ ...plan, earlyFilter: e.target.value === "compare" })
        }
      >
        <option value="brief">While writing the brief</option>
        <option value="compare">While comparing methods</option>
      </select>
      <strong>Keep these details</strong>
      {(
        [
          ["other", "Include additional instruments"],
          ["setup", "Include filter setup"],
        ] as const
      ).map(([k, label]) => (
        <label key={k}>
          <input
            type="checkbox"
            checked={plan[k]}
            onChange={(e) => setPlan({ ...plan, [k]: e.target.checked })}
          />
          {label}
        </label>
      ))}
    </div>
  );
  const controls = (
    <div className="actions">
      {edit ? (
        <button
          onClick={() => {
            setPlan(last ?? { setup: false, other: true, earlyFilter: false });
            approve(!!last);
            editing(false);
          }}
        >
          Cancel
        </button>
      ) : (
        <button onClick={changePlan}>
          <Pencil />
          Edit plan
        </button>
      )}
      {!approved && (
        <button className="primary" onClick={confirm}>
          <Play />
          Approve plan
        </button>
      )}
    </div>
  );
  const chat = (
    <Pilot plan={plan} graph={graph}>
      <div className="prompt">{question}</div>
      <div className="author">
        <Mark />
        Sift
      </div>
      <p>
        {approved
          ? "I traced both analyses back to the same MIRI transit. The teams interpreted it differently. Neither paper establishes life."
          : "I’ll compare the methods in both papers to see whether the teams observed separate transits or analyzed the same data. Review my plan before I start."}
      </p>
      <div className="plan">
        <div className="bar">
          <Flow />
          Research plan{" "}
          <small>{approved ? "Approved" : "Awaiting approval"}</small>
        </div>
        {steps.map((step, i) => {
          const Icon = icons[i];
          return (
            <button className="step" key={step.title} onClick={() => open(i)}>
              <Icon color={colors[i]} />
              <div>
                <strong>{step.title}</strong>
                <span>{step.description}</span>
              </div>
              {approved ? <small>{labels[i]}</small> : <ChevronRight />}
            </button>
          );
        })}
        {edit && settings}
        <div className="bar">
          <button onClick={() => open(2)}>
            {approved ? "Trace facts" : "View workflow"}
            <ArrowUpRight />
          </button>
          {controls}
        </div>
      </div>
      {approved && (
        <div className="summary">
          <strong>Research brief</strong>
          {records[3]
            .filter((r) => r.kept)
            .map((r) => (
              <p key={r.id}>
                <button
                  className="traceLink"
                  title="Follow fact through workflow"
                  onClick={() => {
                    open(3);
                    focus(r.id);
                  }}
                >
                  {r.text} <GitFork />
                </button>{" "}
                <Citation source={r.source} />
              </p>
            ))}
          <button onClick={() => show(dock, "challenge")}>
            <GitFork />
            Stress-test the conclusion
          </button>
          <button onClick={() => open(3)}>
            Inspect retained and dropped facts <ArrowUpRight />
          </button>
        </div>
      )}
    </Pilot>
  );
  const workflow = (
    <section className={expanded ? "expanded" : ""}>
      <div className="bar">
        <Flow />
        <button onClick={() => inspect(5)}>Sources</button>
        <button onClick={() => inspect(6)}>Verification</button>
        <button onClick={graph}>
          <Network />
          Graph
        </button>
        <small>{approved ? "Sample run" : "Proposed"}</small>
        <button
          title="Minimize workflow"
          onClick={() => {
            const chat = dock?.getPanel("chat"),
              workflow = dock?.getPanel("workflow");
            if (chat && workflow && chat.group !== workflow.group)
              workflow.api.moveTo({ group: chat.group, position: "center" });
            show(dock, "chat");
          }}
        >
          <PanelRightClose />
        </button>
      </div>
      <Workflow
        active={active}
        labels={labels}
        trail={trail}
        done={approved}
        inspect={inspect}
        onGraph={graph}
      />
      <div className="bar inspector">
        <div className="traceTitle">
          <BookMarked />
          {approved ? "Fact trace" : "Plan details"}
        </div>
        <button onClick={() => show(dock, "challenge")}>
          <GitFork />
          Stress test
        </button>
        {controls}
        <button
          className="expand"
          title={expanded ? "Show graph" : "Expand inspector"}
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <ChevronsUpDown />
        </button>
      </div>
      <div className="details">
        <div className="selector">
          <select
            aria-label="Inspect step"
            value={active}
            onChange={(e) => inspect(+e.target.value)}
          >
            {allSteps.map((s, i) => (
              <option key={s.title} value={i}>
                {s.title}
              </option>
            ))}
          </select>
          {approved &&
            active < 4 &&
            ["All", "Kept", "Dropped"].map((name) => (
              <button
                key={name}
                aria-pressed={filter === name}
                onClick={() => {
                  focus(null);
                  filterBy(name);
                }}
              >
                {name}{" "}
                {
                  rows.filter(
                    (r) => name === "All" || r.kept === (name === "Kept"),
                  ).length
                }
              </button>
            ))}
        </div>
        {active > 4 ? (
          <Methods index={active} graph={graph} />
        ) : active === 4 ? (
          <p>{question}</p>
        ) : !approved ? (
          <>
            <p>{steps[active].description}</p>
            {active < 2 && <Citation source={active} />}
            {edit && settings}
            <p className="hint">
              Approve to preview the recorded fact decisions. No live search.
            </p>
          </>
        ) : (
          <>
            <p className="hint">
              {active < 2
                ? "Methods section → Candidate facts"
                : active === 2
                  ? "Both methods sections → Shared evidence check"
                  : "Compared facts → Final brief"}
            </p>
            {focusFact && (
              <button className="reset" onClick={() => focus(null)}>
                {focused?.kept
                  ? "Following retained fact"
                  : "Following dropped fact"}{" "}
                · Show all
              </button>
            )}
            {rows
              .filter((r) =>
                focusFact
                  ? r.id === focusFact
                  : filter === "All" || r.kept === (filter === "Kept"),
              )
              .map((r) => (
                <div key={r.id} className="fact">
                  <small className={r.kept ? "kept" : "dropped"}>
                    {r.kept ? <Check /> : null}
                    {r.kept ? "Kept" : "Dropped"}
                  </small>
                  <div>
                    {r.text}
                    <span>{r.why}</span>
                    <Citation source={r.source} />
                    {r.id === "duplicate" && active === 2 && (
                      <>
                        {" "}
                        ·{" "}
                        <button
                          className="traceLink"
                          onClick={() => focus("program")}
                        >
                          See retained program ID
                        </button>
                      </>
                    )}
                    {path(r.id)}
                  </div>
                </div>
              ))}
            {filter === "Dropped" && rows.every((r) => r.kept) && (
              <p>No facts dropped at this step.</p>
            )}
          </>
        )}
      </div>
    </section>
  );
  const knowledge = (
    <Knowledge
      plan={plan}
      approved={approved}
      onTrace={(id) => {
        const idx = records.findIndex((entries) =>
          entries.some((f) => f.id === id),
        );
        open(idx === -1 ? 6 : idx);
        if (idx !== -1 && approved) focus(id);
      }}
    />
  );
  const liveTitle = live.plan
    ? (live.input?.text ?? "Live investigation").slice(0, 64)
    : "New live investigation";
  const liveChat = (
    <LiveResearch
      live={live}
      onOpenEvidence={() => {
        if (dock) show(dock, "knowledge");
      }}
      onOpenWorkflow={() => {
        if (dock) show(dock, "workflow");
      }}
    />
  );
  const liveWorkflowPanel = (
    <LiveWorkflow plan={live.plan} input={live.input} approval={live.approval} />
  );
  const liveEvidencePanel = (
    <LiveEvidence
      live={live}
      onBackToChat={() => {
        if (dock) show(dock, "chat");
      }}
    />
  );
  const liveVerificationPanel = (
    <section className="liveChallengePane">
      <div className="liveSectionBar">
        <span className="liveSectionTitle">Verification and comparison</span>
        <span className="liveBadge liveBadge-live">
          {live.bundle?.live ? "Live result" : "Saved investigation"}
        </span>
      </div>
      <div className="liveCompareScroll">
        <LiveCompare
          live={live}
          compact
          onSelectAnchor={(anchorId) => {
            live.selectAnchor(anchorId);
            if (dock) show(dock, "knowledge");
          }}
        />
      </div>
    </section>
  );

  return (
    <main data-app-mode={appMode}>
      <header>
        <div className="brand">
          <Mark />
          sift
        </div>
        <ChevronRight />
        <strong>{appMode === "live" ? liveTitle : "K2-18 b biosignatures"}</strong>
        <select
          aria-label="Research mode"
          className="projectMode"
          value={appMode}
          onChange={(event) => {
            setAppMode(event.target.value === "live" ? "live" : "sample");
            if (dock) show(dock, "chat");
          }}
        >
          <option value="sample">Sample project</option>
          <option value="live">Live research</option>
        </select>
        <button title="Split workspace" onClick={() => dock && split(dock)}>
          <Columns2 />
          Split
        </button>
        <button title="Reset layout" onClick={() => dock && reset(dock)}>
          <RotateCcw />
        </button>
      </header>
      <Workspace
        panels={{
          chat: appMode === "live" ? liveChat : chat,
          workflow: appMode === "live" ? liveWorkflowPanel : workflow,
          knowledge: appMode === "live" ? liveEvidencePanel : knowledge,
          challenge:
            appMode === "live" ? liveVerificationPanel : (
              <Evidence plan={plan} approved={approved} />
            ),
        }}
        ready={ready}
      />
    </main>
  );
}
