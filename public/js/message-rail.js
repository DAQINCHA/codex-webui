import { $, state } from "./context.js";
import { stopHistoryAnchor } from "./history.js";
import { activeTurnId } from "./sync.js";

const jumpInset = 18;

function preview(target) {
  if (target.classList.contains('load-older')) return target.textContent;
  const text = target.querySelector('.user-message').textContent.replace(/\s+/g, ' ').trim();
  return text.length > 120 ? text.slice(0, 120) + '…' : text || '（图片消息）';
}

export function initMessageRail() {
  const root = $('#conversation'), rail = $('#messageRail');
  const ticks = rail.querySelector('.rail-ticks'), tip = rail.querySelector('.rail-tip');
  let targets = [], active = null;

  function clearPreview() {
    active?.classList.remove('hot');
    active = null;
    tip.hidden = true;
  }

  function showPreview(tick, target) {
    clearPreview();
    active = tick;
    tick.classList.add('hot');
    tip.textContent = preview(target);
    tip.hidden = false;
    const rect = tick.getBoundingClientRect(), bounds = rail.getBoundingClientRect();
    const top = rect.top - bounds.top + (rect.height - tip.offsetHeight) / 2;
    tip.style.top = Math.round(Math.max(0, Math.min(top, bounds.height - tip.offsetHeight))) + 'px';
  }

  function jump(target) {
    if (!root.contains(target)) return;
    if (target.classList.contains('load-older')) return target.click();
    stopHistoryAnchor();
    const top = root.scrollTop + target.getBoundingClientRect().top - root.getBoundingClientRect().top - jumpInset;
    state.readingHistory = root.scrollHeight - root.clientHeight - top >= 80;
    // 实时输出和向上翻页会重新定位滚动条，此时直接跳到目标。
    const instant = activeTurnId() || (state.turnWindow && top < 240) || matchMedia('(prefers-reduced-motion: reduce)').matches;
    root.scrollTo({top, behavior:instant ? 'instant' : 'smooth'});
  }

  function render() {
    // 按实际显示顺序收集，包含执行中追加的要求，同一轮可以有多条。
    const next = [...root.querySelectorAll(':scope > .load-older, .user-turn')];
    if (next.length === targets.length && next.every((target, i) => targets[i] === target)) return;
    const focusIndex = [...ticks.children].indexOf(document.activeElement);
    const focused = targets[focusIndex];
    clearPreview();
    targets = next;
    rail.hidden = !targets.length;
    ticks.replaceChildren(...targets.map(target => {
      const tick = document.createElement('button');
      const older = target.classList.contains('load-older');
      tick.type = 'button';
      tick.className = older ? 'rail-older' : 'rail-tick';
      tick.setAttribute('aria-label', older ? '加载更早的消息' : '跳转到消息，' + preview(target));
      tick.tabIndex = -1;
      tick.onpointerenter = () => showPreview(tick, target);
      tick.onfocus = () => {
        if (tick.matches(':focus-visible')) showPreview(tick, target);
      };
      tick.onpointerleave = tick.onblur = clearPreview;
      tick.onclick = () => jump(target);
      return tick;
    }));
    if (!targets.length) return;
    const restore = focused && ticks.children[targets.indexOf(focused)];
    (restore || ticks.lastElementChild).tabIndex = 0;
    restore?.focus({preventScroll:true});
  }

  ticks.onkeydown = event => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const tick = event.target;
    const next = {ArrowUp:tick.previousElementSibling, ArrowDown:tick.nextElementSibling,
      Home:ticks.firstElementChild, End:ticks.lastElementChild}[event.key];
    if (!next) return;
    event.preventDefault();
    ticks.querySelector('[tabindex="0"]').tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  };
  addEventListener('keydown', event => {
    if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.defaultPrevented || event.isComposing) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (!targets.length || root.closest('[inert]') || $('dialog[open]') ||
        document.activeElement?.closest('input, textarea, select, [contenteditable], aside, .composer-dock')) return;
    const line = root.getBoundingClientRect().top + jumpInset;
    const target = event.key === 'ArrowUp'
      ? targets.findLast(node => node.classList.contains('load-older') || node.getBoundingClientRect().top < line - 1)
      : targets.find(node => node.classList.contains('user-turn') && node.getBoundingClientRect().top > line + 1);
    if (!target) return;
    event.preventDefault();
    jump(target);
  });

  // 只响应消息的增删和排序，忽略逐字输出的正文变化。
  new MutationObserver(records => {
    if (records.some(({target}) => target === root || target.classList.contains('turn-event-stream'))) render();
  }).observe(root, {childList:true, subtree:true});
  render();
}
