import { extname } from "node:path";
import { resolveLocalPath } from "./file-service.js";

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
