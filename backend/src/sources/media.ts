import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCueBytes } from "./cues.ts";
import {
  computeRecordDigest,
  sha256Bytes,
  sniffMimeFromBytes,
} from "./normalize.ts";
import { buildSourceRevision } from "./provenance.ts";
import {
  DEFAULT_INGEST_LIMITS,
  EXTRACTED_RECORD_VERSION,
  EXTRACTOR_VERSION,
  HARD_MAX_FRAMES,
  type ExtractedFrameRecord,
  type ExtractedSourceRecord,
  type FrameDiffMetrics,
  type IngestLimits,
  type IngestMetadataInput,
  type MediaProbeMetadata,
  type SourceIngestResult,
  type SourceWarning,
} from "./types.ts";

const ALLOWED_MEDIA_MIMES = new Set([
  "video/webm",
  "video/mp4",
  "video/quicktime",
  "video/x-matroska",
  "video/ogg",
  "video/x-msvideo",
  "audio/mp4",
  "audio/ogg",
  "audio/wav",
]);

function execBinaryBuffer(
  cmd: "ffmpeg" | "ffprobe",
  args: string[],
  timeoutMs: number,
  maxBuffer: number,
): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        encoding: "buffer",
        timeout: timeoutMs,
        maxBuffer,
        shell: false,
      },
      (err, stdout, stderr) => {
        const stderrStr = Buffer.isBuffer(stderr)
          ? stderr.toString("utf8")
          : String(stderr ?? "");
        if (err) {
          reject(new Error(`${cmd} failed: ${stderrStr.trim() || err.message}`));
          return;
        }
        resolve({
          stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout),
          stderr: stderrStr,
        });
      },
    );
  });
}

function parsePngDimensions(png: Uint8Array): { width: number; height: number } | null {
  if (png.byteLength < 24) return null;
  // Verify PNG signature and IHDR chunk
  if (
    png[0] !== 0x89 ||
    png[1] !== 0x50 ||
    png[2] !== 0x4e ||
    png[3] !== 0x47 ||
    png[12] !== 0x49 ||
    png[13] !== 0x48 ||
    png[14] !== 0x44 ||
    png[15] !== 0x52
  ) {
    return null;
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0) return null;
  return { width, height };
}

function computeFrameDiff(
  prevGray: Uint8Array,
  currGray: Uint8Array,
  madThreshold: number,
  fractionThreshold: number,
): FrameDiffMetrics {
  const len = Math.min(prevGray.length, currGray.length);
  if (len === 0) {
    return { mad: 0, changedFraction: 0, changed: false };
  }
  let sumAbs = 0;
  let changedPixels = 0;
  for (let i = 0; i < len; i++) {
    const diff = Math.abs(currGray[i] - prevGray[i]);
    sumAbs += diff;
    if (diff >= 12) changedPixels++;
  }
  const mad = Math.round((sumAbs / len) * 1000) / 1000;
  const changedFraction = Math.round((changedPixels / len) * 10000) / 10000;
  const changed = mad >= madThreshold || changedFraction >= fractionThreshold;
  return { mad, changedFraction, changed };
}

/**
 * Generates start, middle, end (and optional adjacent) sample timestamps
 * clamped cleanly inside [0, durationMs - 1].
 */
export function sampleWindowTimestamps(
  startMs: number,
  endMs: number,
  durationMs: number,
  options: {
    includeAdjacent?: boolean;
    adjacentOffsetMs?: number;
    maxFrames?: number;
  } = {},
): number[] {
  const maxSafe = Math.max(0, Math.floor(durationMs) - 1);
  const clamp = (t: number) => Math.max(0, Math.min(maxSafe, Math.round(t)));

  const s = clamp(startMs);
  const e = clamp(endMs);
  const lo = Math.min(s, e);
  const hi = Math.max(s, e);
  const mid = Math.round((lo + hi) / 2);

  const candidates: number[] = [];
  if (options.includeAdjacent) {
    const adj = Math.max(100, Math.round(options.adjacentOffsetMs ?? 500));
    candidates.push(clamp(lo - adj));
  }
  candidates.push(lo, mid, hi);
  if (options.includeAdjacent) {
    const adj = Math.max(100, Math.round(options.adjacentOffsetMs ?? 500));
    candidates.push(clamp(hi + adj));
  }

  const uniqueSorted = Array.from(new Set(candidates)).sort((a, b) => a - b);
  const cap = Math.max(1, Math.min(options.maxFrames ?? DEFAULT_INGEST_LIMITS.maxFrames, HARD_MAX_FRAMES));
  return uniqueSorted.slice(0, cap);
}

interface FfprobeOutput {
  format?: { format_name?: string; duration?: string };
  streams?: Array<{
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    duration?: string;
  }>;
}

function extForMediaMime(mime: string): string {
  switch (mime) {
    case "video/webm":
      return ".webm";
    case "video/mp4":
    case "audio/mp4":
      return ".mp4";
    case "video/quicktime":
      return ".mov";
    case "video/x-matroska":
      return ".mkv";
    case "video/ogg":
    case "audio/ogg":
      return ".ogg";
    case "audio/wav":
      return ".wav";
    case "video/x-msvideo":
      return ".avi";
    default:
      return ".bin";
  }
}

function formatSecondsArg(ms: number): string {
  return (ms / 1000).toFixed(3);
}

export async function extractMediaSource(
  bytes: Uint8Array,
  declaredMime: string,
  meta: IngestMetadataInput = {},
  overrides: Partial<IngestLimits> = {},
): Promise<SourceIngestResult> {
  const limits: IngestLimits = { ...DEFAULT_INGEST_LIMITS, ...overrides };
  const effectiveMaxFrames = Math.min(
    Math.max(1, Math.floor(limits.maxFrames)),
    HARD_MAX_FRAMES,
  );
  const warnings: SourceWarning[] = [];

  if (bytes.byteLength === 0) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      message: "Media payload is empty.",
      warnings,
    };
  }
  if (bytes.byteLength > limits.maxBytes) {
    return {
      ok: false,
      code: "OVERSIZED_RESPONSE",
      message: `Media payload (${bytes.byteLength} bytes) exceeds limit (${limits.maxBytes} bytes).`,
      warnings,
    };
  }

  const sniffed = sniffMimeFromBytes(bytes);
  const resolvedMime = sniffed ?? declaredMime;
  if (!ALLOWED_MEDIA_MIMES.has(resolvedMime)) {
    return {
      ok: false,
      code: "UNSUPPORTED_MIME",
      message: `Unsupported or unrecognized media format (declared=${declaredMime}, sniffed=${sniffed ?? "none"}).`,
      warnings,
    };
  }

  // Write payload into an isolated temp directory (never pass user paths to ffmpeg)
  const tempDir = await mkdtemp(join(tmpdir(), "sift-media-"));
  const inputPath = join(tempDir, `input${extForMediaMime(resolvedMime)}`);

  try {
    await writeFile(inputPath, bytes);

    // 1. Probe metadata with ffprobe (no shell)
    let probeJson: FfprobeOutput;
    try {
      const { stdout } = await execBinaryBuffer(
        "ffprobe",
        [
          "-v",
          "error",
          "-print_format",
          "json",
          "-show_format",
          "-show_streams",
          inputPath,
        ],
        limits.timeoutMs,
        1024 * 1024,
      );
      probeJson = JSON.parse(stdout.toString("utf8")) as FfprobeOutput;
    } catch (err) {
      return {
        ok: false,
        code: "MALFORMED_FILE",
        message: `ffprobe failed to inspect media: ${err instanceof Error ? err.message : String(err)}`,
        warnings,
      };
    }

    const streams = probeJson.streams ?? [];
    const videoStream = streams.find((s) => s.codec_type === "video");
    const audioStream = streams.find((s) => s.codec_type === "audio");

    const rawDurationSec = Number(
      probeJson.format?.duration ?? videoStream?.duration ?? audioStream?.duration,
    );
    if (!Number.isFinite(rawDurationSec) || rawDurationSec <= 0) {
      return {
        ok: false,
        code: "MALFORMED_FILE",
        message: "Media file does not report a valid positive duration.",
        warnings,
      };
    }
    const durationMs = Math.round(rawDurationSec * 1000);
    if (durationMs > limits.maxMediaDurationMs) {
      return {
        ok: false,
        code: "MEDIA_LIMIT_EXCEEDED",
        message: `Media duration (${durationMs}ms) exceeds limit (${limits.maxMediaDurationMs}ms).`,
        warnings,
      };
    }

    const clipStartSourceMs = Math.max(0, Math.round(meta.clipStartSourceMs ?? 0));
    const probe: MediaProbeMetadata = {
      containerFormat: probeJson.format?.format_name ?? resolvedMime,
      durationMs,
      hasVideo: Boolean(videoStream),
      hasAudio: Boolean(audioStream),
      videoCodec: videoStream?.codec_name ?? null,
      audioCodec: audioStream?.codec_name ?? null,
      width: typeof videoStream?.width === "number" ? videoStream.width : null,
      height: typeof videoStream?.height === "number" ? videoStream.height : null,
      clipStartSourceMs,
    };

    // 2. Determine bounded timestamps to extract
    let requestedTimes: number[] = [];
    if (Array.isArray(meta.requestedFrameTimesMs) && meta.requestedFrameTimesMs.length > 0) {
      for (const t of meta.requestedFrameTimesMs) {
        if (typeof t !== "number" || !Number.isFinite(t) || t < 0) {
          return {
            ok: false,
            code: "INVALID_LOCATOR",
            message: `Requested frame timestamp must be a non-negative finite number (got ${String(t)}).`,
            warnings,
          };
        }
        const rounded = Math.round(t);
        if (rounded >= durationMs) {
          return {
            ok: false,
            code: "INVALID_LOCATOR",
            message: `Requested frame timestamp ${rounded}ms is outside media duration ${durationMs}ms.`,
            warnings,
          };
        }
        requestedTimes.push(rounded);
      }
      requestedTimes = Array.from(new Set(requestedTimes)).sort((a, b) => a - b);
      if (requestedTimes.length > effectiveMaxFrames) {
        return {
          ok: false,
          code: "MEDIA_LIMIT_EXCEEDED",
          message: `Requested ${requestedTimes.length} frames, exceeding bound (${effectiveMaxFrames}).`,
          warnings,
        };
      }
    } else if (meta.sampleWindow) {
      requestedTimes = sampleWindowTimestamps(
        meta.sampleWindow.startMs,
        meta.sampleWindow.endMs,
        durationMs,
        {
          includeAdjacent: meta.sampleWindow.includeAdjacent,
          adjacentOffsetMs: meta.sampleWindow.adjacentOffsetMs,
          maxFrames: effectiveMaxFrames,
        },
      );
    } else if (probe.hasVideo) {
      requestedTimes = sampleWindowTimestamps(0, Math.max(0, durationMs - 1), durationMs, {
        maxFrames: Math.min(3, effectiveMaxFrames),
      });
    }

    // 3. Extract actual frames (bounded dimensions, count, bytes)
    const frames: ExtractedFrameRecord[] = [];
    const frameBlobs = new Map<string, Uint8Array>();
    let totalFrameBytes = 0;
    let prevGray: Uint8Array | null = null;

    if (probe.hasVideo && requestedTimes.length > 0) {
      const maxDim = Math.max(64, Math.min(limits.maxFrameDimension, 1920));
      const scaleFilter = `scale='min(${maxDim},iw)':-2`;

      for (const frameTimeMs of requestedTimes) {
        const tsArg = formatSecondsArg(frameTimeMs);
        let pngBuf: Buffer;
        try {
          const res = await execBinaryBuffer(
            "ffmpeg",
            [
              "-nostdin",
              "-v",
              "error",
              "-ss",
              tsArg,
              "-i",
              inputPath,
              "-frames:v",
              "1",
              "-vf",
              scaleFilter,
              "-f",
              "image2pipe",
              "-vcodec",
              "png",
              "pipe:1",
            ],
            limits.timeoutMs,
            limits.maxFrameBytes,
          );
          pngBuf = res.stdout;
        } catch (err) {
          return {
            ok: false,
            code: "EXTRACTION_FAILED",
            message: `Failed to extract frame at ${frameTimeMs}ms: ${err instanceof Error ? err.message : String(err)}`,
            warnings,
          };
        }

        const dims = parsePngDimensions(pngBuf);
        if (!dims) {
          return {
            ok: false,
            code: "EXTRACTION_FAILED",
            message: `Extracted frame at ${frameTimeMs}ms was not a valid PNG image.`,
            warnings,
          };
        }

        if (pngBuf.byteLength > limits.maxFrameBytes) {
          return {
            ok: false,
            code: "MEDIA_LIMIT_EXCEEDED",
            message: `Frame at ${frameTimeMs}ms (${pngBuf.byteLength} bytes) exceeds per-frame limit.`,
            warnings,
          };
        }
        totalFrameBytes += pngBuf.byteLength;
        if (totalFrameBytes > limits.maxTotalFrameBytes) {
          return {
            ok: false,
            code: "MEDIA_LIMIT_EXCEEDED",
            message: `Total extracted frame bytes (${totalFrameBytes}) exceeds limit (${limits.maxTotalFrameBytes}).`,
            warnings,
          };
        }

        // Compute tiny 64x36 grayscale buffer for deterministic frame-change detection
        let diffFromPrev: FrameDiffMetrics | null = null;
        try {
          const { stdout: grayBuf } = await execBinaryBuffer(
            "ffmpeg",
            [
              "-nostdin",
              "-v",
              "error",
              "-ss",
              tsArg,
              "-i",
              inputPath,
              "-frames:v",
              "1",
              "-vf",
              "scale=64:36",
              "-f",
              "rawvideo",
              "-pix_fmt",
              "gray",
              "pipe:1",
            ],
            limits.timeoutMs,
            64 * 36 * 2,
          );
          if (grayBuf.byteLength >= 64 * 36) {
            if (prevGray !== null) {
              diffFromPrev = computeFrameDiff(
                prevGray,
                grayBuf,
                limits.frameChangeThreshold,
                limits.frameChangeFractionThreshold,
              );
            }
            prevGray = new Uint8Array(grayBuf);
          }
        } catch {
          warnings.push({
            code: "FRAME_DIFF_UNAVAILABLE",
            message: `Could not compute pixel diff for frame at ${frameTimeMs}ms.`,
            severity: "info",
            location: `media:${frameTimeMs}`,
          });
        }

        const sha256 = sha256Bytes(pngBuf);
        const frameId = `frm:${frameTimeMs}:${sha256.slice(0, 12)}`;
        const artifactFileName = `${frameId.replace(/[^a-zA-Z0-9_-]/g, "_")}.png`;
        frameBlobs.set(frameId, new Uint8Array(pngBuf));

        frames.push({
          frameId,
          frameTimeMs,
          sourceTimeMs: clipStartSourceMs > 0 ? clipStartSourceMs + frameTimeMs : null,
          width: dims.width,
          height: dims.height,
          mimeType: "image/png",
          sha256: `sha256:${sha256}`,
          byteLength: pngBuf.byteLength,
          artifactFileName,
          diffFromPrev,
        });
      }
    } else if (!probe.hasVideo && requestedTimes.length > 0) {
      warnings.push({
        code: "NO_VIDEO_STREAM",
        message: "Media has no video stream; skipped frame extraction.",
        severity: "info",
        location: "media",
      });
    }

    // 4. Optional sidecar captions/transcript supplied with media
    let cuesRecord = null;
    const untrustedFlags = [];
    if (meta.embeddedCuesBytes && meta.embeddedCuesBytes.byteLength > 0) {
      const cueParsed = parseCueBytes(
        meta.embeddedCuesBytes,
        meta.embeddedCuesMime ?? "text/vtt",
        {
          channel: meta.cueChannel === undefined ? "caption" : meta.cueChannel,
          clipStartSourceMs,
          maxCues: limits.maxCues,
          durationMs,
        },
      );
      if (cueParsed.ok) {
        cuesRecord = cueParsed.record;
        warnings.push(...cueParsed.warnings);
        untrustedFlags.push(...cueParsed.untrustedFlags);
      } else {
        warnings.push({
          code: cueParsed.code,
          message: `Sidecar cues rejected: ${cueParsed.message}`,
          severity: "warning",
          location: "media:cues",
        });
      }
    }

    const source = buildSourceRevision(bytes, resolvedMime, meta);
    const baseRecord: Omit<ExtractedSourceRecord, "recordDigest"> = {
      version: EXTRACTED_RECORD_VERSION,
      extractorVersion: EXTRACTOR_VERSION,
      extractionSettings: {
        maxPages: limits.maxPages,
        maxFrames: effectiveMaxFrames,
        maxFrameDimension: limits.maxFrameDimension,
        clipStartSourceMs,
        requestedFrameTimesMs: requestedTimes,
      },
      source,
      contentKind: "media",
      untrustedContent: true,
      warnings,
      untrustedFlags,
      leads: [],
      media: {
        probe,
        frames,
        cues: cuesRecord,
      },
    };

    return {
      ok: true,
      record: {
        ...baseRecord,
        recordDigest: computeRecordDigest(baseRecord),
      },
      frameBlobs,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
