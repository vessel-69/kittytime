import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_PATH = join(__dirname, '..', 'data', 'languages.json');

// Language metadata derived from Hackatime's config/languages.yml
// (itself derived from GitHub's linguist languages.yml, MIT licensed).
let catalog = null;
let aliasMap = null;
let extensionMap = null;
let filenameMap = null;

function load() {
  if (catalog) return;
  catalog = JSON.parse(readFileSync(DATA_PATH, 'utf8'));
  aliasMap = new Map();
  extensionMap = new Map();
  filenameMap = new Map();
  for (const [name, info] of Object.entries(catalog)) {
    aliasMap.set(name.toLowerCase(), name);
    for (const alias of info.aliases || []) {
      aliasMap.set(String(alias).toLowerCase(), name);
    }
    for (const file of info.filenames || []) {
      filenameMap.set(String(file).toLowerCase(), name);
    }
  }
  // Some extensions collide (for example XML lists .rs and .ts as secondary
  // extensions). The first extension listed for a language is its primary
  // extension, so give primary extensions priority over secondary ones.
  for (const [name, info] of Object.entries(catalog)) {
    const exts = info.extensions || [];
    if (exts[0]) {
      const key = String(exts[0]).toLowerCase();
      if (!extensionMap.has(key)) extensionMap.set(key, name);
    }
  }
  for (const [name, info] of Object.entries(catalog)) {
    for (const ext of (info.extensions || []).slice(1)) {
      const key = String(ext).toLowerCase();
      if (!extensionMap.has(key)) extensionMap.set(key, name);
    }
  }
  // Resolve the most common ambiguous extensions in favour of the language
  // coders actually mean (e.g. .rs is Rust, not RenderScript or XML).
  const overrides = {
    '.rs': 'Rust', '.ts': 'TypeScript', '.tsx': 'TSX', '.jsx': 'JavaScript',
    '.md': 'Markdown', '.h': 'C', '.pl': 'Perl', '.sql': 'SQL', '.sh': 'Shell',
    '.bash': 'Shell', '.zsh': 'Shell', '.json': 'JSON', '.yml': 'YAML', '.yaml': 'YAML',
    '.go': 'Go', '.rb': 'Ruby', '.java': 'Java', '.c': 'C', '.cpp': 'C++', '.cs': 'C#',
    '.php': 'PHP', '.swift': 'Swift', '.kt': 'Kotlin', '.lua': 'Lua', '.luau': 'Luau',
    '.svelte': 'Svelte', '.vue': 'Vue', '.ex': 'Elixir', '.exs': 'Elixir', '.zig': 'Zig',
  };
  for (const [ext, name] of Object.entries(overrides)) {
    if (catalog[name]) extensionMap.set(ext, name);
  }
}

export const AUTO_DETECTED = 'AUTO_DETECTED';
export const DEFAULT_COLOR = '#888888';

function basename(entity) {
  const normalized = String(entity || '').replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx === -1 ? normalized : normalized.slice(idx + 1);
}

export function findName(raw) {
  load();
  if (raw == null) return null;
  const key = String(raw).trim().toLowerCase();
  if (!key) return null;
  return aliasMap.get(key) || null;
}

export function blankOrUnknown(raw) {
  return raw == null || String(raw).trim() === '' || String(raw).trim().toLowerCase() === 'unknown';
}

export function detectFromEntity(entity) {
  load();
  if (!entity) return null;
  const base = basename(entity).toLowerCase();
  if (!base) return null;
  if (filenameMap.has(base)) return filenameMap.get(base);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null; // dotfiles like .bashrc: handled by filename map only
  const ext = base.slice(dot);
  return extensionMap.get(ext) || null;
}

/**
 * Mirrors Hackatime's LanguageUtils.fill_missing_language:
 * - browser entities (type domain/url) are never guessed
 * - .luau is authoritative
 * - IDLE entities are Python
 * - blank / "unknown" / "AUTO_DETECTED" get inferred from filename/extension
 * - "AUTO_DETECTED" that cannot be inferred becomes "Unknown"
 */
export function fillMissingLanguage(raw, { entity, editor, type } = {}) {
  load();
  let value = raw;
  const autoDetected = value === AUTO_DETECTED;
  if (autoDetected) value = null;

  const isBrowser = type === 'domain' || type === 'url';
  let filled = null;
  if (isBrowser) {
    filled = value;
  } else {
    const ext = basename(entity).toLowerCase();
    const dot = ext.lastIndexOf('.');
    const extension = dot > 0 ? ext.slice(dot) : '';
    if (extension === '.luau') {
      filled = detectFromEntity(entity);
    }
    if (!filled && String(editor || '').toLowerCase() === 'idle') filled = 'Python';
    if (!filled) {
      filled = blankOrUnknown(value) ? detectFromEntity(entity) : value;
    }
  }
  if (!filled && autoDetected) return 'Unknown';
  return filled || null;
}

export function displayName(raw) {
  if (blankOrUnknown(raw)) return 'Unknown';
  return findName(raw) || String(raw);
}

export function color(raw) {
  load();
  const name = findName(raw);
  if (!name) return DEFAULT_COLOR;
  return catalog[name]?.color || DEFAULT_COLOR;
}

export function canonicalName(raw) {
  const found = findName(raw);
  return found || (blankOrUnknown(raw) ? null : String(raw));
}
