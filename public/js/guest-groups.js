import { codexIcon } from '../codex-icons.js';
import { config, workspaceKey } from './access.js';
import { $, state, toast } from './context.js';
import { rpc } from './bridge.js';
import { renderThreads, showEmpty } from './threads.js';
import { showSidebarMenu } from './versions.js';
import { editLabel } from './guest-settings.js';
import { closeWorkspaceMenu } from './workspace.js';

const defaultKey = workspaceKey('codex-webui-default-group');
const ungrouped = {id:'', name:'未分组'};
const groups = () => state.library.groups || [];
const find = id => groups().find(group => group.id === id);
export const groupFor = thread => find(state.library.byThread?.[thread?.id]) || ungrouped;
export const groupKey = id => id ? 'group:' + id : '__tasks__';
const defaultId = () => localStorage.getItem(defaultKey) || '';

export function currentFolder() {
  return state.active ? groupFor(state.active) : find(state.newGroupId ?? defaultId()) || ungrouped;
}

export function guestGroups(ordered, pins) {
  const result = new Map();
  const add = (key, name, id) => result.set(key, {key, name, id, threads:[]});
  if (ordered.some(row => pins.has(row.id))) add('__pinned__', '置顶');
  for (const group of groups()) add(groupKey(group.id), group.name, group.id);
  if (groups().length || ordered.some(row => !pins.has(row.id))) add('__tasks__', '未分组', '');
  for (const row of ordered) {
    const key = pins.has(row.id) ? '__pinned__' : groupKey(groupFor(row).id);
    result.get(key).threads.push(row);
  }
  return result;
}

function reveal(id) {
  const header = document.querySelector('[data-project="' + groupKey(id) + '"] > .sidebar-project-row');
  if (header?.getAttribute('aria-expanded') === 'false') header.click();
  header?.scrollIntoView({block:'nearest'});
}

function createGroup(threadId, selected) {
  editLabel('新建文件夹', '', 40, async name => {
    const result = await rpc('host/library', {action:'group/create', name, threadId});
    if (selected) state.newGroupId = result.id;
    syncGroupControl();
    reveal(result.id);
  });
}

async function change(params) {
  try {
    await rpc('host/library', params);
    if (params.action === 'group/move') reveal(params.id);
    return true;
  } catch (error) { toast(error.message); return false; }
}

export function groupMenu(group, trigger) {
  const {id, name} = group, current = id === defaultId();
  const index = groups().findIndex(row => row.id === id);
  $('#defaultGroupLabel').textContent = current ? '取消本机默认' : '设为本机默认';
  $('#groupUp').hidden = index < 1;
  $('#groupDown').hidden = index === groups().length - 1;
  showSidebarMenu(trigger, action => {
    if (action === 'defaultGroup') {
      if (current) localStorage.removeItem(defaultKey);
      else localStorage.setItem(defaultKey, id);
      renderThreads();
      toast(current ? '已取消默认文件夹' : '本机的新对话将存到“' + name + '”');
    } else if (action === 'renameGroup') {
      editLabel('重命名文件夹', name, 40, name => rpc('host/library', {action:'group/rename', id, name}));
    } else if (action === 'removeGroup') {
      if (confirm('删除文件夹“' + name + '”？对话将回到未分组，文件、置顶和归档记录都保留。')) {
        change({action:'group/delete', id});
      }
    } else {
      const after = action === 'groupDown';
      const target = groups()[index + (after ? 1 : -1)];
      if (target) change({action:'group/reorder', id, targetId:target.id, after});
    }
  });
}

function choices(list, current, select) {
  list.replaceChildren();
  for (const {id, name} of [...groups(), ungrouped]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.role = 'menuitemradio';
    button.setAttribute('aria-checked', String(current === id));
    button.innerHTML = codexIcon(id ? 'folderOpen' : 'messageSquare') + '<span></span>' +
      (current === id ? codexIcon('check') : '');
    button.querySelector('span:not(.icon-slot)').textContent = name;
    button.onclick = () => select(id);
    list.append(button);
  }
}

export function moveToFolder(thread) {
  const dialog = $('#moveDialog');
  choices($('#moveTargets'), groupFor(thread).id, async id => {
    if (await change({action:'group/move', id, threadId:thread.id})) dialog.close();
  });
  $('#moveToNew').onclick = () => { dialog.close(); createGroup(thread.id); };
  dialog.showModal();
}

export function folderOptions() {
  const threadId = state.active?.id;
  choices($('#workspaceOptions'), currentFolder().id, id => {
    closeWorkspaceMenu();
    if (threadId) change({action:'group/move', id, threadId});
    else {
      state.newGroupId = id;
      syncGroupControl();
    }
  });
  $('#chooseNewWorkspace').onclick = () => { closeWorkspaceMenu(); createGroup(threadId, !threadId); };
}

export function syncGroupControl() {
  if (!config.guest) return;
  const current = currentFolder();
  $('#composerProjectLabel').textContent = current.name;
  const button = $('#composerProjectButton');
  button.title = (state.active ? '移动对话' : '选择存放对话的文件夹') + ' · ' + current.name;
  button.setAttribute('aria-label', button.title);
  if (!$('#workspaceMenu').hidden) folderOptions();
}

export function updateGuestWorkspaces({workspaces, defaultId}) {
  const current = workspaces.find(row => row.id === config.workspaceId);
  if (!current) {
    if (config.workspaceId || defaultId) location.replace(defaultId ? '/?workspace=' + defaultId : '/');
    return;
  }
  config.workspaces = workspaces;
  const select = $('#guestWorkspaceSelect');
  select.replaceChildren(...workspaces.map(row => new Option(row.name, row.id)));
  select.value = current.id;
  select.hidden = workspaces.length < 2;
  $('#guestWorkspaceName').textContent = current.name;
  if (state.workspaceContext) {
    state.workspaceContext.project = current.name;
    $('#projectName').textContent = current.name;
    if (!state.active) showEmpty();
  }
}

export function initGuestGroups() {
  $('#guestWorkspace').hidden = $('#newGroup').hidden = $('#moveSession').hidden = false;
  $('#newGroup').onclick = () => createGroup();
  $('#workspaceMenu').setAttribute('aria-label', '对话文件夹');
  $('#workspaceOptions').setAttribute('aria-label', '已有文件夹');
  $('#chooseNewWorkspace').innerHTML = codexIcon('plus') + '新建文件夹';
  $('#chooseNewWorkspace').setAttribute('aria-controls', 'labelDialog');
  $('#guestWorkspaceSelect').onchange = event => {
    location.assign('/?workspace=' + event.target.value);
  };
  if (config.workspaceId) history.replaceState(null, '', '/?workspace=' + config.workspaceId);
  updateGuestWorkspaces(config);
  initDrag();
}

function initDrag() {
  const list = $('#threadList');
  let drag, target, timer, touch, suppressClick = false;
  function source(event) {
    if (event.target.closest('.session-options, .workspace-action')) return;
    const el = event.target.closest('.thread-item, .sidebar-project-row');
    if (!el) return;
    const id = el.closest('section').dataset.folder;
    if (el.dataset.id || id) return {el, threadId:el.dataset.id, id};
  }
  function highlight(el, y) {
    target?.classList.remove('drop-before', 'drop-after', 'drop-inside');
    target = el?.closest('.sidebar-project-group');
    const id = target?.dataset.folder;
    if (id == null || (!drag.threadId && (!id || id === drag.id))) { target = null; return; }
    const rect = target.getBoundingClientRect();
    target.classList.add(drag.threadId ? 'drop-inside' : y > rect.top + rect.height / 2 ? 'drop-after' : 'drop-before');
  }
  function reset() {
    clearTimeout(timer);
    touch = null;
    drag?.el.classList.remove('moving');
    highlight(null);
    drag = null;
  }
  function drop() {
    if (drag && target) {
      const id = target.dataset.folder;
      if (drag.threadId) change({action:'group/move', threadId:drag.threadId, id});
      else change({action:'group/reorder', id:drag.id, targetId:id, after:target.classList.contains('drop-after')});
    }
    reset();
  }
  list.ondragstart = event => {
    drag = source(event);
    if (!drag) return event.preventDefault();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', drag.el.innerText);
  };
  list.ondragover = event => {
    if (!drag) return;
    event.preventDefault();
    highlight(event.target, event.clientY);
  };
  list.ondrop = event => { if (drag) { event.preventDefault(); drop(); } };
  list.ondragend = reset;
  list.addEventListener('click', event => {
    if (suppressClick) { suppressClick = false; event.stopImmediatePropagation(); event.preventDefault(); }
  }, true);
  list.addEventListener('touchstart', event => {
    reset();
    suppressClick = false;
    const item = event.touches.length === 1 && source(event);
    if (!item) return;
    touch = event.touches[0];
    timer = setTimeout(() => { drag = item; item.el.classList.add('moving'); }, 420);
  }, {passive:true});
  list.addEventListener('touchmove', event => {
    if (!touch || event.touches.length !== 1) return reset();
    const {clientX:x, clientY:y} = event.touches[0];
    if (!drag) {
      if (Math.hypot(x - touch.clientX, y - touch.clientY) > 8) reset();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const scroller = list.parentElement, rect = scroller.getBoundingClientRect();
    if (y < rect.top + 32) scroller.scrollTop -= 12;
    if (y > rect.bottom - 32) scroller.scrollTop += 12;
    highlight(document.elementFromPoint(x, y), y);
  }, {passive:false});
  list.addEventListener('touchend', event => {
    if (!drag) return reset();
    event.preventDefault();
    suppressClick = true;
    drop();
  }, {passive:false});
  list.addEventListener('touchcancel', reset);
  list.oncontextmenu = event => { if (touch || drag) event.preventDefault(); };
}
