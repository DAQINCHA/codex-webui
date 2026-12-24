import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createLibrary } from "./library.js";
import { workspaceAvailable } from "./team-access.js";

// Never use a process-wide 'current workspace'. Each page subscribes to one
// workspace and every action carries that same ID, including after reconnects.
export function createTeamRuntime({dataDir, request, broadcast, revoke, settings, getSharedTemplates}) {
  const spaces = new Map();
  // Keep removed workspaces in the index too. Revoking a share must never
  // cause its old threads to appear in the owner's history.
  const libraries = new Map();
  const legacyRoot = join(dataDir, "guest", "workspaces");
  const root = existsSync(legacyRoot) ? legacyRoot : join(dataDir, "team", "workspaces");
  let directories = [];
  try { directories = readdirSync(root); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  for (const id of directories) if (/^[a-f0-9]{64}$/.test(id)) loadLibrary(id);

  function loadLibrary(id) {
    if (!libraries.has(id)) {
      libraries.set(id, createLibrary({
        dataDir:join(root, id), request, team:true, getSharedTemplates,
        workspace:path => checkPath(spaces.get(id), path),
        broadcast:data => broadcast(data, id)
      }));
    }
    return libraries.get(id);
  }

  function configure(next) {
    settings = next;
    for (const [id, space] of spaces) {
      if (next.enabled && next.workspaces.some(row => row.id === id)) continue;
      spaces.delete(id);
      revoke(space.library);
    }
    if (!next.enabled) return;
    for (const entry of next.workspaces) {
      if (spaces.has(entry.id)) continue;
      const dir = join(root, entry.id);
      const space = {id:entry.id, path:entry.path, uploads:join(dir, "uploads")};
      space.library = loadLibrary(entry.id);
      spaces.set(space.id, space);
    }
  }

  function checkPath(space, path) {
    if (!space || spaces.get(space.id) !== space || (path && path !== space.path) || !workspaceAvailable(space)) {
      throw new Error("该工作区已不可用，请重新选择");
    }
    return space.path;
  }

  function listing() {
    const workspaces = settings.workspaces.filter(workspaceAvailable).map(({id, name}) => ({id, name}));
    const defaultId = workspaces.find(item => item.id === settings.defaultId)?.id || workspaces[0]?.id || "";
    return {type:"host/workspaces", workspaces, defaultId};
  }

  function clientConfig(id) {
    const {workspaces, defaultId} = listing();
    const workspaceId = workspaces.find(item => item.id === id)?.id || defaultId;
    const defaultCwd = spaces.get(workspaceId)?.path || "";
    return {team:true, workspaces, workspaceId, defaultCwd, home:"", projectless:false,
      browseRoots:defaultCwd ? [defaultCwd] : [], regenerateTitle:true};
  }

  function byThread(threadId) {
    if (threadId) for (const [id, library] of libraries) if (library.owns(threadId)) return id;
    return "";
  }

  function assertThread(space, threadId) {
    if (space ? !space.library.owns(threadId) : byThread(threadId)) throw new Error("当前工作区找不到这条对话");
  }

  function rpc(space, method, params) {
    const {threadId, cwd} = params;
    if (method === "account/logout") throw new Error("团队成员不能管理 Codex 登录");
    if (["model/list","account/rateLimits/read","host/library"].includes(method)) return params;
    if (method === "thread/list") {
      const {cursor, archived, limit, sortKey, sortDirection} = params;
      return {cursor, archived, limit, sortKey, sortDirection, cwd:space.path};
    }
    if (method === "thread/start") {
      const {model, approvalPolicy, approvalsReviewer, sandbox, sessionStartSource, groupId} = params;
      if (groupId && !space.library.snapshot().groups.some(row => row.id === groupId)) throw new Error("文件夹已移除");
      return {cwd:checkPath(space, cwd), model, approvalPolicy, approvalsReviewer, sandbox, sessionStartSource};
    }
    if (method === "host/skills" || method === "permissionProfile/list") return {...params, cwd:checkPath(space, cwd)};
    assertThread(space, threadId);
    if (method === "thread/resume") return {threadId, excludeTurns:true, cwd:space.path};
    if (method === "thread/read") return {threadId, includeTurns:params.includeTurns === true};
    if (method === "thread/delete") return {threadId};
    if (method === "turn/start" || method === "turn/steer") return {...params, cwd:checkPath(space, cwd)};
    if (method === "host/queue" && params.turn) {
      return {...params, turn:{...params.turn, cwd:checkPath(space, params.turn.cwd)}};
    }
    return params;
  }

  configure(settings);
  return {configure, listing, clientConfig, byThread, assertThread, rpc,
    refreshTemplates() {
      // Each workspace keeps its own pins, folders and thread membership.
      for (const space of spaces.values()) broadcast(space.library.snapshot(), space.id);
    },
    get(id) {
      const space = spaces.get(id);
      return space && workspaceAvailable(space) ? space : null;
    },
    active:space => spaces.get(space.id) === space,
    visible:(space, thread) => !thread.ephemeral && (space
      ? thread.cwd === space.path && space.library.owns(thread.id)
      : !byThread(thread.id))
  };
}
