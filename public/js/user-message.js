import { codexIcon } from "../codex-icons.js";
import { toast } from "./context.js";

async function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  // 局域网 HTTP 页面可能没有 Clipboard API。
  const focused = document.activeElement;
  const field = document.createElement('textarea');
  field.readOnly = true;
  field.value = text;
  field.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0;pointer-events:none';
  document.body.append(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('复制失败');
  } finally {
    field.remove();
    focused?.focus({preventScroll:true});
  }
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
  let reset;
  button.onclick = async () => {
    try {
      await copyText(message.textContent);
      clearTimeout(reset);
      button.innerHTML = codexIcon('check');
      reset = setTimeout(() => { button.innerHTML = codexIcon('copy') }, 1400);
    } catch {
      toast('复制失败，请选中消息手动复制');
    }
  };
  row.append(message, button);
  return row;
}
