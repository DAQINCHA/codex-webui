import { resolveComposerPlaceholder } from "../ui-core.js";
import { codexIcon } from "../codex-icons.js";
import { beginPending } from "../ui-motion.js";
import { $, escapeHtml, state } from "./context.js";
import { loadPermissionProfiles } from "./models.js";
import { renderSideFiles, setSidebarOpen } from "./panels.js";
import { folderOptions, setTeamWorkspaceMenuOpen, syncGroupControl } from "./team-groups.js";
import { listWorkspaces, rememberedThreadId, renderRemovedWorkspaces, restoreSelectedWorkspace, shortPath, showEmpty, startNewTask } from "./threads.js";
import { closeComposerAutocomplete, restoreComposerDraft } from "./composer.js";

let folderBrowse = {path: '~', parent: null, selected: null};
let folderListRequest = 0;
let sharingSelection = null;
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
  const params = new URLSearchParams({path});
  if ($('#folderShowHidden').checked) params.set('hidden', '1');
  const response = await fetch(`/api/folders?${params}`);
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
  const hidden = $('#folderShowHidden');
  hidden.disabled = true;
  $('#folderHiddenCount').textContent = '';
  $('#folderHome').removeAttribute('aria-current');
  const mounts = $('#folderMounts');
  mounts.removeAttribute('aria-current');
  list.innerHTML = '<div class="list-state inline-pending">正在加载文件夹…</div>';
  try {
    const data = await folderListing(path);
    if (request !== folderListRequest) return;
    folderBrowse = {path: data.path, parent: data.parent, selected: null};
    hidden.disabled = false;
    if (data.hiddenCount) $('#folderHiddenCount').textContent = `(${data.hiddenCount})`;
    $('#folderPathInput').value = data.path;
    selectFolder(data.path);
    up.disabled = !data.parent;
    up.title = up.disabled ? '已到允许访问的最上层' : '上一级文件夹';
    if (data.path === state.config.home) $('#folderHome').setAttribute('aria-current', 'location');
    if (data.path === mounts.value) mounts.setAttribute('aria-current', 'location');
    list.replaceChildren();
    for (const folder of data.folders) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'folder-item';
      b.innerHTML = `${codexIcon('folderOpen')}<span>${escapeHtml(folder.name)}</span>`;
      b.onclick = () => {
        if (folderBrowse.selected === folder.path) return loadFolders(folder.path);
        $('#folderPathInput').value = data.path;
        selectFolder(folder.path);
        list.querySelectorAll('.folder-item').forEach(x => x.classList.remove('selected'));
        b.classList.add('selected')
      };
      list.append(b)
    }
    if (!data.folders.length) list.innerHTML = '<div class="list-state">没有可见的子文件夹</div>'
  } catch (e) {
    if (request !== folderListRequest) return;
    folderBrowse = {path: null, parent: null, selected: null};
    $('#folderPathInput').value = path ?? '';
    up.title = '请从主目录或挂载点重新浏览';
    list.innerHTML = `<div class="list-state">${escapeHtml(e.message)}</div>`
  } finally {
    finish()
  }
}

export function closeWorkspaceMenu() {
  const menu = $('#workspaceMenu');
  if (menu.hidden) return;
  const restoreFocus = menu.contains(document.activeElement);
  menu.hidden = true;
  $('#composerProjectButton').setAttribute('aria-expanded', 'false');
  if (restoreFocus) $('#composerProjectButton').focus({preventScroll: true});
}

export function toggleWorkspaceMenu() {
  const menu = $('#workspaceMenu');
  if (!menu.hidden) return closeWorkspaceMenu();
  closeComposerAutocomplete();
  const list = $('#workspaceOptions'), workspaces = state.config.team ? [] : listWorkspaces();
  const counts = new Map();
  for (const {name} of workspaces) counts.set(name, (counts.get(name) || 0) + 1);
  list.replaceChildren();
  if (state.config.team) folderOptions();
  for (const {name, cwd, current} of workspaces) {
    const button = document.createElement('button');
    button.type = 'button';
    button.role = 'menuitemradio';
    button.setAttribute('aria-checked', String(!!current));
    button.title = shortPath(cwd);
    const path = counts.get(name) > 1 ? `<small>${escapeHtml(button.title)}</small>` : '';
    button.innerHTML = `${codexIcon('folderOpen')}<span>${escapeHtml(name)}${path}</span>${current ? codexIcon('check') : ''}`;
    button.onclick = () => {
      closeWorkspaceMenu();
      if (!current) startNewTask({cwd});
    };
    list.append(button);
  }
  menu.hidden = false;
  $('#composerProjectButton').setAttribute('aria-expanded', 'true');
  list.scrollTop = 0;
  menu.querySelector('button').focus({preventScroll: true});
}

export function workspaceMenuKeydown(event, close) {
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') event.preventDefault();
    return close();
  }
  const options = [...event.currentTarget.querySelectorAll('button')];
  const index = options.indexOf(document.activeElement);
  const next = {ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: options.length - 1}[event.key];
  if (next === undefined) return;
  event.preventDefault();
  options[(next + options.length) % options.length].focus();
}

$('#workspaceMenu').onkeydown = event => workspaceMenuKeydown(event, closeWorkspaceMenu);

function openFolderPicker(onShare) {
  closeWorkspaceMenu();
  if (state.config.team) {
    if ($('#toggleSidebar').getAttribute('aria-expanded') !== 'true') setSidebarOpen(true);
    return setTeamWorkspaceMenuOpen(true);
  }
  sharingSelection = typeof onShare === 'function' ? onShare : null;
  $('#folderTitle').textContent = sharingSelection ? '添加团队工作区' : '选择项目文件夹';
  $('#folderConfirm').textContent = sharingSelection ? '下一步' : '使用此文件夹';
  $('#projectlessOption').hidden = Boolean(sharingSelection);
  $('#folderDialog').onclose = () => { sharingSelection = null; };
  readFavorites();
  $('#removedWorkspaces').open = false;
  if (sharingSelection) $('#removedWorkspaces').hidden = true;
  else renderRemovedWorkspaces();
  $('#folderHome').title = state.config.home;
  $('#folderShowHidden').checked = false;
  $('#folderShowHidden').onchange = () => loadFolders(folderBrowse.path);
  $('#folderPathInput').oninput = event => {
    const current = $('#folderList').getAttribute('aria-busy') !== 'true' && event.target.value === folderBrowse.path;
    selectFolder(current ? folderBrowse.path : null);
    $('#folderList .selected')?.classList.remove('selected');
  };
  $('#folderDialog').showModal();
  loadFolders(state.projectless ? (state.config.defaultCwd || '~/projects') : ($('#projectPath').textContent || '~/projects'));
  $('#projectlessOption').classList.toggle('selected', state.projectless)
}

async function syncWorkspaceContext(workspace) {
  try {
    const response = await fetch(`/api/workspace/context?cwd=${encodeURIComponent(workspace.cwd)}`, {cache: 'no-store'});
    if (!response.ok) return;
    const context = await response.json();
    if (state.workspaceContext !== workspace) return;
    state.workspaceContext = context;
    if (!state.active && context.project !== workspace.project) showEmpty()
  } catch { /* Keep the folder name derived from the selected path. */ }
}

function syncProjectControl() {
  const button = $('#composerProjectButton'), label = $('#composerProjectLabel');
  if (!state.active) restoreComposerDraft(rememberedThreadId);
  if (state.config.team) return syncGroupControl();
  label.textContent = state.projectless ? '任务' : ($('#projectName').textContent || '项目');
  button.setAttribute('aria-label', '切换工作区，当前为' + (state.projectless ? '无项目' : label.textContent));
  button.title = state.projectless ? '切换工作区' : $('#projectPath').textContent;
}

function refreshComposerPlaceholder() {
  const followUpType = state.active ? (state.active.source === 'cloud' ? 'cloud' : 'local') : undefined;
  $('#prompt').placeholder = resolveComposerPlaceholder({
    followUpType,
    isPlanModeActive: state.planMode,
  })
}

function setWorkspace(path, {remember = true} = {}) {
  if (state.config.team) {
    path = state.config.defaultCwd;
    remember = false;
  }
  const cwd = path?.replace(/^~/, state.config.home) ?? null;
  state.projectless = cwd === null;
  if (state.projectless) {
    state.workspaceContext = null;
  } else if (state.workspaceContext?.cwd !== cwd) {
    state.workspaceContext = {cwd, project: cwd.split('/').filter(Boolean).at(-1) || cwd};
    if (state.config.team) {
      state.workspaceContext.project = state.config.workspaces.find(row => row.id === state.config.workspaceId)?.name;
    } else syncWorkspaceContext(state.workspaceContext);
  }
  $('#projectPath').textContent = path ? shortPath(path) : '~';
  $('#projectName').textContent = state.workspaceContext?.project || '任务';
  if (remember) localStorage.setItem('codex-webui-project', path ?? '~');
  syncProjectControl();
  if (!state.active) showEmpty();
  loadPermissionProfiles();
  renderSideFiles()
}

function useSelectedFolder() {
  if (!folderBrowse.selected) return;
  if (sharingSelection) {
    const pick = sharingSelection;
    $('#folderDialog').close();
    pick(folderBrowse.selected);
    return;
  }
  restoreSelectedWorkspace(folderBrowse.selected);
  $('#folderDialog').close();
  startNewTask({cwd: folderBrowse.selected})
}

function useProjectless() {
  $('#folderDialog').close();
  startNewTask({cwd: null})
}

export {
  folderBrowse,
  loadFolders,
  openFolderPicker,
  refreshComposerPlaceholder,
  setWorkspace,
  syncProjectControl,
  toggleFolderFavorite,
  useProjectless,
  useSelectedFolder
};
