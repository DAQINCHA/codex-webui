import { codexIcon } from "../codex-icons.js";
import { parseUnifiedDiff, summarizeActivity, unifiedDiffFromFileChanges } from "../codex-surfaces.js";
import { renderAssistantMarkdown, renderItemImages } from "../rendering.js";
import { revealScene } from "../ui-motion.js";
import { escapeHtml, icons, state } from "./context.js";
import { reviewLineHtml } from "./review.js";
import { shortPath } from "./threads.js";
import { ensureTurnTimeline, imageCwd, syncWorkedForDivider, upsertItem } from "./timeline.js";

function activityGroupExpansionKey(activity) {
  const threadId = state.active?.id, turnId = activity.closest('[data-turn-id]')?.dataset.turnId, anchor = activity.dataset.activityGroupAnchor;
  return threadId && turnId && anchor ? `codex-webui-activity-group:${threadId}:${turnId}:${anchor}`: null
}

function savedActivityGroupExpansion(activity) {
  const key = activityGroupExpansionKey(activity), saved = key && localStorage.getItem(key);
  return saved === 'open' ? true : saved === 'closed' ? false : null
}

function setActivityGroupOpen(activity, open, persist = false) {
  const button = activity.querySelector('.activity-summary'), items = activity.querySelector('.activity-items');
  button.classList.toggle('open', open);
  items.classList.toggle('open', open);
  if (persist && open) revealScene(items);
  if (persist && !activity.classList.contains('single')) {
    const key = activityGroupExpansionKey(activity);
    if (key) localStorage.setItem(key, open ? 'open' : 'closed')
  }
}

function createActivityGroup(stream, itemId, standalone = false) {
  const activity = document.createElement('div');
  activity.className = 'activity-group active';
  activity.dataset.agentActivityGroup = '';
  activity.dataset.activityGroupAnchor = String(itemId || 'activity');
  if (standalone) activity.dataset.standalone = 'true';
  activity.innerHTML = `<button class="activity-summary open"><span class="activity-summary-icon" aria-hidden="true"></span><span class="activity-summary-copy loading-shimmer">正在处理</span>${icons.chevron}</button><div class="activity-items open"></div>`;
  activity.querySelector('.activity-summary').onclick = () => setActivityGroupOpen(activity, !activity.querySelector('.activity-summary').classList.contains('open'), true);
  stream.append(activity);
  return activity;
}

function ensureActivity(turnId, root, itemId, standalone = false) {
  const turn = ensureTurnTimeline(turnId, root), stream = turn.querySelector('.turn-event-stream'), existing = itemId ? turn.querySelector(`[data-item-id="${CSS.escape(String(itemId))}"]`)?.closest('[data-agent-activity-group]') : null;
  if (existing) return existing;
  let activity = standalone ? null : state.activities.get(turnId);
  if (!activity?.isConnected || activity.parentElement !== stream || stream.lastElementChild !== activity || activity.dataset.standalone === 'true') {
    activity = createActivityGroup(stream, itemId, standalone);
    state.activities.set(turnId, activity)
  }
  if (!state.activityItems.has(turnId)) state.activityItems.set(turnId, new Map);
  return activity
}

function joinActivityText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter(part => typeof part === 'string').join('\n');
  return''
}

function activityOutput(item) {
  if (item.type === 'reasoning') return joinActivityText(item.summary).trim() || joinActivityText(item.content).trim();
  const output = item.aggregatedOutput ?? item.output?.aggregatedOutput ?? item.output;
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) return output.join('\n');
  return joinActivityText(item.content) || (item.result ? JSON.stringify(item.result, null, 2) : '')
}

function commandText(item) {
  return item.command || (item.commandActions || []).map(action => action?.command).filter(Boolean).join('\n') || ''
}

function commandExitCode(item) {
  return item.exitCode ?? item.output?.exitCode
}

function commandFooter(item, data) {
  if (data.active) return{label: '', icon: ''};
  if (item.executionStatus === 'interrupted' || item.status === 'interrupted' || item.status === 'cancelled') return{label: '已停止', icon: ''};
  const exitCode = commandExitCode(item);
  if (data.tone === 'error') return{label: exitCode == null ? '失败' : `退出码 ${exitCode}`, icon: ''};
  return{label: '成功', icon: icons.check}
}

function renderCommandShell(out, item, data) {
  if (out.dataset.outputKind !== 'command') {
    out.dataset.outputKind = 'command';
    out.className = 'activity-output command-shell-wrap';
    out.innerHTML = '<div class="command-shell"><div class="command-shell-body"><div class="command-shell-command"><span aria-hidden="true">$</span><code></code></div><div class="command-shell-output"><pre></pre></div></div><div class="command-shell-footer"></div></div>'
  }
  const output = activityOutput(item), pre = out.querySelector('.command-shell-output pre'), footer = commandFooter(item, data);
  out.querySelector('.command-shell-command code').textContent = commandText(item);
  pre.textContent = output || (data.active ? '' : '无输出');
  pre.classList.toggle('empty', !output);
  out.querySelector('.command-shell-footer').innerHTML = `${footer.icon}<span>${footer.label}</span>`
}

function inlineFileChangeDiff(change) {
  const raw = unifiedDiffFromFileChanges([change]), review = parseUnifiedDiff(raw);
  if (!review.hasChanges) {
    const diff = change.diff || change.unified_diff || '';
    return diff ? `<pre>${escapeHtml(diff)}</pre>`: ''
  }
  return `<div class="file-change-inline-diff">${review.files.flatMap(file => file.hunks.map(hunk => `<div class="file-change-inline-hunk"><div class="review-hunk-head">${escapeHtml(hunk.header)}</div><div class="review-lines">${hunk.lines.map(reviewLineHtml).join('')}</div></div>`)).join('')}</div>`
}

function renderFileChangeOutput(out, item, data) {
  out.dataset.outputKind = 'file-change';
  out.className = 'activity-output file-change-output';
  const changes = item.changes || [], legacy = activityOutput(item);
  if (!changes.length) {
    out.innerHTML = `<div class="file-change-progress ${data.active ? 'loading-shimmer' : ''}">${escapeHtml(legacy || (data.active ? '正在等待补丁详情…' : '无补丁详情'))}</div>`;
    return
  }
  out.innerHTML = changes.map(change => {
    const path = change.path || change.filePath || '已更改的文件', kind = typeof change.kind === 'string' ? change.kind : change.kind?.type || 'update';
    return `<section class="file-change-output-item"><div class="file-change-output-head">${codexIcon('fileDiff')}<span>${escapeHtml(shortPath(path))}</span><small>${escapeHtml(({add:'新增', delete:'删除', update:'修改', move:'移动'})[kind] || kind)}</small></div>${inlineFileChangeDiff(change)}</section>`
  }).join('')
}

function isExplorationActivity(item, data = summarizeActivity(item)) {
  return item.type === 'commandExecution' && ['read', 'search', 'list'].includes(data.category)
}

function renderActivityOutput(out, item, data) {
  if (item.type === 'imageView') {
    out.dataset.outputKind = 'image';
    out.className = 'activity-output activity-image-output';
    out.innerHTML = renderItemImages(item, {cwd: imageCwd(item), className: 'activity-image-grid'}) || '<div class="message-image-unavailable">图片不可用</div>';
    return
  }
  if (item.type === 'commandExecution' && data.category === 'command') {
    renderCommandShell(out, item, data);
    return
  }
  if (item.type === 'fileChange') {
    renderFileChangeOutput(out, item, data);
    return
  }
  if (item.type === 'reasoning') {
    const text = activityOutput(item);
    out.dataset.outputKind = 'reasoning';
    out.className = 'activity-output reasoning-output message-text';
    out.innerHTML = text ? renderAssistantMarkdown(text, {cwd: imageCwd(item)}) : '';
    return
  }
  out.dataset.outputKind = 'plain';
  out.className = 'activity-output';
  out.textContent = isExplorationActivity(item, data) ? '' : activityOutput(item) || ''
}

function activityItemExpansionKey(row) {
  const threadId = state.active?.id, turnId = row.closest('[data-turn-id]')?.dataset.turnId, itemId = row.dataset.itemId;
  return threadId && turnId && itemId ? `codex-webui-activity-item:${threadId}:${turnId}:${itemId}`: null
}

function savedActivityItemExpansion(row) {
  const key = activityItemExpansionKey(row), saved = key && localStorage.getItem(key);
  return saved === 'open' ? true : saved === 'closed' ? false : null
}

function setActivityExpanded(row, expanded, persist = false) {
  row.classList.toggle('expanded', expanded);
  row.setAttribute('aria-expanded', String(expanded));
  if (persist && expanded) revealScene(row.nextElementSibling);
  if (persist) {
    const key = activityItemExpansionKey(row);
    if (key) localStorage.setItem(key, expanded ? 'open' : 'closed')
  }
}

function activityIconName(item, data = summarizeActivity(item)) {
  if (item.type === 'reasoning') return null;
  if (data.tone === 'error') return'triangleAlert';
  if (item.type === 'fileChange') return'fileDiff';
  if (data.category === 'image') return'image';
  if (data.category === 'read') return'file';
  if (data.category === 'search' || item.type === 'webSearch') return'search';
  if (data.category === 'list') return'list';
  if (data.category === 'command') return'terminal';
  return'wrench'
}

function activityItemId(item) {
  return String(item.id || item.callId || item.requestId || `${item.type}-${Date.now()}`)
}

function completedActivitySummary(items) {
  let edits = 0, commands = 0;
  const parts = [], categories = new Set();
  for (const item of items) {
    const {category, tone} = summarizeActivity(item);
    if (category === 'command') commands++;
    if (tone === 'error') continue;
    if (item.type === 'fileChange') edits += Math.max(1, item.changes?.length || 0);
    categories.add(category || item.type);
  }
  if (edits) parts.push(`已编辑 ${edits} 个文件`);
  if (['read', 'search', 'list'].some(category => categories.has(category))) parts.push('已查看文件');
  if (commands) parts.push(`已运行 ${commands} 条命令`);
  if (categories.has('webSearch')) parts.push('已搜索网页');
  if (categories.has('image')) parts.push('已查看图片');
  if (parts.length) return parts.join('、');
  return items.some(item => summarizeActivity(item).tone === 'error') ? '操作失败' : '处理过程';
}

function completedActivityPrimaryItem(items) {
  const summaries = items.map(item => ({item, data: summarizeActivity(item)})), find = predicate => summaries.find(predicate)?.item;
  return find(({item, data}) => item.type === 'fileChange' && data.tone !== 'error') || find(({data}) => ['read', 'search', 'list'].includes(data.category) && data.tone !== 'error') || find(({data}) => data.category === 'command' && data.tone !== 'error') || find(({item, data}) => item.type === 'webSearch' && data.tone !== 'error') || find(({data}) => data.category === 'image' && data.tone !== 'error') || items.find(item => summarizeActivity(item).tone === 'error') || items[0]
}

function setActivitySummaryIcon(activity, item) {
  const holder = activity.querySelector('.activity-summary-icon'), icon = item && activityIconName(item);
  if (holder) {
    holder.hidden = !icon;
    holder.innerHTML = icon ? codexIcon(icon) : ''
  }
}

function commandRowSummary(item, data, expanded) {
  if (data.active) return data.label;
  const interrupted = item.executionStatus === 'interrupted' || item.status === 'interrupted' || item.status === 'cancelled', command = commandText(item);
  if (expanded || !command) return interrupted ? '已停止命令' : '已运行命令';
  return `${interrupted ? '已停止' : '已运行'} ${command}`
}

function updateCommandRowSummary(row, item, data, expanded = row.classList.contains('expanded')) {
  const summary = row.querySelector('.activity-name');
  if (summary) summary.textContent = commandRowSummary(item, data, expanded)
}

function updateActivitySummary(activity) {
  const turn = activity.closest('[data-turn-id]'), turnId = turn?.dataset.turnId, allItems = state.activityItems.get(turnId), rows = [...activity.querySelectorAll('.activity-item')], items = rows.map(row => allItems?.get(row.dataset.itemId)).filter(Boolean), summary = activity.querySelector('.activity-summary-copy');
  if (!turn || !summary) return;
  activity.classList.toggle('single', items.length === 1);
  const activeItem = items.findLast?.(item => summarizeActivity(item).active) || [...items].reverse().find(item => summarizeActivity(item).active), savedOpen = savedActivityGroupExpansion(activity);
  if (activeItem) {
    const data = summarizeActivity(activeItem);
    setActivitySummaryIcon(activity, activeItem);
    summary.textContent = data.label;
    summary.classList.add('loading-shimmer');
    activity.classList.add('active');
    setActivityGroupOpen(activity, items.length === 1 || (savedOpen ?? true))
  } else {
    setActivitySummaryIcon(activity, completedActivityPrimaryItem(items));
    summary.textContent = completedActivitySummary(items);
    summary.classList.remove('loading-shimmer');
    activity.classList.remove('active');
    setActivityGroupOpen(activity, items.length === 1 || (savedOpen ?? false))
  }
  syncWorkedForDivider(turnId)
}

function addActivity(item, activity, id = activityItemId(item)) {
  const data = summarizeActivity(item), turn = activity.closest('[data-turn-id]'), turnId = turn.dataset.turnId, items = state.activityItems.get(turnId) || new Map, box = activity.querySelector('.activity-items');
  items.set(id, item);
  state.activityItems.set(turnId, items);
  let row = box.querySelector(`[data-item-id="${CSS.escape(id)}"]`);
  if (!row) {
    row = document.createElement('div');
    row.className = 'activity-item entering';
    row.dataset.itemId = id;
    box.append(row);
    const out = document.createElement('div');
    out.className = 'activity-output';
    box.append(out)
  }
  const imageView = item.type === 'imageView', reasoning = item.type === 'reasoning', command = item.type === 'commandExecution' && data.category === 'command', fileChange = item.type === 'fileChange', wasActive = row.dataset.activityWasActive === 'true', savedExpanded = savedActivityItemExpansion(row), existingExpanded = row.dataset.expansionInitialized ? row.classList.contains('expanded') : imageView, expanded = reasoning ? (data.active ? true : wasActive ? false : (savedExpanded ?? existingExpanded)) : (savedExpanded ?? existingExpanded);
  row.dataset.expansionInitialized = 'true';
  row.dataset.activityWasActive = String(data.active);
  row.className = `activity-item ${command ? 'command-activity ' : ''}${reasoning ? 'reasoning-activity ' : ''}${imageView ? 'image-activity ' : ''}${fileChange ? 'file-change-activity ' : ''}${data.active ? 'active' : 'settled'} ${data.tone}`;
  if (command) {
    row.innerHTML = `<span class="activity-command-icon">${icons.terminal}</span><div class="activity-copy"><div class="activity-name ${data.active ? 'loading-shimmer' : ''}">${escapeHtml(commandRowSummary(item, data, expanded))}</div></div><span class="activity-command-chevron">${icons.chevron}</span>`
  } else if (reasoning) {
    row.innerHTML = `<div class="activity-copy"><div class="activity-name ${data.active ? 'loading-shimmer' : ''}">${escapeHtml(data.label)}</div></div><span class="activity-reasoning-chevron">${icons.chevron}</span>`
  } else {
    const detail = shortPath(data.detail || '');
    row.innerHTML = `<span class="activity-motion" aria-hidden="true">${codexIcon(activityIconName(item, data))}</span><div class="activity-copy"><div class="activity-name ${data.active ? 'loading-shimmer' : ''}"><span class="activity-label">${escapeHtml(data.label)}</span>${detail ? ` <span class="activity-detail">${escapeHtml(detail)}</span>`: ''}</div></div><span class="activity-result">${fileChange ? icons.chevron : ''}</span>`
  }
  const reasoningOutput = reasoning && !!activityOutput(item), expandable = imageView || command || fileChange || (reasoning && !data.active && reasoningOutput) || (!reasoning && !isExplorationActivity(item, data) && !!activityOutput(item));
  if (reasoning && data.active && reasoningOutput) {
    row.removeAttribute('role');
    row.removeAttribute('aria-expanded');
    row.tabIndex = -1;
    row.classList.add('expanded')
  } else if (expandable) {
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    setActivityExpanded(row, expanded)
  } else {
    row.removeAttribute('role');
    row.removeAttribute('aria-expanded');
    row.tabIndex = -1;
    row.classList.remove('expanded')
  }
  // 实时命令需要接收后续输出。已结束的命令和文件差异等展开后再排版。
  let rendered = false;
  const showOutput = () => {
    if (rendered) return;
    renderActivityOutput(row.nextElementSibling, item, data);
    rendered = true;
  };
  if (data.active || row.classList.contains('expanded')) showOutput();
  row.onclick = expandable ? () => {
    const next = !row.classList.contains('expanded');
    if (next) showOutput();
    setActivityExpanded(row, next, true);
    if (command) updateCommandRowSummary(row, item, data, next)
  } : null;
  row.onkeydown = expandable ? event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      row.click()
    }
  } : null;
  return row
}

function applyTerminalInteraction(p) {
  const itemId = String(p.itemId), current = state.activityItems.get(p.turnId)?.get(itemId);
  if (current?.type !== 'commandExecution') return;
  let buffer = current.terminalInputBuffer || '', commands = [];
  for (const char of String(p.stdin || '')) {
    if (char === '\r' || char === '\n') {
      const command = buffer.trim();
      if (command) commands.push(command);
      buffer = '';
      continue
    }
    if (char === '\u0003') {
      buffer = '';
      continue
    }
    if (char === '\b' || char === '\u007f') {
      buffer = buffer.slice(0, -1);
      continue
    }
    buffer += char
  }
  const actions = [...(current.commandActions || []), ...commands.map(command => ({type: 'unknown', command}))];
  upsertItem({...current, status: 'inProgress', terminalInputBuffer: buffer, commandActions: actions}, p.turnId)
}

export {
  activityItemId,
  activityOutput,
  addActivity,
  applyTerminalInteraction,
  createActivityGroup,
  ensureActivity,
  joinActivityText,
  updateActivitySummary
};
