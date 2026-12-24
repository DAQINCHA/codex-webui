import { codexIcon } from '../codex-icons.js';
import { isVideoPath, localDownloadUrl, localImageUrl, localVideoUrl } from '../rendering.js';
import { workspaceUploadPath } from './access.js';

const filePrefix = '附件路径：';

// 只认上传接口生成的路径，普通路径、代码和手写说明仍是正文。
export function uploadName(path) {
  if (typeof path !== 'string' || !/^(?:[a-z]:)?[\\/]/i.test(path)) return '';
  return path.match(/[\\/]uploads[\\/]attachment-[a-z0-9]{6}[\\/]([^\\/\r\n]+)$/i)?.[1] || '';
}

export function incompleteAttachment(item) {
  return item.source === 'attachment' && !item.path;
}

export function previewableImage(name) {
  return /\.(?:avif|bmp|gif|jpe?g|png|webp)$/i.test(name);
}

export function buildUserInput(text, files) {
  const input = [];
  const lines = text ? [text] : [];
  for (const file of files) {
    const path = workspaceUploadPath(file.path);
    if (/\.(?:gif|jpe?g|png|webp)$/i.test(path)) input.push({type:'localImage', path});
    else lines.push(filePrefix + JSON.stringify(path));
  }
  if (lines.length) input.unshift({type:'text', text:lines.join('\n')});
  return input;
}

export function readUserInput(content = []) {
  const files = [], other = [], parts = [];
  for (const part of content) {
    if (part.type === 'text') parts.push(part.text);
    else if (/^local_?image$/i.test(part.type) && uploadName(part.path)) {
      files.push({source:'attachment', title:uploadName(part.path), path:part.path});
    } else other.push(part);
  }
  // 普通文件在发送时追加到末尾。兼容旧版用同一格式发送的图片。
  const text = parts.join('\n');
  if (!text.includes(filePrefix)) return {text, files, other};
  const lines = text.split('\n');
  const paths = [];
  while (lines.at(-1)?.startsWith(filePrefix)) {
    let path;
    try { path = JSON.parse(lines.at(-1).slice(filePrefix.length)) } catch { break }
    const title = uploadName(path);
    if (!title) break;
    paths.push({source:'attachment', title, path});
    lines.pop();
  }
  return {text:lines.join('\n'), files:files.concat(paths.reverse()), other};
}

// 跨窗口撤回时只有提交给 Codex 的完整输入。原窗口还能直接还原快捷命令和引用标签。
export function mergeWithdrawnDraft(current, original, input) {
  if (!original) {
    const {text, files, other} = readUserInput(input);
    const skills = other.filter(item => item.type === 'skill').map(({name, path}) =>
      ({source:'skill', id:'skill:' + path, name, path, title:name, icon:'wrench'}));
    original = {text, mentions:[...files, ...skills]};
  }
  const mentions = current.mentions.slice();
  for (const item of original.mentions) {
    const duplicate = mentions.some(old => item.id ? old.id === item.id :
      old.source === item.source && old.path === item.path);
    if (!duplicate) mentions.push(item);
  }
  return {text:[current.text, original.text].filter(Boolean).join('\n\n'), mentions};
}

export function userInputSummary(content) {
  const {text, files} = readUserInput(content);
  return text || files.map(file => file.title).join('、') || '（图片消息）';
}

export function showMessageAttachments(field, {files, other}) {
  const previous = field.previousElementSibling;
  if (previous?.classList.contains('message-attachments')) previous.remove();
  if (!files.length && !other.length) return;
  const tray = document.createElement('div');
  tray.className = 'message-attachments';
  for (const file of files) tray.append(attachmentCard(file));
  // 部分历史消息返回内嵌图片，不再带本地文件路径。
  for (const part of other) {
    if (part.type === 'image' && /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(part.url)) {
      tray.append(attachmentCard({title:'图片', preview:part.url}));
    }
  }
  if (tray.childElementCount) field.before(tray);
}

export function fileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  const mb = bytes >= 1024 * 1024;
  return +(bytes / (mb ? 1024 * 1024 : 1024)).toFixed(1) + (mb ? ' MB' : ' KB');
}

export function attachmentCard(file, remove) {
  const card = document.createElement('div');
  card.className = 'attachment-card';
  card.title = file.title;
  function fileLabel() {
    const label = document.createElement(file.path ? 'a' : 'div');
    label.className = 'attachment-file';
    if (file.path) {
      label.href = localDownloadUrl(file.path);
      label.download = file.title;
      if (isVideoPath(file.path)) {
        label.dataset.videoSrc = localVideoUrl(file.path);
        label.dataset.fileDownload = file.path;
      }
    }
    label.innerHTML = codexIcon('file') + '<span><span class="attachment-name"></span><small></small></span>';
    label.querySelector('.attachment-name').textContent = file.title;
    label.querySelector('small').textContent = file.error ? '上传失败，请移除后重试' :
      !file.path ? '上传中…' : label.dataset.videoSrc ? '播放视频' : Number.isFinite(file.size) ? fileSize(file.size) : '下载文件';
    if (file.error) label.classList.add('failed');
    return label;
  }
  const src = file.preview || (file.path && previewableImage(file.title) && localImageUrl(file.path));
  if (src) {
    const preview = document.createElement('button');
    preview.type = 'button';
    preview.className = 'attachment-image';
    if (file.path || !remove) preview.dataset.imageSrc = src;
    else preview.disabled = true;
    preview.dataset.imageTitle = file.title;
    preview.setAttribute('aria-label', '查看图片 ' + file.title);
    const image = document.createElement('img');
    image.alt = file.title;
    image.loading = 'lazy';
    image.onerror = () => preview.replaceWith(file.path || remove ? fileLabel() : '图片不可用');
    image.src = src;
    preview.append(image);
    card.append(preview);
  } else card.append(fileLabel());
  if (remove) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'attachment-remove';
    button.setAttribute('aria-label', '移除 ' + file.title);
    button.innerHTML = codexIcon('x');
    button.onclick = remove;
    card.append(button);
  }
  return card;
}
