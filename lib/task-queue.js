import { randomUUID } from "node:crypto";

// One owner per thread, independent of browser tabs and SSE connections.
// Prompts stay in memory. Never replay unconfirmed work after a process restart.
export function createTaskQueue({request, broadcast, workspace, approvals}) {
  const sessions = new Map();
  function session(id) {
    if (!id || typeof id !== "string") throw new Error("未选择会话");
    if (!sessions.has(id)) {
      sessions.set(id, {threadId:id, items:[], paused:"", running:"", sending:"", compacting:false});
    }
    return sessions.get(id);
  }

  function view(s) {
    return {
      threadId:s.threadId, paused:s.paused, sending:s.sending, compacting:s.compacting,
      items:s.items.map(({id, turn}) => ({
        id, plan:turn.collaborationMode?.mode === "plan",
        text:turn.input.find(item => item.type === "text")?.text?.slice(0, 160)
      }))
    };
  }

  function changed(s) {
    broadcast({type:"host/queue", queue:view(s)});
  }

  function blocked(s) {
    return s.compacting || [...approvals.values()].some(req => req.params?.threadId === s.threadId);
  }

  async function skills(cwd, forceReload = false) {
    const result = await request("skills/list", {cwds:[workspace(cwd)], forceReload});
    const listing = result.data?.[0];
    return (listing?.skills || []).filter(row => row.enabled !== false && row.name && row.path)
      .map(({name, path, description, shortDescription}) => ({name, path, description:shortDescription || description}));
  }

  async function prepare(params) {
    const cwd = workspace(params.cwd);
    if (!Array.isArray(params.input) || !params.input.length) throw new Error("请输入消息");
    const selected = params.input.filter(item => item.type === "skill");
    if (selected.length) {
      const available = await skills(cwd, true);
      if (selected.some(item => !available.some(row => row.name === item.name && row.path === item.path))) {
        throw new Error("技能已失效或不属于此工作区，请重新选择");
      }
    }
    const turn = {...params, cwd};
    if (turn.collaborationMode?.mode === "plan") {
      turn.permissions = null;
      turn.approvalPolicy = "never";
      turn.approvalsReviewer = null;
      turn.sandboxPolicy = {type:"readOnly", networkAccess:false};
    }
    return turn;
  }

  async function start(s, params, id = "direct") {
    if (s.running || s.sending || blocked(s)) throw new Error("当前会话仍在执行，请加入队列");
    s.sending = id;
    try {
      const turn = await prepare(params);
      if (s.running || blocked(s) || (id !== "direct" && s.paused)) throw new Error("队列已暂停");
      if (s.revoked) throw new Error("此工作区已移除");
      const result = await request("turn/start", turn);
      if (s.revoked && result.turn?.id) {
        void request("turn/interrupt", {threadId:s.threadId, turnId:result.turn.id}).catch(() => {});
      }
      if (result.turn?.id !== s.finished) s.running = result.turn?.id || s.running;
      return result;
    } finally {
      s.sending = "";
    }
  }

  async function drain(s) {
    if (s.paused || s.running || blocked(s) || s.sending || !s.items.length) return;
    const item = s.items[0];
    try {
      const pending = start(s, item.turn, item.id);
      changed(s);
      await pending;
      s.items.shift();
    } catch (error) {
      s.paused = error.message;
    }
    if (!s.items.length) s.paused = "";
    changed(s);
    if (!s.running && !s.paused && s.items.length) setImmediate(() => drain(s));
  }

  async function control({threadId, action, id, turn, expectedTurnId}) {
    const s = session(threadId);
    let withdrawn;
    if (action === "add") {
      if (s.items.length >= 50) throw new Error("本会话最多排队 50 条消息");
      if (!Array.isArray(turn?.input) || !turn.input.length) throw new Error("队列消息不能为空");
      if (expectedTurnId && !s.running && expectedTurnId !== s.finished) {
        // May have attached to an already running turn. Reconcile a completion racing the click.
        const page = await request("thread/turns/list", {threadId, limit:1, sortDirection:"desc", itemsView:"full"});
        const latest = page.data?.[0];
        if (!s.running && latest?.status === "inProgress" && latest.id !== s.finished) s.running = latest.id;
        if (!s.running && !s.sending && latest?.status !== "completed") s.paused = "请确认上一条任务状态后继续";
      }
      s.items.push({id:randomUUID(), turn:{...turn, threadId}});
    } else if (action === "pause") {
      s.paused = "已暂停";
    } else if (action === "resume") {
      if (blocked(s)) throw new Error("请先完成当前操作");
      if (!s.running && s.paused && s.items.length) {
        const result = await request("thread/resume", {threadId, excludeTurns:true});
        if (result.thread?.status?.type === "active") throw new Error("请等待当前任务完成");
      }
      s.paused = "";
    } else {
      const item = s.items.find(row => row.id === id);
      if (!item || s.sending === id) throw new Error("该消息已开始发送或已撤回");
      if (action === "insert") {
        if (!s.running || s.running !== expectedTurnId || s.sending || blocked(s)) throw new Error("当前无法插入，请检查任务状态");
        if (item.turn.collaborationMode?.mode === "plan") throw new Error("计划消息必须单独执行");
        s.sending = id;
        changed(s);
        try {
          const {input} = await prepare(item.turn);
          await request("turn/steer", {threadId, expectedTurnId, input});
        } catch (error) {
          if (!s.running) s.paused = "插入时任务已结束，请确认后继续";
          throw error;
        } finally {
          s.sending = "";
          changed(s);
        }
      } else if (action === "cancel" || action === "withdraw") {
        // 只把完整输入发回撤回者，其他窗口仍然只收到队列摘要。
        withdrawn = item.turn.input;
      } else throw new Error("未知队列操作");
      s.items = s.items.filter(row => row !== item);
      if (!s.items.length) s.paused = "";
    }
    changed(s);
    void drain(s);
    return withdrawn ? {...view(s), withdrawn} : view(s);
  }

  async function rpc(method, params) {
    if (method === "host/skills") return skills(params.cwd, params.refresh === true);
    if (method === "host/queue") return control(params);
    const s = session(params.threadId);
    if (method === "turn/start") {
      if (s.items.length) throw new Error("请先处理已排队的消息");
      return start(s, params);
    }
    if (method === "turn/steer") {
      if (blocked(s) || s.sending) throw new Error("当前无法插入消息");
      const {input} = await prepare(params);
      return request(method, {threadId:s.threadId, expectedTurnId:params.expectedTurnId, input});
    }
    if (s.running || s.sending || blocked(s) || s.items.length) throw new Error("请等待任务和队列结束后再压缩");
    s.compacting = true;
    changed(s);
    try {
      const result = await request("thread/compact/start", {threadId:s.threadId});
      if (s.compacting) {
        s.timer = setTimeout(() => {
          s.compacting = false;
          if (s.items.length) s.paused = "压缩结果未知，请检查后继续";
          changed(s);
        }, 180000);
        s.timer.unref();
      }
      return result;
    } catch (error) {
      s.compacting = false;
      changed(s);
      throw error;
    }
  }

  function notify(method, params) {
    if (!params?.threadId) return;
    const {threadId, turn} = params;
    if (method === "turn/started") {
      session(threadId).running = turn?.id || "";
      return;
    }
    const s = sessions.get(threadId);
    if (!s) return;
    if (method === "turn/completed") {
      if (s.running && s.running !== turn?.id) return;
      s.running = "";
      s.finished = turn?.id;
      if (s.items.length && turn?.status !== "completed") s.paused = "上条任务未正常完成";
    } else if (method !== "thread/compacted" && method !== "serverRequest/resolved") return;
    if (method !== "serverRequest/resolved" && s.compacting) {
      clearTimeout(s.timer);
      s.compacting = false;
    }
    changed(s);
    setImmediate(() => drain(s));
  }

  function disconnect() {
    for (const s of sessions.values()) {
      clearTimeout(s.timer);
      s.running = "";
      s.compacting = false;
      if (s.items.length) s.paused = "Codex 已断开，请核对后继续";
      changed(s);
    }
  }

  function revoke(owns) {
    for (const [threadId, s] of sessions) {
      if (!owns(threadId)) continue;
      clearTimeout(s.timer);
      s.items.length = 0;
      s.revoked = true;
      sessions.delete(threadId);
      if (s.running) void request("turn/interrupt", {threadId, turnId:s.running}).catch(() => {});
    }
  }
  return { rpc, notify, disconnect, revoke, snapshot:() => [...sessions.values()].filter(s => s.items.length || s.compacting).map(view) };
}
