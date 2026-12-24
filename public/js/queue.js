import { $, hasComposerInput, state, toast } from "./context.js";
import { rpc } from "./bridge.js";
import { closeComposerAutocomplete, renderContextTray } from "./composer.js";
import { appendWithdrawnDraft } from "./drafts.js";
import { activeTurnId, resizePrompt } from "./sync.js";

// 按队列编号保留发送前的原稿，避免撤回时把快捷命令、引用标签还原成展开后的文本。
const queuedDrafts = new Map();

export async function enqueueDraft(turn, expectedTurnId, submitted) {
  const {threadId} = turn;
  const queue = await rpc('host/queue', {threadId, action:'add', expectedTurnId, turn});
  const id = queue.items.at(-1)?.id;
  if (id && submitted) queuedDrafts.set(id, {threadId, submitted});
}

export function discardSentDrafts() {
  for (const [id, {threadId}] of queuedDrafts) {
    if (!state.queues.get(threadId)?.items.some(item => item.id === id)) queuedDrafts.delete(id);
  }
}

async function withdraw(threadId, id) {
  // 原稿在手时也要等服务器确认。没有原稿时用新操作，旧服务会拒绝，避免只剩 160 字摘要。
  const submitted = queuedDrafts.get(id)?.submitted;
  const {withdrawn} = await rpc('host/queue', {threadId, id, action:submitted ? 'cancel' : 'withdraw'});
  if (!appendWithdrawnDraft(threadId, submitted, withdrawn)) return;
  closeComposerAutocomplete();
  renderContextTray();
  resizePrompt();
  const field = $('#prompt');
  field.focus({preventScroll:true});
  field.setSelectionRange(field.value.length, field.value.length);
  field.scrollTop = field.scrollHeight;
}

export function currentQueue() {
  return state.queues.get(state.active?.id);
}

export function compactBlockReason() {
  if (!state.active?.id) return '请先打开已有会话，或发送第一条消息';
  if (!state.connected) return '正在连接 Codex，请稍后再试';
  const queue = currentQueue();
  if (queue?.compacting) return '正在压缩上下文，请等待完成';
  if (state.requestCards.size) return '请先处理会话中的待确认事项';
  if (activeTurnId() || queue?.sending) return '请等待当前任务结束';
  if (queue?.items.length) return '请先完成或撤回排队中的消息';
  return '';
}

export function syncCompactHint() {
  const option = $('#composerAutocomplete [data-autocomplete-id="compact"]');
  const button = $('#usageDialog[open] #compactContext');
  if (!option && !button) return;
  const reason = compactBlockReason();
  if (option) {
    option.setAttribute('aria-disabled', String(Boolean(reason)));
    const description = option.querySelector('.autocomplete-description');
    description.dataset.defaultText ??= description.textContent;
    description.textContent = reason || description.dataset.defaultText;
  }
  if (button) {
    button.disabled = Boolean(reason);
    const hint = $('#compactContextHint');
    if (hint.textContent !== reason) hint.textContent = reason;
  }
}

function control(label, action, id) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  const threadId = state.active.id;
  button.onclick = async () => {
    button.disabled = true;
    try {
      if (action === 'withdraw') await withdraw(threadId, id);
      else await rpc('host/queue', {threadId, action, id, expectedTurnId:activeTurnId()});
    } catch (error) {
      toast(error.message === '未知队列操作' ? '消息仍在排队。请从发送页面撤回，或等服务更新后再试。' : error.message);
    }
    finally { button.disabled = false }
  };
  return button;
}

export function renderQueue() {
  syncCompactHint();
  const panel = $('#queuePanel');
  const queue = currentQueue();
  const count = queue?.items.length || 0;
  const running = Boolean(activeTurnId());
  const typing = hasComposerInput();
  const insert = $('#insertNow');
  insert.hidden = !running || !typing || state.planMode || !!queue?.compacting;
  $('#exitPlan').hidden = !state.planMode;
  $('#pendingAction').textContent = queue?.compacting ? '正在压缩上下文…' :
    typing && (running || count) ? '发送后排队' : '';
  $('#taskState').hidden = !state.planMode && !$('#pendingAction').textContent;
  panel.hidden = !count;
  panel.replaceChildren();
  if (!count) return;
  const head = document.createElement('div');
  const caption = document.createElement('strong');
  caption.textContent = count + ' 条待发送' + (queue.paused ? ' · ' + queue.paused : '');
  head.append(caption, queue.paused ? control('继续', 'resume') : control('暂停', 'pause'));
  panel.append(head);
  for (const [index, item] of queue.items.entries()) {
    const row = document.createElement('div');
    const text = document.createElement('span');
    // 队列摘要可能截断文件路径，不把残缺的地址展示在正文里。
    const summary = item.text?.replace(/(?:^|\n)附件路径："[\s\S]*$/, '').trim() || '附件';
    text.textContent = (index + 1) + '. ' + (item.plan ? '计划 · ' : '') + summary;
    text.title = summary;
    row.append(text);
    if (item.id === queue.sending) row.append('发送中…');
    else {
      if (running && !item.plan && !queue.compacting) row.append(control('立即插入', 'insert', item.id));
      row.append(control('撤回', 'withdraw', item.id));
    }
    panel.append(row);
  }
}
