import {
  EventType,
  type ToolCallStartEvent,
  type ToolCallArgsEvent,
  type ToolCallEndEvent,
  type ToolCallResultEvent,
} from "@ag-ui/core";
export type View =
  | "Chart"
  | "Graph"
  | "Table"
  | "Hide original paper"
  | "Exclude shared transit";
export type Widget =
  | { name: "ask"; question: string; options: string[] }
  | { name: "visualize"; view: View };
type Call = [ToolCallStartEvent, ...ToolCallArgsEvent[], ToolCallEndEvent];
export function readCall(events: Call): Widget {
  const first = events[0],
    last = events[events.length - 1];
  if (
    first.type !== EventType.TOOL_CALL_START ||
    last.type !== EventType.TOOL_CALL_END ||
    !first.toolCallId ||
    events.some((e) => e.toolCallId !== first.toolCallId)
  )
    throw Error("Incomplete call");
  let raw = "";
  for (const e of events.slice(1, -1)) {
    if (
      e.type !== EventType.TOOL_CALL_ARGS ||
      typeof e.delta !== "string" ||
      raw.length + e.delta.length > 4000
    )
      throw Error("Invalid arguments");
    raw += e.delta;
  }
  const a = JSON.parse(raw);
  const name = first.toolCallName;
  if (
    name === "visualize" &&
    [
      "Chart",
      "Graph",
      "Table",
      "Hide original paper",
      "Exclude shared transit",
    ].includes(a.view)
  )
    return { name, view: a.view };
  if (
    name === "ask" &&
    typeof a.question === "string" &&
    a.question.trim() &&
    Array.isArray(a.options) &&
    a.options.length <= 6 &&
    a.options.every((v: unknown) => typeof v === "string" && v.trim())
  )
    return { name, question: a.question, options: a.options };
  throw Error("Unsupported pilot request");
}
export function answer(
  toolCallId: string,
  content: string,
): ToolCallResultEvent {
  return {
    type: EventType.TOOL_CALL_RESULT,
    toolCallId,
    messageId: toolCallId + "-reply",
    role: "tool",
    content,
  };
}
// shortcut: local sample emits the same tool calls until T04 supplies a live stream.
export function sample(input: string, toolCallId: string) {
  const view = /ask me|ask first/i.test(input)
    ? null
    : /hide original paper/i.test(input)
      ? "Hide original paper"
      : /exclude shared transit/i.test(input)
        ? "Exclude shared transit"
        : /stress|remove|exclude|what if/i.test(input)
          ? null
          : /table|rows|exact values/i.test(input)
            ? "Table"
            : /graph|network|link|dependen|relationship|shared|independent/i.test(
                  input,
                )
              ? "Graph"
              : /chart|bar|visualiz|overview|how many|count|papers|analyses|transits|evidence|summar/i.test(
                    input,
                  )
                ? "Chart"
                : null;
  return readCall([
    {
      type: EventType.TOOL_CALL_START,
      toolCallId,
      toolCallName: view ? "visualize" : "ask",
    },
    {
      type: EventType.TOOL_CALL_ARGS,
      toolCallId,
      delta: JSON.stringify(
        view
          ? { view }
          : /stress|remove|exclude|what if/i.test(input)
            ? {
                question:
                  "Which evidence should I set aside for this simulation?",
                options: ["Hide original paper", "Exclude shared transit"],
              }
            : {
                question: "How should I show the sample evidence?",
                options: ["Chart", "Graph", "Table"],
              },
      ),
    },
    { type: EventType.TOOL_CALL_END, toolCallId },
  ]);
}
