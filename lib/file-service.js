import { lstatSync, realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inside } from "./folder-service.js";

export const LOCAL_FILE_MAX_BYTES = 512 * 1024 * 1024;

function canonicalRoots(roots) {
  const result = [];
  for (const root of roots || []) {
    try {
      const canonical = realpathSync(resolve(root));
      if (!result.includes(canonical)) result.push(canonical);
    } catch { /* Ignore unavailable roots. */ }
  }
  return result;
}

function decodePath(value) {
  try { return decodeURIComponent(value); }
  catch { return value; }
}

function expandFilePath(value, home, kind) {
  const input = String(value || "").trim();
  if (!input || input.length > 8192 || input.includes("\0")) throw new Error(`Invalid ${kind.toLowerCase()} path`);
  if (/^file:/i.test(input)) return fileURLToPath(input);
  if (kind === "File" && /^sandbox:/i.test(input)) return decodePath(input.replace(/^sandbox:/i, ""));
  if (input === "~") return home;
  // Image paths are literal filenames. Only download links carry escaped path segments.
  const fromHome = input.startsWith("~/") || input.startsWith("~\\");
  const path = fromHome ? input.slice(2) : input;
  const expanded = kind === "File" ? decodePath(path) : path;
  return fromHome ? resolve(home, expanded) : expanded;
}

export function resolveLocalPath(input, kind, limit, {
  cwd = process.cwd(),
  home = process.env.HOME || process.cwd(),
  allowedRoots = [home],
  maxBytes = limit,
  checkPath,
} = {}) {
  const candidate = resolve(cwd, expandFilePath(input, home, kind));
  // A directory link can cross the privacy boundary in either direction.
  checkPath?.(candidate);
  const roots = canonicalRoots(allowedRoots);
  if (!roots.length) throw new Error(`No ${kind.toLowerCase()} roots are available`);

  const metadata = lstatSync(candidate);
  if (metadata.isSymbolicLink() || !metadata.isFile()) throw new Error(`${kind} not found`);
  const path = realpathSync(candidate);
  if (path !== candidate) checkPath?.(path);
  if (!roots.some(root => inside(path, root))) throw new Error(`${kind} is outside allowed roots`);

  if (metadata.size > maxBytes) throw new Error(`${kind} is too large`);
  return { path, size: metadata.size, filename: basename(path), mtimeMs: metadata.mtimeMs };
}

export function resolveLocalFile(input, options) {
  return resolveLocalPath(input, "File", LOCAL_FILE_MAX_BYTES, options);
}
