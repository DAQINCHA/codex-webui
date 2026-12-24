export const waitingStates = {
  waitingOnApproval: {icon:"shield", label:"等待权限审批"},
  waitingOnUserInput: {icon:"circleHelp", label:"有问题待回答"},
};

export function requestWaitingState(request) {
  switch (request.method) {
    case "item/tool/requestUserInput": return "waitingOnUserInput";
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
    case "item/permissions/requestApproval": return "waitingOnApproval";
  }
}

// 子代理会独立发出通知，而且不一定在普通会话列表中。
// 只接受能确认来源的主会话。用户自己创建的分支也有独立的主会话编号。
function isMainThread(thread) {
  return thread.ephemeral === false && !thread.sideTask && !thread.parentThreadId &&
    !thread.attachedToThreadId && thread.threadSource !== "subagent" && !thread.source?.subAgent &&
    ["cli", "vscode", "appServer", "exec"].includes(thread.source);
}

export async function taskNotificationThread({threadId, turn}, request, cached) {
  if (!turn?.id || !["completed", "failed"].includes(turn.status)) return null;
  return notificationThread(threadId, request, cached);
}

export async function notificationThread(threadId, request, cached) {
  if (!threadId) return null;
  if (cached?.id === threadId && cached.source && typeof cached.ephemeral === "boolean") {
    if (!isMainThread(cached)) return null;
    if (cached.name?.trim() && (cached.cwd || cached.sidebarProject || cached.projectless)) return cached;
  }
  try {
    const {thread} = await request("thread/read", {threadId, includeTurns:false});
    return thread?.id === threadId && isMainThread(thread) ? thread : null;
  } catch {
    return null;
  }
}

// 只有旧版请求没列出可选操作时，才根据请求类型和附带的规则补全。
function commandDecisions(params) {
  const prefix = params.proposedExecpolicyAmendment;
  const commandRule = {acceptWithExecpolicyAmendment: {execpolicy_amendment: prefix}};
  const networkRules = (params.proposedNetworkPolicyAmendments ?? []).map(rule =>
    ({applyNetworkPolicyAmendment: {network_policy_amendment: rule}}));
  if (Array.isArray(params.availableDecisions)) {
    return params.availableDecisions.flatMap(decision => {
      if (decision === "acceptWithExecpolicyAmendment") return commandRule;
      if (decision === "applyNetworkPolicyAmendment") return networkRules;
      return decision;
    });
  }
  const decisions = ["accept"];
  if (params.networkApprovalContext || networkRules.length) {
    decisions.push("acceptForSession", ...networkRules);
  } else if (!params.additionalPermissions && prefix) {
    decisions.push(commandRule);
  }
  decisions.push("cancel");
  return decisions;
}

function approvalActions(decisions, sessionLabel) {
  const actions = {primary: null, deny: null, leading: null, options: []};
  const multiplePrefixes = decisions.filter(d => d?.acceptWithExecpolicyAmendment).length > 1;
  for (const decision of decisions) {
    if (decision === "accept") {
      actions.primary = {label: "仅允许一次", decision};
    } else if (decision === "decline") {
      actions.deny = {label: "拒绝", decision};
    } else if (decision === "cancel") {
      if (decisions.includes("decline")) actions.options.push({label: "停止本轮任务", decision, destructive: true});
      else actions.deny = {label: "拒绝并停止本轮", decision};
    } else if (decision === "acceptForSession") {
      actions.options.push({label: sessionLabel, decision});
    } else if (decision?.acceptWithExecpolicyAmendment) {
      const prefix = decision.acceptWithExecpolicyAmendment.execpolicy_amendment;
      if (!Array.isArray(prefix) || !prefix[0] || prefix.some(part => typeof part !== "string" || /[\r\n]/.test(part))) continue;
      const label = multiplePrefixes ? `允许以「${prefix.join(" ")}」开头的命令` : "允许类似命令";
      actions.options.push({label, decision});
    } else if (decision?.applyNetworkPolicyAmendment) {
      const rule = decision.applyNetworkPolicyAmendment.network_policy_amendment;
      if (!rule?.host) continue;
      if (rule.action === "allow") {
        const option = {label: `始终允许 ${rule.host}`, decision};
        if (!actions.leading) actions.leading = option;
        else actions.options.push(option);
      } else if (rule.action === "deny") {
        actions.options.push({label: `始终拒绝 ${rule.host}`, decision, destructive: true});
      }
    }
  }
  return actions;
}

export function buildApprovalModel(request) {
  const method = request.method;
  const params = request.params || {};
  const base = {
    reason: params.reason || null,
    cwd: params.cwd || null,
    command: params.command || null,
  };

  if (method === "item/commandExecution/requestApproval") {
    const decisions = commandDecisions(params);
    const policy = decisions.find(d => d?.applyNetworkPolicyAmendment)?.applyNetworkPolicyAmendment;
    const network = params.networkApprovalContext || policy?.network_policy_amendment;
    return {
      ...base,
      kind: network ? "network" : "exec",
      identity: network ? "网络访问" : "终端",
      title: network ? `允许 Codex 连接 ${network.host || "互联网"} 吗？` : "允许 Codex 运行这条命令吗？",
      subtitle: network?.host ? `${network.host} 不在当前网络允许列表中` : params.cwd || null,
      ...approvalActions(decisions, "本次对话中允许"),
    };
  }

  if (method === "item/fileChange/requestApproval") {
    return {
      ...base,
      kind: "patch",
      identity: "编辑文件",
      title: "允许 Codex 编辑以下文件吗？",
      subtitle: params.grantRoot || null,
      ...approvalActions(params.availableDecisions ?? ["accept", "acceptForSession", "decline"], "允许所有编辑"),
    };
  }

  if (method === "item/permissions/requestApproval") {
    const permissions = params.permissions || {};
    const rows = permissionRows(permissions);
    const network = permissions.network?.enabled;
    const reads = rows.filter((row) => row.label === "读取").map((row) => row.value);
    const writes = rows.filter((row) => row.label === "写入").map((row) => row.value);
    const paths = [...new Set([...reads, ...writes])].join(", ");
    let action = network ? "访问互联网" : "";
    const fileAction = reads.length && writes.length ? `查看并编辑 ${paths} 的内容` : writes.length ? `编辑 ${paths} 的内容` : reads.length ? `查看 ${paths} 的内容` : "";
    if (action && fileAction) action += `并${fileAction}`; else action ||= fileAction || "使用额外权限";
    const decision = (scope) => ({ permissions, scope, strictAutoReview: false });
    return {
      ...base,
      kind: "permission",
      identity: network && !fileAction ? "网络访问" : "权限",
      title: `允许 Codex ${action}吗？`,
      subtitle: params.reason || null,
      reason: null,
      primary: { label: "仅允许一次", decision: decision("turn") },
      options: [{ label: "本次对话中允许", decision: decision("session") }],
      deny: { label: "拒绝", decision: { permissions: {}, scope: "turn" } },
      permissions,
    };
  }

  throw new Error(`不支持的审批请求：${method}`);
}

function cleanDiffPath(value = "") {
  return value.replace(/^[ab]\//, "").replace(/\t.*$/, "");
}

export function parseUnifiedDiff(diff = "") {
  const files = [];
  let file = null;
  let hunk = null;
  let linesAdded = 0;
  let linesDeleted = 0;
  for (const raw of String(diff).split("\n")) {
    const git = raw.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (git) {
      file = { path: git[2], oldPath: git[1], linesAdded: 0, linesDeleted: 0, hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file && raw.startsWith("+++ ")) {
      file = { path: cleanDiffPath(raw.slice(4)), oldPath: "", linesAdded: 0, linesDeleted: 0, hunks: [] };
      files.push(file);
    }
    if (!file) continue;
    if (raw.startsWith("--- ")) { file.oldPath = cleanDiffPath(raw.slice(4)); continue; }
    if (raw.startsWith("+++ ")) { file.path = cleanDiffPath(raw.slice(4)); continue; }
    if (raw.startsWith("@@")) {
      hunk = { header: raw, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    let type = "context";
    if (raw.startsWith("+") && !raw.startsWith("+++")) { type = "add"; file.linesAdded++; linesAdded++; }
    else if (raw.startsWith("-") && !raw.startsWith("---")) { type = "delete"; file.linesDeleted++; linesDeleted++; }
    else if (raw.startsWith("\\ No newline")) type = "meta";
    hunk.lines.push({ type, text: raw.slice(type === "add" || type === "delete" || type === "context" ? 1 : 0) });
  }
  return { hasChanges: files.length > 0 && (linesAdded + linesDeleted > 0), fileCount: files.length, linesAdded, linesDeleted, files };
}

function fileChangeKind(change = {}) {
  return typeof change.kind === "string" ? change.kind : change.kind?.type || "update";
}

export function unifiedDiffFromFileChanges(changes = []) {
  const sections = [];
  for (const change of changes) {
    const path = String(change?.path || change?.filePath || "");
    const diff = String(change?.diff || change?.unified_diff || "").trimEnd();
    if (!path || !diff || /[\r\n]/.test(path)) continue;
    if (/^diff --git /m.test(diff)) {
      sections.push(diff);
      continue;
    }
    const kind = fileChangeKind(change);
    const oldPath = kind === "add" ? "/dev/null" : `a/${path}`;
    const newPath = kind === "delete" ? "/dev/null" : `b/${path}`;
    const metadata = /^--- /m.test(diff) && /^\+\+\+ /m.test(diff)
      ? diff
      : `--- ${oldPath}\n+++ ${newPath}\n${diff}`;
    sections.push(`diff --git a/${path} b/${path}\n${metadata}`);
  }
  return sections.join("\n");
}

function shellWords(command = "") {
  return String(command).match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s]+/g)?.map((word) => word.replace(/^(['"])(.*)\1$/, "$2")) || [];
}

function hasShellControl(command = "") {
  let quote = null;
  const value = String(command);
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === "\\" && quote !== "'") { index++; continue; }
    if (char === "'" || char === '"') {
      if (quote === char) quote = null;
      else if (quote == null) quote = char;
      continue;
    }
    if (quote !== "'" && (char === "`" || (char === "$" && value[index + 1] === "("))) return true;
    if (quote == null && (";&|<>\n\r".includes(char))) return true;
  }
  return false;
}

function explorationCommand(command = "") {
  if (hasShellControl(command)) return null;
  const words = shellWords(command);
  const name = words[0]?.split("/").at(-1);
  const hasOption = (options) => words.some((word) => options.some((option) => word === option || word.startsWith(`${option}=`)));
  if (name === "find" && hasOption(["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls"])) return null;
  if (name === "fd" && hasOption(["-x", "-X", "--exec", "--exec-batch"])) return null;
  if (["cat", "head", "tail", "bat", "less"].includes(name)) {
    const target = [...words.slice(1)].reverse().find((word) => !word.startsWith("-")) || "文件";
    return { category: "read", detail: target, activeLabel: "正在读取", completedLabel: "已读取" };
  }
  if (["rg", "grep", "ag", "ack"].includes(name)) {
    const values = words.slice(1).filter((word) => !word.startsWith("-"));
    const query = values[0];
    return { category: "search", detail: query || "文件", activeLabel: "正在搜索", completedLabel: "已搜索" };
  }
  if (["ls", "find", "fd"].includes(name)) {
    const target = words.slice(1).find((word) => !word.startsWith("-"));
    return { category: "list", detail: target ? `${target} 中的文件` : "文件", activeLabel: "正在列出", completedLabel: "已列出" };
  }
  return null;
}

export function summarizeActivity(item) {
  const status = item.status || "completed";
  const active = status === "inProgress" || status === "running" || status === "pendingInit";
  const failed = ["failed", "declined", "errored", "interrupted", "cancelled", "canceled"].includes(status);
  if (item.type === "imageView") {
    const paths = item.imagePaths || [];
    const count = paths.length;
    return {
      label: active ? "正在查看图片" : failed ? "图片查看失败" : "已查看图片",
      detail: count === 1 ? paths[0] : count ? `${count} 张图片` : "",
      category: "image",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "commandExecution") {
    const command = item.command || (item.commandActions || []).map((action) => action?.command).filter(Boolean).join("\n");
    const exploration = explorationCommand(command);
    if (exploration && !failed) return {
      label: active ? exploration.activeLabel : exploration.completedLabel,
      detail: exploration.detail,
      category: exploration.category,
      active,
      tone: active ? "active" : "success",
    };
    return {
      label: active ? "正在运行命令" : failed ? "命令运行失败" : "已运行命令",
      detail: command || "",
      category: "command",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "fileChange") {
    const count = item.changes?.length || 0;
    return {
      label: active ? "正在编辑文件" : failed ? "文件编辑失败" : count === 1 ? "已编辑 1 个文件" : "已编辑文件",
      detail: (item.changes || []).map((change) => change.path || change.filePath).filter(Boolean).join(", "),
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "collabAgentToolCall") {
    const receivers = item.receiverThreadIds || [];
    const count = receivers.length;
    const labels = {
      spawnAgent: ["正在启动子任务", "已启动子任务"],
      sendInput: ["正在向子任务发送消息", "已向子任务发送消息"],
      resumeAgent: ["正在恢复子任务", "已恢复子任务"],
      wait: ["正在等待子任务", "已等待子任务"],
      closeAgent: ["正在关闭子任务", "已关闭子任务"],
    };
    const [activeLabel, completedLabel] = labels[item.tool] || ["正在更新子任务", "已更新子任务"];
    return {
      label: active ? activeLabel : failed ? "子任务失败" : completedLabel,
      detail: item.prompt || (count ? `${count} 个子任务` : ""),
      category: "side-task",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "subAgentActivity") return {
    label: item.kind === "interrupted" ? "子任务已中断" : item.kind === "interacted" ? "子任务正在运行" : "子任务已启动",
    detail: item.agentPath || item.agentThreadId || "",
    category: "side-task",
    active: item.kind !== "interrupted" && active,
    tone: item.kind === "interrupted" ? "error" : active ? "active" : "success",
  };
  if (item.type === "webSearch") return {
    label: active ? "正在搜索网页" : failed ? "搜索失败" : "已搜索网页",
    detail: item.query || "",
    active,
    tone: failed ? "error" : active ? "active" : "success",
  };
  if (item.type === "reasoning") return { label: active ? "思考中" : "已思考", detail: "", active, tone: failed ? "error" : active ? "active" : "success" };
  return { label: active ? "正在处理" : failed ? "工具调用失败" : "已完成", detail: item.tool || item.type || "", active, tone: failed ? "error" : active ? "active" : "success" };
}

export function createReviewPreferences(value = {}) {
  return {
    mode: value.mode === "split" ? "split" : "unified",
    wrap: value.wrap === true,
    expanded: value.expanded !== false,
  };
}

export function splitDiffHunk(hunk = { lines: [] }) {
  const rows = [];
  const lines = hunk.lines || [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (line.type !== "delete" && line.type !== "add") {
      rows.push({ left: line, right: line });
      index++;
      continue;
    }
    const deletes = [];
    const adds = [];
    while (index < lines.length && lines[index].type === "delete") deletes.push(lines[index++]);
    while (index < lines.length && lines[index].type === "add") adds.push(lines[index++]);
    const count = Math.max(deletes.length, adds.length);
    for (let row = 0; row < count; row++) rows.push({ left: deletes[row] || null, right: adds[row] || null });
  }
  return rows;
}

export function permissionRows(permissions = {}) {
  const rows = [];
  if (permissions.network?.enabled) rows.push({ label: "网络", value: "允许访问网络" });
  const fs = permissions.fileSystem || {};
  for (const path of fs.read || []) rows.push({ label: "读取", value: path });
  for (const path of fs.write || []) rows.push({ label: "写入", value: path });
  for (const entry of fs.entries || []) {
    const path = entry.path?.path || entry.path?.pattern || entry.path?.value?.kind || "文件系统";
    rows.push({ label: ({read: "读取", write: "写入", deny: "禁止"})[entry.access] || entry.access || "访问", value: path });
  }
  return rows;
}
