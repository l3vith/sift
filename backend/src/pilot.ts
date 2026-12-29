import { execFile } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["view", "question", "options"],
  properties: {
    view: {
      type: "string",
      enum: [
        "Chart",
        "Table",
        "Graph",
        "Hide original paper",
        "Exclude shared transit",
        "Ask",
      ],
    },
    question: { type: "string" },
    options: { type: "array", items: { type: "string" } },
  },
};
let busy = false;
export async function pilot(body: string) {
  const { input, history } = JSON.parse(body);
  if (
    typeof input !== "string" ||
    !input.trim() ||
    input.length > 1000 ||
    !Array.isArray(history) ||
    history.length > 8 ||
    history.some((x) => typeof x !== "string" || x.length > 4000)
  )
    throw Error("invalid");
  if (busy) throw Error("busy");
  const dir = await mkdtemp(join(tmpdir(), "sift-"));
  try {
    if (busy) throw Error("busy");
    busy = true;
    try {
      await writeFile(join(dir, "schema.json"), JSON.stringify(schema));
      const prompt =
        `You control Sift's sample evidence viewer. Choose Chart or Table for baseline counts of papers, analyses and transits, Graph for their dependencies, Hide original paper or Exclude shared transit for simulations. The only dataset is K2-18 b. Prefer a useful visual even when the user never asks for one. Default to Chart for overviews and quantities, Graph for relationships or independence, Table for exact values. Honor explicit format requests. Never ask just to choose a format unless explicitly asked. Choose Ask when a missing substantive decision changes the result (such as which evidence to exclude), or the user requests clarification. Ask one relevant question with 2-4 short distinct options. Use previous replies to resolve the request. If unsupported explain the limit in the question and offer supported alternatives. Never invent evidence or use tools. For views leave question and options empty. Conversation as JSON: ` +
        JSON.stringify({ history, input });
      const output = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          "codex",
          [
            "exec",
            "--ephemeral",
            "--skip-git-repo-check",
            "--ignore-user-config",
            "--ignore-rules",
            "--sandbox",
            "read-only",
            "--disable",
            "shell_tool",
            "-c",
            'web_search="disabled"',
            "--output-schema",
            "schema.json",
            "-",
          ],
          { cwd: dir, timeout: 60000, maxBuffer: 512000 },
          (err, out) => (err ? reject(err) : resolve(out)),
        );
        child.stdin?.on("error", reject);
        child.stdin?.end(prompt);
      });
      const { view, question, options } = JSON.parse(output);
      const toolCallId = randomUUID();
      return [
        {
          type: "TOOL_CALL_START",
          toolCallId,
          toolCallName: view === "Ask" ? "ask" : "visualize",
        },
        {
          type: "TOOL_CALL_ARGS",
          toolCallId,
          delta: JSON.stringify(
            view === "Ask" ? { question, options } : { view },
          ),
        },
        { type: "TOOL_CALL_END", toolCallId },
      ];
    } finally {
      busy = false;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
