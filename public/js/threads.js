import { renderQueue } from "./queue.js";
import { workspaceKey as storageKey } from "./access.js";
import { currentFolder, groupFor, groupKey, groupMenu, teamGroups, syncGroupControl } from "./team-groups.js";
import { sessionOptions } from "./versions.js";
import { invalidateThreadSummaries, refreshThreadList, resetActiveThreadSync, setActiveTurnId } from "./sync.js";
import { codexInterfaceMark } from "../codex-brand.js";
import { codexIcon } from "../codex-icons.js";
import { requestWaitingState, waitingStates } from "../codex-surfaces.js";
import { sidebarThreadView } from "../ui-core.js";
import { revealScene } from "../ui-motion.js";
import { $, escapeHtml, formatAge, hasComposerInput, state, toast } from "./context.js";
import { pendingApprovals, rpc } from "./bridge.js";
import { beginComposerDraft, closeComposerAutocomplete } from "./composer.js";
import { deleteThreadDraft, hasThreadDraft } from "./drafts.js";
import { deletePlanAnswers, hasPendingQuestions } from "./questions.js";
import { clearHistoryControls, openThread, stopHistoryAnchor } from "./history.js";
import { deleteThreadModel, renderContextUsage } from "./models.js";
import { renderSideFiles, setMobileSidebarOpen, setSidePanelOpen } from "./panels.js";
import { disposeSideChat } from "./side-chat.js";
import { resetReviewState } from "./review.js";
import { renderSideTasks } from "./timeline.js";
import { refreshComposerPlaceholder, setWorkspace, syncProjectControl } from "./workspace.js";

const ACTIVE_THREAD_STORAGE_KEY = storageKey('codex-webui-active-thread');
const THREAD_LEFT_AT_KEY = storageKey('codex-webui-thread-left-at');
const THREAD_RESTORE_MS = 5 * 60_000;
// 当前标签页的会话和草稿始终一起切换，断线重连时不采用其他窗口的新选择。
let rememberedThreadId = localStorage.getItem(ACTIVE_THREAD_STORAGE_KEY);
const leftAt = Number(localStorage.getItem(THREAD_LEFT_AT_KEY));
let expiredThreadId = null;
// 仅在新页面启动时判断。超时先按新会话准备输入框和模型，避免把新消息写进旧草稿。
if (rememberedThreadId && leftAt > 0 && Date.now() - leftAt >= THREAD_RESTORE_MS && !hasThreadDraft(rememberedThreadId)) {
  expiredThreadId = rememberedThreadId;
  rememberedThreadId = null;
}

// 后台页面可能被直接回收。仍在内存时切回来只清掉离开时间，不切换会话。
function recordThreadVisibility(hidden) {
  if (!rememberedThreadId || localStorage.getItem(ACTIVE_THREAD_STORAGE_KEY) !== rememberedThreadId) return;
  if (hidden) localStorage.setItem(THREAD_LEFT_AT_KEY, String(Date.now()));
  else localStorage.removeItem(THREAD_LEFT_AT_KEY);
}
document.addEventListener('visibilitychange', () => recordThreadVisibility(document.hidden));
window.addEventListener('pagehide', () => recordThreadVisibility(true));

const SIDEBAR_PROJECT_EXPANSION_KEY = storageKey('codex-webui-sidebar-project-expansion');
const REMOVED_WORKSPACES_KEY = 'codex-webui-removed-workspaces';
let removedWorkspaces = readRemovedWorkspaces();
const sidebarActiveTurns = new Map();
const titleRequests = new Map();
// 切换会话时保留已自动展开的分组，只有手动折叠或展开才写入本地设置。
const expandedByDefault = new Set(['__pinned__']);
// “展开全部”只在当前页面生效，列表刷新和切换会话不重置。
const fullThreadLists = new Set();
const sidebarProjectExpansion = (() => {
  try {
    return JSON.parse(localStorage.getItem(SIDEBAR_PROJECT_EXPANSION_KEY) || '{}')
  } catch {
    return{}
  }
})();

function clearConversationRuntime() {
  if (!$('#sideChatPanel').hidden) setSidePanelOpen(false);
  else disposeSideChat();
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
  state.liveQuestions.clear();
  $('#questionDeck').replaceChildren();
  renderSideTasks()
}

function rememberActiveThread(id) {
  expiredThreadId = null;
  rememberedThreadId = id;
  if (id) {
    localStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, String(id));
    recordThreadVisibility(document.hidden);
  } else {
    localStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
    localStorage.removeItem(THREAD_LEFT_AT_KEY);
  }
}

export async function restoreLastThread() {
  if (state.active) return;
  if (rememberedThreadId) return openThread(rememberedThreadId);
  const threadId = expiredThreadId;
  if (!threadId) return;

  // 超时后只查运行状态。队列和审批也可能正在等用户处理。
  const metadata = await rpc('thread/read', {threadId, includeTurns: false}).catch(() => null);
  if (expiredThreadId !== threadId) return;
  expiredThreadId = null;
  const thread = metadata?.thread ?? state.threads.find(row => row.id === threadId);
  const pending = state.queues.has(threadId) ||
    [...pendingApprovals.values()].some(request => request.params?.threadId === threadId);
  if (thread?.status?.type === 'active' || pending) {
    // 等待期间用户可能已开始输入，或从搜索结果打开另一条会话。
    if (hasComposerInput() || state.newGroupId !== undefined || $('#conversation').getAttribute('aria-busy') === 'true') return;
    return openThread(threadId, null, {metadata});
  } else if (thread && localStorage.getItem(ACTIVE_THREAD_STORAGE_KEY) === threadId &&
      Number(localStorage.getItem(THREAD_LEFT_AT_KEY)) === leftAt) {
    rememberActiveThread(null);
  }
}

function startNewTask({cwd, groupId} = {}) {
  const wasReading = Boolean(state.active || $('#conversation').getAttribute('aria-busy') === 'true');
  setMobileSidebarOpen(false);
  resetActiveThreadSync();
  beginComposerDraft();
  setActiveTurnId('');
  rememberActiveThread(null);
  state.active = null;
  state.newGroupId = groupId;
  state.turnWindow = null;
  clearConversationRuntime();
  state.changes.clear();
  resetReviewState();
  closeComposerAutocomplete();
  renderThreadTitle();
  refreshComposerPlaceholder();
  renderContextUsage();
  if (cwd !== undefined) {
    setWorkspace(cwd);
  } else {
    syncProjectControl();
    showEmpty();
    renderSideFiles();
  }
  if (wasReading) revealScene($('#conversation'), 'back');
  renderThreads();
  $('#prompt').focus()
}

function titleOf(t) {
  return (t.name || t.preview || '未命名任务').replace(/\s+/g, ' ').trim().slice(0, 110)
}

export function renderThreadTitle() {
  const thread = state.active;
  const pending = titleRequests.has(thread?.id);
  const title = thread ? titleOf(thread) : '新任务';
  const label = $('#threadTitle'), button = $('#regenerateTitle');
  const display = pending ? '正在生成标题…' : title;
  if (label.textContent !== display) label.textContent = display;
  const tab = thread ? title + ' · Codex WebUI' : 'Codex WebUI';
  if (document.title !== tab) document.title = tab;
  const hasMessages = thread?.preview?.trim() || state.items.size || thread?.turns?.some(turn =>
    turn.items?.some(item => item.type === 'userMessage' || item.type === 'agentMessage'));
  button.hidden = !state.config.regenerateTitle || !thread?.id || thread.ephemeral || !(pending || hasMessages);
  button.disabled = pending;
}

export async function regenerateTitle() {
  const threadId = state.active?.id;
  if (!threadId || titleRequests.has(threadId) || $('#regenerateTitle').hidden) return;
  const request = new AbortController();
  titleRequests.set(threadId, request);
  renderThreadTitle();
  const timer = setTimeout(() => request.abort(), 100000);
  try {
    const {name} = await rpc('host/thread/regenerateTitle', {threadId, model:state.selectedModel}, request.signal);
    // A rename notification may have arrived before the HTTP response.
    if (name && titleRequests.get(threadId) === request) updateThreadName(threadId, name);
  } catch (error) {
    if (titleRequests.get(threadId) === request) {
      toast(request.signal.aborted ? '生成标题超时，请稍后重试' : '生成标题失败，' + error.message, 4500);
    }
  } finally {
    clearTimeout(timer);
    if (titleRequests.get(threadId) === request) {
      titleRequests.delete(threadId);
      if (state.active?.id === threadId) renderThreadTitle();
    }
  }
}

export function updateThreadName(id, name) {
  const pending = titleRequests.delete(id);
  const listed = state.threads.find(thread => thread.id === id);
  const active = state.active?.id === id ? state.active : null;
  if (!pending && (!listed || listed.name === name) && (!active || active.name === name)) return;
  invalidateThreadSummaries();
  if (listed) listed.name = name;
  if (active) {
    active.name = name;
    renderThreadTitle();
  }
  renderThreads();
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
  if (index < 0) {
    // 首条消息写入前，thread/list 可能还查不到新会话。空会话不长期占用侧栏。
    if (!started.ephemeral) started.pendingListUntil = Date.now() + 60_000;
    state.threads.unshift(started);
  } else state.threads[index] = started;
  state.threadListSignature = '';
  return started;
}

export function sidebarProjectKey(thread = {}) {
  if (thread.sidebarProject) return 'project:'+thread.sidebarProject.id;
  if (thread.projectless || thread.workspaceKind === 'projectless' || !thread.cwd) return '__tasks__';
  return String(thread.cwd).replace(/\/+$/, '') || '/';
}

function sidebarProjectName(key) {
  if (key === '__tasks__') return'任务';
  if (key === state.config.home) return'主目录';
  return key.split('/').filter(Boolean).at(-1) || key
}

function workspaceKey(path) {
  const cwd = path.replace(/^~/, state.config.home).replace(/\/+$/, '') || '/';
  const current = state.threads.find(thread => thread.cwd === cwd && thread.sidebarProject);
  return current ? sidebarProjectKey(current) : cwd;
}

function currentSidebarProjectKey() {
  if (state.config.team) return groupKey(currentFolder().id);
  if (state.active) return sidebarProjectKey(state.active);
  if (state.projectless) return '__tasks__';
  return workspaceKey(state.workspaceContext?.cwd || $('#projectPath').textContent || '');
}

function saveSidebarProjectExpansion() {
  localStorage.setItem(SIDEBAR_PROJECT_EXPANSION_KEY, JSON.stringify(sidebarProjectExpansion))
}

// 工作区由会话列表生成。只记录侧栏的显示偏好，不改变会话或磁盘目录。
function readRemovedWorkspaces() {
  try {
    const entries = JSON.parse(localStorage.getItem(REMOVED_WORKSPACES_KEY) || '[]');
    return new Map(entries.filter(([key, label]) =>
      typeof key === 'string' && (key.startsWith('/') || key.startsWith('project:')) && typeof label === 'string'));
  } catch {
    return new Map();
  }
}

function saveWorkspaceVisibility(key, label) {
  const next = new Map(removedWorkspaces);
  if (label) next.set(key, label);
  else if (!next.delete(key)) return;
  try {
    localStorage.setItem(REMOVED_WORKSPACES_KEY, JSON.stringify([...next]));
  } catch {
    alert('无法保存工作区列表，请检查浏览器是否允许此网站存储数据。');
    return;
  }
  removedWorkspaces = next;
  return true;
}

function restoreSelectedWorkspace(path) {
  if (removedWorkspaces.size) saveWorkspaceVisibility(workspaceKey(path), null);
}

function workspaceDirectory(group) {
  // 一个项目可能包含多个目录，使用组内最近修改的会话所在目录。
  return group.key.startsWith('project:') ? group.threads.find(thread => thread.cwd)?.cwd : group.key;
}

function workspaceActions(group, label) {
  function actionButton(action, icon, title) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-button small workspace-action';
    button.dataset.workspaceAction = action;
    button.title = title;
    button.setAttribute('aria-label', title + ' · ' + label);
    button.innerHTML = codexIcon(icon);
    return button;
  }
  const create = actionButton('new', 'plus', '新建会话');
  if (state.config.team) {
    create.onclick = () => {
      sidebarProjectExpansion[group.key] = true;
      startNewTask({groupId:group.id});
    };
    const options = actionButton('options', 'ellipsis', '文件夹选项');
    options.setAttribute('aria-haspopup', 'dialog');
    options.setAttribute('aria-controls', 'groupDialog');
    options.setAttribute('aria-expanded', 'false');
    options.onclick = () => groupMenu(group, options);
    return [create, options];
  }
  create.onclick = () => {
    const cwd = workspaceDirectory(group);
    if (!cwd) return toast('找不到该工作区的目录，请重新选择文件夹。');
    sidebarProjectExpansion[group.key] = true;
    startNewTask({cwd});
  };
  const remove = actionButton('remove', 'x', '从侧栏移除');
  remove.onclick = () => {
    if (!confirm(`确认从侧栏移除工作区“${label}”吗？\n文件和会话记录都会保留，之后可在“选择项目文件夹”里恢复。`)) return;
    if (!saveWorkspaceVisibility(group.key, label)) return;
    renderThreads();
    toast('已从侧栏移除，可在“选择项目文件夹”中恢复。');
  };
  return [create, remove];
}

function renderRemovedWorkspaces() {
  const section = $('#removedWorkspaces'), list = $('#removedWorkspaceList');
  section.hidden = !removedWorkspaces.size;
  list.replaceChildren();
  for (const [key, label] of removedWorkspaces) {
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.title = label;
    restore.setAttribute('aria-label', '恢复工作区 ' + label);
    restore.innerHTML = `<span>${escapeHtml(label)}</span><span>恢复</span>`;
    restore.onclick = () => {
      if (!saveWorkspaceVisibility(key, null)) return;
      renderThreads();
      renderRemovedWorkspaces();
    };
    list.append(restore);
  }
}

window.addEventListener('storage', event => {
  if (event.key !== REMOVED_WORKSPACES_KEY && event.key !== null) return;
  removedWorkspaces = readRemovedWorkspaces();
  renderThreads();
  if ($('#folderDialog').open) renderRemovedWorkspaces();
});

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
  const warning = hasDraft ? '\n恢复会话后，可在当前浏览器继续编辑草稿。' : '';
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
    deleteThreadDraft(thread.id);
    deletePlanAnswers(thread.id);
    deleteThreadModel(thread.id);
    removeFromSidebar(thread.id);
    toast('任务已删除');
  } catch (error) {
    console.error('无法删除任务', error);
    toast('无法删除任务')
  }
}

function syncThreadWorkingRow(row, status) {
  if (!row) return;
  const threadId = row.dataset.id;
  // 状态通知和实际请求可能先后抵达。优先展示会阻塞执行的审批。
  const flags = new Set(status?.activeFlags);
  for (const request of pendingApprovals.values()) {
    if (request.params?.threadId === threadId) flags.add(requestWaitingState(request));
  }
  const kind = flags.has('waitingOnApproval') ? 'waitingOnApproval'
    : flags.has('waitingOnUserInput') || hasPendingQuestions(threadId) ? 'waitingOnUserInput'
    : status?.type === 'active' ? 'working' : '';
  const slot = row.querySelector('.thread-status');
  if (slot.dataset.state === kind) return;
  slot.dataset.state = kind;
  const waiting = waitingStates[kind];
  slot.innerHTML = waiting ? codexIcon(waiting.icon)
    : kind === 'working' ? '<span class="turn-working-spinner thread-working-spinner"></span>' : '';
  slot.title = waiting?.label || (kind ? '正在处理' : '');
  if (kind) row.setAttribute('aria-description', slot.title);
  else row.removeAttribute('aria-description');
}

export function refreshSidebarActivity(threadId, resolvedFlag) {
  if (!threadId) return;
  const thread = state.threads.find(item => item.id === threadId) || (state.active?.id === threadId ? state.active : null);
  // 提交成功时不必等下一条状态推送。其他尚未结束的同类请求仍由上面的列表保留。
  if (resolvedFlag && thread?.status?.activeFlags?.includes(resolvedFlag)) {
    thread.status = {...thread.status, activeFlags:thread.status.activeFlags.filter(flag => flag !== resolvedFlag)};
    state.threadListSignature = '';
  }
  syncThreadWorkingRow(document.querySelector(`.thread-item[data-id="${CSS.escape(threadId)}"]`), thread?.status);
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

export function threadWorkspaceName(thread) {
  if (state.config.team) return groupFor(thread).name;
  const key = sidebarProjectKey(thread);
  return key === '__tasks__' ? '无项目' : thread.sidebarProject?.name || sidebarProjectName(key);
}

function threadLabel(thread, pinned) {
  const name = document.createElement('span');
  name.className = 'thread-name';
  name.textContent = titleOf(thread);
  if (!pinned) return name;

  const projectless = sidebarProjectKey(thread) === '__tasks__';
  const workspace = document.createElement('span');
  workspace.className = 'thread-workspace';
  workspace.innerHTML = codexIcon(projectless ? 'messageSquare' : 'folderOpen');
  workspace.append(threadWorkspaceName(thread));
  const label = document.createElement('span');
  label.className = 'pinned-thread-label';
  label.append(name, workspace);
  return label;
}

function sessionOptionsButton(thread) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'session-options';
  button.title = '会话选项';
  button.setAttribute('aria-label', button.title + ' · ' + titleOf(thread));
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-controls', 'sessionDialog');
  button.setAttribute('aria-expanded', 'false');
  button.innerHTML = codexIcon('ellipsis');
  button.onclick = event => {
    event.stopPropagation();
    sessionOptions(thread, button);
  };
  return button;
}

export function selectSidebarThread(row) {
  // 点击已列出的会话只需要切换高亮，保留原有的焦点和文件夹展开状态。
  const previous = $('#threadList .thread-item.active');
  if (previous && previous !== row) {
    previous.classList.remove('active');
    previous.removeAttribute('aria-current');
  }
  row.classList.add('active');
  row.setAttribute('aria-current', 'true');
  expandedByDefault.add(row.closest('.sidebar-project-group').dataset.project);
  renderQueue();
}

function threadGroups(pins) {
  const groups = new Map();
  // 先排会话。每个项目第一次出现的位置就由它最近修改的会话决定。
  const ordered = [...state.threads];
  // 搜索和恢复能打开列表以外的会话，切走前保留当前行和会话菜单。
  if (state.active?.openedFromHistory && !ordered.some(thread => thread.id === state.active.id)) {
    ordered.push(state.active);
  }
  ordered.sort((a, b) =>
    Number(pins.has(b.id)) - Number(pins.has(a.id)) || modifiedAt(b) - modifiedAt(a) || b.id.localeCompare(a.id));
  if (state.config.team) return teamGroups(ordered, pins);
  for (const thread of ordered) {
    const key = pins.has(thread.id) ? '__pinned__' : sidebarProjectKey(thread);
    if (removedWorkspaces.has(key)) continue;
    const group = groups.get(key) || {key, name: key === '__pinned__' ? '置顶' : thread.sidebarProject?.name, threads: []};
    group.threads.push(thread);
    groups.set(key, group)
  }
  return groups;
}

export function listWorkspaces() {
  // 置顶只影响侧栏顺序。即使一个工作区的会话全部置顶，菜单里也能切回去。
  const groups = threadGroups(new Set());
  const current = currentSidebarProjectKey();
  const workspaces = [];
  // 刚选的目录可能还没有会话。
  const currentCwd = state.active?.cwd || state.workspaceContext?.cwd;
  if (current !== '__tasks__' && !removedWorkspaces.has(current) && currentCwd) {
    const name = groups.get(current)?.name || state.active?.sidebarProject?.name || sidebarProjectName(current);
    workspaces.push({name, cwd: currentCwd, current: true});
  }
  for (const group of groups.values()) {
    if (group.key === '__tasks__' || group.key === current) continue;
    const cwd = workspaceDirectory(group);
    if (cwd) workspaces.push({name: group.name || sidebarProjectName(group.key), cwd});
  }
  return workspaces;
}

function renderThreads() {
  syncGroupControl();
  renderQueue();
  const list = $('#threadList');
  // 拖动中的标题不能被后台刷新替换，松手或取消时再按最新数据绘制。
  if (list.dataset.teamDrag) {
    list.dataset.teamDrag = 'refresh';
    return;
  }
  const groups = threadGroups(new Set(state.library.pins));
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const rowId = focused?.closest('.thread-item')?.dataset.id, wasOptions = focused?.classList.contains('session-options');
  const groupKey = focused?.closest('.sidebar-project-group')?.dataset.project;
  const workspaceAction = focused?.dataset.workspaceAction;
  const sections = document.createDocumentFragment();
  const currentKey = currentSidebarProjectKey();
  for (const group of groups.values()) {
    const showAll = fullThreadLists.has(group.key);
    const {folder, canExpand, rows} = sidebarThreadView(group, showAll);
    if (group.key === currentKey || group.threads.some(thread => thread.id === state.active?.id)) {
      expandedByDefault.add(group.key);
    }
    const expanded = sidebarProjectExpansion[group.key] ?? (state.config.team || folder || expandedByDefault.has(group.key));
    const section = document.createElement('section');
    section.className = 'sidebar-project-group';
    section.dataset.project = group.key;
    if (state.config.team && group.id !== undefined) section.dataset.folder = group.id;
    const heading = document.createElement('button');
    heading.type = 'button';
    heading.className = 'sidebar-project-row';
    heading.setAttribute('aria-expanded', String(expanded));
    heading.title = group.name || (group.key === '__tasks__' ? '任务' : shortPath(group.key));
    const pinned = group.key === '__pinned__';
    const icon = pinned ? 'pin' : group.key === '__tasks__' ? 'messageSquare' : 'folderOpen';
    heading.innerHTML = `${codexIcon(icon)}<span>${escapeHtml(group.name || sidebarProjectName(group.key))}</span>${codexIcon('chevronRight', 'sidebar-project-chevron')}`;
    if (state.config.team && group.id) {
      if (state.library.groups.length > 1) heading.classList.add('team-draggable');
      if (group.id === localStorage.getItem(storageKey('codex-webui-default-group'))) {
        heading.title += ' · 本机默认';
        heading.lastElementChild.insertAdjacentHTML('beforebegin', codexIcon('star', 'group-star'));
      }
    }
    section.append(heading);
    if (folder) {
      section.append(...workspaceActions(group, heading.title));
    }
    const threads = document.createElement('div');
    threads.className = 'sidebar-project-threads'+(expanded ? ' expanded' : '');
    threads.inert = !expanded;
    heading.onclick = () => {
      const next = heading.getAttribute('aria-expanded') !== 'true';
      sidebarProjectExpansion[group.key] = next;
      saveSidebarProjectExpansion();
      heading.setAttribute('aria-expanded', String(next));
      threads.inert = !next;
      threads.classList.toggle('expanded', next)
    };
    for (const thread of rows) {
      const row = document.createElement('div');
      row.className = 'thread-item'+(state.active?.id === thread.id ? ' active' : '');
      if (state.active?.id === thread.id) row.setAttribute('aria-current', 'true');
      row.dataset.id = thread.id;
      if (state.config.team) row.classList.add('team-draggable');
      row.title = [titleOf(thread), shortPath(thread.cwd)].filter(Boolean).join(' — ');
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      const meta = document.createElement('span');
      meta.className = 'thread-meta';
      const time = document.createElement('time');
      time.textContent = formatAge(modifiedAt(thread));
      meta.append(time);
      const options = sessionOptionsButton(thread);
      const status = document.createElement('span');
      status.className = 'thread-status';
      status.setAttribute('aria-hidden', 'true');
      row.append(status, threadLabel(thread, pinned), meta, options);
      syncThreadWorkingRow(row, thread.status);
      const open = () => openThread(thread.id, null, {sidebarRow: row});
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
    if (canExpand) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'sidebar-row sidebar-threads-toggle';
      toggle.setAttribute('aria-expanded', String(showAll));
      const label = showAll ? '收起' : `展开全部 ${group.threads.length} 条`;
      toggle.setAttribute('aria-label', label + ' · ' + heading.title);
      toggle.innerHTML = codexIcon('chevronDown') + label;
      toggle.onclick = () => {
        if (showAll) fullThreadLists.delete(group.key);
        else fullThreadLists.add(group.key);
        renderThreads();
      };
      threads.append(toggle);
    }
    threads.style.setProperty('--sidebar-thread-count', String(threads.childElementCount));
    section.append(threads);
    sections.append(section)
  }
  list.replaceChildren(sections);
  if (!list.children.length) {
    const message = removedWorkspaces.size ? '打开“选择项目文件夹”可恢复已移除的分组' : '暂无对话';
    list.innerHTML = `<div class="list-state">${message}</div>`;
  }
  // List refresh and the navigation paint replace rows. Keep keyboard focus on its logical target.
  const groupTarget = workspaceAction ? `[data-workspace-action="${CSS.escape(workspaceAction)}"]` :
    focused?.classList.contains('sidebar-threads-toggle') ? '.sidebar-project-threads > .sidebar-threads-toggle' : '.sidebar-project-row';
  const restore = rowId ? list.querySelector(`.thread-item[data-id="${CSS.escape(rowId)}"]${wasOptions ? ' .session-options' : ''}`) :
  groupKey ? list.querySelector(`[data-project="${CSS.escape(groupKey)}"] > ${groupTarget}`) : null;
  restore?.focus({preventScroll: true});
}

function renderHeader() {
  const t = state.active;
  if (!t) return;
  renderThreadTitle();
  setWorkspace(t.projectless ? null : t.cwd || state.config.home, {remember: !t.projectless});
  refreshComposerPlaceholder();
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
  rememberedThreadId,
  addStartedThread,
  clearConversationRuntime,
  currentSidebarProjectKey,
  rememberActiveThread,
  renderHeader,
  renderRemovedWorkspaces,
  renderThreads,
  restoreSelectedWorkspace,
  shortPath,
  showEmpty,
  startNewTask,
  titleOf,
  updateSidebarThreadActivity,
  withSidebarProject
};
