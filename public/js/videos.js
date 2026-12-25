import { localDownloadUrl, localVideoUrl } from '../rendering.js';
import { replyPaths } from './reply-media.js';
import { fileSize } from './attachments.js';

const MAX_PREVIEWS = 6;
const probing = new Map();

function probeVideo(path, cwd) {
  const src = localVideoUrl(path, cwd);
  if (probing.has(src)) return probing.get(src);
  const result = fetch(src, {method:'HEAD'}).then(response => {
    if (!response.ok || !response.headers.get('content-type')?.startsWith('video/')) return;
    const size = Number(response.headers.get('content-length'));
    const version = response.headers.get('etag') || src;
    let name = path.split(/[\\/]/).at(-1);
    try { name = decodeURIComponent(name); } catch { /* Literal percent sign. */ }
    return {src, path, name, size, version, download:localDownloadUrl(path, cwd)};
  }).catch(() => null).finally(() => probing.delete(src));
  probing.set(src, result);
  return result;
}

function createPlayer(file) {
  const player = document.createElement('video');
  player.controls = true;
  player.playsInline = true;
  player.preload = 'metadata';
  player.setAttribute('aria-label', file.name);
  player.onplay = () => {
    for (const other of document.querySelectorAll('.video-stage video')) {
      if (other !== player && !other.paused) other.pause();
    }
  };
  player.onerror = () => {
    const error = document.createElement('p');
    error.setAttribute('role', 'status');
    error.textContent = '无法播放此视频，请下载后用本机播放器打开。';
    player.replaceWith(error);
  };
  player.src = file.src;
  return player;
}

function bindVideoDownload(link, file) {
  const iphoneApp = /\biPhone\b/i.test(navigator.userAgent) &&
    (navigator.standalone || matchMedia('(display-mode: standalone)').matches);
  if (!iphoneApp) {
    link.href = file.download;
    link.download = file.name;
    return;
  }

  // A download link can leave a Home Screen app stuck in the iOS file viewer.
  const button = document.createElement('button');
  button.type = 'button';
  button.className = link.className;
  if (link.id) button.id = link.id;
  button.textContent = '下载';
  link.replaceWith(button);

  const controller = new AbortController();
  const fallback = window.isSecureContext
    ? '无法分享这个视频，请在 Safari 中打开同一会话下载。'
    : '系统分享需要 HTTPS，请在 Safari 中打开同一会话下载。';
  let prepared, expiry;
  function reset() {
    clearTimeout(expiry);
    prepared = null;
    button.textContent = '下载';
  }
  button.onclick = async () => {
    if (!navigator.share || !navigator.canShare) return alert(fallback);
    const firstTap = !prepared;
    let needsTap = false;
    button.disabled = true;
    clearTimeout(expiry);
    try {
      if (firstTap) {
        button.textContent = '下载中…';
        const response = await fetch(file.src, {signal:controller.signal});
        if (response.status !== 200) throw new Error('Video unavailable');
        const blob = await response.blob();
        if (!button.isConnected || controller.signal.aborted) return;
        if (!blob.size || !blob.type.startsWith('video/')) throw new Error('Invalid video');
        prepared = {files:[new File([blob], file.name, {type:blob.type})]};
        if (!navigator.canShare(prepared)) return alert(fallback);
        needsTap = navigator.userActivation?.isActive === false;
      }
      if (!needsTap) await navigator.share(prepared);
    } catch (error) {
      if (error.name === 'AbortError' || !button.isConnected) return;
      if (firstTap && prepared && error.name === 'NotAllowedError') needsTap = true;
      else alert(prepared ? fallback : '视频下载失败，请重试。');
    } finally {
      button.disabled = false;
      // A slow fetch can outlast the tap. Reuse the file on the next tap.
      if (needsTap) {
        button.textContent = '点此分享';
        expiry = setTimeout(reset, 120000);
      } else reset();
    }
  };
  return () => {
    controller.abort();
    reset();
    button.replaceWith(link);
  };
}

// Move the same player into the viewer and back to keep the playhead,
// playback speed and volume. Closing the viewer always stops the sound.
function expandVideo(file, inline) {
  const dialog = document.querySelector('#videoViewer');
  const stage = dialog.querySelector('.video-stage');
  const download = dialog.querySelector('a');
  dialog.querySelector('strong').textContent = file.name;
  dialog.querySelector('#videoViewerPath').textContent = file.path;
  const releaseDownload = bindVideoDownload(download, file);
  const player = inline?.querySelector('video') || createPlayer(file);
  stage.replaceChildren(player);
  dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
  dialog.onclose = () => {
    releaseDownload?.();
    player.pause();
    if (inline?.isConnected && !player.error) {
      inline.replaceChildren(player);
    } else {
      player.onerror = null;
      player.removeAttribute('src');
      player.load();
    }
    stage.replaceChildren();
    dialog.onclose = null;
  };
  dialog.showModal();
  void player.play().catch(() => {});
}

export function openVideoLink(link) {
  const src = link.dataset.videoSrc;
  const group = link.closest('.message-text')?.nextElementSibling;
  const inline = group?.querySelector('.video-stage[data-src="' + CSS.escape(src) + '"]');
  expandVideo({src, path:link.dataset.fileDownload, name:link.download, download:link.href}, inline);
}

function videoCard(file) {
  const card = document.createElement('figure');
  card.className = 'reply-video';
  card.innerHTML = '<div class="video-stage"><button type="button" class="video-play"><img alt="" loading="lazy" decoding="async"></button></div>' +
    '<figcaption><span></span><small></small><button type="button">放大</button><a>下载</a></figcaption>';
  const stage = card.querySelector('.video-stage'), play = stage.querySelector('button');
  const poster = play.querySelector('img'), download = card.querySelector('a');
  stage.dataset.src = file.src;
  poster.onerror = () => poster.remove();
  poster.src = file.src + '&poster=1';
  play.setAttribute('aria-label', '播放 ' + file.name);
  play.onclick = () => {
    const player = createPlayer(file);
    if (poster.naturalWidth) player.poster = poster.src;
    stage.replaceChildren(player);
    player.focus({preventScroll:true});
    void player.play().catch(() => {});
  };
  const name = card.querySelector('span');
  name.textContent = file.name;
  name.title = file.path;
  card.querySelector('small').textContent = fileSize(file.size);
  card.querySelector('figcaption button').onclick = () => expandVideo(file, stage);
  bindVideoDownload(download, file);
  return card;
}

export async function showReplyVideos(body, text, cwd) {
  const previous = body.nextElementSibling;
  const paths = /\.(?:mp4|m4v|mov|webm|ogv)\b/i.test(text) ? replyPaths(body, 'video') : [];
  const key = JSON.stringify([cwd, ...paths]);
  // A timeline sync replaces the Markdown. Keep active players outside it.
  if (previous?.classList.contains('reply-videos')) {
    if (previous.dataset.key === key) return;
    previous.remove();
  }
  if (!paths.length) return;
  const list = document.createElement('div');
  list.className = 'reply-videos';
  list.dataset.key = key;
  body.after(list);
  const files = await Promise.all(paths.map(path => probeVideo(path, cwd)));
  if (!list.isConnected) return;
  const seen = new Set(), root = list.closest('#conversation, #sideChatLog');
  const following = root && root.scrollHeight - root.clientHeight - root.scrollTop < 60;
  for (const file of files) {
    if (!file || seen.has(file.version)) continue;
    seen.add(file.version);
    list.append(videoCard(file));
    if (seen.size >= MAX_PREVIEWS) break;
  }
  if (following && seen.size) root.scrollTop = root.scrollHeight;
}
