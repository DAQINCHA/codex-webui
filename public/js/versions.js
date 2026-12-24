import { $, state, toast } from "./context.js";
import { codexIcon } from "../codex-icons.js";
import { rpc } from "./bridge.js";
import { openThread, openBranch } from "./history.js";
import { archiveThread, deleteThread, titleOf, updateThreadName } from "./threads.js";
import { activeTurnId, resizePrompt } from "./sync.js";
import { renderContextTray, sendDraft } from "./composer.js";
import { showMessageAttachments } from "./attachments.js";
import { moveToFolder } from "./guest-groups.js";

const versionLabels = {branch:"分支", retry:"重新生成", edit:"编辑"};
function family(threadId) {
  const branches = state.library.branches;
  const ids = new Set([threadId]);
  let root = threadId;
  for (;;) {
    const parent = branches.find(row => row.id === root)?.parent;
    if (!parent || ids.has(parent)) break;
    ids.add(parent);
    root = parent;
  }
  // Parents always precede their children in the saved order.
  const list = [{id:root}];
  for (const row of branches) {
    if (ids.has(row.parent)) {
      ids.add(row.id);
      list.push(row);
    }
  }
  return list;
}

function renameSession(thread) {
  const dialog = $('#renameDialog'), input = $('#sessionName'), error = $('#renameError');
  const save = $('#renameForm button[type=submit]');
  const {id} = thread;
  input.value = thread.name || titleOf(thread);
  error.textContent = '';
  $('#renameForm').onsubmit = async event => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) {
      error.textContent = '请输入会话名称';
      return input.focus();
    }
    save.disabled = true;
    try {
      await rpc('thread/name/set', {threadId:id, name});
      updateThreadName(id, name);
      dialog.close();
    } catch (e) { error.textContent = e.message }
    finally { save.disabled = false }
  };
  dialog.showModal();
  input.select();
}

function showVersions(id, versions) {
  const dialog = $('#sessionHistoryDialog');
  const list = $('#sessionVersions');
  list.replaceChildren();
  for (const [index, version] of versions.entries()) {
    const button = document.createElement('button');
    const related = state.threads.find(row => row.id === version.id);
    button.textContent = [index + 1, versionLabels[version.kind] || '原对话', related ? titleOf(related) : version.id.slice(-8)].join(' · ');
    button.disabled = version.id === id;
    button.onclick = () => { dialog.close(); openThread(version.id) };
    list.append(button);
  }
  dialog.showModal();
}

export function sessionOptions(thread, trigger) {
  const {id} = thread;
  const versions = family(id);
  const pinned = state.library.pins.includes(id);
  $('#pinSession').innerHTML = pinned ? codexIcon('pinOff') + '取消置顶' : codexIcon('pin') + '置顶';
  $('#showVersions').hidden = versions.length < 2;
  showSidebarMenu(trigger, async action => {
    switch (action) {
      case 'pinSession':
        try {
          await rpc('host/library', {action:pinned ? 'unpin' : 'pin', threadId:id});
        } catch (error) { toast(error.message) }
        break;
      case 'renameSession': renameSession(thread); break;
      case 'moveSession': moveToFolder(thread); break;
      case 'showVersions': showVersions(id, versions); break;
      case 'archiveSession': archiveThread(thread); break;
      case 'deleteSession': deleteThread(thread); break;
    }
  });
}

export function showSidebarMenu(trigger, onAction) {
  const dialog = document.getElementById(trigger.getAttribute('aria-controls'));
  dialog.setAttribute('aria-label', trigger.getAttribute('aria-label'));
  dialog.onclick = event => {
    const action = event.target.closest('button');
    if (!action && event.target !== dialog) return;
    dialog.close();
    if (action) onAction(action.id);
  };
  dialog.onkeydown = event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const buttons = [...dialog.querySelectorAll('button:not([hidden])')];
    const step = event.key === 'ArrowDown' ? 1 : -1;
    buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length].focus();
  };
  const rect = trigger.getBoundingClientRect();
  trigger.setAttribute('aria-expanded', 'true');
  dialog.onclose = () => trigger.setAttribute('aria-expanded', 'false');
  dialog.showModal();
  const below = rect.bottom + 4;
  const top = below + dialog.offsetHeight <= innerHeight - 8 ? below : rect.top - dialog.offsetHeight - 4;
  dialog.style.top = Math.max(8, top) + 'px';
  dialog.style.left = Math.max(8, Math.min(rect.left, innerWidth - dialog.offsetWidth - 8)) + 'px';
}

export function historyActions(el, turnId, user) {
  let trigger = el.querySelector('.history-actions');
  if (!trigger) {
    trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'history-actions';
    trigger.textContent = '编辑 · 重试 · 分支';
    el.append(trigger);
  }
  trigger.onclick = () => {
    const threadId = state.active?.id;
    if (!threadId || activeTurnId()) return toast('请先等待当前任务完成');
    const dialog = $('#versionDialog');
    const {text, files, other:attachments} = user;
    const field = $('#editedMessage');
    field.value = text;
    showMessageAttachments(field, user);
    const hint = $('#versionHint');
    hint.textContent = '保留原会话。重试使用原消息，编辑使用上面的文字。' +
      (state.planMode ? '当前为只读计划模式。' : '将按当前模型和权限执行。');
    for (const button of dialog.querySelectorAll('[data-fork]')) {
      button.disabled = false;
      button.onclick = async () => {
        const kind = button.dataset.fork;
        const prompt = kind === 'edit' ? field.value.trim() : text;
        if (kind !== 'branch' && !prompt.trim() && !files.length && !attachments.some(part => /image/i.test(part.type))) {
          hint.textContent = '请输入消息。';
          return;
        }
        dialog.querySelectorAll('[data-fork]').forEach(node => node.disabled = true);
        try {
          const {thread} = await rpc('host/thread/fork', {threadId, turnId, kind, model:state.selectedModel});
          if (!dialog.open || state.active?.id !== threadId) return;
          dialog.close();
          openBranch(thread);
          if (kind !== 'branch') {
            $('#prompt').value = prompt;
            state.composerMentions.push(...files);
            renderContextTray();
            resizePrompt();
            await sendDraft({attachments, replay:true});
          } else {
            $('#prompt').focus();
          }
        } catch (error) {
          hint.textContent = error.message;
          dialog.querySelectorAll('[data-fork]').forEach(node => node.disabled = false);
        }
      };
    }
    dialog.showModal();
  };
}
