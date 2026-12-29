import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import zlib from "node:zlib";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import {
  fetchSource,
  isPublicAddress,
  FetchSourceError,
  FETCH_LIMITS,
  type FetchSourceErrorCode,
} from "../src/fetchSource.ts";

// Deterministic offline harness: intercepts dns.promises.lookup and http/https.request
// on the CJS exports objects (same objects `node:http`, `node:https`, `node:dns` expose to ESM).
// No real sockets or DNS queries are used by these tests.

type DnsAnswer = { address: string; family: number };
type DnsEntry = DnsAnswer[] | Error | (() => Promise<DnsAnswer[]>);

type FakeIncoming = Readable & {
  statusCode?: number;
  headers?: Record<string, unknown>;
};

interface FakeReply {
  status?: number;
  headers?: Record<string, string | string[] | undefined>;
  body?: Buffer | string;
  chunks?: Array<Buffer | string>;
  /** Socket peer address to report on res.socket (null omits remoteAddress). */
  remoteAddress?: string | null;
  noLocation?: boolean;
  location?: string;
  /** Delay in ms before headers are delivered. */
  headerDelayMs?: number;
  /** Delay between body chunks in ms; if omitted, body is pushed right after headers. */
  chunkIntervalMs?: number;
  /** Never deliver headers (simulates stalled server). */
  hangBeforeHeaders?: boolean;
  /** Push only this many chunks, then leave body open (simulates stalled mid-body). */
  hangAfterChunks?: number;
  /** Emit 'aborted' after this many chunks (simulates premature disconnect). */
  abortAfterChunks?: number;
  /** Socket failure before any response. */
  socketError?: Error & { code?: string };
  /** Stream failure mid-body. */
  midStreamError?: Error & { code?: string };
  /** Inspect the custom `lookup` passed to http(s).request. */
  inspectLookup?: (
    lookup: NonNullable<http.RequestOptions["lookup"]>,
    hostname: string,
  ) => Promise<void>;
}

interface RecordedCall {
  protocol: string;
  options: http.RequestOptions;
  req: EventEmitter & { destroyed: boolean; end: () => unknown; destroy: () => unknown };
  res?: FakeIncoming;
  chunksPushed: number;
}

interface MockState {
  dnsMap: Map<string, DnsEntry>;
  dnsCalls: string[];
  calls: RecordedCall[];
  replyFor: (call: RecordedCall, url: URL) => FakeReply;
  activeInFlight: number;
  activeByOrigin: Map<string, number>;
  peakInFlight: number;
  peakInFlightByOrigin: number;
}

const DEFAULT_PUBLIC_IP = "93.184.216.34";

function callLookup(
  lookup: NonNullable<http.RequestOptions["lookup"]>,
  hostname: string,
  opts: Record<string, unknown>,
) {
  return new Promise<{ address: string | dns.LookupAddress[]; family?: number }>(
    (resolve, reject) => {
      lookup(hostname, opts, (err, address, family) => {
        if (err) reject(err);
        else resolve({ address, family });
      });
    },
  );
}

function installMocks(
  t: TestContext,
  initial?: {
    dns?: Record<string, DnsEntry>;
    replyFor?: (call: RecordedCall, url: URL) => FakeReply;
  },
): MockState {
  const state: MockState = {
    dnsMap: new Map(Object.entries(initial?.dns ?? {})),
    dnsCalls: [],
    calls: [],
    replyFor:
      initial?.replyFor ??
      (() => ({
        status: 200,
        headers: { "content-type": "application/pdf" },
        body: Buffer.from("%PDF-1.7\nmock-pdf-body\n%%EOF\n"),
      })),
    activeInFlight: 0,
    activeByOrigin: new Map<string, number>(),
    peakInFlight: 0,
    peakInFlightByOrigin: 0,
  };

  t.mock.method(dns.promises, "lookup", async (hostname: string) => {
    const key = String(hostname).replace(/\.$/, "").toLowerCase();
    state.dnsCalls.push(key);
    const entry = state.dnsMap.get(key);
    if (!entry) return [{ address: DEFAULT_PUBLIC_IP, family: 4 }];
    if (entry instanceof Error) throw entry;
    if (typeof entry === "function") return entry();
    return entry;
  });

  const makeFakeRequest = (protocol: string) => {
    return (
      options: http.RequestOptions,
      callback?: (res: FakeIncoming) => void,
    ) => {
      const req = new EventEmitter() as unknown as RecordedCall["req"];
      let ended = false;
      let destroyed = false;
      let counted = false;

      const record: RecordedCall = {
        protocol,
        options,
        req,
        chunksPushed: 0,
      };
      state.calls.push(record);

      const originKey = `${protocol}//${options.hostname}:${options.port}`;

      const enterInFlight = () => {
        if (counted) return;
        counted = true;
        state.activeInFlight += 1;
        state.peakInFlight = Math.max(state.peakInFlight, state.activeInFlight);
        const nextOrigin = (state.activeByOrigin.get(originKey) ?? 0) + 1;
        state.activeByOrigin.set(originKey, nextOrigin);
        state.peakInFlightByOrigin = Math.max(state.peakInFlightByOrigin, nextOrigin);
      };

      const leaveInFlight = () => {
        if (!counted) return;
        counted = false;
        state.activeInFlight -= 1;
        const nextOrigin = (state.activeByOrigin.get(originKey) ?? 1) - 1;
        if (nextOrigin <= 0) state.activeByOrigin.delete(originKey);
        else state.activeByOrigin.set(originKey, nextOrigin);
      };

      (req as unknown as { aborted: boolean }).aborted = false;
      req.destroyed = false;
      req.end = () => {
        ended = true;
        return req;
      };
      req.destroy = () => {
        if (destroyed) return req;
        destroyed = true;
        req.destroyed = true;
        (req as unknown as { aborted: boolean }).aborted = true;
        leaveInFlight();
        queueMicrotask(() => req.emit("close"));
        return req;
      };

      const url = new URL(
        `${protocol}//${options.hostname}:${options.port}${options.path ?? "/"}`,
      );

      queueMicrotask(() => {
        if (!ended || destroyed) return;
        const reply = state.replyFor(record, url);

        if (reply.socketError) {
          enterInFlight();
          queueMicrotask(() => {
            if (!destroyed) req.emit("error", reply.socketError);
          });
          return;
        }

        if (reply.hangBeforeHeaders) return; // waits for fetchSource timeout/abort

        const timer = setTimeout(() => {
          void (async () => {
            if (destroyed) return;

            const hostForLookup = String(options.hostname ?? "");
            const configuredPeer = reply.remoteAddress;
            let peer =
              configuredPeer !== undefined
                ? configuredPeer
                : netIsIpLiteral(hostForLookup)
                  ? hostForLookup
                  : DEFAULT_PUBLIC_IP;

            if (typeof options.lookup === "function") {
              const lookedUp = await callLookup(options.lookup, hostForLookup, {
                family: 0,
              });
              if (typeof lookedUp.address === "string") {
                peer = lookedUp.address;
              }
              if (reply.inspectLookup) {
                await reply.inspectLookup(options.lookup, hostForLookup);
              }
            }
            if (destroyed) return;

            enterInFlight();
            const res = new Readable({ read() {} }) as FakeIncoming;
            res.statusCode = reply.status ?? 200;
            const headers: Record<string, string | string[] | undefined> = {
              ...(reply.headers ?? {}),
            };
            if (reply.location !== undefined && headers.location === undefined) {
              headers.location = reply.location;
            }
            if (reply.noLocation) delete headers.location;
            res.headers = headers;

            if (peer !== null) {
              (res as unknown as { socket: { remoteAddress: string } }).socket = {
                remoteAddress: peer,
              };
            } else {
              (res as unknown as { socket: undefined }).socket = undefined;
            }

            record.res = res;
            res.once("end", leaveInFlight);
            res.once("close", leaveInFlight);
            res.once("error", leaveInFlight);
            req.once("close", leaveInFlight);

            (callback ?? (() => undefined))(res);

            const chunks: Array<Buffer | string> = [];
            if (reply.body !== undefined) chunks.push(reply.body);
            else if (reply.chunks !== undefined) chunks.push(...reply.chunks);

            const pushOne = (chunk: Buffer | string) => {
              if (res.destroyed || req.destroyed) return false;
              record.chunksPushed += 1;
              res.push(chunk);
              return !res.destroyed && !req.destroyed;
            };

            if (reply.chunkIntervalMs !== undefined && reply.chunkIntervalMs > 0) {
              let i = 0;
              const step = () => {
                if (res.destroyed || req.destroyed) return;
                if (reply.abortAfterChunks !== undefined && i >= reply.abortAfterChunks) {
                  res.emit("aborted");
                  res.destroy();
                  return;
                }
                const limit =
                  reply.hangAfterChunks !== undefined
                    ? Math.min(chunks.length, reply.hangAfterChunks)
                    : chunks.length;
                if (i < limit) {
                  if (!pushOne(chunks[i])) return;
                  i += 1;
                  timer2 = setTimeout(step, reply.chunkIntervalMs);
                  return;
                }
                if (reply.hangAfterChunks !== undefined) return; // stall open body
                if (reply.midStreamError) res.destroy(reply.midStreamError);
                else if (!res.destroyed) res.push(null);
              };
              let timer2 = setTimeout(step, reply.chunkIntervalMs);
              void timer2;
              return;
            }

            let pushed = 0;
            for (const chunk of chunks) {
              if (reply.hangAfterChunks !== undefined && pushed >= reply.hangAfterChunks) {
                return;
              }
              if (reply.abortAfterChunks !== undefined && pushed >= reply.abortAfterChunks) {
                res.emit("aborted");
                res.destroy();
                return;
              }
              if (!pushOne(chunk)) return;
              pushed += 1;
            }

            if (reply.hangAfterChunks !== undefined && pushed >= reply.hangAfterChunks) {
              return; // stalled body
            }
            if (reply.abortAfterChunks !== undefined && pushed >= reply.abortAfterChunks) {
              res.emit("aborted");
              res.destroy();
              return;
            }
            if (reply.midStreamError) {
              res.destroy(reply.midStreamError);
              return;
            }
            if (!res.destroyed) res.push(null);
          })().catch((err: unknown) => {
            if (!req.destroyed) req.emit("error", err);
          });
        }, reply.headerDelayMs ?? 0);
        void timer;
      });

      return req;
    };
  };

  t.mock.method(http, "request", makeFakeRequest("http:"));
  t.mock.method(https, "request", makeFakeRequest("https:"));

  return state;
}

function netIsIpLiteral(host: string): boolean {
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(":");
}

async function expectFetchError(
  promise: Promise<unknown>,
  code: FetchSourceErrorCode,
): Promise<FetchSourceError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  assert.ok(
    caught instanceof FetchSourceError,
    `Expected FetchSourceError(${code}), got ${String(caught)}`,
  );
  assert.equal(caught.name, "FetchSourceError");
  assert.equal(caught.code, code, `Unexpected error message: ${caught.message}`);
  return caught;
}

const PDF_BODY = Buffer.from(
  "%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n",
  "latin1",
);
const HTML_BODY = Buffer.from(
  "<!doctype html><html><head><title>T</title></head><body><h1>Hi</h1></body></html>",
  "utf8",
);

// ---------------------------------------------------------------------------
// 1. URL, scheme, credentials, port, host validation (broken URLs)
// ---------------------------------------------------------------------------

test("rejects broken URLs, unsupported schemes, credentials, ports and local hosts without DNS or sockets", async (t) => {
  const state = installMocks(t);

  const cases: Array<[string, FetchSourceErrorCode]> = [
    ["", "INVALID_URL"],
    ["   ", "INVALID_URL"],
    ["not a url", "INVALID_URL"],
    ["/relative/path", "INVALID_URL"],
    ["https://", "INVALID_URL"],
    ["http://", "INVALID_URL"],
    [`https://example.com/${"a".repeat(FETCH_LIMITS.maxUrlLength)}`, "INVALID_URL"],
    ["https://example.com/\u0000bad", "INVALID_URL"],
    ["https://example.com/\npath", "INVALID_URL"],
    ["ftp://example.com/file.pdf", "UNSUPPORTED_SCHEME"],
    ["file:///etc/passwd", "UNSUPPORTED_SCHEME"],
    ["data:text/html,<script>alert(1)</script>", "UNSUPPORTED_SCHEME"],
    ["javascript:alert(1)", "UNSUPPORTED_SCHEME"],
    ["gopher://example.com/", "UNSUPPORTED_SCHEME"],
    ["ws://example.com/socket", "UNSUPPORTED_SCHEME"],
    ["https://user:pass@example.com/doc", "CREDENTIALS_FORBIDDEN"],
    ["https://user@example.com/doc", "CREDENTIALS_FORBIDDEN"],
    ["https://:@example.com/doc", "CREDENTIALS_FORBIDDEN"],
    ["http://user:pass@127.0.0.1/", "CREDENTIALS_FORBIDDEN"],
    ["http://example.com:8080/doc", "PORT_FORBIDDEN"],
    ["https://example.com:8443/doc", "PORT_FORBIDDEN"],
    ["http://example.com:22/doc", "PORT_FORBIDDEN"],
    ["http://example.com:25/doc", "PORT_FORBIDDEN"],
    ["http://example.com:6379/doc", "PORT_FORBIDDEN"],
    ["https://example.com:80/doc", "PORT_FORBIDDEN"],
    ["http://example.com:443/doc", "PORT_FORBIDDEN"],
    ["http://example.com:0/doc", "PORT_FORBIDDEN"],
    ["http://localhost/", "HOST_FORBIDDEN"],
    ["http://localhost./", "HOST_FORBIDDEN"],
    ["http://sub.localhost/doc", "HOST_FORBIDDEN"],
    ["http://printer.local/doc", "HOST_FORBIDDEN"],
    ["http://service.internal/doc", "HOST_FORBIDDEN"],
    ["http://intranet/doc", "HOST_FORBIDDEN"],
    ["http://metadata/doc", "HOST_FORBIDDEN"],
  ];

  for (const [input, code] of cases) {
    await expectFetchError(fetchSource(input), code);
  }

  for (const badOptions of [
    { maxBytes: 0 },
    { maxBytes: -5 },
    { maxBytes: FETCH_LIMITS.maxBytesCeiling + 1 },
    { timeoutMs: 0 },
    { timeoutMs: FETCH_LIMITS.timeoutMsCeiling + 1 },
    { maxRedirects: -1 },
    { maxRedirects: FETCH_LIMITS.maxRedirectsCeiling + 1 },
  ]) {
    await expectFetchError(
      fetchSource("https://example.com/a.pdf", badOptions),
      "INVALID_OPTIONS",
    );
  }

  assert.equal(state.calls.length, 0, "no HTTP request may be sent for rejected URLs");
  assert.equal(state.dnsCalls.length, 0, "no DNS query may run for rejected URLs");
});

test("rejects non-public IP literals directly including hex/octal/short IPv4 and IPv6 forms", async (t) => {
  const state = installMocks(t);
  const urls = [
    "http://0.0.0.0/",
    "http://127.0.0.1/",
    "http://127.53.12.9/",
    "http://10.0.0.1/",
    "http://10.255.255.255/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://169.254.0.1/",
    "http://100.64.0.1/",
    "http://100.127.255.255/",
    "http://0x7f000001/",
    "http://2130706433/",
    "http://127.1/",
    "http://0177.0.0.1/",
    "http://0x10.0.0.1/",
    "http://192.0.2.1/",
    "http://198.51.100.1/",
    "http://203.0.113.1/",
    "http://224.0.0.1/",
    "http://255.255.255.255/",
    "http://[::]/",
    "http://[::1]/",
    "http://[::127.0.0.1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[::ffff:10.0.0.1]/",
    "http://[fe80::1]/",
    "http://[fc00::1]/",
    "http://[fdff::1]/",
    "http://[ff02::1]/",
    "http://[2001:db8::1]/",
    "http://[2002:7f00:1::]/",
  ];

  for (const u of urls) {
    await expectFetchError(fetchSource(u), "ADDRESS_FORBIDDEN");
  }
  assert.equal(state.calls.length, 0);
  assert.equal(state.dnsCalls.length, 0);
});

test("isPublicAddress classifies IPv4 and IPv6 ranges and exact boundaries", () => {
  const disallowed = [
    "0.0.0.0",
    "0.255.255.255",
    "10.0.0.0",
    "100.64.0.0",
    "100.127.255.255",
    "127.0.0.1",
    "127.255.255.255",
    "169.254.0.0",
    "169.254.169.254",
    "172.16.0.0",
    "172.31.255.255",
    "192.0.0.170",
    "192.0.2.0",
    "192.88.99.1",
    "192.168.0.0",
    "198.18.0.0",
    "198.19.255.255",
    "198.51.100.255",
    "203.0.113.255",
    "224.0.0.1",
    "239.255.255.255",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:10.1.1.1",
    "::ffff:169.254.169.254",
    "::ffff:192.168.1.1",
    "fe80::1",
    "fe80::1%eth0",
    "fc00::1",
    "fdab:cd00::1",
    "fec0::1",
    "ff00::1",
    "ff02::1",
    "2001:db8::1",
    "2001::1",
    "2001:2::1",
    "2001:10::1",
    "2001:20::1",
    "2002:0808:0808::1",
    "100::1",
    "3fff::1",
    "64:ff9b:1::808:808",
    "64:ff9b::7f00:1", // NAT64 embedding 127.0.0.1
    "64:ff9b::a00:1", // NAT64 embedding 10.0.0.1
    "example.com",
    "localhost",
    "",
    "999.1.1.1",
    "not-an-ip",
  ];
  for (const ip of disallowed) {
    assert.equal(isPublicAddress(ip), false, `expected ${ip} to be non-public`);
  }

  const allowed = [
    "8.8.8.8",
    "1.1.1.1",
    "93.184.216.34",
    "151.101.3.42",
    "100.63.255.255", // just below CGNAT /10
    "100.128.0.0", // just above CGNAT /10
    "172.15.255.255", // just below 172.16/12
    "172.32.0.0", // just above 172.16/12
    "169.253.255.255", // just below link-local
    "169.255.0.0", // just above link-local
    "192.167.255.255",
    "192.169.0.1",
    "223.255.255.255",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808", // NAT64 embedding 8.8.8.8
    "2606:4700:4700::1111",
    "2001:4860:4860::8888",
    "2a00:1450:4001:81f::200e",
  ];
  for (const ip of allowed) {
    assert.equal(isPublicAddress(ip), true, `expected ${ip} to be public`);
  }
});

// ---------------------------------------------------------------------------
// 2. DNS all-answers, DNS failures, connection pinning
// ---------------------------------------------------------------------------

test("enforces all DNS answers are public and rejects mixed answers before any socket", async (t) => {
  const cases: Array<[string, DnsAnswer[]]> = [
    [
      "mixed-v4.example",
      [
        { address: "93.184.216.34", family: 4 },
        { address: "192.168.1.50", family: 4 },
      ],
    ],
    [
      "public-then-metadata.example",
      [
        { address: "151.101.3.42", family: 4 },
        { address: "169.254.169.254", family: 4 },
      ],
    ],
    [
      "mixed-v4-v6-private.example",
      [
        { address: "93.184.216.34", family: 4 },
        { address: "fd12:3456::1", family: 6 },
      ],
    ],
    ["only-loopback.example", [{ address: "127.0.0.1", family: 4 }]],
    ["only-v6-loopback.example", [{ address: "::1", family: 6 }]],
  ];

  const state = installMocks(t);
  for (const [host, answers] of cases) {
    state.dnsMap.set(host, answers);
    const beforeCalls = state.calls.length;
    await expectFetchError(fetchSource(`https://${host}/doc.pdf`), "ADDRESS_FORBIDDEN");
    assert.equal(state.calls.length, beforeCalls, `must not connect to ${host}`);
  }
});

test("handles DNS failure, empty answers, and hanging DNS safely", async (t) => {
  const state = installMocks(t, {
    dns: {
      "empty.example": [],
      "nxdomain.example": Object.assign(new Error("getaddrinfo ENOTFOUND secret-host"), {
        code: "ENOTFOUND",
      }),
      "hangdns.example": () => new Promise<never>(() => {}),
    },
  });

  await expectFetchError(fetchSource("https://empty.example/a.pdf"), "DNS_FAILED");
  const nxErr = await expectFetchError(
    fetchSource("https://nxdomain.example/a.pdf"),
    "DNS_FAILED",
  );
  assert.ok(!nxErr.message.includes("secret-host"), "must not leak raw resolver text");

  const t0 = Date.now();
  await expectFetchError(
    fetchSource("https://hangdns.example/a.pdf", { timeoutMs: 40 }),
    "TIMEOUT",
  );
  assert.ok(Date.now() - t0 < 1500, "DNS lookup must be bounded by timeoutMs");
  assert.equal(state.calls.length, 0);
});

test("pins connections to pre-validated addresses without re-resolving DNS", async (t) => {
  const allowedIps = ["93.184.216.34", "151.101.3.42"];
  let singleLookupAddr: string | undefined;
  let allLookupAddrs: string[] = [];
  let mismatchCode: string | undefined;

  const state = installMocks(t, {
    dns: {
      "pin.example": [
        { address: "93.184.216.34", family: 4 },
        { address: "151.101.3.42", family: 4 },
      ],
    },
    replyFor: () => ({
      status: 200,
      headers: { "content-type": "application/pdf; charset=utf-8" },
      body: PDF_BODY,
      inspectLookup: async (lookup, hostname) => {
        const single = await callLookup(lookup, hostname, { family: 4, all: false });
        singleLookupAddr = single.address as string;

        const all = await callLookup(lookup, hostname, { all: true });
        allLookupAddrs = (all.address as dns.LookupAddress[]).map((a) => a.address);

        try {
          await callLookup(lookup, "attacker-controlled.example", { family: 4 });
        } catch (err) {
          mismatchCode = (err as NodeJS.ErrnoException).code;
        }
      },
    }),
  });

  const result = await fetchSource("https://pin.example/doc.pdf");
  assert.equal(result.mime, "application/pdf");
  assert.ok(singleLookupAddr && allowedIps.includes(singleLookupAddr));
  assert.deepEqual([...allLookupAddrs].sort(), [...allowedIps].sort());
  assert.equal(mismatchCode, "ENOTFOUND", "lookup must refuse unexpected hostnames");

  const dnsForPin = state.dnsCalls.filter((h) => h === "pin.example");
  assert.equal(dnsForPin.length, 1, "socket lookup must be pinned (no second DNS lookup)");
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].options.agent, false, "must not use pooled agents");
  assert.equal(state.calls[0].options.servername, "pin.example", "TLS SNI must stay original host");
  assert.equal(state.calls[0].options.headers?.["Authorization"], undefined);
});

test("rejects when connected socket remoteAddress is non-public (defense in depth)", async (t) => {
  // The custom lookup pins a public IP, but force the simulated socket peer to 127.0.0.1
  // by omitting lookup usage via hostname literal trick: use an IP literal public host and override
  // socket peer through inspectLookup-independent path below.
  const state = installMocks(t);
  state.replyFor = (_call, url) => {
    void url;
    return {
      status: 200,
      headers: { "content-type": "application/pdf" },
      body: PDF_BODY,
      // Simulate a proxy/agent returning a response from a loopback peer:
      // our harness normally overwrites `peer` with lookedUp address, so use a non-IP lookup return
      // or directly assert against IP literal with forced peer below.
      remoteAddress: "127.0.0.1",
    };
  };

  // Wrap https.request once for this case to replace res.socket.remoteAddress before
  // fetchSource's response callback observes it.
  const httpsObj = https as unknown as { request: (...args: unknown[]) => unknown };
  const mocked = httpsObj.request;
  httpsObj.request = (...args: unknown[]) => {
    const cb = args[1] as ((res: FakeIncoming) => void) | undefined;
    return mocked(
      args[0],
      cb
        ? (res: FakeIncoming) => {
            (res as unknown as { socket: { remoteAddress: string } }).socket = {
              remoteAddress: "127.0.0.1",
            };
            cb(res);
          }
        : undefined,
    );
  };
  try {
    await expectFetchError(fetchSource("https://spoofed.example/doc.pdf"), "ADDRESS_FORBIDDEN");
  } finally {
    httpsObj.request = mocked as (...args: unknown[]) => unknown;
  }
  assert.equal(state.calls.length, 1);
});

// ---------------------------------------------------------------------------
// 3. Redirects: following, fragment handling, re-validation, limits
// ---------------------------------------------------------------------------

test("follows relative and absolute redirects across http/https to final validated URL", async (t) => {
  const state = installMocks(t, {
    replyFor: (_call, url) => {
      if (url.href.startsWith("http://start.example/a")) {
        return { status: 301, location: "https://cdn.example/step2", headers: {} };
      }
      if (url.href === "https://cdn.example/step2") {
        return { status: 307, location: "/files/paper.pdf?rev=1", headers: {} };
      }
      if (url.href === "https://cdn.example/files/paper.pdf?rev=1") {
        return {
          status: 200,
          headers: { "content-type": "Application/PDF; Charset=UTF-8" },
          body: PDF_BODY,
        };
      }
      throw new Error(`Unexpected request to ${url.href}`);
    },
  });

  const result = await fetchSource("http://start.example/a");
  assert.equal(result.url, "https://cdn.example/files/paper.pdf?rev=1");
  assert.equal(result.mime, "application/pdf");
  assert.ok(Buffer.from(result.bytes).equals(PDF_BODY));
  assert.equal(state.calls.length, 3);
  assert.equal(state.calls[0].protocol, "http:");
  assert.equal(state.calls[1].protocol, "https:");
  assert.equal(state.calls[2].options.path, "/files/paper.pdf?rev=1");
  assert.ok(state.dnsCalls.includes("start.example"));
  assert.ok(state.dnsCalls.includes("cdn.example"));
});

test("follows every standard redirect status (301, 302, 303, 307, 308) and rejects others as HTTP status", async (t) => {
  const state = installMocks(t);

  for (const code of [301, 302, 303, 307, 308]) {
    state.replyFor = (_call, url) => {
      if (url.pathname === "/start") {
        return { status: code, location: "/done", headers: { "content-type": "text/html" } };
      }
      return { status: 200, headers: { "content-type": "text/html" }, body: HTML_BODY };
    };
    const res = await fetchSource("https://hop.example/start");
    assert.equal(res.url, "https://hop.example/done");
    assert.equal(res.mime, "text/html");
  }

  for (const code of [300, 304]) {
    state.replyFor = () => ({
      status: code,
      location: "/other",
      headers: { location: "/other" },
    });
    const before = state.calls.length;
    const err = await expectFetchError(
      fetchSource("https://hop.example/x"),
      "HTTP_STATUS",
    );
    assert.equal(err.status, code);
    assert.equal(state.calls.length - before, 1, "300/304 must not be followed");
  }
});

test("preserves URL fragments for locators without sending them in HTTP requests", async (t) => {
  const seenPaths: Array<string | undefined> = [];
  const state = installMocks(t, {
    replyFor: (call, url) => {
      seenPaths.push(call.options.path);
      if (url.hostname === "origin.example") {
        return {
          status: 302,
          location: "https://arxiv-cdn.example/pdf/2504.12267v1",
          headers: {},
        };
      }
      return { status: 200, headers: { "content-type": "application/pdf" }, body: PDF_BODY };
    },
  });

  const result = await fetchSource("https://origin.example/paper#page=3");
  assert.equal(result.url, "https://arxiv-cdn.example/pdf/2504.12267v1#page=3");
  for (const p of seenPaths) {
    assert.ok(p && !p.includes("#"), `fragment leaked into request path: ${p}`);
  }
  assert.equal(state.calls.length, 2);
});

test("explicit fragment in redirect Location overrides inherited fragment", async (t) => {
  installMocks(t, {
    replyFor: (_call, url) => {
      if (url.pathname === "/old") {
        return { status: 302, location: "https://dest.example/new#page=5", headers: {} };
      }
      return { status: 200, headers: { "content-type": "application/pdf" }, body: PDF_BODY };
    },
  });
  const res = await fetchSource("https://dest.example/old#page=1");
  assert.equal(res.url, "https://dest.example/new#page=5");
});

test("redirects re-check scheme, credentials, port, private IPs and redirect DNS before connecting", async (t) => {
  const cases: Array<{
    location?: string;
    noLocation?: boolean;
    code: FetchSourceErrorCode;
  }> = [
    { location: "http://127.0.0.1/admin", code: "ADDRESS_FORBIDDEN" },
    { location: "http://[::1]:80/", code: "ADDRESS_FORBIDDEN" },
    { location: "http://169.254.169.254/latest/meta-data/iam", code: "ADDRESS_FORBIDDEN" },
    { location: "http://10.0.0.5/internal", code: "ADDRESS_FORBIDDEN" },
    { location: "https://internal.example/x", code: "ADDRESS_FORBIDDEN" }, // DNS -> 10.1.1.1
    { location: "file:///etc/passwd", code: "UNSUPPORTED_SCHEME" },
    { location: "ftp://example.com/a", code: "UNSUPPORTED_SCHEME" },
    { location: "https://user:pwsecret@example.com/x", code: "CREDENTIALS_FORBIDDEN" },
    { location: "https://example.com:8443/x", code: "PORT_FORBIDDEN" },
    { location: "http://example.com:8080/x", code: "PORT_FORBIDDEN" },
    { noLocation: true, code: "REDIRECT_INVALID" },
    { location: "http://", code: "REDIRECT_INVALID" },
  ];

  const state = installMocks(t, {
    dns: { "internal.example": [{ address: "10.1.1.1", family: 4 }] },
  });

  for (const c of cases) {
    state.replyFor = () => ({
      status: 302,
      headers: c.noLocation ? {} : { location: c.location },
      body: "<html>redirect body that should not be fetched</html>",
    });
    const beforeCalls = state.calls.length;
    const beforeDns = state.dnsCalls.length;
    const err = await expectFetchError(
      fetchSource("https://safe.example/start"),
      c.code,
    );
    assert.equal(
      state.calls.length - beforeCalls,
      1,
      `redirect target ${c.location} must never be contacted`,
    );
    assert.ok(!err.message.includes("pwsecret"));
    void beforeDns;
  }
});

test("enforces redirect count limit without extra requests and ignores redirect bodies", async (t) => {
  const loopState = installMocks(t, {
    replyFor: (_call, url) => ({
      status: 302,
      location: url.pathname === "/a" ? "/b" : "/a",
      headers: {},
    }),
  });
  await expectFetchError(fetchSource("https://loop.example/a"), "REDIRECT_LIMIT");
  assert.equal(loopState.calls.length, FETCH_LIMITS.maxRedirects + 1);

  loopState.replyFor = () => ({ status: 302, location: "/next", headers: {} });
  loopState.calls.length = 0;
  await expectFetchError(
    fetchSource("https://loop.example/a", { maxRedirects: 2 }),
    "REDIRECT_LIMIT",
  );
  assert.equal(loopState.calls.length, 3);

  // Redirect advertising a huge body must not be buffered or trip body size limit.
  loopState.replyFor = (_call, url) => {
    if (url.pathname === "/from") {
      return {
        status: 301,
        location: "/to",
        headers: {
          "content-type": "text/html",
          "content-length": String(900 * 1024 * 1024),
        },
        body: "<html>ignored</html>",
      };
    }
    return { status: 200, headers: { "content-type": "application/pdf" }, body: PDF_BODY };
  };
  const res = await fetchSource("https://bigredir.example/from", {
    maxBytes: 1024 * 1024,
  });
  assert.equal(res.url, "https://bigredir.example/to");
  assert.ok(Buffer.from(res.bytes).equals(PDF_BODY));
});

// ---------------------------------------------------------------------------
// 4. Size, timeout, cancellation and concurrency bounds
// ---------------------------------------------------------------------------

test("size bounds: Content-Length precheck and streaming overflow abort early", async (t) => {
  // Content-Length precheck
  const s1 = installMocks(t, {
    replyFor: () => ({
      status: 200,
      headers: { "content-type": "application/pdf", "content-length": "5000" },
      body: PDF_BODY,
    }),
  });
  await expectFetchError(
    fetchSource("https://size.example/a.pdf", { maxBytes: 1024 }),
    "BODY_TOO_LARGE",
  );
  assert.equal(
    s1.calls[0].chunksPushed,
    0,
    "must not read body when Content-Length already exceeds limit",
  );
  assert.equal(s1.calls[0].req.destroyed, true, "must destroy request on oversize rejection");

  // Streaming overflow without Content-Length: stops pushing well before 100 chunks
  const s2 = installMocks(t);
  s2.replyFor = () => ({
    status: 200,
    headers: { "content-type": "text/plain" },
    chunks: Array.from({ length: 100 }, () => Buffer.alloc(100, 0x61)),
    chunkIntervalMs: 2,
  });
  await expectFetchError(
    fetchSource("https://stream.example/a.txt", { maxBytes: 1024 }),
    "BODY_TOO_LARGE",
  );
  await new Promise((r) => setTimeout(r, 30)); // ensure no leaked timers keep pushing
  assert.equal(s2.calls[0].res?.destroyed, true, "response stream must be destroyed on overflow");
  assert.ok(
    s2.calls[0].chunksPushed < 100,
    `should abort before consuming all chunks (pushed ${s2.calls[0].chunksPushed})`,
  );
});

test("size bounds: lying small Content-Length cannot bypass byte limit", async (t) => {
  installMocks(t, {
    replyFor: () => ({
      status: 200,
      headers: { "content-type": "text/plain", "content-length": "10" },
      body: Buffer.alloc(2048, 0x62),
    }),
  });
  await expectFetchError(
    fetchSource("https://liar.example/a.txt", { maxBytes: 100 }),
    "BODY_TOO_LARGE",
  );
});

test("default maxBytes accommodates T02 arXiv 15,410,284-byte PDF while bounding large media", async (t) => {
  const arxivSized = Buffer.alloc(15_410_284, 0x20);
  PDF_BODY.copy(arxivSized, 0);
  arxivSized.write("%%EOF", arxivSized.length - 10, "latin1");

  const state = installMocks(t, {
    dns: { "arxiv.org": [{ address: "151.101.3.42", family: 4 }] },
    replyFor: () => ({
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-length": String(arxivSized.length),
      },
      body: arxivSized,
    }),
  });

  const res = await fetchSource("https://arxiv.org/pdf/2504.12267v1#page=3");
  assert.equal(res.mime, "application/pdf");
  assert.equal(res.bytes.length, 15_410_284);
  assert.equal(res.url, "https://arxiv.org/pdf/2504.12267v1#page=3");

  // 70 MiB T02 WebM exceeds default 32 MiB document budget (clear BODY_TOO_LARGE error).
  state.replyFor = () => ({
    status: 200,
    headers: { "content-type": "video/webm", "content-length": "73534014" },
    body: Buffer.alloc(0),
  });
  await expectFetchError(
    fetchSource(
      "https://assets.science.nasa.gov/content/dam/science/cds/svs/a010000/a014500/a014502/2023_Temp_Update_Sidebar_FINAL_LOCKED.webm#t=5",
    ),
    "BODY_TOO_LARGE",
  );
});

test("gzip and br bodies decode cleanly and decompression bombs are rejected on decoded bytes", async (t) => {
  const gzPdf = zlib.gzipSync(PDF_BODY);
  const brHtml = zlib.brotliCompressSync(HTML_BODY);

  const state = installMocks(t, {
    replyFor: (_call, url) => {
      if (url.pathname === "/pdf.gz") {
        return {
          status: 200,
          headers: { "content-type": "application/pdf", "content-encoding": "gzip" },
          body: gzPdf,
        };
      }
      if (url.pathname === "/html.br") {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8", "content-encoding": "br" },
          body: brHtml,
        };
      }
      if (url.pathname === "/bomb") {
        const bomb = zlib.gzipSync(Buffer.alloc(8 * 1024 * 1024, 0x61)); // 8 MiB -> few KB
        assert.ok(bomb.length < 65536);
        return {
          status: 200,
          headers: {
            "content-type": "text/html",
            "content-encoding": "gzip",
            "content-length": String(bomb.length),
          },
          body: bomb,
        };
      }
      // corrupt gzip
      return {
        status: 200,
        headers: { "content-type": "application/pdf", "content-encoding": "gzip" },
        body: Buffer.from("this is not gzip compressed content"),
      };
    },
  });

  const r1 = await fetchSource("https://enc.example/pdf.gz");
  assert.equal(r1.mime, "application/pdf");
  assert.ok(Buffer.from(r1.bytes).equals(PDF_BODY));

  const r2 = await fetchSource("https://enc.example/html.br");
  assert.equal(r2.mime, "text/html");
  assert.ok(Buffer.from(r2.bytes).equals(HTML_BODY));

  await expectFetchError(
    fetchSource("https://enc.example/bomb", { maxBytes: 64 * 1024 }),
    "BODY_TOO_LARGE",
  );
  await expectFetchError(fetchSource("https://enc.example/corrupt.gz"), "DECOMPRESSION_FAILED");
  assert.equal(state.calls.length, 4);
});

test("time bounds: timeout before headers and mid-body clean up request and response", async (t) => {
  const state = installMocks(t);
  state.replyFor = () => ({ hangBeforeHeaders: true });

  const t0 = Date.now();
  await expectFetchError(
    fetchSource("https://slow.example/never", { timeoutMs: 35 }),
    "TIMEOUT",
  );
  assert.ok(Date.now() - t0 < 1500);
  assert.equal(state.calls[0].req.destroyed, true);

  state.replyFor = () => ({
    status: 200,
    headers: { "content-type": "application/pdf" },
    chunks: [PDF_BODY, Buffer.alloc(100, 1)],
    hangAfterChunks: 1,
  });
  await expectFetchError(
    fetchSource("https://slow.example/midbody.pdf", { timeoutMs: 40 }),
    "TIMEOUT",
  );
  assert.equal(state.calls[1].req.destroyed, true);
  assert.equal(state.calls[1].res?.destroyed, true);
});

test("external AbortSignal cancels active and queued requests without leaking slots", async (t) => {
  const state = installMocks(t, {
    replyFor: (_call, url) => {
      if (url.hostname.startsWith("hang")) return { hangBeforeHeaders: true };
      return {
        status: 200,
        headers: { "content-type": "application/pdf" },
        body: PDF_BODY,
        headerDelayMs: 20,
      };
    },
  });

  // Active cancellation
  const ac1 = new AbortController();
  const p1 = fetchSource("https://hang1.example/a", {
    signal: ac1.signal,
    timeoutMs: 10_000,
  });
  setTimeout(() => ac1.abort(), 20);
  await expectFetchError(p1, "ABORTED");
  assert.equal(state.calls[0].req.destroyed, true);

  // Already-aborted signal: no HTTP request is opened.
  const ac2 = new AbortController();
  ac2.abort();
  const before = state.calls.length;
  await expectFetchError(
    fetchSource("https://ok.example/a.pdf", { signal: ac2.signal }),
    "ABORTED",
  );
  assert.equal(state.calls.length, before);

  // Queued cancellation while global concurrency is saturated.
  state.calls.length = 0;
  const hangPromises = Array.from(
    { length: FETCH_LIMITS.maxConcurrent },
    (_, i) =>
      fetchSource(`https://hang-slot-${i}.example/a`, { timeoutMs: 500 }).catch(
        (e) => e as FetchSourceError,
      ),
  );
  while (state.calls.length < FETCH_LIMITS.maxConcurrent) {
    await new Promise((r) => setImmediate(r));
  }

  const acQueued = new AbortController();
  const queuedPromise = fetchSource("https://queued-cancel.example/doc.pdf", {
    signal: acQueued.signal,
    timeoutMs: 5_000,
  });
  await new Promise((r) => setTimeout(r, 10));
  acQueued.abort();
  await expectFetchError(queuedPromise, "ABORTED");

  const hangResults = await Promise.all(hangPromises);
  for (const r of hangResults) assert.equal(r.code, "TIMEOUT");

  assert.ok(
    !state.calls.some((c) => String(c.options.hostname).startsWith("queued-cancel")),
    "canceled queued request must never start an HTTP request",
  );

  // Slots released cleanly: subsequent fetches succeed immediately.
  const ok = await fetchSource("https://after-queue.example/ok.pdf");
  assert.equal(ok.mime, "application/pdf");
});

test("concurrency bounds: global and per-origin caps hold under load and slots release after errors", async (t) => {
  const pdfChunks = [PDF_BODY.subarray(0, 16), PDF_BODY.subarray(16)];
  const state = installMocks(t, {
    replyFor: (_call, url) => ({
      status: url.pathname.startsWith("/fail") ? 503 : 200,
      headers: { "content-type": "application/pdf" },
      // Multi-chunk timed delivery keeps responses in flight across macrotasks so
      // concurrent slot occupancy is measured while bodies are actively streaming.
      chunks: pdfChunks,
      chunkIntervalMs: 8,
      headerDelayMs: 5,
    }),
  });

  // 16 concurrent requests across 16 distinct origins, some failing with 503.
  const results = await Promise.all(
    Array.from({ length: 16 }, (_, i) =>
      fetchSource(
        i % 4 === 0
          ? `https://global-${i}.example/fail.pdf`
          : `https://global-${i}.example/ok.pdf`,
      ).catch((e) => e as FetchSourceError),
    ),
  );
  for (const r of results) {
    if (r instanceof FetchSourceError) assert.equal(r.code, "HTTP_STATUS");
  }
  assert.ok(
    state.peakInFlight <= FETCH_LIMITS.maxConcurrent,
    `peakInFlight ${state.peakInFlight} exceeded maxConcurrent ${FETCH_LIMITS.maxConcurrent}`,
  );
  assert.equal(
    state.peakInFlight,
    FETCH_LIMITS.maxConcurrent,
    "requests should overlap up to global cap",
  );

  // Per-origin bound on one host (polite crawling / rate-limit safety).
  state.peakInFlight = 0;
  state.peakInFlightByOrigin = 0;
  await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      fetchSource(`https://single-origin.example/doc${i}.pdf`),
    ),
  );
  assert.ok(
    state.peakInFlight <= FETCH_LIMITS.maxPerOrigin,
    `same-origin peak ${state.peakInFlight} exceeded maxPerOrigin ${FETCH_LIMITS.maxPerOrigin}`,
  );
  assert.equal(state.peakInFlight, FETCH_LIMITS.maxPerOrigin);
  assert.equal(state.peakInFlightByOrigin, FETCH_LIMITS.maxPerOrigin);
  assert.equal(state.activeInFlight, 0, "no in-flight requests left after settlement");
  assert.equal(state.activeByOrigin.size, 0, "no per-origin in-flight counts leaked");

  // Slots released even after MIME/size/HTTP failures: follow-up succeeds.
  state.replyFor = () => ({
    status: 200,
    headers: { "content-type": "application/pdf" },
    body: PDF_BODY,
  });
  const after = await fetchSource("https://after-errors.example/final.pdf");
  assert.equal(after.mime, "application/pdf");
});

// ---------------------------------------------------------------------------
// 5. MIME, content matching, malformed responses, HTTP status
// ---------------------------------------------------------------------------

test("returns bare lowercase MIME and validates content for supported T02 formats", async (t) => {
  const offsetPdf = Buffer.concat([Buffer.alloc(512, 0x0a), PDF_BODY]);
  const vttBody = Buffer.from(
    "WEBVTT\n\n00:00:03.180 --> 00:00:07.600\n2023 was the warmest year on record.\n",
    "utf8",
  );
  const webmBody = Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
    Buffer.alloc(64, 0),
  ]);
  const mp4Body = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from("ftypisom", "ascii"),
    Buffer.alloc(32, 0),
  ]);

  const routes: Record<
    string,
    { headers: Record<string, string>; body: Buffer; expectedMime: string }
  > = {
    "/pdf-upper": {
      headers: { "content-type": "Application/PDF; Charset=UTF-8" },
      body: PDF_BODY,
      expectedMime: "application/pdf",
    },
    "/pdf-cambridge": {
      headers: { "content-type": "application/pdf;charset=UTF-8" },
      body: PDF_BODY,
      expectedMime: "application/pdf",
    },
    "/pdf-offset": {
      headers: { "content-type": "application/pdf" },
      body: offsetPdf,
      expectedMime: "application/pdf",
    },
    "/html": {
      headers: { "content-type": "Text/HTML; charset=utf-8" },
      body: HTML_BODY,
      expectedMime: "text/html",
    },
    "/html-latin1": {
      // Non-UTF8 byte 0xE9 (é in latin-1) inside otherwise normal HTML must not fail sniffing.
      headers: { "content-type": "text/html; charset=iso-8859-1" },
      body: Buffer.concat([
        Buffer.from("<html><body>Caf", "ascii"),
        Buffer.from([0xe9]),
        Buffer.from("</body></html>", "ascii"),
      ]),
      expectedMime: "text/html",
    },
    "/cues.vtt": {
      headers: { "content-type": "text/vtt; charset=utf-8" },
      body: vttBody,
      expectedMime: "text/vtt",
    },
    "/plain.txt": {
      headers: { "content-type": "text/plain" },
      body: Buffer.from("plain transcript text\n", "utf8"),
      expectedMime: "text/plain",
    },
    "/xhtml": {
      headers: { "content-type": "application/xhtml+xml" },
      body: Buffer.from(
        '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body>x</body></html>',
      ),
      expectedMime: "application/xhtml+xml",
    },
    "/clip.webm": {
      headers: { "content-type": "video/webm" },
      body: webmBody,
      expectedMime: "video/webm",
    },
    "/clip.mp4": {
      headers: { "content-type": "video/mp4" },
      body: mp4Body,
      expectedMime: "video/mp4",
    },
  };

  const state = installMocks(t, {
    replyFor: (_call, url) => routes[url.pathname],
  });

  for (const [path, spec] of Object.entries(routes)) {
    const res = await fetchSource(`https://mime.example${path}`);
    assert.equal(res.mime, spec.expectedMime, `path ${path}`);
    assert.equal(typeof res.mime, "string");
    assert.equal(res.mime, res.mime.toLowerCase());
    assert.ok(!res.mime.includes(";"), "mime must be bare essence without parameters");
    assert.ok(res.bytes instanceof Uint8Array);
    assert.ok(Buffer.from(res.bytes).equals(spec.body), `bytes mismatch for ${path}`);
  }
  assert.equal(state.calls.length, Object.keys(routes).length);
});

test("rejects missing, malformed, and unsupported MIME types without buffering full bodies", async (t) => {
  const cases: Array<{
    headers: Record<string, string | string[] | undefined>;
    code: FetchSourceErrorCode;
  }> = [
    { headers: {}, code: "INVALID_MIME" },
    { headers: { "content-type": "" }, code: "INVALID_MIME" },
    { headers: { "content-type": "garbage" }, code: "INVALID_MIME" },
    { headers: { "content-type": "text/" }, code: "INVALID_MIME" },
    { headers: { "content-type": "/html" }, code: "INVALID_MIME" },
    { headers: { "content-type": "text/html, application/pdf" }, code: "INVALID_MIME" },
    { headers: { "content-type": "application/pdf\tjunk" }, code: "INVALID_MIME" },
    { headers: { "content-type": ["text/html", "application/pdf"] }, code: "INVALID_MIME" },
    { headers: { "content-type": "application/octet-stream" }, code: "UNSUPPORTED_MIME" },
    { headers: { "content-type": "application/zip" }, code: "UNSUPPORTED_MIME" },
    { headers: { "content-type": "image/png" }, code: "UNSUPPORTED_MIME" },
    { headers: { "content-type": "image/jpeg" }, code: "UNSUPPORTED_MIME" },
    { headers: { "content-type": "application/json" }, code: "UNSUPPORTED_MIME" },
    { headers: { "content-type": "text/javascript" }, code: "UNSUPPORTED_MIME" },
    {
      headers: { "content-type": "text/html", "content-encoding": "compress" },
      code: "UNSUPPORTED_ENCODING",
    },
  ];

  const state = installMocks(t);
  for (const c of cases) {
    state.replyFor = () => ({
      status: 200,
      headers: c.headers,
      chunks: Array.from({ length: 50 }, () => PDF_BODY),
      chunkIntervalMs: 5,
    });
    const before = state.calls.length;
    await expectFetchError(fetchSource("https://ct.example/x"), c.code);
    await new Promise((r) => setTimeout(r, 15));
    const call = state.calls[before];
    assert.equal(call.req.destroyed, true, "must abort download for unsupported/malformed type");
    assert.ok(call.chunksPushed < 50, "must not consume full body of rejected content type");
  }
});

test("rejects MIME/content mismatches (HTML challenge as PDF, PDF as HTML, binary as text, empty body)", async (t) => {
  const farOffsetPdf = Buffer.concat([Buffer.alloc(2048, 0x20), PDF_BODY]);
  const pngBytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 0x7f),
  ]);

  const cases: Array<{ mime: string; body: Buffer }> = [
    {
      mime: "application/pdf",
      body: Buffer.from("<!DOCTYPE html><html><body>Access denied or bot challenge</body></html>"),
    },
    { mime: "application/pdf; charset=utf-8", body: HTML_BODY },
    { mime: "application/pdf", body: farOffsetPdf }, // %PDF- beyond byte 1024
    { mime: "text/html", body: PDF_BODY }, // PDF served as HTML
    { mime: "text/html; charset=utf-8", body: pngBytes }, // PNG served as HTML
    {
      mime: "text/plain",
      body: Buffer.from("hello\u0000\u0000world\u0001\u0002\u0003", "utf8"),
    },
    { mime: "video/webm", body: PDF_BODY },
    { mime: "video/mp4", body: HTML_BODY },
    { mime: "application/pdf", body: Buffer.alloc(0) },
    { mime: "text/html", body: Buffer.alloc(0) },
  ];

  const state = installMocks(t);
  for (const c of cases) {
    state.replyFor = () => ({
      status: 200,
      headers: { "content-type": c.mime },
      body: c.body,
    });
    await expectFetchError(
      fetchSource("https://mismatch.example/doc"),
      "MIME_MISMATCH",
    );
  }
});

test("surfaces HTTP failures distinctly (429 rate limit vs 404/403/5xx) without leaking error bodies", async (t) => {
  installMocks(t, {
    replyFor: (_call, url) => {
      const status = Number(url.pathname.slice(1));
      return {
        status,
        headers: { "content-type": "text/html" },
        body: "<html>secret-internal-stack-trace-999</html>",
      };
    },
  });

  for (const status of [400, 401, 403, 404, 500, 502, 503]) {
    const err = await expectFetchError(
      fetchSource(`https://status.example/${status}`),
      "HTTP_STATUS",
    );
    assert.equal(err.status, status);
    assert.ok(!err.message.includes("secret-internal-stack-trace"));
  }

  const rateErr = await expectFetchError(
    fetchSource("https://status.example/429"),
    "RATE_LIMITED",
  );
  assert.equal(rateErr.status, 429);
});

test("handles aborted/premature responses, socket errors and TLS failures with safe errors", async (t) => {
  installMocks(t, {
    replyFor: (_call, url) => {
      if (url.pathname === "/aborted") {
        return {
          status: 200,
          headers: { "content-type": "application/pdf" },
          chunks: [Buffer.from("%PDF-1.7\npartial")],
          abortAfterChunks: 1,
        };
      }
      if (url.pathname === "/tls") {
        return {
          socketError: Object.assign(
            new Error("self signed certificate in chain for private.internal"),
            { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" },
          ),
        };
      }
      return {
        socketError: Object.assign(
          new Error("connect ECONNREFUSED 192.0.2.123:443 secret"),
          { code: "ECONNREFUSED" },
        ),
      };
    },
  });

  await expectFetchError(
    fetchSource("https://net.example/aborted"),
    "INVALID_RESPONSE",
  );

  const tlsErr = await expectFetchError(
    fetchSource("https://net.example/tls"),
    "NETWORK_ERROR",
  );
  assert.ok(!tlsErr.message.includes("private.internal"));

  const connErr = await expectFetchError(
    fetchSource("https://net.example/refused"),
    "NETWORK_ERROR",
  );
  assert.ok(!connErr.message.includes("secret"));
  assert.ok(!connErr.message.includes("192.0.2.123"));
});

test("rejects malformed Content-Length and multi-value Content-Encoding", async (t) => {
  const state = installMocks(t, {
    replyFor: () => ({
      status: 200,
      headers: { "content-type": "application/pdf", "content-length": "abc" },
      body: PDF_BODY,
    }),
  });
  await expectFetchError(fetchSource("https://weird.example/a.pdf"), "INVALID_RESPONSE");

  state.replyFor = () => ({
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-length": "999999999999999999999999",
    },
    body: PDF_BODY,
  });
  await expectFetchError(fetchSource("https://weird.example/b.pdf"), "INVALID_RESPONSE");

  state.replyFor = () => ({
    status: 200,
    headers: { "content-type": "text/html", "content-encoding": "gzip, br" },
    body: HTML_BODY,
  });
  await expectFetchError(fetchSource("https://weird.example/c.html"), "UNSUPPORTED_ENCODING");
});

// ---------------------------------------------------------------------------
// 6. T02 public source URL compatibility and safe errors
// ---------------------------------------------------------------------------

test("supports T02 public source URLs including redirects and fragment-bearing PDF links (offline)", async (t) => {
  const state = installMocks(t, {
    dns: {
      "arxiv.org": [{ address: "151.101.3.42", family: 4 }],
      "api.repository.cam.ac.uk": [{ address: "131.111.8.20", family: 4 }],
      "www.cam.ac.uk": [{ address: "131.111.8.20", family: 4 }],
      "svs.gsfc.nasa.gov": [{ address: "198.119.80.100", family: 4 }],
      "science.nasa.gov": [{ address: "2.16.106.54", family: 4 }],
      "www.nasa.gov": [{ address: "2.16.106.54", family: 4 }],
      "climate.copernicus.eu": [{ address: "136.156.132.10", family: 4 }],
      "www.youtube.com": [{ address: "142.250.72.14", family: 4 }],
    },
    replyFor: (_call, url) => {
      const h = url.hostname;
      if (h === "svs.gsfc.nasa.gov" && url.pathname === "/14502/") {
        return {
          status: 301,
          location: "https://science.nasa.gov/svs/2023-was-the-hottest-year-on-record-101",
          headers: { "content-type": "text/html; charset=utf-8" },
        };
      }
      if (
        h === "science.nasa.gov" &&
        url.pathname === "/svs/2023-was-the-hottest-year-on-record-101"
      ) {
        return {
          status: 301,
          location: "https://science.nasa.gov/svs/2023-was-the-hottest-year-on-record-101/",
          headers: { "content-type": "text/html; charset=UTF-8" },
        };
      }
      if (
        h === "svs.gsfc.nasa.gov" &&
        url.pathname === "/vis/a010000/a014500/a014502/script_35596_00.html"
      ) {
        return {
          status: 301,
          location: "https://science.nasa.gov/svs/",
          headers: { "content-type": "text/html; charset=utf-8" },
        };
      }
      if (h === "arxiv.org" && url.pathname.startsWith("/pdf/")) {
        return {
          status: 200,
          headers: { "content-type": "application/pdf" },
          body: PDF_BODY,
        };
      }
      if (h === "api.repository.cam.ac.uk") {
        // Real T02 header: application/pdf;charset=UTF-8 (no space, uppercase charset)
        return {
          status: 200,
          headers: { "content-type": "application/pdf;charset=UTF-8" },
          body: PDF_BODY,
        };
      }
      return {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: HTML_BODY,
      };
    },
  });

  const cases: Array<{ input: string; expectedUrl: string; expectedMime: string }> = [
    {
      input: "https://arxiv.org/html/2504.12267v1",
      expectedUrl: "https://arxiv.org/html/2504.12267v1",
      expectedMime: "text/html",
    },
    {
      input: "https://arxiv.org/pdf/2504.12267v1#page=3",
      expectedUrl: "https://arxiv.org/pdf/2504.12267v1#page=3",
      expectedMime: "application/pdf",
    },
    {
      input: "https://arxiv.org/pdf/2505.13407v1#page=2",
      expectedUrl: "https://arxiv.org/pdf/2505.13407v1#page=2",
      expectedMime: "application/pdf",
    },
    {
      input:
        "https://api.repository.cam.ac.uk/server/api/core/bitstreams/f6b71a55-6a8e-4f2b-b69e-79371b3ba5e0/content#page=3",
      expectedUrl:
        "https://api.repository.cam.ac.uk/server/api/core/bitstreams/f6b71a55-6a8e-4f2b-b69e-79371b3ba5e0/content#page=3",
      expectedMime: "application/pdf",
    },
    {
      input: "https://www.cam.ac.uk/stories/strongest-hints-of-biological-activity",
      expectedUrl: "https://www.cam.ac.uk/stories/strongest-hints-of-biological-activity",
      expectedMime: "text/html",
    },
    {
      input: "https://www.youtube.com/watch?v=RhHd_TGIdkE&t=922s",
      expectedUrl: "https://www.youtube.com/watch?v=RhHd_TGIdkE&t=922s",
      expectedMime: "text/html",
    },
    {
      input: "https://www.youtube.com/watch?v=1bv6zIpmWpY&t=3s",
      expectedUrl: "https://www.youtube.com/watch?v=1bv6zIpmWpY&t=3s",
      expectedMime: "text/html",
    },
    {
      input: "https://svs.gsfc.nasa.gov/14502/",
      expectedUrl: "https://science.nasa.gov/svs/2023-was-the-hottest-year-on-record-101/",
      expectedMime: "text/html",
    },
    {
      input:
        "https://svs.gsfc.nasa.gov/vis/a010000/a014500/a014502/script_35596_00.html",
      expectedUrl: "https://science.nasa.gov/svs/",
      expectedMime: "text/html",
    },
    {
      input:
        "https://www.nasa.gov/news-release/nasa-analysis-confirms-2023-as-warmest-year-on-record/",
      expectedUrl:
        "https://www.nasa.gov/news-release/nasa-analysis-confirms-2023-as-warmest-year-on-record/",
      expectedMime: "text/html",
    },
    {
      input: "https://climate.copernicus.eu/copernicus-2023-hottest-year-record",
      expectedUrl: "https://climate.copernicus.eu/copernicus-2023-hottest-year-record",
      expectedMime: "text/html",
    },
  ];

  for (const c of cases) {
    const res = await fetchSource(c.input);
    assert.equal(res.url, c.expectedUrl);
    assert.equal(res.mime, c.expectedMime);
    assert.ok(res.bytes.length > 0);
  }
  assert.ok(state.dnsCalls.length > 0);
});

test("safe errors never include credentials, query secrets, or upstream body content", async (t) => {
  const state = installMocks(t, {
    replyFor: () => ({
      status: 403,
      headers: { "content-type": "text/html" },
      body: "<p> confidential-secret-body-value </p>",
    }),
  });

  const e1 = await expectFetchError(
    fetchSource("https://user:supersecretpassword@example.com/private?token=secretquerytoken"),
    "CREDENTIALS_FORBIDDEN",
  );
  for (const text of [e1.message, String(e1), JSON.stringify(e1)]) {
    assert.ok(!text.includes("supersecretpassword"));
    assert.ok(!text.includes("secretquerytoken"));
  }

  const e2 = await expectFetchError(
    fetchSource("https://public.example/protected?api_key=verysecretkey"),
    "HTTP_STATUS",
  );
  for (const text of [e2.message, String(e2), JSON.stringify(e2)]) {
    assert.ok(!text.includes("verysecretkey"));
    assert.ok(!text.includes("confidential-secret-body-value"));
  }

  state.replyFor = () => ({
    status: 302,
    location: "https://attacker:locpassword@127.0.0.1/?leak=lsecret",
    headers: {},
  });
  const e3 = await expectFetchError(
    fetchSource("https://public.example/redirect"),
    "CREDENTIALS_FORBIDDEN",
  );
  for (const text of [e3.message, String(e3), JSON.stringify(e3)]) {
    assert.ok(!text.includes("locpassword"));
    assert.ok(!text.includes("lsecret"));
  }
  assert.ok(state.calls.length === 1 + 1, "only HTTP-status and redirect hops opened sockets");
});
