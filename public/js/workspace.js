import { createLatestRequestGate, resolveComposerPlaceholder } from "../ui-core.js";
import { codexIcon } from "../codex-icons.js";
import { beginPending } from "../ui-motion.js";
import { $, escapeHtml, state } from "./context.js";
import { loadPermissionProfiles } from "./models.js";
import { renderSideFiles, syncSummaryPanel } from "./panels.js";
import { shortPath, showEmpty, startNewTask } from "./threads.js";

let folderBrowse = {path: '~', parent: null, selected: null};
const workspaceContextRequestGate = createLatestRequestGate();
let folderListRequest = 0;
const favoritesKey = 'codex-webui-folder-favorites';
let favorites = new Set();

function folderName(path) {
  return path === state.config.home ? '主目录' : path.split('/').pop() || path;
}

function selectFolder(path) {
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

async function folderListing(path) {
  // 顶层只展示服务端提供的位置，不请求它们共同的上级目录。
  if (path === null) {
    return {
      path: null, parent: null,
      folders: state.config.browseRoots.map(root => ({
        path: root, name: root === state.config.home ? '主目录' : root
      }))
    };
  }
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
  list.innerHTML = '<div class="list-state inline-pending">正在加载文件夹…</div>';
  try {
    const data = await folderListing(path);
    if (request !== folderListRequest) return;
    folderBrowse = {path: data.path, parent: data.parent, selected: null};
    $('#folderPathInput').value = data.path ?? '';
    selectFolder(data.path);
    up.disabled = data.path === null || data.path === '/';
    up.title = data.path === '/' ? '已到系统根目录' : data.parent ? '上一级文件夹' : '查看可浏览的位置';
    list.innerHTML = '';
    for (const folder of data.folders) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'folder-item';
      b.innerHTML = `${codexIcon('folderOpen')}<span>${escapeHtml(folder.name)}</span>`;
      b.onclick = () => {
        if (data.path === null || folderBrowse.selected === folder.path) return loadFolders(folder.path);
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
    folderBrowse = {path: null, parent: null, selected: null};
    $('#folderPathInput').value = path ?? '';
    up.disabled = false;
    up.title = '查看可浏览的位置';
    list.innerHTML = `<div class="list-state">${escapeHtml(e.message)}</div>`
  } finally {
    finish()
  }
}

function openFolderPicker() {
  readFavorites();
  $('#folderPathInput').oninput = event => {
    const current = !$('#folderList').hasAttribute('aria-busy') && event.target.value === folderBrowse.path;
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
  button.hidden = Boolean(state.active);
  label.textContent = state.projectless ? '任务' : ($('#projectName').textContent || '项目')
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
  if (!state.active) {
    $('#threadPath').textContent = '';
    showEmpty()
  }
  if (!$('#summaryPanel').hidden) syncSummaryPanel();
  if (state.connected) loadPermissionProfiles();
  renderSideFiles()
}

function useSelectedFolder() {
  if (!folderBrowse.selected) return;
  setWorkspace(folderBrowse.selected);
  $('#folderDialog').close();
  startNewTask()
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
