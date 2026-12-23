import { codexIcon } from "../codex-icons.js";
import { $, state, toast } from "./context.js";
import { sendQuestionAnswer } from "./composer.js";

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

const handled = new Set();

function finishQuestion(card) {
  handled.add(card.dataset.questionId);
  if (handled.size > 128) handled.delete(handled.values().next().value);
  const original = state.items.get(card.dataset.questionId);
  if (original) original.hidden = false;
  card.remove();
}

export function receiveQuestionItem(item, turnId) {
  const deck = $('#questionDeck');
  if (item.type === 'userMessage') {
    for (const card of deck.querySelectorAll('[data-question-id]')) {
      if (card.dataset.turnId !== turnId || !deck.querySelector('[aria-busy="true"]')) finishQuestion(card);
    }
    return;
  }
  if (item.type !== 'agentMessage' || !Array.isArray(item.questions) || !item.questions.length || !item.id) return;
  const threadId = state.active?.id;
  if (!threadId || handled.has(item.id) || [...deck.children].some(card => card.dataset.questionId === item.id)) return;
  const questions = item.questions;
  const card = questionForm(questions, async values => {
    const text = values.length === 1 ? values[0] :
      values.map((value, index) => questions[index].title + '：' + value).join('\n');
    await sendQuestionAnswer(threadId, turnId, text);
    finishQuestion(card);
  });
  card.dataset.questionId = item.id;
  card.dataset.turnId = turnId;
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'question-dismiss';
  dismiss.title = '暂不回答';
  dismiss.setAttribute('aria-label', dismiss.title);
  dismiss.innerHTML = codexIcon('x');
  dismiss.onclick = () => finishQuestion(card);
  card.prepend(dismiss);
  const original = state.items.get(item.id);
  if (original) original.hidden = true;
  deck.append(card);
}

// 只恢复最新一轮里最后一条用户消息之后的问题，翻看旧记录时不重新提问。
export function restoreQuestions(turn) {
  const items = turn?.items || [];
  const lastUser = items.findLastIndex(item => item.type === 'userMessage');
  for (const card of $('#questionDeck').querySelectorAll('[data-question-id]')) {
    const index = items.findIndex(item => item.id === card.dataset.questionId);
    if (index >= 0 && index < lastUser) finishQuestion(card);
  }
  for (const item of items.slice(lastUser + 1)) {
    if (item.questions?.length) receiveQuestionItem(item, turn.id);
  }
}
