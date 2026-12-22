import { codexIcon } from "../codex-icons.js";
import { createLatestRequestGate, selectModelState } from "../ui-core.js";
import { $, escapeHtml, state, toast } from "./context.js";
import { rpc } from "./bridge.js";

const permissionProfileRequestGate = createLatestRequestGate();
const reasoningLabels = {none: '无', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大', ultra: '超高'};

function reasoningLabel(value) {
  return reasoningLabels[value] || String(value || '中')
}

function modelDisplay(model, stripPrefix = false) {
  const value = String(model?.displayName || model?.model || state.selectedModel || '选择模型').trim();
  if (!stripPrefix) return value;
  return value.replace(/^GPT-/i, '').trim() || value
}

function selectedModel() {
  return state.models.find(x => x.model === state.selectedModel)
}

function renderModels() {
  const saved = localStorage.getItem('codex-webui-model'), selection = selectModelState(state.models, saved);
  state.selectedModel = selection.model;
  updateEfforts(selection.effort);
  syncModelLabel();
  renderModelMenuMain();
}

function chooseModel(model, keepOpen = false) {
  const previous = $('#effortSelect').value;
  state.selectedModel = model;
  localStorage.setItem('codex-webui-model', model);
  updateEfforts(previous);
  syncModelLabel();
  if (keepOpen) renderModelMenuMain(); else closeModelMenu();
  toast(`模型：${modelDisplay(selectedModel())}`)
}

function syncModelLabel() {
  const model = selectedModel();
  $('#modelLabel').textContent = modelDisplay(model, true);
  $('#effortLabel').textContent = reasoningLabel($('#effortSelect').value)
}

function updateEfforts(preferred) {
  const model = selectedModel(), effort = $('#effortSelect');
  effort.innerHTML = '';
  const supported = model?.supportedReasoningEfforts || [{reasoningEffort: 'medium'}], values = supported.map(item => item.reasoningEffort).filter(Boolean), saved = localStorage.getItem(`codex-webui-effort:${state.selectedModel}`), selected = [saved, preferred, model?.defaultReasoningEffort, values[0], 'medium'].find(value => values.includes(value)) || 'medium';
  for (const value of values.length ? values : ['medium']) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    option.selected = value === selected;
    effort.append(option)
  }
  $('#effortLabel').textContent = reasoningLabel(effort.value);
}

function contextUsageValue(tokenUsage) {
  const contextWindow = Number(tokenUsage?.modelContextWindow), totalTokens = Number(tokenUsage?.last?.totalTokens);
  if (!Number.isFinite(contextWindow) || contextWindow <= 0 || !Number.isFinite(totalTokens) || totalTokens < 0) return null;
  const usedTokens = Math.min(totalTokens, contextWindow), percent = usedTokens/contextWindow*100;
  return Number.isFinite(percent) ? {percent, usedTokens, contextWindow, remainingTokens: Math.max(contextWindow-usedTokens, 0)} : null
}

function renderContextUsage() {
  const indicator = $('#contextUsage');
  const threadId = state.active?.id;
  const usage = threadId ? contextUsageValue(state.tokenUsage.get(threadId)) : null;
  const showDetails = $('#usageDialog').open;
  if (showDetails) {
    $('#usageThread').hidden = !threadId;
    $('#usageThreadId').textContent = threadId || '';
  }
  if (!usage) {
    indicator.hidden = true;
    indicator.removeAttribute('data-tooltip');
    if (showDetails) $('#usageContext').textContent = '暂无上下文用量数据';
    return
  }
  const rounded = Math.round(usage.percent);
  const status = `已使用 ${rounded}%（剩余 ${100 - rounded}%）`;
  const tokens = `${Math.round(usage.usedTokens / 1000)}k / ${Math.round(usage.contextWindow / 1000)}k 令牌`;
  const summary = status + '\n' + tokens;
  if (showDetails) $('#usageContext').textContent = summary;
  indicator.hidden = false;
  indicator.style.setProperty('--context-percent', String(usage.percent));
  indicator.setAttribute('aria-label', `上下文用量 ${rounded}%`);
  indicator.dataset.tooltip = '上下文窗口\n' + summary;
}

function menuTitle(text, back = false) {
  return `<div class="model-menu-title-row">${back ? `<button type="button" class="model-menu-back" id="modelMenuBack" aria-label="返回">${codexIcon('chevronLeft')}</button>`: ''}<div class="model-menu-title">${escapeHtml(text)}</div></div>`
}

function renderModelMenuMain() {
  const menu = $('#modelMenu'), model = selectedModel(), effort = $('#effortSelect');
  menu.innerHTML = `<div class="model-menu-view model-menu-view-main">${menuTitle('思考强度')}<div class="model-menu-list" data-model-menu-efforts></div><div class="model-menu-separator"></div><button type="button" class="model-submenu-button" id="modelSubmenuButton"><span>模型</span><span class="model-submenu-value">${escapeHtml(modelDisplay(model))}</span>${codexIcon('chevronRight')}</button></div>`;
  const list = menu.querySelector('[data-model-menu-efforts]');
  for (const option of effort.options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'model-effort-row';
    button.dataset.value = option.value;
    button.setAttribute('aria-checked', String(option.selected));
    button.innerHTML = `<span>${escapeHtml(reasoningLabel(option.value))}</span><span class="model-check">${option.selected ? codexIcon('check') : ''}</span>`;
    button.onclick = () => chooseEffort(option.value);
    list.append(button)
  }
  menu.querySelector('#modelSubmenuButton').onclick = renderModelSubmenu
}

function renderModelSubmenu() {
  const menu = $('#modelMenu');
  menu.innerHTML = `<div class="model-menu-view model-menu-view-models">${menuTitle('模型', true)}<div class="model-menu-list model-list"></div></div>`;
  menu.querySelector('#modelMenuBack').onclick = renderModelMenuMain;
  const list = menu.querySelector('.model-list');
  for (const model of state.models) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'model-option';
    button.role = 'menuitemradio';
    button.dataset.model = model.model;
    button.setAttribute('aria-checked', String(model.model === state.selectedModel));
    button.innerHTML = `<span class="model-option-copy"><strong>${escapeHtml(modelDisplay(model))}</strong>${model.description ? `<small>${escapeHtml(model.description)}</small>`: ''}</span><span class="model-check">${model.model === state.selectedModel ? codexIcon('check') : ''}</span>`;
    button.onclick = () => chooseModel(model.model);
    list.append(button)
  }
}

function chooseEffort(value) {
  const effort = $('#effortSelect');
  if (![...effort.options].some(option => option.value === value)) return;
  effort.value = value;
  $('#effortLabel').textContent = reasoningLabel(value);
  localStorage.setItem(`codex-webui-effort:${state.selectedModel}`, value);
  closeModelMenu();
  toast(`思考强度：${reasoningLabel(value)}`)
}

function openModelMenu(view = 'main') {
  if (view === 'models') renderModelSubmenu(); else renderModelMenuMain();
  $('#modelMenu').hidden = false;
  $('#modelButton').setAttribute('aria-expanded', 'true')
}

function toggleModelMenu() {
  const menu = $('#modelMenu');
  if (menu.hidden) openModelMenu(); else closeModelMenu()
}

function closeModelMenu() {
  const menu = $('#modelMenu');
  menu.hidden = true;
  $('#modelButton').setAttribute('aria-expanded', 'false')
}
const permissionModes = {
  default: {
    kind: 'legacy',
    label: '请求审批',
    description: '编辑工作区外的文件或使用互联网前始终请求许可',
    icon: 'shield',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandbox: 'workspace-write'
  },
  'guardian-approvals': {
    kind: 'legacy',
    label: '代我审批',
    description: '仅在检测到可能不安全的操作时请求许可',
    icon: 'shield',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'auto_review',
    sandbox: 'workspace-write'
  },
  'full-access': {
    kind: 'legacy',
    label: '完全访问权限',
    description: '不受限制地访问互联网和此电脑上的任意文件',
    icon: 'terminal',
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandbox: 'danger-full-access'
  },
};
const PERMISSION_PROFILE_PREFIX = 'profile:';
const RESERVED_PERMISSION_PROFILE_IDS = new Set(['default', 'guardian-approvals', 'full-access', 'custom']);

function permissionProfileCwd() {
  if (state.projectless) return null;
  const path = state.active?.cwd || state.workspaceContext?.cwd || localStorage.getItem('codex-webui-project') || state.config.defaultCwd || null;
  return typeof path === 'string' && path.startsWith('~') ? state.config.home+path.slice(1) : path
}

function permissionProfileId(mode = state.permissionMode) {
  return String(mode || '').startsWith(PERMISSION_PROFILE_PREFIX) ? String(mode).slice(PERMISSION_PROFILE_PREFIX.length) : null
}

function autoReviewSupported() {
  return state.account?.type === 'chatgpt'
}

function permissionModeDefinition(mode = state.permissionMode) {
  if (permissionModes[mode]) return{mode, ...permissionModes[mode]};
  const profileId = permissionProfileId(mode), profile = profileId && state.permissionProfiles.find(item => item.id === profileId);
  return profile ? {
    kind: 'profile',
    mode,
    profileId,
    label: profile.id,
    description: profile.description || '自定义权限配置',
    icon: 'file',
    allowed: profile.allowed !== false
  } : null
}

function permissionModeAvailable(mode = state.permissionMode) {
  const selected = permissionModeDefinition(mode);
  if (!selected || selected.allowed === false) return false;
  if (mode === 'guardian-approvals') return autoReviewSupported();
  return true
}

function normalizePermissionMode() {
  if (permissionModeAvailable()) return;
  state.permissionMode = 'default';
  localStorage.setItem('codex-webui-permission-mode', 'default')
}

function selectedPermission() {
  normalizePermissionMode();
  return permissionModeDefinition() || {mode: 'default', ...permissionModes.default}
}

function setPermissionProfiles(profiles = []) {
  const seen = new Set;
  state.permissionProfiles = (Array.isArray(profiles) ? profiles : []).flatMap(profile => {
    if (!profile || typeof profile.id !== 'string') return[];
    const id = profile.id.trim(), key = id.toLocaleLowerCase();
    if (!id || id.startsWith(':') || RESERVED_PERMISSION_PROFILE_IDS.has(key) || seen.has(key)) return[];
    seen.add(key);
    return[{id, description: typeof profile.description === 'string' ? profile.description : '', allowed: profile.allowed !== false}]
  });
  normalizePermissionMode();
  syncPermissionControl()
}

async function loadPermissionProfiles() {
  if (!state.connected) return;
  const requestId = permissionProfileRequestGate.next();
  try {
    const result = await rpc('permissionProfile/list', {cwd: permissionProfileCwd(), limit: 100});
    if (permissionProfileRequestGate.isCurrent(requestId)) setPermissionProfiles(result.data || [])
  } catch {
    if (permissionProfileRequestGate.isCurrent(requestId)) setPermissionProfiles([])
  }
}

function permissionThreadPolicy() {
  if (state.planMode) return {sandbox: "read-only", approvalPolicy: "never"};
  const selected = selectedPermission();
  if (selected.kind === 'profile') return{permissions: selected.profileId};
  return{approvalPolicy: selected.approvalPolicy, approvalsReviewer: selected.approvalsReviewer, sandbox: selected.sandbox}
}

function permissionTurnPolicy(cwd) {
  if (state.planMode) return {sandboxPolicy: {type: "readOnly", networkAccess: false}, approvalPolicy: "never", permissions: null};
  const selected = selectedPermission();
  if (selected.kind === 'profile') return{permissions: selected.profileId, approvalPolicy: null, approvalsReviewer: null};
  const sandboxPolicy = selected.sandbox === 'danger-full-access' ? {type: 'dangerFullAccess'} : {type: 'workspaceWrite', writableRoots: cwd ? [cwd] : [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false};
  return{permissions: null, approvalPolicy: selected.approvalPolicy, approvalsReviewer: selected.approvalsReviewer, sandboxPolicy}
}

function renderPermissionMenu() {
  const list = $('#permissionOptions');
  if (!list) return;
  list.innerHTML = '';
  const modes = ['default'];
  if (autoReviewSupported()) modes.push('guardian-approvals');
  modes.push('full-access');
  for (const profile of state.permissionProfiles) modes.push(`${PERMISSION_PROFILE_PREFIX}${profile.id}`);
  for (const mode of modes) {
    const option = permissionModeDefinition(mode);
    if (!option) continue;
    const checked = mode === state.permissionMode, button = document.createElement('button');
    button.type = 'button';
    button.className = 'permission-option';
    button.dataset.permissionMode = mode;
    button.role = 'menuitemradio';
    button.disabled = option.allowed === false;
    button.setAttribute('aria-checked', String(checked));
    const description = option.allowed === false ? '受管理设置限制，无法使用' : option.description;
    button.innerHTML = `<span class="permission-option-icon">${codexIcon(option.icon)}</span><span class="permission-option-copy"><strong>${escapeHtml(option.optionLabel || option.label)}</strong><small>${escapeHtml(description)}</small></span><span class="permission-option-check">${checked ? codexIcon('check') : ''}</span>`;
    button.onclick = () => choosePermissionMode(mode);
    list.append(button)
  }
}

const TASK_NOTIFY_STORAGE_KEY = 'codex-webui-task-notify';

function taskNotifyEnabled() {
  return localStorage.getItem(TASK_NOTIFY_STORAGE_KEY) !== 'false'
}

function syncTaskNotifySettings() {
  const toggle = $('#taskNotifications');
  const supported = window.isSecureContext && typeof window.Notification?.requestPermission === 'function';
  toggle.hidden = !supported;
  if (!supported) return;
  const on = taskNotifyEnabled() && Notification.permission === 'granted';
  toggle.setAttribute('aria-pressed', String(on));
  toggle.title = on ? '关闭任务完成通知' : '开启任务完成通知';
  toggle.setAttribute('aria-label', toggle.title);
}

async function setTaskNotifyEnabled(enabled) {
  if (enabled && window.Notification?.permission === 'default') {
    try {
      await Notification.requestPermission()
    } catch {}
  }
  const on = enabled && window.Notification?.permission === 'granted';
  localStorage.setItem(TASK_NOTIFY_STORAGE_KEY, String(on));
  syncTaskNotifySettings();
  if (enabled && !on) toast('浏览器通知已被阻止');
}

function maybeNotifyTaskCompleted(p) {
  if (!taskNotifyEnabled()) return;
  if (!('Notification'in window) || Notification.permission !== 'granted') return;
  if (document.hasFocus() && !document.hidden) return;
  const thread = state.threads.find(x => x.id === p.threadId), title = thread?.name || '任务完成';
  try {
    new Notification('任务完成', {body: title, tag: `codex-turn-${p.turn?.id || Date.now()}`})
  } catch {}
}

function syncPermissionControl() {
  normalizePermissionMode();
  const selected = selectedPermission();
  $('#modeButton .control-label').textContent = state.planMode ? '计划模式' : selected.label;
  $('#modeButton').classList.toggle('active', state.planMode || state.permissionMode !== 'default');
  renderPermissionMenu()
}

function setPermissionMode(mode) {
  if (!permissionModeAvailable(mode)) return;
  const selected = permissionModeDefinition(mode);
  state.permissionMode = mode;
  localStorage.setItem('codex-webui-permission-mode', mode);
  syncPermissionControl();
  closePermissionMenu();
  toast(selected.label)
}

function openPermissionMenu() {
  closeModelMenu();
  syncPermissionControl();
  $('#permissionMenu').hidden = false;
  $('#modeButton').setAttribute('aria-expanded', 'true')
}

function closePermissionMenu() {
  const menu = $('#permissionMenu');
  menu.hidden = true;
  $('#modeButton').setAttribute('aria-expanded', 'false')
}

function togglePermissionMenu() {
  if ($('#permissionMenu').hidden) openPermissionMenu(); else closePermissionMenu()
}

function choosePermissionMode(mode) {
  closePermissionMenu();
  if (mode === 'full-access' && state.permissionMode !== 'full-access') {
    const dialog = $('#fullAccessDialog');
    if (!dialog.open) dialog.showModal();
    return
  }
  setPermissionMode(mode)
}

export {
  closeModelMenu,
  closePermissionMenu,
  loadPermissionProfiles,
  maybeNotifyTaskCompleted,
  openModelMenu,
  permissionThreadPolicy,
  permissionTurnPolicy,
  renderContextUsage,
  renderModelMenuMain,
  renderModels,
  renderPermissionMenu,
  selectedPermission,
  setPermissionMode,
  setPermissionProfiles,
  setTaskNotifyEnabled,
  syncModelLabel,
  syncPermissionControl,
  syncTaskNotifySettings,
  toggleModelMenu,
  togglePermissionMenu
};
