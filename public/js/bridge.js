import { renderQueue, syncCompactHint } from "./queue.js";
import { createBridgeError } from "../bridge-errors.js";
import { filterAppModels } from "../ui-core.js";
import { beginPending, endPending } from "../ui-motion.js";
import { $, state, toast } from "./context.js";
import { onNotification, onServerRequest, setApprovalWaiting } from "./events.js";
import { openThread } from "./history.js";
import { loadPermissionProfiles, renderModels, syncModelLabel } from "./models.js";
import { loadAccount } from "./settings.js";
import {
  applyThreadSummaries,
  scheduleActiveThreadSync,
  scheduleThreadListRefresh,
  syncTurnWorkingIndicator
} from "./sync.js";
import { ACTIVE_THREAD_STORAGE_KEY, renderThreads } from "./threads.js";

async function postBridge(path, payload) {
  const response = await fetch(path, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify(payload),
    cache: 'no-store',
  });
  const data = await response.json();
  if (!response.ok || data.type === 'rpc/error') throw createBridgeError(data.error, data.code);
  return data;
}

function connect() {
  const events = new EventSource('/api/events');
  state.events = events;
  events.onmessage = event => handle(JSON.parse(event.data));
  events.onerror = () => {
    state.connected = false;
    setStatus('connecting', '正在连接 Codex');
    syncTurnWorkingIndicator();
    // Network errors retry automatically. A rejected HTTP response closes the stream.
    if (events.readyState === EventSource.CLOSED) {
      setTimeout(() => {
        fetch('/api/auth/status', {cache: 'no-store'}).then(response => response.json())
        .then(status => status.authenticated ? connect() : location.reload())
        .catch (connect);
      }, 2500);
    }
  };
}

async function rpc(method, params = {}) {
  const reply = await postBridge('/api/rpc', {id: state.rpcId++, method, params});
  if (reply.type !== 'rpc/result') throw createBridgeError('请求 Codex 失败');
  return reply.result;
}

function respondToCodex(requestId, result, error) {
  return postBridge('/api/codex/respond', {requestId, result, error});
}

const pendingApprovals = new Map();

function reconcileApprovals(requests) {
  pendingApprovals.clear();
  for (const req of requests) pendingApprovals.set(req.id, req);
  for (const [id, entry] of state.requestCards) {
    if (pendingApprovals.has(id)) continue;
    entry.card.remove();
    setApprovalWaiting(entry.group, entry.itemId, false);
    state.requestCards.delete(id);
  }
  for (const req of requests) onServerRequest(req);
}

function handle(message) {
  if (message.type === 'host/queues') {
    state.queues = new Map(message.queues.map(row => [row.threadId, row]));
    renderQueue();
    return;
  }
  if (message.type === 'host/queue') {
    const queue = message.queue;
    if (queue.items.length || queue.compacting) state.queues.set(queue.threadId, queue);
    else state.queues.delete(queue.threadId);
    if (queue.threadId === state.active?.id) renderQueue();
    return;
  }
  if (message.type === 'host/library') {
    state.library = message;
    renderThreads();
    document.dispatchEvent(new Event('librarychange'));
    return;
  }
  if (message.type === 'bridge/status') {
    if (message.status === 'disconnected') reconcileApprovals([]);
    if (message.status === 'connected') {
      const shouldLoad = !state.connected;
      state.connected = true;
      setStatus('connected', 'Codex 已连接');
      if (shouldLoad) {
        syncTurnWorkingIndicator();
        loadInitial();
        scheduleActiveThreadSync(0)
      }
    }
    else {
      state.connected = false;
      setStatus('connecting', '正在连接 Codex');
      syncTurnWorkingIndicator()
    }
    return;
  }
  if (message.type === 'bridge/approvals') reconcileApprovals(message.requests);
  if (message.type === 'codex/notification') onNotification(message.payload.method, message.payload.params || {});
  if (message.type === 'codex/request') onServerRequest(message.payload);
}

function setStatus(kind, text) {
  syncCompactHint();
  const hint = $('#bridgeStatus');
  if (kind === 'connecting') {
    if (hint.getAttribute('aria-busy') !== 'true') beginPending(hint);
  } else endPending(hint);
  hint.textContent = kind === 'connected' ? '' : text || kind;
  $('#statusDot').className = 'status-dot'+(kind === 'connected' ? ' connected' : kind === 'error' ? ' error' : '');
  $('#statusText').textContent = text || kind;
}

async function loadInitial(refreshAccount = false) {
  loadAccount(refreshAccount);
  const remembered = localStorage.getItem(ACTIVE_THREAD_STORAGE_KEY);
  const restore = !state.active && remembered ? openThread(remembered) : null;
  const list = $('#threadList'), modelButton = $('#modelButton');
  const finishList = beginPending(list), finishModels = beginPending(modelButton);
  if (!state.models.length) $('#modelLabel').textContent = '正在加载模型…';
  try {
    await Promise.all([
      restore,
      rpc('thread/list', {limit: 50, sortKey: 'recency_at', sortDirection: 'desc'}).then(result => {
        applyThreadSummaries(result.data || []);
        scheduleThreadListRefresh();
      }).catch (error => {
        const placeholder = list.querySelector('.startup-pending');
        if (placeholder) {
          placeholder.classList.remove('startup-pending');
          placeholder.textContent = '无法加载对话列表'
        }
        throw error;
      }).finally(finishList),
      rpc('model/list', {limit: 200}).then(result => {
        state.models = filterAppModels(result.data || []);
        renderModels();
      }).finally(() => {
        finishModels();
        if (!state.models.length) syncModelLabel()
      }),
      loadPermissionProfiles()
    ]);
  } catch (e) {
    toast(e.message);
  }
}

export { connect, loadInitial, pendingApprovals, respondToCodex, rpc, setStatus };
