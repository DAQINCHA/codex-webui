import { $, toast } from './context.js';
import { openFolderPicker } from './workspace.js';
import { setMobileSidebarOpen } from './panels.js';

export function editLabel(title, value, maxLength, save) {
  const dialog = $('#labelDialog'), input = $('#labelInput'), error = $('#labelError');
  const button = $('#labelForm button');
  $('#labelTitle').textContent = title;
  input.maxLength = maxLength;
  input.value = value;
  error.textContent = '';
  $('#labelForm').onsubmit = async event => {
    event.preventDefault();
    if (!input.value.trim()) { error.textContent = '请输入名称'; return input.focus(); }
    button.disabled = true;
    try {
      await save(input.value.trim());
      dialog.close();
    } catch (reason) { error.textContent = reason.message; }
    finally { button.disabled = false; }
  };
  dialog.showModal();
  input.select();
}

function action(label, run, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.onclick = run;
  return button;
}

function addressRow(host, port) {
  const row = document.createElement('div'), input = document.createElement('input'), label = document.createElement('span');
  label.textContent = /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ? 'Tailscale' : '局域网';
  row.className = 'guest-address';
  input.readOnly = true;
  input.value = 'http://' + (host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host) + ':' + port + '/';
  input.setAttribute('aria-label', label.textContent + '访客地址');
  input.onclick = () => input.select();
  const copy = action('复制地址', async () => {
    try { await navigator.clipboard.writeText(input.value); }
    catch {
      // Plain HTTP on the LAN may not provide navigator.clipboard.
      input.focus();
      input.select();
      if (!document.execCommand?.('copy')) return toast('已选中地址，请手动复制');
    }
    copy.textContent = '已复制';
    setTimeout(() => { copy.textContent = '复制地址'; }, 1600);
  });
  row.append(label, input, copy);
  return row;
}

export function initGuestSettings() {
  const dialog = $('#guestDialog'), form = $('#guestPasswordForm'), error = $('#guestError');
  const settings = $('#guestSettings'), toggle = $('#toggleGuests');
  const password = $('#guestPassword'), edit = $('#editGuestPassword');
  let current, loading;

  function showPassword(show) {
    form.reset();
    form.hidden = !show;
    edit.setAttribute('aria-expanded', String(show));
    if (show) password.focus();
  }

  function render(data) {
    current = data;
    settings.hidden = false;
    error.textContent = data.error;
    $('#guestStatus').textContent = data.online ? '访客访问已开启' : '访客访问已关闭';
    toggle.textContent = data.enabled ? '关闭访问' : '开启访问';
    toggle.className = data.online ? 'destructive' : 'primary';
    edit.textContent = data.hasPassword ? '修改密码' : '设置密码';
    const hosts = data.addresses.map(host => ['0.0.0.0','::'].includes(host) ? location.hostname : host);
    $('#guestAddresses').replaceChildren(...hosts.map(host => addressRow(host, data.port)));
    if (!hosts.length) $('#guestAddresses').textContent = '当前服务仅监听本机。请先配置局域网监听地址。';
    const list = $('#guestWorkspaceList');
    list.replaceChildren();
    if (!data.workspaces.length) list.textContent = '先添加同事可以使用的工作区。';
    for (const {id, name, path, available} of data.workspaces) {
      const row = document.createElement('div'), title = document.createElement('strong');
      const detail = document.createElement('small'), buttons = document.createElement('div');
      row.className = 'guest-root';
      title.textContent = name;
      if (id === data.defaultId || !available) {
        const badge = document.createElement('span');
        badge.textContent = available ? '默认' : '目录不可用';
        title.append(badge);
      }
      detail.textContent = path;
      if (id !== data.defaultId && available) buttons.append(action('设为默认', () => change({action:'default', id})));
      buttons.append(action('改名', () => editLabel('工作区显示名称', name, 80,
        name => submit({action:'rename', id, name}))));
      buttons.append(action('移除', () => {
        if (confirm('停止分享“' + name + '”？将尝试停止该工作区的访客任务并清空待发队列，保留文件和对话。')) {
          change({action:'remove', id});
        }
      }, 'destructive'));
      row.append(title, detail, buttons);
      list.append(row);
    }
  }

  async function submit(change) {
    settings.inert = true;
    error.textContent = change ? '' : '正在读取设置…';
    const request = loading = new AbortController();
    try {
      const response = await fetch('/api/guest-settings', {
        signal:request.signal, cache:'no-store', ...(change && {
          method:'POST', headers:{'content-type':'application/json'},
          body:JSON.stringify({...change, revision:current.revision})
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '无法更新访客设置');
      if (loading === request) render(data);
    } finally { if (loading === request) settings.inert = false; }
  }

  async function change(params) {
    try { await submit(params); return true; }
    catch (reason) {
      if (reason.name !== 'AbortError') error.textContent = reason.message;
      return false;
    }
  }

  $('#manageGuests').hidden = false;
  $('#manageGuests').onclick = () => {
    setMobileSidebarOpen(false);
    settings.hidden = true;
    dialog.showModal();
    change();
  };
  dialog.onclose = () => { loading?.abort(); showPassword(false); };
  edit.onclick = () => showPassword(form.hidden);
  $('#cancelGuestPassword').onclick = () => showPassword(false);
  form.onsubmit = async event => {
    event.preventDefault();
    if (password.value !== $('#guestPasswordAgain').value) {
      error.textContent = '两次输入的密码不一致';
      return $('#guestPasswordAgain').select();
    }
    if (await change({action:'password', password:password.value})) {
      showPassword(false);
      error.textContent = current.online ? '密码已更新，访客需重新登录。' : '密码已保存。';
    }
  };
  toggle.onclick = () => {
    if (current.enabled) {
      if (confirm('关闭访客访问？所有访客会断开连接，将尝试停止访客任务并清空待发队列。')) change({action:'disable'});
    } else if (!current.hasPassword || !form.hidden) {
      error.textContent = '请先保存访客密码。';
      if (form.hidden) showPassword(true);
      else password.focus();
    } else if (confirm('开启访客访问？访客可选择完全访问权限，使用你的 Codex 登录和额度，并执行工作区外的命令。')) {
      change({action:'enable'});
    }
  };
  $('#addGuestWorkspace').onclick = () => openFolderPicker(path => {
    editLabel('共享工作区名称', path.split('/').filter(Boolean).at(-1) || path, 80,
      name => submit({action:'add', path, name}));
  });
}
