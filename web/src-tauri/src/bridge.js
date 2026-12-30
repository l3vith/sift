(function () {
  "use strict";

  var ALLOWED_ORIGINS = [
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
  ];
  var PILOT_PATH = "/api/pilot";
  var OPENUI_PATH = "/api/pilot/openui";
  var RUNS_PATH = "/runs";
  var MAX_BODY_BYTES = 1024 * 1024;

  var loc = window.location;
  var origin =
    loc && loc.protocol === "tauri:" && loc.hostname === "localhost" && !loc.port
      ? "tauri://localhost"
      : loc && loc.origin;
  if (ALLOWED_ORIGINS.indexOf(origin) === -1) return;

  var internals = window.__TAURI_INTERNALS__;
  if (
    !internals ||
    typeof internals.invoke !== "function" ||
    typeof internals.transformCallback !== "function"
  ) {
    return;
  }

  var nativeFetch =
    typeof window.fetch === "function" ? window.fetch.bind(window) : null;
  if (!nativeFetch) return;

  var encoder = new TextEncoder();
  var seq = 0;

  function createRequestId() {
    seq += 1;
    var rand = Math.random().toString(36).slice(2, 10);
    return "sift-" + Date.now().toString(36) + "-" + seq.toString(36) + "-" + rand;
  }

  function createAbortError(message) {
    try {
      return new DOMException(message, "AbortError");
    } catch (_err) {
      var err = new Error(message);
      err.name = "AbortError";
      return err;
    }
  }

  function jsonErrorResponse(status, message) {
    return new Response(JSON.stringify({ error: message }), {
      status: status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }

  function buildHeaders(data) {
    var headers = new Headers();
    if (data && typeof data.contentType === "string" && data.contentType) {
      headers.set("content-type", data.contentType);
    }
    if (data && typeof data.cacheControl === "string" && data.cacheControl) {
      headers.set("cache-control", data.cacheControl);
    }
    if (
      data &&
      typeof data.xContentTypeOptions === "string" &&
      data.xContentTypeOptions
    ) {
      headers.set("x-content-type-options", data.xContentTypeOptions);
    }
    return headers;
  }

  function makeChannel(onmessage) {
    var nextIndex = 0;
    var pending = Object.create(null);
    var endIndex = undefined;
    var id = internals.transformCallback(function (rawMessage) {
      if (!rawMessage || typeof rawMessage !== "object") return;
      var index = rawMessage.index;
      if ("end" in rawMessage) {
        if (index === nextIndex) {
          internals.unregisterCallback(id);
        } else {
          endIndex = index;
        }
        return;
      }
      var deliver = function (msg) {
        try {
          onmessage(msg);
        } catch (err) {
          queueMicrotask(function () {
            throw err;
          });
        }
      };
      if (index === nextIndex) {
        deliver(rawMessage.message);
        nextIndex += 1;
        while (Object.prototype.hasOwnProperty.call(pending, nextIndex)) {
          deliver(pending[nextIndex]);
          delete pending[nextIndex];
          nextIndex += 1;
        }
        if (nextIndex === endIndex) {
          internals.unregisterCallback(id);
        }
      } else {
        pending[index] = rawMessage.message;
      }
    });
    return {
      id: id,
      toJSON: function () {
        return "__CHANNEL__:" + id;
      },
      __TAURI_TO_IPC_KEY__: function () {
        return "__CHANNEL__:" + id;
      },
    };
  }

  function isSameAllowedOrigin(parsed) {
    if (parsed.port) return false;
    if (origin === "tauri://localhost") {
      return parsed.protocol === "tauri:" && parsed.hostname === "localhost";
    }
    return parsed.origin === origin;
  }

  function matchRoute(input, init) {
    var method = (
      (init && init.method) ||
      (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    var rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input instanceof Request
            ? input.url
            : "";
    if (!rawUrl) return null;

    var parsed;
    try {
      parsed = new URL(rawUrl, origin);
    } catch (_err) {
      return null;
    }

    if (!isSameAllowedOrigin(parsed) || parsed.hash) return null;
    if (method === "POST" && (parsed.pathname === PILOT_PATH || parsed.pathname === OPENUI_PATH) && !parsed.search) return { path: parsed.pathname, method: method };
    var livePath;
    try { livePath = decodeURIComponent(parsed.pathname) + parsed.search; } catch (_err) { return null; }
    var live = matchLiveRoute(method, livePath);
    if (live) return live;
    return null;
  }

  function matchLiveRoute(method, path) {
    if (method === "POST" && ["/runs/propose", "/runs/approve", "/runs/execute"].indexOf(path) !== -1) {
      return { path: path, method: method, live: true };
    }
    if (method === "GET" && path === RUNS_PATH) return { path: path, method: method, live: true };
    var runPath = /^\/runs\/[A-Za-z0-9:_-]{1,128}$/;
    var planPath = /^\/runs\/[A-Za-z0-9:_-]{1,128}\/plan$/;
    var cancelPath = /^\/runs\/[A-Za-z0-9:_-]{1,128}\/cancel$/;
    var tracePath = /^\/runs\/[A-Za-z0-9:_-]{1,128}\/trace$/;
    var anchorPath = /^\/runs\/[A-Za-z0-9:_-]{1,128}\/anchors\/[A-Za-z0-9:_-]{1,128}$/;
    var eventsPath = /^\/runs\/[A-Za-z0-9:_-]{1,128}\/events(?:\?after=\d{1,16})?$/;
    if (method === "PATCH" && planPath.test(path)) return { path: path, method: method, live: true };
    if (method === "POST" && cancelPath.test(path)) return { path: path, method: method, live: true };
    if (method === "GET" && (runPath.test(path) || tracePath.test(path) || anchorPath.test(path))) return { path: path, method: method, live: true };
    if (method === "GET" && eventsPath.test(path)) return { path: path, method: method, live: true, stream: true };
    return null;
  }

  function readHeader(input, init, name) {
    if (init && init.headers) {
      var fromInit = new Headers(init.headers).get(name);
      if (fromInit !== null) return fromInit;
    }
    if (input instanceof Request) {
      return input.headers.get(name);
    }
    return null;
  }

  async function readBodyString(input, init) {
    if (init && init.body !== undefined && init.body !== null) {
      if (typeof init.body === "string") return init.body;
      return new Response(init.body).text();
    }
    if (input instanceof Request) {
      return input.clone().text();
    }
    return "";
  }

  function cancelStream(requestId) {
    internals.invoke("pilot_cancel", { requestId: requestId }).catch(function () {
      // Stream may already have completed cleanly.
    });
  }

  async function handleJsonPilot(body, signal) {
    if (signal && signal.aborted) {
      throw createAbortError("Request aborted");
    }
    var result = await internals.invoke("pilot_request", { body: body });
    if (signal && signal.aborted) {
      throw createAbortError("Request aborted");
    }
    return new Response(result.body, {
      status: result.status,
      headers: buildHeaders(result),
    });
  }

  async function handleLiveJson(method, path, body, signal) {
    if (signal && signal.aborted) throw createAbortError("Request aborted");
    var result = await internals.invoke("live_request", { method: method, path: path, body: body });
    if (signal && signal.aborted) throw createAbortError("Request aborted");
    return new Response(result.body, { status: result.status, headers: buildHeaders(result) });
  }

  function handleOpenUiStream(body, signal, livePath) {
    if (signal && signal.aborted) {
      return Promise.reject(createAbortError("Request aborted"));
    }

    var requestId = createRequestId();

    return new Promise(function (resolve, reject) {
      var settled = false;
      var closed = false;
      var streamController = null;

      var cleanupAbort = function () {
        if (signal) signal.removeEventListener("abort", onAbort);
      };

      var onAbort = function () {
        if (closed) return;
        closed = true;
        cleanupAbort();
        cancelStream(requestId);
        var err = createAbortError("Generation stopped.");
        if (!settled) {
          settled = true;
          reject(err);
        } else if (streamController) {
          try {
            streamController.error(err);
          } catch (_e) {
            // Stream already closed.
          }
        }
      };

      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      var onEvent = makeChannel(function (msg) {
        if (closed || !msg || typeof msg !== "object") return;

        if (msg.event === "headers") {
          if (settled) return;
          settled = true;
          var stream = new ReadableStream({
            start: function (controller) {
              streamController = controller;
            },
            cancel: function () {
              if (closed) return;
              closed = true;
              cleanupAbort();
              cancelStream(requestId);
            },
          });
          resolve(
            new Response(stream, {
              status: msg.data.status,
              headers: buildHeaders(msg.data),
            }),
          );
          return;
        }

        if (msg.event === "chunk") {
          if (streamController && typeof msg.data === "string" && msg.data.length > 0) {
            streamController.enqueue(encoder.encode(msg.data));
          }
          return;
        }

        if (msg.event === "end") {
          closed = true;
          cleanupAbort();
          if (streamController) {
            try {
              streamController.close();
            } catch (_e) {
              // Already closed.
            }
          }
          return;
        }

        if (msg.event === "error") {
          closed = true;
          cleanupAbort();
          var errData = msg.data || {};
          var status = typeof errData.status === "number" ? errData.status : 503;
          var message =
            typeof errData.message === "string"
              ? errData.message
              : "Local Sift backend unavailable.";
          if (!settled) {
            settled = true;
            resolve(jsonErrorResponse(status, message));
          } else if (streamController) {
            try {
              streamController.error(new Error(message));
            } catch (_e) {
              // Already closed.
            }
          }
        }
      });

      var command = livePath ? "live_events_stream" : "pilot_openui_stream";
      var args = livePath
        ? { requestId: requestId, path: livePath, onEvent: onEvent }
        : { requestId: requestId, body: body, onEvent: onEvent };
      internals
        .invoke(command, args)
        .catch(function (err) {
          if (closed) return;
          closed = true;
          cleanupAbort();
          var message =
            typeof err === "string"
              ? err
              : err && typeof err.message === "string"
                ? err.message
                : "Local Sift backend bridge failed.";
          if (!settled) {
            settled = true;
            resolve(jsonErrorResponse(503, message));
          } else if (streamController) {
            try {
              streamController.error(new Error(message));
            } catch (_e) {
              // Already closed.
            }
          }
        });
    });
  }

  window.fetch = function (input, init) {
    var route = matchRoute(input, init);
    if (!route) {
      return nativeFetch(input, init);
    }

    var contentType = readHeader(input, init, "content-type");
    if (!route.live && contentType !== "application/json") {
      return Promise.resolve(jsonErrorResponse(403, "Local chat only"));
    }
    if (route.live && route.method !== "GET" && contentType !== "application/json") {
      return Promise.resolve(jsonErrorResponse(403, "Local research requests require application/json"));
    }

    var signal =
      (init && init.signal) || (input instanceof Request ? input.signal : undefined);

    return readBodyString(input, init).then(function (body) {
      if (encoder.encode(body).byteLength > MAX_BODY_BYTES) {
        return jsonErrorResponse(413, "Request body too large");
      }
      if (route.path === PILOT_PATH) {
        return handleJsonPilot(body, signal);
      }
      if (route.path === OPENUI_PATH) return handleOpenUiStream(body, signal);
      if (route.live && route.stream) return handleOpenUiStream("", signal, route.path);
      if (route.live) {
        return handleLiveJson(route.method, route.path, body, signal);
      }
      return nativeFetch(input, init);
    });
  };
})();
