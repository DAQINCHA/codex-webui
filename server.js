import { createUsageReader } from "./lib/usage.js";
import { gzipSync } from "node:zlib";
import { createTaskQueue } from "./lib/task-queue.js";
import { createSideChats } from "./lib/side-chat.js";
import { createThreadTitles } from "./lib/thread-titles.js";
import { parseThreadSearch, searchThreads } from "./lib/thread-search.js";
import { createLibrary } from "./lib/library.js";
import { createTeamAccess } from "./lib/team-access.js";
import { createTeamRuntime } from "./lib/team-runtime.js";
import { createHash } from "node:crypto";
import { statSync, createReadStream, readFileSync, realpathSync } from "node:fs";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve, extname, basename, sep } from "node:path";
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:http";
import { hostname, tmpdir } from "node:os";
import { inside, privatePath, defaultBrowseRoots, isDirectory, listFolders, resolveBrowsePath } from "./lib/folder-service.js";
import { applyReviewPatch } from "./lib/review-service.js";
import { ReviewDiffStore, parseReviewPatchRequest } from "./lib/review-state.js";
import { unifiedDiffFromFileChanges } from "./public/codex-surfaces.js";
import { rpcErrorPayload } from "./public/bridge-errors.js";
import { readWorkspaceContext } from "./lib/workspace-context.js";
import { searchWorkspaceFiles } from "./lib/file-search.js";
import { resolveLocalFile } from "./lib/file-service.js";
import { sharePrefixes } from "./public/js/shared-media.js";
import { createGeneratedImages, resolveLocalImage } from "./lib/image-service.js";
import { mediaThumbnail, mediaVersion } from "./lib/media-thumbnail.js";
import { resolveLocalVideo, videoRange } from "./lib/video-service.js";
import { createSidebarProjects } from "./lib/sidebar-projects.js";
import { LiveSessionStore } from "./lib/live-session-service.js";
import {
  createPasswordSession,
  createStoredPassword,
  isAllowedBrowserRpcMethod,
  isAuthorizedHttpRequest,
  isRequestAuthorized,
  networkListeners,
  passwordSessionCookie,
  resolvePublicAsset,
  resolveSafeRegularFile,
  storedPasswordSessionSecret,
  unauthorizedResponse,
  verifyStoredPassword,
} from "./lib/server-security.js";
import { loadStoredPassword, passwordStorePath, saveStoredPassword } from "./lib/password-store.js";
import {
  createAccountIdentityLoader,
  fetchProfileAvatar,
  isLocalAccountRequest,
  resolveAccountIdentity,
  toPublicAccountIdentity,
} from "./lib/profile-service.js";

const appRoot = import.meta.dirname;
const dataDir = resolve(process.env.CODEX_WEBUI_DATA_DIR || join(appRoot, "data"));
const uploadsDir = join(dataDir, "uploads");
const publicDir = resolve(appRoot, "public");
const host = process.env.HOST || "127.0.0.1";
const listeners = networkListeners(process.env.CODEX_WEBUI_LISTEN, host);
const setupHost = process.env.CODEX_WEBUI_SETUP_HOST;
if (setupHost && !listeners.some(({address}) => address === setupHost)) {
  throw new Error("CODEX_WEBUI_SETUP_HOST must be a listening address");
}
const port = Number(process.env.PORT || 8899);
const accessToken = process.env.CODEX_WEBUI_ACCESS_TOKEN || null;
const environmentPassword = process.env.CODEX_WEBUI_PASSWORD || null;
const managedPasswordPath = passwordStorePath(process.env, dataDir);
for (const path of [dataDir, managedPasswordPath]) {
  if (path === publicDir || path.startsWith(publicDir + sep)) {
    throw new Error("WebUI data and credentials must be stored outside public/");
  }
}
let managedPassword = environmentPassword || accessToken ? null : loadStoredPassword(managedPasswordPath);
let authSecret = environmentPassword || accessToken || storedPasswordSessionSecret(managedPassword);
let passwordSetupInProgress = false;
const localhostOnly = listeners.every(({address}) => ["127.0.0.1", "::1", "localhost"].includes(address));
const homeDir = process.env.HOME || process.cwd();
const projectless = process.env.CODEX_WEBUI_PROJECTLESS === "true";
const configuredReviewRoot = process.env.CODEX_WEBUI_REVIEW_ROOT || null;
if (projectless && !configuredReviewRoot) {
  throw new Error("CODEX_WEBUI_REVIEW_ROOT is required when CODEX_WEBUI_PROJECTLESS=true");
}
const defaultCwd = resolve(process.env.CODEX_WEBUI_CWD || (projectless ? homeDir : appRoot));
const servicesDir = resolve(appRoot, "..");
// Shares and services use the same parent. Keep the browser's existing roots.
const machine = hostname().toLowerCase();
const mediaShares = {
  hosts: new Set(["localhost", machine, machine + ".local", ...listeners.map(({address}) => address.toLowerCase())]),
  roots: new Map(basename(servicesDir) === "services"
    ? sharePrefixes.map(prefix => [prefix, resolve(servicesDir, "..", prefix)]).filter(([, root]) => isDirectory(root))
    : []),
};
const suggested = basename(servicesDir) === "services"
  ? [servicesDir, resolve(servicesDir, "../blender"), resolve(servicesDir, "../comfyui")]
  : [];
const extraRoots = process.env.CODEX_WEBUI_WORKSPACE_ROOTS?.split(":").filter(Boolean) ?? suggested;
const candidates = [...defaultBrowseRoots(homeDir), defaultCwd, ...extraRoots.map(path => resolve(appRoot, path))];
const browseRoots = [...new Set(candidates.filter(isDirectory))].filter((path, _, roots) =>
  !roots.some(root => root !== path && inside(path, root)));

function workspace(cwd) {
  const path = resolveBrowsePath(cwd || defaultCwd, browseRoots, homeDir);
  if (!isDirectory(path)) throw new Error("工作目录不可用");
  return path;
}

function allowDownload(path, uploads = uploadsDir) {
  if (path === resolve(managedPasswordPath) || inside(path, generatedRoot()) ||
      (!path.startsWith(uploads + sep) && (privatePath(path) || path.startsWith(dataDir + sep)))) {
    throw new Error("File unavailable");
  }
}
const imageRoots = [...new Set([...browseRoots, uploadsDir, resolve(tmpdir()), resolve("/tmp")])];
const fileRoots = [...new Set([...browseRoots, uploadsDir, defaultCwd, resolve(tmpdir()), resolve("/tmp")])];
const reviewRoots = [resolve(configuredReviewRoot || defaultCwd)];
const sseClients = new Set();
const approvals = new Map();
const approvalMethods = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "item/tool/requestUserInput",
]);
const pending = new Map();
const reviewDiffs = new ReviewDiffStore();
const sidebarProjects = createSidebarProjects(request);
const tasks = createTaskQueue({request, broadcast, workspace, approvals});
const sideChats = createSideChats({request, sendRaw, workspace});
const threadTitles = createThreadTitles({request, sendRaw});
const library = createLibrary({
  dataDir, request, workspace, broadcast,
  onTemplatesChanged:() => teamRuntime.refreshTemplates()
});
const teamAccess = createTeamAccess({
  dataDir, port, listeners, workspace, listen:teamPort => listen(teamPort, true),
  matchesAdminPassword:password => password === environmentPassword || password === accessToken ||
    verifyStoredPassword(password, managedPassword),
  onChange(next, previous) {
    teamRuntime.configure(next);
    const listing = teamRuntime.listing();
    for (const client of sseClients) {
      if (!client.team || client.writableEnded) continue;
      if (!next.enabled || previous.session !== next.session) {
        client.end(`data: ${JSON.stringify({type:"host/signedOut", disabled:!next.enabled})}\n\n`);
      } else {
        client.write(`data: ${JSON.stringify(listing)}\n\n`);
        if (!teamRuntime.get(client.spaceId)) client.end();
      }
    }
  }
});
const teamRuntime = createTeamRuntime({
  dataDir, request, broadcast, settings:teamAccess.initial,
  getSharedTemplates:() => library.snapshot().templates,
  revoke({owns, snapshot}) {
    tasks.revoke(owns);
    sideChats.revoke(owns);
    for (const id of Object.keys(snapshot().byThread)) threadTitles.cancel(id);
    for (const [id, message] of approvals) {
      if (!owns(message.params?.threadId)) continue;
      approvals.delete(id);
      if (connected) sendRaw({id, error:{code:-32600, message:"团队访问已撤销"}});
    }
  }
});
const teamStarts = new Set();
const liveSessions = new LiveSessionStore();
let codexSessionsRoot = resolve(process.env.CODEX_HOME || join(homeDir, ".codex"), "sessions");
const generatedRoot = () => resolve(codexSessionsRoot, "..", "generated_images");
const generatedImages = createGeneratedImages(generatedRoot, homeDir);
let seq = 1;
let codex = null;
let cliVersion = "";
let stdoutBuffer = "";
let connected = false;
let shuttingDown = false;
let restartTimer = null;
let httpClosed = false;
const usageReader = createUsageReader(request, () => codexSessionsRoot);
const accountLoader = createAccountIdentityLoader(async (refresh) => {
  const account = await request("account/read", { refreshToken: refresh });
  return resolveAccountIdentity(account);
});

function bridgeStatus() {
  return { type: "bridge/status", status: connected ? "connected" : "connecting", cliVersion };
}

function startCodex() {
  if (shuttingDown) return;
  if (codex) return;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  const child = spawn("codex", ["app-server", "--stdio"], {
    cwd: defaultCwd,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  codex = child;
  connected = false;
  // Query the same CLI once per launch without delaying the connection.
  cliVersion = "";
  execFile("codex", ["--version"], { cwd: defaultCwd, timeout: 5000, windowsHide: true }, (error, stdout) => {
    if (error || codex !== child) return;
    cliVersion = stdout.trim().match(/^codex(?:-cli)?\s+v?(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)$/)?.[1] || "";
    if (connected && cliVersion) broadcast(bridgeStatus());
  });
  stdoutBuffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk;
    for (;;) {
      const pos = stdoutBuffer.indexOf("\n");
      if (pos < 0) break;
      const line = stdoutBuffer.slice(0, pos).trim();
      stdoutBuffer = stdoutBuffer.slice(pos + 1);
      if (!line) continue;
      try { handleCodex(JSON.parse(line)); }
      catch (error) { console.error("[codex-webui] invalid app-server JSON"); }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (data) => console.error("[codex app-server]", String(data).trimEnd()));
  child.on("error", error => console.error("[codex-webui] Codex failed:", error.message));
  child.stdin.on("error", error => { if (!shuttingDown) console.error("[codex-webui] Codex input:", error.message); });
  child.on("close", (code, signal) => {
    connected = false;
    cliVersion = "";
    accountLoader.invalidate();
    reviewDiffs.clear();
    liveSessions.clear();
    approvals.clear();
    tasks.disconnect();
    sideChats.disconnect();
    threadTitles.disconnect();
    broadcast({ type: "bridge/status", status: "disconnected", code, signal });
    for (const item of pending.values()) item.reject(new Error("Codex app-server exited"));
    pending.clear();
    if (codex === child) codex = null;
    if (shuttingDown) maybeFinishShutdown();
    else restartTimer = setTimeout(startCodex, 1000);
  });
  initialize().catch((error) => {
    console.error("[codex-webui] initialize failed", error);
    terminateCodex();
  });
}

function terminateCodex(signal = "SIGTERM") {
  const child = codex;
  if (!child || child.exitCode !== null) return;
  if (process.platform !== "win32" && child.pid) {
    try { process.kill(-child.pid, signal); return; }
    catch { /* Fall back to terminating the wrapper process. */ }
  }
  child.kill(signal);
}

function maybeFinishShutdown() {
  if (shuttingDown && httpClosed && !codex) process.exit(0);
}

function sendRaw(message) {
  if (shuttingDown) throw new Error("Codex WebUI is shutting down");
  startCodex();
  codex.stdin.write(JSON.stringify(message) + "\n");
}

function request(method, params = {}) {
  const id = seq++;
  sendRaw({ id, method, params });
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Codex request timed out: ${method}`));
    }, 30000);
    pending.set(id, {
      resolve: (value) => { clearTimeout(timer); resolvePromise(value); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
  });
}

async function initialize() {
  const result = await request("initialize", {
    clientInfo: { name: "codex-webui", title: "Codex WebUI", version: "0.2.0" },
    capabilities: { experimentalApi: true },
  });
  sendRaw({ method: "initialized", params: {} });
  if (typeof result?.codexHome === "string") codexSessionsRoot = resolve(result.codexHome, "sessions");
  sidebarProjects.invalidate();
  connected = true;
  broadcast({ ...bridgeStatus(), info: result });
}

function handleCodex(message) {
  if (message.id !== undefined && ("result" in message || "error" in message)) {
    const item = pending.get(Number(message.id));
    if (item) {
      pending.delete(Number(message.id));
      if (message.error) item.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else item.resolve(message.result);
      return;
    }
  }
  if (message.method && message.params && (threadTitles.route(message) || sideChats.route(message))) return;
  if (message.id !== undefined && message.method) {
    if (approvalMethods.has(message.method)) approvals.set(message.id, message);
    broadcast({ type: "codex/request", payload: message });
    return;
  }
  if (message.method) {
    if (message.method === "serverRequest/resolved") approvals.delete(message.params?.requestId);
    if (message.method === "thread/archived" || message.method === "thread/deleted") {
      liveSessions.forgetThread(message.params?.threadId);
      generatedImages.forget(message.params?.threadId);
    }
    if (message.method === "item/completed") generatedImages.observe(message.params?.threadId, [message.params?.item]);
    if (message.method === "turn/completed") generatedImages.observe(message.params?.threadId, message.params?.turn?.items);
    if (message.method === "project/changed" || message.method === "thread/project/updated") sidebarProjects.invalidate();
    if (message.method === "account/updated") {
      accountLoader.invalidate();
      usageReader.invalidate();
      message.params = {};
    }
    if (message.method === "account/rateLimits/updated") {
      usageReader.update(message.params?.rateLimits);
      message.params = { rateLimits: { limitId: message.params?.rateLimits?.limitId } };
    }
    if (message.method === "turn/diff/updated") reviewDiffs.record(message.params || {});
    if (message.method === "item/fileChange/patchUpdated") recordFileChangeDiff(message.params || {});
    if (message.method === "item/completed" && message.params?.item?.type === "fileChange") {
      recordFileChangeDiff({ ...message.params, changes: message.params.item.changes });
    }
    tasks.notify(message.method, message.params);
    broadcast({ type: "codex/notification", payload: message });
  }
}

function recordFileChangeDiff({ threadId, turnId, changes }) {
  const diff = unifiedDiffFromFileChanges(Array.isArray(changes) ? changes : []);
  if (diff) reviewDiffs.record({ threadId, turnId, diff });
}

function recordTurnItems(method, params, result) {
  if (method === "host/thread/live") generatedImages.observe(params.threadId, result?.turn?.items);
  if (!["thread/read", "thread/resume", "thread/turns/list"].includes(method)) return;
  const threadId = result?.thread?.id || params?.threadId;
  const turns = result?.thread?.turns || result?.data || [];
  if (typeof threadId !== "string" || !Array.isArray(turns)) return;
  for (const turn of turns) {
    generatedImages.observe(threadId, turn?.items);
    const changes = (turn?.items || []).flatMap((item) => item?.type === "fileChange" && Array.isArray(item.changes) ? item.changes : []);
    const diff = unifiedDiffFromFileChanges(changes);
    if (typeof turn?.id === "string" && diff) reviewDiffs.record({ threadId, turnId: turn.id, diff });
  }
}

async function applyStoredReviewPatch({ threadId, turnId, action }, space) {
  const { diff } = reviewDiffs.begin(threadId, turnId, action);
  let success = false;
  try {
    const result = await request("thread/read", { threadId, includeTurns: false });
    const cwd = result?.thread?.cwd;
    if (typeof cwd !== "string" || !cwd) throw new Error("Thread working directory is unavailable");
    if (space && (!teamRuntime.active(space) || cwd !== space.path)) throw new Error("工作区已变更");
    const patch = await applyReviewPatch({ cwd, diff, action }, space ? [space.path] : reviewRoots);
    success = true;
    return patch;
  } finally {
    reviewDiffs.finish(threadId, turnId, action, success);
  }
}

async function readLiveThread(threadId) {
  if (typeof threadId !== "string" || !threadId) throw new Error("Invalid thread id");
  let path = liveSessions.pathFor(threadId);
  if (!path) {
    const result = await request("thread/read", { threadId, includeTurns: false });
    liveSessions.rememberThread(result?.thread);
    path = liveSessions.pathFor(threadId);
  }
  if (!path) return { active: false, turn: null, lastEventAt: null };
  const child = relative(codexSessionsRoot, resolve(path));
  const safePath = child && !child.startsWith("..") ? resolveSafeRegularFile(codexSessionsRoot, child) : null;
  if (!safePath) throw new Error("Thread rollout is outside the Codex sessions directory");
  return liveSessions.read(safePath);
}

function broadcast(data, spaceId) {
  const params = data.payload?.params;
  if (spaceId === undefined) {
    const threadId = data.queue?.threadId || params?.threadId || params?.thread?.id;
    spaceId = teamRuntime.byThread(threadId);
    // Codex can announce a new thread before returning its ID to the caller.
    // Its creator will publish it after recording workspace membership.
    if (!spaceId && data.payload?.method === "thread/started" && teamStarts.size) return;
  }
  const shared = data.type === "bridge/status" || data.payload?.method === "account/rateLimits/updated" ||
    data.payload?.method === "account/updated";
  const text = JSON.stringify(data);
  for (const client of sseClients) {
    if (client.writableEnded || (!shared && client.spaceId !== spaceId)) continue;
    const value = client.team && data.info ? JSON.stringify({type:data.type, status:data.status, cliVersion:data.cliVersion}) : text;
    client.write(`data: ${value}\n\n`);
  }
}

function localAccount(req) {
  return !req.team && !req.headers["x-forwarded-for"] && !req.headers.forwarded && !req.headers["x-real-ip"] &&
    isLocalAccountRequest(req.socket.remoteAddress, req.headers.host, req.headers["sec-fetch-site"]);
}

async function browserRpc(method, params, req) {
  const library = req.library;
  if (threadTitles.owns(params.threadId)) throw new Error("自动命名会话不可访问");
  if (sideChats.owns(params.threadId)) throw new Error("临时旁聊只能在旁聊面板中操作");
  if (method === "host/library") return library.update(params);
  if (method === "host/thread/fork") return library.fork(params);
  if (method === "host/thread/regenerateTitle") return threadTitles.regenerate(params);
  if (method === "thread/name/set") {
    const name = params.name?.trim();
    if (!name || name.length > 120) throw new Error("会话名需在 1 至 120 字之间");
    threadTitles.cancel(params.threadId);
    return request(method, {threadId:params.threadId, name});
  }
  if (method === "host/thread/live") return readLiveThread(params.threadId);
  if (method === "account/logout" && !localAccount(req)) throw new Error("仅允许在服务器本机退出 Codex");
  if (method === "account/rateLimits/read") return usageReader.read();
  if (["turn/start","turn/steer","thread/compact/start","host/queue","host/skills"].includes(method)) {
    const result = await tasks.rpc(method, params);
    if (method === "turn/start" && result.turn?.id) threadTitles.start(params);
    return result;
  }
  if (method === "thread/start" || method === "permissionProfile/list") params.cwd = workspace(params.cwd);
  if ((method === "thread/archive" || method === "thread/delete") && tasks.snapshot().some(row => row.threadId === params.threadId)) {
    throw new Error("请先处理会话中的队列或压缩操作");
  }
  if (method === "thread/archive" || method === "thread/delete") threadTitles.cancel(params.threadId);
  if (method === "thread/unarchive") return request(method, {threadId: params.threadId});
  if (method === "thread/archive") {
    const {threadId} = params;
    const {thread} = await request("thread/read", {threadId, includeTurns: false});
    if (thread.status?.type === "active") throw new Error("请等待当前任务结束后再归档");
    const result = await request(method, {threadId});
    // 归档后不能被置顶列表重新补回，保留历史分支关系。
    if (library.snapshot().pins.includes(threadId)) library.update({action: "unpin", threadId});
    return result;
  }
  const result = await request(method, params);
  if (method === "thread/start") threadTitles.register(result.thread);
  return result;
}

async function dispatchBrowserMessage(message, req) {
  const id = message?.id;
  const {space, library} = req;
  if (message?.type === "rpc") {
    let starting;
    try {
      if (!isAllowedBrowserRpcMethod(message.method)) throw new Error("RPC method is not available to browser clients");
      const input = message.params || {};
      if (!space && input.threadId) teamRuntime.assertThread(null, input.threadId);
      const params = space ? teamRuntime.rpc(space, message.method, input) : input;
      const creating = space && ["thread/start","host/thread/fork"].includes(message.method);
      if (creating) {
        starting = Promise.withResolvers();
        teamStarts.add(starting.promise);
      }
      const result = await browserRpc(message.method, params, req);
      if (creating && result.thread?.id) {
        if (message.method === "thread/start") library.register(result.thread.id, input.groupId);
        broadcast({type:"codex/notification", payload:{method:"thread/started", params:{thread:result.thread}}}, space.id);
      }
      if (space && !teamRuntime.active(space)) throw new Error("工作区已移除");
      if (message.method === "thread/list" && Array.isArray(result.data)) {
        if (teamStarts.size) await Promise.all([...teamStarts]);
        if (!params.archived && !params.cursor) await library.addPinned(result.data);
        result.data = result.data.filter(thread => teamRuntime.visible(space, thread));
        if (!space) result.data = await sidebarProjects.group(result.data, resolve(codexSessionsRoot, ".."));
        if (!params.archived) for (const thread of result.data) liveSessions.rememberThread(thread);
      } else if (!space && ["thread/start", "thread/read", "thread/unarchive"].includes(message.method) && result.thread) {
        [result.thread] = await sidebarProjects.group([result.thread], resolve(codexSessionsRoot, ".."));
      }
      if (message.method === "thread/delete") library.forget(params.threadId);
      if (message.method === "thread/delete" || message.method === "thread/archive") {
        liveSessions.forgetThread(params.threadId);
        generatedImages.forget(params.threadId);
      } else if (result?.thread) liveSessions.rememberThread(result.thread);
      recordTurnItems(message.method, params, result);
      return { type: "rpc/result", id, result };
    } catch (error) {
      return rpcErrorPayload(id, error);
    } finally {
      if (starting) { teamStarts.delete(starting.promise); starting.resolve(); }
    }
  }
  if (message?.type === "codex/response" || message?.type === "codex/error") {
    const requestId = message.requestId;
    if (!approvals.has(requestId)) throw new Error("Approval is no longer pending");
    teamRuntime.assertThread(space, approvals.get(requestId).params?.threadId);
    const reply = message.type === "codex/error" ? { error: message.error } : { result: message.result };
    sendRaw({ id: requestId, ...reply });
    approvals.delete(requestId);
    return { type: "ack" };
  }
  throw new Error("Unsupported browser bridge message");
}

function readJsonBody(req, maxBytes = 256_000) {
  return new Promise((resolvePromise, reject) => {
    let body = "", size = 0, tooLarge = false;
    req.setEncoding("utf8");
    req.on("data", chunk => {
      if (tooLarge) return;
      size += Buffer.byteLength(chunk);
      if (size > maxBytes) { tooLarge = true; return; }
      body += chunk;
    });
    req.on("error", reject);
    req.on("end", () => {
      if (tooLarge) return reject(new Error("Bridge payload too large"));
      try { resolvePromise(JSON.parse(body || "{}")); }
      catch { reject(new Error("Invalid JSON payload")); }
    });
  });
}

function passwordSetupRequired() {
  return !localhostOnly && !authSecret;
}

function canSetPassword(req) {
  if (!setupHost) return true;
  // Use the bound socket and direct peer, never proxy-provided addresses.
  return req.socket.localAddress === setupHost &&
    !req.headers["x-forwarded-for"] && !req.headers.forwarded && !req.headers["x-real-ip"];
}

function browserPasswordConfigured() {
  return Boolean(environmentPassword || managedPassword || accessToken);
}

function requestMatchesSecret(req, submittedPassword, expectedSecret) {
  if (!submittedPassword || !expectedSecret) return false;
  return isRequestAuthorized({
    remoteAddress: req.socket.remoteAddress,
    hostHeader: req.headers.host,
    authorization: `Bearer ${submittedPassword}`,
    accessToken: expectedSecret,
    origin: req.headers.origin,
    fetchSite: req.headers["sec-fetch-site"],
    forwardedFor: req.headers["x-forwarded-for"],
    forwarded: req.headers.forwarded,
    realIp: req.headers["x-real-ip"],
    allowLoopback: false,
  });
}

function validBrowserPassword(req, submittedPassword) {
  if (environmentPassword) return requestMatchesSecret(req, submittedPassword, environmentPassword);
  if (managedPassword) {
    if (!requestMatchesSecret(req, submittedPassword, submittedPassword)) return false;
    return verifyStoredPassword(submittedPassword, managedPassword);
  }
  return requestMatchesSecret(req, submittedPassword, accessToken);
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, status, error, extraHeaders) {
  sendJson(res, status, { error: error instanceof Error ? error.message : String(error) }, extraHeaders);
}

function methodNotAllowed(res, allow) {
  sendError(res, 405, "Method not allowed", { allow });
}

function issueBrowserSession(req, res) {
  const secret = req.team ? teamAccess.secret() : authSecret;
  if (!secret) throw new Error("Authentication is not configured");
  const session = createPasswordSession(secret);
  sendJson(res, 200, { ok: true }, {
    "set-cookie": passwordSessionCookie(session.token, { secure: Boolean(req.socket.encrypted), team:req.team }),
  });
}

function encodeContentDispositionFilename(filename) {
  return encodeURIComponent(filename).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

const mime = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

const clientConfig = { browseRoots, home: homeDir, defaultCwd, projectless, regenerateTitle:true, teamManagement:true };
const installIconPath = /^\/assets\/icons\/[a-z0-9-]+\.png$/;
const loginAssets = new Set(["/style.css", "/favicon.svg", "/manifest.webmanifest", "/auth-bootstrap.js", "/i18n.js", "/codex-brand.js"]);
const versionedAssets = new Set(["/style.css", "/app.js", "/auth-bootstrap.js", "/favicon.svg", "/manifest.webmanifest"]);
const assetVersions = new Map();

function isVersionedAsset(path) {
  return versionedAssets.has(path) || installIconPath.test(path);
}

function assetVersion(path) {
  const file = resolvePublicAsset(path, publicDir);
  if (!file) return null;
  const stat = statSync(file);
  const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  const cached = assetVersions.get(path);
  if (cached?.stamp === stamp) return cached.version;
  const version = createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 20);
  assetVersions.set(path, { stamp, version });
  return version;
}

function sendShell(req, res, authenticated, spaceId) {
  const file = resolvePublicAsset("/", publicDir);
  if (!file) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  let startup = "";
  if (authenticated) {
    const config = req.team ? teamRuntime.clientConfig(spaceId) : clientConfig;
    startup = `<meta name="webui-config" content="${encodeURIComponent(JSON.stringify(config))}">`;
  } else if (req.team) {
    startup = '<meta name="webui-team">';
  } else if (passwordSetupRequired()) {
    startup = canSetPassword(req) ? '<meta name="webui-setup">' : '<meta name="webui-waiting">';
  }
  const html = readFileSync(file, "utf8")
    .replace("__ENTRY__", authenticated ? "/app.js" : "/auth-bootstrap.js")
    .replace(/(href|src)="(\/[^"]+)"/g, (tag, attr, path) => {
      const version = isVersionedAsset(path) && assetVersion(path);
      return version ? `${attr}="${path}?v=${version}"` : tag;
    })
    .replace("__STARTUP__", startup);
  res.writeHead(200, { "content-type": mime[".html"], "cache-control": "private, no-store" });
  res.end(html);
}

async function handleHttp(req, res) {
  let url;
  try { url = new URL(req.url || "/", "http://localhost"); }
  catch { return sendError(res, 400, "Invalid request URL"); }
  let decodedPathname = url.pathname;
  try { decodedPathname = decodeURIComponent(url.pathname); } catch {}
  const secret = req.team ? teamAccess.secret() : authSecret;
  const authenticated = isAuthorizedHttpRequest(req, secret, !req.team, req.team);
  const spaceId = url.searchParams.get("workspace");
  if (decodedPathname === "/" || decodedPathname === "/index.html") {
    sendShell(req, res, authenticated, spaceId);
    return;
  }
  if (url.pathname === "/api/auth/status") {
    return sendJson(res, 200, {
      setupRequired: !req.team && passwordSetupRequired() && !authenticated && canSetPassword(req),
      setupPending: !req.team && passwordSetupRequired() && !authenticated && !canSetPassword(req),
      passwordRequired: req.team || browserPasswordConfigured(),
      authenticated,
    });
  }
  if (url.pathname === "/api/auth/setup") {
    if (req.team) return sendError(res, 403, "只有管理员可以设置团队密码");
    if (!canSetPassword(req)) return sendError(res, 403, "Password setup is unavailable on this network");
    if (req.method !== "POST") return methodNotAllowed(res, "POST");
    let payload;
    try { payload = await readJsonBody(req, 4096); }
    catch (error) { return sendError(res, 400, error instanceof Error ? error : "Invalid setup request"); }
    const submittedPassword = typeof payload?.password === "string" ? payload.password : "";
    if (submittedPassword.length < 12 || submittedPassword.length > 256) {
      return sendError(res, 400, "Password must be between 12 and 256 characters");
    }
    if (!requestMatchesSecret(req, submittedPassword, submittedPassword)) {
      return sendError(res, 403, "Password setup request was rejected");
    }
    if (!passwordSetupRequired() || passwordSetupInProgress) {
      return sendError(res, 409, "Password setup is no longer available");
    }
    if (teamAccess.matchesPassword(submittedPassword)) return sendError(res, 400, "管理员密码不能与团队密码相同");
    passwordSetupInProgress = true;
    try {
      const credential = createStoredPassword(submittedPassword);
      saveStoredPassword(managedPasswordPath, credential);
      managedPassword = credential;
      authSecret = storedPasswordSessionSecret(credential);
      issueBrowserSession(req, res);
    } catch (error) {
      if (error?.code === "EEXIST") {
        try {
          managedPassword = loadStoredPassword(managedPasswordPath);
          authSecret = storedPasswordSessionSecret(managedPassword);
        } catch { /* Keep the original exclusive-create failure as the response. */ }
        sendError(res, 409, "Password setup is no longer available");
      } else {
        console.error("[codex-webui] password setup failed", error);
        sendError(res, 500, "Unable to save the password");
      }
    } finally {
      passwordSetupInProgress = false;
    }
    return;
  }
  if (url.pathname === "/api/auth/login") {
    if (req.method !== "POST") return methodNotAllowed(res, "POST");
    let payload;
    try { payload = await readJsonBody(req, 4096); }
    catch { return sendError(res, 401, "Incorrect password"); }
    const submittedPassword = typeof payload?.password === "string" ? payload.password : "";
    const valid = req.team
      ? secret && requestMatchesSecret(req, submittedPassword, submittedPassword) && teamAccess.matchesPassword(submittedPassword)
      : validBrowserPassword(req, submittedPassword);
    if (!valid) return sendError(res, 401, "Incorrect password");
    issueBrowserSession(req, res);
    return;
  }
  if (!authenticated && !loginAssets.has(url.pathname) && !installIconPath.test(url.pathname)) {
    if (req.team) sendError(res, 401, "请重新登录团队空间");
    else unauthorizedResponse(res);
    return;
  }
  if (url.pathname === "/api/team-settings") {
    if (req.team) return sendError(res, 403, "只有管理员可以管理团队");
    try {
      if (req.method === "GET") return sendJson(res, 200, teamAccess.status());
      if (req.method !== "POST") return methodNotAllowed(res, "GET, POST");
      if (req.headers["content-type"] !== "application/json") return sendError(res, 415, "请使用 JSON");
      return sendJson(res, 200, await teamAccess.update(await readJsonBody(req, 16384)));
    } catch (error) { return sendError(res, 400, error); }
  }
  const space = req.team ? teamRuntime.get(spaceId) : null;
  if (req.team && url.pathname.startsWith("/api/") && !space && url.pathname !== "/api/health") {
    if (url.pathname === "/api/events") {
      res.writeHead(200, {"content-type":"text/event-stream", "cache-control":"no-store"});
      return res.end(`retry: 3000\n\ndata: ${JSON.stringify(teamRuntime.listing())}\n\n`);
    }
    return sendError(res, 403, "该工作区已不可用，请重新选择");
  }
  req.space = space;
  req.library = space?.library || library;
  const roots = space ? [space.path] : browseRoots;
  const cwd = space?.path || defaultCwd;
  const uploads = space?.uploads || uploadsDir;
  if (url.pathname === "/api/events") {
    if (req.method !== "GET") return methodNotAllowed(res, "GET");
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });
    res.flushHeaders?.();
    res.write("retry: 1000\n\n");
    res.team = req.team;
    res.spaceId = space?.id || "";
    res.authenticated = () => isAuthorizedHttpRequest(req, teamAccess.secret(), false, true);
    sseClients.add(res);
    const allowed = id => teamRuntime.byThread(id) === res.spaceId;
    if (space) res.write(`data: ${JSON.stringify(teamRuntime.listing())}\n\n`);
    res.write(`data: ${JSON.stringify({type:"host/queues", queues:tasks.snapshot().filter(row => allowed(row.threadId))})}\n\n`);
    res.write(`data: ${JSON.stringify(req.library.snapshot())}\n\n`);
    res.write(`data: ${JSON.stringify(bridgeStatus())}\n\n`);
    // Reconcile approval cards after EventSource reconnects, even if a reply was lost.
    res.write(`data: ${JSON.stringify({ type: "bridge/approvals", requests: [...approvals.values()].filter(msg => allowed(msg.params?.threadId)) })}\n\n`);
    res.once("close", () => sseClients.delete(res));
    return;
  }
  if (url.pathname === "/api/rpc" || url.pathname === "/api/codex/respond" || url.pathname === "/api/side-chat") {
    if (req.method !== "POST") return methodNotAllowed(res, "POST");
    try {
      const payload = await readJsonBody(req, 4 * 1024 * 1024);
      if (space && (!teamRuntime.active(space) || secret !== teamAccess.secret())) return sendError(res, 403, "团队访问已变更");
      if (url.pathname === "/api/side-chat") {
        teamRuntime.assertThread(space, payload.threadId);
        const result = await sideChats.handle(payload, res);
        if (result) sendJson(res, 200, result);
        return;
      }
      const message = url.pathname === "/api/rpc"
        ? { type: "rpc", id: payload.id, method: payload.method, params: payload.params || {} }
        : { type: payload.error ? "codex/error" : "codex/response", requestId: payload.requestId, result: payload.result, error: payload.error };
      const reply = await dispatchBrowserMessage(message, req);
      sendJson(res, 200, reply);
    } catch (error) {
      sendError(res, 400, error);
    }
    return;
  }
  if (url.pathname === "/api/health") {
    return sendJson(res, 200, { ok: true, codex: connected, version: "0.2.0" });
  }
  if (url.pathname === "/api/workspace/context") {
    try {
      const context = readWorkspaceContext(url.searchParams.get("cwd") || cwd, roots);
      sendJson(res, 200, context);
    } catch (error) {
      sendError(res, 400, error);
    }
    return;
  }
  if (url.pathname === "/api/threads/search") {
    if (req.method !== "POST") return methodNotAllowed(res, "POST");
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    let search;
    try {
      search = parseThreadSearch(await readJsonBody(req, 8192));
    } catch (error) {
      return sendError(res, 400, error);
    }
    try {
      const result = await searchThreads({
        request:(method, params) => request(method, space && method === "thread/list" ? {...params, cwd:space.path} : params),
        signal:controller.signal,
        group:async threads => {
          if (teamStarts.size) await Promise.all([...teamStarts]);
          const visible = threads.filter(thread => teamRuntime.visible(space, thread));
          return space ? visible : sidebarProjects.group(visible, resolve(codexSessionsRoot, ".."));
        }
      }, search);
      if (!res.destroyed) sendJson(res, 200, result);
    } catch {
      if (!res.destroyed) sendError(res, 502, "无法读取历史会话，请稍后重试");
    }
    return;
  }
  if (url.pathname === "/api/files/search") {
    try {
      const searchCwd = url.searchParams.get("cwd") || cwd;
      const query = url.searchParams.get("query") || "";
      const items = await searchWorkspaceFiles(searchCwd, query, { allowedRoots: roots, limit: 30 });
      sendJson(res, 200, { cwd:searchCwd, query, items });
    } catch (error) {
      sendError(res, 400, error);
    }
    return;
  }
  if (url.pathname === "/api/files/upload") {
    const reply = (status, payload) => sendJson(res, status, payload, { allow: "POST" });
    if (req.method !== "POST") return methodNotAllowed(res, "POST");
    if (req.headers["content-type"] !== "application/octet-stream") {
      return reply(415, { error: "Expected a binary file upload" });
    }
    const maxBytes = 25 * 1024 * 1024;
    const name = basename((url.searchParams.get("name") || "").replaceAll("\\", "/"))
      .replace(/[\u0000-\u001f\u007f]/g, "_");
    if (!name || name === "." || name === ".." || Buffer.byteLength(name) > 255) {
      return reply(400, { error: "Invalid file name" });
    }
    if (Number(req.headers["content-length"]) > maxBytes) {
      req.resume();
      return reply(413, { error: "Files must be 25 MB or smaller" });
    }
    let directory;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBytes) {
          req.resume();
          return reply(413, { error: "Files must be 25 MB or smaller" });
        }
        chunks.push(chunk);
      }
      if (space && (!teamRuntime.active(space) || secret !== teamAccess.secret())) return reply(403, {error:"团队访问已变更"});
      const root = uploads;
      await mkdir(root, { recursive: true, mode: 0o700 });
      if (!(await lstat(root)).isDirectory()) throw new Error("Upload directory is unavailable");
      directory = await mkdtemp(join(root, "attachment-"));
      const path = join(directory, name);
      await writeFile(path, Buffer.concat(chunks, size), { flag: "wx", mode: 0o600 });
      reply(201, { path });
    } catch {
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
      reply(500, { error: "Could not save the attachment" });
    }
    return;
  }
  if (url.pathname === "/api/files/download" || url.pathname === "/api/images/local" || url.pathname === "/api/videos/local") {
    const image = url.pathname === "/api/images/local";
    const video = url.pathname === "/api/videos/local";
    if (req.method !== "GET" && !((image || video) && req.method === "HEAD")) {
      return methodNotAllowed(res, image || video ? "GET, HEAD" : "GET");
    }
    const resolveFile = image ? resolveLocalImage : video ? resolveLocalVideo : resolveLocalFile;
    try {
      const path = url.searchParams.get("path"), threadId = url.searchParams.get("threadId");
      if (image && threadId) teamRuntime.assertThread(space, threadId);
      const generated = image && threadId && generatedImages.lookup(threadId, path);
      const file = generated || resolveFile(path, {
        cwd: url.searchParams.get("cwd") || cwd,
        home: space?.path || homeDir,
        allowedRoots: space ? [space.path, uploads] : image ? imageRoots : fileRoots,
        mediaShares,
        checkPath: candidate => allowDownload(candidate, uploads),
      });
      if ((video && url.searchParams.has("poster")) || (image && url.searchParams.has("thumbnail"))) {
        const poster = await mediaThumbnail(file);
        if (!poster && video) return sendError(res, 404, "Poster unavailable");
        if (space && (!teamRuntime.active(space) || secret !== teamAccess.secret())) return sendError(res, 403, "团队访问已变更");
        if (generated) teamRuntime.assertThread(space, threadId);
        if (poster) {
          res.writeHead(200, {
            "content-type": image ? "image/webp" : "image/jpeg", "content-length": poster.length,
            "cache-control": "private, no-cache",
            "cross-origin-resource-policy": "same-origin", "x-content-type-options": "nosniff",
          });
          return res.end(poster);
        }
        // Never follow a replacement symlink when falling back after a queued decode.
        if (realpathSync(file.path) !== file.path) return sendError(res, 404, "Image unavailable");
      }
      const disposition = video || (image && !url.searchParams.has("download")) ? "inline" : 'attachment; filename="download"';
      const headers = {
        "content-type": file.contentType || "application/octet-stream",
        "content-length": String(file.size),
        "content-disposition": `${disposition}; filename*=UTF-8''${encodeContentDispositionFilename(file.filename)}`,
        "cache-control": image ? "private, no-cache" : "no-store",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      };
      let range;
      if (image) {
        headers.etag = `"${mediaVersion(file)}"`;
        if (req.method === "HEAD") return res.writeHead(200, headers).end();
      }
      if (video) {
        headers["accept-ranges"] = "bytes";
        headers.etag = `"${file.version}"`;
        if (req.method === "HEAD") return res.writeHead(200, headers).end();
        if (req.headers.range && (!req.headers["if-range"] || req.headers["if-range"] === headers.etag)) {
          range = videoRange(req.headers.range, file.size);
          if (!range) {
            return res.writeHead(416, { "accept-ranges": "bytes", "content-range": `bytes */${file.size}`,
              "content-length": 0, "cache-control": "no-store" }).end();
          }
          headers["content-range"] = `bytes ${range.start}-${range.end}/${file.size}`;
          headers["content-length"] = String(range.end - range.start + 1);
        }
      }
      res.writeHead(range ? 206 : 200, headers);
      const stream = createReadStream(file.path, range);
      stream.once("error", () => res.destroy());
      res.once("close", () => stream.destroy());
      stream.pipe(res);
    } catch {
      sendError(res, 404, image ? "Image unavailable" : "File unavailable");
    }
    return;
  }
  if (url.pathname === "/api/account" || url.pathname === "/api/account/avatar") {
    if (req.team) {
      if (url.pathname === "/api/account/avatar") return sendError(res, 403, "团队成员无法查看管理员头像");
      const { account } = await request("account/read", { refreshToken: false }).catch(() => ({}));
      return sendJson(res, 200, { type: account?.type ?? "unknown", remote: true });
    }
    const remote = !localAccount(req);
    try {
      const account = await accountLoader.get(!remote && url.searchParams.get("refresh") === "1");
      if (url.pathname === "/api/account") return sendJson(res, 200, toPublicAccountIdentity(account, { remote }));
      if (!account.imageUrl) return sendError(res, 404, "No profile avatar");
      const avatar = await fetchProfileAvatar(account.imageUrl);
      res.writeHead(200, {
        "content-type": avatar.contentType,
        "content-length": String(avatar.body.byteLength),
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      });
      res.end(avatar.body);
    } catch (error) {
      console.warn("[codex-webui] account request failed:", error instanceof Error ? error.message : String(error));
      if (url.pathname === "/api/account/avatar") return sendError(res, 502, "Profile avatar unavailable");
      const fallback = await resolveAccountIdentity({ account: null, requiresOpenaiAuth: true });
      sendJson(res, 200, toPublicAccountIdentity(fallback, { remote }));
    }
    return;
  }
  if (url.pathname === "/api/folders") {
    try {
      const workspaceRoot = url.searchParams.get("workspaceRoot");
      const folderRoots = workspaceRoot ? [resolveBrowsePath(workspaceRoot, roots, homeDir)] : roots;
      const path = resolveBrowsePath(url.searchParams.get("path") || workspaceRoot || space?.path || "~", folderRoots, homeDir);
      if (!isDirectory(path)) throw new Error("Directory not found");
      const listing = listFolders(path, folderRoots, {
        includeFiles: Boolean(workspaceRoot),
        includeHidden: !workspaceRoot && url.searchParams.get("hidden") === "1",
      });
      sendJson(res, 200, listing);
    } catch (error) {
      sendError(res, 400, error);
    }
    return;
  }
  if (url.pathname === "/api/review/patch") {
    if (req.method !== "POST") return methodNotAllowed(res, "POST");
    try {
      const payload = parseReviewPatchRequest(await readJsonBody(req, 2_000_000));
      teamRuntime.assertThread(space, payload.threadId);
      sendJson(res, 200, await applyStoredReviewPatch(payload, space));
    } catch (error) {
      sendError(res, 400, error);
    }
    return;
  }
  const file = resolvePublicAsset(url.pathname, publicDir);
  if (!file) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return;
  }
  const version = assetVersion(url.pathname);
  const immutable = isVersionedAsset(url.pathname) && url.searchParams.get("v") === version;
  const asset = assetVersions.get(url.pathname);
  const type = mime[extname(file)] || "application/octet-stream";
  const compress = asset && /^(?:text\/|image\/svg)/.test(type) &&
    /(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers["accept-encoding"] || "");
  const tag = `"${version}${compress ? "-gz" : ""}"`;
  const headers = {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "cache-control": immutable ? "private, max-age=31536000, immutable" : "private, no-cache",
    vary: "Accept-Encoding",
    etag: tag
  };
  if (req.headers["if-none-match"] === tag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  if (compress) {
    headers["content-encoding"] = "gzip";
    asset.gzip ??= gzipSync(readFileSync(file));
  }
  res.writeHead(200, headers);
  res.end(compress ? asset.gzip : readFileSync(file));
}

const sseKeepalive = setInterval(() => {
  for (const client of sseClients) {
    if (client.writableEnded) continue;
    if (client.team && !client.authenticated()) client.end('data: {"type":"host/signedOut"}\n\n');
    else if (client.team && !teamRuntime.get(client.spaceId)) client.end(`data: ${JSON.stringify(teamRuntime.listing())}\n\n`);
    else client.write(": keepalive\n\n");
  }
}, 25_000);
sseKeepalive.unref();

function listener({address, sources}, team) {
  const server = createServer((req, res) => {
    req.team = team;
    if (sources && !sources.check(req.socket.remoteAddress)) {
      sendError(res, 403, "Network not allowed");
      return;
    }
    if (sources && !["127.0.0.1", "localhost"].includes(address)) {
      const host = req.headers.host;
      if (host !== address && host !== `${address}:${req.socket.localPort}`) {
        sendError(res, 403, "Unexpected host");
        return;
      }
    }
    handleHttp(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else sendError(res, 500, "WebUI request failed");
    });
  });
  return server;
}

async function listen(port, team) {
  const servers = listeners.map(endpoint => listener(endpoint, team));
  const results = await Promise.allSettled(servers.map((server, i) => new Promise((resolve, reject) => {
    const {address} = listeners[i];
    server.once("error", reject);
    server.listen(port, address, () => {
      server.off("error", reject);
      console.log(`Codex WebUI${team ? " team" : ""} listening on http://${address}:${server.address().port}`);
      resolve();
    });
  })));
  const failed = results.find(row => row.status === "rejected");
  if (failed) {
    for (const server of servers) if (server.listening) { server.close(); server.closeAllConnections?.(); }
    throw failed.reason;
  }
  return servers;
}

const servers = await listen(port, false);
teamAccess.resume();
startCodex();

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  connected = false;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  clearInterval(sseKeepalive);
  teamAccess.close();
  for (const item of pending.values()) item.reject(new Error("Codex WebUI is shutting down"));
  pending.clear();
  for (const client of sseClients) client.end();
  sseClients.clear();
  terminateCodex();
  let open = servers.length;
  for (const server of servers) {
    server.close(() => { httpClosed = --open === 0; maybeFinishShutdown(); });
    server.closeAllConnections?.();
  }
  const forceExit = setTimeout(() => {
    terminateCodex("SIGKILL");
    process.exit(0);
  }, 5000);
  forceExit.unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
