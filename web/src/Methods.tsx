import { ExternalLink, Network, ScanSearch, ShieldCheck } from "lucide-react";
import { Source } from "./Evidence";
import { facts } from "./trace";
import { useState } from "react";

export const operations = [
  { title: "Question", description: "Identify the claim and its scope." },
  {
    title: "Source discovery",
    description: "Search the local collection and identify accessible papers.",
  },
  {
    title: "Citation checks",
    description:
      "Check the source, page, scope and observation behind each claim.",
  },
  {
    title: "Knowledge graph",
    description: "Connect claims to their evidence and flag gaps.",
  },
];
const sources = [
  {
    id: "2504.12267",
    page: 3,
    title: "Original study",
    scope: "JWST program 2722 · MIRI transit",
  },
  {
    id: "2505.13407",
    page: 2,
    title: "Joint reanalysis",
    scope: "MIRI, NIRISS and NIRSpec · Data section",
  },
];
export function Methods({
  index,
  graph,
}: {
  index: number;
  graph: () => void;
}) {
  const [term, query] = useState("");
  const matches = sources.filter((s, i) =>
    [
      s.id,
      s.title,
      s.scope,
      ...facts.filter((f) => f.source === i).map((f) => f.text),
    ]
      .join(" ")
      .toLowerCase()
      .includes(term.toLowerCase().trim()),
  );
  return (
    <div className="method">
      {index === 5 && (
        <>
          <p>Local search · Two arXiv methods excerpts</p>
          <input
            aria-label="Search local sources"
            type="search"
            value={term}
            onChange={(e) => query(e.target.value)}
            placeholder="Search by instrument, fact or arXiv ID"
          />
          <div className="paperList">
            {matches.map((s) => (
              <div key={s.id}>
                <Source id={s.id} page={s.page}>
                  {s.title}
                </Source>
                <span>{s.scope}</span>
              </div>
            ))}
          </div>
          {!matches.length && <p>No matching excerpt.</p>}
          <h4>Search access</h4>
          <p>
            Available locally · Keyword matching on curated facts and source
            metadata. PDF links open externally.
          </p>
          <p className="hint">
            Not connected · Google Search, Google Scholar, OpenAlex, Semantic
            Scholar, Crossref, YouTube and live arXiv search. No search
            credentials or live results in this example.
          </p>
        </>
      )}
      {index === 6 && (
        <>
          <h4>
            <ShieldCheck />
            Citation review · Sample annotations
          </h4>
          <ol>
            <li>
              Locate the paper by arXiv ID and open the cited methods page.
            </li>
            <li>
              Compare the claim with its passage. Preserve the instrument, date,
              uncertainty and scope.
            </li>
            <li>
              Check observation reuse. Program 2722 alone cannot prove a match.
              The reanalysis lists one transit per instrument and describes
              reuse of the original data.
            </li>
            <li>
              Mark unsupported inferences unverified. A molecular interpretation
              cannot establish the presence of life.
            </li>
          </ol>
          <div className="paperList">
            {sources.map((s) => (
              <Source key={s.id} id={s.id} page={s.page}>
                {s.title}
              </Source>
            ))}
          </div>
        </>
      )}
      {index === 7 && (
        <>
          <h4>
            <ScanSearch />
            Trace claims to evidence
          </h4>
          <p>
            <b className="kept">Green · Verified</b> means the cited material
            supports this specific statement.{" "}
            <b className="dropped">Red · Unverified</b> means evidence is
            missing or insufficient. A fact can be supported and still omitted
            from the brief.
          </p>
          <button onClick={graph}>
            <Network />
            Explore knowledge graph
            <ExternalLink />
          </button>
        </>
      )}
    </div>
  );
}
