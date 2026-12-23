export const DEFAULT_TURN_PAGE_SIZE = 5;
const RECENT_FOLDER_THREADS = 4;

// 分组内的会话已按最近更新时间排序。置顶和无项目任务保留原列表。
export function sidebarThreadView({ key, threads }, showAll = false) {
  const folder = key !== "__pinned__" && key !== "__tasks__";
  const canExpand = folder && threads.length > RECENT_FOLDER_THREADS;
  const rows = canExpand && !showAll ? threads.slice(0, RECENT_FOLDER_THREADS) : threads;
  return { folder, canExpand, rows };
}

export function createLatestRequestGate() {
  let generation = 0;
  return {
    next() { generation += 1; return generation; },
    isCurrent(value) { return value === generation; },
  };
}

export function selectModelState(models, requestedModel) {
  const catalog = Array.isArray(models) ? models : [];
  const selected = catalog.find((item) => item.model === requestedModel)
    || catalog.find((item) => item.isDefault)
    || catalog[0]
    || { model: "", defaultReasoningEffort: "medium", supportedReasoningEfforts: [] };
  const efforts = (selected.supportedReasoningEfforts || []).map((item) => item.reasoningEffort).filter(Boolean);
  const effort = efforts.includes(selected.defaultReasoningEffort)
    ? selected.defaultReasoningEffort
    : (efforts[0] || selected.defaultReasoningEffort || "medium");
  return { model: selected.model, effort, efforts: efforts.length ? efforts : [effort] };
}

export function filterAppModels(models) {
  return Array.isArray(models) ? [...models] : [];
}

export function resolveComposerPlaceholder({ followUpType, isPlanModeActive } = {}) {
  if (isPlanModeActive) return "描述任务，让 Codex 制定计划…";
  if (followUpType === "cloud") return "创建本地任务并引用此云端任务";
  return followUpType === "local" ? "补充修改要求" : "交给 Codex 处理";
}

export function getComposerAutocomplete(text, cursor = text.length) {
  const value = String(text || "");
  const end = Math.max(0, Math.min(Number.isFinite(cursor) ? cursor : value.length, value.length));
  const before = value.slice(0, end);
  const slash = before.match(/^\s*\/([^\s/]*)$/);
  if (slash) {
    const start = before.indexOf("/");
    return { type: "slash", query: slash[1], start, end };
  }
  const mention = before.match(/(?:^|\s)@([^\s@]*)$/);
  if (!mention) return null;
  const start = before.lastIndexOf("@");
  return { type: "mention", query: mention[1], start, end };
}

export function applyComposerSuggestion(text, match, replacement) {
  const value = String(text || "");
  if (!match || match.start < 0 || match.end < match.start) return { text: value, cursor: value.length };
  const before = value.slice(0, match.start);
  const after = value.slice(match.end);
  const needsSpace = after.length === 0 || !/^\s/.test(after);
  const inserted = String(replacement || "") + (needsSpace ? " " : "");
  return { text: before + inserted + after, cursor: before.length + inserted.length };
}
