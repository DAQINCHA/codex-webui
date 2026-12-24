import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const defaults = [
  {id:"review", title:"检查改动", command:"check", text:"检查当前项目的改动，按影响从大到小列出问题和建议。先不要改文件。"},
  {id:"summary", title:"整理进度", command:"summary", text:"简短整理已完成的工作、未解决的问题和下一步建议。"},
];

export function createLibrary({ dataDir, request, workspace, broadcast, guest = false, getSharedTemplates, onTemplatesChanged }) {
  const file = join(dataDir, "webui-library.json");
  let data = { pins: [], branches: [] };
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  // One library per guest workspace. An empty folder ID means ungrouped.
  // The keys also identify exactly which threads were created in this workspace.
  if (guest) {
    data.groups ??= [];
    data.byThread ??= {};
    // An offline import can arrive while the running server still saves its
    // old library. Merge into the latest copy at startup, once per batch.
    let batch;
    try { batch = JSON.parse(readFileSync(join(dataDir, "webui-import.json"), "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (batch?.id && batch.id !== data.appliedImport) {
      for (const {threadId, groupName} of batch.threads) {
        if (owns(threadId)) continue;
        let group = data.groups.find(row => row.name === groupName);
        if (groupName && !group) {
          group = {id:randomUUID(), name:groupName};
          data.groups.push(group);
        }
        data.byThread[threadId] = group?.id || "";
      }
      persist({appliedImport:batch.id});
    }
  } else data.templates ??= defaults;

  function snapshot() {
    // Only the owner stores shared templates. Ignore any old workspace copies.
    const {appliedImport, ...library} = data;
    return { type: "host/library", ...library, templates:guest ? getSharedTemplates() : data.templates };
  }

  function persist(change) {
    const next = { ...data, ...change };
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const tmp = file + "." + randomUUID();
    writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
    data = next;
  }

  function save(change) {
    persist(change);
    const result = snapshot();
    broadcast(result);
    if (change.templates) onTemplatesChanged?.();
    return result;
  }

  function owns(threadId) {
    return typeof threadId === "string" && Object.hasOwn(data.byThread || {}, threadId);
  }

  function register(threadId, groupId) {
    const group = data.groups.find(row => row.id === groupId);
    return save({byThread:{...data.byThread, [threadId]:group?.id || ""}});
  }

  function changeGroup({action, id, name, threadId, targetId, after}) {
    const groups = data.groups.slice();
    const group = action === "group/create" ? null : groups.find(row => row.id === id);
    if (action !== "group/create" && !(action === "group/move" && id === "") && !group) {
      throw new Error("文件夹已不存在");
    }
    if (action === "group/move" || threadId !== undefined) {
      if (!owns(threadId)) throw new Error("当前工作区找不到这条对话");
    }
    if (action === "group/create" || action === "group/rename") {
      name = typeof name === "string" ? name.trim() : "";
      if (!name || name.length > 40 || /[\r\n]/.test(name)) throw new Error("文件夹名称需为 1 至 40 个字符");
      if (["置顶","未分组","已归档"].includes(name) || groups.some(row => row !== group && row.name === name)) {
        throw new Error("这个名称已被使用");
      }
      if (group) groups[groups.indexOf(group)] = {id, name};
      else {
        id = randomUUID();
        groups.push({id, name});
      }
    } else if (action === "group/delete") {
      const byThread = {...data.byThread};
      for (const key of Object.keys(byThread)) if (byThread[key] === id) byThread[key] = "";
      return save({groups:groups.filter(row => row !== group), byThread});
    } else if (action === "group/reorder") {
      const target = groups.find(row => row.id === targetId);
      if (!target || target === group) throw new Error("文件夹位置已变化");
      groups.splice(groups.indexOf(group), 1);
      groups.splice(groups.indexOf(target) + (after ? 1 : 0), 0, group);
    } else if (action !== "group/move") throw new Error("未知的文件夹操作");
    const change = {groups};
    if (action === "group/move" || (action === "group/create" && threadId)) {
      change.byThread = {...data.byThread, [threadId]:id};
    }
    save(change);
    return {id};
  }

  function update(params) {
    const {action, threadId, id} = params;
    if (guest && typeof action === "string" && action.startsWith("group/")) return changeGroup(params);
    if (action === "pin" || action === "unpin") {
      if (guest && !owns(threadId)) throw new Error("当前工作区找不到这条对话");
      if (!/^[\w-]{1,128}$/.test(threadId || "")) throw new Error("无效会话");
      const pins = data.pins.filter(value => value !== threadId);
      if (action === "pin") pins.unshift(threadId);
      if (pins.length > 50) throw new Error("最多可置顶 50 个会话");
      return save({ pins });
    }
    if (!["save", "remove"].includes(action)) throw new Error("未知操作");
    if (guest) throw new Error("只有主人可以管理任务模板");
    const templates = data.templates.slice();
    const index = templates.findIndex(row => row.id === id);
    if (id && index < 0) throw new Error("模板已不存在，请刷新");
    if (action === "remove") {
      if (index < 0) throw new Error("请选择模板");
      templates.splice(index, 1);
    } else {
      const title = String(params.title || "").trim();
      const text = String(params.text || "").trim();
      const command = String(params.command || "").trim().replace(/^\//, "").toLowerCase();
      if (!title || !text || title.length > 60 || text.length > 16000) throw new Error("请输入标题和内容，最多 60 和 16000 字");
      if (command) {
        if (!/^[\p{L}\d_-]{1,32}$/u.test(command)) throw new Error("命令只能使用文字、数字、下划线和短横线");
        if (["plan","model","project","reasoning","compact","skills","side"].includes(command)
          || templates.some(item => item.command === command && item.id !== id)) throw new Error("命令名已被占用");
      }
      templates[index < 0 ? templates.length : index] = { id:id || randomUUID(), title, text, command };
    }
    return save({ templates });
  }

  async function addPinned(threads) {
    const missing = data.pins.filter(id => !threads.some(thread => thread.id === id));
    for (const threadId of missing) {
      try {
        const {thread} = await request("thread/read", {threadId, includeTurns:false});
        if (thread) threads.push(thread);
      } catch { /* A pinned conversation may have been removed outside WebUI. */ }
    }
  }

  async function fork({ threadId, turnId, kind, model }) {
    if (!["edit", "retry", "branch"].includes(kind)) throw new Error("无效分支操作");
    const { thread: source } = await request("thread/read", { threadId, includeTurns: true });
    if (source.status?.type === "active" || source.turns.some(turn => turn.status === "inProgress")) {
      throw new Error("请等待当前任务结束再建立分支");
    }
    const index = source.turns.findIndex(turn => turn.id === turnId);
    if (index < 0) throw new Error("找不到所选历史消息，请重新打开会话");
    const count = kind === "branch" ? index + 1 : index;
    const params = { cwd: workspace(source.cwd), model, sandbox:"read-only", approvalPolicy:"never" };
    // lastTurnId is inclusive. Never truncate or roll back the source.
    const result = count === 0
      ? await request("thread/start", params)
      : await request("thread/fork", {...params, threadId, lastTurnId:source.turns[count - 1].id});
    const child = result.thread;
    if (!child?.id || child.id === threadId || (child.turns?.length ?? 0) !== count) {
      throw new Error("Codex 没有按所选位置建立分支，已停止，原会话未修改");
    }
    const relation = {id:child.id, parent:threadId, turnId, kind};
    const change = {branches:[...data.branches, relation]};
    if (guest) change.byThread = {...data.byThread, [child.id]:data.byThread[threadId] || ""};
    save(change);
    return { thread:child };
  }

  function forget(threadId) {
    const pins = data.pins.filter(id => id !== threadId);
    const branches = data.branches.filter(row => row.id !== threadId && row.parent !== threadId);
    if (owns(threadId)) {
      const byThread = {...data.byThread};
      delete byThread[threadId];
      save({pins, branches, byThread});
    } else if (pins.length !== data.pins.length || branches.length !== data.branches.length) save({ pins, branches });
  }

  return { update, snapshot, addPinned, fork, forget, owns, register };
}
