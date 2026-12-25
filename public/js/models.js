import { codexIcon, codexIconSvg } from "../codex-icons.js";
import { createLatestRequestGate, createModelPreferences } from "../ui-core.js";
import { $, escapeHtml, state, toast } from "./context.js";
import { rpc } from "./bridge.js";
import { rememberedThreadId } from "./threads.js";

const modelPreferences = createModelPreferences(localStorage, () => toast('浏览器无法保存模型设置，刷新后可能丢失。', 5200));
// 启动时模型列表可能先于上次会话的历史记录返回。
const modelThreadId = () => state.active?.id ?? rememberedThreadId;
const permissionProfileRequestGate = createLatestRequestGate();
let permissionProfilesCwd;
const reasoningLabels = {none: '无', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', ultra: '极限', persistent: '持续'};
const reasoningDetails = {ultra: '自动调度子代理', persistent: '长时间自主执行'};

function reasoningLabel(value, compact = false) {
  const label = reasoningLabels[value] || String(value || '中');
  const detail = reasoningDetails[value];
  return !compact && detail ? `${label}（${detail}）` : label
}

function modelDisplay(model, stripPrefix = false) {
  const value = String(model?.displayName || model?.model || state.selectedModel || '选择模型').trim();
  if (!stripPrefix) return value;
  return value.replace(/^GPT-/i, '').trim() || value
}

function selectedModel() {
  return state.models.find(x => x.model === state.selectedModel)
}

function renderModels(options) {
  const {model, effort, efforts} = modelPreferences.load(state.models, modelThreadId(), options);
  state.selectedModel = model;
  const select = $('#effortSelect');
  select.replaceChildren();
  for (const value of efforts) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = reasoningLabel(value);
    option.selected = value === effort;
    select.append(option);
  }
  syncModelLabel();
  if (!$('#modelMenu').hidden) renderModelMenuMain();
}

export function saveThreadModel(threadId, options) {
  modelPreferences.save(threadId, {model: state.selectedModel, effort: $('#effortSelect').value}, options);
}

export function deleteThreadModel(threadId) {
  modelPreferences.remove(threadId);
}

function chooseModel(model) {
  closeModelMenu();
  renderModels({model, previousEffort: $('#effortSelect').value});
  toast(`模型：${modelDisplay(selectedModel())}`);
  saveThreadModel(modelThreadId(), {manual: true});
}

function syncModelLabel() {
  const model = selectedModel();
  const compact = document.documentElement.classList.contains('mobile-device');
  $('#modelLabel').textContent = modelDisplay(model, compact);
  $('#effortLabel').textContent = reasoningLabel($('#effortSelect').value, true)
}

window.addEventListener('codex-webui:layout-change', () => {
  if (state.models.length) syncModelLabel();
});

export function updateContextUsage(threadId, tokenUsage) {
  if (!threadId) return;
  if (tokenUsage === null) {
    state.tokenUsage.delete(threadId);
  } else {
    const contextWindow = tokenUsage?.modelContextWindow, usedTokens = tokenUsage?.last?.totalTokens;
    if (!Number.isFinite(contextWindow) || contextWindow <= 0 || !Number.isFinite(usedTokens) || usedTokens < 0) return;
    const percent = Math.min(100, usedTokens / contextWindow * 100);
    state.tokenUsage.set(threadId, {contextWindow, usedTokens, percent});
  }
  if (threadId === state.active?.id) renderContextUsage();
}

function renderContextUsage() {
  const indicator = $('#contextUsage');
  const threadId = state.active?.id;
  const usage = state.tokenUsage.get(threadId);
  const rounded = usage ? Math.round(usage.percent) : null;
  const summary = usage
    ? `已用 ${rounded}%，剩余 ${100 - rounded}%\n${usage.usedTokens.toLocaleString('zh-CN')} / ${usage.contextWindow.toLocaleString('zh-CN')} tokens`
    : '暂未收到当前会话的上下文用量';
  indicator.hidden = !threadId;
  $('#contextUsageLabel').textContent = usage ? rounded + '%' : '—';
  indicator.style.setProperty('--context-percent', String(usage?.percent ?? 0));
  indicator.classList.toggle('high', usage?.percent >= 80);
  indicator.setAttribute('aria-label', '上下文用量，' + summary);
  indicator.dataset.tooltip = '上下文用量\n' + summary;
  if ($('#usageDialog').open) {
    $('#usageThread').hidden = !threadId;
    $('#usageThreadId').textContent = threadId || '';
    $('#usageContext').textContent = summary;
  }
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
    button.innerHTML = `<span>${escapeHtml(option.textContent)}</span><span class="model-check">${option.selected ? codexIcon('check') : ''}</span>`;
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
  syncModelLabel();
  closeModelMenu();
  toast(`思考强度：${reasoningLabel(value)}`);
  saveThreadModel(modelThreadId(), {manual: true});
}

$('#effortSelect').onchange = event => chooseEffort(event.target.value);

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
    icon: 'shieldCheck',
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
  // Account type is loaded asynchronously. Do not forget the saved
  // auto-review choice while waiting for the first account response.
  if (!state.account && state.permissionMode === 'guardian-approvals') return;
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

async function loadPermissionProfiles({refresh = false} = {}) {
  if (!state.connected || state.config.team) return;
  const cwd = permissionProfileCwd();
  if (!refresh && cwd === permissionProfilesCwd) return;
  // null is a projectless task. undefined means no successful or pending request.
  permissionProfilesCwd = cwd;
  const requestId = permissionProfileRequestGate.next();
  try {
    const result = await rpc('permissionProfile/list', {cwd, limit: 100});
    if (permissionProfileRequestGate.isCurrent(requestId)) setPermissionProfiles(result.data || [])
  } catch {
    if (!permissionProfileRequestGate.isCurrent(requestId)) return;
    permissionProfilesCwd = undefined;
    setPermissionProfiles([])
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

function syncPermissionControl() {
  const selected = selectedPermission();
  const current = state.planMode ? {mode: 'plan', icon: 'list', label: '计划模式'} : selected;
  const button = $('#modeButton');
  button.dataset.permissionMode = current.mode;
  $('#modeIcon').innerHTML = codexIconSvg(current.icon);
  button.querySelector('.control-label').textContent = current.label;
  button.classList.toggle('active', current.mode !== 'default');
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
  loadPermissionProfiles();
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
  syncModelLabel,
  syncPermissionControl,
  toggleModelMenu,
  togglePermissionMenu
};
