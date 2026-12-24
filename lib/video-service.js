import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { extname } from "node:path";
import { promisify } from "node:util";
import { resolveLocalFile } from "./file-service.js";

const videoTypes = new Map([
  [".mp4", ["video/mp4", "mov"]],
  [".m4v", ["video/mp4", "mov"]],
  [".mov", ["video/quicktime", "mov"]],
  [".webm", ["video/webm", "matroska"]],
  [".ogv", ["video/ogg", "ogg"]],
]);

export function resolveLocalVideo(input, options) {
  const file = resolveLocalFile(input, options);
  const type = videoTypes.get(extname(file.path).toLowerCase());
  if (!type || !file.size) throw new Error("Video unavailable");
  const version = createHash("sha256").update(`${file.path}\0${file.size}\0${file.mtimeMs}`).digest("hex");
  return { ...file, contentType:type[0], demuxer:type[1], version };
}

// Both offsets are inclusive, as in createReadStream. Players can also
// request the last N bytes to read the index of a movie.
export function videoRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || !(match[1] || match[2])) return null;
  const [, from, to] = match;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

const runFile = promisify(execFile);
const posters = new Map();
const pending = new Map();
let lastPoster = Promise.resolve();

async function extractPoster(file) {
  // A queued file might have become a symlink. Force the expected demuxer
  // and local input so a renamed playlist cannot initiate network requests.
  if (realpathSync(file.path) !== file.path) return null;
  const { stdout } = await runFile("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "1",
    "-protocol_whitelist", "file", "-f", file.demuxer, "-i", file.path,
    "-map", "0:v:0", "-frames:v", "1", "-filter_threads", "1",
    "-vf", "scale='min(720,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    "-threads", "1", "-q:v", "5", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1",
  ], { encoding:"buffer", timeout:8000, killSignal:"SIGKILL", maxBuffer:512 * 1024, windowsHide:true });
  if (!stdout.length) return null;
  posters.set(file.version, stdout);
  if (posters.size > 64) posters.delete(posters.keys().next().value);
  return stdout;
}

// One decoder at a time. A slow or missing decoder never blocks playback.
export function videoPoster(file) {
  const key = file.version;
  if (posters.has(key)) return posters.get(key);
  if (pending.has(key)) return pending.get(key);
  if (pending.size >= 12) return null;
  const job = lastPoster.then(() => extractPoster(file)).catch(() => null)
    .finally(() => pending.delete(key));
  pending.set(key, job);
  lastPoster = job;
  return job;
}
