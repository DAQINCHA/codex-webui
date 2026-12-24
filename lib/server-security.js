import { lstatSync, realpathSync, statSync } from "node:fs";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { resolve, sep } from "node:path";
import { BlockList, isIPv4 } from "node:net";

// Each address gets its own listener and source range. No wildcard binding
// when the host also has a VPN, container or other network interface.
export function networkListeners(value, host) {
  if (value == null) return [{ address: host }];
  const local = new BlockList();
  local.addAddress("127.0.0.1");
  const endpoints = [{ address: "127.0.0.1", sources: local }];
  for (const entry of value.split(",")) {
    const [address, bits, ...extra] = entry.trim().split("/");
    if (!isIPv4(address) || address === "0.0.0.0" || address.startsWith("127.") ||
        !/^([1-9]|[12]\d|3[0-2])$/.test(bits) || extra.length ||
        endpoints.some(endpoint => endpoint.address === address)) {
      throw new Error("CODEX_WEBUI_LISTEN requires distinct IPv4 addresses with prefix lengths");
    }
    const sources = new BlockList();
    sources.addSubnet(address, Number(bits));
    endpoints.push({ address, sources });
  }
  return endpoints;
}

const BROWSER_RPC_METHODS = new Set([
  "model/list",
  "permissionProfile/list",
  "account/logout",
  "account/rateLimits/read",
  "thread/list",
  "thread/read",
  "thread/archive",
  "thread/unarchive",
  "thread/delete",
  "thread/resume",
  "thread/turns/list",
  "host/thread/live", "host/thread/fork", "host/thread/regenerateTitle",
  "host/library", "host/queue", "host/skills", "thread/name/set",
  "thread/start",
  "thread/compact/start",
  "turn/start",
  "turn/steer",
  "turn/interrupt",
]);

const inside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

function safeEqual(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

const PASSWORD_SESSION_COOKIE = "codex_webui_session";
// Cookies on the same host are shared by all ports.
const TEAM_SESSION_COOKIE = "codex_webui_team";
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STORED_PASSWORD_VERSION = 1;

function sessionSignature(payload, password) {
  return createHmac("sha256", password).update(payload).digest("base64url");
}

export function parseCookieHeader(header) {
  const values = {};
  for (const part of String(header || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (!name) continue;
    try { values[name] = decodeURIComponent(part.slice(separator + 1).trim()); }
    catch { values[name] = part.slice(separator + 1).trim(); }
  }
  return values;
}

export function createPasswordSession(password, { now = Date.now(), ttlMs = DEFAULT_SESSION_TTL_MS } = {}) {
  const expiresAt = now + ttlMs;
  const payload = `${expiresAt}.${randomBytes(24).toString("base64url")}`;
  return { token: `${payload}.${sessionSignature(payload, password)}`, expiresAt };
}

export function verifyPasswordSession(token, password, { now = Date.now() } = {}) {
  if (!token || !password) return false;
  const pieces = String(token).split(".");
  if (pieces.length !== 3) return false;
  const [expiresText, nonce, signature] = pieces;
  const expiresAt = Number(expiresText);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || !nonce || !signature) return false;
  return safeEqual(signature, sessionSignature(`${expiresText}.${nonce}`, password));
}

export function passwordSessionCookie(token, { secure = false, team = false, maxAgeSeconds = Math.floor(DEFAULT_SESSION_TTL_MS / 1000) } = {}) {
  return `${team ? TEAM_SESSION_COOKIE : PASSWORD_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

export function createStoredPassword(password, { salt = randomBytes(16).toString("base64url") } = {}) {
  if (typeof password !== "string" || !password || typeof salt !== "string" || !salt) throw new Error("Password and salt are required");
  const hash = scryptSync(password, salt, 32).toString("base64url");
  return { version: STORED_PASSWORD_VERSION, algorithm: "scrypt", salt, hash };
}

export function isStoredPassword(value) {
  return value?.version === STORED_PASSWORD_VERSION
    && value?.algorithm === "scrypt"
    && typeof value?.salt === "string"
    && value.salt.length >= 16
    && typeof value?.hash === "string"
    && value.hash.length >= 32;
}

export function verifyStoredPassword(password, credential) {
  if (typeof password !== "string" || !isStoredPassword(credential)) return false;
  try { return safeEqual(scryptSync(password, credential.salt, 32).toString("base64url"), credential.hash); }
  catch { return false; }
}

export function storedPasswordSessionSecret(credential) {
  if (!isStoredPassword(credential)) return null;
  return createHash("sha256").update(`codex-webui-session:${credential.salt}:${credential.hash}`).digest("base64url");
}

function hostnameOf(hostHeader) {
  if (!hostHeader) return null;
  try { return new URL(`http://${hostHeader}`).hostname.replace(/^\[|\]$/g, "").toLowerCase(); }
  catch { return null; }
}

function isLoopbackAddress(address) {
  const value = (address || "").replace(/^::ffff:/, "").toLowerCase();
  return value === "127.0.0.1" || value === "::1";
}

function isLoopbackHost(hostHeader) {
  const host = hostnameOf(hostHeader);
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

function isSameOrigin(origin, hostHeader) {
  if (!origin) return true;
  try { return new URL(origin).host.toLowerCase() === String(hostHeader || "").toLowerCase(); }
  catch { return false; }
}

function suppliedToken(authorization) {
  if (!authorization) return null;
  if (authorization.startsWith("Bearer ")) return authorization.slice(7);
  if (!authorization.startsWith("Basic ")) return null;
  try {
    const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 0 || decoded.slice(0, separator) !== "codex") return null;
    return decoded.slice(separator + 1);
  } catch { return null; }
}

export function isAllowedBrowserRpcMethod(method) {
  return typeof method === "string" && BROWSER_RPC_METHODS.has(method);
}

export function isRequestAuthorized({ remoteAddress, hostHeader, authorization, accessToken, cookie = null, origin = null, fetchSite = null, forwardedFor = null, forwarded = null, realIp = null, allowLoopback = true, team = false, now = Date.now() }) {
  if (fetchSite === "cross-site" || !isSameOrigin(origin, hostHeader)) return false;
  const proxied = Boolean(forwardedFor || forwarded || realIp);
  if (!team && allowLoopback && !proxied && isLoopbackAddress(remoteAddress) && isLoopbackHost(hostHeader)) return true;
  if (accessToken) {
    const candidate = team ? null : suppliedToken(authorization);
    if (candidate != null && safeEqual(candidate, accessToken)) return true;
    const cookies = parseCookieHeader(cookie);
    // Honor existing team sessions until they expire, using the same signature check.
    const session = team ? (cookies[TEAM_SESSION_COOKIE] ?? cookies.codex_webui_guest) : cookies[PASSWORD_SESSION_COOKIE];
    return verifyPasswordSession(session, accessToken, { now });
  }
  return false;
}

export function resolveSafeRegularFile(root, relativePath) {
  try {
    const canonicalRoot = realpathSync(root);
    const candidate = resolve(root, relativePath);
    if (!inside(candidate, resolve(root))) return null;
    const metadata = lstatSync(candidate);
    if (metadata.isSymbolicLink() || !metadata.isFile()) return null;
    const canonicalFile = realpathSync(candidate);
    if (!inside(canonicalFile, canonicalRoot) || !statSync(canonicalFile).isFile()) return null;
    return canonicalFile;
  } catch { return null; }
}

export function resolvePublicAsset(pathname, publicDir) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); }
  catch { return null; }
  if (decoded === "/") decoded = "/index.html";
  if (!decoded.startsWith("/") || decoded.includes("\\") || decoded.split("/").some(part => part.startsWith("."))) return null;
  const file = resolveSafeRegularFile(publicDir, "." + decoded);
  if (!file) return null;
  // Reject intermediate symlinks even when their target stays under public/.
  return file === resolve(realpathSync(publicDir), "." + decoded) ? file : null;
}

export function unauthorizedResponse(res) {
  res.writeHead(401, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "www-authenticate": 'Basic realm="Codex WebUI", charset="UTF-8"',
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify({ error: "Authentication required" }));
}

export function isAuthorizedHttpRequest(req, accessToken, allowLoopback = true, team = false) {
  return isRequestAuthorized({
    remoteAddress: req.socket.remoteAddress,
    hostHeader: req.headers.host,
    authorization: req.headers.authorization,
    cookie: req.headers.cookie,
    accessToken,
    origin: req.headers.origin,
    fetchSite: req.headers["sec-fetch-site"],
    forwardedFor: req.headers["x-forwarded-for"],
    forwarded: req.headers.forwarded,
    realIp: req.headers["x-real-ip"],
    allowLoopback,
    team,
  });
}
