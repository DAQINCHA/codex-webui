import { agentMessageText } from "../public/rendering.js";

// A cursor identifies a list page, optionally a thread and a page of turns
// within it. Only use thread IDs returned by Codex, never IDs from the client.
export function parseThreadSearch(payload) {
  const query = typeof payload?.query === "string" ? payload.query.trim() : "";
  if (!query || query.length > 256) throw new Error("请输入 1 至 256 个字符");
  let position = {archived:false};
  if (payload.cursor != null) {
    try {
      if (typeof payload.cursor !== "string") throw new Error();
      position = JSON.parse(payload.cursor);
      if (typeof position?.archived !== "boolean" ||
          [position.list, position.thread, position.turns].some(value => value != null && typeof value !== "string")) {
        throw new Error();
      }
    } catch {
      throw new Error("搜索位置无效，请重新搜索");
    }
  }
  return {query:query.replace(/\s+/g, " ").toLowerCase(), position};
}

function excerpt(text, query) {
  if (!text) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  const index = flat.toLowerCase().indexOf(query);
  if (index === -1) return "";
  const start = Math.max(0, index - 32), end = index + query.length + 64;
  return (start ? "…" : "") + flat.slice(start, end) + (end < flat.length ? "…" : "");
}

function matchingMessages(turns, query, thread, archived, items) {
  for (const turn of turns) {
    for (const item of (turn.items || []).toReversed()) {
      const user = item.type === "userMessage";
      if (!user && item.type !== "agentMessage") continue;
      const text = user
        ? (item.content || []).filter(part => part.type === "text").map(part => part.text).join("\n")
        : agentMessageText(item);
      const snippet = excerpt(text, query);
      if (snippet) items.push({thread, archived, snippet, turnId:turn.id, itemId:item.id, role:user ? "user" : "assistant"});
    }
  }
}

export async function searchThreads({request, group, signal}, {query, position}) {
  const {archived, list} = position;
  // A reply during pagination must not move a thread out of the remaining pages.
  const page = await request("thread/list", {
    archived, cursor:list, limit:16, sortKey:"created_at", sortDirection:"desc"
  });
  signal.throwIfAborted();
  const rows = await group(page.data.filter(thread => !thread.ephemeral));
  const items = [];
  let skipped = 0, reads = 0;
  // Bound reads even for sparse matches. The browser can show results between batches.
  const start = Date.now();
  const full = () => items.length >= 30 || reads >= 12 || Date.now() - start >= 450;
  const resume = rows.findIndex(row => row.id === position.thread);
  for (let i = Math.max(0, resume); i < rows.length; i++) {
    const {id, name, preview, cwd, projectId, sidebarProject, projectless, workspaceKind, createdAt, updatedAt} = rows[i];
    const thread = {id, name, preview:preview?.slice(0, 180), cwd, projectId, sidebarProject, projectless, workspaceKind, createdAt, updatedAt};
    const previous = items.length;
    let cursor = i === resume ? position.turns : null;
    let matched = i === resume && position.matched === true;
    // Summary preserves user messages and final answers with their IDs, but
    // omits large tool output and progress events. Do not resume the thread.
    do {
      signal.throwIfAborted();
      const turns = await request("thread/turns/list", {
        threadId:id, cursor, limit:50, sortDirection:"desc", itemsView:"summary", deferImages:true
      }).catch(() => null);
      reads++;
      signal.throwIfAborted();
      if (!Array.isArray(turns?.data) || (turns.nextCursor && turns.nextCursor === cursor)) {
        skipped++;
        break;
      }
      matchingMessages(turns.data, query, thread, archived, items);
      matched ||= items.length > previous;
      cursor = turns.nextCursor;
      if (full() && cursor) {
        return {items, skipped, nextCursor:JSON.stringify({archived, list, thread:id, turns:cursor, matched})};
      }
    } while (cursor);
    if (!matched) {
      const snippet = excerpt(name || preview, query) || excerpt(sidebarProject?.name, query) || excerpt(cwd, query);
      if (snippet) items.push({thread, archived, snippet});
    }
    if (full() && rows[i + 1]) {
      return {items, skipped, nextCursor:JSON.stringify({archived, list, thread:rows[i + 1].id})};
    }
  }
  const more = page.nextCursor && page.nextCursor !== list;
  const nextCursor = more ? JSON.stringify({archived, list:page.nextCursor}) : archived ? null : JSON.stringify({archived:true});
  return {items, skipped, nextCursor};
}
