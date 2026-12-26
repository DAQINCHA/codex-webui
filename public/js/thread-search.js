import { apiPath } from './access.js';
import { $, formatAge, state, toast } from './context.js';
import { agentMessageText } from '../rendering.js';
import { openThread, stopHistoryAnchor } from './history.js';
import { loadTurnForJump } from './message-rail.js';
import { shortPath, titleOf } from './threads.js';

// 搜索结果只插入文字。正文用 Range 定位，不改动 Markdown、代码块和复制内容。
function highlighted(text, query) {
  const start = text.toLowerCase().indexOf(query.toLowerCase());
  if (start < 0) return text;
  const mark = document.createElement('mark'), end = start + query.length;
  mark.textContent = text.slice(start, end);
  const fragment = document.createDocumentFragment();
  fragment.append(text.slice(0, start), mark, text.slice(end));
  return fragment;
}

// 代码高亮把一行拆成多个文字节点。按原文查找，再把起止位置映射回页面。
function matchRange(root, needle) {
  const text = root.textContent;
  const start = text.toLowerCase().indexOf(needle), end = start + needle.length;
  if (start < 0 || end > text.length) return;
  const range = new Range();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let offset = 0;
  for (let node = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode(); node; node = walker.nextNode()) {
    const next = offset + node.length;
    if (start >= offset && start < next) range.setStart(node, start - offset);
    if (end <= next) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset = next;
  }
}

export function revealMatch(scroller, message, query) {
  const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
  const needle = query.toLowerCase();
  let range, lastCode;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('.code-toolbar')) continue;
    const code = node.parentElement.closest('pre code');
    if (code && lastCode === code) continue;
    lastCode = code;
    const candidate = matchRange(code || node, needle);
    if (candidate?.getClientRects().length) {
      range = candidate;
      break;
    }
  }
  const rect = (range || message).getBoundingClientRect();
  const inset = range ? scroller.clientHeight * .32 : 18;
  scroller.scrollTop += rect.top - scroller.getBoundingClientRect().top - inset;
  if (range && CSS.highlights && window.Highlight) {
    const highlight = new Highlight(range);
    CSS.highlights.set('thread-hit', highlight);
    setTimeout(() => {
      if (CSS.highlights.get('thread-hit') === highlight) CSS.highlights.delete('thread-hit');
    }, 4000);
  } else {
    message.classList.add('search-target');
    setTimeout(() => message.classList.remove('search-target'), 2400);
  }
}

async function openMatch({thread, turnId, itemId, role, query}) {
  if (!await openThread(thread.id, thread, {scrollToEnd:!turnId}) || !turnId) return;
  const turn = await loadTurnForJump(turnId);
  if (!turn || state.active?.id !== thread.id) return;
  const root = $('#conversation');
  let item = state.items.get(itemId);
  // 老记录可能有不同的消息编号，用原文查找，避免 Markdown 隐藏链接等内容。
  if (!item) {
    const entry = turn.items?.find(entry => {
      if (entry.type !== (role === 'user' ? 'userMessage' : 'agentMessage')) return false;
      const text = role === 'user' ? (entry.content || []).filter(part => part.type === 'text')
        .map(part => part.text).join('\n') : agentMessageText(entry);
      return text.replace(/\s+/g, ' ').toLowerCase().includes(query.toLowerCase());
    });
    item = state.items.get(entry?.id);
  }
  if (!item) return toast('找不到匹配的消息，请重新搜索');
  stopHistoryAnchor();
  item = state.items.get(item.dataset.replyId) || item;
  const record = item.querySelector('.question-record');
  for (const details of record?.querySelectorAll('details') || []) {
    if (details.querySelector('ul').textContent.toLowerCase().includes(query.toLowerCase())) details.open = true;
  }
  revealMatch(root, record || item.querySelector('.user-message,.message-text') || item, query);
  state.readingHistory = root.scrollHeight - root.clientHeight - root.scrollTop >= 80;
}

function resultRow(hit, query, openArchives) {
  const {thread, archived, snippet, role} = hit;
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'search-match';
  row.innerHTML = '<strong></strong><time></time><span class="snippet"></span><small></small>';
  const title = titleOf(thread);
  const workspace = thread.sidebarProject?.name || (thread.projectless ? '无项目' :
    thread.cwd === state.config.home ? '主目录' : thread.cwd?.split('/').filter(Boolean).at(-1) || thread.cwd);
  row.title = [title, shortPath(thread.cwd || ''), snippet].filter(Boolean).join('\n');
  row.querySelector('strong').append(highlighted(title, query));
  row.querySelector('time').textContent = formatAge(thread.updatedAt ?? thread.createdAt);
  const body = row.querySelector('.snippet');
  if (role || !title.toLowerCase().includes(query.toLowerCase())) body.append(highlighted(snippet, query));
  else body.remove();
  const author = role && (role === 'user' ? '我' : 'Codex');
  row.querySelector('small').textContent = [archived && '已归档', author, workspace].filter(Boolean).join(' · ');
  row.onclick = () => archived ? openArchives({...hit, query}) : openMatch({...hit, query});
  return row;
}

export function initThreadSearch(openArchives) {
  const input = $('#threadSearch'), results = $('#threadSearchResults'), list = $('#searchMatches');
  const status = $('#searchStatus'), more = $('#searchMore');
  let timer, controller, lastQuery = '';

  function search() {
    const query = input.value.trim().replace(/\s+/g, ' ');
    // 有的输入法在确认选词后还会触发一次 input，同一个词只搜一次。
    if (query === lastQuery) return;
    lastQuery = query;
    clearTimeout(timer);
    controller?.abort();
    results.hidden = !query;
    results.scrollTop = 0;
    list.replaceChildren();
    more.hidden = true;
    more.onclick = null;
    status.textContent = query ? '正在搜索…' : '';
    if (!query) return;
    controller = new AbortController();
    const {signal} = controller;
    let cursor = null, skipped = 0;
    async function load() {
      more.hidden = true;
      status.textContent = '正在搜索…';
      const before = list.childElementCount;
      try {
        do {
          const response = await fetch(apiPath('/api/threads/search'), {
            method:'POST', signal, cache:'no-store', headers:{'Content-Type':'application/json'},
            body:JSON.stringify({query, cursor})
          });
          if (response.status === 404) throw new Error('请重启 WebUI 服务以启用全文搜索');
          const page = await response.json();
          if (signal.aborted) return;
          if (!response.ok) throw new Error(page.error || '搜索失败');
          list.append(...page.items.map(hit => resultRow(hit, query, openArchives)));
          skipped += page.skipped;
          cursor = page.nextCursor;
        } while (cursor && list.childElementCount - before < 15);
        const count = list.childElementCount;
        const summary = count ? '已显示 ' + count + ' 条结果' : '没有匹配的对话';
        status.textContent = summary + (skipped ? '，' + skipped + ' 个会话未能完整读取' : '');
        more.textContent = '加载更多';
        more.hidden = !cursor;
      } catch (error) {
        if (signal.aborted) return;
        status.textContent = error.message;
        more.textContent = '重试';
        more.hidden = false;
      }
    }
    more.onclick = load;
    timer = setTimeout(load, 250);
  }
  input.addEventListener('input', event => { if (!event.isComposing) search() });
  input.addEventListener('compositionend', search);
  input.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229 || !['ArrowDown', 'Enter'].includes(event.key) || !list.firstElementChild) return;
    event.preventDefault();
    if (event.key === 'Enter') list.firstElementChild.click();
    else list.firstElementChild.focus();
  };
}
