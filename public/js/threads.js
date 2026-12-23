import { renderQueue } from "./queue.js";
import { sessionOptions } from "./versions.js";
import { refreshThreadList, resetActiveThreadSync, resizePrompt, setActiveTurnId } from "./sync.js";
import { codexInterfaceMark } from "../codex-brand.js";
import { codexIcon } from "../codex-icons.js";
import { revealScene } from "../ui-motion.js";
import { $, escapeHtml, formatAge, state, toast } from "./context.js";
import { rpc } from "./bridge.js";
import { beginComposerDraft, closeComposerAutocomplete, renderContextTray } from "./composer.js";
import { clearHistoryControls, openThread, stopHistoryAnchor } from "./history.js";
import { renderContextUsage } from "./models.js";
import { renderSideFiles, setMobileSidebarOpen, syncSummaryPanel } from "./panels.js";
import { resetReviewState } from "./review.js";
import { renderSideTasks } from "./timeline.js";
import { refreshComposerPlaceholder, setWorkspace, syncProjectControl } from "./workspace.js";

const ACTIVE_THREAD_STORAGE_KEY = 'codex-webui-active-thread';
const SIDEBAR_PROJECT_EXPANSION_KEY = 'codex-webui-sidebar-project-expansion';
const sidebarActiveTurns = new Map();
// 切换会话时保留已自动展开的分组，只有手动折叠或展开才写入本地设置。
const expandedByDefault = new Set(['__pinned__']);
const sidebarProjectExpansion = (() => {
  try {
    return JSON.parse(localStorage.getItem(SIDEBAR_PROJECT_EXPANSION_KEY) || '{}')
  } catch {
    return{}
  }
})();

function clearConversationRuntime() {
  stopHistoryAnchor();
  clearHistoryControls();
  state.historyScrollTop = 0;
  state.readingHistory = false;
  state.items.clear();
  state.turns.clear();
  state.activities.clear();
  state.activityItems.clear();
  state.sideTasks.clear();
  state.dividers.clear();
  state.requestCards.clear();
  renderSideTasks()
}

function rememberActiveThread(id) {
  if (id) localStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, String(id)); else localStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY)
}

function startNewTask() {
  const wasReading = Boolean(state.active || $('#conversation').getAttribute('aria-busy') === 'true');
  setMobileSidebarOpen(false);
  resetActiveThreadSync();
  beginComposerDraft();
  setActiveTurnId('');
  rememberActiveThread(null);
  state.active = null;
  state.composerMentions = [];
  state.turnWindow = null;
  clearConversationRuntime();
  state.changes.clear();
  resetReviewState();
  closeComposerAutocomplete();
  $('#threadTitle').textContent = '新任务';
  $('#threadPath').textContent = state.projectless ? '' : $('#projectPath').textContent;
  $('#prompt').value = '';
  refreshComposerPlaceholder();
  syncProjectControl();
  renderContextTray();
  renderContextUsage();
  resizePrompt();
  if (!$('#summaryPanel').hidden) syncSummaryPanel();
  showEmpty();
  if (wasReading) revealScene($('#conversation'), 'back');
  renderThreads();
  renderSideFiles();
  $('#prompt').focus()
}

function titleOf(t) {
  return (t.name || t.preview || '未命名任务').replace(/\s+/g, ' ').trim().slice(0, 110)
}

function shortPath(path = '') {
  const home = state.config.home;
  return home && path.startsWith(home) ? '~'+path.slice(home.length) : path
}

function withSidebarProject(thread) {
  if (!thread.projectId && (thread.projectless || thread.workspaceKind === 'projectless')) return {...thread, sidebarProject: undefined};
  if (thread.sidebarProject) return thread;
  const match = state.threads.find(item => item.sidebarProject && (thread.projectId
  ? item.sidebarProject.id === thread.projectId
  : thread.cwd && !item.projectId && item.cwd === thread.cwd));
  return match ? {...thread, sidebarProject: match.sidebarProject} : thread;
}

function addStartedThread(thread) {
  const index = state.threads.findIndex(item => item.id === thread.id);
  const started = withSidebarProject({...state.threads[index], ...thread});
  if (index < 0) state.threads.unshift(started);
  else state.threads[index] = started;
  state.threadListSignature = '';
  return started;
}

function sidebarProjectKey(thread = {}) {
  if (thread.sidebarProject) return 'project:'+thread.sidebarProject.id;
  if (thread.projectless || thread.workspaceKind === 'projectless' || !thread.cwd) return '__tasks__';
  return String(thread.cwd).replace(/\/+$/, '') || '/';
}

function sidebarProjectName(key) {
  if (key === '__tasks__') return'任务';
  if (key === state.config.home) return'主目录';
  return key.split('/').filter(Boolean).at(-1) || key
}

function currentSidebarProjectKey() {
  if (state.active) return sidebarProjectKey(state.active);
  if (state.projectless) return '__tasks__';
  const cwd = String(state.workspaceContext?.cwd || $('#projectPath').textContent || '').replace(/^~/, state.config.home).replace(/\/+$/, '') || '/';
  const current = state.threads.find(thread => thread.cwd === cwd && thread.sidebarProject);
  return current ? sidebarProjectKey(current) : cwd;
}

function saveSidebarProjectExpansion() {
  localStorage.setItem(SIDEBAR_PROJECT_EXPANSION_KEY, JSON.stringify(sidebarProjectExpansion))
}

function removeFromSidebar(id) {
  state.threads = state.threads.filter(item => item.id !== id);
  if (state.active?.id === id) startNewTask();
  else renderThreads();
  void refreshThreadList();
}

async function archiveThread(thread) {
  const id = thread.id;
  if (thread.status?.type === 'active') return toast('请等待当前任务结束后再归档');
  if (state.queues.has(id)) return toast('请先处理会话中的队列或压缩操作');
  const hasDraft = state.active?.id === id && ($('#prompt').value.trim() || state.composerMentions.length);
  const warning = hasDraft ? '\n当前未发送的草稿会被清空。' : '';
  if (!confirm(`归档“${titleOf(thread)}”？会话将从侧栏移除，记录仍保存在 Codex 中。${warning}`)) return;
  try {
    await rpc('thread/archive', {threadId: id});
    removeFromSidebar(id);
    toast('会话已归档');
  } catch (error) {
    toast(error.message === 'RPC method is not available to browser clients'
      ? '请重启 WebUI 服务以启用归档' : error.message);
  }
}

async function deleteThread(thread) {
  if (!thread?.id) return;
  const title = titleOf(thread);
  if (!confirm(`删除“${title}”？这将永久删除此会话及其子会话。`)) return;
  try {
    await rpc('thread/delete', {threadId: thread.id});
    removeFromSidebar(thread.id);
    toast('任务已删除');
  } catch (error) {
    console.error('无法删除任务', error);
    toast('无法删除任务')
  }
}

function syncThreadWorkingRow(row, status) {
  if (!row) return;
  const waiting = status?.activeFlags?.some(flag => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput');
  const working = status?.type === 'active' && !waiting;
  row.querySelector('.thread-working-spinner').hidden = !working;
  if (working) row.setAttribute('aria-description', '正在处理');
  else row.removeAttribute('aria-description');
}

function updateSidebarThreadActivity(method, params) {
  const threadId = params.threadId || state.active?.id;
  if (!threadId) return;
  const turnId = params.turn?.id;
  let status = params.status;
  if (method === 'turn/started') {
    if (turnId) sidebarActiveTurns.set(threadId, turnId);
    status = {type: 'active'};
  } else if (method === 'turn/completed') {
    const active = sidebarActiveTurns.get(threadId);
    if (turnId && active && turnId !== active) return;
    sidebarActiveTurns.delete(threadId);
    status = {type: 'idle'};
  } else if (status?.type !== 'active') {
    sidebarActiveTurns.delete(threadId);
  }
  if (!status) return;
  const index = state.threads.findIndex(item => item.id === threadId);
  if (index >= 0) state.threads[index] = {...state.threads[index], status};
  syncThreadWorkingRow(document.querySelector(`.thread-item[data-id="${CSS.escape(threadId)}"]`), status);
  state.threadListSignature = '';
}

function modifiedAt(thread) {
  return thread.updatedAt ?? thread.createdAt ?? 0;
}

function renderThreads() {
  renderQueue();
  const list = $('#threadList'), q = $('#threadSearch').value.trim().toLowerCase(), groups = new Map;
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const rowId = focused?.closest('.thread-item')?.dataset.id, wasOptions = focused?.classList.contains('session-options');
  const groupKey = focused?.closest('.sidebar-project-row')?.parentElement?.dataset.project;
  const sections = document.createDocumentFragment();
  const pins = new Set(state.library.pins);
  // 先排会话。每个项目第一次出现的位置就由它最近修改的会话决定。
  const ordered = [...state.threads].sort((a, b) =>
    Number(pins.has(b.id)) - Number(pins.has(a.id)) || modifiedAt(b) - modifiedAt(a) || b.id.localeCompare(a.id));
  for (const thread of ordered) {
    if (q && !titleOf(thread).toLowerCase().includes(q) && !thread.cwd?.toLowerCase().includes(q) && !thread.sidebarProject?.name?.toLowerCase().includes(q)) continue;
    const key = pins.has(thread.id) ? '__pinned__' : sidebarProjectKey(thread);
    const group = groups.get(key) || {key, name: key === '__pinned__' ? '置顶' : thread.sidebarProject?.name, threads: []};
    group.threads.push(thread);
    groups.set(key, group)
  }
  const currentKey = currentSidebarProjectKey();
  for (const group of groups.values()) {
    if (!q && (group.key === currentKey || group.threads.some(thread => thread.id === state.active?.id))) {
      expandedByDefault.add(group.key);
    }
    const expanded = Boolean(q) || (sidebarProjectExpansion[group.key] ?? expandedByDefault.has(group.key));
    const section = document.createElement('section');
    section.className = 'sidebar-project-group';
    section.dataset.project = group.key;
    const heading = document.createElement('button');
    heading.type = 'button';
    heading.className = 'sidebar-project-row';
    heading.setAttribute('aria-expanded', String(expanded));
    heading.title = group.name || (group.key === '__tasks__' ? '任务' : shortPath(group.key));
    heading.innerHTML = `${codexIcon(group.key === '__tasks__' ? 'messageSquare' : 'folderOpen')}<span>${escapeHtml(group.name || sidebarProjectName(group.key))}</span>${codexIcon('chevronRight', 'sidebar-project-chevron')}`;
    section.append(heading);
    const threads = document.createElement('div');
    threads.className = 'sidebar-project-threads'+(expanded ? ' expanded' : '');
    threads.setAttribute('aria-hidden', String(!expanded));
    threads.style.setProperty('--sidebar-thread-count', String(group.threads.length));
    heading.onclick = () => {
      const next = heading.getAttribute('aria-expanded') !== 'true';
      sidebarProjectExpansion[group.key] = next;
      saveSidebarProjectExpansion();
      heading.setAttribute('aria-expanded', String(next));
      threads.setAttribute('aria-hidden', String(!next));
      threads.classList.toggle('expanded', next)
    };
    for (const thread of group.threads) {
      const row = document.createElement('div');
      row.className = 'thread-item'+(state.active?.id === thread.id ? ' active' : '');
      if (state.active?.id === thread.id) row.setAttribute('aria-current', 'true');
      row.dataset.id = thread.id;
      row.title = [titleOf(thread), shortPath(thread.cwd)].filter(Boolean).join(' — ');
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      const name = document.createElement('span');
      name.className = 'thread-name';
      name.textContent = titleOf(thread);
      const meta = document.createElement('span');
      meta.className = 'thread-meta';
      const time = document.createElement('time');
      time.textContent = formatAge(modifiedAt(thread));
      meta.append(time);
      const options = document.createElement('button');
      options.type = 'button';
      options.className = 'session-options';
      options.title = '会话选项';
      options.setAttribute('aria-label', '会话选项 · '+titleOf(thread));
      options.setAttribute('aria-haspopup', 'dialog');
      options.setAttribute('aria-controls', 'sessionDialog');
      options.setAttribute('aria-expanded', 'false');
      options.innerHTML = codexIcon('ellipsis');
      options.onclick = event => {
        event.stopPropagation();
        sessionOptions(thread, options)
      };
      const spinner = document.createElement('span');
      spinner.className = 'turn-working-spinner thread-working-spinner';
      spinner.setAttribute('aria-hidden', 'true');
      row.append(spinner, name, meta, options);
      syncThreadWorkingRow(row, thread.status);
      const open = () => {
        openThread(thread.id)
      };
      row.onclick = event => {
        if (event.target.closest('.session-options')) return;
        open()
      };
      row.onkeydown = event => {
        if (event.target.closest('.session-options')) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open()
        }
      };
      threads.append(row)
    }
    section.append(threads);
    sections.append(section)
  }
  list.replaceChildren(sections);
  if (!list.children.length) list.innerHTML = '<div class="list-state">没有匹配的任务</div>';
  // List refresh and the navigation paint replace rows. Keep keyboard focus on its logical target.
  const restore = rowId ? list.querySelector(`.thread-item[data-id="${CSS.escape(rowId)}"]${wasOptions ? ' .session-options' : ''}`) :
  groupKey ? list.querySelector(`[data-project="${CSS.escape(groupKey)}"] > .sidebar-project-row`) : null;
  restore?.focus({preventScroll: true});
}

function renderHeader() {
  const t = state.active;
  if (!t) return;
  $('#threadTitle').textContent = titleOf(t);
  if (t.projectless) {
    state.projectless = true;
    state.workspaceContext = null;
    $('#projectName').textContent = '任务';
    $('#projectPath').textContent = '~';
    $('#threadPath').textContent = '';
    renderSideFiles()
  } else {
    $('#threadPath').textContent = shortPath(t.cwd);
    setWorkspace(t.cwd || state.config.home)
  }
  syncProjectControl();
  refreshComposerPlaceholder();
  $('#threadSource').textContent = t.source || 'local'
}

function showEmpty() {
  const root = $('#conversation');
  if (root.querySelector('[data-notice=pending]') && root.getAttribute('aria-busy') === 'true') return;
  const project = state.projectless ? null : (state.workspaceContext?.project || $('#projectName').textContent?.trim());
  root.innerHTML = `<div class="empty-state" id="emptyState">${codexInterfaceMark('empty-codex-mark')}<h1>${project ? `我能为 ${escapeHtml(project)} 做些什么？`: '我能帮你做些什么？'}</h1></div>`
}

export {
  archiveThread,
  deleteThread,
  ACTIVE_THREAD_STORAGE_KEY,
  addStartedThread,
  clearConversationRuntime,
  currentSidebarProjectKey,
  rememberActiveThread,
  renderHeader,
  renderThreads,
  shortPath,
  showEmpty,
  startNewTask,
  titleOf,
  updateSidebarThreadActivity,
  withSidebarProject
};
