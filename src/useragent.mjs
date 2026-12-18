// Best-effort WakaTime user-agent / plugin parser.
// Based on observed formats handled by Hackatime's WakatimeUserAgentParser.

const OS_MAP = {
  linux: 'linux',
  darwin: 'macos',
  mac: 'macos',
  macos: 'macos',
  windows: 'windows',
  win: 'windows',
  win32: 'windows',
  wsl: 'wsl',
  freebsd: 'freebsd',
  openbsd: 'openbsd',
  netbsd: 'netbsd',
  android: 'android',
  ios: 'ios',
};

const BROWSER_EDITORS = new Set([
  'arc', 'brave', 'chrome', 'chromium', 'edge', 'firefox', 'floorp', 'librewolf',
  'microsoft-edge', 'opera', 'opera-gx', 'safari', 'vivaldi', 'waterfox', 'zen',
]);

const EDITOR_ALIASES = {
  'visual studio code': 'vscode',
  'visual studio code - insiders': 'vscode',
  visualstudiocode: 'vscode',
  'vs code': 'vscode',
  code: 'vscode',
  'code - oss': 'code-oss',
  vscodium: 'vscodium',
  cursor: 'cursor',
  windsurf: 'windsurf',
  'intellij idea': 'intellijidea',
  intellijidea: 'intellijidea',
  'intellij-idea': 'intellijidea',
  pycharm: 'pycharm',
  webstorm: 'webstorm',
  goland: 'goland',
  clion: 'clion',
  rider: 'rider',
  datagrip: 'datagrip',
  phpstorm: 'phpstorm',
  rubymine: 'rubymine',
  rustrover: 'rustrover',
  'android studio': 'androidstudio',
  'sublime text': 'sublime',
  sublimetext: 'sublime',
  sublime: 'sublime',
  neovim: 'neovim',
  nvim: 'neovim',
  vim: 'vim',
  emacs: 'emacs',
  zed: 'zed',
  zedpreview: 'zed',
  godot: 'godot',
  figma: 'figma',
  obsidian: 'obsidian',
  terminal: 'terminal',
  iterm: 'terminal',
  iterm2: 'terminal',
  fish: 'fish',
  zsh: 'zsh',
  bash: 'bash',
  xcode: 'xcode',
  textmate: 'textmate',
  eclipse: 'eclipse',
  netbeans: 'netbeans',
  idle: 'idle',
};

const RUNTIME_TOKENS = new Set([
  'wakatime-cli', 'wakatime', 'wakatime-ls', 'exec-wakatime', 'mcp-wakatime',
  'node', 'python', 'python3', 'ruby', 'java', 'go', 'bun', 'deno', 'dotnet',
]);

function productName(token) {
  return String(token || '').replace(/^["'\\]+|["'\\]+$/g, '').split('/')[0].trim();
}

function versionOf(token) {
  const parts = String(token || '').split('/');
  return parts.length > 1 ? parts.slice(1).join('/') : '';
}

function normalizeOs(token) {
  const raw = String(token || '').trim().toLowerCase();
  if (!raw) return '';
  // Platform strings like Linux-6.1-x86_64 or Darwin-23.4.0
  const head = raw.split(/[-_ ]/)[0];
  return OS_MAP[head] || head;
}

function normalizeEditor(token) {
  const lower = productName(token).toLowerCase();
  if (!lower) return '';
  return EDITOR_ALIASES[lower] || lower;
}

export function isBrowserEditor(editor) {
  return BROWSER_EDITORS.has(String(editor || '').trim().toLowerCase());
}

export function browserEditors() {
  return [...BROWSER_EDITORS];
}

export function parseUserAgent(userAgent, { category } = {}) {
  const empty = { os: '', editor: '', ai_model: '' };
  if (!userAgent || typeof userAgent !== 'string') return empty;
  const ua = userAgent.trim();
  if (!ua) return empty;

  // Modern wakatime-cli format: wakatime/13.0.7 (Linux-6.1-x86_64) vscode/1.85.0 vscode-wakatime/24.0.0
  const modern = /^wakatime\/\S*\s+\(([^)]+)\)(?:\s+(.*))?$/i.exec(ua);
  if (modern) {
    const platform = modern[1];
    const chain = (modern[2] || '').replace(/\\"/g, '"').replace(/^"|"$/g, '').trim();
    const tokens = chain ? chain.split(/\s+/) : [];
    let editor = '';
    let aiModel = '';
    let os = '';
    for (const token of tokens) {
      const name = productName(token);
      const lower = name.toLowerCase();
      const normalized = normalizeEditor(token);
      if (BROWSER_EDITORS.has(lower) && lower !== 'code') {
        if (!editor) editor = lower;
        continue;
      }
      if (RUNTIME_TOKENS.has(lower)) continue;
      if (OS_MAP[lower]) {
        if (!os) os = OS_MAP[lower];
        continue;
      }
      // Skip generic plugin suffixes like vscode-wakatime, wakatime-cli
      if (lower.includes('wakatime')) continue;
      if (!editor) {
        editor = normalized;
      }
      if (category === 'ai coding' && !aiModel && /(claude|codex|gemini|copilot)/i.test(lower)) {
        aiModel = lower;
      }
    }
    if (!os) os = normalizeOs(platform);
    return { os, editor: editor || '', ai_model: aiModel };
  }

  // Browser extension heartbeats and legacy formats:
  // Chrome/120.0.0.0 ... or Firefox/121.0
  const first = /^\s*([^/\s]+)\/([^/\s]+)/.exec(ua);
  if (first) {
    const product = first[1];
    const lower = product.toLowerCase();
    if (ua.toLowerCase().includes('wakatime')) {
      // Something like "VSCode/1.85.0 ... wakatime/..."
      const osMatch = /(Windows|Macintosh|Mac OS X|Linux|CrOS)/i.exec(ua);
      return {
        os: osMatch ? normalizeOs(osMatch[1]) : '',
        editor: normalizeEditor(product),
        ai_model: '',
      };
    }
    if (BROWSER_EDITORS.has(lower) || /mozilla|applewebkit|gecko/i.test(ua)) {
      const osMatch = /(Windows|Macintosh|Mac OS X|Linux|CrOS)/i.exec(ua);
      return {
        os: osMatch ? normalizeOs(osMatch[1]) : '',
        editor: BROWSER_EDITORS.has(lower) ? lower : '',
        ai_model: '',
      };
    }
    return { os: '', editor: normalizeEditor(product), ai_model: '' };
  }

  return empty;
}
