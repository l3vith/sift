import { BuiltinActionType, type ActionEvent } from "@openuidev/react-lang";

export const OPENUI_ENDPOINT = "/api/pilot/openui";
export const MAX_HISTORY_TURNS = 4;
export const MAX_HISTORY_ENTRY_CHARS = 4000;
export const MAX_LIBRARY_PROMPT_CHARS = 48000;
export const MAX_INPUT_CHARS = 1000;
export const MAX_STREAM_CHARS = 128000;
export const OPENUI_TIMEOUT_MS = 65000;

export type PilotMode = "openui" | "agui" | "sample";

export type OpenUITurnStatus = "streaming" | "done" | "stopped" | "error";

export interface OpenUIHistoryItem {
  mode: PilotMode;
  input: string;
  response?: string;
  reply?: string;
  status?: OpenUITurnStatus;
}

export interface OpenUIPayload {
  input: string;
  history: string[];
  libraryPrompt: string;
}

export interface OpenUIStreamOptions {
  input: string;
  history: string[];
  libraryPrompt: string;
  signal?: AbortSignal;
  onDelta: (delta: string, accumulated: string) => void;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface FormattedOpenUIAction {
  /** Short user-facing bubble text shown in chat. */
  label: string;
  /** Context-rich prompt sent back to POST /api/pilot/openui (<= MAX_INPUT_CHARS). */
  input: string;
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return text.slice(0, maxChars);
  return text.slice(0, maxChars - 1) + "…";
}

function sanitizeText(value: unknown, maxChars: number): string {
  if (typeof value !== "string") return "";
  return truncate(value.replace(/\u0000/g, "").trim(), maxChars);
}

/**
 * Build up to 4 recent Codex-only OpenUI history entries, each <= 4000 chars.
 * Sample and AG-UI turns are excluded so the OpenUI backend sees only OpenUI turns.
 */
export function buildOpenUIHistory(turns: OpenUIHistoryItem[]): string[] {
  const codexTurns = turns
    .filter(
      (t) =>
        t.mode === "openui" &&
        t.status !== "streaming" &&
        t.status !== "error" &&
        Boolean(t.input.trim() || t.response?.trim() || t.reply?.trim()),
    )
    .slice(-MAX_HISTORY_TURNS);

  return codexTurns.map((turn) => {
    const base = {
      user: sanitizeText(turn.input, 800),
      openui: sanitizeText(turn.response ?? "", 2800),
      ...(turn.reply ? { selection: sanitizeText(turn.reply, 400) } : {}),
      ...(turn.status === "stopped" ? { status: "stopped" } : {}),
    };
    let serialized = JSON.stringify(base);
    if (serialized.length <= MAX_HISTORY_ENTRY_CHARS) return serialized;

    const budget = Math.max(
      200,
      MAX_HISTORY_ENTRY_CHARS - (serialized.length - base.openui.length) - 16,
    );
    serialized = JSON.stringify({
      ...base,
      openui: truncate(base.openui, budget),
    });
    return truncate(serialized, MAX_HISTORY_ENTRY_CHARS);
  });
}

/**
 * Validate and normalize the exact backend contract for POST /api/pilot/openui.
 */
export function buildOpenUIPayload(raw: {
  input: string;
  history: string[];
  libraryPrompt: string;
}): OpenUIPayload {
  const input = sanitizeText(raw.input, MAX_INPUT_CHARS);
  if (!input) {
    throw new Error("Prompt is empty.");
  }
  const libraryPrompt = raw.libraryPrompt.replace(/\u0000/g, "");
  if (!libraryPrompt.trim()) {
    throw new Error("OpenUI library prompt is empty.");
  }
  if (libraryPrompt.length > MAX_LIBRARY_PROMPT_CHARS) {
    throw new Error(
      `OpenUI library prompt exceeds ${MAX_LIBRARY_PROMPT_CHARS} characters (${libraryPrompt.length}).`,
    );
  }
  const history = raw.history
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .slice(-MAX_HISTORY_TURNS)
    .map((item) => truncate(item.replace(/\u0000/g, ""), MAX_HISTORY_ENTRY_CHARS));

  return { input, history, libraryPrompt };
}

/**
 * Only allow ContinueConversation actions returning user choices/context to chat.
 * Blocks open_url, arbitrary schemes, and any unknown action types.
 */
export function formatOpenUIActionMessage(
  event: Pick<ActionEvent, "type" | "humanFriendlyMessage" | "params" | "formState">,
): FormattedOpenUIAction | null {
  if (event.type !== BuiltinActionType.ContinueConversation) {
    return null;
  }

  const label = sanitizeText(
    event.humanFriendlyMessage ||
      (typeof event.params?.label === "string" ? event.params.label : ""),
    240,
  );
  const rawPrompt = sanitizeText(
    typeof event.params?.prompt === "string" ? event.params.prompt : label,
    MAX_INPUT_CHARS,
  );
  const question = sanitizeText(
    typeof event.params?.question === "string" ? event.params.question : "",
    240,
  );

  const selectedValues = Array.isArray(event.params?.values)
    ? event.params.values
        .map((v) => sanitizeText(typeof v === "string" ? v : String(v ?? ""), 120))
        .filter(Boolean)
        .slice(0, 12)
    : [];

  const formSummary = formatFormState(event.formState);

  const parts: string[] = [];
  if (question) parts.push(`In response to "${question}":`);
  if (rawPrompt) parts.push(rawPrompt);
  if (selectedValues.length > 0 && !rawPrompt.includes(selectedValues.join(", "))) {
    parts.push(`Selected: ${selectedValues.join(", ")}`);
  }
  if (formSummary) {
    parts.push(`Preferences: ${formSummary}`);
  }

  const combinedInput = sanitizeText(parts.join(" "), MAX_INPUT_CHARS);
  if (!combinedInput) return null;

  return {
    label: label || truncate(combinedInput, 120),
    input: combinedInput,
  };
}

function formatFormState(formState: Record<string, unknown> | undefined): string {
  if (!formState || typeof formState !== "object") return "";
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(formState)) {
    if (pairs.length >= 10) break;
    const cleanKey = sanitizeText(key, 60);
    if (!cleanKey) continue;
    let formatted = "";
    if (Array.isArray(value)) {
      formatted = value
        .map((item) => sanitizeText(typeof item === "string" ? item : String(item ?? ""), 80))
        .filter(Boolean)
        .join(", ");
    } else if (typeof value === "boolean") {
      formatted = value ? "yes" : "no";
    } else if (typeof value === "number" && Number.isFinite(value)) {
      formatted = String(value);
    } else if (typeof value === "string") {
      formatted = sanitizeText(value, 140);
    }
    if (formatted) {
      pairs.push(`${cleanKey}=${formatted}`);
    }
  }
  return pairs.join("; ");
}

function createAbortError(message: string): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

/**
 * Streams raw OpenUI Lang UTF-8 text deltas from POST /api/pilot/openui.
 */
export async function streamOpenUI(options: OpenUIStreamOptions): Promise<string> {
  const payload = buildOpenUIPayload({
    input: options.input,
    history: options.history,
    libraryPrompt: options.libraryPrompt,
  });
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? OPENUI_TIMEOUT_MS;

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      throw createAbortError("Request stopped.");
    }
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    const response = await fetchImpl(OPENUI_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/plain",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = await response
        .text()
        .then((t) => sanitizeText(t, 200))
        .catch(() => "");
      throw new Error(
        detail
          ? `OpenUI request failed (${response.status}): ${detail}`
          : `OpenUI request failed (${response.status}).`,
      );
    }

    let accumulated = "";

    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8", { fatal: false });
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            const chunk = decoder.decode(value, { stream: true });
            if (chunk) {
              if (accumulated.length + chunk.length > MAX_STREAM_CHARS) {
                throw new Error(
                  `OpenUI response exceeded ${MAX_STREAM_CHARS} characters.`,
                );
              }
              accumulated += chunk;
              options.onDelta(chunk, accumulated);
            }
          }
        }
        const tail = decoder.decode();
        if (tail) {
          if (accumulated.length + tail.length > MAX_STREAM_CHARS) {
            throw new Error(
              `OpenUI response exceeded ${MAX_STREAM_CHARS} characters.`,
            );
          }
          accumulated += tail;
          options.onDelta(tail, accumulated);
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      const text = await response.text();
      if (text.length > MAX_STREAM_CHARS) {
        throw new Error(`OpenUI response exceeded ${MAX_STREAM_CHARS} characters.`);
      }
      if (text) {
        accumulated = text;
        options.onDelta(text, accumulated);
      }
    }

    return accumulated;
  } catch (err) {
    if (timedOut) {
      throw new Error("OpenUI response timed out.");
    }
    if (err instanceof Error && err.name === "AbortError") {
      throw createAbortError("Generation stopped.");
    }
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/**
 * Strip accidental outer markdown fences only when inspecting diagnostics;
 * raw response is still passed directly to OpenUI Renderer.
 */
export function hasMarkdownFence(text: string): boolean {
  return /^\s*```/.test(text);
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}
