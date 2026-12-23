import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const defaults = [
  {id:"review", title:"检查改动", command:"check", text:"检查当前项目的改动，按影响从大到小列出问题和建议。先不要改文件。"},
  {id:"summary", title:"整理进度", command:"summary", text:"简短整理已完成的工作、未解决的问题和下一步建议。"},
];

export function createLibrary({ dataDir, request, workspace, broadcast }) {
  const file = join(dataDir, "webui-library.json");
  let data = { pins: [], branches: [], templates: defaults };
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  function snapshot() {
    return { type: "host/library", ...data };
  }

  function save(change) {
    const next = { ...data, ...change };
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const tmp = file + "." + randomUUID();
    writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
    data = next;
    broadcast(snapshot());
    return snapshot();
  }

  function update({action, threadId, id, title, text, command}) {
    if (action === "pin" || action === "unpin") {
      if (!/^[\w-]{1,128}$/.test(threadId || "")) throw new Error("无效会话");
      const pins = data.pins.filter(value => value !== threadId);
      if (action === "pin") pins.unshift(threadId);
      if (pins.length > 50) throw new Error("最多可置顶 50 个会话");
      return save({ pins });
    }
    if (!["save", "remove"].includes(action)) throw new Error("未知操作");
    const templates = data.templates.slice();
    const index = templates.findIndex(row => row.id === id);
    if (id && index < 0) throw new Error("模板已不存在，请刷新");
    if (action === "remove") {
      if (index < 0) throw new Error("请选择模板");
      templates.splice(index, 1);
    } else {
      title = String(title || "").trim();
      text = String(text || "").trim();
      command = String(command || "").trim().replace(/^\//, "").toLowerCase();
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
    save({branches:[...data.branches, relation]});
    return { thread:child };
  }

  function forget(threadId) {
    const pins = data.pins.filter(id => id !== threadId);
    const branches = data.branches.filter(row => row.id !== threadId && row.parent !== threadId);
    if (pins.length !== data.pins.length || branches.length !== data.branches.length) save({ pins, branches });
  }

  return { update, snapshot, addPinned, fork, forget };
}
