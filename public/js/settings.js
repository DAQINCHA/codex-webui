import { codexIconSvg } from "../codex-icons.js";
import { themeButtonState } from "../i18n.js";
import { createLatestRequestGate } from "../ui-core.js";
import { $, state } from "./context.js";
import { syncPermissionControl } from "./models.js";

const accountRequestGate = createLatestRequestGate();
async function loadAccount(refresh = false) {
  const requestId = accountRequestGate.next();
  try {
    const response = await fetch(`/api/account${refresh ? '?refresh=1' : ''}`, {cache: 'no-store'}), account = await response.json();
    if (!response.ok) throw new Error(account.error || '无法加载账号');
    if (!accountRequestGate.isCurrent(requestId)) return;
    renderAccount(account);
  } catch {
    if (accountRequestGate.isCurrent(requestId)) {
      renderAccount({displayName: null, avatarUrl: null, planType: null, initials: '?'});
    }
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

export { loadAccount, renderAccount, toggleAccountMenu };
