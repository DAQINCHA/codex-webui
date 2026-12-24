import { codexIcon } from "../codex-icons.js";
import { questionAnswerText, questionReplies, renderQuestionSummary } from "../rendering.js";
import { $, state, toast } from "./context.js";
import { sendQuestionAnswer } from "./composer.js";
import { clearPendingBanner, notifyPending } from "./notifications.js";
import { refreshSidebarActivity } from "./threads.js";

// 暂停等待的计划提问和不中断任务的提问使用相同的控件，提交途径不同。
export function questionForm(questions, submit, showError = toast) {
  const form = document.createElement('form');
  form.className = 'question-card';
  const single = questions.length === 1;
  const send = document.createElement('button');
  send.type = 'submit';
  send.className = 'question-submit';
  send.setAttribute('aria-label', single ? '发送自定义回答' : '提交全部回答');
  if (single) send.innerHTML = codexIcon('arrowUp');
  else send.textContent = '提交全部回答';
  let sending = false;
  const fields = questions.map((question, index) => {
    const field = document.createElement('fieldset');
    const title = document.createElement('legend');
    title.textContent = (single ? '' : (index + 1) + '. ') + (question.title || question.question);
    field.append(title);
    const custom = document.createElement('div');
    custom.className = 'question-custom';
    const input = document.createElement('input');
    input.type = question.isSecret ? 'password' : 'text';
    input.autocomplete = 'off';
    input.placeholder = question.options?.length ? '自定义回答…' : '输入回答…';
    input.setAttribute('aria-label', input.placeholder);
    const choices = [];
    let selected = '';
    function select(value) {
      selected = value;
      for (const [button, label] of choices) button.setAttribute('aria-pressed', String(label === value));
      update();
    }
    for (const option of question.options || []) {
      const label = typeof option === 'string' ? option : option.label;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'question-option';
      button.setAttribute('aria-pressed', 'false');
      button.textContent = label;
      if (option.description) {
        const detail = document.createElement('small');
        detail.textContent = option.description;
        button.append(detail);
      }
      button.onclick = () => {
        input.value = '';
        select(label);
        if (single) form.requestSubmit();
      };
      choices.push([button, label]);
      field.append(button);
    }
    input.oninput = () => select('');
    input.onkeydown = event => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (single) form.requestSubmit();
      else fields[index + 1]?.input.focus();
    };
    custom.append(input);
    if (single) custom.append(send);
    field.append(custom);
    form.append(field);
    return {field, input, answer: () => selected || input.value.trim()};
  });
  if (!single) form.append(send);
  function update() {
    send.disabled = sending || !fields.length || fields.some(entry => !entry.answer());
  }
  update();
  form.onsubmit = async event => {
    event.preventDefault();
    if (sending || send.disabled) return;
    sending = true;
    update();
    form.setAttribute('aria-busy', 'true');
    for (const {field} of fields) field.disabled = true;
    try {
      await submit(fields.map(entry => entry.answer()));
      form.remove();
    } catch (error) {
      sending = false;
      form.removeAttribute('aria-busy');
      for (const {field} of fields) field.disabled = false;
      update();
      showError(error.message);
    }
  };
  return form;
}

// 切换会话会清空当前页面的卡片，未答问题随会话保留。任务结束后仍可回答。
const pendingQuestions = new Map();
const handled = new Set();
const questionKey = (threadId, id) => `question:${threadId}:${id}`;

export function hasPendingQuestions(threadId) {
  return pendingQuestions.has(threadId);
}

// 保留原消息节点给复制、搜索和消息刻度用。快照同步时不重建已展开的详情。
export function showQuestionRecord(node, questions, values) {
  let record = node.querySelector(':scope > .question-record');
  if (record && (!values || record.dataset.answered)) return;
  if (!record) {
    record = document.createElement('div');
    record.className = 'question-record';
    node.prepend(record);
  }
  if (values) record.dataset.answered = 'true';
  record.innerHTML = renderQuestionSummary(questions, values);
}

export function showQuestionReplies(items, previous) {
  for (const {question, reply, values} of questionReplies(items, previous)) {
    const original = state.items.get(question.id), message = state.items.get(reply.id);
    if (!original || !message) continue;
    showQuestionRecord(message, question.questions, values);
    original.dataset.replyId = reply.id;
    original.hidden = true;
    state.liveQuestions.delete(question.id);
    finishQuestion(state.active?.id, question.id);
  }
}

// 计划模式的回答通过工具提交，不会形成一条用户消息。只在当前浏览器留存非保密内容。
const planKey = threadId => 'codex-webui-plan-answers:' + threadId;

function planAnswers(threadId) {
  try {
    const entries = JSON.parse(localStorage.getItem(planKey(threadId)));
    if (Array.isArray(entries)) return entries;
  } catch {}
  return [];
}

export function showPlanAnswers(turnId, entries = planAnswers(state.active?.id)) {
  const stream = state.turns.get(turnId)?.querySelector('.turn-event-stream');
  if (!stream) return;
  for (const entry of entries) {
    if (entry.turnId !== turnId || stream.querySelector(`[data-plan-answer="${CSS.escape(entry.id)}"]`)) continue;
    const row = document.createElement('div');
    row.dataset.planAnswer = entry.id;
    showQuestionRecord(row, entry.questions, entry.values);
    stream.append(row);
  }
}

export function savePlanAnswer({id, params}, values) {
  const {threadId, turnId, itemId, questions} = params;
  if (!threadId || !turnId) return;
  const entries = planAnswers(threadId);
  entries.push({
    id:String(itemId ?? id), turnId,
    questions:questions.map(q => q.isSecret ? {title:q.title || q.question, isSecret:true} : q),
    values:values.map((value, index) => questions[index].isSecret ? null : value)
  });
  if (threadId === state.active?.id) showPlanAnswers(turnId, entries);
  try {
    localStorage.setItem(planKey(threadId), JSON.stringify(entries));
  } catch {
    toast('回答已提交，浏览器无法保存这条计划问答。');
  }
}

export function deletePlanAnswers(threadId) {
  try { localStorage.removeItem(planKey(threadId)) } catch {}
}

function finishQuestion(threadId, id) {
  const pending = pendingQuestions.get(threadId);
  if (!pending?.delete(id)) return;
  if (!pending.size) pendingQuestions.delete(threadId);
  const key = questionKey(threadId, id);
  handled.add(key);
  if (handled.size > 128) handled.delete(handled.values().next().value);
  clearPendingBanner(key);
  refreshSidebarActivity(threadId, 'waitingOnUserInput');
  if (threadId !== state.active?.id) return;
  const original = state.items.get(id);
  if (original && !original.dataset.replyId) original.hidden = false;
  $('#questionDeck').querySelector(`[data-question-id="${CSS.escape(id)}"]`)?.remove();
}

export function clearPendingQuestions(threadId, exceptTurnId) {
  for (const [id, entry] of pendingQuestions.get(threadId) || []) {
    if (!exceptTurnId || entry.turnId !== exceptTurnId) finishQuestion(threadId, id);
  }
}

export function receiveQuestionItem(item, turnId, threadId = state.active?.id, notify = true) {
  if (!threadId || !item) return;
  const active = threadId === state.active?.id;
  if (item.type === 'userMessage') {
    const submitting = active && $('#questionDeck').querySelector('[aria-busy="true"]');
    if (active) showQuestionReplies([item], [...state.liveQuestions.values()]);
    clearPendingQuestions(threadId, submitting ? turnId : undefined);
    if (active) {
      for (const id of state.liveQuestions.keys()) {
        if (handled.has(questionKey(threadId, id))) state.liveQuestions.delete(id);
      }
    }
    return;
  }
  if (item.type !== 'agentMessage' || !Array.isArray(item.questions) || !item.questions.length || !item.id) return;
  const key = questionKey(threadId, item.id);
  if (handled.has(key)) return;
  let pending = pendingQuestions.get(threadId);
  if (!pending) {
    pending = new Map();
    pendingQuestions.set(threadId, pending);
  }
  if (!pending.has(item.id)) {
    pending.set(item.id, {turnId, item});
    refreshSidebarActivity(threadId);
    if (notify) void notifyPending(threadId, 'waitingOnUserInput', key, () => pending.has(item.id));
  }
  if (!active) return;
  const deck = $('#questionDeck');
  if ([...deck.children].some(card => card.dataset.questionId === item.id)) return;
  const questions = item.questions;
  const card = questionForm(questions, async values => {
    await sendQuestionAnswer(threadId, turnId, questionAnswerText(questions, values));
    // 提交确认和用户消息可能先后到达。消息尚未出现时先在问题原位展示答案。
    const node = state.items.get(item.id);
    if (threadId === state.active?.id && node && !node.dataset.replyId) showQuestionRecord(node, questions, values);
    finishQuestion(threadId, item.id);
  });
  state.liveQuestions.set(item.id, item);
  card.dataset.questionId = item.id;
  card.dataset.turnId = turnId;
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'question-dismiss';
  dismiss.title = '暂不回答';
  dismiss.setAttribute('aria-label', dismiss.title);
  dismiss.innerHTML = codexIcon('x');
  dismiss.onclick = () => {
    state.liveQuestions.delete(item.id);
    finishQuestion(threadId, item.id);
  };
  card.prepend(dismiss);
  const original = state.items.get(item.id);
  if (original) original.hidden = true;
  deck.append(card);
}

// 只恢复最新一轮里最后一条用户消息之后的问题，翻看旧记录时不重新提问。
export function restoreQuestions(turn, threadId = state.active?.id, notify = turn?.status === 'inProgress') {
  const items = turn?.items || [];
  const lastUser = items.findLastIndex(item => item.type === 'userMessage');
  for (const [id, entry] of pendingQuestions.get(threadId) || []) {
    const index = items.findIndex(item => item.id === id);
    if (index >= 0 && index < lastUser) finishQuestion(threadId, id);
    // 刚切回会话时，历史记录里可能还没有实时推送里的问题和选项。
    else if (threadId === state.active?.id && entry.turnId === turn?.id) {
      receiveQuestionItem(entry.item, entry.turnId, threadId, false);
    }
  }
  for (const item of items.slice(lastUser + 1)) {
    if (item.questions?.length) receiveQuestionItem(item, turn.id, threadId, notify);
  }
}
