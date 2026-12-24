import { apiPath } from './access.js';
import { codexIcon } from "../codex-icons.js";
import { agentMessageText, patchAssistantMarkdown, renderItemImages } from "../rendering.js";
import { $, state, toast } from "./context.js";
import { setSidePanelOpen, setSidePanelView } from "./panels.js";
import { createUserMessage } from "./user-message.js";
import { showReplyVideos } from './videos.js';
import { showReplyImages } from './reply-media.js';

let current = null;

async function request(chat, action, extra = {}) {
  const response = await fetch(apiPath('/api/side-chat'), {
    method: 'POST', headers: {'content-type':'application/json'},
    body: JSON.stringify({action, threadId:chat.threadId, sessionId:chat.key, ...extra}),
    keepalive: action === 'close'
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || (response.status === 404 ? '请等待 WebUI 服务重启后再使用旁聊' : '旁聊连接失败'));
  }
  return response;
}

function showStatus(text, error = false) {
  const node = $('#sideChatStatus');
  node.textContent = text;
  node.classList.toggle('error', error);
}

function syncInput() {
  const field = $('#sidePrompt'), button = $('#sideSend');
  field.style.height = 'auto';
  field.style.height = field.scrollHeight + 'px';
  button.disabled = !current || current.opening || (!current.busy && !field.value.trim());
  const label = current?.busy ? '停止旁聊回答' : '发送旁聊消息';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = codexIcon(current?.busy ? 'square' : 'arrowUp');
}

async function connectChat(chat) {
  chat.opening = true;
  syncInput();
  showStatus('正在带入主会话上下文…');
  try {
    const response = await request(chat, 'open', {model:state.selectedModel});
    chat.key = (await response.json()).sessionId;
    if (chat !== current) {
      void request(chat, 'close').catch(() => {});
      return;
    }
    showStatus('');
  } catch (error) {
    if (current === chat) showStatus(error.message, true);
  } finally {
    chat.opening = false;
    if (current === chat) syncInput();
  }
}

export function openSideChat(initial = '') {
  const threadId = state.active?.id;
  if (!threadId || !state.connected) {
    toast(threadId ? '正在连接 Codex，请稍后再试' : '请先打开已有会话，或发送第一条消息');
    return false;
  }
  const field = $('#sidePrompt');
  if (initial && (current?.busy || current?.opening || field.value.trim())) {
    toast('请先处理旁聊中的消息，主输入框已保留');
    return false;
  }
  setSidePanelOpen(true, false);
  setSidePanelView('side-chat', '旁聊');
  if (!current) current = {threadId, cwd:state.active.cwd, key:null, opening:false, busy:false};
  if (initial) field.value = initial;
  const chat = current;
  syncInput();
  requestAnimationFrame(() => {
    if (current === chat && !$('#sideChatPanel').hidden) field.focus();
  });
  if (!chat.opening && !chat.key) {
    connectChat(chat).then(() => {
      if (initial && chat === current && chat.key && field.value === initial) sendMessage(chat);
    });
  } else if (initial) sendMessage(chat);
  return true;
}

async function streamAnswer(chat, text) {
  const response = await request(chat, 'send', {text});
  const log = $('#sideChatLog'), messages = new Map();
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    if (current !== chat) return;
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    const following = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    for (const line of lines) {
      const part = JSON.parse(line);
      if (part.type === 'error') throw new Error(part.message);
      if (part.type === 'done') {
        if (!messages.size) throw new Error('未收到旁聊回答');
        for (const message of messages.values()) {
          if (message.images) message.node.insertAdjacentHTML('beforeend', message.images);
          showReplyImages(message.node, message.text, chat.cwd, chat.threadId);
          void showReplyVideos(message.node, message.text, chat.cwd);
        }
        if (following) log.scrollTop = log.scrollHeight;
        return;
      }
      const images = part.type === 'message' ? renderItemImages(part, {
        cwd:chat.cwd, threadId:chat.threadId, className:'message-image-grid structured-message-images'
      }) : '';
      const answer = part.type === 'message' ? agentMessageText(part) : part.text;
      if (!answer && !images) continue;
      let message = messages.get(part.id);
      if (!message) {
        message = {node:document.createElement('div'), text:''};
        message.node.className = 'message-text';
        messages.set(part.id, message);
        log.append(message.node);
        showStatus('');
      }
      message.text = part.type === 'delta' ? message.text + answer : answer || message.text;
      message.images = images;
      patchAssistantMarkdown(message.node, message.text, chat.cwd, chat.threadId);
      if (following) log.scrollTop = log.scrollHeight;
    }
  }
  throw new Error('旁聊连接已中断，请关闭后重新打开');
}

async function sendMessage(chat) {
  const field = $('#sidePrompt'), text = field.value.trim();
  if (!text || chat.opening || chat.busy) return;
  if (!chat.key) await connectChat(chat);
  if (chat !== current || !chat.key || field.value.trim() !== text) return;
  chat.busy = true;
  const log = $('#sideChatLog'), question = createUserMessage(text);
  log.append(question);
  field.value = '';
  showStatus('正在回答…');
  syncInput();
  log.scrollTop = log.scrollHeight;
  try {
    await streamAnswer(chat, text);
  } catch (error) {
    if (current !== chat) return;
    if (log.lastElementChild === question && !field.value) {
      question.remove();
      field.value = text;
    }
    showStatus(error.message, true);
  } finally {
    if (current === chat) {
      chat.busy = false;
      syncInput();
    }
  }
}

export function disposeSideChat() {
  if (!current) return;
  const chat = current;
  current = null;
  if (chat.key) void request(chat, 'close').catch(() => {});
  $('#sideChatLog').replaceChildren();
  $('#sidePrompt').value = '';
  $('#sideChatTab').hidden = true;
  showStatus('');
}

export function initSideChat() {
  $('#sideChatTab').onclick = () => openSideChat();
  const field = $('#sidePrompt');
  field.oninput = syncInput;
  field.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229 || event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    if (current && !current.busy) sendMessage(current);
  };
  $('#sideChatForm').onsubmit = async event => {
    event.preventDefault();
    const chat = current;
    if (!chat) return;
    if (!chat.busy) return sendMessage(chat);
    try {
      await request(chat, 'stop');
    } catch (error) {
      if (current === chat) showStatus(error.message, true);
    }
  };
  addEventListener('pagehide', event => {
    if (!event.persisted) disposeSideChat();
  });
}
