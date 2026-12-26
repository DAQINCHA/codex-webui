// 仅在当前窗口的 WebUI 主页面运行。原生窗口和网页均使用左上角为原点的逻辑坐标。
((css, name, tip, kind, controlsEnd) => {
  const root = document.documentElement;
  const bar = document.querySelector('.topbar');
  const brand = bar?.querySelector('.window-brand');
  const actions = bar?.querySelector('.top-actions');
  const search = document.getElementById('sidebarSearchButton');
  const toggle = document.getElementById('toggleSidebar');
  if (!brand || !actions || !search || !toggle) return false;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);

  const button = document.createElement('button');
  button.id = 'macHostSwitch';
  button.type = 'button';
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-describedby', 'statusText');
  const label = document.createElement('span');
  button.append(label);
  actions.insertBefore(button, document.getElementById('toggleSidePanel'));
  button.addEventListener('click', event => {
    event.stopPropagation();
    const rect = button.getBoundingClientRect();
    window.webkit.messageHandlers.shellHosts.postMessage({x: rect.left, y: rect.bottom + 4});
  });

  const handles = [...document.querySelectorAll('.panel-resizer')];
  let previous = '';
  let pending = 0;
  function report() {
    pending = 0;
    const row = bar.getBoundingClientRect();
    // 新对话内容会随按钮宽度居中，改用第二行的品牌图标作为左对齐基准。
    const icon = document.querySelector('#sidebar #sidebarCodexMark, #newTask .icon-slot')?.getBoundingClientRect();
    const sidebar = document.getElementById('sidebar')?.getBoundingClientRect();
    // 以侧栏自身为参照，开合过渡中的 translateX 不改变左边距。
    const left = icon?.width && sidebar?.width ? icon.left - sidebar.left : null;
    const hotRects = [];
    for (const item of [...bar.querySelectorAll('button'), ...handles]) {
      const {left: x, top: y, width: w, height: h} = item.getBoundingClientRect();
      if (w && h && y < row.bottom) hotRects.push({x, y, w, h});
    }
    const layout = {
      left,
      center: row.top + row.height / 2,
      height: row.bottom,
      modal: !!document.querySelector('dialog[open]'),
      hotRects
    };
    const key = JSON.stringify(layout);
    if (key === previous) return;
    previous = key;
    root.style.setProperty('--mac-toolbar-height', row.bottom + 'px');
    window.webkit.messageHandlers.shellLayout.postMessage(layout);
  }
  function schedule() {
    if (!pending) pending = requestAnimationFrame(report);
  }
  function updateHost(name, tip, kind) {
    label.textContent = name;
    button.dataset.hostKind = kind;
    button.title = tip;
    button.setAttribute('aria-label', '切换设备，当前为' + name);
    schedule();
  }
  function inset(value) {
    // 预留宽度和左侧内边距必须同帧变化。只暂停本次布局的过渡，保留用户开合侧栏的动画。
    const transition = bar.style.transition;
    bar.style.transition = 'none';
    root.style.setProperty('--mac-controls-end', value + 'px');
    root.classList.toggle('mac-fullscreen', value === 8);
    cancelAnimationFrame(pending);
    report();
    bar.style.transition = transition;
  }
  window.__codexShell = {updateHost, inset};
  updateHost(name, tip, kind);
  inset(controlsEnd);
  const resize = new ResizeObserver(schedule);
  for (const el of [bar, brand, actions, button, ...handles]) resize.observe(el);
  const changes = new MutationObserver(schedule);
  changes.observe(root, {attributes: true, attributeFilter: ['class']});
  changes.observe(document.body, {attributes: true, subtree: true, attributeFilter: ['open', 'inert']});
  changes.observe(bar, {attributes: true, subtree: true, attributeFilter: ['hidden', 'data-pending-visible']});
  window.addEventListener('resize', schedule);
  bar.addEventListener('transitionend', schedule);
  return true;
})
