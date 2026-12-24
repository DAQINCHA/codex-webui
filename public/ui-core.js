export const DEFAULT_TURN_PAGE_SIZE = 5;
const RECENT_FOLDER_THREADS = 4;

// 分组内的会话已按最近更新时间排序。置顶和无项目任务保留原列表。
export function sidebarThreadView({ key, threads }, showAll = false) {
  const folder = key !== "__pinned__" && key !== "__tasks__";
  const canExpand = folder && threads.length > RECENT_FOLDER_THREADS;
  const rows = canExpand && !showAll ? threads.slice(0, RECENT_FOLDER_THREADS) : threads;
  return { folder, canExpand, rows };
}

// 占用目标分组的位置。向下移到它后面，向上移到它前面，与展开高度无关。
export function guestGroupReorder(groups, id, targetId) {
  if (!id || !targetId || id === targetId) return null;
  const from = groups.findIndex(group => group.id === id);
  const to = groups.findIndex(group => group.id === targetId);
  if (from < 0 || to < 0) return null;
  return { action: "group/reorder", id, targetId, after: from < to };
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

export function createModelPreferences(storage, onSaveError) {
  const threadKey = id => `codex-webui-model:thread:${id}`;
  const lastKey = "codex-webui-model:last";
  const unsaved = new Map();

  function read(key) {
    if (unsaved.has(key)) return unsaved.get(key);
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  }

  function write(key, value) {
    try {
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
      unsaved.delete(key);
    } catch {
      if (!unsaved.size) onSaveError?.();
      unsaved.set(key, value);
    }
  }

  function preference(key) {
    try { return JSON.parse(read(key)); } catch { return null; }
  }

  function load(models, threadId, {model, previousEffort} = {}) {
    const saved = preference(threadId ? threadKey(threadId) : lastKey);
    // 旧版全局设置只读，未单独设置过的历史会话不会跟着新选择改变。
    const selection = selectModelState(models, model || saved?.model || read("codex-webui-model"));
    const effort = saved?.effortByModel?.[selection.model] ?? read(`codex-webui-effort:${selection.model}`);
    selection.effort = [effort, previousEffort].find(value => selection.efforts.includes(value)) || selection.effort;
    return selection;
  }

  function save(threadId, {model, effort}, {manual = false} = {}) {
    if (!model) return;
    function remember(key) {
      const effortByModel = {...preference(key)?.effortByModel, [model]: effort};
      write(key, JSON.stringify({model, effortByModel}));
    }
    if (threadId) remember(threadKey(threadId));
    if (manual) remember(lastKey);
  }

  return {load, save, remove: id => write(threadKey(id), null)};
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
