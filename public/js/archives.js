import { agentMessageText, renderFileMarkdown } from "../rendering.js";
import { $, formatAge, toast } from "./context.js";
import { rpc } from "./bridge.js";
import { historyPage, openThread } from "./history.js";
import { setSidebarSearchOpen } from "./panels.js";
import { refreshThreadList } from "./sync.js";
import { revealMatch } from "./thread-search.js";
import { shortPath, titleOf } from "./threads.js";

function archivePage(label) {
  const page = document.createElement('section');
  page.className = 'archive-page';
  page.setAttribute('aria-label', label);
  page.tabIndex = 0;
  page.innerHTML = '<button type="button" class="archive-more" aria-live="polite"></button>';
  return page;
}

function setupRestore(button, thread, page) {
  button.disabled = false;
  button.textContent = '恢复';
  button.setAttribute('aria-label', '恢复会话 · ' + titleOf(thread));
  button.onclick = async () => {
    const dialog = $('#archiveDialog'), error = $('#archiveError'), back = $('#archiveBack');
    const current = () => dialog.open && page.isConnected && !page.hidden;
    error.textContent = '';
    page.inert = back.disabled = button.disabled = true;
    button.textContent = '恢复中…';
    try {
      const result = await rpc('thread/unarchive', {threadId:thread.id});
      void refreshThreadList();
      if (!current()) return;
      dialog.close();
      setSidebarSearchOpen(false);
      toast('会话已恢复');
      void openThread(thread.id, result?.thread || thread);
    } catch (e) {
      if (!current()) return;
      error.textContent = e.message === 'RPC method is not available to browser clients'
        ? '请重启 WebUI 服务以启用归档恢复' : '恢复失败，请刷新归档列表后重试';
      page.inert = back.disabled = button.disabled = false;
      button.textContent = '恢复';
    }
  };
}

function archiveMessage(item) {
  const message = document.createElement('div');
  if (item.type === 'userMessage') {
    message.className = 'user-message';
    message.textContent = (item.content || []).filter(part => part.type === 'text').map(part => part.text).join('\n') || '（图片消息）';
  } else {
    message.className = 'message-text';
    // 预览不加载远程图片，也不触发工作区文件操作。
    message.innerHTML = renderFileMarkdown(agentMessageText(item));
  }
  return message;
}

function loadPreview(page, thread, target) {
  const more = page.querySelector('button');
  let cursor = null;
  more.onclick = async () => {
    more.disabled = true;
    more.textContent = target ? '正在定位消息…' : '正在加载消息…';
    try {
      do {
        const result = await historyPage(thread.id, cursor, 'summary');
        if (!page.isConnected || !$('#archiveDialog').open) return;
        const messages = document.createDocumentFragment();
        let match;
        for (const turn of result.turns) {
          for (const item of turn.items || []) {
            if (!['userMessage', 'agentMessage'].includes(item.type)) continue;
            const node = archiveMessage(item);
            if (target && turn.id === target.turnId && item.id === target.itemId) match = node;
            messages.append(node);
          }
        }
        const anchor = more.nextElementSibling;
        const top = anchor?.getBoundingClientRect().top;
        more.after(messages);
        cursor = result.nextCursor;
        more.hidden = !cursor;
        if (anchor && !target) page.scrollTop += anchor.getBoundingClientRect().top - top;
        if (match) {
          revealMatch(page, match, target.query);
          target = null;
        }
      } while (target && cursor);
      if (target) $('#archiveError').textContent = '找不到这条消息，请重新搜索';
      if (!more.nextElementSibling && !cursor) page.insertAdjacentHTML('beforeend', '<div class="list-state">暂无消息</div>');
      more.textContent = '加载更早的消息';
    } catch {
      more.textContent = '消息加载失败，点击重试';
    } finally {
      more.disabled = false;
    }
  };
  more.click();
}

function loadArchives(list, preview) {
  const more = list.querySelector('button');
  let cursor = null;
  more.onclick = async () => {
    more.disabled = true;
    more.textContent = '正在加载归档…';
    try {
      const result = await rpc('thread/list', {archived:true, cursor, limit:30, sortKey:'updated_at', sortDirection:'desc'});
      if (!list.isConnected || !$('#archiveDialog').open) return;
      if (cursor && cursor === result.nextCursor) throw new Error('归档页无效');
      for (const thread of result.data) {
        const row = document.createElement('div');
        row.className = 'archive-row';
        row.innerHTML = '<button type="button"><span></span><small></small></button><button type="button"></button>';
        const open = row.firstElementChild, title = titleOf(thread);
        const path = thread.projectless ? '无项目' : shortPath(thread.cwd || '');
        open.title = [title, path].filter(Boolean).join('\n');
        open.firstElementChild.textContent = title;
        open.lastElementChild.textContent = [formatAge(thread.updatedAt ?? thread.createdAt), thread.sidebarProject?.name || path].filter(Boolean).join(' · ');
        open.onclick = () => preview(thread, null, open);
        setupRestore(row.lastElementChild, thread, list);
        more.before(row);
      }
      cursor = result.nextCursor;
      more.hidden = !cursor;
      more.textContent = '加载更多归档';
      if (!cursor && !more.previousElementSibling) list.insertAdjacentHTML('beforeend', '<div class="list-state">暂无归档记录</div>');
    } catch {
      more.textContent = '归档加载失败，点击重试';
    } finally {
      more.disabled = false;
    }
  };
  more.click();
}

export function openArchives(hit = null) {
  const dialog = $('#archiveDialog'), content = $('#archiveContent'), title = $('#archiveTitle');
  const back = $('#archiveBack'), restore = $('#archiveRestore'), error = $('#archiveError');
  const list = archivePage('已归档会话');
  content.replaceChildren(list);
  title.textContent = '已归档';
  error.textContent = '';
  back.disabled = false;
  back.hidden = restore.hidden = true;
  dialog.onclose = () => {
    if (dialog.open) return;
    content.replaceChildren();
    back.onclick = restore.onclick = null;
  };
  if (!dialog.open) dialog.showModal();

  function preview(thread, target, trigger) {
    const page = archivePage('归档预览');
    error.textContent = '';
    title.textContent = titleOf(thread);
    list.hidden = true;
    content.append(page);
    back.hidden = restore.hidden = false;
    setupRestore(restore, thread, page);
    back.onclick = () => {
      page.remove();
      list.hidden = false;
      back.hidden = restore.hidden = true;
      title.textContent = '已归档';
      error.textContent = '';
      if (!trigger) loadArchives(list, preview);
      (trigger || list).focus({preventScroll:true});
    };
    back.focus();
    loadPreview(page, thread, target);
  }
  if (hit) preview(hit.thread, hit.turnId ? hit : null);
  else loadArchives(list, preview);
}
