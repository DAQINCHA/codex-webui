import { codexIconSvg } from "../codex-icons.js";
import { themeButtonState } from "../i18n.js";
import { createLatestRequestGate } from "../ui-core.js";
import { rpc } from "./bridge.js";
import { $, state } from "./context.js";
import { syncPermissionControl } from "./models.js";

const accountRequestGate = createLatestRequestGate();
const accountUsageRequestGate = createLatestRequestGate();
let accountUsageRefreshTimer;

async function loadAccount(refresh = false) {
  const requestId = accountRequestGate.next();
  accountUsageRequestGate.next();
  clearTimeout(accountUsageRefreshTimer);
  if ($('#usageDialog').open) $('#usageDetails').textContent = '正在读取额度…';
  try {
    const response = await fetch(`/api/account${refresh ? '?refresh=1' : ''}`, {cache: 'no-store'}), account = await response.json();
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
  const dialog = $('#usageDialog');
  if (!dialog.open || document.hidden) return;
  clearTimeout(accountUsageRefreshTimer);
  const requestId = accountUsageRequestGate.next();
  const detail = $('#usageDetails');
  if (!state.connected) {
    detail.textContent = '等待连接 Codex…';
    return;
  }
  if (state.account?.type === 'apiKey') {
    detail.textContent = 'API 密钥模式不提供订阅额度';
    return;
  }
  if (!detail.hasChildNodes()) detail.textContent = '正在读取额度…';
  const current = () => dialog.open && accountUsageRequestGate.isCurrent(requestId);
  try {
    const usage = await rpc('account/rateLimits/read');
    if (current()) renderAccountUsage(usage);
  } catch {
    if (current()) detail.textContent = '暂时无法读取额度，请稍后重试';
  }
}

function scheduleAccountUsageRefresh() {
  if (!$('#usageDialog').open || document.hidden) return;
  clearTimeout(accountUsageRefreshTimer);
  accountUsageRefreshTimer = setTimeout(loadAccountUsage, 500);
}

function renderAccountUsage(usage) {
  const detail = $('#usageDetails');
  detail.replaceChildren();
  const limits = usage?.rateLimits;
  const windows = [limits?.primary, limits?.secondary].filter(item => Number.isFinite(item?.usedPercent));
  if (!windows.length) {
    detail.textContent = '暂无可用额度数据';
    return;
  }
  if (usage.recordedAt) {
    const source = document.createElement('small');
    source.textContent = 'Codex 最近记录 · ' + new Date(usage.recordedAt).toLocaleString('zh-CN');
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
    label.textContent = name + '剩余 ' + percent.format(remaining / 100);
    line.append(label);
    if (limit.resetsAt) {
      const time = document.createElement('small');
      time.textContent = new Date(limit.resetsAt * 1000).toLocaleString('zh-CN') + ' 重置';
      line.append(time);
    }
    detail.append(line);
  }
}

function renderAccount(account) {
  state.account = account;
  const available = account?.type === 'chatgpt' && !account.remote;
  const button = $('#accountButton');
  button.hidden = !available;
  syncPermissionControl();
  if (!available) {
    toggleAccountMenu(false);
    return;
  }
  const name = account.displayName === 'Profile' ? 'Codex 账号' : account.displayName?.trim() || 'Codex';
  $('#accountMenuName').textContent = name;
  $('#accountMenuSubtitle').textContent = account.planType || 'Codex 账号';
  button.title = name;
  const avatars = [$('#accountMenuAvatar'), $('#accountAvatar')];
  for (const avatar of avatars) {
    avatar.classList.add('account-initials');
    avatar.textContent = account.initials || name.slice(0,1);
  }
  if (!account.avatarUrl?.startsWith('/api/account/avatar')) return;
  const image = new Image();
  image.alt = '';
  image.onload = () => {
    if (account !== state.account) return;
    for (const avatar of avatars) {
      avatar.classList.remove('account-initials');
      avatar.replaceChildren(image.cloneNode());
    }
  };
  image.src = account.avatarUrl + '?v=' + Date.now();
}

function toggleAccountMenu(force) {
  const menu = $('#accountMenu');
  const open = force ?? menu.hidden;
  menu.hidden = !open;
  $('#accountButton').setAttribute('aria-expanded', String(open));
}

export function initAppearance() {
  const button = $('#cycleTheme');
  const storageKey = 'webui-theme';
  function render() {
    const {icon, title} = themeButtonState(localStorage.getItem(storageKey));
    button.innerHTML = codexIconSvg(icon);
    button.title = title;
    button.setAttribute('aria-label', title);
    window.applyAppearance();
  }
  button.onclick = () => {
    const {next} = themeButtonState(localStorage.getItem(storageKey));
    localStorage.setItem(storageKey, next);
    render();
  };
  window.addEventListener('storage', event => {
    if (event.key === storageKey || event.key === null) render();
  });
  render();
}

export { accountUsageRefreshTimer, loadAccount, renderAccount, scheduleAccountUsageRefresh, toggleAccountMenu };
