import { createLatestRequestGate, resolveComposerPlaceholder } from "../ui-core.js";
import { codexIcon } from "../codex-icons.js";
import { beginPending } from "../ui-motion.js";
import { $, escapeHtml, state } from "./context.js";
import { loadPermissionProfiles } from "./models.js";
import { renderSideFiles, syncSummaryPanel } from "./panels.js";
import { rememberedThreadId, renderRemovedWorkspaces, restoreSelectedWorkspace, shortPath, showEmpty, startNewTask } from "./threads.js";
import { restoreComposerDraft } from "./composer.js";

let folderBrowse = {path: '~', parent: null, selected: null};
const workspaceContextRequestGate = createLatestRequestGate();
let folderListRequest = 0;
const favoritesKey = 'codex-webui-folder-favorites';
let favorites = new Set();

function folderName(path) {
  return path === state.config.home ? '主目录' : path.split('/').pop() || path;
}

function selectFolder(path) {
  if (folderBrowse.navigationOnly) path = null;
  folderBrowse.selected = path;
  $('#folderSelection').textContent = path || '尚未选择文件夹';
  $('#folderConfirm').disabled = !path;
  const star = $('#folderFavorite');
  const saved = favorites.has(path);
  star.disabled = !path;
  star.title = saved ? '取消收藏' : '收藏文件夹';
  star.setAttribute('aria-label', star.title + (path ? ' ' + path : ''));
  star.setAttribute('aria-pressed', String(saved));
}

function renderFavorites() {
  const list = $('#folderFavorites');
  list.replaceChildren();
  list.hidden = !favorites.size;
  const names = new Set();
  const duplicates = new Set();
  for (const path of favorites) {
    const name = folderName(path);
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  for (const path of favorites) {
    const item = document.createElement('span');
    const open = document.createElement('button');
    open.type = 'button';
    open.title = path;
    const name = folderName(path);
    open.textContent = duplicates.has(name) ? shortPath(path) : name;
    open.onclick = () => loadFolders(path);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.title = '取消收藏 ' + path;
    remove.setAttribute('aria-label', remove.title);
    remove.innerHTML = codexIcon('x');
    remove.onclick = () => saveFavorite(path, false);
    item.append(open, remove);
    list.append(item);
  }
}

function readFavorites() {
  let paths;
  try {
    paths = JSON.parse(localStorage.getItem(favoritesKey) || '[]');
  } catch {
    paths = [];
  }
  favorites = new Set(Array.isArray(paths) ? paths.filter(path => typeof path === 'string' && path.startsWith('/')) : []);
  renderFavorites();
}

function saveFavorite(path, add) {
  const next = new Set(favorites);
  if (add) next.add(path);
  else next.delete(path);
  try {
    localStorage.setItem(favoritesKey, JSON.stringify([...next]));
  } catch {
    alert('无法保存收藏，请检查浏览器是否允许此网站存储数据。');
    return;
  }
  favorites = next;
  renderFavorites();
  selectFolder(folderBrowse.selected);
}

function toggleFolderFavorite() {
  const path = folderBrowse.selected;
  if (path) saveFavorite(path, !favorites.has(path));
}

window.addEventListener('storage', event => {
  if ($('#folderDialog').open && (event.key === favoritesKey || event.key === null)) {
    readFavorites();
    selectFolder(folderBrowse.selected);
  }
});

// 工作区以外的上级目录仅用于导航。只从授权路径推算下一层，不读取系统目录。
function workspaceAncestors(path) {
  if (!path?.startsWith('/')) return null;
  const current = path.replace(/\/+$/, '') || '/';
  const prefix = current === '/' ? '/' : current + '/';
  const names = new Set();
  for (const root of state.config.browseRoots) {
    if (root === current) return null;
    if (root.startsWith(prefix)) names.add(root.slice(prefix.length).split('/')[0]);
  }
  if (!names.size) return null;
  return {
    path: current, navigationOnly: true,
    folders: [...names].sort().map(name => ({name, path: prefix + name}))
  };
}

async function folderListing(path) {
  const ancestors = workspaceAncestors(path);
  if (ancestors) return ancestors;
  const response = await fetch(`/api/folders?path=${encodeURIComponent(path)}`);
  const data = await response.json();
  if (!response.ok) {
    const message = data.error === 'outside allowed roots' ? '此目录不在允许访问的范围内'
      : data.error === 'Directory not found' ? '找不到此文件夹' : data.error;
    throw new Error(message || '无法浏览文件夹');
  }
  return data;
}

async function loadFolders(path = folderBrowse.path) {
  const list = $('#folderList'), request = ++folderListRequest, finish = beginPending(list);
  const up = $('#folderUp');
  selectFolder(null);
  up.disabled = true;
  $('#folderHome').removeAttribute('aria-current');
  $('#folderRoot').removeAttribute('aria-current');
  list.innerHTML = '<div class="list-state inline-pending">正在加载文件夹…</div>';
  try {
    const data = await folderListing(path);
    if (request !== folderListRequest) return;
    const parent = data.parent || data.path.slice(0, data.path.lastIndexOf('/')) || '/';
    folderBrowse = {path: data.path, parent, selected: null, navigationOnly: data.navigationOnly};
    $('#folderPathInput').value = data.path;
    selectFolder(data.path);
    up.disabled = data.path === '/';
    up.title = up.disabled ? '已到系统根目录' : '上一级文件夹';
    if (data.path === state.config.home) $('#folderHome').setAttribute('aria-current', 'location');
    if (data.path === '/') $('#folderRoot').setAttribute('aria-current', 'location');
    list.innerHTML = data.navigationOnly ? '<div class="folder-note">仅显示可访问的路径，请继续选择子目录。</div>' : '';
    for (const folder of data.folders) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'folder-item';
      b.innerHTML = `${codexIcon('folderOpen')}<span>${escapeHtml(folder.name)}</span>`;
      b.onclick = () => {
        if (data.navigationOnly || folderBrowse.selected === folder.path) return loadFolders(folder.path);
        $('#folderPathInput').value = data.path;
        selectFolder(folder.path);
        list.querySelectorAll('.folder-item').forEach(x => x.classList.remove('selected'));
        b.classList.add('selected')
      };
      list.append(b)
    }
    if (!data.folders.length) list.innerHTML = '<div class="list-state">没有子文件夹</div>'
  } catch (e) {
    if (request !== folderListRequest) return;
    folderBrowse = {path: null, parent: '/', selected: null};
    $('#folderPathInput').value = path ?? '';
    up.disabled = false;
    up.title = '返回根目录';
    list.innerHTML = `<div class="list-state">${escapeHtml(e.message)}</div>`
  } finally {
    finish()
  }
}

function openFolderPicker() {
  readFavorites();
  $('#removedWorkspaces').open = false;
  renderRemovedWorkspaces();
  $('#folderHome').title = state.config.home;
  $('#folderPathInput').oninput = event => {
    const current = $('#folderList').getAttribute('aria-busy') !== 'true' && event.target.value === folderBrowse.path;
    selectFolder(current ? folderBrowse.path : null);
    $('#folderList .selected')?.classList.remove('selected');
  };
  $('#folderDialog').showModal();
  loadFolders(state.projectless ? (state.config.defaultCwd || '~/projects') : ($('#projectPath').textContent || '~/projects'));
  $('#projectlessOption').classList.toggle('selected', state.projectless)
}

async function syncWorkspaceContext(path) {
  const requestId = workspaceContextRequestGate.next();
  try {
    const response = await fetch(`/api/workspace/context?cwd=${encodeURIComponent(path)}`, {cache: 'no-store'}), context = await response.json();
    if (!response.ok) throw new Error(context.error || '无法获取工作区信息');
    if (!workspaceContextRequestGate.isCurrent(requestId) || state.projectless) return;
    state.workspaceContext = context;
    if (!state.active) showEmpty()
  } catch {
    if (workspaceContextRequestGate.isCurrent(requestId) && !state.projectless) {
      state.workspaceContext = {cwd: path, project: path.split('/').filter(Boolean).at(-1) || path, environment: '本地', branch: '无分支'};
      if (!state.active) showEmpty()
    }
  }
}

function syncProjectControl() {
  const button = $('#composerProjectButton'), label = $('#composerProjectLabel');
  if (!state.active) restoreComposerDraft(rememberedThreadId);
  label.textContent = state.projectless ? '任务' : ($('#projectName').textContent || '项目');
  button.setAttribute('aria-label', '选择项目文件夹，当前为' + label.textContent);
  button.title = state.projectless ? '选择项目文件夹' : $('#projectPath').textContent;
}

function refreshComposerPlaceholder() {
  const followUpType = state.active ? (state.active.source === 'cloud' ? 'cloud' : 'local') : undefined;
  $('#prompt').placeholder = resolveComposerPlaceholder({
    followUpType,
    composerMode: state.composerMode,
    cloudStartingState: state.cloudStartingState,
    isBackgroundSubagentsPanelVisible: state.backgroundAgentsVisible,
    isGoalModeActive: state.goalMode,
    isPlanModeActive: state.planMode,
    placeholderText: state.placeholderText,
    isHome: !state.active
  })
}

function setWorkspace(path) {
  const name = path.split('/').filter(Boolean).at(-1) || path, resolved = path.replace(/^~/, state.config.home);
  workspaceContextRequestGate.next();
  state.projectless = false;
  state.workspaceContext = {cwd: resolved, project: name, environment: '本地', branch: null};
  $('#projectPath').textContent = shortPath(path);
  $('#projectName').textContent = name;
  localStorage.setItem('codex-webui-project', path);
  syncProjectControl();
  if (!state.active) showEmpty();
  if (!$('#summaryPanel').hidden) syncSummaryPanel();
  syncWorkspaceContext(resolved);
  if (state.connected) loadPermissionProfiles();
  renderSideFiles()
}

function setProjectless() {
  workspaceContextRequestGate.next();
  state.projectless = true;
  state.workspaceContext = null;
  $('#projectPath').textContent = '~';
  $('#projectName').textContent = '任务';
  localStorage.setItem('codex-webui-project', '~');
  syncProjectControl();
  if (!state.active) showEmpty();
  if (!$('#summaryPanel').hidden) syncSummaryPanel();
  if (state.connected) loadPermissionProfiles();
  renderSideFiles()
}

function useSelectedFolder() {
  if (!folderBrowse.selected) return;
  restoreSelectedWorkspace(folderBrowse.selected);
  $('#folderDialog').close();
  startNewTask({cwd: folderBrowse.selected})
}

function useProjectless() {
  setProjectless();
  $('#folderDialog').close();
  startNewTask()
}

export {
  folderBrowse,
  loadFolders,
  openFolderPicker,
  refreshComposerPlaceholder,
  setProjectless,
  setWorkspace,
  syncProjectControl,
  toggleFolderFavorite,
  useProjectless,
  useSelectedFolder
};
