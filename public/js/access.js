// Every request from a team tab belongs to the workspace selected by its
// server-rendered shell, including image URLs, downloads and event streams.
const encoded = globalThis.document?.querySelector?.('meta[name="webui-config"]')?.content;
export const config = encoded ? JSON.parse(decodeURIComponent(encoded)) : {};

// Updated static files can load before the running server restarts.
if (config.guest) config.team = true;
export const teamSettingsPath = config.teamManagement ? '/api/team-settings'
  : config.guestManagement ? '/api/guest-settings' : '';

export function apiPath(path) {
  if (!config.team) return path;
  return path + (path.includes('?') ? '&' : '?') + 'workspace=' + encodeURIComponent(config.workspaceId);
}

export function workspaceKey(name) {
  return config.team ? name + ':' + config.workspaceId : name;
}
