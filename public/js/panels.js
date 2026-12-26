import { apiPath } from './access.js';
import { browserSandboxFor, normalizeBrowserUrl } from "../browser-panel.js";
import { codexIcon } from "../codex-icons.js";
import { localDownloadUrl, renderFileMarkdown } from "../rendering.js";
import { beginPending, endPending } from "../ui-motion.js";
import { $, escapeHtml, state, toast } from "./context.js";
import { renderChanges } from "./review.js";
import { closeToolsMenu, toggleAccountMenu } from "./settings.js";
import { setTeamWorkspaceMenuOpen } from "./team-groups.js";
import { disposeSideChat, openSideChat } from "./side-chat.js";
import { shortPath } from "./threads.js";
import { renderSideTasks } from "./timeline.js";

let sidePanelReturnFocus = null;
const browserState = {history: [], index: -1, loadTimer: null, loadRequest: 0};

function overlayPanelsEnabled() {
  return matchMedia('(max-width:1200px)').matches
}

const panelSizes = {
  left: {initial:260, min:220},
  right: {initial:340, min:280}
};
const panelResizers = document.querySelectorAll('[data-resize-panel]');
for (const [side, size] of Object.entries(panelSizes)) {
  size.key = 'codex-webui-panel-width-' + side;
  size.preferred = size.initial;
  try {
    const saved = Number(localStorage.getItem(size.key));
    if (Number.isFinite(saved) && saved >= size.min) size.preferred = saved;
  } catch {}
}

// 窗口暂时变窄时只限制显示宽度，不覆盖用户拖动保存的值。
function syncPanelWidths() {
  const {left, right} = panelSizes;
  const root = document.documentElement;
  const drawer = root.classList.contains('mobile-device');
  const dockedLeft = !drawer && !root.classList.contains('sidebar-collapsed');
  const dockedRight = !overlayPanelsEnabled();
  const room = innerWidth - 440; // 主对话区的最小宽度
  const leftRoom = drawer ? innerWidth * .85 : room - (dockedRight ? right.min : 0);
  left.max = Math.max(left.min, Math.min(480, Math.floor(leftRoom)));
  left.width = Math.min(left.preferred, left.max);
  right.max = Math.max(right.min, dockedRight ? room - (dockedLeft ? left.width : 0) : innerWidth - 48);
  right.width = Math.min(right.preferred, right.max);
  root.style.setProperty('--left-panel-size', left.width + 'px');
  root.style.setProperty('--right-panel-size', right.width + 'px');
  for (const handle of panelResizers) {
    const size = panelSizes[handle.dataset.resizePanel];
    handle.setAttribute('aria-valuemin', size.min);
    handle.setAttribute('aria-valuemax', size.max);
    handle.setAttribute('aria-valuenow', size.width);
    handle.setAttribute('aria-valuetext', size.width + ' 像素');
  }
}

function bindPanelResizer(handle) {
  const side = handle.dataset.resizePanel, size = panelSizes[side];
  const direction = side === 'left' ? 1 : -1;
  let drag = null;
  function resize(width) {
    const next = Math.max(size.min, Math.min(size.max, Math.round(width)));
    if (next === size.width) return;
    size.preferred = next;
    syncPanelWidths();
  }
  function save() {
    try {
      localStorage.setItem(size.key, String(size.preferred));
    } catch {
      toast('浏览器无法记住侧栏宽度。');
    }
  }
  handle.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0 || document.body.classList.contains('panel-resizing')) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    drag = {id:event.pointerId, start:event.clientX, width:size.width};
    handle.classList.add('dragging');
    document.body.classList.add('panel-resizing');
  };
  handle.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    resize(drag.width + direction * (event.clientX - drag.start));
  };
  handle.onpointerup = handle.onpointercancel = handle.onlostpointercapture = event => {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    handle.classList.remove('dragging');
    document.body.classList.remove('panel-resizing');
    save();
  };
  handle.ondblclick = () => {
    size.preferred = size.initial;
    syncPanelWidths();
    save();
  };
  handle.onkeydown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    resize(size.width + direction * (event.key === 'ArrowRight' ? 10 : -10));
    save();
  };
}

for (const handle of panelResizers) bindPanelResizer(handle);

function setOverlayBackgroundInert(inert) {
  $('.topbar').inert = inert;
  $('#sidebar').inert = inert || $('#toggleSidebar').getAttribute('aria-expanded') !== 'true';
  $('.conversation-shell').inert = inert || document.body.classList.contains('mobile-sidebar-open');
}

function focusPanel(panel, closeButton) {
  if (!overlayPanelsEnabled()) return;
  setOverlayBackgroundInert(true);
  panel.setAttribute('aria-modal', 'true');
  requestAnimationFrame(() => closeButton.focus())
}

function restorePanelFocus(panel, target) {
  panel.setAttribute('aria-modal', 'false');
  setOverlayBackgroundInert(false);
  if (overlayPanelsEnabled() && target?.isConnected) requestAnimationFrame(() => target.focus())
}

function syncOverlayPanelMode() {
  syncPanelWidths();
  const panel = $('#sidePanel');
  const modal = overlayPanelsEnabled() && !panel.hidden;
  setOverlayBackgroundInert(modal);
  panel.setAttribute('aria-modal', String(modal));
  if (modal && !panel.contains(document.activeElement)) {
    requestAnimationFrame(() => $('#closeSidePanel').focus());
  }
}

function setBrowserStatus(text, tone = 'ready') {
  const status = $('#browserStatus');
  status.dataset.tone = tone;
  $('#browserStatusText').textContent = text
}

function updateBrowserControls() {
  const current = browserState.history[browserState.index] || '';
  $('#browserBack').disabled = browserState.index <= 0;
  $('#browserForward').disabled = browserState.index < 0 || browserState.index >= browserState.history.length-1;
  $('#browserRefresh').disabled = !current;
  for (const link of [$('#browserOpenExternal'), $('#browserNoticeExternal')]) {
    link.hidden = !current;
    if (current) link.href = current
  }
}

function showBrowserNotice(title, description) {
  $('#browserNoticeTitle').textContent = title;
  $('#browserNoticeDescription').textContent = description;
  $('#browserNotice').hidden = false;
  $('#browserLoading').hidden = true;
  endPending($('#browserFrameShell'));
  setBrowserStatus(title, 'error')
}

function finishBrowserLoad(requestId) {
  if (requestId !== browserState.loadRequest) return;
  clearTimeout(browserState.loadTimer);
  $('#browserLoading').hidden = true;
  $('#browserNotice').hidden = true;
  endPending($('#browserFrameShell'));
  setBrowserStatus('已加载。如果页面空白，网站可能禁止嵌入。', 'loaded')
}

function navigateBrowser(value, {push = true} = {}) {
  const result = normalizeBrowserUrl(value);
  if (result.error) {
    showBrowserNotice('网址无效', result.error);
    $('#browserUrl').setAttribute('aria-invalid', 'true');
    return false
  }
  const url = result.url;
  $('#browserUrl').removeAttribute('aria-invalid');
  $('#browserUrl').value = url;
  if (push && browserState.history[browserState.index] !== url) {
    browserState.history = browserState.history.slice(0, browserState.index+1);
    browserState.history.push(url);
    browserState.index = browserState.history.length-1
  }
  const requestId = ++browserState.loadRequest, frame = $('#browserFrame');
  clearTimeout(browserState.loadTimer);
  $('#browserEmpty').hidden = true;
  $('#browserNotice').hidden = true;
  $('#browserLoading').hidden = false;
  frame.hidden = false;
  frame.setAttribute('sandbox', browserSandboxFor(url, location.href));
  beginPending($('#browserFrameShell'));
  setBrowserStatus('正在加载页面…', 'loading');
  updateBrowserControls();
  frame.onload = () => finishBrowserLoad(requestId);
  frame.onerror = () => requestId === browserState.loadRequest && showBrowserNotice('无法加载页面', '网站未能在面板中打开，请在外部浏览器中继续。');
  frame.src = url;
  browserState.loadTimer = setTimeout(() => {
    if (requestId === browserState.loadRequest) showBrowserNotice('网站可能禁止嵌入', '页面未能在面板中加载。网站可能禁止嵌入，可在外部浏览器中打开。')
  }, 10000);
  return true
}

function moveBrowserHistory(delta) {
  const next = browserState.index+delta;
  if (next < 0 || next >= browserState.history.length) return;
  browserState.index = next;
  navigateBrowser(browserState.history[next], {push: false});
  updateBrowserControls()
}

function openBrowserPanel() {
  const tab = $('#utilityTab');
  tab.textContent = '浏览器';
  tab.dataset.sidePanelTab = 'browser';
  tab.hidden = false;
  setSidePanelOpen(true, false);
  setSidePanelView('browser', '浏览器');
  updateBrowserControls();
  if (browserState.index < 0 && !overlayPanelsEnabled()) requestAnimationFrame(() => $('#browserUrl').focus())
}

function setSidePanelView(view, title) {
  const launcher = view === 'launcher', review = view === 'review', files = view === 'files', browser = view === 'browser', sideTask = view === 'side-task';
  const sideChat = view === 'side-chat';
  $('#sideChatPanel').hidden = !sideChat;
  if (sideChat) $('#sideChatTab').hidden = false;
  document.body.classList.toggle('side-chat-open', sideChat);
  $('#sidePanelLauncher').hidden = !launcher;
  $('#reviewPanelContent').hidden = !review;
  $('#browserPanel').hidden = !browser;
  $('#sideTaskPanel').hidden = !sideTask;
  $('#filesPanel').hidden = !files;
  for (const tab of document.querySelectorAll('.side-panel-tab')) {
    const selected = tab.dataset.sidePanelTab === view;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected))
  }
  $('#newTab').hidden = false;
  if (review) $('#reviewTab').hidden = false;
  if (files || browser || sideTask) $('#utilityTab').hidden = false;
  $('#sidePanelTitle').textContent = title || (launcher ? '新标签页' : review ? '审阅' : $('#utilityTab').textContent);
  if (review) renderChanges();
  if (files) renderSideFiles(true);
  if (sideTask) renderSideTasks();
  if (overlayPanelsEnabled() && document.body.classList.contains('side-panel-open')) requestAnimationFrame(() => $('#closeSidePanel').focus())
}

function openReviewPanel(review = null) {
  state.activeReview = review || [...state.turnDiffs.values()].at(-1) || state.activeReview;
  setSidePanelOpen(true, false);
  setSidePanelView('review', '审阅')
}
let sideFilesRoot;
let sideFilesController;

function showFileTreeStatus(container, message, pending = false) {
  const status = document.createElement('div');
  status.className = 'files-tree-status'+(pending ? ' inline-pending' : '');
  status.setAttribute('role', 'status');
  status.textContent = message;
  container.replaceChildren(status);
}

async function loadFileTreeLevel(container, root, path, signal) {
  const finish = beginPending(container);
  showFileTreeStatus(container, '正在加载文件…', true);
  try {
    const query = new URLSearchParams({workspaceRoot: root, path});
    const response = await fetch(apiPath(`/api/folders?${query}`), {signal, cache: 'no-store'});
    if (!response.ok) throw new Error('无法加载文件');
    const {folders, files = []} = await response.json();
    if (signal.aborted) return false;
    const entries = document.createDocumentFragment();
    for (const folder of folders) {
      const directory = document.createElement('details');
      const summary = document.createElement('summary');
      summary.className = 'files-tree-row';
      summary.innerHTML = `${codexIcon('chevronRight', 'files-tree-chevron')}${codexIcon('folderOpen')}<span>${escapeHtml(folder.name)}</span>`;
      const children = document.createElement('div');
      children.className = 'files-tree-children';
      directory.append(summary, children);
      directory.ontoggle = async() => {
        if (!directory.open || directory.dataset.loaded || signal.aborted) return;
        directory.dataset.loaded = 'true';
        if (!await loadFileTreeLevel(children, root, folder.path, signal)) delete directory.dataset.loaded;
      };
      entries.append(directory);
    }
    for (const file of files) {
      const link = document.createElement('a');
      link.className = 'files-tree-row files-tree-file';
      link.href = localDownloadUrl(encodeURIComponent(file.path), root);
      link.download = file.name;
      link.innerHTML = `${codexIcon('file')}<span>${escapeHtml(file.name)}</span>`;
      entries.append(link);
    }
    if (entries.childNodes.length) container.replaceChildren(entries);
    else showFileTreeStatus(container, '此文件夹为空');
    return true;
  } catch {
    if (!signal.aborted) showFileTreeStatus(container, '无法加载文件');
    return false;
  } finally {
    finish()
  }
}

function renderSideFiles(force = false) {
  if ($('#filesPanel').hidden || $('#sidePanel').hidden) return;
  const root = state.active
  ? (state.active.projectless ? null : state.active.cwd)
  : (state.projectless ? null : state.workspaceContext?.cwd);
  if (!force && root === sideFilesRoot) return;
  sideFilesRoot = root;
  sideFilesController?.abort();
  const heading = $('#filesPanelRoot'), tree = $('#filesTree');
  heading.hidden = !root;
  heading.textContent = root ? shortPath(root) : '';
  heading.title = root || '';
  if (!root) {
    showFileTreeStatus(tree, '此对话没有项目文件夹');
    return
  }
  sideFilesController = new AbortController();
  loadFileTreeLevel(tree, root, root, sideFilesController.signal);
}

function openUtilityPanel(kind) {
  if (kind === 'side-chat') return openSideChat();
  if (kind === 'browser') {
    openBrowserPanel();
    return
  }
  const title = {'side-task': '子任务', files: '文件'}[kind];
  if (!title) return;
  const tab = $('#utilityTab');
  tab.textContent = title;
  tab.dataset.sidePanelTab = kind;
  setSidePanelOpen(true, false);
  setSidePanelView(kind, title);
}

function setSidePanelOpen(open, reset = true) {
  const panel = $('#sidePanel'), trigger = $('#toggleSidePanel'), wasOpen = !panel.hidden;
  panel.inert = !open;
  if (open) {
    setMobileSidebarOpen(false);
    if (!wasOpen) {
      sidePanelReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : trigger;
      panel.hidden = false;
      document.body.classList.add('side-panel-open');
      trigger.setAttribute('aria-pressed', 'true');
      trigger.setAttribute('aria-expanded', 'true')
    }
    if (reset) setSidePanelView('launcher', '新标签页');
    if (!wasOpen) focusPanel(panel, $('#closeSidePanel'))
  } else {
    disposeSideChat();
    $('#sideChatTab').hidden = true;
    $('#sideChatPanel').hidden = true;
    panel.hidden = true;
    document.body.classList.remove('side-panel-open', 'side-chat-open');
    trigger.setAttribute('aria-pressed', 'false');
    trigger.setAttribute('aria-expanded', 'false');
    restorePanelFocus(panel, sidePanelReturnFocus);
    sidePanelReturnFocus = null
  }
}

function closeImageViewer() {
  const dialog = $('#imageViewer');
  if (dialog.open) dialog.close()
}

function openImageViewer(source, title = '图片', path = '') {
  const dialog = $('#imageViewer'), image = $('#imageViewerImage');
  state.imageViewerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  $('#imageViewerTitle').textContent = title || '图片';
  $('#imageViewerPath').textContent = path || title || '';
  $('#imageViewerError').hidden = true;
  image.hidden = false;
  image.alt = title || '';
  image.src = source;
  const original = $('#imageViewerOriginal'), download = $('#imageViewerDownload');
  const local = source.startsWith('/api/images/local?');
  original.hidden = /^data:/i.test(source);
  original.href = source;
  download.hidden = !local && !/^(?:blob:|data:)/i.test(source);
  download.href = local ? source + '&download=1' : source;
  download.download = path.split(/[\\/]/).at(-1) || title || '图片';
  if (!dialog.open) dialog.showModal();
  requestAnimationFrame(() => $('#closeImageViewer').focus())
}
const MAX_FILE_PREVIEW_BYTES = 512*1024;
let filePreviewRequest;

async function readFilePreview(response) {
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let bytes = 0, text = '';
  while (true) {
    const {value, done} = await reader.read();
    if (done) return {text: text+decoder.decode(), truncated: false};
    const remaining = MAX_FILE_PREVIEW_BYTES-bytes;
    if (value.byteLength > remaining) {
      text += decoder.decode(value.subarray(0, remaining));
      await reader.cancel();
      return {text, truncated: true};
    }
    bytes += value.byteLength;
    text += decoder.decode(value, {stream: true});
  }
}

function showFilePreviewText(container, text, lineStart, lineEnd) {
  const pre = document.createElement('pre');
  pre.className = 'file-preview-text';
  container.replaceChildren(pre);
  const lines = lineStart ? text.split('\n') : null;
  if (!lines || lineStart > lines.length) {
    pre.textContent = text;
    return
  }
  const end = Math.max(lineStart, lineEnd || 0), mark = document.createElement('mark');
  mark.textContent = lines.slice(lineStart-1, end).join('\n');
  const prefix = lineStart > 1 ? lines.slice(0, lineStart-1).join('\n')+'\n' : '';
  const suffix = end < lines.length ? '\n'+lines.slice(end).join('\n') : '';
  pre.append(prefix, mark, suffix);
  mark.scrollIntoView({block: 'center'});
}

async function openFilePreview(link) {
  const url = URL.canParse(link.dataset.filePreview, location.origin) ? new URL(link.dataset.filePreview, location.origin) : null;
  if (!url) return;
  if (url.origin !== location.origin || url.pathname !== '/api/files/download') return;
  const dialog = $('#filePreview'), status = $('#filePreviewStatus'), content = $('#filePreviewContent');
  const path = link.dataset.fileReference || link.dataset.fileDownload || '';
  const filename = link.getAttribute('download') || path.split(/[\\/]/).at(-1) || '文件预览';
  const lineStart = Number(link.dataset.fileLineStart) || null, lineEnd = Number(link.dataset.fileLineEnd) || null;
  filePreviewRequest?.abort();
  const request = new AbortController();
  filePreviewRequest = request;
  $('#filePreviewTitle').textContent = filename;
  $('#filePreviewPath').textContent = path;
  const download = $('#filePreviewDownload');
  download.href = url.href;
  download.download = filename;
  content.className = '';
  content.replaceChildren();
  status.hidden = false;
  status.textContent = '正在加载预览…';
  const finish = beginPending(status);
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('.file-preview-stage').scrollTop = 0;
  try {
    const response = await fetch(url, {signal: request.signal, cache: 'no-store'});
    if (!response.ok) throw new Error('预览不可用');
    const {text, truncated} = await readFilePreview(response);
    if (request.signal.aborted) return;
    status.hidden = !truncated && Boolean(text);
    status.textContent = truncated ? '仅显示前 512 KiB。请下载完整文件。' : '此文件为空';
    if (link.hasAttribute('data-file-markdown') && !lineStart) {
      content.className = 'message-text';
      content.innerHTML = renderFileMarkdown(text);
      for (const anchor of content.querySelectorAll('a[href]')) {
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
      }
    } else showFilePreviewText(content, text, lineStart, lineEnd);
  } catch {
    if (request.signal.aborted) return;
    status.hidden = false;
    status.textContent = '无法加载文件预览';
  } finally {
    finish()
  }
}
$('#filePreview').addEventListener('click', event => {
  if (event.target === event.currentTarget) event.currentTarget.close()
});
$('#filePreview').addEventListener('close', () => {
  if (!$('#filePreview').open) filePreviewRequest?.abort()
});

function syncSidebar() {
  cancelSidebarSwipe?.();
  syncPanelWidths();
  const root = document.documentElement;
  const mobile = root.classList.contains('mobile-device');
  if (!mobile) document.body.classList.remove('mobile-sidebar-open');
  const open = mobile ? document.body.classList.contains('mobile-sidebar-open') : !root.classList.contains('sidebar-collapsed');
  const toggle = $('#toggleSidebar');
  toggle.title = open ? '收起左侧栏' : '展开左侧栏';
  toggle.setAttribute('aria-label', toggle.title);
  toggle.setAttribute('aria-expanded', String(open));
  if (!open) {
    if ($('#sidebar').contains(document.activeElement)) toggle.focus();
    setSidebarSearchOpen(false);
    toggleAccountMenu(false);
    closeToolsMenu();
    setTeamWorkspaceMenuOpen(false);
  }
  const panelOpen = document.body.matches('.side-panel-open');
  setOverlayBackgroundInert(overlayPanelsEnabled() && panelOpen);
}

function setSidebarOpen(open) {
  const root = document.documentElement;
  if (root.classList.contains('mobile-device')) {
    document.body.classList.toggle('mobile-sidebar-open', open);
  } else {
    root.classList.toggle('sidebar-collapsed', !open);
    try {
      localStorage.setItem('codex-webui-sidebar-collapsed', String(!open));
    } catch {
      toast('浏览器无法记住左侧栏的开合状态。');
    }
  }
  syncSidebar();
}

// 选择会话、打开面板时只收起手机抽屉，保留电脑上的开合状态。
function setMobileSidebarOpen(open) {
  if (document.documentElement.classList.contains('mobile-device')) setSidebarOpen(open);
}

function bindSidebarSwipe() {
  if (!matchMedia('(display-mode: standalone)').matches && !navigator.standalone) return;
  const app = $('#app'), sidebar = $('#sidebar'), backdrop = $('#sidebarBackdrop');
  const edge = 48;
  let swipe = null;

  // 拖动只改变外观，松手后交回原有开关和过渡动画。
  function cancel() {
    if (swipe?.dragging) {
      app.classList.remove('sidebar-dragging');
      sidebar.style.transform = '';
      backdrop.style.opacity = '';
    }
    swipe = null;
  }

  app.addEventListener('touchstart', event => {
    cancel();
    if (event.touches.length !== 1 || !document.documentElement.classList.contains('mobile-device')) return;
    const {clientX: x, clientY: y} = event.touches[0];
    const open = document.body.classList.contains('mobile-sidebar-open');
    if (open ? !event.target.closest('#sidebar, #sidebarBackdrop') : x > edge) return;
    if (window.visualViewport?.scale > 1.05 || window.getSelection()?.isCollapsed === false) return;
    if (event.target.closest('input, textarea, select, [contenteditable], .panel-resizer')) return;
    if ($('dialog[open], #sidePanel:not([hidden])')) return;
    if ($('.account-menu:not([hidden]), [role=menu]:not([hidden]), #composerAutocomplete:not([hidden])')) return;
    // 代码块、表格等有横向滚动时，保留它们自己的滑动操作。
    for (let node = event.target; node && node !== app; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 2 && ['auto', 'scroll'].includes(getComputedStyle(node).overflowX)) return;
    }
    swipe = {open, x, y, viewportWidth: innerWidth, dragging: false, samples: [{x, time: event.timeStamp}]};
  }, {passive: true});

  app.addEventListener('touchmove', event => {
    if (!swipe) return;
    if (event.touches.length !== 1 || !event.cancelable) return cancel();
    const {clientX: x, clientY: y} = event.touches[0];
    const dx = x - swipe.x, dy = y - swipe.y;
    if (!swipe.dragging) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
      if ((swipe.open ? -dx : dx) <= Math.abs(dy) * 1.15) return cancel();
      // 上一次开合动画可能尚未结束，从侧栏当前露出的宽度接手。
      const {width, right} = sidebar.getBoundingClientRect();
      if (!width) return cancel();
      swipe.width = width;
      swipe.start = right;
      swipe.dragging = true;
      app.classList.add('sidebar-dragging');
    }
    event.preventDefault();
    const visible = Math.max(0, Math.min(swipe.width, swipe.start + dx));
    sidebar.style.transform = `translateX(${visible - swipe.width}px)`;
    backdrop.style.opacity = String(visible / swipe.width);
    const {samples} = swipe;
    samples.push({x, time: event.timeStamp});
    while (samples.length > 2 && event.timeStamp - samples[0].time > 80) samples.shift();
  }, {passive: false});

  app.addEventListener('touchend', event => {
    if (!swipe?.dragging || event.touches.length) return cancel();
    if (event.cancelable) event.preventDefault();
    const {open, start, width, samples} = swipe;
    const dx = event.changedTouches[0].clientX - swipe.x;
    if (Math.abs(dx) < 12) return cancel();
    const first = samples[0], last = samples.at(-1);
    // 快甩看方向，停住后松手只看距离。
    const velocity = event.timeStamp - last.time > 90 ? 0 : (last.x - first.x) / Math.max(8, last.time - first.time);
    const threshold = width * (open ? .6 : .32);
    const next = Math.abs(velocity) > .32 ? velocity > 0 : start + dx + velocity * 120 >= threshold;
    if (next === open) return cancel();
    if (next && document.activeElement === $('#prompt')) $('#prompt').blur();
    setMobileSidebarOpen(next);
  }, {passive: false});
  app.addEventListener('touchcancel', cancel, {passive: true});
  document.addEventListener('visibilitychange', cancel);
  window.addEventListener('resize', () => {
    if (swipe && swipe.viewportWidth !== innerWidth) cancel();
  });
  return cancel;
}

const cancelSidebarSwipe = bindSidebarSwipe();
$('#toggleSidebar').onclick = () => setSidebarOpen($('#toggleSidebar').getAttribute('aria-expanded') === 'false');
$('#sidebarBackdrop').onclick = () => setMobileSidebarOpen(false);
window.addEventListener('codex-webui:layout-change', syncSidebar);
syncSidebar();

function setSidebarSearchOpen(open) {
  const panel = $('#sidebarSearchPanel'), input = $('#threadSearch');
  panel.hidden = !open;
  $('#sidebarSearchButton').setAttribute('aria-expanded', String(open));
  if (open) {
    if ($('#toggleSidebar').getAttribute('aria-expanded') !== 'true') setSidebarOpen(true);
    requestAnimationFrame(() => { if (!panel.hidden) input.focus() });
    return
  }
  if (input.value || !$('#threadSearchResults').hidden) {
    input.value = '';
    input.dispatchEvent(new Event('input'));
  }
}

export {
  browserState,
  closeImageViewer,
  moveBrowserHistory,
  navigateBrowser,
  openFilePreview,
  openImageViewer,
  openReviewPanel,
  openUtilityPanel,
  renderSideFiles,
  setMobileSidebarOpen,
  setSidebarOpen,
  setSidePanelOpen,
  setSidePanelView,
  setSidebarSearchOpen,
  syncOverlayPanelMode
};
