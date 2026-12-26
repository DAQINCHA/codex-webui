import { apiPath } from './access.js';
import { codexIcon, codexIconSvg } from "../codex-icons.js";
import { accountPlanLabel, themeButtonState, themes } from "../i18n.js";
import { createLatestRequestGate } from "../ui-core.js";
import { rpc } from "./bridge.js";
import { $, state, toast } from "./context.js";
import { copyText } from "./user-message.js";
import { syncPermissionControl } from "./models.js";

const accountRequestGate = createLatestRequestGate();
const accountUsageRequestGate = createLatestRequestGate();
let accountUsageRefreshTimer;

function visibleUsageDetails() {
  if ($('#usageDialog').open) return $('#usageDetails');
  return $('#toolsMenu').hidden ? null : $('#sidebarUsageDetails');
}

async function loadAccount(refresh = false) {
  invalidateArchiveCount();
  const requestId = accountRequestGate.next();
  accountUsageRequestGate.next();
  clearTimeout(accountUsageRefreshTimer);
  const detail = visibleUsageDetails();
  if (detail) detail.textContent = '正在读取额度…';
  try {
    const response = await fetch(apiPath(`/api/account${refresh ? '?refresh=1' : ''}`), {cache: 'no-store'}), account = await response.json();
    if (!response.ok) throw new Error(account.error || '无法加载账号');
    if (!accountRequestGate.isCurrent(requestId)) return;
    renderAccount(account);
    loadAccountUsage();
  } catch {
    if (accountRequestGate.isCurrent(requestId)) {
      renderAccount({displayName: null, avatarUrl: null, planType: null, initials: '?'});
      loadAccountUsage();
    }
  }
}

export async function loadAccountUsage() {
  const detail = visibleUsageDetails();
  if (!detail || document.hidden) return;
  clearTimeout(accountUsageRefreshTimer);
  const requestId = accountUsageRequestGate.next();
  if (!state.connected) {
    detail.textContent = '等待连接 Codex…';
    return;
  }
  if (state.account?.type === 'apiKey') {
    detail.textContent = 'API 密钥模式不提供订阅额度';
    return;
  }
  if (!detail.hasChildNodes()) {
    const pending = document.createElement('span');
    pending.className = 'usage-loading';
    pending.textContent = '正在读取额度…';
    detail.append(pending);
  }
  const current = () => detail === visibleUsageDetails() && accountUsageRequestGate.isCurrent(requestId);
  try {
    const usage = await rpc('account/rateLimits/read');
    if (current()) renderAccountUsage(usage, detail);
  } catch {
    if (current()) detail.textContent = '暂时无法读取额度，请稍后重试';
  }
}

function scheduleAccountUsageRefresh() {
  if (!visibleUsageDetails() || document.hidden) return;
  clearTimeout(accountUsageRefreshTimer);
  accountUsageRefreshTimer = setTimeout(loadAccountUsage, 500);
}

function renderAccountUsage(usage, detail) {
  const compact = detail.id === 'sidebarUsageDetails';
  const formatTime = date => date.toLocaleString('zh-CN', compact
    ? {month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit'} : undefined);
  detail.replaceChildren();
  const limits = usage?.rateLimits;
  const windows = [limits?.primary, limits?.secondary].filter(item => Number.isFinite(item?.usedPercent));
  if (!windows.length) {
    detail.textContent = '暂无可用额度数据';
    return;
  }
  if (usage.recordedAt) {
    const source = document.createElement('small');
    source.textContent = (compact ? '最近记录 · ' : 'Codex 最近记录 · ') + formatTime(new Date(usage.recordedAt));
    detail.append(source);
  }
  const percent = new Intl.NumberFormat('zh-CN', {style:'percent', maximumFractionDigits:1});
  for (const [duration, name] of [[300, '5 小时'], [10080, '本周']]) {
    const limit = windows.find(item => item.windowDurationMins === duration);
    if (!limit) continue;
    const remaining = Math.max(0, Math.min(100, 100 - limit.usedPercent));
    const line = document.createElement('div');
    line.className = 'usage-detail';
    const label = document.createElement('strong');
    if (compact) {
      const bar = document.createElement('progress');
      bar.max = 100;
      bar.value = remaining;
      bar.setAttribute('aria-hidden', 'true');
      line.append(name, bar);
    }
    label.textContent = (compact ? '' : name + '剩余 ') + percent.format(remaining / 100);
    line.append(label);
    if (limit.resetsAt) {
      const time = document.createElement('small');
      time.textContent = formatTime(new Date(limit.resetsAt * 1000)) + ' 重置';
      line.append(time);
    }
    detail.append(line);
  }
}

function renderAccount(account) {
  state.account = account;
  syncPermissionControl();
  const button = $('#accountButton');
  button.hidden = true;
  $('#accountLogout').hidden = true;
  toggleAccountMenu(false);
  if (state.config.team || account?.type !== 'chatgpt' || account.avatarUrl !== '/api/account/avatar') return;

  // 只在真实头像加载成功后显示入口，失败时不占位。
  const image = new Image();
  image.alt = '';
  image.onload = () => {
    if (account !== state.account) return;
    const displayName = account.remote || account.displayName === 'Profile' ? '' : account.displayName?.trim();
    button.title = displayName || (account.remote ? '管理员' : 'Codex 账号');
    $('#accountMenuName').textContent = button.title;
    $('#accountMenuSubtitle').textContent = accountPlanLabel(account.planType);
    $('#accountMenuAvatar').replaceChildren(image.cloneNode());
    $('#accountAvatar').replaceChildren(image);
    $('#accountLogout').hidden = !!account.remote;
    button.hidden = false;
  };
  image.src = account.avatarUrl + '?v=' + Date.now();
}

function toggleAccountMenu(force) {
  const menu = $('#accountMenu');
  const open = force ?? menu.hidden;
  menu.hidden = !open;
  $('#accountButton').setAttribute('aria-expanded', String(open));
}

const archiveRequests = createLatestRequestGate();
let archiveCountExpires = 0;

export function invalidateArchiveCount() {
  archiveRequests.next();
  archiveCountExpires = 0;
  $('#archiveCount').textContent = '—';
  if (!$('#toolsMenu').hidden) loadArchiveCount();
}

async function loadArchiveCount() {
  if (!state.connected || Date.now() < archiveCountExpires) return;
  const request = archiveRequests.next();
  const ids = new Set(), cursors = new Set();
  let cursor = null;
  try {
    do {
      const page = await rpc('thread/list', {archived:true, cursor, limit:100, sortKey:'updated_at', sortDirection:'desc'});
      if (!archiveRequests.isCurrent(request) || $('#toolsMenu').hidden) return;
      for (const thread of page.data) ids.add(thread.id);
      cursor = page.nextCursor;
      if (cursor && cursors.has(cursor)) throw new Error('归档页无效');
      cursors.add(cursor);
    } while (cursor);
    $('#archiveCount').textContent = ids.size;
    archiveCountExpires = Date.now() + 30000;
  } catch {
    if (archiveRequests.isCurrent(request)) $('#archiveCount').textContent = '—';
  }
}

let openPicker, pickerTimer;

function setOpenPicker(next) {
  clearTimeout(pickerTimer);
  if (openPicker === next) return;
  const previous = openPicker;
  openPicker = next;
  for (const picker of [previous, next]) {
    if (!picker) continue;
    const options = picker.querySelector('.tool-options');
    options.hidden = picker !== next;
    picker.querySelector('button').setAttribute('aria-expanded', String(!options.hidden));
    options.dispatchEvent(new Event('toggle'));
  }
}

function initToolPicker(picker) {
  const trigger = picker.querySelector('button'), options = picker.querySelector('.tool-options');
  const inline = () => getComputedStyle(options).position !== 'absolute';
  picker.onpointerenter = event => {
    if (event.pointerType !== 'mouse' || inline()) return;
    clearTimeout(pickerTimer);
    // 斜着移向子菜单时，短暂经过相邻一行也能继续操作。
    if (openPicker && openPicker !== picker) pickerTimer = setTimeout(() => setOpenPicker(picker), 150);
    else setOpenPicker(picker);
  };
  picker.onpointerleave = event => {
    if (event.pointerType !== 'mouse' || inline()) return;
    clearTimeout(pickerTimer);
    if (!options.querySelector(':focus-visible')) pickerTimer = setTimeout(() => setOpenPicker(null), 180);
  };
  picker.onfocusout = event => {
    if (openPicker === picker && event.relatedTarget && !picker.contains(event.relatedTarget) && !inline()) {
      setOpenPicker(null);
    }
  };
  trigger.onclick = event => {
    setOpenPicker(event.detail && inline() && openPicker === picker ? null : picker);
    if (!event.detail) {
      const selected = options.querySelector('[aria-pressed=true]');
      (selected || options.querySelector('input:enabled, button:enabled'))?.focus();
    }
  };
}

export function closeToolsMenu() {
  if ($('#toolsMenu').hidden) return;
  setOpenPicker(null);
  $('#toolsMenu').hidden = true;
  $('#toolsButton').setAttribute('aria-expanded', 'false');
}

export function dismissMenuOutside(button, menu, close) {
  function dismiss(event) {
    if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) close();
  }
  document.addEventListener('click', dismiss, true);
  document.addEventListener('focusin', dismiss);
}

export function initToolsMenu() {
  const button = $('#toolsButton'), menu = $('#toolsMenu');
  for (const picker of menu.querySelectorAll('.tool-picker')) initToolPicker(picker);
  button.onclick = () => {
    if (!menu.hidden) return closeToolsMenu();
    toggleAccountMenu(false);
    menu.hidden = false;
    menu.scrollTop = 0;
    button.setAttribute('aria-expanded', 'true');
    $('#sidebarUsageDetails').replaceChildren();
    loadAccountUsage();
    loadArchiveCount();
  };
  dismissMenuOutside(button, menu, closeToolsMenu);
  $('#copyCliVersion').onclick = $('#cliVersionBadge').onclick = async event => {
    const version = $('#cliVersion').textContent;
    if (!version) return;
    const fromMenu = menu.contains(event.currentTarget);
    if (fromMenu) {
      closeToolsMenu();
      button.focus({preventScroll:true});
    }
    try {
      await copyText(version, fromMenu ? button : event.currentTarget);
      toast('版本号已复制');
    } catch {
      toast('复制失败，版本号为 ' + version);
    }
  };
  // 先把焦点交回工具按钮，弹窗关闭后就能回到可见的入口。
  menu.addEventListener('click', event => {
    if (event.target.closest('[aria-haspopup="dialog"]')) {
      closeToolsMenu();
      button.focus();
    }
  }, true);
  document.addEventListener('keydown', event => {
    if (menu.hidden || event.defaultPrevented) return;
    if (event.key === 'Escape' || (event.key === 'ArrowLeft' && openPicker)) {
      event.preventDefault();
      if (openPicker) {
        const trigger = openPicker.querySelector('button');
        setOpenPicker(null);
        trigger.focus();
      } else {
        closeToolsMenu();
        button.focus();
      }
    } else if (event.key === 'ArrowRight' && event.target.matches('.tool-picker > button')) {
      event.preventDefault();
      event.target.click();
    }
  });

  const theme = $('#cycleTheme'), options = $('#themeOptions');
  const storageKey = 'webui-theme';
  for (const {id, label, icon} of themes) {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'tool-row';
    option.value = id;
    option.innerHTML = codexIcon(icon) + label + codexIcon('check');
    option.onclick = () => {
      localStorage.setItem(storageKey, id);
      render();
      setOpenPicker(null);
      theme.focus();
    };
    options.append(option);
  }
  function render() {
    const {id, label, icon} = themeButtonState(localStorage.getItem(storageKey));
    $('#themeIcon').innerHTML = codexIconSvg(icon);
    $('#themeLabel').textContent = label;
    for (const option of options.children) option.setAttribute('aria-pressed', String(option.value === id));
    window.applyAppearance();
  }
  window.addEventListener('storage', event => {
    if (event.key === storageKey || event.key === null) render();
  });
  render();
}

export { accountUsageRefreshTimer, loadAccount, renderAccount, scheduleAccountUsageRefresh, toggleAccountMenu };
