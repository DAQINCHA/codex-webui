const shellLanguages = /^(?:sh|bash|zsh|ksh|fish|shell|shellscript|shell-session|console|terminal)$/i;
const shellHint = /^[ \t]*(?:#!.*\b(?:ba|z|k)?sh\b|set -[a-z]+\b|export \w+=|(?:echo|cd|sudo|git|npm|curl|ssh|scp|docker)\s+|[a-zA-Z_]\w*=\$\()/m;
const shellKeywords = new Set('if then elif else fi for while until do done case esac in function export local return exit'.split(' '));
const shellTokens = /(?:^|[ \t])#[^\n]*|\\[\s\S]|'[^']*'?|"(?:[^"\\]|\\[\s\S])*"?|\$(?:\{[^}\n]*\}?|\w+|[?#@*!$-])|--?[\w-]+|[a-zA-Z_][\w.-]*|\d+|[;&|(){}\n]/gm;
const interpolation = /\\[\s\S]|\$(?:\{[^}\n]*\}?|\w+|[?#@*!$-])/g;

const keywords = new Set(('as async await break case catch class const continue def default delete do elif else enum ' +
  'except export extends false finally fn for from func function if import in interface is let match new none null ' +
  'of pass public raise return static struct switch this throw true try type typeof undefined var void while with yield ' +
  'and or not select where join on group order by limit insert into update values create table').split(' '));
const programTokens = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?|`(?:[^`\\]|\\[\s\S])*`?|\b[\w$]+\b/g;
const scriptTokens = /#[^\n]*|"(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?|\b[\w$]+\b/g;
const markupTokens = /<!--[\s\S]*?(?:-->|$)|<\/?[\w:-]+|"(?:[^"\\]|\\[\s\S])*"?|'[^']*'?|[\w:-]+/g;

export function detectCodeLanguage(code) {
  return shellHint.test(code) ? 'shell' : '';
}

// Only fixed token types produce markup. Escape all source text, including the gaps.
function paint(code, tokens, classify, escape) {
  let html = '', offset = 0;
  for (const match of code.matchAll(tokens)) {
    const text = match[0], end = match.index + text.length;
    const type = classify(text, end);
    if (!type) continue;
    const value = type === 'interpolated'
      ? paint(text, interpolation, part => part.startsWith('$') && 'variable', escape)
      : escape(text);
    html += escape(code.slice(offset, match.index)) + `<span class="syntax-${type}">${value}</span>`;
    offset = end;
  }
  return html + escape(code.slice(offset));
}

function shellClassifier(code) {
  let command = true;
  return (text, end) => {
    if (/^[ \t]?#/.test(text)) return 'comment';
    if (/^[;&|(){}\n]$/.test(text)) {
      command = true;
      return;
    }
    if (text.startsWith('\\')) return;
    const first = command;
    command = false;
    if (text.startsWith('"')) return 'interpolated';
    if (text.startsWith("'")) return 'string';
    if (text.startsWith('$') || code[end] === '=') return 'variable';
    if (text.startsWith('-') || /^\d/.test(text)) return 'number';
    if (shellKeywords.has(text)) {
      command = /^(if|then|elif|else|while|until|do)$/.test(text);
      return 'keyword';
    }
    if (first) return 'command';
  };
}

export function highlightCode(code, lang, escape) {
  // Large logs must stay cheap to render on every streaming update.
  if (!lang || /^(text|txt|plaintext|plain|log)$/i.test(lang) || code.length > 65536) return escape(code);
  if (shellLanguages.test(lang)) return paint(code, shellTokens, shellClassifier(code), escape);

  const markup = /^(html?|xml|svg|vue)$/i.test(lang);
  const script = /^(py|python|rb|ruby|ya?ml|toml|ini|dockerfile|powershell|ps1)$/i.test(lang);
  const tokens = markup ? markupTokens : script ? scriptTokens : programTokens;
  return paint(code, tokens, (text, end) => {
    if (/^(#|\/\/|\/\*|<!--)/.test(text)) return 'comment';
    if (/^["'`]/.test(text)) return /^\s*:/.test(code.slice(end)) ? 'variable' : 'string';
    if (markup) return text.startsWith('<') ? 'keyword' : code[end] === '=' && 'variable';
    if (/^\d/.test(text)) return 'number';
    if (keywords.has(text.toLowerCase())) return 'keyword';
    if (code[end] === '(') return 'command';
    if (code[end] === ':' || (script && code[end] === '=')) return 'variable';
  }, escape);
}
