import { codexIcon } from "../codex-icons.js";
import { taskNotificationThread } from "../codex-surfaces.js";
import { rpc } from "./bridge.js";
import { $, scrollBottom, state } from "./context.js";
import { openThread } from "./history.js";
import { setMobileSidebarOpen, setSidePanelOpen, setSummaryPanelOpen } from "./panels.js";
import { threadWorkspaceName, titleOf } from "./threads.js";

const preferenceKeys = {
  notifyBanner: 'codex-webui-task-banner',
  notifySound: 'codex-webui-task-sound',
  notifySystem: 'codex-webui-task-notify'
};
const AudioEngine = window.AudioContext || window.webkitAudioContext;
const nativeNotifications = window.Notification?.codexShell === true;
let audio;

// 浏览器刷新后需要先有一次用户操作，才能在任务完成时直接播放。
async function unlockSound() {
  if (!audio || audio.state === 'closed') audio = new AudioEngine();
  if (audio.state !== 'running') await audio.resume();
}

function playSound(failed) {
  if (audio?.state !== 'running') return;
  const start = audio.currentTime;
  const notes = failed ? [523, 392] : [659, 880];
  notes.forEach((frequency, index) => {
    const time = start + index * 0.13;
    const oscillator = audio.createOscillator(), gain = audio.createGain();
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(0.085, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.38);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(time);
    oscillator.stop(time + 0.4);
  });
}

export function syncTaskNotifySettings() {
  const banner = $('#notifyBanner'), sound = $('#notifySound'), system = $('#notifySystem');
  const supported = (nativeNotifications || window.isSecureContext) && typeof window.Notification?.requestPermission === 'function';
  banner.checked = localStorage.getItem(preferenceKeys.notifyBanner) !== 'false';
  sound.disabled = $('#previewSound').disabled = !AudioEngine;
  sound.checked = !sound.disabled && localStorage.getItem(preferenceKeys.notifySound) === 'true';
  if (!sound.checked && audio && !$('#notificationDialog').open) {
    void audio.close().catch(() => {});
    audio = null;
  }
  if (!AudioEngine) $('#notifySoundHint').textContent = '此浏览器不支持提示音';
  system.disabled = !supported || Notification.permission === 'denied';
  system.checked = supported && Notification.permission === 'granted' && localStorage.getItem(preferenceKeys.notifySystem) !== 'false';
  $('#notifySystemHint').textContent = !nativeNotifications && !window.isSecureContext ? '需要通过 HTTPS 或本机地址访问'
    : !supported ? '此浏览器不支持系统通知'
    : system.disabled && nativeNotifications ? '请在 Mac 系统设置的「通知」中允许 Codex WebUI 发送通知'
    : system.disabled ? '请在浏览器的网站设置中允许通知'
    : nativeNotifications ? '切换到其他窗口时在 Mac 上提醒'
    : '切换到其他窗口或标签页时提醒';
  $('#taskNotifications').dataset.enabled = String(banner.checked || sound.checked || system.checked);
  if (!banner.checked) $('#taskBanners').replaceChildren();
}

export function initTaskNotifications() {
  if (nativeNotifications) window.addEventListener('codex-shell-permission', syncTaskNotifySettings);
  const status = $('#notifyStatus');
  $('#taskNotifications').onclick = () => {
    status.textContent = '';
    syncTaskNotifySettings();
    $('#notificationDialog').showModal();
  };
  $('#notificationDialog').onclose = syncTaskNotifySettings;
  const audioError = () => { status.textContent = '无法播放提示音，请检查浏览器的声音权限。' };
  $('#previewSound').onclick = async () => {
    status.textContent = '';
    try {
      await unlockSound();
      playSound(false);
    } catch { audioError() }
  };
  for (const [id, key] of Object.entries(preferenceKeys)) {
    const input = $('#' + id);
    input.onchange = async () => {
      status.textContent = '';
      if (id === 'notifySystem' && input.checked && Notification.permission === 'default') {
        input.disabled = true;
        try { await Notification.requestPermission() } catch {}
        input.checked = Notification.permission === 'granted';
        if (!input.checked) status.textContent = nativeNotifications ? '未获得 Mac 通知权限。' : '未获得浏览器通知权限。';
      }
      if (id === 'notifySound' && input.checked) void unlockSound().catch(audioError);
      try { localStorage.setItem(key, String(input.checked)) }
      catch { status.textContent = '无法保存设置，请检查浏览器存储权限。' }
      syncTaskNotifySettings();
    };
  }
  function enableAudioOnGesture() {
    if ($('#notifySound').checked && audio?.state !== 'running') void unlockSound().catch(audioError);
  }
  document.addEventListener('pointerup', enableAudioOnGesture, true);
  document.addEventListener('keydown', enableAudioOnGesture, true);
  window.addEventListener('storage', event => {
    if (!event.key || Object.values(preferenceKeys).includes(event.key)) syncTaskNotifySettings();
  });
  syncTaskNotifySettings();
}

function visitThread(id) {
  setMobileSidebarOpen(false);
  if ($('#sidePanel').getAttribute('aria-modal') === 'true') setSidePanelOpen(false);
  if ($('#summaryPanel').getAttribute('aria-modal') === 'true') setSummaryPanelOpen(false);
  if (state.active?.id !== id) return openThread(id, {id});
  state.readingHistory = false;
  scrollBottom();
}

function showBanner(threadId, label, title, failed) {
  const list = $('#taskBanners'), row = document.createElement('div');
  row.className = 'task-banner' + (failed ? ' failed' : '');
  row.innerHTML = `<button type="button" class="task-banner-open">
    ${codexIcon(failed ? 'triangleAlert' : 'check')}<span><strong></strong><small></small></span>
  </button><button type="button" class="icon-button" aria-label="关闭通知">${codexIcon('x')}</button>`;
  row.querySelector('strong').textContent = label;
  row.querySelector('small').textContent = title;
  row.querySelector('.task-banner-open').title = label + '\n' + title;
  row.querySelector('.task-banner-open').onclick = () => {
    row.remove();
    visitThread(threadId);
  };
  row.querySelector('.icon-button').onclick = () => row.remove();
  list.prepend(row);
  if (list.children.length > 3) list.lastElementChild.remove();
  let timer;
  const pause = () => clearTimeout(timer);
  const dismiss = () => {
    pause();
    timer = setTimeout(() => row.remove(), 7000);
  };
  row.onpointerenter = pause;
  row.onpointerleave = dismiss;
  row.addEventListener('focusin', pause);
  row.addEventListener('focusout', dismiss);
  // 局域网 HTTP 无系统通知时，保留横幅直到用户切回页面。
  if (document.hidden) document.addEventListener('visibilitychange', dismiss, {once:true});
  else dismiss();
}

// 同一个任务会广播到每个标签页。仅记最近的编号，让前台页面优先处理。
const recentTurns = new Set();
function claimTurn(id) {
  if (recentTurns.has(id)) return false;
  recentTurns.add(id);
  if (recentTurns.size > 32) recentTurns.delete(recentTurns.values().next().value);
  const key = 'codex-webui-notified-turns';
  try {
    const recent = JSON.parse(localStorage.getItem(key) || '[]');
    if (recent.includes(id)) return false;
    localStorage.setItem(key, JSON.stringify([...recent.slice(-31), id]));
  } catch {}
  return true;
}

export async function notifyTaskCompleted(params) {
  const {threadId, turn} = params;
  if ($('#taskNotifications').dataset.enabled !== 'true' || state.sideTasks.has(threadId)) return;
  const cached = state.active?.id === threadId ? state.active : state.threads.find(t => t.id === threadId);
  const thread = await taskNotificationThread(params, rpc, cached);
  if (!thread) return;
  const id = thread.id + ':' + turn.id;
  const failed = turn.status === 'failed';
  const workspace = threadWorkspaceName(thread);
  const label = (failed ? '任务失败' : '任务完成') + ' · ' + workspace;
  const title = thread.name?.trim() || '新对话';
  function deliver() {
    if ($('#taskNotifications').dataset.enabled !== 'true' || state.sideTasks.has(threadId) || !claimTurn(id)) return;
    if ($('#notifySound').checked) {
      try { playSound(failed) } catch {}
    }
    if ($('#notifySystem').checked && (!document.hasFocus() || document.hidden)) {
      try {
        // 锁屏通知只展示标题，不拿首条消息正文当作替代。
        const notice = new Notification(label, {body: title, tag: 'codex-turn-' + id, silent: true});
        notice.onclick = () => {
          notice.close();
          window.focus();
          visitThread(threadId);
        };
        return;
      } catch {}
    }
    if ($('#notifyBanner').checked) showBanner(threadId, label, thread.name || thread.preview ? titleOf(thread) : title, failed);
  }
  const delay = document.hidden ? 300 : document.hasFocus() ? 0 : 100;
  setTimeout(() => {
    if (navigator.locks) void navigator.locks.request('codex-webui-notifications', deliver).catch(deliver);
    else deliver();
  }, delay);
}
