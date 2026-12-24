import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { promisify } from "node:util";

const imageFormats = new Map([
  ["image/png", "png_pipe"], ["image/jpeg", "jpeg_pipe"], ["image/bmp", "bmp_pipe"],
  ["image/webp", "webp_pipe"], ["image/avif", "mov"],
]);

export function mediaVersion(file) {
  return createHash("sha256").update(`${file.path}\0${file.size}\0${file.mtimeMs}`).digest("hex");
}

const runFile = promisify(execFile);
const posters = new Map();
const pending = new Map();
let lastPoster = Promise.resolve();

async function extractPoster(file, image) {
  // A queued file might have become a symlink. Force the expected demuxer
  // and local input so a renamed playlist cannot initiate network requests.
  if (realpathSync(file.path) !== file.path) return null;
  const { stdout } = await runFile("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "1",
    "-protocol_whitelist", "file", "-f", file.demuxer, "-i", file.path,
    "-map", "0:v:0", "-frames:v", "1", "-filter_threads", "1",
    "-vf", "scale='min(720,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    "-threads", "1", ...(image ? ["-c:v", "libwebp", "-quality", "85"] : ["-q:v", "5", "-c:v", "mjpeg"]),
    "-f", "image2pipe", "pipe:1",
  ], { encoding:"buffer", timeout:8000, killSignal:"SIGKILL", maxBuffer:512 * 1024, windowsHide:true });
  if (!stdout.length || (image && stdout.length >= file.size)) return null;
  posters.set(file.version, stdout);
  if (posters.size > 64) posters.delete(posters.keys().next().value);
  return stdout;
}

// One decoder at a time. A slow or missing decoder never blocks playback.
export function mediaThumbnail(file) {
  const image = file.contentType.startsWith("image/");
  if (image) {
    const demuxer = imageFormats.get(file.contentType);
    // Keep small images and animated GIFs intact.
    if (!demuxer || file.size <= 64 * 1024) return null;
    file = {...file, demuxer, version:mediaVersion(file)};
  }
  const key = file.version;
  if (posters.has(key)) return posters.get(key);
  if (pending.has(key)) return pending.get(key);
  if (pending.size >= 12) return null;
  const job = lastPoster.then(() => extractPoster(file, image)).catch(() => null)
    .finally(() => pending.delete(key));
  pending.set(key, job);
  lastPoster = job;
  return job;
}
