import { createUsageReader } from "./lib/usage.js";
import { gzipSync } from "node:zlib";
import { createTaskQueue } from "./lib/task-queue.js";
import { createSideChats } from "./lib/side-chat.js";
import { createThreadTitles } from "./lib/thread-titles.js";
import { parseThreadSearch, searchThreads } from "./lib/thread-search.js";
import { createLibrary } from "./lib/library.js";
import { createHash } from "node:crypto";
import { statSync, createReadStream, readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve, extname, basename, sep } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { inside, privatePath, defaultBrowseRoots, isDirectory, listFolders, resolveBrowsePath } from "./lib/folder-service.js";
import { applyReviewPatch } from "./lib/review-service.js";
import { ReviewDiffStore, parseReviewPatchRequest } from "./lib/review-state.js";
import { taskNotificationThread, unifiedDiffFromFileChanges } from "./public/codex-surfaces.js";
import { rpcErrorPayload } from "./public/bridge-errors.js";
import { readWorkspaceContext } from "./lib/workspace-context.js";
import { searchWorkspaceFiles } from "./lib/file-search.js";
import { resolveLocalFile } from "./lib/file-service.js";
import { resolveLocalImage } from "./lib/image-service.js";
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
const ntfyTopic = process.env.CODEX_WEBUI_NTFY_TOPIC || null;
const ntfyUrl = (process.env.CODEX_WEBUI_NTFY_URL || "https://ntfy.sh").replace(/\/+$/, "");
if (projectless && !configuredReviewRoot) {
  throw new Error("CODEX_WEBUI_REVIEW_ROOT is required when CODEX_WEBUI_PROJECTLESS=true");
}
const defaultCwd = resolve(process.env.CODEX_WEBUI_CWD || (projectless ? homeDir : appRoot));
const servicesDir = resolve(appRoot, "..");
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

function allowDownload(path) {
  if (path === resolve(managedPasswordPath) ||
      (!path.startsWith(uploadsDir + sep) && (privatePath(path) || path.startsWith(dataDir + sep)))) {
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
const library = createLibrary({dataDir, request, workspace, broadcast});
const liveSessions = new LiveSessionStore();
const threadPaths = new Map();
let codexSessionsRoot = resolve(process.env.CODEX_HOME || join(homeDir, ".codex"), "sessions");
let seq = 1;
let codex = null;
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
    accountLoader.invalidate();
    reviewDiffs.clear();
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
  broadcast({ type: "bridge/status", status: "connected", info: result });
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
    if (message.method === "turn/completed") notifyNtfyTurnCompleted(message.params || {});
    broadcast({ type: "codex/notification", payload: message });
  }
}

async function notifyNtfyTurnCompleted(params) {
  if (!ntfyTopic) return;
  const thread = await taskNotificationThread(params, request);
  if (!thread) return;
  const failed = params.turn.status === "failed";
  const title = failed ? "Codex task failed" : "Codex task completed";
  const body = `${title} (thread ${thread.id.slice(0, 8)})`;
  try {
    await fetch(`${ntfyUrl}/${encodeURIComponent(ntfyTopic)}`, {
      method: "POST",
      headers: { Title: title, Tags: failed ? "warning" : "white_check_mark", "X-Turn-Id": params.turn.id },
      body,
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    console.error("ntfy notification failed:", error instanceof Error ? error.message : error);
  }
}

function recordFileChangeDiff({ threadId, turnId, changes }) {
  const diff = unifiedDiffFromFileChanges(Array.isArray(changes) ? changes : []);
  if (diff) reviewDiffs.record({ threadId, turnId, diff });
}

function recordReviewDiffsFromRpc(method, params, result) {
  if (!["thread/read", "thread/resume", "thread/turns/list"].includes(method)) return;
  const threadId = result?.thread?.id || params?.threadId;
  const turns = result?.thread?.turns || result?.data || [];
  if (typeof threadId !== "string" || !Array.isArray(turns)) return;
  for (const turn of turns) {
    const changes = (turn?.items || []).flatMap((item) => item?.type === "fileChange" && Array.isArray(item.changes) ? item.changes : []);
    const diff = unifiedDiffFromFileChanges(changes);
    if (typeof turn?.id === "string" && diff) reviewDiffs.record({ threadId, turnId: turn.id, diff });
  }
}

function recordThreadPathsFromRpc(result) {
  const threads = [result?.thread, ...(Array.isArray(result?.data) ? result.data : [])].filter(Boolean);
  for (const thread of threads) {
    if (typeof thread?.id === "string" && typeof thread?.path === "string") threadPaths.set(thread.id, thread.path);
  }
}

async function readLiveThread(threadId) {
  if (typeof threadId !== "string" || !threadId) throw new Error("Invalid thread id");
  let path = threadPaths.get(threadId);
  if (!path) {
    const result = await request("thread/read", { threadId, includeTurns: false });
    recordThreadPathsFromRpc(result);
    path = threadPaths.get(threadId);
  }
  if (!path) return { active: false, turn: null, lastEventAt: null };
  const child = relative(codexSessionsRoot, resolve(path));
  const safePath = child && !child.startsWith("..") ? resolveSafeRegularFile(codexSessionsRoot, child) : null;
  if (!safePath) throw new Error("Thread rollout is outside the Codex sessions directory");
  return liveSessions.read(safePath);
}

function broadcast(data) {
  const text = JSON.stringify(data);
  for (const client of sseClients) if (!client.writableEnded) client.write(`data: ${text}\n\n`);
}

function localAccount(req) {
  return !req.headers["x-forwarded-for"] && !req.headers.forwarded && !req.headers["x-real-ip"] &&
    isLocalAccountRequest(req.socket.remoteAddress, req.headers.host, req.headers["sec-fetch-site"]);
}

async function browserRpc(method, params, req) {
  if (threadTitles.owns(params.threadId)) throw new Error("自动命名会话不可访问");
  if (sideChats.owns(params.threadId)) throw new Error("临时旁聊只能在旁聊面板中操作");
  if (method === "host/library") return library.update(params);
  if (method === "host/thread/fork") return library.fork(params);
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
  if (message?.type === "rpc") {
    try {
      if (!isAllowedBrowserRpcMethod(message.method)) throw new Error("RPC method is not available to browser clients");
      const params = message.params || {};
      const result = await browserRpc(message.method, params, req);
      if (message.method === "thread/list" && Array.isArray(result.data)) {
        result.data = result.data.filter(thread => !thread.ephemeral);
        if (!params.archived && !params.cursor) await library.addPinned(result.data);
        result.data = await sidebarProjects.group(result.data, resolve(codexSessionsRoot, ".."));
      } else if (["thread/start", "thread/read", "thread/unarchive"].includes(message.method) && result.thread) {
        [result.thread] = await sidebarProjects.group([result.thread], resolve(codexSessionsRoot, ".."));
      }
      if (message.method === "thread/delete") library.forget(params.threadId);
      recordThreadPathsFromRpc(result);
      recordReviewDiffsFromRpc(message.method, params, result);
      return { type: "rpc/result", id, result };
    } catch (error) {
      return rpcErrorPayload(id, error);
    }
  }
  if (message?.type === "codex/response" || message?.type === "codex/error") {
    const requestId = message.requestId;
    if (!approvals.has(requestId)) throw new Error("Approval is no longer pending");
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

function sendAuthError(res, status, error, extraHeaders = {}) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(JSON.stringify({ error }));
}

function issueBrowserSession(req, res) {
  if (!authSecret) throw new Error("Authentication is not configured");
  const session = createPasswordSession(authSecret);
  res.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "set-cookie": passwordSessionCookie(session.token, { secure: Boolean((req.socket).encrypted) }),
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify({ ok: true }));
}

function encodeContentDispositionFilename(filename) {
  return encodeURIComponent(filename).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

const mime = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

const clientConfig = { browseRoots, home: homeDir, defaultCwd, reviewRoot: reviewRoots[0], projectless };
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

function sendShell(req, res, authenticated) {
  const file = resolvePublicAsset("/", publicDir);
  if (!file) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  let startup = "";
  if (authenticated) {
    startup = `<meta name="webui-config" content="${encodeURIComponent(JSON.stringify(clientConfig))}">`;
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
  catch {
    res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(JSON.stringify({ error: "Invalid request URL" }));
    return;
  }
  let decodedPathname = url.pathname;
  try { decodedPathname = decodeURIComponent(url.pathname); } catch {}
  const authenticated = isAuthorizedHttpRequest(req, authSecret);
  if (decodedPathname === "/" || decodedPathname === "/index.html") {
    sendShell(req, res, authenticated);
    return;
  }
  if (url.pathname === "/api/auth/status") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(JSON.stringify({
      setupRequired: passwordSetupRequired() && !authenticated && canSetPassword(req),
      setupPending: passwordSetupRequired() && !authenticated && !canSetPassword(req),
      passwordRequired: browserPasswordConfigured(),
      authenticated,
    }));
    return;
  }
  if (url.pathname === "/api/auth/setup") {
    if (!canSetPassword(req)) {
      sendAuthError(res, 403, "Password setup is unavailable on this network");
      return;
    }
    if (req.method !== "POST") {
      sendAuthError(res, 405, "Method not allowed", { allow: "POST" });
      return;
    }
    let payload;
    try { payload = await readJsonBody(req, 4096); }
    catch (error) {
      sendAuthError(res, 400, error instanceof Error ? error.message : "Invalid setup request");
      return;
    }
    const submittedPassword = typeof payload?.password === "string" ? payload.password : "";
    if (submittedPassword.length < 12 || submittedPassword.length > 256) {
      sendAuthError(res, 400, "Password must be between 12 and 256 characters");
      return;
    }
    if (!requestMatchesSecret(req, submittedPassword, submittedPassword)) {
      sendAuthError(res, 403, "Password setup request was rejected");
      return;
    }
    if (!passwordSetupRequired() || passwordSetupInProgress) {
      sendAuthError(res, 409, "Password setup is no longer available");
      return;
    }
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
        sendAuthError(res, 409, "Password setup is no longer available");
      } else {
        console.error("[codex-webui] password setup failed", error);
        sendAuthError(res, 500, "Unable to save the password");
      }
    } finally {
      passwordSetupInProgress = false;
    }
    return;
  }
  if (url.pathname === "/api/auth/login") {
    if (req.method !== "POST") {
      sendAuthError(res, 405, "Method not allowed", { allow: "POST" });
      return;
    }
    let payload;
    try { payload = await readJsonBody(req, 4096); }
    catch {
      sendAuthError(res, 401, "Incorrect password");
      return;
    }
    const submittedPassword = typeof payload?.password === "string" ? payload.password : "";
    if (!validBrowserPassword(req, submittedPassword)) {
      sendAuthError(res, 401, "Incorrect password");
      return;
    }
    issueBrowserSession(req, res);
    return;
  }
  if (!authenticated && !loginAssets.has(url.pathname) && !installIconPath.test(url.pathname)) {
    unauthorizedResponse(res);
    return;
  }
  if (url.pathname === "/api/events") {
    if (req.method !== "GET") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "GET" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });
    res.flushHeaders?.();
    res.write("retry: 1000\n\n");
    sseClients.add(res);
    res.write(`data: ${JSON.stringify({type:"host/queues", queues:tasks.snapshot()})}\n\n`);
    res.write(`data: ${JSON.stringify(library.snapshot())}\n\n`);
    res.write(`data: ${JSON.stringify({ type: "bridge/status", status: connected ? "connected" : "connecting" })}\n\n`);
    // Reconcile approval cards after EventSource reconnects, even if a reply was lost.
    res.write(`data: ${JSON.stringify({ type: "bridge/approvals", requests: [...approvals.values()] })}\n\n`);
    res.once("close", () => sseClients.delete(res));
    return;
  }
  if (url.pathname === "/api/rpc" || url.pathname === "/api/codex/respond" || url.pathname === "/api/side-chat") {
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "POST" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    try {
      const payload = await readJsonBody(req, 4 * 1024 * 1024);
      if (url.pathname === "/api/side-chat") {
        const result = await sideChats.handle(payload, res);
        if (result) {
          res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          res.end(JSON.stringify(result));
        }
        return;
      }
      const message = url.pathname === "/api/rpc"
        ? { type: "rpc", id: payload.id, method: payload.method, params: payload.params || {} }
        : { type: payload.error ? "codex/error" : "codex/response", requestId: payload.requestId, result: payload.result, error: payload.error };
      const reply = await dispatchBrowserMessage(message, req);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify(reply));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
    return;
  }
  if (url.pathname === "/api/health") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ ok: true, codex: connected, version: "0.2.0" }));
    return;
  }
  if (url.pathname === "/api/config") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(clientConfig));
    return;
  }
  if (url.pathname === "/api/workspace/context") {
    try {
      const context = readWorkspaceContext(url.searchParams.get("cwd") || defaultCwd, browseRoots);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(context));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
    return;
  }
  if (url.pathname === "/api/threads/search") {
    if (req.method !== "POST") return sendAuthError(res, 405, "Method not allowed", {allow:"POST"});
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    let search;
    try {
      search = parseThreadSearch(await readJsonBody(req, 8192));
    } catch (error) {
      return sendAuthError(res, 400, error.message);
    }
    try {
      const result = await searchThreads({
        request, signal:controller.signal,
        group:threads => sidebarProjects.group(threads, resolve(codexSessionsRoot, ".."))
      }, search);
      if (res.destroyed) return;
      res.writeHead(200, {"content-type":"application/json; charset=utf-8", "cache-control":"no-store", "x-content-type-options":"nosniff"});
      res.end(JSON.stringify(result));
    } catch {
      if (!res.destroyed) sendAuthError(res, 502, "无法读取历史会话，请稍后重试");
    }
    return;
  }
  if (url.pathname === "/api/files/search") {
    try {
      const cwd = url.searchParams.get("cwd") || defaultCwd;
      const query = url.searchParams.get("query") || "";
      const items = await searchWorkspaceFiles(cwd, query, { allowedRoots: browseRoots, limit: 30 });
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ cwd, query, items }));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
    return;
  }
  if (url.pathname === "/api/files/upload") {
    const reply = (status, payload) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", allow: "POST" });
      res.end(JSON.stringify(payload));
    };
    if (req.method !== "POST") return reply(405, { error: "Method not allowed" });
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
      const root = uploadsDir;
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
  if (url.pathname === "/api/files/download") {
    if (req.method !== "GET") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "GET", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    try {
      const file = resolveLocalFile(url.searchParams.get("path"), {
        cwd: url.searchParams.get("cwd") || defaultCwd,
        home: homeDir,
        allowedRoots: fileRoots,
      });
      allowDownload(file.path);
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": String(file.size),
        "content-disposition": `attachment; filename="download"; filename*=UTF-8''${encodeContentDispositionFilename(file.filename)}`,
        "cache-control": "no-store",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      });
      const stream = createReadStream(file.path);
      stream.on("error", () => res.destroy());
      req.on("aborted", () => stream.destroy());
      stream.pipe(res);
    } catch {
      res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify({ error: "File unavailable" }));
    }
    return;
  }
  if (url.pathname === "/api/images/local") {
    if (req.method !== "GET") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "GET", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    try {
      const image = resolveLocalImage(url.searchParams.get("path"), {
        cwd: url.searchParams.get("cwd") || defaultCwd,
        home: homeDir,
        allowedRoots: imageRoots,
      });
      allowDownload(image.path);
      res.writeHead(200, {
        "content-type": image.contentType,
        "content-length": String(image.size),
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(image.filename)}`,
        "cache-control": "private, max-age=60",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      });
      res.end(readFileSync(image.path));
    } catch {
      res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify({ error: "Image unavailable" }));
    }
    return;
  }
  if (url.pathname === "/api/account" || url.pathname === "/api/account/avatar") {
    if (!localAccount(req)) {
      if (url.pathname === "/api/account") {
        const { account } = await request("account/read", { refreshToken: false }).catch(() => ({}));
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ type: account?.type ?? "unknown", remote: true }));
        return;
      }
      res.writeHead(403, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "Account identity is available only on localhost" }));
      return;
    }
    try {
      const account = await accountLoader.get(url.searchParams.get("refresh") === "1");
      if (url.pathname === "/api/account") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
        res.end(JSON.stringify(toPublicAccountIdentity(account)));
        return;
      }
      if (!account.imageUrl) {
        res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: "No profile avatar" }));
        return;
      }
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
      if (url.pathname === "/api/account/avatar") {
        res.writeHead(502, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: "Profile avatar unavailable" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(toPublicAccountIdentity(await resolveAccountIdentity({ account: null, requiresOpenaiAuth: true }))));
    }
    return;
  }
  if (url.pathname === "/api/folders") {
    try {
      const workspaceRoot = url.searchParams.get("workspaceRoot");
      const roots = workspaceRoot ? [resolveBrowsePath(workspaceRoot, [...browseRoots, defaultCwd], homeDir)] : browseRoots;
      const path = resolveBrowsePath(url.searchParams.get("path") || workspaceRoot || "~", roots, homeDir);
      if (!isDirectory(path)) throw new Error("Directory not found");
      const listing = listFolders(path, roots, { includeFiles: Boolean(workspaceRoot) });
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(listing));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
    return;
  }
  if (url.pathname === "/api/review/patch") {
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "POST" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    let body = "";
    req.setEncoding("utf8");
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 2_000_000) req.destroy(new Error("Review patch payload too large"));
    });
    req.on("end", async () => {
      let requestPayload = null;
      let operationStarted = false;
      let success = false;
      try {
        const payload = JSON.parse(body || "{}");
        requestPayload = parseReviewPatchRequest(payload);
        const stored = reviewDiffs.begin(requestPayload.threadId, requestPayload.turnId, requestPayload.action);
        operationStarted = true;
        const threadResult = await request("thread/read", { threadId: requestPayload.threadId, includeTurns: false });
        const cwd = threadResult?.thread?.cwd;
        if (typeof cwd !== "string" || !cwd) throw new Error("Thread working directory is unavailable");
        const result = await applyReviewPatch({ cwd, diff: stored.diff, action: requestPayload.action }, reviewRoots);
        success = true;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify(result));
      } catch (error) {
        res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      } finally {
        if (operationStarted && requestPayload) reviewDiffs.finish(requestPayload.threadId, requestPayload.turnId, requestPayload.action, success);
      }
    });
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
  for (const client of sseClients) if (!client.writableEnded) client.write(": keepalive\n\n");
}, 25_000);
sseKeepalive.unref();

const servers = listeners.map(({address, sources}) => {
  const server = createServer((req, res) => {
    if (sources && !sources.check(req.socket.remoteAddress)) {
      sendAuthError(res, 403, "Network not allowed");
      return;
    }
    if (sources && !["127.0.0.1", "localhost"].includes(address)) {
      const host = req.headers.host;
      if (host !== address && host !== `${address}:${req.socket.localPort}`) {
        sendAuthError(res, 403, "Unexpected host");
        return;
      }
    }
    handleHttp(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else sendAuthError(res, 500, "WebUI request failed");
    });
  });
  server.listen(port, address, () => {
    console.log(`Codex WebUI listening on http://${address}:${server.address().port}`);
  });
  return server;
});
// All listeners share the same credentials, session state and app-server.
await Promise.all(servers.map(server => new Promise((resolve, reject) => {
  server.once("error", reject);
  server.once("listening", () => {
    server.off("error", reject);
    resolve();
  });
})));
startCodex();

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  connected = false;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  clearInterval(sseKeepalive);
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
