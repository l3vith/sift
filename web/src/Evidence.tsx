import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauri } from "@tauri-apps/api/core";

import { Download, RotateCcw, FileText, Telescope } from "lucide-react";
import { receipt } from "./replay";
import type { Plan } from "./trace";
export function Source({
  id,
  page,
  children,
}: {
  id: string;
  page: number;
  children: string;
}) {
  const href = "https://arxiv.org/pdf/" + id + "#page=" + page;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => {
        if (isTauri()) {
          event.preventDefault();
          void openUrl(href).catch(() =>
            window.prompt("Open this source in your browser", href),
          );
        }
      }}
    >
      {children} · p. {page} ↗
    </a>
  );
}

export default function Evidence({
  plan,
  approved,
}: {
  plan: Plan;
  approved: boolean;
}) {
  const [excluded, set] = useState<string[]>([]);
  const result = receipt(plan, excluded);
  const { scenario } = result;
  const inputs = result.evidence.filter((n) => n.kind !== "claim");
  function exportRun() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }),
    );
    a.download = "sift-receipt.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  return (
    <div className="stress">
      <div className="stressTitle">
        <h2>K2-18 b / Evidence dependencies</h2>
        <button disabled={!excluded.length} onClick={() => set([])}>
          <RotateCcw />
          Restore
        </button>
      </div>
      <p>
        Hide either paper or exclude the observation they share to see which
        analyses still hold.
      </p>
      <div className="ledger">
        {inputs.map((n) => {
          const paper = n.kind === "source" ? n.sources[0] : undefined;
          const hidden = excluded.includes(n.id);
          const state =
            scenario.routes.find((r) => r.source === n.id)?.state ??
            (hidden ? "Excluded" : "Included");
          const [name, ref] = n.shortLabel.split("\n");
          return (
            <div className="evidenceRow" key={n.id}>
              {paper ? <FileText /> : <Telescope />}
              <div>
                {name}
                <small>
                  {paper ? (
                    <Source id={paper.id} page={paper.page}>
                      {ref}
                    </Source>
                  ) : (
                    ref + " · Shared observation"
                  )}
                </small>
              </div>
              <span
                className={state === "Requires reanalysis" ? "affected" : ""}
              >
                {state}
              </span>
              <label>
                <input
                  type="checkbox"
                  aria-label={(paper ? "Hide " : "Exclude ") + name}
                  checked={hidden}
                  onChange={(e) =>
                    set(
                      e.target.checked
                        ? [...excluded, n.id]
                        : excluded.filter((id) => id !== n.id),
                    )
                  }
                />
                {paper ? "Hide" : "Exclude"}
              </label>
            </div>
          );
        })}
      </div>
      <div aria-live="polite">
        <div className="counts">
          <span>
            <strong>{scenario.documents}</strong> visible{" "}
            {scenario.documents === 1 ? "paper" : "papers"}
          </span>
          <span>
            <strong>{scenario.usable}</strong> usable{" "}
            {scenario.usable === 1 ? "analysis" : "analyses"}
          </span>
          <span>
            <strong>{scenario.observations}</strong> distinct{" "}
            {scenario.observations === 1 ? "transit" : "transits"}
          </span>
        </div>
        <p className="finding">
          {scenario.usable === 2
            ? "Both papers use the same MIRI transit. The second analysis adds another interpretation of the same observation."
            : scenario.usable === 1
              ? "The remaining paper draws on one MIRI transit. It cannot establish an independent repeat observation."
              : scenario.documents
                ? "Excluding the MIRI transit affects both analyses. You can still cite what the authors reported, but assessing their conclusions without this transit requires reanalysis."
                : "Both papers are hidden. Restore a paper to inspect its analysis."}
        </p>
      </div>
      <div className="stressFooter">
        <small>
          {approved
            ? "Sample graph · Includes baseline and exclusions"
            : "Approve the sample plan to export this comparison."}
        </small>
        <button disabled={!approved} onClick={exportRun}>
          <Download />
          Export receipt
        </button>
      </div>
    </div>
  );
}
