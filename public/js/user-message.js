import { codexIcon, codexIconSvg } from "../codex-icons.js";
import { toast } from "./context.js";

export async function copyText(text, button) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  // 局域网 HTTP 页面可能没有 Clipboard API。
  const focused = document.activeElement;
  const field = document.createElement('textarea');
  field.readOnly = true;
  field.value = text;
  field.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0;pointer-events:none';
  (button.closest('dialog[open]') || document.body).append(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('复制失败');
  } finally {
    field.remove();
    focused?.focus({preventScroll:true});
  }
}

const copyTimers = new WeakMap();

export async function copyMessageText(button, text) {
  const icon = button.querySelector('.icon-slot');
  const label = button.querySelector('[aria-live]');
  try {
    await copyText(text, button);
    icon.innerHTML = codexIconSvg('check');
    if (label) label.textContent = '已复制';
  } catch {
    if (!label) return toast('复制失败，请选中消息手动复制');
    icon.innerHTML = codexIconSvg('triangleAlert');
    label.textContent = '复制失败，请手动复制';
  }
  clearTimeout(copyTimers.get(button));
  copyTimers.set(button, setTimeout(() => {
    icon.innerHTML = codexIconSvg('copy');
    if (label) label.textContent = '复制';
  }, 1600));
}

export function createUserMessage(text = '') {
  const row = document.createElement('div');
  row.className = 'user-message-row';
  const message = document.createElement('div');
  message.className = 'user-message';
  message.textContent = text;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-button small user-message-copy';
  button.title = '复制消息';
  button.setAttribute('aria-label', button.title);
  button.innerHTML = codexIcon('copy');
  button.onclick = () => copyMessageText(button, message.textContent);
  row.append(message, button);
  return row;
}
