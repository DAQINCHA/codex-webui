// Every request from a team tab belongs to the workspace selected by its
// server-rendered shell, including image URLs, downloads and event streams.
const encoded = globalThis.document?.querySelector?.('meta[name="webui-config"]')?.content;
export const config = encoded ? JSON.parse(decodeURIComponent(encoded)) : {};

export function apiPath(path) {
  if (!config.team) return path;
  return path + (path.includes('?') ? '&' : '?') + 'workspace=' + encodeURIComponent(config.workspaceId);
}

export function workspaceKey(name) {
  return config.team ? name + ':' + config.workspaceId : name;
}

// Messages and drafts keep absolute paths. Resolve this workspace's uploads
// by attachment ID and filename so moving the data directory preserves links.
export function workspaceUploadPath(path) {
  if (!config.team || !config.uploadsDir || typeof path !== 'string') return path;
  const match = path.match(/[\\/]workspaces[\\/]([a-f0-9]{64})[\\/]uploads[\\/](attachment-[a-z0-9]{6})[\\/]([^\\/\r\n]+)$/i);
  if (!match || match[1] !== config.workspaceId) return path;
  return [config.uploadsDir, match[2], match[3]].join(config.uploadsDir.includes('\\') ? '\\' : '/');
}
