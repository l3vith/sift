import { randomUUID } from "node:crypto";

export interface TelemetrySpanEvent {
  action: string;
  startMs: number;
  endMs: number;
  status: string;
  count?: number;
}

export interface TelemetryFinishResult {
  status: "sent" | "missing_credentials" | "failed";
  traceId: string;
  events: unknown[];
}

export interface TelemetryClient {
  span(event: TelemetrySpanEvent): void;
  finish(): Promise<TelemetryFinishResult>;
  traceId: string;
}

export type TelemetryFactory = (runId: string) => TelemetryClient;

function createFallbackTelemetry(
  runId: string,
  reasonStatus: "missing_credentials" | "failed",
): TelemetryClient {
  const traceId = `trace:${runId}:${randomUUID().slice(0, 8)}`;
  const events: TelemetrySpanEvent[] = [];

  return {
    traceId,
    span(event: TelemetrySpanEvent) {
      events.push({
        action: event.action,
        startMs: Math.trunc(event.startMs),
        endMs: Math.trunc(event.endMs),
        status: event.status,
        ...(event.count !== undefined ? { count: event.count } : {}),
      });
    },
    async finish(): Promise<TelemetryFinishResult> {
      return {
        status: reasonStatus,
        traceId,
        events: [
          ...events,
          {
            action: "telemetry_status",
            startMs: Date.now(),
            endMs: Date.now(),
            status: reasonStatus,
          },
        ],
      };
    },
  };
}

/**
 * Loads the concurrently owned `./telemetry.ts` module if present.
 * Never fabricates `sent` status when telemetry module or credentials are missing.
 */
export async function initTelemetry(
  runId: string,
  injectedFactory?: TelemetryFactory,
): Promise<TelemetryClient> {
  if (injectedFactory) {
    try {
      return injectedFactory(runId);
    } catch {
      return createFallbackTelemetry(runId, "failed");
    }
  }

  try {
    const ext = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
    const modUrl = new URL(`./telemetry${ext}`, import.meta.url).href;
    const mod = (await import(modUrl)) as {
      createTelemetry?: TelemetryFactory;
    };
    if (typeof mod.createTelemetry !== "function") {
      return createFallbackTelemetry(runId, "failed");
    }
    return mod.createTelemetry(runId);
  } catch {
    const hasFiCreds =
      Boolean(process.env.FI_API_KEY?.trim()) &&
      Boolean(process.env.FI_SECRET_KEY?.trim());
    return createFallbackTelemetry(
      runId,
      hasFiCreds ? "failed" : "missing_credentials",
    );
  }
}
