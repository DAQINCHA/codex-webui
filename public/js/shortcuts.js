import { setMobileSidebarOpen } from "./panels.js";
import { config } from "./access.js";
import { $, state } from "./context.js";
import { rpc } from "./bridge.js";
import { resizePrompt } from "./sync.js";
import { setPlanMode, currentComposerCwd, selectSkill } from "./composer.js";
import { createLatestRequestGate } from "../ui-core.js";

export function customCommands() {
  return state.library.templates.filter(row => row.command && row.command !== 'side').map(row => ({
    id:row.command, title:row.title,
    description:row.text.trim().split(/[。\r\n]/, 1)[0].slice(0, 80), template:row, icon:'file'
  }));
}

function append(text) {
  const input = $('#prompt');
  input.value += (input.value ? '\n' : '') + text;
  resizePrompt();
  input.focus();
}

function editTemplate(item = {}) {
  const form = $('#templateForm');
  form.hidden = false;
  form.dataset.id = item.id || '';
  $('#templateTitle').value = item.title || '';
  $('#templateCommand').value = item.command || '';
  $('#templateText').value = item.text || '';
  $('#removeTemplate').hidden = !item.id;
  $('#templateTitle').focus();
}

function renderTemplates() {
  $('#templateCount').textContent = state.library.templates.length;
  const list = $('#templateList');
  list.replaceChildren();
  if (config.guest && !state.library.templates.length) {
    const empty = document.createElement('p');
    empty.textContent = '暂无模板，主人添加后会显示在这里。';
    list.append(empty);
  }
  for (const item of state.library.templates) {
    const row = document.createElement('div');
    row.className = 'tool-row';
    const use = document.createElement('button');
    use.textContent = item.title + (item.command ? '  /' + item.command : '');
    use.title = item.text;
    use.onclick = () => {
      $('#taskDialog').close();
      append(item.text);
    };
    row.append(use);
    if (!config.guest) {
      const edit = document.createElement('button');
      edit.textContent = '编辑';
      edit.onclick = () => editTemplate(item);
      row.append(edit);
    }
    list.append(row);
  }
}

async function changeTemplate(action) {
  const form = $('#templateForm');
  const id = form.dataset.id;
  if (action === 'remove' && !confirm('删除这条模板和对应的快捷命令？')) return;
  try {
    await rpc('host/library', {action, id, title:$('#templateTitle').value,
      text:$('#templateText').value, command:$('#templateCommand').value});
    form.hidden = true;
    $('#taskError').textContent = '';
  } catch (error) { $('#taskError').textContent = error.message }
}

const skillRequests = createLatestRequestGate();
let skillCache;

// 同一工作区连续输入、打开技能列表和提交时共用一次读取。
export function workspaceSkills(cwd) {
  if (skillCache?.cwd === cwd && skillCache.expires > Date.now()) return skillCache.request;
  const request = rpc('host/skills', {cwd}).then(skills => skills.map(skill => {
    const prefix = skill.name.lastIndexOf(':');
    return {
      ...skill, id:'skill:' + skill.path, source:'skill', icon:'wrench',
      title:prefix < 0 ? '技能' : '技能 · ' + skill.name.slice(0, prefix),
      command:skill.name.slice(prefix + 1)
    };
  }));
  skillCache = {cwd, request, expires:Date.now() + 30000};
  request.catch(() => {
    if (skillCache?.request === request) skillCache = null;
  });
  return request;
}

export async function openSkills() {
  const dialog = $('#skillDialog');
  const list = $('#skillList');
  const request = skillRequests.next();
  const cwd = currentComposerCwd() || state.config.home;
  const isCurrent = () => dialog.open && skillRequests.isCurrent(request) &&
    (currentComposerCwd() || state.config.home) === cwd;
  list.textContent = '正在读取技能…';
  dialog.showModal();
  try {
    const skills = await workspaceSkills(cwd);
    if (!isCurrent()) return;
    list.textContent = skills.length ? '' : '当前工作区未找到可用技能';
    for (const skill of skills) {
      const button = document.createElement('button');
      button.textContent = '$' + skill.name;
      const detail = document.createElement('small');
      detail.textContent = skill.description;
      button.append(detail);
      button.onclick = () => {
        dialog.close();
        selectSkill(skill);
      };
      list.append(button);
    }
  } catch (error) {
    if (isCurrent()) list.textContent = error.message;
  }
}

function openTemplates() {
  $('#taskError').textContent = '';
  $('#templateForm').hidden = true;
  renderTemplates();
  $('#taskDialog').showModal();
}

export function initShortcuts() {
  $('#manageTasks').onclick = () => {
    setMobileSidebarOpen(false);
    openTemplates();
  };
  $('#exitPlan').onclick = () => setPlanMode(false);
  document.addEventListener('librarychange', renderTemplates);
  if (config.guest) {
    $('#addTemplate').hidden = true;
    return;
  }
  $('#addTemplate').onclick = () => editTemplate();
  $('#cancelTemplate').onclick = () => { $('#templateForm').hidden = true };
  $('#templateForm').onsubmit = event => { event.preventDefault(); changeTemplate('save') };
  $('#removeTemplate').onclick = () => changeTemplate('remove');
}
