import { codexIcon } from "../codex-icons.js";
import { buildApprovalModel, permissionRows } from "../codex-surfaces.js";
import { patchAssistantMarkdown } from "../rendering.js";
import { applyTerminalInteraction, ensureActivity, updateActivitySummary } from "./activity.js";
import { $, escapeHtml, scrollBottom, state, toast } from "./context.js";
import { pendingApprovals, respondToCodex } from "./bridge.js";
import { resumeFollowingBeforeUpdate, subscribeToLoadedThread } from "./history.js";
import { updateContextUsage } from "./models.js";
import { notifyTaskCompleted } from "./notifications.js";
import { openReviewPanel } from "./panels.js";
import { syncCompactHint } from "./queue.js";
import { questionForm, receiveQuestionItem, restoreQuestions, savePlanAnswer, showQuestionReplies } from "./questions.js";
import { diffForTurn, recordTurnReview } from "./review.js";
import { invalidateArchiveCount, loadAccount, scheduleAccountUsageRefresh } from "./settings.js";
import { activeTurnId, refreshThreadsSoon, scheduleActiveThreadSync, setActiveTurnId } from "./sync.js";
import {
  addStartedThread,
  renderThreads,
  shortPath,
  updateThreadName,
  updateSidebarThreadActivity
} from "./threads.js";
import { imageCwd, syncWorkedForDivider, turnDurationMs, upsertItem } from "./timeline.js";

function onNotification(method, p) {
  if (method === 'thread/archived' || method === 'thread/unarchived' || method === 'thread/deleted') invalidateArchiveCount();
  if (method === 'thread/archived' || method === 'thread/deleted') {
    const thread = state.threads.find(item => item.id === p.threadId);
    if (thread) delete thread.pendingListUntil;
    return refreshThreadsSoon({historyChanged: true});
  }
  if (method === 'thread/unarchived') return refreshThreadsSoon({historyChanged: true});
  if (method === 'serverRequest/resolved') pendingApprovals.delete(p.requestId);
  if (method === 'thread/status/changed' || method === 'turn/started' || method === 'turn/completed') updateSidebarThreadActivity(method, p);
  if (method === 'turn/completed') notifyTaskCompleted(p);
  if (p.threadId && p.threadId !== state.active?.id) {
    if (method === 'turn/completed') {
      refreshThreadsSoon();
      return;
    }
    if (method.startsWith('item/') || method.startsWith('turn/') || method === 'serverRequest/resolved') return;
  }
  resumeFollowingBeforeUpdate();
  if (method === 'serverRequest/resolved') {
    const request = state.requestCards.get(p.requestId);
    if (request) {
      state.requestCards.delete(p.requestId);
      request.card.remove();
      setApprovalWaiting(request.group, request.itemId, false);
    }
    return;
  }
  if (method === 'thread/compacted') {
    updateContextUsage(p.threadId, null);
    if (p.threadId === state.active?.id) {
      toast('上下文压缩完成');
      scheduleActiveThreadSync(0);
    }
    return;
  }
  if (method === 'account/updated') loadAccount(true);
  else if (method === 'account/rateLimits/updated' && (!p.rateLimits?.limitId || p.rateLimits.limitId === 'codex')) scheduleAccountUsageRefresh();
  else if (method === 'thread/started') {
    addStartedThread(p.thread);
    renderThreads()
  }
  else if (method === 'thread/name/updated') {
    updateThreadName(p.threadId, p.name || p.threadName)
  }
  else if (method === 'turn/started') {
    if (!p.threadId || p.threadId === state.active?.id) setActiveTurnId(p.turn?.id || '');
    scrollBottom();
    scheduleActiveThreadSync(0)
  }
  else if (method === 'item/started') upsertItem({...p.item, status: 'inProgress'}, p.turnId);
  else if (method === 'item/completed') {
    const status = ['failed', 'declined', 'interrupted', 'cancelled', 'canceled'].includes(p.item?.status) ? p.item.status : 'completed';
    upsertItem({...p.item, status}, p.turnId);
    if (p.item?.questions?.length || p.item?.type === 'userMessage') receiveQuestionItem(p.item, p.turnId);
  }
  else if (method === 'item/agentMessage/delta') {
    let el = state.items.get(p.itemId);
    if (!el) {
      upsertItem({id: p.itemId, type: 'agentMessage', text: ''}, p.turnId);
      el = state.items.get(p.itemId)
    }
    const body = el.querySelector('.message-text');
    body.dataset.raw = (body.dataset.raw || '')+p.delta;
    patchAssistantMarkdown(body, body.dataset.raw, imageCwd(), p.threadId || state.active?.id);
    scrollBottom()
  }
  else if (method === 'item/reasoning/summaryPartAdded') upsertReasoningDelta(p, null);
  else if (method === 'item/reasoning/summaryTextDelta') upsertReasoningDelta(p, 'summary');
  else if (method === 'item/reasoning/textDelta') upsertReasoningDelta(p, 'content');
  else if (method === 'item/commandExecution/outputDelta') {
    const turn = state.turns.get(p.turnId), row = turn?.querySelector(`[data-item-id="${CSS.escape(p.itemId)}"]`), item = state.activityItems.get(p.turnId)?.get(String(p.itemId));
    if (item) item.aggregatedOutput = (item.aggregatedOutput || '')+(p.delta || '');
    if (row) {
      const target = row.nextElementSibling.querySelector('.command-shell-output pre') || row.nextElementSibling;
      target.textContent = (target.classList.contains('empty') ? '' : target.textContent || '')+(p.delta || '');
      target.classList.remove('empty')
    }
  }
  else if (method === 'item/commandExecution/terminalInteraction') applyTerminalInteraction(p)
  else if (method === 'item/fileChange/outputDelta') {
    const itemId = String(p.itemId), current = state.activityItems.get(p.turnId)?.get(itemId), item = current?.type === 'fileChange' ? {...current, status: 'inProgress'} : {id: itemId, type: 'fileChange', status: 'inProgress', changes: []};
    item.aggregatedOutput = (item.aggregatedOutput || '')+(p.delta || '');
    upsertItem(item, p.turnId)
  }
  else if (method === 'item/fileChange/patchUpdated') {
    const itemId = String(p.itemId), current = state.activityItems.get(p.turnId)?.get(itemId), item = current?.type === 'fileChange' ? {...current, status: 'inProgress', changes: p.changes || []} : {id: itemId, type: 'fileChange', status: 'inProgress', changes: p.changes || []};
    upsertItem(item, p.turnId)
  }
  else if (method === 'turn/diff/updated') {
    if (p.threadId && state.active?.id && p.threadId !== state.active.id) return;
    recordTurnReview(p.turnId, p.diff || '', 'native')
  }
  else if (method === 'turn/completed') {
    if ((!p.threadId || p.threadId === state.active?.id) && (!p.turn?.id || activeTurnId() === p.turn.id)) setActiveTurnId('');
    if (p.turn?.items) for (const i of p.turn.items) upsertItem(i, p.turn.id);
    if (p.turn?.items) showQuestionReplies(p.turn.items);
    restoreQuestions(p.turn);
    if (p.turn?.id) syncWorkedForDivider(p.turn.id, turnDurationMs(p.turn));
    scheduleActiveThreadSync(0);
    refreshThreadsSoon()
  }
  else if (method === 'thread/tokenUsage/updated') {
    if (p.tokenUsage) updateContextUsage(p.threadId || state.active?.id, p.tokenUsage);
  }
  else if (method === 'thread/status/changed') {
    if (p.threadId === state.active?.id) {
      const wasUnloaded = state.active.status?.type === 'notLoaded';
      state.active.status = p.status;
      if (wasUnloaded) void subscribeToLoadedThread(state.active);
      scheduleActiveThreadSync(0);
    }
    refreshThreadsSoon();
  }
  else if (method === 'error') toast(p.error?.message || p.message || 'Codex 出错了');
}

function upsertReasoningDelta(p, field) {
  const itemId = String(p.itemId), items = state.activityItems.get(p.turnId), current = items?.get(itemId), item = current?.type === 'reasoning' ? {...current, status: 'inProgress'} : {id: itemId, type: 'reasoning', status: 'inProgress', summary: [], content: []};
  if (field) {
    const index = field === 'summary' ? (p.summaryIndex ?? 0) : (p.contentIndex ?? 0), parts = Array.isArray(item[field]) ? [...item[field]] : [];
    while (parts.length <= index) parts.push('');
    parts[index] = (parts[index] || '')+(p.delta || '');
    item[field] = parts
  }
  upsertItem(item, p.turnId);
  scrollBottom()
}

function setApprovalWaiting(group, itemId, waiting) {
  syncCompactHint();
  if (!group) return;
  const row = itemId ? group.querySelector(`[data-item-id="${CSS.escape(itemId)}"]`) : null, summary = group.querySelector('.activity-summary-copy');
  group.classList.toggle('waiting-approval', waiting);
  if (waiting) {
    summary.textContent = '正在等待审批';
    summary.classList.remove('loading-shimmer');
    if (row) {
      row.querySelector('.activity-name')?.classList.remove('loading-shimmer');
    }
  } else {
    if (row) {
      row.querySelector('.activity-name')?.classList.add('loading-shimmer');
    }
    updateActivitySummary(group)
  }
}

function approvalIcon(kind) {
  return kind === 'network' ? codexIcon('globe') : kind === 'patch' ? codexIcon('fileDiff') : kind === 'permission' ? codexIcon('shield') : codexIcon('terminal')
}

function approvalBody(model, p) {
  if (model.kind === 'exec' || model.kind === 'network') return `<div class="approval-command"><code>${escapeHtml(p.command || model.title)}</code></div>`;
  if (model.kind === 'patch') {
    const review = diffForTurn(p.turnId);
    return review?.hasChanges ? `<button type="button" class="approval-review-link">${codexIcon('fileDiff')}<span>审阅 ${review.fileCount} 个已更改文件</span><span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span></button>`: ''
  }
  return permissionRows(p.permissions).map(row => `<div class="permission-row"><span>${escapeHtml(row.label)}</span><code>${escapeHtml(shortPath(row.value))}</code></div>`).join('')
}

function renderApprovalActions(card, model, answer) {
  const actions = card.querySelector('.approval-actions');
  const main = actions.querySelector('.approval-actions-main');
  function actionButton(option, className) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = option.label;
    if (option.destructive) button.classList.add('destructive');
    button.onclick = () => answer(option.decision);
    return button;
  }
  if (model.leading) actions.prepend(actionButton(model.leading, 'approval-leading'));
  if (model.deny) main.append(actionButton(model.deny, 'approval-deny'));
  const split = document.createElement('div');
  split.className = 'approval-split';
  if (model.primary) {
    const primary = actionButton(model.primary, 'approval-primary');
    primary.autofocus = true;
    (model.options.length ? split : main).append(primary);
  }
  if (!model.options.length) return;

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'approval-menu-toggle';
  toggle.setAttribute('aria-label', '审批选项');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.innerHTML = codexIcon('chevronDown');
  const menu = document.createElement('div');
  menu.className = 'approval-menu';
  menu.hidden = true;
  for (const option of model.options) menu.append(actionButton(option, 'approval-scoped'));
  split.append(toggle, menu);
  main.append(split);
  function setOpen(open) {
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) menu.scrollIntoView({block: 'nearest'});
  }
  toggle.onclick = () => setOpen(menu.hidden);
  split.onkeydown = event => {
    if (menu.hidden || event.key !== 'Escape') return;
    event.preventDefault();
    setOpen(false);
    toggle.focus();
  };
}

async function onServerRequest(req) {
  if (![
    'item/tool/requestUserInput',
    'item/commandExecution/requestApproval',
    'item/fileChange/requestApproval',
    'item/permissions/requestApproval'
  ].includes(req.method)) return;
  pendingApprovals.set(req.id, req);
  const p = req.params || {};
  if (p.threadId && p.threadId !== state.active?.id) return;
  if (state.requestCards.get(req.id)?.card.isConnected) return;
  resumeFollowingBeforeUpdate();
  const group = ensureActivity(p.turnId || 'approval', $('#conversation'), p.itemId);
  if (req.method === 'item/tool/requestUserInput') {
    const questions = p.questions || [];
    const card = questionForm(questions, async values => {
      const answers = Object.fromEntries(questions.map(({id}, index) => [id, {answers: [values[index]]}]));
      await respondToCodex(req.id, {answers});
      savePlanAnswer(req, values);
      pendingApprovals.delete(req.id);
      state.requestCards.delete(req.id);
      setApprovalWaiting(group, p.itemId, false);
    });
    $('#questionDeck').prepend(card);
    state.requestCards.set(req.id, {card, group, itemId: p.itemId});
    setApprovalWaiting(group, p.itemId, true);
    scrollBottom();
    return;
  }
  const model = buildApprovalModel(req), card = document.createElement('section');
  card.className = 'approval-card';
  card.dataset.codexApprovalSurface = '';
  card.innerHTML = `<div class="approval-content"><div class="approval-identity">${approvalIcon(model.kind)}<span>${escapeHtml(model.identity)}</span></div><div class="approval-title">${escapeHtml(model.title)}</div>${model.subtitle ? `<div class="approval-subtitle">${escapeHtml(shortPath(model.subtitle))}</div>`: ''}${model.reason ? `<div class="approval-reason"><span>原因</span><p>${escapeHtml(model.reason)}</p></div>`: ''}</div><div class="approval-body">${approvalBody(model, p)}</div><div class="approval-actions"><div class="approval-actions-main"></div></div>`;
  const answer = async decision => {
    const buttons = card.querySelectorAll('button');
    buttons.forEach(button => button.disabled = true);
    try {
      await respondToCodex(req.id, model.kind === 'permission' ? decision : {decision});
      pendingApprovals.delete(req.id);
      state.requestCards.delete(req.id);
      setApprovalWaiting(group, p.itemId, false);
      card.remove();
    } catch (error) {
      buttons.forEach(button => button.disabled = false);
      toast(error.message);
    }
  };
  renderApprovalActions(card, model, answer);
  card.querySelector('.approval-review-link')?.addEventListener('click', () => openReviewPanel(diffForTurn(p.turnId)));
  group.after(card);
  state.requestCards.set(req.id, {card, group, itemId: p.itemId});
  setApprovalWaiting(group, p.itemId, true);
  scrollBottom()
}

export { onNotification, onServerRequest, setApprovalWaiting };
