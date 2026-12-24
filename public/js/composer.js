import { apiPath } from './access.js';
import { currentFolder } from './guest-groups.js';
import { compactBlockReason, currentQueue, enqueueDraft, renderQueue, syncCompactHint } from "./queue.js";
import { customCommands, openSkills, workspaceSkills } from "./shortcuts.js";
import { openSideChat } from "./side-chat.js";
import {
  activeThreadSyncGeneration,
  activeTurnId,
  resetActiveThreadSync,
  resizePrompt,
  scheduleActiveThreadSync,
  setActiveTurnId
} from "./sync.js";
import { NO_ACTIVE_TURN, bridgeErrorCode, threadInputErrorMessage } from "../bridge-errors.js";
import { codexIcon } from "../codex-icons.js";
import { applyComposerSuggestion, getComposerAutocomplete } from "../ui-core.js";
import { beginPending, endPending } from "../ui-motion.js";
import { attachmentCard, buildUserInput, incompleteAttachment, previewableImage, uploadName } from "./attachments.js";
import { $, escapeHtml, hasComposerInput, state, toast } from "./context.js";
import { attachDraftToThread, captureDraft, clearSentDraft, restoreDraft } from "./drafts.js";
import { rpc } from "./bridge.js";
import {
  closePermissionMenu,
  openModelMenu,
  permissionThreadPolicy,
  permissionTurnPolicy,
  renderContextUsage,
  renderModels,
  saveThreadModel,
  syncPermissionControl
} from "./models.js";
import {
  addStartedThread,
  rememberActiveThread,
  rememberedThreadId,
  renderHeader,
  renderThreads,
  restoreSelectedWorkspace,
  shortPath,
  titleOf
} from "./threads.js";
import { upsertItem } from "./timeline.js";
import { openFolderPicker, refreshComposerPlaceholder } from "./workspace.js";

const autocompleteState = {match: null, items: [], selected: 0, requestId: 0, message: '', pending: null};
const slashCommandCatalog = [
  {id: 'skills', title: '技能', description: '浏览全部技能，也可直接输入 /技能名', icon: 'wrench'},
  {
    id: 'plan', title: '计划模式', icon: 'list',
    get description() { return state.planMode ? '退出计划模式，恢复原有权限' : '先制定计划，暂不修改文件' }
  },
  {id: 'side', title: '旁聊', description: '单独追问，不打断主任务', icon: 'sideChat'},
  {id: 'compact', title: '压缩上下文', description: '保留关键信息，腾出上下文空间', icon: 'compress'},
];
// 保留手动输入的命令，避免旧快捷指令被当作普通消息发送。
const directCommands = new Set(['model', 'project', 'reasoning']);

function closeComposerAutocomplete() {
  const menu = $('#composerAutocomplete');
  autocompleteState.requestId++;
  menu.hidden = true;
  menu.replaceChildren();
  delete menu.dataset.type;
  autocompleteState.match = null;
  autocompleteState.pending = null;
  autocompleteState.items = [];
  autocompleteState.selected = 0;
  autocompleteState.message = ''
}

function renderComposerAutocomplete() {
  const menu = $('#composerAutocomplete'), items = autocompleteState.items;
  menu.innerHTML = '';
  menu.dataset.type = autocompleteState.match?.type || '';
  menu.setAttribute('aria-label', autocompleteState.match?.type === 'slash' ? '斜杠命令菜单' : '引用菜单');
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'autocomplete-empty';
    empty.textContent = autocompleteState.message || (autocompleteState.match?.type === 'mention' ? '输入文件名进行搜索' : '没有匹配的命令');
    menu.append(empty)
  } else for (const[index, item]of items.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'autocomplete-item'+(index === autocompleteState.selected ? ' selected' : '');
    button.dataset.autocompleteId = item.id;
    button.role = 'option';
    button.setAttribute('aria-selected', String(index === autocompleteState.selected));
    if (item.source === 'skill') {
      button.classList.add('autocomplete-skill');
      button.title = item.name;
    }
    const command = menu.dataset.type === 'slash'
      ? `<span class="autocomplete-command">/${escapeHtml(item.command || item.id)}</span>` : '';
    button.innerHTML = `${codexIcon(item.icon || 'file')}<span class="autocomplete-copy">
      <strong class="autocomplete-title">${escapeHtml(item.title)}</strong>${command}
      <small class="autocomplete-description">${escapeHtml(item.description)}</small>
    </span>`;
    button.onpointerdown = event => event.preventDefault();
    button.onclick = () => selectComposerAutocomplete(index);
    menu.append(button)
  }
  if (menu.dataset.type === 'slash') syncCompactHint();
  menu.hidden = false;
  menu.scrollTop = 0;
  if (autocompleteState.selected) menu.children[autocompleteState.selected]?.scrollIntoView({block:'nearest'});
}

function currentComposerCwd() {
  if (state.projectless && !state.active) return'';
  const path = state.active?.cwd || $('#projectPath').textContent || state.config.defaultCwd;
  return path.startsWith('~') ? state.config.home+path.slice(1) : path
}

async function searchMentionSuggestions(match) {
  const query = match.query.trim(), requestId = ++autocompleteState.requestId;
  if (!query) {
    autocompleteState.items = [];
    autocompleteState.message = state.projectless && !state.active ? '先选择项目，再引用文件' : '输入文件名进行搜索';
    renderComposerAutocomplete();
    return
  }
  const tasks = state.threads.filter(thread => titleOf(thread).toLowerCase().includes(query.toLowerCase())).slice(0, 5).map(thread => ({
    id: `task:${thread.id}`,
    source: 'task',
    threadId: thread.id,
    title: titleOf(thread),
    description: `任务 · ${shortPath(thread.cwd)}`,
    icon: 'messageSquare'
  })), cwd = currentComposerCwd();
  if (!cwd) {
    autocompleteState.items = [
      {
        id: 'choose-project',
        source: 'action',
        title: '选择项目',
        description: '选择项目后即可引用文件',
        icon: 'folderOpen'
      },
      ...tasks
    ];
    autocompleteState.selected = 0;
    autocompleteState.message = '';
    renderComposerAutocomplete();
    return
  }
  autocompleteState.items = [];
  autocompleteState.message = '正在搜索文件…';
  renderComposerAutocomplete();
  try {
    const response = await fetch(apiPath(`/api/files/search?cwd=${encodeURIComponent(cwd)}&query=${encodeURIComponent(query)}`), {cache: 'no-store'}), data = await response.json();
    if (!response.ok) throw new Error(data.error || '文件搜索暂不可用');
    if (requestId !== autocompleteState.requestId || autocompleteState.match?.type !== 'mention' || autocompleteState.match.query !== match.query) return;
    const files = (data.items || []).map(item => {
      const parts = item.path.split('/');
      return{
        id: `${item.kind}:${item.path}`,
        source: item.kind,
        path: item.path,
        title: parts.at(-1),
        description: parts.length > 1 ? parts.slice(0, -1).join('/') : (item.kind === 'folder' ? '文件夹' : '文件'),
        icon: item.kind === 'folder' ? 'folderOpen' : 'file'
      }
    });
    autocompleteState.items = [...files, ...tasks];
    autocompleteState.selected = 0;
    autocompleteState.message = autocompleteState.items.length ? '' : '未找到文件或任务';
    renderComposerAutocomplete()
  } catch (error) {
    if (requestId !== autocompleteState.requestId) return;
    autocompleteState.items = tasks;
    autocompleteState.message = tasks.length ? '' : error.message;
    renderComposerAutocomplete()
  }
}

function slashSuggestions(query, skills = []) {
  const items = [...slashCommandCatalog, ...customCommands(), ...skills];
  if (!query) return items;
  const rank = item => {
    const command = (item.command || item.id).toLowerCase();
    const name = item.name?.toLowerCase() || command;
    if (name === query) return -1;
    if (command === query) return 0;
    if (command.startsWith(query) || name.startsWith(query)) return 1;
    if (name.includes(query) || item.title.toLowerCase().includes(query)) return 2;
    return 3;
  };
  return items.filter(item => rank(item) < 3).sort((a, b) => rank(a) - rank(b));
}

// Keep an open slash menu in sync without reloading workspace skills.
document.addEventListener('librarychange', () => {
  const {match, items, selected} = autocompleteState;
  if (match?.type !== 'slash') return;
  const skills = items.filter(item => item.source === 'skill');
  const next = slashSuggestions(match.query.toLowerCase(), skills);
  autocompleteState.selected = Math.max(0, next.findIndex(item => item.id === items[selected]?.id));
  autocompleteState.items = next;
  renderComposerAutocomplete();
});

async function searchSlashSuggestions(match) {
  const cwd = currentComposerCwd() || state.config.home;
  const requestId = ++autocompleteState.requestId;
  const isCurrent = () => requestId === autocompleteState.requestId && (currentComposerCwd() || state.config.home) === cwd;
  const query = match.query.toLowerCase();
  autocompleteState.items = slashSuggestions(query);
  autocompleteState.message = '正在读取技能…';
  renderComposerAutocomplete();
  try {
    const skills = await workspaceSkills(cwd);
    if (!isCurrent()) return;
    const items = slashSuggestions(query, skills);
    if (autocompleteState.selected) {
      const selected = autocompleteState.items[autocompleteState.selected];
      autocompleteState.selected = Math.max(0, items.findIndex(item => item.id === selected.id));
    }
    autocompleteState.items = items;
    autocompleteState.message = '没有匹配的命令或技能';
  } catch (error) {
    if (!isCurrent()) return;
    autocompleteState.message = error.message;
  }
  autocompleteState.pending = null;
  renderComposerAutocomplete();
}

function updateComposerAutocomplete() {
  const input = $('#prompt'), match = getComposerAutocomplete(input.value, input.selectionStart ?? input.value.length);
  if (!match) {
    closeComposerAutocomplete();
    return
  }
  autocompleteState.match = match;
  autocompleteState.selected = 0;
  autocompleteState.pending = null;
  if (match.type === 'slash') {
    autocompleteState.pending = searchSlashSuggestions(match);
    return
  }
  searchMentionSuggestions(match)
}

function moveComposerAutocomplete(delta) {
  if (!autocompleteState.items.length) return;
  const menu = $('#composerAutocomplete');
  const previous = menu.children[autocompleteState.selected];
  previous.classList.remove('selected');
  previous.setAttribute('aria-selected', 'false');
  autocompleteState.selected = (autocompleteState.selected+delta+autocompleteState.items.length)%autocompleteState.items.length;
  const selected = menu.children[autocompleteState.selected];
  selected.classList.add('selected');
  selected.setAttribute('aria-selected', 'true');
  selected.scrollIntoView({block:'nearest'});
}

function setPlanMode(active) {
  state.planMode = Boolean(active);
  localStorage.setItem('webui-plan', String(state.planMode));
  refreshComposerPlaceholder();
  syncPermissionControl();
  renderQueue()
}

function applyAutocompleteToken(match, replacement) {
  const input = $('#prompt'), result = applyComposerSuggestion(input.value, match, replacement);
  input.value = result.text;
  input.setSelectionRange(result.cursor, result.cursor);
  resizePrompt()
}

export function selectSkill({id, name, path}, match) {
  const input = $('#prompt');
  const exists = state.composerMentions.some(item => item.id === id);
  if (!exists) {
    state.composerMentions.push({id, source:'skill', name, path, title:name, icon:'wrench'});
    renderContextTray();
  }
  if (match) {
    input.value = input.value.slice(match.end).trimStart();
    input.setSelectionRange(0, 0);
  }
  resizePrompt();
  input.focus();
}

function renderContextTray() {
  const tray = $('#composerContextTray');
  tray.innerHTML = '';
  for (const mention of state.composerMentions) {
    const remove = () => {
      if (mention.source === 'attachment') releaseUpload(mention);
      state.composerMentions = state.composerMentions.filter(item => item !== mention);
      renderContextTray();
      resizePrompt();
      $('#prompt').focus();
    };
    if (mention.source === 'attachment') {
      tray.append(attachmentCard(mention, remove));
      continue;
    }
    const chip = document.createElement('div');
    chip.className = 'composer-context-chip';
    chip.dataset.contextId = mention.id;
    chip.innerHTML = `${codexIcon(mention.icon || 'file')}<span>${escapeHtml(mention.title)}</span><button type="button" aria-label="移除 ${escapeHtml(mention.title)}">${codexIcon('x')}</button>`;
    chip.querySelector('button').onclick = remove;
    tray.append(chip)
  }
  tray.hidden = !state.composerMentions.length
}

function selectComposerAutocomplete(index = autocompleteState.selected) {
  const item = autocompleteState.items[index];
  const match = autocompleteState.match;
  if (!item || !match) return;
  if (item.id === 'compact' && compactBlockReason()) {
    syncCompactHint();
    return;
  }
  closeComposerAutocomplete();
  if (item.id === 'side') return runSideCommand();
  if (item.source === 'skill') return selectSkill(item, match);
  if (item.source === 'action') return openFolderPicker();
  if (item.source) {
    applyAutocompleteToken(match, '@' + (item.source === 'task' ? item.title : item.path));
    if (!state.composerMentions.some(mention => mention.id === item.id)) state.composerMentions.push({...item});
    renderContextTray();
  } else {
    $('#prompt').value = item.template?.text || '';
    resizePrompt();
    if (!item.template) runCommand(item.id);
  }
}

function runSideCommand(text = '') {
  if (!openSideChat(text)) return;
  $('#prompt').value = '';
  resizePrompt();
}

function runCommand(id) {
  if (id === 'plan') setPlanMode(!state.planMode);
  if (id === 'model' || id === 'reasoning') openModelMenu();
  if (id === 'project') openFolderPicker();
  if (id === 'compact') compactThread();
  if (id === 'skills') openSkills();
}

function handlePromptInput() {
  resizePrompt();
  updateComposerAutocomplete()
}

function handlePromptKeydown(event) {
  // Some browsers report an IME key as 229 at the composition boundary.
  if (event.isComposing || event.keyCode === 229) return;
  const {items, pending, match} = autocompleteState;
  if (!$('#composerAutocomplete').hidden && (items.length || pending)) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveComposerAutocomplete(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      event.preventDefault();
      if (!pending || !match.query || autocompleteState.selected || items[0]?.id === match.query.toLowerCase()) selectComposerAutocomplete();
      else pending.then(() => {
        if (autocompleteState.match === match) selectComposerAutocomplete();
      });
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closeComposerAutocomplete();
      return;
    }
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    $('#composer').requestSubmit();
  }
}

async function resumeActiveThread() {
  if (!state.active) return null;
  const threadId = state.active.id, generation = activeThreadSyncGeneration;
  const resumed = await rpc('thread/resume', {threadId, excludeTurns: true});
  if (generation !== activeThreadSyncGeneration || threadId !== state.active?.id) return null;
  state.active = {...state.active, ...resumed.thread, turns: state.active.turns};
  renderHeader();
  return resumed;
}
const attachmentButton = document.querySelector('[data-composer-control="add"]');
const attachmentInput = $('#composerFileInput');
let attachmentUploadQueue = Promise.resolve();
let composerDraftId = 0;

function releaseUpload(item) {
  item.controller?.abort();
  if (item.preview) URL.revokeObjectURL(item.preview);
  delete item.controller;
  delete item.preview;
}

function beginComposerDraft() {
  composerDraftId++;
  if (state.composerMentions.some(incompleteAttachment)) {
    state.composerMentions.filter(incompleteAttachment).forEach(releaseUpload);
    state.composerMentions = state.composerMentions.filter(item => !incompleteAttachment(item));
    renderContextTray();
  }
}

export function restoreComposerDraft(threadId = state.active?.id) {
  restoreDraft(threadId, currentComposerCwd());
  if (state.models.length) renderModels();
  renderContextTray();
  resizePrompt();
}

function syncAttachmentUploadControls() {
  const incomplete = state.composerMentions.filter(incompleteAttachment);
  const uploading = incomplete.some(item => !item.error);
  attachmentButton.disabled = uploading;
  if (uploading) {
    if (attachmentButton.getAttribute('aria-busy') !== 'true') beginPending(attachmentButton)
  } else endPending(attachmentButton);
  attachmentButton.setAttribute('aria-label', uploading ? '正在上传附件…' : '附加文件');
  $('#sendButton').disabled = $('#insertNow').disabled = incomplete.length > 0;
}

attachmentButton.onclick = () => attachmentInput.click();
attachmentInput.onchange = () => {
  const files = [...attachmentInput.files];
  attachmentInput.value = '';
  queueAttachmentUploads(files);
};
$('#prompt').addEventListener('paste', event => {
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const files = clipboard.files?.length ? [...clipboard.files] : [...(clipboard.items || [])]
    .filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
  if (!files.length) return;
  // 文件管理器可能同时提供路径或文件名，不能再让浏览器粘贴一份文字。
  event.preventDefault();
  queueAttachmentUploads(files);
});

function queueAttachmentUploads(files) {
  if (!files.length) return;
  const draftId = composerDraftId;
  for (const file of files) {
    const extension = file.type.match(/^image\/(png|jpeg|gif|webp|bmp|avif)$/i)?.[1];
    const title = extension && !file.name?.includes('.') ? (file.name || 'clipboard-image') + '.' + extension :
      file.name || 'clipboard-file';
    const item = {source:'attachment', title, size:file.size};
    state.composerMentions.push(item);
    if (file.size > 25 * 1024 * 1024) {
      item.error = true;
      toast(`${title} 超过单个附件 25 MiB 的上限`);
      continue;
    }
    if (previewableImage(title)) item.preview = URL.createObjectURL(file);
    attachmentUploadQueue = attachmentUploadQueue.then(() => uploadAttachment(file, item, draftId));
  }
  renderContextTray();
  resizePrompt();
}

async function uploadAttachment(file, item, draftId) {
  const current = () => draftId === composerDraftId && state.composerMentions.includes(item);
  if (!current()) return;
  item.controller = new AbortController();
  try {
    const response = await fetch(apiPath(`/api/files/upload?name=${encodeURIComponent(item.title)}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
      signal: item.controller.signal,
    });
    const result = await response.json().catch(() => null);
    const title = uploadName(result?.path);
    if (!response.ok || !title) {
      const message = response.status === 404
        ? '当前服务不支持上传，请重启 Codex WebUI 后刷新页面。'
        : `上传失败（HTTP ${response.status}）`;
      throw new Error(result?.error || message);
    }
    if (current()) {
      item.path = result.path;
      item.title = title;
    }
  } catch (error) {
    if (!current()) return;
    item.error = true;
    toast(`${item.title} · ${error.message}`);
  } finally {
    releaseUpload(item);
    if (current()) {
      renderContextTray();
      resizePrompt();
    }
  }
}

function turnOptions(cwd) {
  const model = state.selectedModel;
  const effort = $('#effortSelect').value || null;
  if (!model) throw new Error('请等待模型加载完成');
  return {
    ...permissionTurnPolicy(cwd),
    collaborationMode: {
      mode: state.planMode ? 'plan' : 'default',
      settings: { model, reasoning_effort: effort, developer_instructions: null }
    }
  };
}

async function compactThread() {
  const threadId = state.active?.id;
  const reason = compactBlockReason();
  if (reason) return toast(reason);
  try {
    if (state.active.canAcceptDirectInput !== true) await resumeActiveThread();
    if (state.active?.id !== threadId) return;
    await rpc('thread/compact/start', {threadId});
    toast('已开始压缩上下文');
    scheduleActiveThreadSync(0);
  } catch (error) {
    toast(error.message, 5200)
  }
}

function submitPrompt(event) {
  event.preventDefault();
  return sendDraft();
}

async function interrupt(threadId, turnId) {
  try {
    await rpc('turn/interrupt', {threadId, turnId});
  } catch (error) {
    if (state.active?.id !== threadId) return;
    if (bridgeErrorCode(error) === NO_ACTIVE_TURN) {
      if (activeTurnId() === turnId) setActiveTurnId('');
      scheduleActiveThreadSync(0);
    } else toast(threadInputErrorMessage(error), 5200);
  }
}

async function startConversation(cwd) {
  const projectless = state.projectless;
  const draft = composerDraftId;
  const result = await rpc('thread/start', {
    cwd, model: state.selectedModel, ...permissionThreadPolicy(), sessionStartSource: 'startup',
    groupId:state.config.guest ? currentFolder().id : undefined
  });
  if (state.active || draft !== composerDraftId) throw new Error('会话已切换，消息未发送');
  state.active = addStartedThread({...result.thread, projectless, canAcceptDirectInput: true});
  attachDraftToThread(state.active.id);
  saveThreadModel(state.active.id);
  if (!projectless) restoreSelectedWorkspace(cwd);
  rememberActiveThread(state.active.id);
  renderContextUsage();
  renderHeader();
  renderThreads();
  $('#conversation').replaceChildren();
}

let submitting = false;
// 答案始终按纯文本处理，不借用主输入框，也不把回答排到正在等待它的任务后面。
export async function sendQuestionAnswer(threadId, sourceTurnId, text) {
  if (submitting) throw new Error('正在发送消息，请稍后重试');
  if (!state.connected || state.active?.id !== threadId) throw new Error('会话已切换或连接已断开');
  if (currentQueue()?.compacting) throw new Error('请等待上下文压缩完成');
  submitting = true;
  try {
    if (!activeTurnId() && state.active.canAcceptDirectInput !== true) await resumeActiveThread();
    if (state.active?.id !== threadId) throw new Error('会话已切换，回答未发送');
    const running = activeTurnId(), cwd = currentComposerCwd() || state.config.home;
    const input = [{type: 'text', text}];
    if (running) {
      if (running !== sourceTurnId) throw new Error('当前任务已切换，回答未发送');
      await rpc('turn/steer', {threadId, expectedTurnId: running, input, cwd});
    } else {
      await startTurn({threadId, input, cwd, model:state.selectedModel, effort:$('#effortSelect').value || null, ...turnOptions(cwd)});
    }
  } catch (error) {
    throw new Error(threadInputErrorMessage(error));
  } finally {
    submitting = false;
    scheduleActiveThreadSync(0);
  }
}

async function startTurn(turn) {
  state.readingHistory = false;
  const optimisticId = 'local-' + Date.now();
  upsertItem({id: optimisticId, type: 'userMessage', content: turn.input}, 'optimistic');
  try {
    const result = await rpc('turn/start', turn);
    if (state.active?.id === turn.threadId && !activeTurnId() && result.turn?.status === 'inProgress') {
      setActiveTurnId(result.turn.id);
    }
  } catch (error) {
    state.items.get(optimisticId)?.remove();
    state.items.delete(optimisticId);
    throw error;
  }
}

export async function sendDraft({insert = false, attachments = [], replay = false} = {}) {
  if (submitting) return;
  const field = $('#prompt');
  const origin = state.active?.id;
  if (!origin && rememberedThreadId) return toast('会话正在加载，请稍后发送。');
  let text = field.value.trim();
  if (!hasComposerInput() && !attachments.length) {
    const turnId = activeTurnId();
    if (turnId && origin && !insert) await interrupt(origin, turnId);
    return;
  }
  if (state.composerMentions.some(incompleteAttachment)) return;
  closeComposerAutocomplete();
  closePermissionMenu();
  const draft = composerDraftId;
  const cwd = currentComposerCwd() || state.config.home;
  const command = !replay && text.match(/^\/([^\s/]+)(?:\s+([\s\S]+))?$/);
  if (command) {
    const id = command[1].toLowerCase();
    if (id === 'side') return runSideCommand(command[2]);
    const shortcut = customCommands().find(item => item.id === id);
    if (shortcut) {
      text = [shortcut.template.text, command[2]].filter(Boolean).join('\n');
    } else if (id === 'plan' && command[2]) {
      setPlanMode(true);
      text = command[2];
    } else if (directCommands.has(id) || slashCommandCatalog.some(item => item.id === id)) {
      if (command[2]) return toast('该命令不接受额外内容');
      if (id === 'compact') {
        const reason = compactBlockReason();
        if (reason) return toast(reason);
      }
      field.value = '';
      resizePrompt();
      runCommand(id);
      return;
    } else {
      // 直接粘贴「/技能名 任务」或点发送时也要附上技能路径。
      const before = field.value;
      let available;
      submitting = true;
      try {
        available = await workspaceSkills(cwd);
      } catch (error) {
        return toast(error.message);
      } finally {
        submitting = false;
      }
      if (draft !== composerDraftId || origin !== state.active?.id || field.value !== before ||
          cwd !== (currentComposerCwd() || state.config.home)) return;
      const exact = available.filter(skill => skill.name.toLowerCase() === id);
      const matches = exact.length ? exact : available.filter(skill => skill.command.toLowerCase() === id);
      if (matches.length) {
        const start = before.indexOf('/');
        const end = start + command[1].length + 1;
        if (matches.length > 1) {
          field.focus();
          field.setSelectionRange(end, end);
          updateComposerAutocomplete();
          return toast('有多个同名技能，请从列表中选择');
        }
        selectSkill(matches[0], {start, end});
        if (!command[2]) return;
        text = field.value.trim();
      }
    }
  }
  const turnId = activeTurnId();
  if (insert && (!turnId || state.planMode)) return toast('计划消息需要单独执行');
  if (!state.selectedModel) return toast('请等待模型加载完成');
  if (currentQueue()?.compacting) return toast('请等待上下文压缩完成');
  const files = state.composerMentions.filter(item => item.source === 'attachment');
  if (files.some(file => !file.path)) return;
  const submitted = captureDraft();
  const skills = state.composerMentions.filter(item => item.source === 'skill')
    .map(({name, path}) => ({type:'skill', name, path}));
  // 标签只在提交时变成正文标记，技能路径仍随同一条消息发送。
  if (skills.length) {
    const markers = new Set(skills.map(skill => '$' + skill.name));
    for (const token of text.match(/\$[\w-]+(?::[\w-]+)*/g) || []) markers.delete(token);
    text = [...markers, text].join(' ').trim();
  }
  const input = [...buildUserInput(text, files), ...skills, ...attachments];
  const settings = {model: state.selectedModel, effort: $('#effortSelect').value || null, cwd, ...turnOptions(cwd)};
  const queue = Boolean(turnId || currentQueue()?.items.length);
  submitting = true;
  try {
    if (!origin) {
      resetActiveThreadSync();
      await startConversation(cwd);
    } else if (state.active.canAcceptDirectInput !== true) {
      await resumeActiveThread();
    }
    if (composerDraftId !== draft || (origin && origin !== state.active?.id)) return;
    const threadId = state.active.id;
    const turn = {threadId, input, ...settings};
    if (insert) {
      await rpc('turn/steer', {threadId, expectedTurnId: turnId, input, cwd});
    } else if (queue) {
      await enqueueDraft(turn, turnId, submitted);
    } else {
      await startTurn(turn);
    }
    if (clearSentDraft(threadId, submitted)) {
      field.value = '';
      state.composerMentions = [];
      renderContextTray();
      resizePrompt();
    }
  } catch (error) {
    toast(threadInputErrorMessage(error), 5200);
    scheduleActiveThreadSync(0);
  } finally {
    submitting = false
  }
}

$('#insertNow').onclick = () => sendDraft({insert: true});

export {
  currentComposerCwd,
  beginComposerDraft,
  closeComposerAutocomplete,
  compactThread,
  handlePromptInput,
  handlePromptKeydown,
  renderContextTray,
  setPlanMode,
  submitPrompt,
  syncAttachmentUploadControls
};
