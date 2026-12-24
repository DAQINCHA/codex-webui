import { $, state, toast } from "./context.js";
import { userInputSummary } from "./attachments.js";
import { historyPage, loadOlderTurns, stopHistoryAnchor } from "./history.js";
import { activeThreadSyncGeneration, activeTurnId } from "./sync.js";

const jumpInset = 18;
let jumpId = 0, renderAfterJump;

// 刻度和搜索共用一个跳转。连续翻页时暂缓重画刻度，新跳转会取消旧定位。
export async function loadTurnForJump(turnId) {
  const request = ++jumpId, generation = activeThreadSyncGeneration;
  const history = state.turnWindow, rail = $('#messageRail');
  rail.setAttribute('aria-busy', 'true');
  try {
    while (request === jumpId && generation === activeThreadSyncGeneration) {
      const turn = state.active?.turns?.find(turn => turn.id === turnId);
      if (turn) return turn;
      if (!history || history !== state.turnWindow) {
        toast('未找到这条历史消息');
        return;
      }
      if (!await loadOlderTurns(history)) return;
    }
  } finally {
    if (request === jumpId) {
      rail.removeAttribute('aria-busy');
      renderAfterJump?.();
    }
  }
}

function excerpt(value) {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > 120 ? text.slice(0, 120) + '…' : text || '（图片消息）';
}

function preview(target) {
  if (target.turnId) return target.label;
  if (target.classList.contains('load-older')) return target.textContent;
  return excerpt(target.querySelector('.user-message').textContent || target.querySelector('.attachment-card')?.title || '');
}

// 首屏已有完整消息。旧记录只保留定位信息和预览，不提前渲染工具输出或图片。
async function readMessageIndex(history) {
  const pages = [];
  let cursor = history.cursor;
  while (cursor && state.turnWindow === history) {
    const page = await historyPage(history.threadId, cursor, 'summary');
    if (state.turnWindow !== history) return;
    const entries = [];
    for (const turn of page.turns) {
      let ordinal = 0;
      for (const item of turn.items || []) {
        if (item.type !== 'userMessage') continue;
        const text = userInputSummary(item.content);
        entries.push({turnId:turn.id, itemId:item.id, ordinal:ordinal++, label:excerpt(text)});
      }
    }
    pages.push(entries);
    cursor = page.nextCursor;
  }
  return pages.reverse().flat();
}

export function initMessageRail() {
  const root = $('#conversation'), rail = $('#messageRail');
  const ticks = rail.querySelector('.rail-ticks'), tip = rail.querySelector('.rail-tip');
  let targets = [], active = null;
  let indexedHistory = null, earlier = null;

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

  async function jump(target) {
    if (target.turnId) {
      if (!await loadTurnForJump(target.turnId)) return;
      const message = state.items.get(target.itemId);
      target = message?.dataset.userTurnId === target.turnId ? message :
        root.querySelectorAll(`.user-turn[data-user-turn-id="${CSS.escape(target.turnId)}"]`)[target.ordinal];
      if (!target) return toast('未找到这条历史消息');
    } else {
      jumpId++;
      if (rail.hasAttribute('aria-busy')) {
        rail.removeAttribute('aria-busy');
        render();
      }
    }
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
    const history = state.turnWindow;
    // 一次跳转可能跨多页，保持鼠标下的刻度不动，结束时再统一更新。
    if (history && history === indexedHistory && rail.hasAttribute('aria-busy')) return;
    if (indexedHistory !== history) {
      indexedHistory = history;
      earlier = null;
      if (history && matchMedia('(hover:hover)').matches) {
        readMessageIndex(history).then(entries => {
          if (state.turnWindow !== history || !entries?.length) return;
          earlier = entries;
          render();
        }).catch(() => {
          // 不支持摘要或读取失败时保留手动翻页入口。
        });
      }
    }
    // 按实际显示顺序收集，包含执行中追加的要求，同一轮可以有多条。
    const loaded = [...root.querySelectorAll('.user-turn')];
    const known = new Set(loaded.map(node => node.dataset.userTurnId));
    const prefix = earlier ? earlier.filter(entry => !known.has(entry.turnId)) : history ? [history.button] : [];
    const next = prefix.concat(loaded);
    if (next.length === targets.length && next.every((target, i) => targets[i] === target)) return;
    const focusIndex = [...ticks.children].indexOf(document.activeElement);
    const focused = targets[focusIndex];
    clearPreview();
    targets = next;
    rail.hidden = !targets.length;
    ticks.replaceChildren(...targets.map(target => {
      const tick = document.createElement('button');
      const older = target === history?.button;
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
      ? targets.findLast(node => node.turnId || node.classList.contains('load-older') || node.getBoundingClientRect().top < line - 1)
      : targets.find(node => !node.turnId && node.classList.contains('user-turn') && node.getBoundingClientRect().top > line + 1);
    if (!target) return;
    event.preventDefault();
    jump(target);
  });

  // 只响应消息的增删和排序，忽略逐字输出的正文变化。
  new MutationObserver(records => {
    if (records.some(({target}) => target === root || target.classList.contains('turn-event-stream'))) render();
  }).observe(root, {childList:true, subtree:true});
  renderAfterJump = render;
  render();
}
