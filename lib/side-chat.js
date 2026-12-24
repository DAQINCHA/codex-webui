import { randomUUID } from "node:crypto";

// Only the owning HTTP response receives the fork's output. Side turns never
// enter the main queue, review store, approvals, notifications or history.
export function createSideChats({request, sendRaw, workspace}) {
  const sessions = new Map();
  const byThread = new Map();

  function expireWhenIdle(chat) {
    clearTimeout(chat.timer);
    chat.timer = setTimeout(() => close(chat), 60 * 60 * 1000);
    chat.timer.unref();
  }

  function emit(chat, event) {
    const res = chat.response;
    if (res && !res.destroyed) res.write(JSON.stringify(event) + "\n");
  }

  function finish(chat, error) {
    if (!chat.response) return;
    emit(chat, error ? {type:"error", message:error} : {type:"done"});
    chat.response.end();
    chat.response = null;
    chat.turnId = null;
    if (sessions.has(chat.key)) expireWhenIdle(chat);
  }

  async function close(chat) {
    if (!sessions.delete(chat.key)) return;
    clearTimeout(chat.timer);
    const {threadId, turnId} = chat;
    finish(chat, "旁聊已关闭");
    if (turnId) await request("turn/interrupt", {threadId, turnId}).catch(() => {});
    await request("thread/unsubscribe", {threadId}).catch(() => {});
    byThread.delete(threadId);
  }

  async function open({threadId, model}) {
    if (!threadId || typeof threadId !== "string" || byThread.has(threadId)) throw new Error("请先打开主会话");
    const {thread:parent} = await request("thread/read", {threadId, includeTurns:false});
    if (parent?.id !== threadId || parent.ephemeral) throw new Error("当前会话不能开启旁聊");
    // No lastTurnId: Codex can fork a running parent without interrupting it.
    const {thread} = await request("thread/fork", {
      threadId, cwd:workspace(parent.cwd), ephemeral:true, excludeTurns:true,
      model:typeof model === "string" && model ? model : undefined,
      sandbox:"read-only", approvalPolicy:"never",
      config:{"features.multi_agent":false, "features.apps":false, web_search:"disabled"},
      developerInstructions:"这是主会话的临时只读旁聊。只回答旁聊中的问题。之前的会话仅供参考，不要继续执行原任务、修改文件、调用会修改数据的工具或发起外部操作。"
    });
    if (!thread?.id || thread.id === threadId || thread.ephemeral !== true) {
      throw new Error("Codex 未能建立临时旁聊，主会话未修改");
    }
    const chat = {key:randomUUID(), threadId:thread.id, parentId:threadId, turnId:null, response:null};
    sessions.set(chat.key, chat);
    byThread.set(chat.threadId, chat);
    expireWhenIdle(chat);
    return chat;
  }

  async function handle(payload, res) {
    const {action, sessionId, threadId} = payload;
    if (action === "open") {
      const chat = await open(payload);
      if (res.destroyed) return close(chat);
      return {sessionId:chat.key};
    }
    const chat = sessions.get(sessionId);
    if (!chat || chat.parentId !== threadId) throw new Error("旁聊已失效，请关闭后重新打开");
    if (action === "close") {
      await close(chat);
      return {closed:true};
    }
    if (action === "stop") {
      if (chat.response && !chat.turnId) throw new Error("旁聊刚刚启动，请稍后再试");
      if (chat.turnId) await request("turn/interrupt", {threadId:chat.threadId, turnId:chat.turnId});
      return {stopped:true};
    }
    if (action !== "send" || typeof payload.text !== "string" || !payload.text.trim()) throw new Error("请输入旁聊问题");
    if (chat.response) throw new Error("请等待旁聊回答完成");
    clearTimeout(chat.timer);
    chat.response = res;
    res.writeHead(200, {"content-type":"application/x-ndjson; charset=utf-8", "cache-control":"no-store", "x-accel-buffering":"no"});
    res.flushHeaders();
    res.once("close", () => {
      if (!res.writableEnded && chat.response === res) void close(chat);
    });
    try {
      const {turn} = await request("turn/start", {
        threadId:chat.threadId, input:[{type:"text", text:payload.text.trim()}],
        approvalPolicy:"never", sandboxPolicy:{type:"readOnly", networkAccess:false}
      });
      if (!sessions.has(chat.key)) {
        await request("turn/interrupt", {threadId:chat.threadId, turnId:turn.id}).catch(() => {});
      } else if (chat.response === res) chat.turnId = turn.id;
    } catch (error) {
      if (chat.response === res) finish(chat, error.message);
    }
  }

  function route({id, method, params:p = {}}) {
    // thread/started may arrive before the fork RPC resolves.
    if (method === "thread/started" && p.thread?.ephemeral) return true;
    const chat = byThread.get(p.threadId || p.thread?.id);
    if (!chat) return false;
    if (id !== undefined) {
      sendRaw({id, error:{code:-32600, message:"只读旁聊不支持此操作"}});
      return true;
    }
    if (method === "thread/closed") {
      sessions.delete(chat.key);
      clearTimeout(chat.timer);
      finish(chat, "旁聊已结束，请重新打开");
      byThread.delete(chat.threadId);
    } else if (chat.response) {
      const turnId = p.turnId || p.turn?.id;
      if (chat.turnId && turnId && turnId !== chat.turnId) return true;
      if (method === "turn/started") chat.turnId = turnId;
      if (method === "item/agentMessage/delta") emit(chat, {type:"delta", id:p.itemId, text:p.delta});
      if (method === "item/completed" && p.item?.type === "agentMessage") {
        const {id, text, content, imagePaths} = p.item;
        emit(chat, {type:"message", id, text, content, imagePaths});
      }
      if (method === "turn/completed") {
        const turn = p.turn;
        finish(chat, turn.status === "completed" ? null : turn.error?.message || "旁聊回答已中断");
      }
    }
    return true;
  }

  function disconnect() {
    sessions.clear();
    for (const chat of byThread.values()) {
      clearTimeout(chat.timer);
      finish(chat, "Codex 连接已断开，请重新打开旁聊");
    }
    byThread.clear();
  }

  function revoke(owns) {
    for (const chat of sessions.values()) if (owns(chat.parentId)) void close(chat);
  }
  return {handle, route, disconnect, revoke, owns:threadId => byThread.has(threadId)};
}
