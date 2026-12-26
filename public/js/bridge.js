import { apiPath } from './access.js';
import { updateTeamWorkspaces } from './team-groups.js';
import { discardSentDrafts, renderQueue, syncCompactHint } from "./queue.js";
import { createBridgeError } from "../bridge-errors.js";
import { filterAppModels } from "../ui-core.js";
import { beginPending, endPending } from "../ui-motion.js";
import { $, state, toast } from "./context.js";
import { onNotification, onServerRequest, resolveServerRequest } from "./events.js";
import { loadPermissionProfiles, renderModels, syncModelLabel } from "./models.js";
import { loadAccount } from "./settings.js";
import {
  loadThreadSummaries,
  scheduleActiveThreadSync,
  scheduleThreadListRefresh,
  syncTurnWorkingIndicator
} from "./sync.js";
import { renderThreads, restoreLastThread } from "./threads.js";

async function postBridge(path, payload, signal) {
  const response = await fetch(apiPath(path), {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify(payload),
    cache: 'no-store',
    signal,
  });
  const data = await response.json();
  if (!response.ok || data.type === 'rpc/error') throw createBridgeError(data.error, data.code);
  return data;
}

function connect() {
  const events = new EventSource(apiPath('/api/events'));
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

async function rpc(method, params = {}, signal) {
  const reply = await postBridge('/api/rpc', {id: state.rpcId++, method, params}, signal);
  if (reply.type !== 'rpc/result') throw createBridgeError('请求 Codex 失败');
  return reply.result;
}

function respondToCodex(requestId, result, error) {
  return postBridge('/api/codex/respond', {requestId, result, error});
}

const pendingApprovals = new Map();

function reconcileApprovals(requests) {
  const current = new Set(requests.map(req => req.id));
  for (const id of pendingApprovals.keys()) {
    if (!current.has(id)) resolveServerRequest(id);
  }
  for (const req of requests) onServerRequest(req);
}

function handle(message) {
  if (message.type === 'host/workspaces') return updateTeamWorkspaces(message);
  if (message.type === 'host/signedOut') {
    state.events.close();
    state.connected = false;
    if (!message.disabled) return location.reload();
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    $('#app').inert = true;
    $('#teamNotice').textContent = '管理员已关闭团队访问。重新开放后请刷新页面。';
    $('#teamNotice').hidden = false;
    return;
  }
  if (message.type === 'host/queues') {
    state.queues = new Map(message.queues.map(row => [row.threadId, row]));
    discardSentDrafts();
    renderQueue();
    return;
  }
  if (message.type === 'host/queue') {
    const queue = message.queue;
    if (queue.items.length || queue.compacting) state.queues.set(queue.threadId, queue);
    else state.queues.delete(queue.threadId);
    discardSentDrafts();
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
    const version = message.cliVersion || '';
    $('#cliVersion').textContent = version;
    $('#cliVersionInfo').hidden = !version;
    $('.sidebar-product').title = version ? `Codex CLI ${version}` : '';
    const badge = $('#cliVersionBadge');
    badge.hidden = !version || !document.documentElement.classList.contains('mac-shell');
    badge.textContent = version ? `CLI ${version}` : '';
    badge.title = `复制 Codex CLI 版本号 ${version}`;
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
  const permissions = loadPermissionProfiles({refresh: true});
  const restore = restoreLastThread();
  const list = $('#threadList'), modelButton = $('#modelButton');
  const finishList = beginPending(list), finishModels = beginPending(modelButton);
  if (!state.models.length) $('#modelLabel').textContent = '正在加载模型…';
  try {
    await Promise.all([
      restore,
      loadThreadSummaries().then(() => {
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
      permissions
    ]);
  } catch (e) {
    toast(e.message);
  }
}

export { connect, loadInitial, pendingApprovals, respondToCodex, rpc, setStatus };
