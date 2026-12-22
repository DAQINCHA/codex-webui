import { $, state, toast } from "./context.js";
import { rpc } from "./bridge.js";
import { openThread, openBranch } from "./history.js";
import { deleteThread, renderHeader, renderThreads, titleOf } from "./threads.js";
import { activeTurnId, resizePrompt } from "./sync.js";
import { sendDraft } from "./composer.js";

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

export function renderSessionMenu() {
  const button = $('#sessionMenu');
  button.hidden = !state.active;
  if (!state.active) return;
  const versions = family(state.active.id);
  const current = versions.findIndex(row => row.id === state.active.id);
  button.textContent = versions.length > 1 ? (current + 1) + ' / ' + versions.length : '•••';
  button.onclick = () => sessionOptions(state.active);
}

export function sessionOptions(thread) {
  const dialog = $('#sessionDialog');
  const id = thread.id;
  const pinned = state.library.pins.includes(id);
  $('#sessionName').value = titleOf(thread);
  $('#renameForm').onsubmit = async event => {
    event.preventDefault();
    const name = $('#sessionName').value.trim();
    try {
      await rpc('thread/name/set', {threadId:id, name});
      for (const row of [state.active, ...state.threads]) if (row?.id === id) row.name = name;
      renderThreads();
      renderHeader();
      dialog.close();
    } catch (error) { toast(error.message) }
  };
  $('#pinSession').textContent = pinned ? '取消置顶' : '置顶';
  $('#pinSession').onclick = async () => {
    try {
      await rpc('host/library', {action:pinned ? 'unpin' : 'pin', threadId:id});
      dialog.close();
    } catch (error) { toast(error.message) }
  };
  $('#deleteSession').onclick = () => {
    dialog.close();
    deleteThread(thread);
  };
  const list = $('#sessionVersions');
  list.replaceChildren();
  const versions = family(id);
  if (versions.length > 1) {
    const title = document.createElement('h3');
    title.textContent = '历史版本和分支';
    list.append(title);
    for (const [index, version] of versions.entries()) {
      const button = document.createElement('button');
      const related = state.threads.find(row => row.id === version.id);
      button.textContent = [index + 1, versionLabels[version.kind] || '原对话', related ? titleOf(related) : version.id.slice(-8)].join(' · ');
      button.disabled = version.id === id;
      button.onclick = () => { dialog.close(); openThread(version.id) };
      list.append(button);
    }
  }
  dialog.showModal();
}

export function historyActions(el, turnId, item) {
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
    const text = el.querySelector('.user-message').textContent;
    const attachments = item.content?.filter(part => part.type !== 'text') || [];
    const field = $('#editedMessage');
    field.value = text;
    const hint = $('#versionHint');
    hint.textContent = '保留原会话。重试使用原消息，编辑使用上面的文字。' +
      (state.planMode ? '当前为只读计划模式。' : '将按当前模型和权限执行。');
    for (const button of dialog.querySelectorAll('[data-fork]')) {
      button.disabled = false;
      button.onclick = async () => {
        const kind = button.dataset.fork;
        const prompt = kind === 'edit' ? field.value.trim() : text;
        if (kind !== 'branch' && !prompt.trim()) {
          hint.textContent = '请输入消息。';
          return;
        }
        if ($('#prompt').value.trim()) {
          hint.textContent = '输入框有未发送的草稿，请先保存或清空。';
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
