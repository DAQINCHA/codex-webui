import { codexIcon } from "./codex-icons.js";
import { detectCodeLanguage, highlightCode } from "./js/code-highlight.js";

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const ESC_RE = /[&<>"']/;
const ESC_G_RE = /[&<>"']/g;

export function escapeHtml(value) {
  const s = String(value);
  return ESC_RE.test(s) ? s.replace(ESC_G_RE, (ch) => ESCAPES[ch]) : s;
}

function findBalancedParen(str, start) {
  let depth = 1, i = start;
  while (i < str.length && depth > 0) {
    const c = str.charCodeAt(i);
    if (c === 40) depth += 1;
    else if (c === 41) depth -= 1;
    else if (c <= 32) return -1;
    if (depth > 0) i += 1;
  }
  return depth === 0 ? i : -1;
}

/** O(N) chunk-jumping link/image replacer (skips immediately when no '[' or no closing bracket/paren). */
function replaceLinks(input, renderLink) {
  if (!input.includes("[")) return input;
  let out = "", i = 0, noClose = Infinity;
  while (i < input.length) {
    const br = i < noClose ? input.indexOf("[", i) : -1;
    if (br === -1) { out += input.slice(i); break; }
    const isImg = br > i && input.charCodeAt(br - 1) === 33; // '!'
    const start = isImg ? br - 1 : br;
    if (start > i) out += input.slice(i, start);
    let bDepth = 1, mid = br + 1;
    while (mid < input.length && bDepth > 0) {
      const c = input.charCodeAt(mid);
      if (c === 91) bDepth += 1;
      else if (c === 93) bDepth -= 1;
      if (bDepth > 0) mid += 1;
    }
    if (bDepth === 0 && input.charCodeAt(mid + 1) === 40) {
      const end = findBalancedParen(input, mid + 2);
      if (end >= 0) {
        out += renderLink(isImg, input.slice(br + 1, mid), input.slice(mid + 2, end));
        i = end + 1;
        continue;
      }
      if (input.indexOf(")", mid + 2) === -1) noClose = start;
    } else if (bDepth > 0) {
      noClose = start;
    }
    out += input.slice(start, br + 1);
    i = br + 1;
  }
  return out;
}

// Adapted from easy-pi. Only the renderer emits markup. User text and link
// attributes are escaped separately, and code is never interpreted as a link.
function inlineText(raw, { link, citation, breaks }) {
  const tokens = [];
  const token = html => "\0" + (tokens.push(html) - 1) + "\0";
  const restore = text => text.replace(/\0(\d+)\0/g, (_, n) => tokens[n]);
  let text = raw.replaceAll("\0", "\uFFFD").replace(/`([^`\n]+)`/g,
    (_, code) => token("<code>" + escapeHtml(code) + "</code>"));
  if (citation) {
    text = text.replace(/:codex-file-citation\{([^}\r\n\0]*)\}/gi,
      (directive, attributes) => {
        const html = citation(attributes);
        return html ? token(html) : directive;
      });
  }
  text = replaceLinks(text, (image, label, url) => {
    const safeLabel = restore(escapeHtml(label));
    if (url.includes("\0") || (image && label.includes("\0"))) return token(safeLabel);
    return token(link(url, safeLabel, image, label));
  });
  text = text.replace(/(^|[\s(])((?:https?:\/\/)[^\s\0<>"')\]]+)/gi,
    (_, lead, url) => lead + token(link(url, escapeHtml(url), false, url)));
  text = escapeHtml(text)
    .replace(/\*\*\*([^*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  return restore(breaks ? text.replaceAll("\n", "<br>") : text);
}

function codeBlock(code, lang) {
  const language = lang || detectCodeLanguage(code);
  const label = escapeHtml(language || '代码');
  return '<div class="code-block">' +
    `<div class="code-toolbar" data-language="${label}">` +
    '<button class="code-copy" type="button" title="复制代码" aria-label="复制代码">' +
    codexIcon('copy') + '<span aria-live="polite">复制</span></button></div>' +
    `<pre><code class="language-${escapeHtml(language || 'text')}">` +
    highlightCode(code, language, escapeHtml) + '</code></pre></div>';
}

const indentOf = (line) => { const m = line.match(/^[ \t]*/); return m ? m[0].replace(/\t/g, "  ").length : 0; };

function stripIndentCols(line, cols) {
  let col = 0, idx = 0;
  while (idx < line.length && col < cols) {
    if (line[idx] === "\t") col += 2;
    else if (line[idx] === " ") col += 1;
    else break;
    idx += 1;
  }
  return line.slice(idx);
}

function splitRow(line) {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let cur = "", inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "`") { inCode = !inCode; cur += ch; }
    else if (ch === "|" && !inCode) { cells.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/;
const isTableStart = (lines, i) => i + 1 < lines.length && lines[i].includes("|") && lines[i + 1].includes("-") && TABLE_SEP_RE.test(lines[i + 1]);
const checkboxify = (html) => html.replace(/^\[ \]\s+/, '<span class="task-box"></span>').replace(/^\[[xX]\]\s+/, '<span class="task-box done"></span>');

/** Parse normalized source into top-level blocks with exact character offsets for incremental streaming. */
function parseBlocksWithOffsets(norm, options, baseOffset = 0, depth = 0) {
  const inline = raw => inlineText(raw, options);
  const nested = text => depth >= 24 ? escapeHtml(text) : renderMarkdown(text, options, depth + 1);
  const lines = norm.split("\n");
  const starts = new Array(lines.length);
  for (let idx = 0, off = baseOffset; idx < lines.length; idx += 1) {
    starts[idx] = off;
    off += lines[idx].length + 1;
  }
  const endOffset = baseOffset + norm.length;
  const blocks = [];
  let para = [], paraStart = -1, i = 0;

  const flush = (nextIdx) => {
    if (!para.length) return;
    const end = nextIdx < lines.length ? starts[nextIdx] : endOffset;
    const raw = para.join("\n");
    blocks.push({ start: paraStart, end, raw, html: "<p>" + inline(raw) + "</p>" });
    para = [];
    paraStart = -1;
  };

  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*(`{3,}|~{3,})\s*([^\s]*)(.*)$/);
    if (fence && !(fence[1][0] === "`" && (fence[2] + fence[3]).includes("`"))) {
      flush(i);
      const start = starts[i], marker = fence[1][0], size = fence[1].length;
      const lang = (fence[2] || "").replace(/[^\w+#.-]/g, "");
      const closeRe = new RegExp(`^\\s*\\${marker}{${size},}\\s*$`);
      const body = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i])) { body.push(lines[i]); i += 1; }
      if (i < lines.length) i += 1;
      const end = i < lines.length ? starts[i] : endOffset;
      blocks.push({ start, end, raw: norm.slice(start - baseOffset, end - baseOffset), html: codeBlock(body.join("\n"), lang) });
      continue;
    }
    if (!line.trim()) { flush(i); i += 1; continue; }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flush(i);
      const start = starts[i], lv = heading[1].length;
      i += 1;
      const end = i < lines.length ? starts[i] : endOffset;
      blocks.push({ start, end, raw: line, html: `<h${lv}>${inline(heading[2].replace(/\s+#+\s*$/, ""))}</h${lv}>` });
      continue;
    }
    if (/^\s*([-*_])\s*(?:\1\s*){2,}$/.test(line)) {
      flush(i);
      const start = starts[i];
      i += 1;
      blocks.push({ start, end: i < lines.length ? starts[i] : endOffset, raw: line, html: "<hr>" });
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush(i);
      const start = starts[i], quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, "")); i += 1; }
      const end = i < lines.length ? starts[i] : endOffset;
      blocks.push({ start, end, raw: norm.slice(start - baseOffset, end - baseOffset), html: "<blockquote>" + nested(quote.join("\n")) + "</blockquote>" });
      continue;
    }
    if (isTableStart(lines, i)) {
      flush(i);
      const start = starts[i], head = splitRow(lines[i]), rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) { rows.push(splitRow(lines[i])); i += 1; }
      let html = '<div class="table-wrap"><table><thead><tr>';
      for (const cell of head) html += "<th>" + inline(cell) + "</th>";
      html += "</tr></thead><tbody>";
      for (const row of rows) {
        html += "<tr>";
        for (let c = 0; c < head.length; c += 1) html += "<td>" + inline(row[c] ?? "") + "</td>";
        html += "</tr>";
      }
      const end = i < lines.length ? starts[i] : endOffset;
      blocks.push({ start, end, raw: norm.slice(start - baseOffset, end - baseOffset), html: html + "</tbody></table></div>" });
      continue;
    }
    if (/^[ \t]*([-*+]|\d+[.)])\s+/.test(line)) {
      flush(i);
      const start = starts[i], baseIndent = indentOf(line), ordered = /^\s*\d+[.)]\s+/.test(line), items = [];
      while (i < lines.length) {
        const cur = lines[i], m = cur.match(/^([ \t]*)([-*+]|\d+[.)])\s+(.*)$/);
        if (!m) break;
        const ind = m[1].replace(/\t/g, "  ").length;
        if (ind < baseIndent) break;
        if (ind === baseIndent) { items.push({ text: m[3], nested: [] }); i += 1; continue; }
        if (!items.length) break;
        items[items.length - 1].nested.push(stripIndentCols(cur, Math.min(ind, baseIndent + 2)));
        i += 1;
      }
      const tag = ordered ? "ol" : "ul";
      let html = "<" + tag + ">";
      for (const it of items) {
        html += "<li>" + checkboxify(inline(it.text)) + (it.nested.length ? nested(it.nested.join("\n")) : "") + "</li>";
      }
      const end = i < lines.length ? starts[i] : endOffset;
      blocks.push({ start, end, raw: norm.slice(start - baseOffset, end - baseOffset), html: html + "</" + tag + ">" });
      continue;
    }
    if (paraStart === -1) paraStart = starts[i];
    para.push(line);
    i += 1;
  }
  flush(lines.length);
  return blocks;
}

export function renderMarkdown(source, options, depth = 0) {
  const s = String(source ?? "");
  const norm = s.includes("\r") ? s.replace(/\r\n?/g, "\n") : s;
  return parseBlocksWithOffsets(norm, options, 0, depth).map((b) => b.html).join("");
}

// Keep completed blocks in place while the final two blocks are still growing.
function renderMarkdownIncremental(source, options, prev) {
  const s = String(source ?? "");
  const norm = s.includes("\r") ? s.replace(/\r\n?/g, "\n") : s;
  if (prev && prev.norm === norm) return { state: prev, prefixCount: prev.blocks.length };

  let blocks;
  let prefixCount = 0;
  if (prev && prev.frozenCount > 0 && norm.length >= prev.frozenEnd && norm.startsWith(prev.frozenPrefix)) {
    const tail = parseBlocksWithOffsets(norm.slice(prev.frozenEnd), options, prev.frozenEnd);
    blocks = prev.blocks.slice(0, prev.frozenCount).concat(tail);
    prefixCount = prev.frozenCount;
    while (prefixCount < blocks.length && prefixCount < prev.blocks.length && blocks[prefixCount].html === prev.blocks[prefixCount].html) {
      prefixCount += 1;
    }
  } else {
    blocks = parseBlocksWithOffsets(norm, options);
    if (prev) {
      while (prefixCount < blocks.length && prefixCount < prev.blocks.length && blocks[prefixCount].html === prev.blocks[prefixCount].html) {
        prefixCount += 1;
      }
    }
  }

  const frozenCount = blocks.length >= 3 ? blocks.length - 2 : 0;
  const frozenEnd = frozenCount > 0 ? blocks[frozenCount].start : 0;
  const frozenPrefix = frozenEnd > 0
    ? (prefixCount && prev.frozenEnd === frozenEnd ? prev.frozenPrefix : norm.slice(0, frozenEnd))
    : "";
  const state = { norm, blocks, frozenCount, frozenEnd, frozenPrefix };
  return { state, prefixCount };
}

/** Patch a `.markdown` DOM container incrementally, preserving completed prefix nodes in place. */
export function patchMarkdownEl(container, source, options, cwd) {
  const raw = String(source ?? "");
  const prev = container.__mdCwd === cwd ? container.__mdState : null;
  const prevCount = prev ? prev.blocks.length : 0;
  const { state, prefixCount } = renderMarkdownIncremental(raw, options, prev);
  const blocks = state.blocks;
  const d = container.ownerDocument;
  const kids = prev && prefixCount > 0 && d ? container.children : null;

  if (kids && kids.length === prevCount) {
    const tmp = d.createElement("div");
    let curLen = kids.length;
    for (let k = prefixCount; k < blocks.length; k += 1) {
      tmp.innerHTML = blocks[k].html;
      const nextNode = tmp.firstElementChild;
      if (!nextNode) continue;
      if (k < curLen) kids[k].replaceWith(nextNode);
      else { container.appendChild(nextNode); curLen += 1; }
    }
    while (curLen > blocks.length) { container.lastElementChild?.remove(); curLen -= 1; }
  } else {
    container.innerHTML = blocks.map((b) => b.html).join("");
  }
  container.__mdCwd = cwd;
  container.__mdState = state;
}
