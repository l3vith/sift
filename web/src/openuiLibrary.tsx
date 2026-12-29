import {
  createContext,
  useContext,
  useId,
  useState,
  type ReactNode,
} from "react";
import {
  BuiltinActionType,
  createLibrary,
  defineComponent,
  useIsStreaming,
  useRenderNode,
  useTriggerAction,
} from "@openuidev/react-lang";
import { z } from "zod/v4";
import "./openui.css";

export interface OpenUITurnContextValue {
  /** Whether interactive questions/forms in this turn may submit choices. */
  interactive: boolean;
  /** Whether follow-up action buttons may be clicked. */
  allowFollowUps: boolean;
  /** If the user already responded to this turn, displays their summary. */
  reply?: string;
}

export const OpenUITurnContext = createContext<OpenUITurnContextValue>({
  interactive: true,
  allowFollowUps: true,
});

const PALETTE = [
  "#ff9b80",
  "#8aa4f2",
  "#7bd6a8",
  "#e0bd82",
  "#9e9ea9",
  "#d98ab8",
];

function finiteNum(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function formatNum(value: number, unit?: string): string {
  const rounded =
    Math.abs(value) >= 100
      ? Math.round(value).toLocaleString("en-US")
      : Number.isInteger(value)
        ? String(value)
        : value.toFixed(1).replace(/\.0$/, "");
  return unit ? `${rounded}${unit.startsWith("%") || unit.startsWith("×") ? "" : " "}${unit}` : rounded;
}

function safeText(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "—";
  return String(value);
}

/* -------------------------------------------------------------------------- */
/* Editorial & Text                                                            */
/* -------------------------------------------------------------------------- */

const TextComp = defineComponent({
  name: "Text",
  description:
    "Concise plain text block. Use heading for view title, lead for key takeaway, body for brief explanation, muted for notes, label for micro section eyebrow.",
  props: z.object({
    content: z.string(),
    variant: z
      .enum(["heading", "lead", "body", "muted", "label"])
      .optional(),
  }),
  component: ({ props, bindSource }) => {
    const variant = props.variant ?? "body";
    if (variant === "heading") {
      return (
        <h3 {...bindSource?.()} className="oui-text oui-text-heading">
          {props.content}
        </h3>
      );
    }
    if (variant === "label") {
      return (
        <div {...bindSource?.()} className="oui-text oui-text-label">
          {props.content}
        </div>
      );
    }
    return (
      <p {...bindSource?.()} className={`oui-text oui-text-${variant}`}>
        {props.content}
      </p>
    );
  },
});

const CalloutComp = defineComponent({
  name: "Callout",
  description:
    "Restrained left-bordered note for key caveats, counterevidence, explicit gaps, or unverified-data disclaimers.",
  props: z.object({
    title: z.string(),
    body: z.string(),
    tone: z.enum(["neutral", "accent", "caution", "gap"]).optional(),
  }),
  component: ({ props, bindSource }) => {
    const tone = props.tone ?? "neutral";
    return (
      <aside
        {...bindSource?.()}
        className={`oui-callout oui-callout-${tone}`}
        aria-label={props.title}
      >
        <strong className="oui-callout-title">{props.title}</strong>
        <p className="oui-callout-body">{props.body}</p>
      </aside>
    );
  },
});

const QuoteComp = defineComponent({
  name: "Quote",
  description:
    "Attributed excerpt or claimed statement. Never fabricate verbatim quotes or verified locators; mark illustrative/unverified status honestly.",
  props: z.object({
    text: z.string(),
    speaker: z.string(),
    locator: z.string().optional(),
    status: z
      .enum(["unverified", "claimed", "disputed", "illustrative"])
      .optional(),
  }),
  component: ({ props, bindSource }) => {
    const status = props.status ?? "unverified";
    return (
      <figure {...bindSource?.()} className="oui-quote">
        <blockquote>“{props.text}”</blockquote>
        <figcaption>
          <span>{props.speaker}</span>
          {props.locator && <span>· {props.locator}</span>}
          <span className={`oui-status-tag oui-status-${status}`}>
            {status}
          </span>
        </figcaption>
      </figure>
    );
  },
});

/* -------------------------------------------------------------------------- */
/* Metrics & Charts                                                            */
/* -------------------------------------------------------------------------- */

const MetricComp = defineComponent({
  name: "Metric",
  description:
    "Single headline KPI figure with label and optional delta, note, and coral emphasis.",
  props: z.object({
    label: z.string(),
    value: z.string(),
    delta: z.string().optional(),
    note: z.string().optional(),
    accent: z.boolean().optional(),
  }),
  component: ({ props, bindSource }) => (
    <div
      {...bindSource?.()}
      className={`oui-metric${props.accent ? " oui-metric-accent" : ""}`}
    >
      <span className="oui-metric-label">{props.label}</span>
      <div className="oui-metric-value-line">
        <span className="oui-metric-value">{props.value}</span>
        {props.delta && <span className="oui-metric-delta">{props.delta}</span>}
      </div>
      {props.note && <span className="oui-metric-note">{props.note}</span>}
    </div>
  ),
});

const BarItemSchema = z.object({
  label: z.string(),
  value: z.number(),
  highlight: z.boolean().optional(),
  note: z.string().optional(),
});

const BarChartComp = defineComponent({
  name: "BarChart",
  description:
    "Horizontal or vertical bar chart for comparing quantities across categories. Includes accessible hidden data table.",
  props: z.object({
    title: z.string(),
    items: z.array(BarItemSchema),
    unit: z.string().optional(),
    orientation: z.enum(["horizontal", "vertical"]).optional(),
    subtitle: z.string().optional(),
    note: z.string().optional(),
  }),
  component: ({ props, bindSource }) => {
    const items = (Array.isArray(props.items) ? props.items : []).slice(0, 16);
    const maxVal = Math.max(
      1,
      ...items.map((item) => Math.max(0, finiteNum(item.value))),
    );
    const vertical = props.orientation === "vertical";

    return (
      <figure {...bindSource?.()} className="oui-chart">
        <figcaption className="oui-chart-head">
          <span className="oui-chart-title">{props.title}</span>
          {props.subtitle && (
            <span className="oui-chart-subtitle">{props.subtitle}</span>
          )}
        </figcaption>

        {items.length === 0 ? (
          <p className="oui-chart-note">No data points provided.</p>
        ) : vertical ? (
          <div className="oui-vbars" role="img" aria-label={props.title}>
            {items.map((item, idx) => {
              const val = Math.max(0, finiteNum(item.value));
              const pct = Math.max(2, (val / maxVal) * 100);
              return (
                <div className="oui-vbar-col" key={`${item.label}-${idx}`}>
                  <span className="oui-vbar-val">
                    {formatNum(val, props.unit)}
                  </span>
                  <div className="oui-vbar-track">
                    <div
                      className={`oui-vbar-fill${item.highlight ? " oui-vbar-fill-accent" : ""}`}
                      style={{ height: `${pct}%` }}
                    />
                  </div>
                  <span className="oui-vbar-label">{item.label}</span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="oui-bars" role="img" aria-label={props.title}>
            {items.map((item, idx) => {
              const val = Math.max(0, finiteNum(item.value));
              const pct = Math.max(val > 0 ? 3 : 0, (val / maxVal) * 100);
              return (
                <div className="oui-bar-row" key={`${item.label}-${idx}`}>
                  <span className="oui-bar-label" title={item.note}>
                    {item.label}
                  </span>
                  <div className="oui-bar-track">
                    <span
                      className={`oui-bar-fill${item.highlight ? " oui-bar-fill-accent" : ""}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="oui-bar-val">
                    {formatNum(val, props.unit)}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {items.length > 0 && (
          <table className="oui-sr-only">
            <caption>{props.title}</caption>
            <thead>
              <tr>
                <th scope="col">Label</th>
                <th scope="col">Value</th>
                <th scope="col">Note</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, idx) => (
                <tr key={`sr-${idx}`}>
                  <td>{item.label}</td>
                  <td>{formatNum(finiteNum(item.value), props.unit)}</td>
                  <td>{item.note ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {props.note && <p className="oui-chart-note">{props.note}</p>}
      </figure>
    );
  },
});

const LineSeriesSchema = z.object({
  name: z.string(),
  points: z.array(
    z.object({
      x: z.string(),
      y: z.number(),
    }),
  ),
  accent: z.boolean().optional(),
});

const LineChartComp = defineComponent({
  name: "LineChart",
  description:
    "Clean SVG line chart for trends or multi-series comparisons over ordered x labels. Includes accessible hidden data table.",
  props: z.object({
    title: z.string(),
    series: z.array(LineSeriesSchema),
    unit: z.string().optional(),
    subtitle: z.string().optional(),
    note: z.string().optional(),
  }),
  component: ({ props, bindSource }) => {
    const series = (Array.isArray(props.series) ? props.series : []).slice(0, 5);
    const allPoints = series.flatMap((s) =>
      (Array.isArray(s.points) ? s.points : []).slice(0, 24),
    );
    const values = allPoints.map((p) => finiteNum(p.y));
    const maxLen = Math.max(
      0,
      ...series.map((s) => (Array.isArray(s.points) ? Math.min(24, s.points.length) : 0)),
    );

    const width = 420;
    const height = 160;
    const padL = 36;
    const padR = 14;
    const padT = 12;
    const padB = 26;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const minY = values.length ? Math.min(0, ...values) : 0;
    const rawMaxY = values.length ? Math.max(...values) : 1;
    const maxY = rawMaxY <= minY ? minY + 1 : rawMaxY;
    const xLabels =
      series[0]?.points?.slice(0, maxLen).map((p) => p.x) ?? [];

    const xFor = (i: number, count: number) =>
      count <= 1 ? padL + plotW / 2 : padL + (i / (count - 1)) * plotW;
    const yFor = (v: number) =>
      padT + plotH - ((v - minY) / (maxY - minY)) * plotH;

    return (
      <figure {...bindSource?.()} className="oui-chart">
        <figcaption className="oui-chart-head">
          <span className="oui-chart-title">{props.title}</span>
          {props.subtitle && (
            <span className="oui-chart-subtitle">{props.subtitle}</span>
          )}
        </figcaption>

        {values.length === 0 ? (
          <p className="oui-chart-note">No series points provided.</p>
        ) : (
          <>
            <svg
              className="oui-line-svg"
              viewBox={`0 0 ${width} ${height}`}
              role="img"
              aria-label={props.title}
            >
              {[0, 0.5, 1].map((t) => {
                const y = padT + plotH * (1 - t);
                const val = minY + (maxY - minY) * t;
                return (
                  <g key={t}>
                    <line
                      x1={padL}
                      x2={width - padR}
                      y1={y}
                      y2={y}
                      stroke="#222227"
                      strokeDasharray={t === 0 ? undefined : "3 3"}
                    />
                    <text
                      x={padL - 6}
                      y={y + 3.5}
                      textAnchor="end"
                      fill="#7b7b85"
                      fontSize="10"
                    >
                      {formatNum(val)}
                    </text>
                  </g>
                );
              })}

              {xLabels.map((lbl, i) => {
                const step = Math.max(1, Math.ceil(xLabels.length / 6));
                if (i % step !== 0 && i !== xLabels.length - 1) return null;
                return (
                  <text
                    key={`${lbl}-${i}`}
                    x={xFor(i, xLabels.length)}
                    y={height - 6}
                    textAnchor="middle"
                    fill="#7b7b85"
                    fontSize="10"
                  >
                    {lbl.slice(0, 12)}
                  </text>
                );
              })}

              {series.map((s, si) => {
                const pts = (Array.isArray(s.points) ? s.points : []).slice(0, 24);
                if (pts.length === 0) return null;
                const color = s.accent
                  ? PALETTE[0]
                  : PALETTE[(si + 1) % PALETTE.length];
                const d = pts
                  .map((p, pi) => {
                    const x = xFor(pi, pts.length);
                    const y = yFor(finiteNum(p.y));
                    return `${pi === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
                  })
                  .join(" ");
                return (
                  <g key={`${s.name}-${si}`}>
                    <path
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeWidth={s.accent ? 2.2 : 1.7}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    {pts.map((p, pi) => (
                      <circle
                        key={`pt-${pi}`}
                        cx={xFor(pi, pts.length)}
                        cy={yFor(finiteNum(p.y))}
                        r={s.accent ? 3 : 2.3}
                        fill={color}
                      />
                    ))}
                  </g>
                );
              })}
            </svg>

            <div className="oui-legend">
              {series.map((s, si) => {
                const color = s.accent
                  ? PALETTE[0]
                  : PALETTE[(si + 1) % PALETTE.length];
                return (
                  <span className="oui-legend-item" key={`${s.name}-${si}`}>
                    <i
                      className="oui-legend-swatch"
                      style={{ background: color }}
                    />
                    {s.name}
                  </span>
                );
              })}
            </div>

            <table className="oui-sr-only">
              <caption>{props.title}</caption>
              <thead>
                <tr>
                  <th scope="col">Series</th>
                  <th scope="col">Point</th>
                  <th scope="col">Value</th>
                </tr>
              </thead>
              <tbody>
                {series.flatMap((s, si) =>
                  (Array.isArray(s.points) ? s.points : []).slice(0, 24).map((p, pi) => (
                    <tr key={`l-${si}-${pi}`}>
                      <td>{s.name}</td>
                      <td>{p.x}</td>
                      <td>{formatNum(finiteNum(p.y), props.unit)}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </>
        )}

        {props.note && <p className="oui-chart-note">{props.note}</p>}
      </figure>
    );
  },
});

const BreakdownItemSchema = z.object({
  label: z.string(),
  value: z.number(),
  accent: z.boolean().optional(),
});

const BreakdownBarComp = defineComponent({
  name: "BreakdownBar",
  description:
    "Proportional stacked breakdown bar showing shares of a whole with exact counts and percentages.",
  props: z.object({
    title: z.string(),
    items: z.array(BreakdownItemSchema),
    unit: z.string().optional(),
    note: z.string().optional(),
  }),
  component: ({ props, bindSource }) => {
    const items = (Array.isArray(props.items) ? props.items : []).slice(0, 8);
    const total = items.reduce((sum, i) => sum + Math.max(0, finiteNum(i.value)), 0);

    return (
      <figure {...bindSource?.()} className="oui-chart">
        <figcaption className="oui-chart-head">
          <span className="oui-chart-title">{props.title}</span>
        </figcaption>
        {total <= 0 ? (
          <p className="oui-chart-note">No positive breakdown values.</p>
        ) : (
          <>
            <div
              className="oui-breakdown-track"
              role="img"
              aria-label={props.title}
            >
              {items.map((item, idx) => {
                const v = Math.max(0, finiteNum(item.value));
                if (v === 0) return null;
                const color = item.accent
                  ? PALETTE[0]
                  : PALETTE[(idx + 1) % PALETTE.length];
                return (
                  <div
                    key={`${item.label}-${idx}`}
                    className="oui-breakdown-seg"
                    style={{ width: `${(v / total) * 100}%`, background: color }}
                    title={`${item.label}: ${formatNum(v, props.unit)} (${Math.round((v / total) * 100)}%)`}
                  />
                );
              })}
            </div>
            <div className="oui-breakdown-list">
              {items.map((item, idx) => {
                const v = Math.max(0, finiteNum(item.value));
                const color = item.accent
                  ? PALETTE[0]
                  : PALETTE[(idx + 1) % PALETTE.length];
                const pct = Math.round((v / total) * 100);
                return (
                  <div
                    className="oui-breakdown-row"
                    key={`row-${item.label}-${idx}`}
                  >
                    <span className="oui-breakdown-name">
                      <i
                        className="oui-legend-swatch"
                        style={{ background: color }}
                      />
                      {item.label}
                    </span>
                    <span className="oui-breakdown-num">
                      {formatNum(v, props.unit)} · {pct}%
                    </span>
                  </div>
                );
              })}
            </div>
          </>
        )}
        {props.note && <p className="oui-chart-note">{props.note}</p>}
      </figure>
    );
  },
});

const SparkCompareComp = defineComponent({
  name: "SparkCompare",
  description:
    "Compact paired bar comparison for contrasting two values side by side (e.g. claim vs reanalysis or baseline vs scenario).",
  props: z.object({
    label: z.string(),
    leftLabel: z.string(),
    leftValue: z.number(),
    rightLabel: z.string(),
    rightValue: z.number(),
    unit: z.string().optional(),
    note: z.string().optional(),
  }),
  component: ({ props, bindSource }) => {
    const l = Math.max(0, finiteNum(props.leftValue));
    const r = Math.max(0, finiteNum(props.rightValue));
    const maxVal = Math.max(1, l, r);
    return (
      <div {...bindSource?.()} className="oui-spark">
        <div className="oui-spark-top">
          <span className="oui-spark-title">{props.label}</span>
        </div>
        <div className="oui-spark-pair">
          <div className="oui-spark-side">
            <div className="oui-spark-meta">
              <span>{props.leftLabel}</span>
              <strong>{formatNum(l, props.unit)}</strong>
            </div>
            <div className="oui-bar-track">
              <span
                className="oui-bar-fill oui-bar-fill-accent"
                style={{ width: `${(l / maxVal) * 100}%` }}
              />
            </div>
          </div>
          <div className="oui-spark-side">
            <div className="oui-spark-meta">
              <span>{props.rightLabel}</span>
              <strong>{formatNum(r, props.unit)}</strong>
            </div>
            <div className="oui-bar-track">
              <span
                className="oui-bar-fill"
                style={{ width: `${(r / maxVal) * 100}%` }}
              />
            </div>
          </div>
        </div>
        {props.note && <p className="oui-chart-note">{props.note}</p>}
      </div>
    );
  },
});

/* -------------------------------------------------------------------------- */
/* Tables & Comparisons                                                        */
/* -------------------------------------------------------------------------- */

const TableComp = defineComponent({
  name: "Table",
  description:
    "Hairline editorial data table for exact values, structured facts, or side-by-side records.",
  props: z.object({
    columns: z.array(z.string()),
    rows: z.array(
      z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
    ),
    caption: z.string().optional(),
    note: z.string().optional(),
  }),
  component: ({ props, bindSource }) => {
    const columns = (Array.isArray(props.columns) ? props.columns : []).slice(0, 10);
    const rows = (Array.isArray(props.rows) ? props.rows : []).slice(0, 40);
    const numericCol = columns.map((_, ci) =>
      rows.length > 0 &&
      rows.every(
        (r) =>
          r[ci] === null ||
          r[ci] === undefined ||
          typeof r[ci] === "number",
      ),
    );

    return (
      <div {...bindSource?.()} className="oui-chart">
        <div className="oui-table-wrap">
          <table className="oui-table">
            {props.caption && <caption>{props.caption}</caption>}
            <thead>
              <tr>
                {columns.map((col, ci) => (
                  <th
                    key={`${col}-${ci}`}
                    scope="col"
                    className={numericCol[ci] ? "oui-align-num" : undefined}
                  >
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={`row-${ri}`}>
                  {columns.map((_, ci) => (
                    <td
                      key={`cell-${ri}-${ci}`}
                      className={numericCol[ci] ? "oui-align-num" : undefined}
                    >
                      {safeText(row[ci])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {props.note && <p className="oui-chart-note">{props.note}</p>}
      </div>
    );
  },
});

const ComparisonRowSchema = z.object({
  criterion: z.string(),
  left: z.string(),
  right: z.string(),
  advantage: z.enum(["left", "right", "tie", "unclear"]).optional(),
});

const ComparisonComp = defineComponent({
  name: "Comparison",
  description:
    "Structured two-column comparison matrix contrasting two papers, methods, explanations, or hypotheses across criteria.",
  props: z.object({
    title: z.string(),
    leftTitle: z.string(),
    rightTitle: z.string(),
    rows: z.array(ComparisonRowSchema),
    leftBadge: z.string().optional(),
    rightBadge: z.string().optional(),
    summary: z.string().optional(),
  }),
  component: ({ props, bindSource }) => {
    const rows = (Array.isArray(props.rows) ? props.rows : []).slice(0, 16);
    return (
      <div {...bindSource?.()} className="oui-compare">
        <span className="oui-chart-title">{props.title}</span>
        <div className="oui-compare-grid">
          <div className="oui-compare-header" aria-hidden="true">
            <span>Criterion</span>
            <span className="oui-compare-col-head">
              {props.leftTitle}
              {props.leftBadge && (
                <span className="oui-status-tag">{props.leftBadge}</span>
              )}
            </span>
            <span className="oui-compare-col-head">
              {props.rightTitle}
              {props.rightBadge && (
                <span className="oui-status-tag">{props.rightBadge}</span>
              )}
            </span>
          </div>
          {rows.map((row, idx) => (
            <div className="oui-compare-row" key={`${row.criterion}-${idx}`}>
              <div className="oui-compare-crit">{row.criterion}</div>
              <div
                className={`oui-compare-cell${row.advantage === "left" ? " oui-compare-cell-win" : ""}`}
              >
                {row.left}
              </div>
              <div
                className={`oui-compare-cell${row.advantage === "right" ? " oui-compare-cell-win" : ""}`}
              >
                {row.right}
              </div>
            </div>
          ))}
        </div>
        {props.summary && <p className="oui-chart-note">{props.summary}</p>}
      </div>
    );
  },
});

/* -------------------------------------------------------------------------- */
/* Timeline & Steps                                                            */
/* -------------------------------------------------------------------------- */

const TimelineItemSchema = z.object({
  date: z.string(),
  label: z.string(),
  detail: z.string().optional(),
  status: z.enum(["neutral", "accent", "caution", "gap"]).optional(),
});

const TimelineComp = defineComponent({
  name: "Timeline",
  description:
    "Chronological vertical hairline timeline of events, publications, revisions, or methodological shifts.",
  props: z.object({
    items: z.array(TimelineItemSchema),
    title: z.string().optional(),
  }),
  component: ({ props, bindSource }) => {
    const items = (Array.isArray(props.items) ? props.items : []).slice(0, 16);
    return (
      <div {...bindSource?.()} className="oui-chart">
        {props.title && <span className="oui-chart-title">{props.title}</span>}
        <ol className="oui-timeline">
          {items.map((item, idx) => {
            const status = item.status ?? "neutral";
            return (
              <li className="oui-timeline-item" key={`${item.date}-${idx}`}>
                <span
                  className={`oui-timeline-dot oui-timeline-dot-${status}`}
                  aria-hidden="true"
                />
                <span className="oui-timeline-date">{item.date}</span>
                <span className="oui-timeline-label">{item.label}</span>
                {item.detail && (
                  <span className="oui-timeline-detail">{item.detail}</span>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    );
  },
});

const StepItemSchema = z.object({
  title: z.string(),
  detail: z.string().optional(),
  status: z.enum(["pending", "active", "done", "blocked"]).optional(),
});

const StepsComp = defineComponent({
  name: "Steps",
  description:
    "Ordered checklist or research workflow showing proposed verification steps or stages.",
  props: z.object({
    items: z.array(StepItemSchema),
    title: z.string().optional(),
  }),
  component: ({ props, bindSource }) => {
    const items = (Array.isArray(props.items) ? props.items : []).slice(0, 12);
    return (
      <div {...bindSource?.()} className="oui-chart">
        {props.title && <span className="oui-chart-title">{props.title}</span>}
        <ol className="oui-steps">
          {items.map((item, idx) => {
            const status = item.status ?? "pending";
            return (
              <li
                className={`oui-step-item oui-step-item-${status}`}
                key={`${item.title}-${idx}`}
              >
                <span className="oui-step-num">
                  {String(idx + 1).padStart(2, "0")}
                </span>
                <div>
                  <div className="oui-step-title">{item.title}</div>
                  {item.detail && (
                    <div className="oui-step-detail">{item.detail}</div>
                  )}
                </div>
                <span className="oui-step-state">{status}</span>
              </li>
            );
          })}
        </ol>
      </div>
    );
  },
});

/* -------------------------------------------------------------------------- */
/* Interactive Preferences, Questions & Follow-ups                             */
/* -------------------------------------------------------------------------- */

const ChoiceOptionSchema = z.object({
  label: z.string(),
  description: z.string().optional(),
  value: z.string().optional(),
});

const ChoiceGroupComp = defineComponent({
  name: "ChoiceGroup",
  description:
    "Interactive single- or multi-select question that returns the user's choice back into chat with context. Use when a missing preference or focus materially changes the view.",
  props: z.object({
    question: z.string(),
    options: z.array(ChoiceOptionSchema),
    hint: z.string().optional(),
    allowMultiple: z.boolean().optional(),
    submitLabel: z.string().optional(),
  }),
  component: ({ props, bindSource }) => {
    const triggerAction = useTriggerAction();
    const isStreaming = useIsStreaming();
    const turn = useContext(OpenUITurnContext);
    const [selected, setSelected] = useState<string[]>([]);
    const headingId = useId();
    const disabled = isStreaming || !turn.interactive;
    const options = (Array.isArray(props.options) ? props.options : []).slice(0, 6);

    const submitValues = (values: string[]) => {
      if (disabled || values.length === 0) return;
      const summary = values.join(", ");
      void triggerAction(summary, undefined, {
        type: BuiltinActionType.ContinueConversation,
        params: {
          question: props.question,
          label: summary,
          values,
          prompt: `Focus on: ${summary}`,
        },
      });
    };

    const toggle = (val: string) => {
      if (disabled) return;
      if (!props.allowMultiple) {
        setSelected([val]);
        submitValues([val]);
        return;
      }
      setSelected((prev) =>
        prev.includes(val) ? prev.filter((item) => item !== val) : [...prev, val],
      );
    };

    return (
      <div
        {...bindSource?.()}
        className="oui-choice-group"
        role="group"
        aria-labelledby={headingId}
      >
        <p id={headingId} className="oui-choice-question">
          {props.question}
        </p>
        {props.hint && <p className="oui-choice-hint">{props.hint}</p>}
        <div className="oui-choice-list">
          {options.map((opt, idx) => {
            const val = opt.value || opt.label;
            const active = selected.includes(val);
            return (
              <button
                key={`${val}-${idx}`}
                type="button"
                className="oui-choice-btn"
                aria-pressed={active}
                disabled={disabled}
                onClick={() => toggle(val)}
              >
                <span>{opt.label}</span>
                {opt.description && (
                  <span className="oui-choice-desc">{opt.description}</span>
                )}
              </button>
            );
          })}
        </div>
        {props.allowMultiple && (
          <div className="oui-choice-footer">
            <button
              type="button"
              className="oui-action-btn oui-action-primary"
              disabled={disabled || selected.length === 0}
              onClick={() => submitValues(selected)}
            >
              {props.submitLabel || "Continue with selection"}
            </button>
          </div>
        )}
        {!turn.interactive && (
          <span className="oui-answered-note">
            {turn.reply ? `Answered: ${turn.reply}` : "Closed"}
          </span>
        )}
      </div>
    );
  },
});

const PreferenceFieldSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(["select", "chips", "checkbox", "text"]),
  options: z.array(z.string()).optional(),
  placeholder: z.string().optional(),
  defaultValue: z.string().optional(),
});

const PreferenceFormComp = defineComponent({
  name: "PreferenceForm",
  description:
    "Compact interactive preference form returning structured choices to chat when the user clicks Submit. Never auto-submits.",
  props: z.object({
    title: z.string(),
    fields: z.array(PreferenceFieldSchema),
    description: z.string().optional(),
    submitLabel: z.string().optional(),
  }),
  component: ({ props, bindSource }) => {
    const triggerAction = useTriggerAction();
    const isStreaming = useIsStreaming();
    const turn = useContext(OpenUITurnContext);
    const fields = (Array.isArray(props.fields) ? props.fields : []).slice(0, 6);
    const disabled = isStreaming || !turn.interactive;
    const formTitleId = useId();

    const [values, setValues] = useState<Record<string, string | boolean>>(() => {
      const initial: Record<string, string | boolean> = {};
      for (const f of fields) {
        if (f.kind === "checkbox") {
          initial[f.id] = f.defaultValue === "true";
        } else {
          initial[f.id] = f.defaultValue ?? f.options?.[0] ?? "";
        }
      }
      return initial;
    });

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      if (disabled) return;
      const formState: Record<string, unknown> = {};
      const readable: string[] = [];
      for (const f of fields) {
        const val = values[f.id];
        if (val !== undefined && val !== "") {
          formState[f.id] = val;
          readable.push(
            `${f.label}: ${typeof val === "boolean" ? (val ? "yes" : "no") : val}`,
          );
        }
      }
      const summary = readable.join(" · ") || props.title;
      void triggerAction(
        summary,
        undefined,
        {
          type: BuiltinActionType.ContinueConversation,
          params: {
            question: props.title,
            label: summary,
            prompt: "Apply these preferences to the next view.",
          },
        },
        () => formState,
      );
    };

    return (
      <form
        {...bindSource?.()}
        className="oui-pref-form"
        aria-labelledby={formTitleId}
        onSubmit={handleSubmit}
      >
        <div>
          <h4 id={formTitleId} className="oui-pref-title">
            {props.title}
          </h4>
          {props.description && (
            <p className="oui-pref-desc">{props.description}</p>
          )}
        </div>

        {fields.map((field) => {
          const inputId = `${formTitleId}-${field.id}`;
          const opts = (Array.isArray(field.options) ? field.options : []).slice(0, 8);
          if (field.kind === "checkbox") {
            return (
              <label key={field.id} className="oui-pref-check">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={Boolean(values[field.id])}
                  onChange={(e) =>
                    setValues((prev) => ({
                      ...prev,
                      [field.id]: e.target.checked,
                    }))
                  }
                />
                <span>{field.label}</span>
              </label>
            );
          }

          if (field.kind === "chips") {
            return (
              <div key={field.id} className="oui-pref-field">
                <span className="oui-pref-label">{field.label}</span>
                <div className="oui-pref-chips">
                  {opts.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      className="oui-pref-chip"
                      aria-pressed={values[field.id] === opt}
                      disabled={disabled}
                      onClick={() =>
                        setValues((prev) => ({ ...prev, [field.id]: opt }))
                      }
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              </div>
            );
          }

          if (field.kind === "select") {
            return (
              <div key={field.id} className="oui-pref-field">
                <label className="oui-pref-label" htmlFor={inputId}>
                  {field.label}
                </label>
                <select
                  id={inputId}
                  className="oui-pref-select"
                  disabled={disabled}
                  value={String(values[field.id] ?? "")}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, [field.id]: e.target.value }))
                  }
                >
                  {opts.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            );
          }

          return (
            <div key={field.id} className="oui-pref-field">
              <label className="oui-pref-label" htmlFor={inputId}>
                {field.label}
              </label>
              <input
                id={inputId}
                type="text"
                maxLength={200}
                className="oui-pref-input"
                disabled={disabled}
                placeholder={field.placeholder}
                value={String(values[field.id] ?? "")}
                onChange={(e) =>
                  setValues((prev) => ({ ...prev, [field.id]: e.target.value }))
                }
              />
            </div>
          );
        })}

        <div className="oui-choice-footer">
          <button
            type="submit"
            className="oui-action-btn oui-action-primary"
            disabled={disabled}
          >
            {props.submitLabel || "Apply preferences"}
          </button>
          {!turn.interactive && (
            <span className="oui-answered-note">
              {turn.reply ? `Submitted: ${turn.reply}` : "Closed"}
            </span>
          )}
        </div>
      </form>
    );
  },
});

const ActionItemSchema = z.object({
  label: z.string(),
  prompt: z.string(),
  variant: z.enum(["primary", "secondary"]).optional(),
});

const ActionBarComp = defineComponent({
  name: "ActionBar",
  description:
    "Row of concise follow-up buttons that send a user-initiated prompt back into chat. Only sends messages when clicked.",
  props: z.object({
    actions: z.array(ActionItemSchema),
  }),
  component: ({ props, bindSource }) => {
    const triggerAction = useTriggerAction();
    const isStreaming = useIsStreaming();
    const turn = useContext(OpenUITurnContext);
    const disabled = isStreaming || !turn.allowFollowUps;
    const actions = (Array.isArray(props.actions) ? props.actions : []).slice(0, 5);

    return (
      <div {...bindSource?.()} className="oui-actions">
        {actions.map((act, idx) => (
          <button
            key={`${act.label}-${idx}`}
            type="button"
            className={`oui-action-btn${act.variant === "primary" ? " oui-action-primary" : ""}`}
            disabled={disabled}
            onClick={() => {
              if (disabled) return;
              void triggerAction(act.label, undefined, {
                type: BuiltinActionType.ContinueConversation,
                params: {
                  label: act.label,
                  prompt: act.prompt,
                },
              });
            }}
          >
            {act.label}
          </button>
        ))}
      </div>
    );
  },
});

/* -------------------------------------------------------------------------- */
/* Composable Layout Containers (DAG-acyclic for clean JSON schema)            */
/* -------------------------------------------------------------------------- */

const LeafUnion = z.union([
  TextComp.ref,
  CalloutComp.ref,
  QuoteComp.ref,
  MetricComp.ref,
  BarChartComp.ref,
  LineChartComp.ref,
  BreakdownBarComp.ref,
  SparkCompareComp.ref,
  TableComp.ref,
  ComparisonComp.ref,
  TimelineComp.ref,
  StepsComp.ref,
  ChoiceGroupComp.ref,
  PreferenceFormComp.ref,
  ActionBarComp.ref,
]);

const MetricRowComp = defineComponent({
  name: "MetricRow",
  description: "Horizontal hairline-bounded row of 2 to 4 Metric items.",
  props: z.object({
    items: z.array(MetricComp.ref),
  }),
  component: ({ props, renderNode, bindSource }) => (
    <div {...bindSource?.()} className="oui-metric-row">
      {renderNode(props.items)}
    </div>
  ),
});

const ColumnsComp = defineComponent({
  name: "Columns",
  description:
    "Responsive 2- or 3-column grid that stacks cleanly on narrow split panes and mobile viewports.",
  props: z.object({
    items: z.array(LeafUnion),
    count: z.enum(["2", "3"]).optional(),
  }),
  component: ({ props, renderNode, bindSource }) => (
    <div
      {...bindSource?.()}
      className={`oui-columns${props.count === "3" ? " oui-columns-3" : ""}`}
    >
      {renderNode(props.items)}
    </div>
  ),
});

const SectionChildUnion = z.union([
  MetricRowComp.ref,
  ColumnsComp.ref,
  TextComp.ref,
  CalloutComp.ref,
  QuoteComp.ref,
  MetricComp.ref,
  BarChartComp.ref,
  LineChartComp.ref,
  BreakdownBarComp.ref,
  SparkCompareComp.ref,
  TableComp.ref,
  ComparisonComp.ref,
  TimelineComp.ref,
  StepsComp.ref,
  ChoiceGroupComp.ref,
  PreferenceFormComp.ref,
  ActionBarComp.ref,
]);

const SectionComp = defineComponent({
  name: "Section",
  description:
    "Editorial hairline-separated section with optional title, eyebrow, and summary. Prefer this over boxed cards.",
  props: z.object({
    children: z.array(SectionChildUnion),
    title: z.string().optional(),
    eyebrow: z.string().optional(),
    summary: z.string().optional(),
  }),
  component: ({ props, renderNode, bindSource }) => (
    <section {...bindSource?.()} className="oui-section">
      {(props.eyebrow || props.title || props.summary) && (
        <header className="oui-section-head">
          {props.eyebrow && <span className="oui-eyebrow">{props.eyebrow}</span>}
          {props.title && <h4 className="oui-section-title">{props.title}</h4>}
          {props.summary && (
            <p className="oui-section-summary">{props.summary}</p>
          )}
        </header>
      )}
      <div className="oui-section-body">{renderNode(props.children)}</div>
    </section>
  ),
});

const StackChildUnion = z.union([
  SectionComp.ref,
  MetricRowComp.ref,
  ColumnsComp.ref,
  TextComp.ref,
  CalloutComp.ref,
  QuoteComp.ref,
  MetricComp.ref,
  BarChartComp.ref,
  LineChartComp.ref,
  BreakdownBarComp.ref,
  SparkCompareComp.ref,
  TableComp.ref,
  ComparisonComp.ref,
  TimelineComp.ref,
  StepsComp.ref,
  ChoiceGroupComp.ref,
  PreferenceFormComp.ref,
  ActionBarComp.ref,
]);

const StackComp = defineComponent({
  name: "Stack",
  description:
    "Root layout container stacking sections, metrics, charts, tables, comparisons, timelines, and interactive choices.",
  props: z.object({
    children: z.array(StackChildUnion),
    gap: z.enum(["sm", "md", "lg"]).optional(),
    direction: z.enum(["column", "row", "wrap"]).optional(),
    align: z.enum(["stretch", "center", "end"]).optional(),
  }),
  component: ({ props, bindSource }) => {
    const renderNode = useRenderNode();
    const gap = props.gap ?? "md";
    const direction = props.direction ?? "column";
    const align = props.align ?? "stretch";
    const cls = [
      "oui-stack",
      direction !== "column" ? `oui-stack-${direction}` : "",
      `oui-gap-${gap}`,
      align !== "stretch" ? `oui-align-${align}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    return (
      <div {...bindSource?.()} className={`oui-root ${cls}`}>
        {renderNode(props.children) as ReactNode}
      </div>
    );
  },
});

export const siftOpenUILibrary = createLibrary({
  root: "Stack",
  id: "sift-pilot-openui",
  components: [
    StackComp,
    SectionComp,
    ColumnsComp,
    MetricRowComp,
    MetricComp,
    TextComp,
    CalloutComp,
    QuoteComp,
    BarChartComp,
    LineChartComp,
    BreakdownBarComp,
    SparkCompareComp,
    TableComp,
    ComparisonComp,
    TimelineComp,
    StepsComp,
    ChoiceGroupComp,
    PreferenceFormComp,
    ActionBarComp,
  ],
  componentGroups: [
    {
      name: "Layout",
      components: ["Stack", "Section", "Columns", "MetricRow"],
      notes: [
        "Always start programs with `root = Stack([...])`.",
        "Compose clean hairline `Section` blocks instead of boxed card walls.",
      ],
    },
    {
      name: "Editorial",
      components: ["Text", "Callout", "Quote"],
      notes: [
        "Keep prose tight and scannable.",
        "Use `Callout` tone `caution` or `gap` whenever numbers are illustrative or unverified.",
      ],
    },
    {
      name: "Data & Visuals",
      components: [
        "Metric",
        "BarChart",
        "LineChart",
        "BreakdownBar",
        "SparkCompare",
        "Table",
        "Comparison",
      ],
      notes: [
        "Choose charts for patterns, `Table` for exact values, `Comparison` for side-by-side criteria.",
      ],
    },
    {
      name: "Sequence",
      components: ["Timeline", "Steps"],
    },
    {
      name: "Interactive",
      components: ["ChoiceGroup", "PreferenceForm", "ActionBar"],
      notes: [
        "Ask one focused question when a user choice materially changes the next view.",
      ],
    },
  ],
});

export const SIFT_OPENUI_EXAMPLES = [
  [
    'root = Stack([title, summary, metrics, chartSec, compareSec, next], "md")',
    'title = Text("Evidence independence overview", "heading")',
    'summary = Text("Two papers can appear to reinforce each other while relying on the same underlying observation.", "lead")',
    'metrics = MetricRow([m1, m2, m3])',
    'm1 = Metric("Papers reviewed", "2", "illustrative", "Original + reanalysis")',
    'm2 = Metric("Shared transits", "1", "overlap", "Reused MIRI dataset", true)',
    'm3 = Metric("Independent replications", "0", "gap", "Needs separate run")',
    'chartSec = Section([bars, note], "Observation overlap", "Distribution")',
    'bars = BarChart("Counts by evidence layer", [{label: "Published papers", value: 2}, {label: "Analytical routes", value: 2}, {label: "Distinct observations", value: 1, highlight: true}], "items", "horizontal", "Illustrative comparison")',
    'note = Callout("Unverified preview", "Counts above are illustrative unless linked to an executed Sift run receipt.", "caution")',
    'compareSec = Section([comp], "Original vs reanalysis", "Contrast")',
    'comp = Comparison("Key differences", "Original paper", "Reanalysis", [{criterion: "Dataset", left: "Single MIRI transit", right: "Same MIRI transit", advantage: "tie"}, {criterion: "Claim strength", left: "Stronger biosignature hint", right: "More cautious interpretation", advantage: "right"}], "Illustrative", "Illustrative", "Same input observation means this is reanalysis, not independent confirmation.")',
    'next = ChoiceGroup("Which angle should we inspect next?", [{label: "Drop the shared transit", description: "See what survives without the overlapping observation"}, {label: "Compare methods timeline", description: "Step through how the analyses diverged"}, {label: "Show exact comparison table", description: "Compact tabular view of claims and gaps"}], "Pick one to continue the conversation.")',
  ].join("\n"),
  [
    'root = Stack([head, prefs, actions], "md")',
    'head = Text("Customize your comparison", "heading")',
    'prefs = PreferenceForm("What matters most?", [{id: "focus", label: "Primary lens", kind: "chips", options: ["Independence", "Methods", "Counterevidence"], defaultValue: "Independence"}, {id: "depth", label: "Detail level", kind: "select", options: ["Brief summary", "Structured table", "Full comparison"], defaultValue: "Structured table"}, {id: "gaps", label: "Highlight explicit evidence gaps", kind: "checkbox", defaultValue: "true"}], "Choices return to this chat as context and never run external actions.", "Build view")',
    'actions = ActionBar([{label: "Draft verification checklist", prompt: "Propose a concise verification checklist using Steps.", variant: "secondary"}, {label: "Plot illustrative trend", prompt: "Show a LineChart contrasting claimed confidence vs independent observations.", variant: "secondary"}])',
  ].join("\n"),
];

export function buildSiftLibraryPrompt(): string {
  return siftOpenUILibrary.prompt({
    preamble: [
      "You are Sift's live research interface generator.",
      "Respond ONLY with valid raw OpenUI Lang statements — no markdown code fences (no ```), no explanatory prose outside statements, no HTML.",
      "Compose crisp, restrained, editorial views using Sift's component library to fit the user's request.",
      "Never fabricate verified facts, DOIs, quotes, page numbers, timestamps, or scientific results. Explicitly label any hypothetical, example, or background figure as illustrative/unverified using Callout or metric notes.",
    ].join(" "),
    additionalRules: [
      "Always start with `root = Stack([...])` using positional arguments matching each component's exact parameter order.",
      "Syntax: one statement per line, `identifier = Component(arg1, arg2, ...)`. Strings use double quotes. Arrays use `[a, b]`. Objects use `{key: value}`. Booleans are `true`/`false`. Forward references are allowed.",
      "Never emit `Query(...)`, `Mutation(...)`, `$variables`, `@functions`, URLs, HTML tags, scripts, or markdown fences.",
      "Omit trailing optional arguments or pass `null` only for skipped middle optional arguments.",
      "Use visual hierarchy instead of wall-of-cards: combine a concise `Text` heading/lead, `MetricRow`, one or two visuals (`BarChart`, `LineChart`, `BreakdownBar`, `SparkCompare`, `Table`, `Comparison`, `Timeline`, `Steps`), an honest `Callout` when data is illustrative or unverified, and optionally `ChoiceGroup`, `PreferenceForm`, or `ActionBar` for useful follow-ups.",
      "Keep text tight and readable on narrow split panes and mobile screens. Use at most ~12–20 statements per response.",
    ],
    examples: SIFT_OPENUI_EXAMPLES,
    toolCalls: false,
    bindings: false,
    builtinFunctions: false,
  });
}

export const SIFT_OPENUI_LIBRARY_PROMPT = buildSiftLibraryPrompt();
