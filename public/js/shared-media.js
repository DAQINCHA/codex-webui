// Parse share names as text only. Never pass a network location to the OS,
// the browser's URL loader or FFmpeg. The server decides which hosts it owns.
export const sharePrefixes = ["blender/projects"];
const mediaSuffix = /\.(?:avif|bmp|gif|jpe?g|png|webp|mp4|m4v|mov|webm|ogv)$/i;
const volumePath = /^(?:file:\/\/(?:localhost)?)?\/Volumes\/(.+)$/i;
const prefixOf = rest => sharePrefixes.find(key => rest.slice(0, key.length + 1).toLowerCase() === key + "/");

// Distinguish malformed share paths from ordinary local filenames. In
// particular, never retry a rejected /Volumes/... path relative to the host.
export function isShareAddress(value) {
  if (/^(?:[\\/]{2}|smb:|file:[\\/]{2}(?!localhost[\\/])(?:[^\\/]|[\\/]{2}))/i.test(value)) return true;
  const volume = volumePath.exec(value);
  return !!volume && mediaSuffix.test(value) && !!prefixOf(volume[1]);
}

export function sharedMedia(value) {
  if (!value || value.length > 8192 || !mediaSuffix.test(value)) return null;
  const path = value.replaceAll("\\", "/");
  const remote = /^(?:smb:|file:(?:\/\/)?)?\/\/([a-z0-9_.-]+)\/(.+)$/i.exec(path);
  const volume = volumePath.exec(path);
  if (!remote && !volume) return null;
  const host = volume ? "" : remote[1].toLowerCase();
  const rest = volume ? volume[1] : remote[2];
  const prefix = prefixOf(rest);
  if (!prefix) return null;
  const parts = rest.slice(prefix.length + 1).split("/");
  for (let i = 0; i < parts.length; i++) {
    try { parts[i] = decodeURIComponent(parts[i]); } catch { /* Literal percent sign. */ }
    if (!parts[i] || parts[i] === "." || parts[i] === ".." || /[\x00-\x1f\\/]/.test(parts[i])) return null;
  }
  return {host, prefix, relative:parts.join("/")};
}
