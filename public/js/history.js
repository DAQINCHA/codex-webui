import {
  resetActiveThreadSync,
  scheduleActiveThreadSync,
  scrollOpenedThreadToBottom,
  setActiveTurnId,
  syncTurnRuntime
} from "./sync.js";
import { DEFAULT_TURN_PAGE_SIZE } from "../ui-core.js";
import { beginPending, endPending, revealScene } from "../ui-motion.js";
import { $, state, toast } from "./context.js";
import { pendingApprovals, rpc } from "./bridge.js";
import { beginComposerDraft, closeComposerAutocomplete, restoreComposerDraft } from "./composer.js";
import { onServerRequest } from "./events.js";
import { showQuestionReplies } from "./questions.js";
import { renderContextUsage, saveThreadModel } from "./models.js";
import { setMobileSidebarOpen } from "./panels.js";
import { renderChanges, resetReviewState } from "./review.js";
import {
  addStartedThread,
  clearConversationRuntime,
  rememberActiveThread,
  renderHeader,
  renderThreads,
  selectSidebarThread,
  showEmpty,
  withSidebarProject
} from "./threads.js";
import { renderOpeningMessages, renderSideTasks, renderTurn } from "./timeline.js";

let conversationRead;
const pendingThreadSubscriptions = new Set();

async function subscribeToLoadedThread(thread) {
  if (!thread?.id || !['idle', 'active'].includes(thread.status?.type)
  || pendingThreadSubscriptions.has(thread.id)) return;
  pendingThreadSubscriptions.add(thread.id);
  try {
    // Subscribe to the existing server-side thread so pending desktop
    // approval requests reach the browser without starting a second writer.
    await rpc('thread/resume', {threadId: thread.id, excludeTurns: true});
  } catch (error) {
    console.warn('无法接收当前会话的更新', error.message);
  } finally {
    pendingThreadSubscriptions.delete(thread.id);
  }
}

function conversationNotice(message, kind) {
  const node = document.createElement('div');
  node.className = 'list-state conversation-loading conversation-notice';
  node.dataset.notice = kind;
  node.setAttribute('role', 'status');
  const label = document.createElement('span');
  label.textContent = message;
  if (kind === 'pending') {
    const shape = document.createElement('span');
    shape.className = 'conversation-skeleton';
    shape.setAttribute('aria-hidden', 'true');
    shape.innerHTML = '<i></i><i></i><i></i>';
    node.append(shape);
  }
  node.append(label);
  return node;
}

function finishConversationRead() {
  conversationRead?.abort();
  conversationRead = null;
  const root = $('#conversation');
  endPending(root);
  root.querySelector(':scope > [data-notice=pending]')?.remove();
  $('#threadReadHint').hidden = true;
}

function prepareThread(summary) {
  beginComposerDraft();
  setActiveTurnId('');
  state.active = summary;
  state.turnWindow = null;
  clearConversationRuntime();
  state.changes.clear();
  resetReviewState();
  closeComposerAutocomplete();
  restoreComposerDraft();
  renderContextUsage();
  $('#conversation').replaceChildren();
}

function paintReadHistory(thread, root) {
  // When a live update beats the snapshot, keep its DOM, latest text and approvals.
  // Fill missing history, then put historical turns before newer, live-only turns.
  const alreadyLive = root.querySelector('.turn') ? new Set(state.items.keys()) : null;
  for (const [index, turn] of (thread.turns || []).entries()) {
    renderTurn(turn, root, alreadyLive, thread.turns[index - 1]);
  }
  if (alreadyLive) {
    const order = new Map((thread.turns || []).map((turn, index) => [turn.id, index]));
    const rank = node => order.get(node.dataset.userTurnId || node.dataset.turnId) ?? Infinity;
    const nodes = [...root.children], sorted = [...nodes].sort((a, b) => rank(a)-rank(b));
    let cursor = root.firstElementChild;
    for (const node of sorted) {
      if (node === cursor) cursor = cursor.nextElementSibling; else root.insertBefore(node, cursor)
    }
  }
  if (!root.children.length) root.append(conversationNotice('暂无对话记录，发送消息即可继续。', 'empty'));
  if (!alreadyLive) syncTurnRuntime(thread.turns?.at(-1));
}

export async function historyPage(threadId, cursor = null, itemsView = 'full',
  {limit = itemsView === 'summary' ? 100 : DEFAULT_TURN_PAGE_SIZE, signal} = {}) {
  const page = await rpc('thread/turns/list', {
    threadId, cursor, sortDirection:'desc', itemsView, limit,
    ...(itemsView === 'summary' ? {deferImages:true} : {})
  }, signal);
  if (!Array.isArray(page.data) || (page.nextCursor && page.nextCursor === cursor)) {
    throw new Error('会话数据格式错误');
  }
  return { turns: page.data.slice().reverse(), nextCursor: page.nextCursor };
}

async function readOpeningPage(threadId, signal, knownMetadata) {
  const [metadata, page] = await Promise.all([
    knownMetadata ?? rpc('thread/read', {threadId, includeTurns: false}, signal),
    historyPage(threadId, null, 'full', {signal}).catch(() => null)
  ]);
  if (signal.aborted) return null;
  if (!page?.turns.length && metadata.thread.turns?.length) return metadata;
  if (!page) return rpc('thread/read', {threadId, includeTurns: true}, signal);
  return {thread: {...metadata.thread, turns: page.turns}, nextCursor: page.nextCursor};
}

async function showOpeningMessages(threadId, root, signal) {
  const page = await historyPage(threadId, null, 'summary', {limit: DEFAULT_TURN_PAGE_SIZE, signal});
  // 完整记录在同一帧内返回，或已收到实时消息时，跳过预览。
  await new Promise(requestAnimationFrame);
  if (signal.aborted || root.querySelector(':scope > :not([data-notice=pending])')) return;
  const preview = renderOpeningMessages(page.turns);
  if (!preview.childElementCount) return;
  root.replaceChildren(preview);
  root.scrollTop = root.scrollHeight;
}

function previewAnchor(root, preview) {
  if (!preview || nearConversationBottom(root)) return;
  const top = root.getBoundingClientRect().top;
  const first = [...preview.children].find(node => node.getBoundingClientRect().bottom > top);
  if (!first) return;
  const offset = first.getBoundingClientRect().top;
  return () => {
    const message = state.items.get(first.dataset.previewId);
    if (message) root.scrollTop += message.getBoundingClientRect().top - offset;
  };
}

function addHistoryControl(threadId, cursor) {
  if (!cursor) return;
  const button = document.createElement('button');
  button.className = 'load-older';
  button.type = 'button';
  const history = {threadId, cursor, button, controls: [button], retryRequired: false};
  state.turnWindow = history;
  $('#conversation').prepend(button);
  for (const target of ['#changeList', '#sideTaskList']) {
    const notice = document.createElement('div');
    notice.className = 'history-scope';
    notice.innerHTML = '<span>仅显示已加载消息中的结果。</span><button type="button"></button>';
    history.controls.push(notice.querySelector('button'));
    $(target).before(notice);
  }
  for (const control of history.controls) control.onclick = () => loadOlderTurns(history);
  setHistoryLoading(history, false);
}

function setHistoryLoading(history, loading) {
  for (const control of history.controls) {
    control.disabled = loading;
    control.textContent = loading ? '正在加载更早的消息…' : '加载更早的消息';
  }
}

function clearHistoryControls() {
  document.querySelectorAll('.history-scope').forEach(node => node.remove());
}

let historyAnchor = null;

function stopHistoryAnchor() {
  historyAnchor?.observer.disconnect();
  historyAnchor = null;
}

function preserveHistoryAnchor(root, anchor, images) {
  if (historyAnchor && root.scrollTop === historyAnchor.scrollTop) {
    for (const image of images) historyAnchor.observer.observe(image);
    return historyAnchor.restore;
  }
  stopHistoryAnchor();
  if (!anchor) return;
  const offset = () => anchor.getBoundingClientRect().top - root.getBoundingClientRect().top;
  const top = offset();
  const restore = () => {
    root.scrollTop += offset() - top;
    if (historyAnchor) historyAnchor.scrollTop = root.scrollTop;
  };
  if (images.length) {
    const observer = new ResizeObserver(() => {
      if (historyAnchor?.observer === observer && root.scrollTop === historyAnchor.scrollTop) restore();
    });
    historyAnchor = {observer, restore, scrollTop: root.scrollTop};
    for (const image of images) observer.observe(image);
  }
  return restore;
}

function prependHistory(turns, history, nextCursor) {
  const {button} = history;
  const root = $('#conversation'), anchor = button.nextElementSibling;
  const staging = document.createElement('div');
  staging.hidden = true;
  root.prepend(staging);
  const review = state.activeReview, newerReviews = state.turnDiffs;
  state.turnDiffs = new Map();
  const changes = new Map(state.changes), newerTasks = state.sideTasks;
  state.sideTasks = new Map();
  try {
    for (const [index, turn] of turns.entries()) renderTurn(turn, staging, null, turns[index - 1]);
    // 上一页的最后一道题可能由下一页的首条消息回答。
    if (turns.length) showQuestionReplies(state.active.turns[0]?.items || [], turns.at(-1).items);
    const restore = preserveHistoryAnchor(root, anchor, staging.querySelectorAll('img, .reply-videos'));
    button.after(...staging.childNodes);
    state.active.turns.unshift(...turns);
    history.cursor = nextCursor;
    if (!nextCursor) {
      button.remove();
      clearHistoryControls();
      state.turnWindow = null;
    }
    restore?.();
  } finally {
    staging.remove();
    for (const [path, change] of changes) state.changes.set(path, change);
    for (const [id, newer] of newerTasks) {
      const task = state.sideTasks.get(id);
      if (!task) state.sideTasks.set(id, newer);
      else {
        for (const [key, value] of Object.entries(newer)) {
          if (value !== '' && value != null) task[key] = value;
        }
      }
    }
    if (newerTasks.size) renderSideTasks();
    for (const [id, diff] of newerReviews) state.turnDiffs.set(id, diff);
    if (review) state.activeReview = review;
    renderChanges();
  }
}

// 刻度跳转、滚动到顶部和手动翻页可能同时请求同一页。
export function loadOlderTurns(history) {
  history.loading ??= fetchOlderTurns(history).finally(() => { history.loading = null });
  return history.loading;
}

async function fetchOlderTurns(history) {
  const {threadId, cursor, button} = history;
  const current = () => state.turnWindow === history && threadId === state.active?.id;
  if (button.disabled || !current()) return;
  setHistoryLoading(history, true);
  try {
    const page = await historyPage(threadId, cursor);
    if (!current()) return;
    const known = new Set(state.active.turns.map(turn => turn.id));
    const older = page.turns.filter(turn => !known.has(turn.id) && !state.turns.has(turn.id));
    prependHistory(older, history, page.nextCursor);
    history.retryRequired = false;
    return true;
  } catch (error) {
    if (!current()) return;
    history.retryRequired = true;
    toast('加载更早的消息失败，请重试');
  } finally {
    setHistoryLoading(history, false);
  }
}

function nearConversationBottom(root) {
  return root.scrollHeight - root.scrollTop - root.clientHeight < 80;
}

function resumeFollowingBeforeUpdate() {
  if (state.readingHistory && nearConversationBottom($('#conversation'))) state.readingHistory = false;
}

$('#conversation').addEventListener('scroll', event => {
  const root = event.currentTarget, top = root.scrollTop;
  if (historyAnchor && top !== historyAnchor.scrollTop) stopHistoryAnchor();
  if (nearConversationBottom(root)) state.readingHistory = false;
  else if (top < state.historyScrollTop) state.readingHistory = true;
  const history = state.turnWindow;
  if (top < state.historyScrollTop && top < 240 && history && !history.retryRequired) void loadOlderTurns(history);
  state.historyScrollTop = top;
}, {passive: true});

// A first-turn fork has no saved transcript until its first message.
export function openBranch(thread) {
  resetActiveThreadSync();
  // 分支、编辑和重试都从原会话当前的选择开始，之后各自保存。
  saveThreadModel(thread.id);
  prepareThread(addStartedThread({...thread, canAcceptDirectInput: true}));
  rememberActiveThread(thread.id);
  renderHeader();
  renderThreads();
  if (thread.turns?.length) paintReadHistory(thread, $('#conversation'));
  scrollOpenedThreadToBottom();
  scheduleActiveThreadSync();
}

async function openThread(id, fallbackSummary = null, {scrollToEnd = true, sidebarRow, metadata} = {}) {
  setMobileSidebarOpen(false);
  const listedSummary = state.threads.find(x => x.id === id), summary = listedSummary || fallbackSummary;
  const openingName = summary?.name;
  const deferred = Boolean(fallbackSummary && !listedSummary), provisional = Boolean(!deferred && summary);
  const root = $('#conversation');
  if (deferred) finishConversationRead();
  else resetActiveThreadSync();
  conversationRead = new AbortController();
  const {signal} = conversationRead;
  const fromSidebar = provisional && sidebarRow?.isConnected;
  if (fromSidebar && scrollToEnd) {
    // 摘要失败时继续使用完整记录，不让预览阻塞加载。
    void showOpeningMessages(id, root, signal).catch(() => {});
  }
  const opening = readOpeningPage(id, signal, metadata);
  if (!deferred) {
    rememberActiveThread(id);
    if (provisional) {
      const removeHistoryRow = state.active?.openedFromHistory;
      prepareThread(summary);
      renderHeader();
      if (fromSidebar && !removeHistoryRow) selectSidebarThread(sidebarRow);
      else renderThreads();
    }
    else {
      beginComposerDraft();
      setActiveTurnId('')
    }
  }
  beginPending(root, () => {
    // This timer may add a hint, never erase live messages, optimistic input or approvals.
    if (!provisional || root.childElementCount) {
      $('#threadReadHint').hidden = false;
      return
    }
    root.append(conversationNotice('正在加载对话…', 'pending'));
  });
  try {
    const result = await opening;
    if (signal.aborted) return false;
    const latest = state.threads.find(item => item.id === id);
    const thread = withSidebarProject({...(latest ?? summary), ...result.thread});
    if (summary && latest && latest.name !== openingName) thread.name = latest.name;
    if (deferred && !summary.sideTask) thread.openedFromHistory = true;
    if (latest && latest !== listedSummary) {
      thread.sidebarProject = latest.sidebarProject;
      thread.projectId = latest.projectId;
    }
    const preview = fromSidebar && root.querySelector(':scope > [data-notice=preview]');
    const restore = previewAnchor(root, preview);
    if (preview) preview.remove();
    resetActiveThreadSync();
    if (!provisional) prepareThread(thread);
    state.active = thread;
    if (!provisional) rememberActiveThread(thread.id);
    renderHeader();
    if (!fromSidebar) renderThreads();
    paintReadHistory(thread, root);
    for (const request of pendingApprovals.values()) onServerRequest(request);
    addHistoryControl(id, result.nextCursor);
    if (!preview) revealScene(root);
    if (restore) restore();
    else if (scrollToEnd) scrollOpenedThreadToBottom();
    scheduleActiveThreadSync(0, fromSidebar ? thread.turns?.at(-1) : undefined);
    void subscribeToLoadedThread(thread);
    return true;
  } catch (e) {
    if (signal.aborted) return false;
    if (deferred) {
      toast(e?.message || '无法加载会话');
      return false
    }
    if (!summary || state.active?.id !== id) {
      if (!state.active) {
        rememberActiveThread(null);
        restoreComposerDraft();
        showEmpty();
      }
      return false
    }
    if (root.querySelector('[data-notice=preview]')) toast('已显示问答，完整记录加载失败，请重新打开会话。');
    else if (root.querySelector('.turn')) toast('无法加载历史记录。可以发送消息重新开始。');
    else root.replaceChildren(conversationNotice('无法加载历史记录。可以发送消息重新开始。', 'error'));
    return false;
  } finally {
    if (!signal.aborted) finishConversationRead();
  }
}

export {
  clearHistoryControls,
  finishConversationRead,
  nearConversationBottom,
  openThread,
  resumeFollowingBeforeUpdate,
  stopHistoryAnchor,
  subscribeToLoadedThread
};
