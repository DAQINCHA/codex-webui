import { extname } from "node:path";
import { resolveLocalFile } from "./file-service.js";
import { mediaVersion } from "./media-thumbnail.js";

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
  const version = mediaVersion(file);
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
