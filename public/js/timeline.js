import { historyActions } from "./versions.js";
import { createUserMessage } from "./user-message.js";
import { showReplyVideos } from "./videos.js";
import { showReplyImages, syncGeneratedImages } from "./reply-media.js";
import { readUserInput, showMessageAttachments, userInputSummary } from "./attachments.js";
import { codexIcon } from "../codex-icons.js";
import { summarizeActivity } from "../codex-surfaces.js";
import { agentMessageText, questionReplies, renderAssistantMarkdown, renderFileMarkdown, renderItemImages } from "../rendering.js";
import { showPlanAnswers, showQuestionRecord, showQuestionReplies } from "./questions.js";
import {
  activityItemId,
  activityOutput,
  addActivity,
  createActivityGroup,
  ensureActivity,
  joinActivityText,
  updateActivitySummary
} from "./activity.js";
import { $, escapeHtml, scrollBottom, state } from "./context.js";
import { openThread } from "./history.js";
import { syncTurnReviewFromItems } from "./review.js";

function ensureTurnTimeline(turnId, root = $('#conversation')) {
  let turn = state.turns.get(turnId);
  if (turn?.isConnected) return turn;
  turn = document.createElement('article');
  turn.className = 'turn assistant-turn native-turn-timeline';
  turn.dataset.turnId = turnId;
  turn.innerHTML = '<div class="assistant-body"><div class="turn-event-stream"></div></div><div class="worked-for-divider" data-worked-for-divider hidden><span>处理过程</span><div></div></div><div class="turn-final-slot"></div>';
  root.append(turn);
  state.turns.set(turnId, turn);
  state.dividers.set(turnId, turn.querySelector('[data-worked-for-divider]'));
  return turn
}

function formatWorkedDuration(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs < 1000) return null;
  const seconds = Math.max(1, Math.round(durationMs/1000));
  if (seconds < 60) return`${seconds} 秒`;
  const minutes = Math.floor(seconds/60), rest = seconds%60;
  return rest ? `${minutes} 分钟 ${rest} 秒`: `${minutes} 分钟`
}

function turnDurationMs(turn = {}) {
  if (Number.isFinite(turn.durationMs)) return turn.durationMs;
  if (Number.isFinite(turn.startedAt) && Number.isFinite(turn.completedAt)) return Math.max(0, (turn.completedAt-turn.startedAt)*1000);
  if (Number.isFinite(turn.startedAtMs) && Number.isFinite(turn.completedAtMs)) return Math.max(0, turn.completedAtMs-turn.startedAtMs);
  return undefined
}

function syncWorkedForDivider(turnId, durationMs) {
  const turn = state.turns.get(turnId), divider = state.dividers.get(turnId);
  if (!turn || !divider) return;
  if (Number.isFinite(durationMs)) turn.dataset.durationMs = String(durationMs);
  const hasActivity = Boolean(turn.querySelector('[data-agent-activity-group]')), hasFinal = Boolean(turn.querySelector('[data-local-conversation-final-assistant]'));
  divider.hidden = !(hasActivity && hasFinal);
  const duration = formatWorkedDuration(Number(turn.dataset.durationMs));
  divider.querySelector('span').textContent = duration ? `用时 ${duration}`: '处理过程'
}

function orderChildren(parent, nodes, paired = false) {
  let cursor = parent.firstElementChild;
  for (const node of nodes) {
    while (cursor && !nodes.has(cursor)) cursor = cursor.nextElementSibling;
    if (cursor === node) cursor = cursor.nextElementSibling;
    else if (cursor) cursor.before(...(paired ? [node, node.nextElementSibling] : [node]));
  }
}

function reconcileTurnStream(turnId, stream, events, changed) {
  const blocks = new Set(), groups = new Map();
  let previous, group;
  for (const el of events) {
    if (el.parentElement === stream) {
      blocks.add(el);
      previous = null;
      continue;
    }
    const source = el.closest('[data-agent-activity-group]');
    if (!source || source.parentElement !== stream) continue;
    if (source !== previous) {
      group = blocks.has(source) ? createActivityGroup(stream, el.dataset.itemId) : source;
      blocks.add(group);
      groups.set(group, new Set());
      previous = source;
    }
    if (group !== source) {
      group.querySelector('.activity-items').append(el, el.nextElementSibling);
      changed.add(source);
      changed.add(group);
    }
    groups.get(group).add(el);
  }
  for (const [activity, rows] of groups) orderChildren(activity.querySelector('.activity-items'), rows, true);
  orderChildren(stream, blocks);
  if (stream.lastElementChild?.matches('[data-agent-activity-group]')) state.activities.set(turnId, stream.lastElementChild);
}

function clearTurnPlaceholder(root) {
  root.querySelector('#emptyState')?.remove();
  root.querySelector(':scope > [data-notice]')?.remove();
}

function renderTurn(turn, root = $('#conversation'), preserveItems = null, previousTurn) {
  if (turn.items?.length) clearTurnPlaceholder(root);
  const stream = state.turns.get(turn.id)?.querySelector('.turn-event-stream');
  const events = stream ? new Set() : null;
  const changed = new Set();
  let hasFileChanges = false;
  for (const [index, item] of (turn.items || []).entries()) {
    if (preserveItems?.has(item.id)) continue;
    if (item.type === 'fileChange') hasFileChanges = true;
    const steering = index > 0 || String(item.legacyId ?? item.id).startsWith('host-user-');
    const el = upsertItem(item, turn.id, root, changed, steering);
    if (el) events?.add(el);
  }
  if (hasFileChanges) syncTurnReviewFromItems(turn.id);
  showQuestionReplies(turn.items || [], previousTurn?.items);
  showPlanAnswers(turn.id);
  if (stream && !preserveItems) reconcileTurnStream(turn.id, stream, events, changed);
  // 一整轮排好顺序后再统计每组，避免每插入一条命令就重算整组。
  for (const group of changed) updateActivitySummary(group);
  syncWorkedForDivider(turn.id, turnDurationMs(turn));
}

// 首屏只显示问答，不写入实时消息表，避免把预览误认为更新中的消息。
export function renderOpeningMessages(turns) {
  const preview = document.createElement('div');
  preview.dataset.notice = 'preview';
  const replies = questionReplies(turns.flatMap(turn => turn.items || []));
  const answered = new Set(replies.map(pair => pair.question.id));
  const answers = new Map(replies.map(pair => [pair.reply.id, pair]));
  for (const turn of turns) {
    for (const item of turn.items || []) {
      if (answered.has(item.id)) continue;
      const node = document.createElement('article');
      if (item.type === 'userMessage') {
        node.className = 'turn user-turn';
        node.dataset.userTurnId = turn.id;
        node.append(createUserMessage(userInputSummary(item.content)));
        const pair = answers.get(item.id);
        if (pair) showQuestionRecord(node, pair.question.questions, pair.values);
      } else if (item.type === 'agentMessage') {
        if (item.questions?.length) {
          node.className = 'turn assistant-response';
          showQuestionRecord(node, item.questions);
        } else {
          const text = agentMessageText(item);
          if (!text) continue;
          node.className = 'turn assistant-response message-text';
          node.innerHTML = renderFileMarkdown(text);
        }
      } else continue;
      node.dataset.previewId = item.id;
      preview.append(node);
    }
  }
  return preview;
}

function claimOptimisticUser(item, root, text) {
  if (String(item.id).startsWith('local-')) return null;
  const candidates = [...root.querySelectorAll('.user-turn[data-optimistic-user="true"]')];
  const el = candidates.find(node => node.querySelector('.user-message')?.textContent === text);
  if (!el) return null;
  for (const[id, node]of state.items) if (node === el) state.items.delete(id);
  delete el.dataset.optimisticUser;
  state.items.set(item.id, el);
  return el
}

function placeUserMessage(el, turnId, root, steering) {
  const timeline = state.turns.get(turnId);
  const inStream = steering ?? Boolean(root.querySelector(`.user-turn[data-user-turn-id="${CSS.escape(turnId)}"]`)
  || timeline?.querySelector('.turn-event-stream > *, .turn-final-slot > *'));
  el.dataset.userTurnId = turnId;
  if (inStream) {
    ensureTurnTimeline(turnId, root).querySelector('.turn-event-stream').append(el);
  } else if (timeline?.isConnected) {
    root.insertBefore(el, timeline);
  } else {
    root.append(el);
  }
}

function agentMessageIdFamily(id) {
  const value = String(id || '');
  return /^item[-_]/.test(value) ? 'app' : /^(?:msg_|host-message-)/.test(value) ? 'rollout' : ''
}

function claimEquivalentAgentMessage(item, turnId) {
  const family = agentMessageIdFamily(item.id);
  if (!family) return null;
  const text = agentMessageText(item, ''), commentary = item.phase === 'commentary';
  for (const[id, node]of state.items) {
    if (agentMessageIdFamily(id) === family || node.closest('[data-turn-id]')?.dataset.turnId !== turnId) continue;
    const body = node.querySelector('.message-text'), existingCommentary = node.dataset.localConversationCommentary !== undefined;
    if (existingCommentary === commentary && body?.dataset.raw === text) {
      state.items.set(item.id, node);
      return node
    }
  }
  return null
}

function placeAgentMessage(el, item, timeline) {
  // 提问有时也标为 final_answer，始终留在提问当时的位置。
  const commentary = item.phase === 'commentary' || item.questions?.length || el.querySelector('.question-record');
  const slot = timeline.querySelector(commentary ? '.turn-event-stream' : '.turn-final-slot');
  el.className = commentary ? 'assistant-response assistant-commentary' : 'assistant-response';
  if (commentary) {
    delete el.dataset.localConversationFinalAssistant;
    el.dataset.localConversationCommentary = ''
  } else {
    delete el.dataset.localConversationCommentary;
    el.dataset.localConversationFinalAssistant = ''
  }
  if (el.parentElement !== slot) slot.append(el)
}

function imageCwd(item = {}) {
  return item.cwd || state.active?.cwd || state.config.defaultCwd || '.'
}

function sideTaskStatus(item, threadId) {
  const agent = item.agentsStates?.[threadId];
  if (agent?.status) return agent.status;
  if (item.type === 'subAgentActivity') return item.kind === 'interrupted' ? 'interrupted' : 'running';
  return item.status === 'failed' ? 'errored' : item.status === 'completed' ? 'completed' : 'running'
}

function updateSideTasks(item) {
  if (item.type === 'collabAgentToolCall') {
    for (const threadId of item.receiverThreadIds || []) {
      const previous = state.sideTasks.get(threadId) || {};
      state.sideTasks.set(threadId, {
        ...previous,
        threadId,
        prompt: item.prompt || previous.prompt || '',
        model: item.model || previous.model || '',
        reasoningEffort: item.reasoningEffort || previous.reasoningEffort || '',
        status: sideTaskStatus(item, threadId),
        message: item.agentsStates?.[threadId]?.message || previous.message || ''
      })
    }
  } else if (item.type === 'subAgentActivity') {
    const previous = state.sideTasks.get(item.agentThreadId) || {};
    state.sideTasks.set(item.agentThreadId, {
      ...previous,
      threadId: item.agentThreadId,
      agentPath: item.agentPath || previous.agentPath || '',
      status: sideTaskStatus(item, item.agentThreadId)
    })
  }
  renderSideTasks()
}

function renderSideTasks() {
  const list = $('#sideTaskList');
  if (!list) return;
  list.innerHTML = '';
  for (const task of state.sideTasks.values()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'side-task-card';
    button.dataset.threadId = task.threadId;
    const status = task.status || 'running';
    const statusLabel = {
      running:'运行中', inProgress:'运行中', completed:'已完成', interrupted:'已中断',
      errored:'出错', failed:'失败', shutdown:'已关闭', pendingInit:'等待启动', notFound:'未找到'
    }[status] || status;
    button.innerHTML = `${codexIcon('messageSquare')}<span class="side-task-copy"><strong>${escapeHtml(task.agentPath || task.model || '子任务')}</strong><small>${escapeHtml(task.message || task.prompt || task.threadId)}</small></span><span class="side-task-status ${escapeHtml(status)}">${escapeHtml(statusLabel)}</span>`;
    button.onclick = async() => {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      await openThread(task.threadId, {
        id: task.threadId,
        name: task.agentPath || task.model || '子任务',
        preview: task.prompt || task.message || '',
        cwd: state.active?.cwd || state.config.defaultCwd,
        source: 'local',
        sideTask: true
      });
      if (button.isConnected) {
        button.disabled = false;
        button.removeAttribute('aria-busy')
      }
    };
    list.append(button)
  }
  if (!state.sideTasks.size) list.innerHTML = '<div class="side-task-empty">此对话启动的子任务会显示在这里。</div>';
}

function upsertItem(item, turnId, root = $('#conversation'), changed = null, steering) {
  const live = !changed;
  if (item.type === 'reasoning') {
    const previous = state.activityItems.get(turnId)?.get(String(item.id));
    item = {
      ...item,
      summary: joinActivityText(item.summary).trim() ? item.summary : previous?.summary,
      content: joinActivityText(item.content).trim() ? item.content : previous?.content,
    };
    if (!summarizeActivity(item).active && !activityOutput(item)) {
      const group = state.turns.get(turnId)?.querySelector(`[data-item-id="${CSS.escape(String(item.id))}"]`)?.closest('[data-agent-activity-group]');
      group?.remove();
      state.activityItems.get(turnId)?.delete(String(item.id));
      syncWorkedForDivider(turnId);
      return;
    }
  }
  if (live) clearTurnPlaceholder(root);
  let el = state.items.get(item.id), row;
  const user = item.type === 'userMessage' ? readUserInput(item.content) : null;
  if (item.type === 'userMessage' && item.legacyId) {
    const legacy = state.items.get(item.legacyId);
    if (legacy?.dataset.userTurnId === turnId) {
      if (el && el !== legacy) el.remove();
      state.items.delete(item.legacyId);
      state.items.set(item.id, legacy);
      el = legacy;
    }
  }
  if (!el && item.type === 'userMessage') {
    el = claimOptimisticUser(item, root, user.text);
    if (el) el.dataset.userTurnId = turnId;
  }
  if (!el && item.type === 'agentMessage') el = claimEquivalentAgentMessage(item, turnId);
  if (!el) {
    if (item.type === 'userMessage') {
      el = document.createElement('article');
      el.className = 'turn user-turn';
      if (String(item.id).startsWith('local-')) el.dataset.optimisticUser = 'true';
      el.append(createUserMessage());
      placeUserMessage(el, turnId, root, steering)
    }
    else if (item.type === 'agentMessage') {
      const timeline = ensureTurnTimeline(turnId, root);
      el = document.createElement('div');
      el.innerHTML = '<div class="message-text"></div>';
      placeAgentMessage(el, item, timeline)
    }
    else if (item.type === 'imageGeneration') {
      const timeline = ensureTurnTimeline(turnId, root);
      el = document.createElement('div');
      el.className = 'assistant-generated-image';
      timeline.querySelector('.turn-event-stream').append(el)
    }
    else if ([
      'commandExecution',
      'fileChange',
      'mcpToolCall',
      'dynamicToolCall',
      'collabAgentToolCall',
      'subAgentActivity',
      'webSearch',
      'reasoning',
      'plan',
      'imageView'
    ].includes(item.type)) {
      const id = activityItemId(item);
      el = ensureActivity(turnId, root, id, item.type === 'imageView' || item.type === 'reasoning');
      row = addActivity(item, el, id);
      if (live) updateActivitySummary(el);
      else changed.add(el);
    }
    else return;
    if (item.type === 'userMessage' || item.type === 'agentMessage' || item.type === 'imageGeneration') state.items.set(item.id, el);
  }
  if (item.type === 'userMessage') {
    if (steering !== undefined && steering !== (el.parentElement !== root)) placeUserMessage(el, turnId, root, steering);
    const message = el.querySelector('.user-message');
    message.textContent = user.text;
    showMessageAttachments(message, user);
    if (turnId && turnId !== 'optimistic' && el.parentElement === root) historyActions(el, turnId, user);
  }
  if (item.type === 'agentMessage') {
    const timeline = ensureTurnTimeline(turnId, root), body = el.querySelector('.message-text'), text = agentMessageText(item, body.dataset.raw ?? ''), cwd = imageCwd(item);
    placeAgentMessage(el, item, timeline);
    body.dataset.raw = text;
    delete body.__mdState;
    if (item.questions?.length) showQuestionRecord(el, item.questions);
    else {
      const threadId = state.active?.id;
      body.innerHTML = renderAssistantMarkdown(text, {cwd, threadId}) +
        renderItemImages(item, {cwd, threadId, className:'message-image-grid structured-message-images'});
      if (item.status !== 'inProgress') {
        showReplyImages(body, text, cwd, threadId);
        syncGeneratedImages(timeline);
        void showReplyVideos(body, text, cwd);
      }
    }
    if (live) syncWorkedForDivider(turnId)
  }
  if (item.type === 'imageGeneration') {
    const html = renderItemImages(item, {cwd:imageCwd(item), threadId:state.active?.id, className:'generated-image-grid'});
    const pending = item.status === 'inProgress';
    const label = pending ? '正在生成图片' : item.status === 'failed' ? '图片生成失败' : '暂无可显示的生成图';
    el.innerHTML = html || `<div class="generated-image-pending ${pending ? 'loading-shimmer' : ''}">${label}</div>`;
    syncGeneratedImages(state.turns.get(turnId));
  }
  if (item.type === 'fileChange') {
    for (const ch of item.changes || []) {
      const path = ch.path || ch.filePath || '已更改的文件';
      state.changes.set(path, ch)
    }
    if (live) syncTurnReviewFromItems(turnId);
  }
  if (item.type === 'collabAgentToolCall' || item.type === 'subAgentActivity') updateSideTasks(item)
  if (live) scrollBottom();
  return row || el;
}

export {
  ensureTurnTimeline,
  imageCwd,
  renderSideTasks,
  renderTurn,
  syncWorkedForDivider,
  turnDurationMs,
  upsertItem
};
