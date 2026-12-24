import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { inside, isDirectory, privatePath } from "./folder-service.js";
import { createStoredPassword, isStoredPassword, storedPasswordSessionSecret, verifyStoredPassword } from "./server-security.js";

function load(file) {
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (!Number.isSafeInteger(data.revision) || typeof data.enabled !== "boolean" || !Array.isArray(data.workspaces) ||
        (data.enabled && (!isStoredPassword(data.password) || !data.session))) throw new Error();
    for (const entry of data.workspaces) {
      if (typeof entry.name !== "string" || !entry.name || entry.id !== directoryId(entry.path)) throw new Error();
    }
    return data;
  } catch (error) {
    if (error.code === "ENOENT") return {enabled:false, workspaces:[], defaultId:"", revision:0};
    throw new Error(`团队设置读取失败，已保留原文件，请检查 ${basename(file)}`);
  }
}

function directoryId(path) {
  return createHash("sha256").update(path).digest("hex");
}

export function workspaceAvailable(entry) {
  try { return realpathSync(entry.path) === entry.path && !privatePath(entry.path) && isDirectory(entry.path); }
  catch { return false; }
}

function label(name) {
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80 || /[\r\n]/.test(name)) {
    throw new Error("工作区名称需为 1 至 80 个字符");
  }
  return name.trim();
}

export function createTeamAccess({dataDir, port, listeners, workspace, matchesAdminPassword, listen, onChange}) {
  // Keep existing credentials and workspace settings in place on upgrade.
  const legacyFile = join(dataDir, "guest-access.json");
  const file = existsSync(legacyFile) ? legacyFile : join(dataDir, "team-access.json");
  const teamPort = Number(process.env.CODEX_WEBUI_TEAM_PORT || process.env.CODEX_WEBUI_GUEST_PORT || port + 1);
  const addresses = listeners.map(row => row.address).filter(host => !["::1","127.0.0.1","localhost"].includes(host));
  let settings, failure = "", changing = false, servers = [], closed = false;
  try { settings = load(file); }
  catch (error) { failure = error.message; }

  function status() {
    if (!settings) throw new Error(failure);
    return {
      revision:settings.revision, enabled:settings.enabled, online:servers.length > 0, error:failure,
      hasPassword:isStoredPassword(settings.password), defaultId:settings.defaultId, port:teamPort, addresses,
      workspaces:settings.workspaces.map(entry => ({...entry, available:workspaceAvailable(entry)}))
    };
  }

  async function start() {
    if (closed) throw new Error("服务正在关闭");
    if (!Number.isInteger(teamPort) || teamPort < 1 || teamPort > 65535 || teamPort === port) {
      throw new Error("请设置有效的团队端口，且不能与管理员端口相同");
    }
    try {
      servers = await listen(teamPort);
      if (closed) stop();
      failure = "";
    } catch {
      throw new Error("团队入口启动失败，请检查端口和监听地址");
    }
  }

  function stop() {
    for (const server of servers) {
      server.close();
      server.closeAllConnections?.();
    }
    servers = [];
  }

  async function update({action, id, name, path, password, revision}) {
    if (!settings) throw new Error(failure);
    if (changing || revision !== settings.revision) throw new Error("设置已更新，请重新打开团队管理");
    changing = true;
    const next = structuredClone(settings);
    const entry = next.workspaces.find(item => item.id === id);
    try {
      if (action === "password" || action === "enable") {
        if (password || action === "password") {
          if (typeof password !== "string" || !password.trim() || password.length < 12 || password.length > 256) {
            throw new Error("团队密码需为 12 至 256 个字符");
          }
          if (matchesAdminPassword(password)) throw new Error("团队密码不能与管理员密码相同");
          next.password = createStoredPassword(password);
          next.session = randomUUID();
        }
        if (action === "enable") {
          if (!next.password) throw new Error("请先设置团队密码");
          if (!next.workspaces.some(workspaceAvailable)) throw new Error("请先添加可用的工作区");
          next.enabled = true;
          next.session = randomUUID();
        }
      } else if (action === "disable") {
        next.enabled = false;
        next.session = randomUUID();
      } else if (action === "add") {
        if (typeof path !== "string" || !path.trim()) throw new Error("请选择工作区");
        const canonical = realpathSync(workspace(path));
        if (privatePath(canonical) || inside(canonical, resolve(dataDir))) throw new Error("不能分享此目录");
        const key = directoryId(canonical);
        if (next.workspaces.some(item => item.id === key)) throw new Error("此工作区已经添加");
        next.workspaces.push({path:canonical, id:key, name:label(name || basename(canonical) || canonical)});
        if (!next.defaultId) next.defaultId = key;
      } else if (!entry) throw new Error("工作区已移除");
      else if (action === "rename") entry.name = label(name);
      else if (action === "default") next.defaultId = id;
      else if (action === "remove") {
        next.workspaces = next.workspaces.filter(item => item !== entry);
        if (id === next.defaultId) next.defaultId = next.workspaces[0]?.id || "";
      } else throw new Error("未知团队设置");
      if ((action === "add" || action === "rename") &&
          new Set(next.workspaces.map(row => row.name)).size !== next.workspaces.length) {
        throw new Error("工作区名称已被使用，请换一个名称");
      }
      next.revision++;
      const launch = next.enabled && !servers.length;
      if (launch) await start();
      try {
        mkdirSync(dataDir, {recursive:true, mode:0o700});
        const tmp = file + "." + randomUUID();
        writeFileSync(tmp, JSON.stringify(next) + "\n", {mode:0o600, flag:"wx"});
        renameSync(tmp, file);
      } catch {
        if (launch) stop();
        throw new Error("无法保存团队设置");
      }
      const previous = settings;
      settings = next;
      onChange(next, previous);
      if (!next.enabled) { stop(); failure = ""; }
      return status();
    } finally { changing = false; }
  }

  return {
    status, update,
    initial:settings || {enabled:false, workspaces:[]},
    secret() {
      return settings?.enabled ? storedPasswordSessionSecret(settings.password) + "." + settings.session : null;
    },
    matchesPassword(password) {
      return verifyStoredPassword(password, settings?.password);
    },
    resume() {
      if (settings?.enabled) {
        changing = true;
        start().catch(error => { failure = error.message; }).finally(() => { changing = false; });
      }
    },
    close() { closed = true; stop(); }
  };
}
