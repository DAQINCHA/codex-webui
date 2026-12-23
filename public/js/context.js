import { codexIcon } from "../codex-icons.js";
import { formatAge, uiError } from "../i18n.js";
import { renderAssistantMarkdown } from "../rendering.js";

globalThis.__renderAssistantMarkdown = renderAssistantMarkdown;
const $ = (s) => document.querySelector(s);
const state = {
  library: {pins: [], branches: [], templates: []},
  queues: new Map(),
  imageViewerReturnFocus: null,
  historyScrollTop: 0,
  readingHistory: false,
  threadListSignature: '',
  events: null,
  rpcId: 1,
  threads: [],
  active: null,
  models: [],
  selectedModel: '',
  workspaceContext: null,
  projectless: false,
  composerMode: 'local',
  planMode: localStorage.getItem('webui-plan') === 'true',
  permissionMode: localStorage.getItem('codex-webui-permission-mode') || 'default',
  permissionProfiles: [],
  goalMode: false,
  backgroundAgentsVisible: false,
  cloudStartingState: null,
  placeholderText: null,
  composerMentions: [],
  turnWindow: null,
  tokenUsage: new Map(),
  items: new Map(),
  turns: new Map(),
  activities: new Map(),
  activityItems: new Map(),
  sideTasks: new Map(),
  dividers: new Map(),
  changes: new Map(),
  requestCards: new Map(),
  turnDiffs: new Map(),
  activeReview: null,
  account: null,
  connected: false,
  config: {home: '', defaultCwd: '', projectless: false}
};

const icons = {
  chevron: codexIcon('chevronRight', 'activity-chevron'),
  terminal: codexIcon('terminal'),
  file: codexIcon('file'),
  search: codexIcon('search'),
  tool: codexIcon('wrench'),
  check: codexIcon('check'),
};

export function hasComposerInput() {
  return Boolean($('#prompt').value.trim()) || state.composerMentions.some(item => item.source === 'skill');
}

function scrollBottom() {
  requestAnimationFrame(() => {
    const root = $('#conversation');
    if (!state.readingHistory) root.scrollTop = root.scrollHeight;
  });
}

function escapeHtml(v = '') {
  return String(v).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]))
}

function toast(text, duration = 2200) {
  const e = $('#toast');
  e.textContent = uiError(text);
  e.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => e.classList.remove('show'), duration)
}

export { toast, $, escapeHtml, formatAge, icons, scrollBottom, state };
