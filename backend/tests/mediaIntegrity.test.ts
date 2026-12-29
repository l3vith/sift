import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  computeRecordDigest,
  computeStableAnchorId,
  createSourceAnchor,
  extractCuesSource,
  extractMediaSource,
  loadExtractedSource,
  replaySourceAnchor,
  saveExtractedSource,
  verifyRecordIntegrity,
} from "../src/sources/index.ts";

const encoder = new TextEncoder();

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("ffmpeg", args, { timeout: 15_000, shell: false }, (err, _out, stderr) => {
      if (err) reject(new Error(`ffmpeg failed: ${stderr || err.message}`));
      else resolve();
    });
  });
}

async function buildVideoBytes(dir: string): Promise<Uint8Array> {
  const outPath = join(dir, "sample.mp4");
  await runFfmpeg([
    "-nostdin",
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=red:s=160x90:d=1:r=10",
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=160x90:d=1:r=10",
    "-filter_complex",
    "[0:v][1:v]concat=n=2:v=1:a=0[v]",
    "-map",
    "[v]",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    outPath,
  ]);
  return new Uint8Array(await readFile(outPath));
}

function tamperAnchor(anchor: any, mutate: (clone: any) => void): any {
  const clone = structuredClone(anchor);
  mutate(clone);
  clone.id = computeStableAnchorId(
    clone.sourceRevisionId,
    clone.locator,
    clone.normalizedMatch,
  );
  return clone;
}

function tamperRecord<T extends { recordDigest: string }>(
  record: T,
  mutate: (clone: any) => void,
): T {
  const clone = structuredClone(record) as any;
  mutate(clone);
  const { recordDigest: _oldDigest, ...rest } = clone;
  clone.recordDigest = computeRecordDigest(rest);
  return clone as T;
}

const captionVtt = `WEBVTT

00:00:01.000 --> 00:00:02.000
Recorded caption statement.
`;

const lateVtt = `WEBVTT

00:00:05.100 --> 00:00:05.800
Late caption beyond known duration.
`;

test("cue verification rejects intervals outside known duration while preserving exact boundary and clip-relative semantics", () => {
  const known = extractCuesSource(encoder.encode(captionVtt), "text/vtt", {
    cueChannel: "caption",
    mediaDurationMs: 2000,
  });
  assert.equal(known.ok, true, known.ok ? undefined : known.message);
  if (!known.ok) return;
  assert.ok(!known.record.warnings.some((w) => w.code === "CUE_EXCEEDS_DURATION"));

  // Exact end boundary at known duration is valid for creation and replay.
  const exact = createSourceAnchor(known.record, {
    kind: "media_cue",
    startMs: 1000,
    endMs: 2000,
  });
  assert.equal(exact.ok, true, exact.ok ? undefined : exact.reason);
  if (!exact.ok) return;
  assert.equal(exact.anchor.locator.kind, "media");
  if (exact.anchor.locator.kind === "media") {
    assert.equal(exact.anchor.locator.channel, "caption");
    assert.equal(exact.anchor.locator.sourceTimeMs, null);
  }
  const exactReplay = replaySourceAnchor(known.record, exact.anchor);
  assert.equal(exactReplay.ok, true, exactReplay.ok ? undefined : exactReplay.reason);

  // One millisecond beyond known duration fails creation.
  const over = createSourceAnchor(known.record, {
    kind: "media_cue",
    startMs: 1000,
    endMs: 2001,
  });
  assert.equal(over.ok, false);
  if (!over.ok) assert.equal(over.code, "INVALID_LOCATOR");

  // Independent replay rejects the same out-of-duration interval.
  const overReplayAnchor = tamperAnchor(exact.anchor, (clone) => {
    clone.locator.endMs = 2001;
  });
  const overReplay = replaySourceAnchor(known.record, overReplayAnchor);
  assert.equal(overReplay.ok, false);
  if (!overReplay.ok) assert.equal(overReplay.code, "INVALID_LOCATOR");

  // Clip-relative interval is valid even when sourceTimeMs exceeds duration.
  const clipped = extractCuesSource(encoder.encode(captionVtt), "text/vtt", {
    cueChannel: "caption",
    mediaDurationMs: 2000,
    clipStartSourceMs: 60_000,
  });
  assert.equal(clipped.ok, true, clipped.ok ? undefined : clipped.message);
  if (!clipped.ok) return;
  const clippedAnchor = createSourceAnchor(clipped.record, {
    kind: "media_cue",
    startMs: 1000,
    endMs: 2000,
  });
  assert.equal(clippedAnchor.ok, true, clippedAnchor.ok ? undefined : clippedAnchor.reason);
  if (!clippedAnchor.ok) return;
  if (clippedAnchor.anchor.locator.kind === "media") {
    assert.equal(clippedAnchor.anchor.locator.sourceTimeMs, 61_000);
  }
  const clippedReplay = replaySourceAnchor(clipped.record, clippedAnchor.anchor);
  assert.equal(clippedReplay.ok, true, clippedReplay.ok ? undefined : clippedReplay.reason);
  const clippedOver = createSourceAnchor(clipped.record, {
    kind: "media_cue",
    startMs: 1000,
    endMs: 2001,
  });
  assert.equal(clippedOver.ok, false);
  if (!clippedOver.ok) assert.equal(clippedOver.code, "INVALID_LOCATOR");

  // Repro: cue beyond known duration must fail creation and independent replay.
  const unknownDuration = extractCuesSource(encoder.encode(lateVtt), "text/vtt", {
    cueChannel: "caption",
  });
  assert.equal(unknownDuration.ok, true, unknownDuration.ok ? undefined : unknownDuration.message);
  if (!unknownDuration.ok) return;
  assert.equal(unknownDuration.record.cues?.durationMs, null);
  const lateAnchor = createSourceAnchor(unknownDuration.record, {
    kind: "media_cue",
    startMs: 5100,
    endMs: 5800,
  });
  assert.equal(lateAnchor.ok, true, lateAnchor.ok ? undefined : lateAnchor.reason);
  if (!lateAnchor.ok) return;
  const lateAnchorReplay = replaySourceAnchor(unknownDuration.record, lateAnchor.anchor);
  assert.equal(lateAnchorReplay.ok, true, lateAnchorReplay.ok ? undefined : lateAnchorReplay.reason);

  const known5000 = extractCuesSource(encoder.encode(lateVtt), "text/vtt", {
    cueChannel: "caption",
    mediaDurationMs: 5000,
  });
  assert.equal(known5000.ok, true, known5000.ok ? undefined : known5000.message);
  if (!known5000.ok) return;
  assert.ok(known5000.record.warnings.some((w) => w.code === "CUE_EXCEEDS_DURATION"));

  const knownCreate = createSourceAnchor(known5000.record, {
    kind: "media_cue",
    startMs: 5100,
    endMs: 5800,
  });
  assert.equal(knownCreate.ok, false);
  if (!knownCreate.ok) assert.equal(knownCreate.code, "INVALID_LOCATOR");

  const independentReplay = replaySourceAnchor(known5000.record, lateAnchor.anchor);
  assert.equal(independentReplay.ok, false);
  if (!independentReplay.ok) assert.equal(independentReplay.code, "INVALID_LOCATOR");

  // Malformed cue metadata rejects extraction instead of creating a record.
  const malformedMetas: Array<Record<string, unknown>> = [
    { mediaDurationMs: -1 },
    { mediaDurationMs: 2000.5 },
    { mediaDurationMs: Number.NaN },
    { clipStartSourceMs: -1 },
    { clipStartSourceMs: 10.5 },
    { clipStartSourceMs: null },
    { cueChannel: "audio" },
    { cueChannel: null },
  ];
  for (const meta of malformedMetas) {
    const res = extractCuesSource(encoder.encode(captionVtt), "text/vtt", meta as any);
    assert.equal(res.ok, false, `Expected malformed meta ${JSON.stringify(meta)} to fail`);
    if (!res.ok) assert.equal(res.code, "MALFORMED_FILE");
  }
});

test("caption-only cues enforce actual channel on creation and independent replay without relabeling", async () => {
  const captionRes = extractCuesSource(encoder.encode(captionVtt), "text/vtt", {
    cueChannel: "caption",
    mediaDurationMs: 2000,
  });
  assert.equal(captionRes.ok, true, captionRes.ok ? undefined : captionRes.message);
  if (!captionRes.ok) return;
  const captionRecord = captionRes.record;

  const valid = createSourceAnchor(captionRecord, {
    kind: "media_cue",
    startMs: 1000,
    endMs: 2000,
  });
  assert.equal(valid.ok, true, valid.ok ? undefined : valid.reason);
  if (!valid.ok) return;
  if (valid.anchor.locator.kind === "media") {
    assert.equal(valid.anchor.locator.channel, "caption");
  }
  const explicitCaption = createSourceAnchor(captionRecord, {
    kind: "media_cue",
    startMs: 1000,
    endMs: 2000,
    channel: "caption",
  });
  assert.equal(explicitCaption.ok, true, explicitCaption.ok ? undefined : explicitCaption.reason);

  // Explicit relabeling is rejected at creation.
  for (const channel of ["transcript", "audio", "visual_frame", "bogus", "", 7, null]) {
    const res = createSourceAnchor(captionRecord, {
      kind: "media_cue",
      startMs: 1000,
      endMs: 2000,
      channel,
    } as any);
    assert.equal(res.ok, false, `Expected creation to reject channel ${String(channel)}`);
    if (!res.ok) assert.equal(res.code, "INVALID_LOCATOR");
  }

  // Malformed media cue requests never verify.
  const malformedRequests: Array<Record<string, unknown>> = [
    { kind: "media_cue", startMs: 1000.5, endMs: 2000 },
    { kind: "media_cue", startMs: -1, endMs: 2000 },
    { kind: "media_cue", startMs: 2000, endMs: 2000 },
    { kind: "media_cue", startMs: 2001, endMs: 2000 },
    { kind: "media_cue", startMs: Number.NaN, endMs: 2000 },
    { kind: "media_cue", startMs: 1000, endMs: 2000, quote: 42 },
    { kind: "media_cue", startMs: 1000, endMs: 2000, quote: "not in caption" },
    { kind: "bogus", startMs: 1000, endMs: 2000 },
  ];
  for (const request of malformedRequests) {
    const res = createSourceAnchor(captionRecord, request as any);
    assert.equal(res.ok, false, `Expected malformed request ${JSON.stringify(request)} to fail`);
    if (!res.ok) assert.equal(res.code, "INVALID_LOCATOR");
  }
  assert.equal(createSourceAnchor(captionRecord, null as any).ok, false);

  // Independent replay after persistence accepts the true positive and rejects relabeling.
  const dir = await mkdtemp(join(tmpdir(), "sift-media-integrity-cues-"));
  try {
    const saved = await saveExtractedSource(dir, captionRecord);
    assert.equal(saved.ok, true, saved.ok ? undefined : saved.reason);
    if (!saved.ok) return;
    const loaded = await loadExtractedSource(dir, captionRecord.source.id);
    assert.equal(loaded.ok, true, loaded.ok ? undefined : loaded.reason);
    if (!loaded.ok) return;

    const replayOk = replaySourceAnchor(loaded.record, valid.anchor);
    assert.equal(replayOk.ok, true, replayOk.ok ? undefined : replayOk.reason);

    const transcriptReplay = replaySourceAnchor(
      loaded.record,
      tamperAnchor(valid.anchor, (clone) => {
        clone.locator.channel = "transcript";
      }),
    );
    assert.equal(transcriptReplay.ok, false);
    if (!transcriptReplay.ok) assert.equal(transcriptReplay.code, "INTEGRITY_MISMATCH");

    for (const channel of ["audio", "visual_frame", "bogus", 7, null]) {
      const res = replaySourceAnchor(
        loaded.record,
        tamperAnchor(valid.anchor, (clone) => {
          clone.locator.channel = channel;
        }),
      );
      assert.equal(res.ok, false, `Expected replay to reject channel ${String(channel)}`);
      if (!res.ok) assert.equal(res.code, "INVALID_LOCATOR");
    }
    const missingChannel = replaySourceAnchor(
      loaded.record,
      tamperAnchor(valid.anchor, (clone) => {
        delete clone.locator.channel;
      }),
    );
    assert.equal(missingChannel.ok, false);
    if (!missingChannel.ok) assert.equal(missingChannel.code, "INVALID_LOCATOR");

    // Malformed locator fields with recomputed IDs never verify.
    const locatorTampering: Array<(clone: any) => void> = [
      (clone) => {
        clone.locator.frameTimeMs = 1000;
      },
      (clone) => {
        clone.locator.startMs = 1000.5;
      },
      (clone) => {
        clone.locator.startMs = -1;
      },
      (clone) => {
        clone.locator.endMs = 1000;
      },
      (clone) => {
        clone.locator.sourceTimeMs = 1234;
      },
      (clone) => {
        clone.locator.endMs = 2001;
      },
    ];
    for (const mutate of locatorTampering) {
      const res = replaySourceAnchor(
        loaded.record,
        tamperAnchor(valid.anchor, mutate),
      );
      assert.equal(res.ok, false, "Expected tampered locator to fail replay");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // Transcript records only verify as transcript, never as caption.
  const transcriptRes = extractCuesSource(encoder.encode(captionVtt), "text/vtt", {
    cueChannel: "transcript",
    mediaDurationMs: 2000,
  });
  assert.equal(transcriptRes.ok, true, transcriptRes.ok ? undefined : transcriptRes.message);
  if (!transcriptRes.ok) return;
  const transcriptAnchor = createSourceAnchor(transcriptRes.record, {
    kind: "media_cue",
    startMs: 1000,
    endMs: 2000,
  });
  assert.equal(transcriptAnchor.ok, true, transcriptAnchor.ok ? undefined : transcriptAnchor.reason);
  if (!transcriptAnchor.ok) return;
  if (transcriptAnchor.anchor.locator.kind === "media") {
    assert.equal(transcriptAnchor.anchor.locator.channel, "transcript");
  }
  assert.equal(replaySourceAnchor(transcriptRes.record, transcriptAnchor.anchor).ok, true);
  const captionOnTranscript = createSourceAnchor(transcriptRes.record, {
    kind: "media_cue",
    startMs: 1000,
    endMs: 2000,
    channel: "caption",
  });
  assert.equal(captionOnTranscript.ok, false);
  const relabeledTranscript = replaySourceAnchor(
    transcriptRes.record,
    tamperAnchor(transcriptAnchor.anchor, (clone) => {
      clone.locator.channel = "caption";
    }),
  );
  assert.equal(relabeledTranscript.ok, false);
  if (!relabeledTranscript.ok) assert.equal(relabeledTranscript.code, "INTEGRITY_MISMATCH");

  // Mixed-channel matched cues cannot be verified as a single channel.
  const mixedJson = JSON.stringify([
    { startMs: 1000, endMs: 1500, text: "Caption line", channel: "caption" },
    { startMs: 1500, endMs: 2000, text: "Transcript line", channel: "transcript" },
  ]);
  const mixedRes = extractCuesSource(encoder.encode(mixedJson), "application/json", {
    mediaDurationMs: 2000,
  });
  assert.equal(mixedRes.ok, true, mixedRes.ok ? undefined : mixedRes.message);
  if (!mixedRes.ok) return;
  const mixedAcross = createSourceAnchor(mixedRes.record, {
    kind: "media_cue",
    startMs: 1000,
    endMs: 2000,
  });
  assert.equal(mixedAcross.ok, false);
  if (!mixedAcross.ok) assert.equal(mixedAcross.code, "INVALID_LOCATOR");

  const captionSlice = createSourceAnchor(mixedRes.record, {
    kind: "media_cue",
    startMs: 1000,
    endMs: 1500,
  });
  assert.equal(captionSlice.ok, true, captionSlice.ok ? undefined : captionSlice.reason);
  if (captionSlice.ok) {
    if (captionSlice.anchor.locator.kind === "media") {
      assert.equal(captionSlice.anchor.locator.channel, "caption");
    }
    assert.equal(replaySourceAnchor(mixedRes.record, captionSlice.anchor).ok, true);
  }
  const transcriptSlice = createSourceAnchor(mixedRes.record, {
    kind: "media_cue",
    startMs: 1500,
    endMs: 2000,
  });
  assert.equal(transcriptSlice.ok, true, transcriptSlice.ok ? undefined : transcriptSlice.reason);
  if (transcriptSlice.ok) {
    if (transcriptSlice.anchor.locator.kind === "media") {
      assert.equal(transcriptSlice.anchor.locator.channel, "transcript");
    }
    assert.equal(replaySourceAnchor(mixedRes.record, transcriptSlice.anchor).ok, true);
  }
});

test("malformed stored cue records never verify even with a recomputed digest", () => {
  const res = extractCuesSource(encoder.encode(captionVtt), "text/vtt", {
    cueChannel: "caption",
    mediaDurationMs: 2000,
  });
  assert.equal(res.ok, true, res.ok ? undefined : res.message);
  if (!res.ok) return;
  const record = res.record;

  const anchor = createSourceAnchor(record, {
    kind: "media_cue",
    startMs: 1000,
    endMs: 2000,
  });
  assert.equal(anchor.ok, true, anchor.ok ? undefined : anchor.reason);
  if (!anchor.ok) return;

  const mutations: Array<(clone: any) => void> = [
    (clone) => {
      clone.cues.durationMs = -1;
    },
    (clone) => {
      clone.cues.durationMs = 2000.5;
    },
    (clone) => {
      clone.cues.clipStartSourceMs = -1;
    },
    (clone) => {
      clone.cues.cues[0].channel = "audio";
    },
    (clone) => {
      clone.cues.cues[0].endMs = 2001;
    },
    (clone) => {
      clone.cues.cues[0].startMs = 1000.5;
    },
    (clone) => {
      clone.cues.cues[0].sourceTimeMs = -5;
    },
    (clone) => {
      clone.contentKind = "html";
    },
  ];
  for (const mutate of mutations) {
    const malformed = tamperRecord(record, mutate);
    assert.equal(
      verifyRecordIntegrity(malformed).ok,
      true,
      "Test record digest should be internally consistent",
    );
    const created = createSourceAnchor(malformed, {
      kind: "media_cue",
      startMs: 1000,
      endMs: 2000,
    });
    assert.equal(created.ok, false, "Malformed cue record must not create verified anchors");
    const replayed = replaySourceAnchor(malformed, anchor.anchor);
    assert.equal(replayed.ok, false, "Malformed cue record must not replay as verified");
  }
});

test("media frames enforce channels, exact boundaries, clip-relative times, and malformed-input rejection", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sift-media-integrity-frames-"));
  try {
    const videoBytes = await buildVideoBytes(dir);
    const sidecarVtt = `WEBVTT

00:00:00.000 --> 00:00:01.000
Sidecar caption line.
`;
    const res = await extractMediaSource(videoBytes, "video/mp4", {
      canonicalUrl: "https://example.org/sample.mp4",
      clipStartSourceMs: 10_000,
      requestedFrameTimesMs: [500, 1500],
      embeddedCuesBytes: encoder.encode(sidecarVtt),
      embeddedCuesMime: "text/vtt",
      cueChannel: "caption",
    });
    assert.equal(res.ok, true, res.ok ? undefined : res.message);
    if (!res.ok) return;
    const { record, frameBlobs } = res;
    assert.equal(record.contentKind, "media");
    assert.ok(frameBlobs && frameBlobs.size === 2);
    const durationMs = record.media!.probe.durationMs;
    assert.ok(Number.isInteger(durationMs) && durationMs > 1000);

    // Media cue true positives: caption channel and exact clip-relative boundary.
    const cueAnchor = createSourceAnchor(record, {
      kind: "media_cue",
      startMs: 0,
      endMs: 1000,
    });
    assert.equal(cueAnchor.ok, true, cueAnchor.ok ? undefined : cueAnchor.reason);
    if (!cueAnchor.ok) return;
    if (cueAnchor.anchor.locator.kind === "media") {
      assert.equal(cueAnchor.anchor.locator.channel, "caption");
      assert.equal(cueAnchor.anchor.locator.sourceTimeMs, 10_000);
    }
    assert.equal(replaySourceAnchor(record, cueAnchor.anchor).ok, true);

    const cueBoundary = createSourceAnchor(record, {
      kind: "media_cue",
      startMs: 0,
      endMs: durationMs,
    });
    assert.equal(cueBoundary.ok, true, cueBoundary.ok ? undefined : cueBoundary.reason);
    if (cueBoundary.ok) {
      assert.equal(replaySourceAnchor(record, cueBoundary.anchor).ok, true);
      const beyond = createSourceAnchor(record, {
        kind: "media_cue",
        startMs: 0,
        endMs: durationMs + 1,
      });
      assert.equal(beyond.ok, false);
      if (!beyond.ok) assert.equal(beyond.code, "INVALID_LOCATOR");
      const replayBeyond = replaySourceAnchor(
        record,
        tamperAnchor(cueBoundary.anchor, (clone) => {
          clone.locator.endMs = durationMs + 1;
        }),
      );
      assert.equal(replayBeyond.ok, false);
      if (!replayBeyond.ok) assert.equal(replayBeyond.code, "INVALID_LOCATOR");
    }

    for (const channel of ["transcript", "audio"]) {
      const created = createSourceAnchor(record, {
        kind: "media_cue",
        startMs: 0,
        endMs: 1000,
        channel: channel as any,
      });
      assert.equal(created.ok, false, `Expected media cue creation to reject ${channel}`);
      const replayed = replaySourceAnchor(
        record,
        tamperAnchor(cueAnchor.anchor, (clone) => {
          clone.locator.channel = channel;
        }),
      );
      assert.equal(replayed.ok, false, `Expected media cue replay to reject ${channel}`);
    }

    // Visual frame true positives: default and exact boundary intervals.
    const frameAnchor = createSourceAnchor(record, {
      kind: "media_frame",
      frameTimeMs: 1500,
    });
    assert.equal(frameAnchor.ok, true, frameAnchor.ok ? undefined : frameAnchor.reason);
    if (!frameAnchor.ok) return;
    assert.equal(frameAnchor.anchor.locator.kind, "media");
    if (frameAnchor.anchor.locator.kind === "media") {
      assert.equal(frameAnchor.anchor.locator.channel, "visual_frame");
      assert.equal(frameAnchor.anchor.locator.frameTimeMs, 1500);
      assert.equal(frameAnchor.anchor.locator.startMs, 1500);
      assert.equal(frameAnchor.anchor.locator.endMs, 1501);
      assert.equal(frameAnchor.anchor.locator.sourceTimeMs, 11_500);
    }
    const frameReplay = replaySourceAnchor(record, frameAnchor.anchor, {
      frameBlobs,
      rawSourceBytes: videoBytes,
    });
    assert.equal(frameReplay.ok, true, frameReplay.ok ? undefined : frameReplay.reason);

    const boundaryFrame = createSourceAnchor(record, {
      kind: "media_frame",
      frameTimeMs: 500,
      startMs: 0,
      endMs: durationMs,
    });
    assert.equal(boundaryFrame.ok, true, boundaryFrame.ok ? undefined : boundaryFrame.reason);
    if (!boundaryFrame.ok) return;
    assert.equal(
      replaySourceAnchor(record, boundaryFrame.anchor, { frameBlobs }).ok,
      true,
    );
    const boundaryBeyond = createSourceAnchor(record, {
      kind: "media_frame",
      frameTimeMs: 500,
      startMs: 0,
      endMs: durationMs + 1,
    });
    assert.equal(boundaryBeyond.ok, false);
    if (!boundaryBeyond.ok) assert.equal(boundaryBeyond.code, "INVALID_LOCATOR");
    const boundaryReplayBeyond = replaySourceAnchor(
      record,
      tamperAnchor(boundaryFrame.anchor, (clone) => {
        clone.locator.endMs = durationMs + 1;
      }),
    );
    assert.equal(boundaryReplayBeyond.ok, false);
    if (!boundaryReplayBeyond.ok) assert.equal(boundaryReplayBeyond.code, "INVALID_LOCATOR");

    // Tolerance boundary true positives and malformed tolerance rejection.
    const toleranceExact = createSourceAnchor(record, {
      kind: "media_frame",
      frameTimeMs: 1550,
      toleranceMs: 50,
    });
    assert.equal(toleranceExact.ok, true, toleranceExact.ok ? undefined : toleranceExact.reason);
    if (toleranceExact.ok) {
      if (toleranceExact.anchor.locator.kind === "media") {
        assert.equal(toleranceExact.anchor.locator.frameTimeMs, 1500);
      }
      assert.equal(replaySourceAnchor(record, toleranceExact.anchor, { frameBlobs }).ok, true);
    }
    const toleranceMiss = createSourceAnchor(record, {
      kind: "media_frame",
      frameTimeMs: 1550,
      toleranceMs: 49,
    });
    assert.equal(toleranceMiss.ok, false);
    for (const toleranceMs of [-1, Number.NaN, Number.POSITIVE_INFINITY, null, "5"]) {
      const badTolerance = createSourceAnchor(record, {
        kind: "media_frame",
        frameTimeMs: 1500,
        toleranceMs,
      } as any);
      assert.equal(badTolerance.ok, false, `Expected invalid tolerance ${String(toleranceMs)} to fail`);
    }

    // Malformed frame requests never verify.
    const malformedFrameRequests: Array<Record<string, unknown>> = [
      { kind: "media_frame", frameTimeMs: -1 },
      { kind: "media_frame", frameTimeMs: 1500.5 },
      { kind: "media_frame", frameTimeMs: durationMs },
      { kind: "media_frame", frameTimeMs: 1500, startMs: 0, endMs: 1000 },
      { kind: "media_frame", frameTimeMs: 1500, startMs: 1600, endMs: 1700 },
      { kind: "media_frame", frameTimeMs: 1500, startMs: 1500, endMs: 1500 },
      { kind: "media_frame", frameTimeMs: 1500, startMs: 1500.5, endMs: 1501 },
    ];
    for (const request of malformedFrameRequests) {
      const bad = createSourceAnchor(record, request as any);
      assert.equal(bad.ok, false, `Expected malformed frame request ${JSON.stringify(request)} to fail`);
    }

    // Altered visual-frame channels and locators fail independent replay.
    const frameChannelTampering: Array<{ channel?: unknown; deleteChannel?: boolean }> = [
      { channel: "caption" },
      { channel: "transcript" },
      { channel: "audio" },
      { channel: "bogus" },
      { channel: null },
      { channel: 7 },
      { deleteChannel: true },
    ];
    for (const tamper of frameChannelTampering) {
      const replayed = replaySourceAnchor(
        record,
        tamperAnchor(frameAnchor.anchor, (clone) => {
          if (tamper.deleteChannel) delete clone.locator.channel;
          else clone.locator.channel = tamper.channel;
        }),
        { frameBlobs },
      );
      assert.equal(replayed.ok, false, `Expected altered frame channel ${String(tamper.channel)} to fail`);
    }

    const nullFrameTime = replaySourceAnchor(
      record,
      tamperAnchor(frameAnchor.anchor, (clone) => {
        clone.locator.frameTimeMs = null;
      }),
      { frameBlobs },
    );
    assert.equal(nullFrameTime.ok, false);
    if (!nullFrameTime.ok) assert.equal(nullFrameTime.code, "INVALID_LOCATOR");

    const wrongFrameReplay = replaySourceAnchor(
      record,
      tamperAnchor(frameAnchor.anchor, (clone) => {
        clone.locator.frameTimeMs = 500;
      }),
      { frameBlobs },
    );
    assert.equal(wrongFrameReplay.ok, false);

    const outsideInterval = replaySourceAnchor(
      record,
      tamperAnchor(frameAnchor.anchor, (clone) => {
        clone.locator.startMs = 1600;
      }),
      { frameBlobs },
    );
    assert.equal(outsideInterval.ok, false);
    if (!outsideInterval.ok) assert.equal(outsideInterval.code, "INVALID_LOCATOR");

    const wrongFrameSourceTime = replaySourceAnchor(
      record,
      tamperAnchor(frameAnchor.anchor, (clone) => {
        clone.locator.sourceTimeMs = 11_501;
      }),
      { frameBlobs },
    );
    assert.equal(wrongFrameSourceTime.ok, false);
    if (!wrongFrameSourceTime.ok) assert.equal(wrongFrameSourceTime.code, "INTEGRITY_MISMATCH");

    const tamperedExcerpt = replaySourceAnchor(
      record,
      { ...structuredClone(frameAnchor.anchor), rawExcerpt: "Fabricated frame description" },
      { frameBlobs },
    );
    assert.equal(tamperedExcerpt.ok, false);
    if (!tamperedExcerpt.ok) assert.equal(tamperedExcerpt.code, "TAMPERED_RECORD");

    // Independent replay after disk persistence accepts true positives and rejects tampering.
    const storeDir = join(dir, "store");
    const saved = await saveExtractedSource(storeDir, record, frameBlobs);
    assert.equal(saved.ok, true, saved.ok ? undefined : saved.reason);
    if (!saved.ok) return;
    const loaded = await loadExtractedSource(storeDir, record.source.id, { loadFrames: true });
    assert.equal(loaded.ok, true, loaded.ok ? undefined : loaded.reason);
    if (!loaded.ok) return;

    const loadedReplay = replaySourceAnchor(loaded.record, frameAnchor.anchor, {
      frameBlobs: loaded.frameBlobs,
      rawSourceBytes: videoBytes,
    });
    assert.equal(loadedReplay.ok, true, loadedReplay.ok ? undefined : loadedReplay.reason);
    if (loadedReplay.ok) {
      assert.equal(loadedReplay.frame?.frameTimeMs, 1500);
    }
    const loadedReplayBadChannel = replaySourceAnchor(
      loaded.record,
      tamperAnchor(frameAnchor.anchor, (clone) => {
        clone.locator.channel = "caption";
      }),
      { frameBlobs: loaded.frameBlobs },
    );
    assert.equal(loadedReplayBadChannel.ok, false);
    const loadedReplayBadInterval = replaySourceAnchor(
      loaded.record,
      tamperAnchor(frameAnchor.anchor, (clone) => {
        clone.locator.endMs = durationMs + 1;
      }),
      { frameBlobs: loaded.frameBlobs },
    );
    assert.equal(loadedReplayBadInterval.ok, false);

    // Malformed stored media records never verify affected anchors even with recomputed digests.
    const mediaMutations: Array<{
      mutate: (clone: any) => void;
      frameOk: boolean;
      cueOk: boolean;
    }> = [
      {
        mutate: (clone) => {
          clone.media.probe.durationMs = -1;
        },
        frameOk: false,
        cueOk: false,
      },
      {
        mutate: (clone) => {
          clone.media.probe.clipStartSourceMs = -1;
        },
        frameOk: false,
        cueOk: false,
      },
      {
        mutate: (clone) => {
          clone.media.frames[1].sourceTimeMs = 11_501;
        },
        frameOk: false,
        cueOk: true,
      },
      {
        mutate: (clone) => {
          clone.media.cues.clipStartSourceMs = 0;
        },
        frameOk: true,
        cueOk: false,
      },
      {
        mutate: (clone) => {
          clone.media.cues.cues[0].channel = "audio";
        },
        frameOk: true,
        cueOk: false,
      },
    ];
    for (const mutation of mediaMutations) {
      const malformed = tamperRecord(record, mutation.mutate);
      assert.equal(verifyRecordIntegrity(malformed).ok, true);
      assert.equal(
        createSourceAnchor(malformed, { kind: "media_frame", frameTimeMs: 1500 }).ok,
        mutation.frameOk,
      );
      assert.equal(
        createSourceAnchor(malformed, { kind: "media_cue", startMs: 0, endMs: 1000 }).ok,
        mutation.cueOk,
      );
      assert.equal(
        replaySourceAnchor(malformed, frameAnchor.anchor, { frameBlobs }).ok,
        mutation.frameOk,
      );
      assert.equal(
        replaySourceAnchor(malformed, cueAnchor.anchor).ok,
        mutation.cueOk,
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
