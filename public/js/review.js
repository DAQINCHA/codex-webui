import { apiPath } from './access.js';
import { codexIcon } from "../codex-icons.js";
import {
  createReviewPreferences,
  parseUnifiedDiff,
  splitDiffHunk,
  unifiedDiffFromFileChanges
} from "../codex-surfaces.js";
import { $, escapeHtml, icons, state, toast } from "./context.js";
import { setSidePanelView } from "./panels.js";
import { shortPath } from "./threads.js";

const reviewPreferences = createReviewPreferences(JSON.parse(localStorage.getItem('codex-webui-review-preferences') || '{}'));
let reviewPatchState = 'undo';
let reviewFrame = null;

function resetReviewState() {
  state.turnDiffs.clear();
  state.activeReview = null;
  reviewPatchState = 'undo';
  $('#reviewTab').hidden = true;
  $('#changeList').replaceChildren();
  if (!$('#reviewPanelContent').hidden) setSidePanelView('launcher', '新标签页');
  renderChanges()
}

function diffForTurn(turnId) {
  return state.turnDiffs.get(turnId) || null
}

function recordTurnReview(turnId, raw, source = 'fileChange') {
  if (!turnId || !raw) return null;
  const review = parseUnifiedDiff(raw);
  if (!review.hasChanges) return null;
  review.turnId = turnId;
  review.source = source;
  state.turnDiffs.set(turnId, review);
  state.activeReview = review;
  $('#reviewTab').hidden = false;
  scheduleReviewRender();
  return review
}

function syncTurnReviewFromItems(turnId) {
  if (diffForTurn(turnId)?.source === 'native') return;
  const items = state.activityItems.get(turnId);
  const changes = items ? [...items.values()].flatMap(item =>
    item?.type === 'fileChange' && Array.isArray(item.changes) ? item.changes : []) : [];
  if (!recordTurnReview(turnId, unifiedDiffFromFileChanges(changes))) scheduleReviewRender();
}

function scheduleReviewRender() {
  if (reviewFrame !== null) return;
  // 刷新前面板仍显示上一次的差异，避免误撤销新一轮的内容。
  $('#reviewPatch').disabled = true;
  reviewFrame = requestAnimationFrame(renderChanges);
}

function saveReviewPreferences() {
  localStorage.setItem('codex-webui-review-preferences', JSON.stringify(reviewPreferences))
}

function reviewLineHtml(line) {
  if (!line) return '<div class="review-line empty"><span class="review-sign"></span><code></code></div>';
  return `<div class="review-line ${line.type}"><span class="review-sign">${line.type === 'add' ? '+' : line.type === 'delete' ? '−' : ' '}</span><code>${escapeHtml(line.text)}</code></div>`
}

function reviewHunkHtml(hunk) {
  if (reviewPreferences.mode === 'split') {
    return `<div class="review-split-lines">${splitDiffHunk(hunk).map(row => `<div class="review-split-row"><div class="review-side old">${reviewLineHtml(row.left)}</div><div class="review-side new">${reviewLineHtml(row.right)}</div></div>`).join('')}</div>`
  }
  return `<div class="review-lines">${hunk.lines.map(reviewLineHtml).join('')}</div>`
}

function syncReviewControls(review) {
  const has = !!review?.hasChanges;
  $('#reviewMode').disabled = !has;
  $('#reviewWrap').disabled = !has;
  $('#reviewExpand').disabled = !has;
  $('#reviewPatch').disabled = !has || !state.active?.id || !review?.turnId;
  $('#reviewMode').title = reviewPreferences.mode === 'unified' ? '切换到并排差异' : '切换到统一差异';
  $('#reviewWrap').title = reviewPreferences.wrap ? '关闭自动换行' : '启用自动换行';
  $('#reviewExpand').title = reviewPreferences.expanded ? '折叠所有差异' : '展开所有差异';
  $('#reviewPatch').title = reviewPatchState === 'undo' ? '撤销更改' : '重新应用更改';
  $('#reviewPatch').innerHTML = codexIcon(reviewPatchState === 'undo' ? 'undo' : 'redo')
}

function renderChanges() {
  if (reviewFrame !== null) cancelAnimationFrame(reviewFrame);
  reviewFrame = null;
  const list = $('#changeList'), review = state.activeReview || [...state.turnDiffs.values()].at(-1) || null;
  $('#changeCount').textContent = review?.hasChanges ? review.fileCount : state.changes.size;
  if ($('#sidePanel').hidden || $('#reviewPanelContent').hidden) return;
  list.dataset.mode = reviewPreferences.mode;
  list.classList.toggle('wrap', reviewPreferences.wrap);
  if (review?.hasChanges) {
    $('#changeSummary').textContent = `${review.fileCount} 个文件已更改`;
    $('#reviewStats').innerHTML = `<span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span>`;
    list.innerHTML = '';
    for (const file of review.files) {
      const section = document.createElement('section');
      section.className = 'review-file';
      section.dataset.path = file.path;
      section.innerHTML = `<button class="review-file-head" aria-expanded="${reviewPreferences.expanded}">${codexIcon('chevronDown', 'review-chevron')}<span class="review-file-name">${escapeHtml(shortPath(file.path))}</span><span class="review-file-stats"><span class="plus">+${file.linesAdded}</span><span class="minus">−${file.linesDeleted}</span></span></button><div class="review-hunks"${reviewPreferences.expanded ? '' : ' hidden'}></div>`;
      const body = section.querySelector('.review-hunks');
      for (const hunk of file.hunks) {
        const h = document.createElement('div');
        h.className = 'review-hunk';
        h.innerHTML = `<div class="review-hunk-head">${escapeHtml(hunk.header)}</div>${reviewHunkHtml(hunk)}`;
        body.append(h)
      }
      section.querySelector('.review-file-head').onclick = e => {
        const open = e.currentTarget.getAttribute('aria-expanded') === 'true';
        e.currentTarget.setAttribute('aria-expanded', String(!open));
        body.hidden = open
      };
      list.append(section)
    }
    syncReviewControls(review);
    return
  }
  $('#reviewStats').textContent = '';
  $('#changeSummary').textContent = state.changes.size ? `${state.changes.size} 个文件已更改`: '暂无更改';
  list.innerHTML = '';
  for (const [path, ch] of state.changes) {
    const el = document.createElement('div');
    el.className = 'change-item';
    el.innerHTML = `<div class="change-path">${icons.file}<span>${escapeHtml(shortPath(path))}</span></div><div class="change-stats"><span class="plus">+${ch.additions || 0}</span> <span class="minus">−${ch.deletions || 0}</span></div>`;
    list.append(el)
  }
  if (!state.changes.size) list.innerHTML = '<div class="panel-empty">Codex 所做的更改会显示在这里。</div>';
  syncReviewControls(null)
}

async function applyActiveReviewPatch() {
  const review = state.activeReview;
  if (!review?.turnId || !state.active?.id) return;
  const action = reviewPatchState, button = $('#reviewPatch');
  button.disabled = true;
  button.innerHTML = codexIcon('loaderCircle', 'review-loading');
  try {
    const response = await fetch(apiPath('/api/review/patch'), {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({threadId: state.active.id, turnId: review.turnId, action})
    }), result = await response.json();
    if (!response.ok) throw new Error(result.error || '无法应用更改');
    reviewPatchState = action === 'undo' ? 'reapply' : 'undo';
    toast(action === 'undo' ? '更改已撤销' : '更改已重新应用')
  } catch (error) {
    toast(error.message)
  } finally {
    syncReviewControls(review)
  }
}

export {
  applyActiveReviewPatch,
  diffForTurn,
  recordTurnReview,
  renderChanges,
  resetReviewState,
  reviewLineHtml,
  reviewPreferences,
  saveReviewPreferences,
  syncTurnReviewFromItems
};
