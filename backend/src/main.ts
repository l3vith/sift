import http, {
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { fileURLToPath } from "node:url";
import {
  CONTRACT_ID,
  SCHEMA_VERSION,
  parseAndValidateSnapshot,
} from "./contracts.ts";

const MAX_BODY_BYTES = 1024 * 1024;

function writeJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBoundedBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers?.["content-length"];
    if (typeof contentLengthHeader === "string") {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error("BODY_TOO_LARGE"));
        return;
      }
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        fail(new Error("BODY_TOO_LARGE"));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("aborted", () => {
      fail(new Error("REQUEST_ABORTED"));
    });
    req.on("error", (err) => {
      fail(err instanceof Error ? err : new Error("REQUEST_ERROR"));
    });
  });
}

/**
 * Minimal T00 request handler exposing health and contract validation checks.
 * Route evaluation and live research endpoints arrive in T01/T04+.
 */
export async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    const method = req.method ?? "GET";
    const url = req.url ?? "/";

    if (method === "GET" && url === "/health") {
      writeJson(res, 200, {
        ok: true,
        service: "sift-backend",
        contractId: CONTRACT_ID,
        schemaVersion: SCHEMA_VERSION,
      });
      return;
    }

    if (method === "POST" && url === "/contracts/validate") {
      let rawBody = "";
      try {
        rawBody = await readBoundedBody(req);
      } catch (err) {
        if (err instanceof Error && err.message === "BODY_TOO_LARGE") {
          writeJson(res, 413, {
            ok: false,
            error: "Request body exceeds 1 MiB limit.",
          });
          return;
        }
        writeJson(res, 400, {
          ok: false,
          error: "Failed to read request body.",
        });
        return;
      }

      const result = parseAndValidateSnapshot(rawBody);
      if (!result.ok) {
        const status = result.errors.some(
          ({ code, path }) =>
            (code === "INVALID_FORMAT" && path === "$") ||
            (code === "INVALID_TYPE" && /^\$\.routes\[\d+\]\.(?:required\w+Ids|upstreamRouteIds)(?:\[\d+\])?$/.test(path)),
        ) ? 400 : 422;
        writeJson(res, status, { ok: false, errors: result.errors });
        return;
      }

      writeJson(res, 200, {
        ok: true,
        contractId: result.value.contractId,
        schemaVersion: result.value.schemaVersion,
        runId: result.value.run.id,
        mode: result.value.run.mode,
      });
      return;
    }

    writeJson(res, 404, { ok: false, error: "Not found" });
  } catch {
    writeJson(res, 500, {
      ok: false,
      error: "Internal validation handler error.",
    });
  }
}

export function createBackendServer(): http.Server {
  return http.createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      writeJson(res, 500, {
        ok: false,
        error: "Unhandled request failure.",
      });
    });
  });
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isEntrypoint) {
  const host = process.env.SIFT_HOST || "127.0.0.1";
  const port = Number(process.env.SIFT_PORT || "8787");
  const server = createBackendServer();
  server.listen(port, host, () => {
    console.log(`sift-backend listening on http://${host}:${port}`);
  });
}
