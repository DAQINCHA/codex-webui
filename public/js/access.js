// Every request from a guest tab belongs to the workspace selected by its
// server-rendered shell, including image URLs, downloads and event streams.
const encoded = globalThis.document?.querySelector?.('meta[name="webui-config"]')?.content;
export const config = encoded ? JSON.parse(decodeURIComponent(encoded)) : {};

export function apiPath(path) {
  if (!config.guest) return path;
  return path + (path.includes('?') ? '&' : '?') + 'workspace=' + encodeURIComponent(config.workspaceId);
}

export function workspaceKey(name) {
  return config.guest ? name + ':' + config.workspaceId : name;
}
