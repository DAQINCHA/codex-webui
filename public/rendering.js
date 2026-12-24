import { apiPath, workspaceUploadPath } from './js/access.js';
import { escapeHtml, renderMarkdown, patchMarkdownEl } from "./markdown.js";
import { codexIcon } from "./codex-icons.js";

const decodeAttribute = (value = "") => String(value)
  .replaceAll("&amp;", "&")
  .replaceAll("&quot;", '"')
  .replaceAll("&#39;", "'")
  .replaceAll("&lt;", "<")
  .replaceAll("&gt;", ">");

export function agentMessageText(item = {}, fallback = "") {
  let text;
  if (typeof item.text === "string") text = item.text;
  else if (typeof item.content === "string") text = item.content;
  else if (!Array.isArray(item.content)) text = fallback;
  else text = item.content.map((part) => {
    if (typeof part === "string") return part;
    if (!part || typeof part !== "object") return "";
    return typeof part.text === "string" ? part.text
      : typeof part.content === "string" ? part.content
        : typeof part.value === "string" ? part.value : "";
  }).join("") || fallback;
  return stripAgentInternalMarkup(text);
}

export function stripAgentInternalMarkup(value = "") {
  const source = String(value || "");
  const cleaned = source.replace(/\n*<oai-mem-citation>\s*[\s\S]*?<\/oai-mem-citation>\s*/gi, "");
  return cleaned === source ? source : cleaned.trimEnd();
}

const questionTitle = question => question.title || question.question || "";
const optionLabel = option => typeof option === "string" ? option : option.label;

// 单选沿用选项原文。自定义回答和多题一起带上题目，重开会话时不必猜哪句话是回答。
export function questionAnswerText(questions, values) {
  if (questions.length === 1 && questions[0].options?.some(option => optionLabel(option) === values[0])) return values[0];
  return questions.map((q, i) => questionTitle(q) + "：" + values[i]).join("\n");
}

function questionAnswerValues(questions, content) {
  if (content?.length !== 1 || content[0]?.type !== "text" || typeof content[0].text !== "string") return null;
  const text = content[0].text;
  if (questions.length === 1 && questions[0].options?.some(option => optionLabel(option) === text)) return [text];
  // 按完整题目分隔，题目或选项本身也可能包含换行。
  const prefixes = questions.map(q => questionTitle(q) + "：");
  const values = [];
  let start = 0;
  for (const [i, prefix] of prefixes.entries()) {
    if (!text.startsWith(prefix, start)) return null;
    start += prefix.length;
    const end = i + 1 === prefixes.length ? text.length : text.indexOf("\n" + prefixes[i + 1], start);
    if (end <= start) return null;
    values.push(text.slice(start, end));
    start = end + 1;
  }
  return values;
}

// 只在紧接着的用户回答中匹配。多张卡可依次回答，遇到无关消息就停止匹配。
export function questionReplies(items, previous = []) {
  const replies = [];
  const isQuestion = item => item.type === "agentMessage" && Array.isArray(item.questions) && item.questions.length;
  const pending = previous.slice(previous.findLastIndex(item => item.type === "userMessage") + 1).filter(isQuestion);
  for (const item of items) {
    if (isQuestion(item)) pending.push(item);
    if (item.type !== "userMessage") continue;
    while (pending.length) {
      const question = pending.shift();
      const values = questionAnswerValues(question.questions, item.content);
      if (values) {
        replies.push({question, reply:item, values});
        break;
      }
    }
  }
  return replies;
}

export function renderQuestionSummary(questions, values = []) {
  const check = codexIcon("check", "question-check") + '<span class="sr-only">你的回答</span>';
  return questions.map((question, index) => {
    const title = escapeHtml(questionTitle(question));
    const value = question.isSecret && index < values.length ? "已回答（内容已隐藏）" : values[index];
    const options = question.isSecret ? [] : question.options || [];
    const answer = value ? `<span class="question-answer">${check}<span>${escapeHtml(value)}</span></span>` : "";
    const heading = `<span class="question-title">${title}</span>`;
    if (!options.length) return `<div class="question-summary">${heading}${answer}</div>`;
    const selected = options.findIndex(option => optionLabel(option) === value);
    const rows = options.map((option, i) => {
      const description = option.description ? `<small>${escapeHtml(option.description)}</small>` : "";
      return `<li${i === selected ? ' class="question-answer"' : ""}>${i === selected ? check : ""}<span>${escapeHtml(optionLabel(option))}${description}</span></li>`;
    }).join("");
    return `<details class="question-summary"><summary>${heading}${codexIcon("chevronDown", "question-chevron")}${answer}</summary>
      <ul>${rows}${value && selected < 0 ? `<li class="question-custom-answer">${answer}</li>` : ""}</ul></details>`;
  }).join("");
}

const TEXT_PREVIEW_EXTENSION = /(?:\.(?:md|markdown|txt|log(?:\.\d+)?|csv|tsv|jsonl?|ya?ml|toml|ini|xml|html?|css|scss|[cm]?js|tsx?|jsx|py|rb|go|rs|java|kt|c|cpp|h|hpp|sh|bash|zsh|sql|diff|patch)|(?:^|\/)(?:Dockerfile|Makefile))$/i;
const MARKDOWN_EXTENSION = /\.(?:md|markdown)$/i;
export const isVideoPath = path => /\.(?:mp4|m4v|mov|webm|ogv)$/i.test(path);

export function parseFileReference(href = "") {
  const value = decodeAttribute(href);
  if (!value || /^(?:https?:|mailto:|#)/i.test(value)) return null;
  const path = value.replace(/^file:\/\//i, "").replace(/^sandbox:/i, "");
  const match = path.match(/^([^?#]+?)(?::(\d+)(?:-(\d+))?)?$/);
  if (!match) return null;
  const absoluteOrExplicit = /^(?:\/|~\/|\.{1,2}\/|[A-Za-z]:[\\/])/.test(match[1]);
  if (!absoluteOrExplicit && (/^[a-z][a-z0-9+.-]*:/i.test(match[1]) ||
    (!IMAGE_EXTENSION.test(match[1]) && !TEXT_PREVIEW_EXTENSION.test(match[1]) && !isVideoPath(match[1])))) return null;
  return {
    path: match[1],
    lineStart: match[2] ? Number(match[2]) : null,
    lineEnd: match[3] ? Number(match[3]) : null,
  };
}

function citationSuffix(reference) {
  if (reference.lineStart == null) return "";
  return `:${reference.lineStart}${reference.lineEnd == null ? "" : `-${reference.lineEnd}`}`;
}

const IMAGE_EXTENSION = /\.(?:avif|bmp|gif|jpe?g|png|webp)(?:$|[?#])/i;
const SAFE_DATA_IMAGE = /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z0-9+/=\s]+$/i;

export function isImageReference(value = "") {
  const source = decodeAttribute(value).trim();
  if (SAFE_DATA_IMAGE.test(source) || /^blob:/i.test(source)) return true;
  const reference = parseFileReference(source);
  return IMAGE_EXTENSION.test(reference?.path || source);
}

function localFileUrl(endpoint, path, cwd) {
  const query = new URLSearchParams({ path: workspaceUploadPath(path) || "" });
  if (cwd) query.set("cwd", String(cwd));
  return apiPath(`${endpoint}?${query}`);
}

export const localImageUrl = (path, cwd) => localFileUrl("/api/images/local", path, cwd);
export const localDownloadUrl = (path, cwd) => localFileUrl("/api/files/download", path, cwd);
export const localVideoUrl = (path, cwd) => localFileUrl("/api/videos/local", path, cwd);

function imageSource(source, cwd = "", explicit = false) {
  const value = decodeAttribute(source).trim();
  if (/^https?:\/\//i.test(value) || /^blob:/i.test(value) || SAFE_DATA_IMAGE.test(value)) return value;
  const reference = parseFileReference(value);
  if (!reference || (!explicit && !isImageReference(reference.path))) return null;
  return localImageUrl(reference.path, cwd);
}

function imageTitle(source = "") {
  const reference = parseFileReference(source);
  const value = reference?.path || source;
  const name = String(value).split(/[\\/]/).filter(Boolean).at(-1) || "图片";
  try { return decodeURIComponent(name); }
  catch { return name; }
}

export function renderImagePreview(source, { cwd = "", title = "", className = "" } = {}) {
  const src = imageSource(source, cwd, true);
  if (!src) return "";
  const reference = parseFileReference(source);
  const label = title || imageTitle(source);
  return `<button type="button" class="message-image-button${className ? ` ${escapeHtml(className)}` : ""}" data-image-src="${escapeHtml(src)}" data-image-title="${escapeHtml(label)}"${reference ? ` data-image-path="${escapeHtml(reference.path)}"` : ""} aria-label="查看图片 ${escapeHtml(label)}"><img class="message-image" src="${escapeHtml(src)}" alt="${escapeHtml(title)}" loading="lazy" decoding="async"></button>`;
}

function attributeValue(attributes, name) {
  const match = String(attributes).match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return decodeAttribute(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}

function renderFileReference(reference, label, cwd) {
  const suffix = citationSuffix(reference);
  const image = isImageReference(reference.path);
  if (image) {
    const title = `查看 ${reference.path}${suffix}`;
    return `<a class="file-citation image-citation" href="#file-reference" data-file-reference="${escapeHtml(reference.path)}" data-image-src="${escapeHtml(localImageUrl(reference.path, cwd))}" data-image-title="${escapeHtml(imageTitle(reference.path))}" data-image-path="${escapeHtml(reference.path)}"${reference.lineStart == null ? "" : ` data-file-line-start="${reference.lineStart}"`}${reference.lineEnd == null ? "" : ` data-file-line-end="${reference.lineEnd}"`} title="${escapeHtml(title)}">${label}</a>`;
  }
  const preview = TEXT_PREVIEW_EXTENSION.test(reference.path);
  const url = escapeHtml(localDownloadUrl(reference.path, cwd));
  const previewAttributes = preview ? ` data-file-preview="${url}"${MARKDOWN_EXTENSION.test(reference.path) ? ' data-file-markdown' : ''}` : "";
  if (reference.lineStart == null) {
    const filename = imageTitle(reference.path);
    if (isVideoPath(reference.path)) {
      const source = escapeHtml(localVideoUrl(reference.path, cwd));
      return `<a class="file-citation" href="${url}" data-video-src="${source}" data-file-download="${escapeHtml(reference.path)}" download="${escapeHtml(filename)}" title="播放 ${escapeHtml(reference.path)}">${label || escapeHtml(filename)}</a>`;
    }
    return `<a class="file-citation file-download" href="${url}" data-file-download="${escapeHtml(reference.path)}" download="${escapeHtml(filename)}"${previewAttributes} title="${escapeHtml(`${preview ? '预览' : '下载'} ${reference.path}`)}">${label}</a>`;
  }
  const title = `打开 ${reference.path}${suffix}`;
  return `<a class="file-citation" href="#file-reference" data-file-reference="${escapeHtml(reference.path)}" data-file-line-start="${reference.lineStart}"${reference.lineEnd == null ? "" : ` data-file-line-end="${reference.lineEnd}"`}${previewAttributes} title="${escapeHtml(title)}">${label}</a>`;
}

function candidateSource(value) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  return candidateSource(value.url || value.path || value.src || value.imageUrl || value.image_url);
}

export function itemImageReferences(item = {}) {
  const references = [];
  const seen = new Set();
  const add = (value, title = "") => {
    const source = candidateSource(value).trim();
    if (!source || seen.has(source)) return;
    seen.add(source);
    references.push({ source, title: title || imageTitle(source) });
  };
  for (const path of item.imagePaths || []) add(path);
  if (/image/i.test(String(item.type || ""))) {
    for (const value of [item.path, item.imagePath, item.src, item.url, item.imageUrl, item.image_url]) add(value, item.alt || item.title || item.name);
  }
  for (const part of Array.isArray(item.content) ? item.content : []) {
    if (!part || typeof part !== "object" || !/image/i.test(String(part.type || ""))) continue;
    for (const value of [part.path, part.imagePath, part.src, part.url, part.imageUrl, part.image_url]) add(value, part.alt || part.altText || part.title || part.name);
  }
  return references;
}

export function renderItemImages(item = {}, { cwd = "", className = "message-image-grid", excludeText = "" } = {}) {
  const images = itemImageReferences(item).filter(image => !excludeText.includes(image.source));
  if (!images.length) return "";
  return `<div class="${escapeHtml(className)}">${images.map(image => renderImagePreview(image.source, { cwd, title: image.title })).join("")}</div>`;
}

function externalLink(href, label, withImages) {
  if (!/^(?:https?:\/\/|mailto:)/i.test(href)) return label;
  const image = withImages && /^https?:/i.test(href) && isImageReference(href);
  const attributes = image ? ` class="image-citation" data-image-src="${escapeHtml(href)}" data-image-title="${escapeHtml(imageTitle(href))}"` : "";
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"${attributes}>${label}</a>`;
}

function assistantOptions(cwd) {
  return {
    breaks: true,
    citation(attributes) {
      const reference = parseFileReference(attributeValue(" " + attributes, "path"));
      return reference && renderFileReference(reference, escapeHtml(imageTitle(reference.path)), cwd);
    },
    link(href, label, image, alt) {
      if (image && !isVideoPath(href.split(/[?#]/, 1)[0])) return renderImagePreview(href, {cwd, title: alt || imageTitle(href)})
        || '<span class="message-image-unavailable">' + (label || "图片不可用") + '</span>';
      const reference = parseFileReference(href);
      if (reference) return renderFileReference(reference, label, cwd);
      return externalLink(href, label, true);
    },
  };
}

export function renderAssistantMarkdown(source = "", { cwd = "" } = {}) {
  return renderMarkdown(stripAgentInternalMarkup(source), assistantOptions(cwd));
}

export function patchAssistantMarkdown(container, source, cwd) {
  patchMarkdownEl(container, stripAgentInternalMarkup(source), assistantOptions(cwd), cwd);
}

export function renderFileMarkdown(source) {
  // A preview cannot embed remote images or create local download actions.
  return renderMarkdown(source, {
    breaks: false,
    link: (href, label, image) => image ? label : externalLink(href, label, false),
  });
}

export { escapeHtml };
