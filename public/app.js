import { initShortcuts } from "./js/shortcuts.js";
import {
  activeThreadSyncTimer,
  scheduleActiveThreadSync,
  scheduleThreadListRefresh,
  scrollOpenedThreadToBottom,
  syncComposerSubmitState,
  syncTurnSnapshot,
  threadListTimer
} from "./js/sync.js";
import { codexInterfaceMark } from "./codex-brand.js";
import { hydrateCodexIcons } from "./codex-icons.js";
import { connect, loadInitial, rpc, setStatus } from "./js/bridge.js";
import { compactThread, handlePromptInput, handlePromptKeydown, submitPrompt } from "./js/composer.js";
import { $, state, toast } from "./js/context.js";
import { onNotification, onServerRequest } from "./js/events.js";
import { openThread } from "./js/history.js";
import {
  closeModelMenu,
  closePermissionMenu,
  permissionThreadPolicy,
  permissionTurnPolicy,
  renderContextUsage,
  renderModels,
  renderPermissionMenu,
  selectedPermission,
  setPermissionMode,
  setPermissionProfiles,
  setTaskNotifyEnabled,
  syncModelLabel,
  syncPermissionControl,
  syncTaskNotifySettings,
  toggleModelMenu,
  togglePermissionMenu
} from "./js/models.js";
import {
  browserState,
  closeImageViewer,
  moveBrowserHistory,
  navigateBrowser,
  openFilePreview,
  openImageViewer,
  openReviewPanel,
  openUtilityPanel,
  setBottomPanelOpen,
  setBottomPanelView,
  setMobileSidebarOpen,
  setSidePanelOpen,
  setSidePanelView,
  setSidebarSearchOpen,
  setSummaryPanelOpen,
  syncOverlayPanelMode
} from "./js/panels.js";
import { syncCompactHint } from "./js/queue.js";
import { initSideChat } from "./js/side-chat.js";
import { initMessageRail } from "./js/message-rail.js";
import {
  applyActiveReviewPatch,
  recordTurnReview,
  renderChanges,
  reviewPreferences,
  saveReviewPreferences
} from "./js/review.js";
import {
  accountUsageRefreshTimer,
  initAppearance,
  loadAccount,
  loadAccountUsage,
  renderAccount,
  scheduleAccountUsageRefresh,
  toggleAccountMenu
} from "./js/settings.js";
import { renderHeader, renderThreads, startNewTask } from "./js/threads.js";
import {
  folderBrowse,
  loadFolders,
  openFolderPicker,
  refreshComposerPlaceholder,
  setProjectless,
  setWorkspace,
  toggleFolderFavorite,
  useProjectless,
  useSelectedFolder
} from "./js/workspace.js";
import { filterAppModels } from "./ui-core.js";

for (const button of document.querySelectorAll('[data-dismiss]')) {
  button.onclick = () => button.closest('dialog').close();
}
initShortcuts();
initSideChat();
initMessageRail();
initAppearance();
$('#mobileNew').onclick = () => startNewTask();
hydrateCodexIcons();
$('#emptyCodexMark').innerHTML = codexInterfaceMark('empty-codex-mark');

$('#newTab').onclick = () => setSidePanelView('launcher', '新标签页');
$('#reviewTab').onclick = () => openReviewPanel(state.activeReview);
$('#utilityTab').onclick = () => setSidePanelView($('#utilityTab').dataset.sidePanelTab, $('#utilityTab').textContent);
$('#openSidePanelTab').onclick = () => setSidePanelView('launcher', '新标签页');
for (const action of document.querySelectorAll('[data-side-panel-action]')) action.onclick = () => action.dataset.sidePanelAction === 'review' ? openReviewPanel() : openUtilityPanel(action.dataset.sidePanelAction);
$('#browserAddressForm').onsubmit = event => {
  event.preventDefault();
  navigateBrowser($('#browserUrl').value)
};
$('#browserBack').onclick = () => moveBrowserHistory(-1);
$('#browserForward').onclick = () => moveBrowserHistory(1);
$('#browserRefresh').onclick = () => browserState.index >= 0 && navigateBrowser(browserState.history[browserState.index], {push: false});
$('#bottomPanelTab').onclick = () => setBottomPanelView();
for (const action of document.querySelectorAll('[data-bottom-panel-action]')) action.onclick = () => setBottomPanelView(action.dataset.bottomPanelAction);
$('#reviewMode').onclick = () => {
  reviewPreferences.mode = reviewPreferences.mode === 'unified' ? 'split' : 'unified';
  saveReviewPreferences();
  renderChanges()
};
$('#reviewWrap').onclick = () => {
  reviewPreferences.wrap = !reviewPreferences.wrap;
  saveReviewPreferences();
  renderChanges()
};
$('#reviewExpand').onclick = () => {
  reviewPreferences.expanded = !reviewPreferences.expanded;
  saveReviewPreferences();
  renderChanges()
};
$('#reviewPatch').onclick = applyActiveReviewPatch;
$('#composer').addEventListener('submit', submitPrompt);
$('#prompt').addEventListener('input', handlePromptInput);
$('#prompt').addEventListener('keydown', handlePromptKeydown);
$('#threadSearch').addEventListener('input', renderThreads);
$('#modelButton').addEventListener('click', toggleModelMenu);
$('#modeButton').onclick = togglePermissionMenu;
$('#confirmFullAccess').onclick = () => {
  $('#fullAccessDialog').close();
  setPermissionMode('full-access');
};
$('#newTask').onclick = () => startNewTask();
$('#projectButton').onclick = openFolderPicker;
$('#composerProjectButton').onclick = openFolderPicker;
$('#projectlessOption').onclick = useProjectless;
$('#accountButton').onclick = () => toggleAccountMenu();
$('#folderGo').onclick = () => loadFolders($('#folderPathInput').value);
$('#folderPathInput').onkeydown = e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    loadFolders(e.currentTarget.value)
  }
};
$('#folderUp').onclick = () => loadFolders(folderBrowse.parent);
$('#folderHome').onclick = () => loadFolders(state.config.home);
$('#folderRoot').onclick = () => loadFolders('/');
$('#folderFavorite').onclick = toggleFolderFavorite;
$('#folderConfirm').onclick = useSelectedFolder;
$('#toggleSummaryPanel').onclick = () => setSummaryPanelOpen($('#summaryPanel').hidden);
$('#closeImageViewer').onclick = closeImageViewer;
$('#imageViewerImage').onload = () => {
  $('#imageViewerImage').hidden = false;
  $('#imageViewerError').hidden = true
};
$('#imageViewerImage').onerror = () => {
  $('#imageViewerImage').hidden = true;
  $('#imageViewerError').hidden = false
};
$('#imageViewer').addEventListener('click', event => {
  if (event.target === event.currentTarget) closeImageViewer()
});
$('#imageViewer').addEventListener('close', () => {
  const image = $('#imageViewerImage');
  image.removeAttribute('src');
  if (state.imageViewerReturnFocus?.isConnected) state.imageViewerReturnFocus.focus();
  state.imageViewerReturnFocus = null
});
$('#sidebarSearchButton').onclick = event => {
  event.stopPropagation();
  setSidebarSearchOpen($('#sidebarSearchPanel').hidden)
};
$('#sidebarSearchClose').onclick = () => setSidebarSearchOpen(false);
function openUsage() {
  toggleAccountMenu(false);
  $('#usageDetails').replaceChildren();
  $('#usageDialog').showModal();
  renderContextUsage();
  syncCompactHint();
  loadAccountUsage();
}
$('#sidebarUsage').onclick = openUsage;
$('#contextUsage').onclick = openUsage;
$('#compactContext').onclick = () => {
  $('#usageDialog').close();
  compactThread();
};
const notifications = $('#taskNotifications');
notifications.onclick = () => setTaskNotifyEnabled(notifications.getAttribute('aria-pressed') !== 'true');
syncTaskNotifySettings();
$('#accountLogout').onclick = async() => {
  if (!confirm('确定退出登录吗？')) return;
  try {
    await rpc('account/logout');
    toggleAccountMenu(false);
    await loadAccount(true)
  } catch (error) {
    toast(error.message)
  }
};
document.addEventListener('visibilitychange', () => {
  clearTimeout(threadListTimer);
  clearTimeout(activeThreadSyncTimer);
  clearTimeout(accountUsageRefreshTimer);
  if (!document.hidden) {
    syncTaskNotifySettings();
    scheduleAccountUsageRefresh();
    scheduleThreadListRefresh(0);
    scheduleActiveThreadSync(0);
  }
});

$('#toggleSidePanel').onclick = () => setSidePanelOpen($('#sidePanel').hidden);
$('#toggleBottomPanel').onclick = () => setBottomPanelOpen($('#bottomPanel').hidden);
$('#closeBottomPanel').onclick = () => setBottomPanelOpen(false);
$('#closeSidePanel').onclick = () => setSidePanelOpen(false);
$('#closeSummaryPanel').onclick = () => setSummaryPanelOpen(false);
document.addEventListener('click', event => {
  const target = event.target instanceof Element ? event.target : null;
  const image = target?.closest('[data-image-src]');
  if (image) {
    event.preventDefault();
    openImageViewer(image.dataset.imageSrc, image.dataset.imageTitle || image.querySelector('img')?.alt || '图片', image.dataset.imagePath || '');
    return;
  }
  const citation = target?.closest('a[data-file-reference]');
  const preview = target?.closest('a[data-file-preview]');
  if (preview) {
    event.preventDefault();
    void openFilePreview(preview);
  }
  if (citation) {
    event.preventDefault();
    dispatchEvent(new CustomEvent('codex-webui:file-reference', {
      detail: {
        path: citation.dataset.fileReference,
        lineStart: Number(citation.dataset.fileLineStart) || null,
        lineEnd: Number(citation.dataset.fileLineEnd) || null,
      }
    }));
  }
});
document.addEventListener('click', e => {
  const path = e.composedPath();
  if (!path.includes($('#modelPicker'))) closeModelMenu();
  if (!path.includes($('#permissionPicker'))) closePermissionMenu();
  if (!path.includes($('#accountMenu')) && !path.includes($('#accountButton'))) toggleAccountMenu(false);
  if (!path.includes($('#sidebarSearchPanel')) && !path.includes($('#sidebarSearchButton'))) setSidebarSearchOpen(false);
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  scheduleThreadListRefresh(0);
  scheduleActiveThreadSync(0)
});
addEventListener('keydown', e => {
  if ($('#filePreview').open || $('#usageDialog').open || $('#skillDialog').open || $('#taskDialog').open
    || $('.session-actions[open]') || $('#renameDialog').open || $('#sessionHistoryDialog').open) return;
  if (e.key === 'Escape') {
    if ($('#imageViewer').open) {
      e.preventDefault();
      closeImageViewer();
      return
    }
    if ($('#folderDialog').open || $('#fullAccessDialog').open) return;
    if (e.defaultPrevented) return;
    if (!$('#sidebarSearchPanel').hidden) {
      e.preventDefault();
      setSidebarSearchOpen(false);
      return
    }
    if (document.body.classList.contains('mobile-sidebar-open')) {
      e.preventDefault();
      setMobileSidebarOpen(false);
      return
    }
    closeModelMenu();
    closePermissionMenu();
    toggleAccountMenu(false);
    if (document.body.classList.contains('side-panel-open')) setSidePanelOpen(false); else if (document.body.classList.contains('summary-panel-open')) setSummaryPanelOpen(false)
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
    e.preventDefault();
    startNewTask()
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'j') {
    e.preventDefault();
    $('#toggleBottomPanel').click()
  }
});
addEventListener('resize', syncOverlayPanelMode);
globalThis.__codexWebuiDebug = {
  notify: onNotification,
  request: onServerRequest,
  state,
  browserState,
  navigateBrowser,
  renderChanges,
  renderAccount,
  renderHeader,
  refreshComposerPlaceholder,
  setProjectless,
  openImageViewer,
  openThread,
  loadInitial,
  startNewTask,
  selectedPermission,
  permissionThreadPolicy,
  permissionTurnPolicy,
  setPermissionMode,
  setPermissionProfiles,
  renderPermissionMenu,
  filterAppModels,
  renderModels,
  syncTurnSnapshot,
  recordTurnReview,
  scrollOpenedThreadToBottom
};

function boot() {
  syncOverlayPanelMode();
  setStatus('connecting', '正在连接 Codex');
  const savedProject = localStorage.getItem('codex-webui-project');
  syncPermissionControl();
  const config = JSON.parse(decodeURIComponent(document.querySelector('meta[name="webui-config"]').content));
  state.config = config;
  if (config.projectless || savedProject === '~') setProjectless();
  else setWorkspace(savedProject || config.defaultCwd || '.');
  refreshComposerPlaceholder();
  syncModelLabel();
  renderContextUsage();
  renderChanges();
  syncComposerSubmitState();
  connect();
}
boot();
