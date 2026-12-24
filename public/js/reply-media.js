import { isImageReference, isVideoPath, parseFileReference, renderImagePreview } from '../rendering.js';
import { sharedMedia } from './shared-media.js';

const MAX_CANDIDATES = 16;

export function mediaPathsInText(text, kind, literal = false) {
  const accepts = kind === 'image' ? isImageReference : isVideoPath;
  const paths = new Set();
  function add(value) {
    value = value.trim();
    if (!value || value.length > 8192 || !accepts(value)) return;
    const ref = parseFileReference(value);
    if (!ref || ref.lineStart != null || !accepts(ref.path)) return;
    if (/^\/?api\//i.test(ref.path)) return;
    paths.add(ref.path);
  }
  if (literal) {
    add(text.trim().replace(/^(['"])(.*)\1$/, '$2'));
  } else {
    const words = /"([^"\n]+)"|'([^'\n]+)'|“([^”\n]+)”|[^\s"'<>()[\]{}，。；：、！？（）【】「」“”‘’,;!]+/g;
    for (const [word, quoted, single, chinese] of text.matchAll(words)) {
      const path = quoted || single || chinese || word.replace(/\.+$/, '');
      add(path.replace(/^[\u3400-\u9fff]+:(?=[\\/]|smb:|file:)/i, ''));
      if (paths.size >= MAX_CANDIDATES) break;
    }
  }
  return [...paths];
}

// Inspect the rendered reply, so fenced examples, link labels and remote
// URLs never turn into file requests. A quoted path can contain spaces.
export function replyPaths(body, kind) {
  const paths = new Set();
  function collect(text, literal) {
    for (const path of mediaPathsInText(text, kind, literal)) {
      paths.add(path);
      if (paths.size === MAX_CANDIDATES) break;
    }
  }
  const image = kind === 'image';
  const selector = image ? 'a[data-image-path]' : 'a[data-video-src]';
  for (const link of body.querySelectorAll(selector)) {
    collect(image ? link.dataset.imagePath : link.dataset.fileDownload, true);
    if (paths.size === MAX_CANDIDATES) return [...paths];
  }
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (paths.size < MAX_CANDIDATES && walker.nextNode()) {
    const node = walker.currentNode, parent = node.parentElement;
    if (parent.closest('pre, a, button') || !node.data.includes('.')) continue;
    collect(node.data, !!parent.closest('code'));
  }
  return [...paths];
}

function imageKey(path, cwd) {
  if (!path || /^(?:data:|blob:|https?:)/i.test(path)) return path;
  const share = sharedMedia(path);
  if (share) return JSON.stringify([share.host, share.prefix, share.relative]);
  try { return new URL(path, 'file://' + cwd + '/').href; }
  catch { return path; }
}

// Preserve Markdown placement. Other local references are collected below the
// text, without fetching every original or interpreting fenced code examples.
export function showReplyImages(body, text, cwd, threadId) {
  const seen = new Set();
  for (const button of body.querySelectorAll('.message-image-button')) {
    const key = imageKey(button.dataset.imagePath || button.dataset.imageSrc, cwd);
    if (seen.has(key)) button.remove();
    else seen.add(key);
  }
  if (!/\.(?:avif|bmp|gif|jpe?g|png|webp)\b/i.test(text)) return;
  const html = [];
  for (const path of replyPaths(body, 'image')) {
    const key = imageKey(path, cwd);
    if (seen.has(key)) continue;
    seen.add(key);
    html.push(renderImagePreview(path, {cwd, threadId, className:'reply-image-path', caption:true}));
  }
  if (!html.length) return;
  let grid = body.querySelector('.structured-message-images');
  if (!grid) {
    grid = document.createElement('div');
    grid.className = 'message-image-grid structured-message-images';
    body.append(grid);
  }
  grid.insertAdjacentHTML('beforeend', html.join(''));
}

// A generation event and the final Markdown often point to the same output.
export function syncGeneratedImages(turn) {
  const images = turn?.querySelectorAll('.assistant-generated-image');
  if (!images?.length) return;
  const shown = new Set([...turn.querySelectorAll('.turn-final-slot .message-image-button')]
    .map(button => button.dataset.imagePath || button.dataset.imageSrc));
  for (const image of images) {
    const buttons = [...image.querySelectorAll('.message-image-button')];
    image.hidden = buttons.length > 0 && buttons.every(button =>
      shown.has(button.dataset.imagePath || button.dataset.imageSrc));
  }
}

export function handleImageError(event) {
  const button = event.target.closest?.('.message-image-button');
  if (!button) return;
  if (button.dataset.imageFallback) {
    button.dataset.imageSrc = button.dataset.imageFallback;
    delete button.dataset.imageFallback;
    event.target.src = button.dataset.imageSrc;
    return;
  }
  if (button.classList.contains('reply-image-path')) {
    // A filename mentioned in prose need not actually exist.
    const turn = button.closest('.native-turn-timeline');
    button.remove();
    syncGeneratedImages(turn);
    return;
  }
  const turn = button.closest('.native-turn-timeline');
  const error = document.createElement('span');
  error.className = 'message-image-unavailable';
  error.textContent = '无法加载图片 · ' + button.dataset.imageTitle;
  button.replaceWith(error);
  syncGeneratedImages(turn);
}
