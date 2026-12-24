import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveLocalPath } from "./file-service.js";
import { inside, privatePath } from "./folder-service.js";

export const LOCAL_IMAGE_MAX_BYTES = 25 * 1024 * 1024;

const IMAGE_TYPES = new Map([
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".gif", "image/gif"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
]);

export function resolveLocalImage(input, options) {
  const file = resolveLocalPath(input, "Image", LOCAL_IMAGE_MAX_BYTES, options);
  const contentType = IMAGE_TYPES.get(extname(file.path).toLowerCase());
  if (!contentType) throw new Error("Unsupported image type");
  return { ...file, contentType };
}

// Only Codex events and history can associate a generated file with a thread.
// A path in Markdown or a browser request is never proof of ownership.
export function createGeneratedImages(getRoot, home) {
  const threads = new Map();

  function candidate(input) {
    if (typeof input !== "string" || input.length > 8192) return;
    const path = input.startsWith("~/") ? resolve(home, input.slice(2)) : input;
    if (isAbsolute(path) && inside(resolve(path), getRoot())) return resolve(path);
  }

  function observe(threadId, items) {
    if (!threadId || typeof threadId !== "string" || !Array.isArray(items)) return;
    const paths = threads.get(threadId) || new Set();
    threads.delete(threadId);
    threads.set(threadId, paths);
    if (threads.size > 512) threads.delete(threads.keys().next().value);
    for (const item of items) {
      if (item?.type !== "imageGeneration") continue;
      const result = item.result;
      const path = candidate(item.savedPath || item.saved_path || item.path || result?.path ||
        result?.filePath || result?.file_path || result);
      if (!path) continue;
      paths.add(path);
      if (paths.size > 512) paths.delete(paths.values().next().value);
    }
  }

  function lookup(threadId, input) {
    const path = candidate(input);
    if (!path) return null;
    const paths = threads.get(threadId);
    const root = getRoot(), child = relative(root, path), parts = child.split(sep);
    // Some older turns only contain a reference in the thread's own directory.
    const ownDirectory = parts.length === 2 && parts[0] === threadId;
    if (!paths || (!ownDirectory && !paths.has(path)) || privatePath(child) ||
        parts.some(part => part.startsWith("."))) throw new Error("Image unavailable");
    const file = resolveLocalImage(path, {allowedRoots:[root]});
    const expected = join(realpathSync(dirname(root)), basename(root), child);
    if (file.path !== expected || lstatSync(file.path).nlink !== 1) throw new Error("Image unavailable");
    return file;
  }

  return {observe, lookup, forget:threadId => threads.delete(threadId)};
}
