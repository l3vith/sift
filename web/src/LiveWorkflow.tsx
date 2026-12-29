import { useMemo, useState } from "react";
import {
  Background,
  BackgroundVariant,
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  type Edge,
  type Node,
} from "@xyflow/react";
import { Workflow as WorkflowIcon } from "lucide-react";
import type {
  PlanApproval,
  ResearchPlan,
  RunInput,
  WorkflowNodeRecord,
} from "../../shared/types.ts";
import { approvalMatchesPlan } from "./liveProtocol.ts";
import "./live.css";

export default function LiveWorkflow({
  plan,
  input,
  approval,
}: {
  plan: ResearchPlan | null;
  input: RunInput | null;
  approval: PlanApproval | null;
}) {
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const nodes = useMemo<Node[]>(() => {
    if (!plan) return [];
    return plan.workflow.nodes.map((node, index) => ({
      id: node.id,
      position: {
        x: Number.isFinite(node.position?.x) ? node.position.x : index * 220,
        y: Number.isFinite(node.position?.y) ? node.position.y : 120,
      },
      data: { label: node.label },
      style: {
        width: 190,
        padding: 10,
        borderRadius: 10,
        border: "1px solid #3a3a42",
        background: "#121216",
        color: "#ededf2",
        fontSize: 12,
        fontWeight: 500,
        textAlign: "center" as const,
      },
      ariaLabel: `${node.label} (${node.action})`,
    }));
  }, [plan]);

  const edges = useMemo<Edge[]>(() => {
    if (!plan) return [];
    return plan.workflow.edges.map((edge) => ({
      id: edge.id,
      source: edge.sourceNodeId,
      target: edge.targetNodeId,
      label: `${edge.sourcePort} → ${edge.targetPort}`,
      animated: false,
      style: { stroke: "#646572" },
      labelStyle: { fill: "#b4b4bf", fontSize: 10 },
      labelBgStyle: { fill: "#080809", fillOpacity: 0.9 },
      markerEnd: { type: MarkerType.ArrowClosed, color: "#646572" },
    }));
  }, [plan]);

  const selectedNode: WorkflowNodeRecord | null = plan
    ? plan.workflow.nodes.find((n) => n.id === selectedNodeId) ?? null
    : null;
  const approved = approvalMatchesPlan(approval, plan);

  if (!plan) {
    return (
      <section className="liveWorkflowRoot">
        <div className="liveWorkflowHeader">
          <div className="liveBadges">
            <span className="liveBadge liveBadge-live">Live research workflow</span>
            <span className="liveBadge liveBadge-muted">
              Method graph · separate from evidence graph
            </span>
          </div>
        </div>
        <div className="liveWorkflowEmpty">
          <h2>No research plan yet</h2>
          <p className="liveMuted">
            Propose a research plan in Chat to inspect its workflow steps here. This
            React Flow view describes the research method; it never represents
            evidence dependencies, which live in the evidence canvas.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="liveWorkflowRoot">
      <div className="liveWorkflowHeader">
        <div className="liveBadges">
          <span className="liveBadge liveBadge-live">Live research workflow</span>
          <span className="liveBadge liveBadge-muted">
            Method · rev {plan.revision} · {approved ? "approved" : "awaiting approval"}
          </span>
        </div>
        <span className="liveMuted">
          React Flow method graph (separate from the Cytoscape evidence graph)
        </span>
      </div>
      <div className="liveWorkflowBody">
        <div className="liveWorkflowCanvas">
          <ReactFlowProvider>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              fitView
              fitViewOptions={{ padding: 0.25 }}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable
              onNodeClick={(_event, node) => setSelectedNodeId(node.id)}
              onPaneClick={() => setSelectedNodeId(null)}
              proOptions={{ hideAttribution: true }}
            >
              <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="#2a2a30" />
            </ReactFlow>
          </ReactFlowProvider>
        </div>
        <aside className="liveWorkflowInspector" aria-label="Workflow step details">
          {selectedNode ? (
            <>
              <div className="liveInspectorBadges">
                <span className="liveChip">{selectedNode.action}</span>
              </div>
              <h3 className="liveInspectorTitle">{selectedNode.label}</h3>
              <p className="liveMuted">Step ID: {selectedNode.id}</p>
              <div className="liveRelationship">
                <small>Recorded options (read-only)</small>
                <pre>{JSON.stringify(selectedNode.options, null, 2)}</pre>
              </div>
              <p className="liveHint">
                This workflow describes the method proposed in the approved plan.
                Editing scope or budget happens in Chat and produces a new plan
                revision with fresh approval.
              </p>
            </>
          ) : (
            <div className="liveInspectorEmpty">
              <h3>Workflow step details</h3>
              <p className="liveMuted">
                Select a workflow block to inspect its recorded options. Method steps
                are kept separate from evidence findings.
              </p>
              {input && (
                <p className="liveMuted">
                  Bound input: {input.text}
                  {input.sourceUrl ? ` · ${input.sourceUrl}` : ""}
                </p>
              )}
              <p className="liveMuted">
                <WorkflowIcon /> {plan.workflow.nodes.length} step(s) ·{" "}
                {plan.workflow.edges.length} connection(s)
              </p>
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
