import { config } from "./js/access.js";
import { handleImageError } from "./js/reply-media.js";
import { initTeamSettings } from "./js/team-settings.js";
import { initTeamGroups } from "./js/team-groups.js";
import { initShortcuts } from "./js/shortcuts.js";
import { openArchives } from "./js/archives.js";
import { initThreadSearch } from "./js/thread-search.js";
import { copyMessageText } from "./js/user-message.js";
import {
  activeThreadSyncTimer,
  scheduleActiveThreadSync,
  scheduleThreadListRefresh,
  syncComposerSubmitState,
  threadListTimer
} from "./js/sync.js";
import { codexInterfaceMark } from "./codex-brand.js";
import { hydrateCodexIcons } from "./codex-icons.js";
import { connect, rpc, setStatus } from "./js/bridge.js";
import { compactThread, handlePromptInput, handlePromptKeydown, submitPrompt } from "./js/composer.js";
import { $, state, toast } from "./js/context.js";
import {
  closeModelMenu,
  closePermissionMenu,
  renderContextUsage,
  setPermissionMode,
  syncModelLabel,
  syncPermissionControl,
  toggleModelMenu,
  togglePermissionMenu
} from "./js/models.js";
import { initTaskNotifications, syncTaskNotifySettings } from "./js/notifications.js";
import {
  browserState,
  closeImageViewer,
  moveBrowserHistory,
  navigateBrowser,
  openFilePreview,
  openImageViewer,
  openReviewPanel,
  openUtilityPanel,
  setMobileSidebarOpen,
  setSidePanelOpen,
  setSidePanelView,
  setSidebarSearchOpen,
  syncOverlayPanelMode
} from "./js/panels.js";
import { syncCompactHint } from "./js/queue.js";
import { initSideChat } from "./js/side-chat.js";
import { openVideoLink } from "./js/videos.js";
import { initMessageRail } from "./js/message-rail.js";
import {
  applyActiveReviewPatch,
  renderChanges,
  reviewPreferences,
  saveReviewPreferences
} from "./js/review.js";
import {
  accountUsageRefreshTimer,
  initToolsMenu,
  loadAccount,
  loadAccountUsage,
  scheduleAccountUsageRefresh,
  toggleAccountMenu
} from "./js/settings.js";
import { regenerateTitle, startNewTask } from "./js/threads.js";
import {
  closeWorkspaceMenu,
  folderBrowse,
  loadFolders,
  openFolderPicker,
  refreshComposerPlaceholder,
  setWorkspace,
  toggleFolderFavorite,
  toggleWorkspaceMenu,
  useProjectless,
  useSelectedFolder
} from "./js/workspace.js";

for (const button of document.querySelectorAll('[data-dismiss]')) {
  button.onclick = () => button.closest('dialog').close();
}
$('.sidebar-footer-row').addEventListener('click', event => {
  if (!event.detail) return;
  const trigger = event.target.closest('[aria-haspopup="dialog"]');
  if (!trigger) return;
  const dialog = document.getElementById(trigger.getAttribute('aria-controls'));
  const close = dialog.querySelector('[data-dismiss]');
  if (document.activeElement === close) close.classList.add('pointer-opened');
});
for (const close of document.querySelectorAll('.tool-dialog [data-dismiss]')) {
  const restoreOutline = () => close.classList.remove('pointer-opened');
  close.addEventListener('blur', restoreOutline);
  close.addEventListener('keydown', restoreOutline);
}
initShortcuts();
initThreadSearch(openArchives);
$('#showArchives').onclick = () => openArchives();
initSideChat();
initMessageRail();
initToolsMenu();
$('#mobileNew').onclick = () => startNewTask();
$('#regenerateTitle').onclick = regenerateTitle;
// 壳在导航开始前就注册了这个通道，窗口脚本要等页面载入后才注入。
if (window.webkit?.messageHandlers?.shellLayout) {
  document.documentElement.classList.add('mac-shell');
  $('#sidebar').prepend($('.sidebar-product'));
}
// The installed Mac shell measures all topbar buttons on resize and sidebar
// transitions, but doesn't observe changes to the title text itself.
const titleLayout = new ResizeObserver(() => {
  if (window.__codexShell) window.dispatchEvent(new Event('resize'));
});
titleLayout.observe($('#threadTitle'));
titleLayout.observe($('#regenerateTitle'));
hydrateCodexIcons();
$('#sidebarCodexMark').innerHTML = codexInterfaceMark();
$('#emptyCodexMark').innerHTML = codexInterfaceMark('empty-codex-mark');

$('#newTab').onclick = () => setSidePanelView('launcher', '新标签页');
$('#reviewTab').onclick = () => openReviewPanel(state.activeReview);
$('#utilityTab').onclick = () => setSidePanelView($('#utilityTab').dataset.sidePanelTab, $('#utilityTab').textContent);
for (const action of document.querySelectorAll('[data-side-panel-action]')) action.onclick = () => action.dataset.sidePanelAction === 'review' ? openReviewPanel() : openUtilityPanel(action.dataset.sidePanelAction);
$('#browserAddressForm').onsubmit = event => {
  event.preventDefault();
  navigateBrowser($('#browserUrl').value)
};
$('#browserBack').onclick = () => moveBrowserHistory(-1);
$('#browserForward').onclick = () => moveBrowserHistory(1);
$('#browserRefresh').onclick = () => browserState.index >= 0 && navigateBrowser(browserState.history[browserState.index], {push: false});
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
$('#modelButton').addEventListener('click', toggleModelMenu);
$('#modeButton').onclick = togglePermissionMenu;
$('#confirmFullAccess').onclick = () => {
  $('#fullAccessDialog').close();
  setPermissionMode('full-access');
};
$('#newTask').onclick = () => startNewTask();
$('#composerProjectButton').onclick = toggleWorkspaceMenu;
$('#chooseNewWorkspace').onclick = openFolderPicker;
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
$('#folderMounts').onclick = event => loadFolders(event.currentTarget.value);
$('#folderFavorite').onclick = toggleFolderFavorite;
$('#folderConfirm').onclick = useSelectedFolder;
document.addEventListener('error', handleImageError, true);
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
  $('#imageViewerOriginal').removeAttribute('href');
  $('#imageViewerDownload').removeAttribute('href');
  if (state.imageViewerReturnFocus?.isConnected) state.imageViewerReturnFocus.focus();
  state.imageViewerReturnFocus = null
});
$('#sidebarSearchButton').onclick = event => {
  event.stopPropagation();
  setSidebarSearchOpen($('#sidebarSearchPanel').hidden)
};
$('#sidebarSearchClose').onclick = () => {
  setSidebarSearchOpen(false);
  $('#sidebarSearchButton').focus();
};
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
initTaskNotifications();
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
$('#closeSidePanel').onclick = () => setSidePanelOpen(false);
document.addEventListener('click', event => {
  const target = event.target instanceof Element ? event.target : null;
  const copy = target?.closest('button.code-copy');
  if (copy) {
    const code = copy.closest('.code-block').querySelector('pre code');
    void copyMessageText(copy, code.textContent);
    return;
  }
  const video = target?.closest('a[data-video-src]');
  if (video && !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    openVideoLink(video);
    return;
  }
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
  }
});
document.addEventListener('click', e => {
  const path = e.composedPath();
  if (!path.includes($('#workspacePicker'))) closeWorkspaceMenu();
  if (!path.includes($('#modelPicker'))) closeModelMenu();
  if (!path.includes($('#permissionPicker'))) closePermissionMenu();
  if (!path.includes($('#accountMenu')) && !path.includes($('#accountButton'))) toggleAccountMenu(false);
  if (!['#sidebarSearchPanel', '#sidebarSearchButton', '#threadSearchResults', '#archiveDialog'].some(selector => path.includes($(selector)))) {
    setSidebarSearchOpen(false);
  }
});
addEventListener('keydown', e => {
  if ($('dialog[open]:not(#imageViewer)')) return;
  if (e.key === 'Escape') {
    if ($('#imageViewer').open) {
      e.preventDefault();
      closeImageViewer();
      return
    }
    if (e.defaultPrevented) return;
    if (!$('#sidebarSearchPanel').hidden) {
      e.preventDefault();
      setSidebarSearchOpen(false);
      $('#sidebarSearchButton').focus();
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
    if (document.body.classList.contains('side-panel-open')) setSidePanelOpen(false);
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
    e.preventDefault();
    closeWorkspaceMenu();
    startNewTask()
  }
});
addEventListener('resize', syncOverlayPanelMode);

function boot() {
  syncOverlayPanelMode();
  setStatus('connecting', '正在连接 Codex');
  state.config = config;
  if (config.teamManagement) initTeamSettings();
  if (config.team) {
    initTeamGroups();
    if (!config.workspaceId) {
      $('#app').inert = true;
      $('#teamNotice').textContent = '暂无可用的工作区。管理员添加后，这里会自动打开。';
      $('#teamNotice').hidden = false;
      connect();
      return;
    }
  }
  const savedProject = config.team ? null : localStorage.getItem('codex-webui-project');
  syncPermissionControl();
  setWorkspace(config.projectless || savedProject === '~' ? null : savedProject || config.defaultCwd || '.');
  refreshComposerPlaceholder();
  syncModelLabel();
  renderContextUsage();
  syncComposerSubmitState();
  connect();
}
boot();
