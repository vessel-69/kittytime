import { createHash } from 'node:crypto';
import { parseUserAgent, isBrowserEditor, browserEditors } from './useragent.mjs';
import { fillMissingLanguage, findName, AUTO_DETECTED } from './language.mjs';
import { localDateString, addDays, todayString, startOfDayEpoch, endOfDayEpoch } from './time.mjs';

export const HEARTBEAT_TIMEOUT_SECONDS = 120;
export const STREAK_DAY_SECONDS = 15 * 60;

export const LAST_LANGUAGE_SENTINEL = '<<LAST_LANGUAGE>>';
export const LAST_BRANCH_SENTINEL = '<<LAST_BRANCH>>';
export const LAST_PROJECT_SENTINEL = '<<LAST_PROJECT>>';

export const EPOCH_SANE_MIN = 1_000_000_000;
export const EPOCH_SANE_MAX = 2_000_000_000;
export const WINDOWS_EPOCH_OFFSET = 11_644_473_600;
export const MAX_VALID_TIMESTAMP = 253402300799;

export const HEARTBEAT_KEYS = [
  'ai_input_tokens', 'ai_line_changes', 'ai_model', 'ai_output_tokens', 'ai_prompt_length',
  'ai_session', 'ai_subscription_plan', 'branch', 'category', 'created_at', 'cursorpos',
  'editor', 'entity', 'human_line_changes', 'is_write', 'language', 'line_additions',
  'line_deletions', 'lineno', 'lines', 'machine', 'operating_system', 'project',
  'project_root_count', 'time', 'type', 'user_agent', 'plugin',
];

export const EXCLUDED_CATEGORIES = ['browsing', 'meeting', 'communicating'];

export class InvalidHeartbeatTime extends Error {
  constructor(message) {
    super(message || 'time must be a Unix epoch timestamp');
    this.name = 'InvalidHeartbeatTime';
  }
}

function stripNullBytes(value) {
  if (typeof value === 'string') return value.replace(/\0/g, '');
  if (Array.isArray(value)) return value.map(stripNullBytes);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = stripNullBytes(v);
    return out;
  }
  return value;
}

export function normalizeEpochTime(value) {
  let t;
  if (typeof value === 'string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) {
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) throw new InvalidHeartbeatTime('time must be a Unix epoch timestamp or parseable date');
    t = parsed / 1000;
  } else {
    t = Number(value);
  }
  if (!Number.isFinite(t)) throw new InvalidHeartbeatTime('time must be a Unix epoch timestamp');
  if (t >= EPOCH_SANE_MIN && t < EPOCH_SANE_MAX) return t;
  for (const scale of [1e3, 1e6, 1e9]) {
    const scaled = t / scale;
    if (scaled >= EPOCH_SANE_MIN && scaled < EPOCH_SANE_MAX) return scaled;
  }
  const windows = t - WINDOWS_EPOCH_OFFSET;
  if (windows >= EPOCH_SANE_MIN && windows < EPOCH_SANE_MAX) return windows;
  throw new InvalidHeartbeatTime(`time must be Unix epoch seconds between ${EPOCH_SANE_MIN} and ${EPOCH_SANE_MAX - 1}`);
}

function intOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function boolOrFalse(value) {
  return value === true || value === 1 || value === '1' || value === 'true' ? 1 : 0;
}

function sanitizeProject(project) {
  if (project == null) return null;
  return stripNullBytes(String(project)).replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

export function defaultCategory(category, type) {
  if (category != null && String(category).trim() !== '') return String(category).trim();
  if (type === 'domain' || type === 'url') return 'browsing';
  return 'coding';
}

export function generateFieldsHash(attributes) {
  const keys = [
    'user_id', 'branch', 'category', 'dependencies', 'editor', 'entity', 'language',
    'machine', 'operating_system', 'project', 'type', 'user_agent', 'line_additions',
    'line_deletions', 'lineno', 'lines', 'cursorpos', 'project_root_count', 'time', 'is_write',
  ];
  const aiKeys = [
    'ai_model', 'ai_session', 'ai_subscription_plan', 'ai_input_tokens', 'ai_output_tokens',
    'ai_prompt_length', 'ai_line_changes', 'human_line_changes',
  ];
  const payload = {};
  for (const k of keys) payload[k] = attributes[k] === undefined ? null : attributes[k];
  for (const k of aiKeys) if (attributes[k] !== undefined && attributes[k] !== null) payload[k] = attributes[k];
  return createHash('md5').update(JSON.stringify(payload)).digest('hex');
}

function placeholderContextFor(db, user, project, state) {
  if (!project) return {};
  if (!state.contexts[project]) state.contexts[project] = {};
  const context = state.contexts[project];
  if (!('language' in context)) {
    const row = db.prepare(`
      SELECT language FROM heartbeats
      WHERE user_id = ? AND project = ? AND language IS NOT NULL AND language != '' AND language != ?
      ORDER BY time DESC, id DESC LIMIT 1
    `).get(user.id, project, LAST_LANGUAGE_SENTINEL);
    context.language = row?.language ?? null;
  }
  if (!('branch' in context)) {
    const row = db.prepare(`
      SELECT branch FROM heartbeats
      WHERE user_id = ? AND project = ? AND branch IS NOT NULL AND branch != '' AND branch != ?
      ORDER BY time DESC, id DESC LIMIT 1
    `).get(user.id, project, LAST_BRANCH_SENTINEL);
    context.branch = row?.branch ?? null;
  }
  return context;
}

function normalizeHeartbeat(db, user, rawInput, ctx, state) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new Error('heartbeat must be an object');
  }
  const input = stripNullBytes(rawInput);
  const attrs = {};
  for (const key of HEARTBEAT_KEYS) {
    if (input[key] !== undefined) attrs[key] = input[key];
  }

  attrs.time = normalizeEpochTime(attrs.time);
  const sourceType = attrs.entity === 'test.txt' ? 'test_entry' : 'direct_entry';
  attrs.project = sanitizeProject(attrs.project);

  // Resolve WakaTime placeholder sentinels.
  const languageFromPlaceholder = attrs.language === LAST_LANGUAGE_SENTINEL;
  const branchFromPlaceholder = attrs.branch === LAST_BRANCH_SENTINEL;
  const contextProject = attrs.project === LAST_PROJECT_SENTINEL ? state.lastProject : attrs.project;
  if (languageFromPlaceholder || branchFromPlaceholder) {
    const context = placeholderContextFor(db, user, contextProject, state);
    if (languageFromPlaceholder) attrs.language = context.language ?? null;
    if (branchFromPlaceholder) attrs.branch = context.branch ?? null;
  }

  attrs.category = defaultCategory(attrs.category, attrs.type);
  attrs.user_agent = attrs.user_agent || attrs.plugin || ctx.user_agent || null;
  delete attrs.plugin;

  const parsed = parseUserAgent(attrs.user_agent, { category: attrs.category });
  const editor = parsed.editor || attrs.editor || null;
  const operatingSystem = parsed.os || attrs.operating_system || null;
  const aiModel = attrs.ai_model || parsed.ai_model || null;

  const knownLanguage = attrs.language && (
    languageFromPlaceholder || findName(attrs.language) || attrs.language === AUTO_DETECTED
  ) ? attrs.language : null;
  const inferred = fillMissingLanguage(knownLanguage, {
    entity: attrs.entity,
    editor,
    type: attrs.type,
  });

  const dependencies = Array.isArray(attrs.dependencies)
    ? JSON.stringify(attrs.dependencies.map(String))
    : (typeof attrs.dependencies === 'string' && attrs.dependencies ? attrs.dependencies : null);

  const now = Math.floor(Date.now() / 1000);
  const model = {
    user_id: user.id,
    time: attrs.time,
    entity: attrs.entity != null ? String(attrs.entity) : null,
    project: attrs.project || null,
    branch: attrs.branch != null && attrs.branch !== '' ? String(attrs.branch) : null,
    category: attrs.category || null,
    language: inferred || null,
    editor,
    operating_system: operatingSystem,
    machine: ctx.machine || attrs.machine || null,
    user_agent: attrs.user_agent,
    type: attrs.type != null ? String(attrs.type) : null,
    is_write: boolOrFalse(attrs.is_write),
    lineno: intOrNull(attrs.lineno),
    cursorpos: intOrNull(attrs.cursorpos),
    lines: intOrNull(attrs.lines),
    line_additions: intOrNull(attrs.line_additions),
    line_deletions: intOrNull(attrs.line_deletions),
    dependencies,
    project_root_count: intOrNull(attrs.project_root_count),
    ai_model: aiModel,
    ai_session: attrs.ai_session != null ? String(attrs.ai_session) : null,
    ai_subscription_plan: attrs.ai_subscription_plan != null ? String(attrs.ai_subscription_plan) : null,
    ai_input_tokens: intOrNull(attrs.ai_input_tokens),
    ai_output_tokens: intOrNull(attrs.ai_output_tokens),
    ai_prompt_length: intOrNull(attrs.ai_prompt_length),
    ai_line_changes: intOrNull(attrs.ai_line_changes),
    human_line_changes: intOrNull(attrs.human_line_changes),
    ip_address: ctx.ip_address || null,
    source_type: sourceType,
    created_at: now,
    updated_at: now,
  };
  model.fields_hash = generateFieldsHash(model);

  // Update placeholder context after processing this heartbeat.
  if (model.project && model.project !== LAST_PROJECT_SENTINEL) state.lastProject = model.project;
  const ctxProject = model.project === LAST_PROJECT_SENTINEL ? state.lastProject : model.project;
  if (ctxProject) {
    if (!state.contexts[ctxProject]) state.contexts[ctxProject] = {};
    if (model.language) state.contexts[ctxProject].language = model.language;
    if (model.branch) state.contexts[ctxProject].branch = model.branch;
  }

  return model;
}

const INSERT_COLUMNS = [
  'user_id', 'time', 'entity', 'project', 'branch', 'category', 'language', 'editor',
  'operating_system', 'machine', 'user_agent', 'type', 'is_write', 'lineno', 'cursorpos',
  'lines', 'line_additions', 'line_deletions', 'dependencies', 'project_root_count',
  'ai_model', 'ai_session', 'ai_subscription_plan', 'ai_input_tokens', 'ai_output_tokens',
  'ai_prompt_length', 'ai_line_changes', 'human_line_changes', 'ip_address', 'source_type',
  'fields_hash', 'created_at', 'updated_at',
];

export function heartbeatToJson(row) {
  if (!row) return null;
  const parseDeps = (v) => {
    if (!v) return [];
    try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; }
  };
  return {
    id: row.id,
    user_id: row.user_id,
    time: row.time,
    entity: row.entity,
    project: row.project,
    branch: row.branch,
    category: row.category,
    language: row.language,
    editor: row.editor,
    operating_system: row.operating_system,
    machine: row.machine,
    user_agent: row.user_agent,
    type: row.type,
    is_write: Boolean(row.is_write),
    lineno: row.lineno,
    cursorpos: row.cursorpos,
    lines: row.lines,
    line_additions: row.line_additions,
    line_deletions: row.line_deletions,
    dependencies: parseDeps(row.dependencies),
    project_root_count: row.project_root_count,
    ai_model: row.ai_model,
    ai_session: row.ai_session,
    ai_subscription_plan: row.ai_subscription_plan,
    ai_input_tokens: row.ai_input_tokens,
    ai_output_tokens: row.ai_output_tokens,
    ai_prompt_length: row.ai_prompt_length,
    ai_line_changes: row.ai_line_changes,
    human_line_changes: row.human_line_changes,
    source_type: row.source_type,
    created_at: new Date(row.created_at * 1000).toISOString(),
    updated_at: new Date(row.updated_at * 1000).toISOString(),
  };
}

/**
 * Ingest heartbeats for a user (WakaTime-compatible).
 * Returns { items: [{index, heartbeat, status, error}], persisted_count, duplicate_count, failed_count, errors }.
 */
export function ingestHeartbeats(db, user, rawList, ctx = {}) {
  const state = { contexts: {}, lastProject: null };
  const items = new Array(rawList.length);
  const errors = [];
  const entries = [];
  let duplicateCount = 0;
  let persistedCount = 0;

  rawList.forEach((raw, index) => {
    try {
      const model = normalizeHeartbeat(db, user, raw, ctx, state);
      entries.push({ index, model });
    } catch (err) {
      errors.push({ index, error: err.message, type: err.name || err.constructor?.name || 'Error' });
      items[index] = { index, heartbeat: null, status: 'failed', error: err };
    }
  });

  if (entries.length) {
    const selectByHash = db.prepare('SELECT * FROM heartbeats WHERE user_id = ? AND fields_hash = ?');
    const insert = db.prepare(`
      INSERT OR IGNORE INTO heartbeats (${INSERT_COLUMNS.join(', ')})
      VALUES (${INSERT_COLUMNS.map(() => '?').join(', ')})
    `);
    const byHash = new Map();
    for (const entry of entries) {
      if (!byHash.has(entry.model.fields_hash)) byHash.set(entry.model.fields_hash, []);
      byHash.get(entry.model.fields_hash).push(entry);
    }
    const insertedHashes = new Set();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [hash, group] of byHash) {
        let row = selectByHash.get(user.id, hash);
        if (!row) {
          const model = group[0].model;
          const result = insert.run(...INSERT_COLUMNS.map((col) => model[col]));
          if (result.changes > 0) {
            insertedHashes.add(hash);
            row = selectByHash.get(user.id, hash);
          } else {
            row = selectByHash.get(user.id, hash);
          }
        }
        for (const entry of group) {
          if (!entry.alreadyCounted) {
            if (insertedHashes.has(hash)) persistedCount += 1;
            else duplicateCount += 1;
            entry.alreadyCounted = true;
          }
          items[entry.index] = { index: entry.index, heartbeat: row, status: 'accepted', error: null };
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      for (const entry of entries) {
        errors.push({ index: entry.index, error: err.message, type: err.name || 'Error' });
        items[entry.index] = { index: entry.index, heartbeat: null, status: 'failed', error: err };
      }
    }
  }

  return {
    items,
    persisted_count: persistedCount,
    duplicate_count: duplicateCount,
    failed_count: errors.length,
    errors,
  };
}

// ---------------------------------------------------------------------------
// Query helpers (durations, stats, leaderboards)
// ---------------------------------------------------------------------------

function codingFilterSql(alias = '') {
  const p = alias ? `${alias}.` : '';
  const browsers = browserEditors().map((e) => `'${e.replace(/'/g, "''")}'`).join(',');
  return `(${p}category IS NULL OR ${p}category NOT IN ('browsing','meeting','communicating'))
    AND (${p}editor IS NULL OR ${p}editor = '' OR LOWER(${p}editor) NOT IN (${browsers}))
    AND (${p}project IS NULL OR ${p}project != '${LAST_PROJECT_SENTINEL}')`;
}

export function validTimeSql(alias = '') {
  const p = alias ? `${alias}.` : '';
  return `${p}time >= 0 AND ${p}time <= ${MAX_VALID_TIMESTAMP}`;
}

const FILTERABLE_COLUMNS = new Set(['project', 'language', 'editor', 'operating_system', 'category', 'machine', 'branch']);

export function buildFilterClauses(filters = {}) {
  const clauses = [];
  const params = [];
  for (const [key, value] of Object.entries(filters || {})) {
    if (!FILTERABLE_COLUMNS.has(key) || value == null || value === '') continue;
    clauses.push(`${key} = ?`);
    params.push(String(value));
  }
  return { sql: clauses.length ? ` AND ${clauses.join(' AND ')}` : '', params };
}

export function durationForRange(db, userId, startSec, endSec, { codingOnly = true, filters = {} } = {}) {
  const filter = codingOnly ? `AND ${codingFilterSql()}` : '';
  const extra = buildFilterClauses(filters);
  const row = db.prepare(`
    SELECT COALESCE(SUM(dur), 0) AS total FROM (
      SELECT MIN(COALESCE(time - LAG(time) OVER (ORDER BY time, id), 0), ${HEARTBEAT_TIMEOUT_SECONDS}) AS dur
      FROM heartbeats
      WHERE user_id = ? AND deleted_at IS NULL AND ${validTimeSql()}
        AND time >= ? AND time < ? ${filter} ${extra.sql}
    )
  `).get(userId, startSec ?? 0, endSec ?? 9e15, ...extra.params);
  return Math.round(row?.total || 0);
}

export function totalDuration(db, userId, { codingOnly = true } = {}) {
  return durationForRange(db, userId, null, null, { codingOnly });
}

/**
 * Attribute each capped gap to the closing heartbeat's field value, matching
 * Hackatime's Heartbeat.attributed_durations_by.
 */
export function attributedDurations(db, userId, field, { startSec = null, endSec = null, codingOnly = true, limit = 50, filters = {} } = {}) {
  const allowed = new Set(['project', 'language', 'editor', 'operating_system', 'machine', 'category', 'branch']);
  if (!allowed.has(field)) throw new Error(`Invalid field: ${field}`);
  const filter = codingOnly ? `AND ${codingFilterSql()}` : '';
  const params = [HEARTBEAT_TIMEOUT_SECONDS, userId];
  let range = '';
  if (startSec != null) { range += ' AND time >= ?'; params.push(startSec); }
  if (endSec != null) { range += ' AND time < ?'; params.push(endSec); }
  const extra = buildFilterClauses(filters);
  params.push(...extra.params);
  const rows = db.prepare(`
    SELECT bucket, CAST(ROUND(SUM(dur)) AS INTEGER) AS total_seconds FROM (
      SELECT ${field} AS bucket,
             MIN(COALESCE(time - LAG(time) OVER (ORDER BY time, id), 0), ?) AS dur
      FROM heartbeats
      WHERE user_id = ? AND deleted_at IS NULL AND ${validTimeSql()} ${filter} ${range} ${extra.sql}
    )
    WHERE bucket IS NOT NULL AND bucket != ''
    GROUP BY bucket
    HAVING total_seconds > 0
    ORDER BY total_seconds DESC
    LIMIT ?
  `).all(...params, limit);
  return rows.map((r) => ({ name: r.bucket, total_seconds: Number(r.total_seconds) }));
}

/**
 * Per-local-day durations for a user. Partitions gaps by local date (first
 * heartbeat of each day contributes zero), matching Hackatime's daily_durations.
 */
export function dailyDurations(db, userId, tz, { startSec = null, endSec = null, codingOnly = true, filters = {} } = {}) {
  const filter = codingOnly ? `AND ${codingFilterSql()}` : '';
  const params = [userId];
  let range = '';
  if (startSec != null) { range += ' AND time >= ?'; params.push(startSec); }
  if (endSec != null) { range += ' AND time < ?'; params.push(endSec); }
  const extra = buildFilterClauses(filters);
  params.push(...extra.params);
  const rows = db.prepare(`
    SELECT time FROM heartbeats
    WHERE user_id = ? AND deleted_at IS NULL AND ${validTimeSql()} ${filter} ${range} ${extra.sql}
    ORDER BY time ASC, id ASC
  `).all(...params);
  const byDay = new Map();
  const prevByDay = new Map();
  for (const row of rows) {
    const day = localDateString(row.time, tz);
    const prev = prevByDay.get(day);
    if (prev !== undefined) {
      const gap = Math.min(Math.max(row.time - prev, 0), HEARTBEAT_TIMEOUT_SECONDS);
      byDay.set(day, (byDay.get(day) || 0) + gap);
    } else {
      byDay.set(day, byDay.get(day) || 0);
    }
    prevByDay.set(day, row.time);
  }
  const out = {};
  for (const [day, sec] of byDay) out[day] = Math.round(sec);
  return out;
}

export function streakForUser(db, userId, tz, nowSec = Math.floor(Date.now() / 1000)) {
  const start = startOfDayEpoch(addDays(todayString(tz, nowSec), -400), tz);
  const rows = db.prepare(`
    SELECT time FROM heartbeats
    WHERE user_id = ? AND deleted_at IS NULL AND ${validTimeSql()} AND time >= ? AND time < ?
      AND (category IS NULL OR category NOT IN ('browsing','meeting','communicating'))
      AND (editor IS NULL OR editor = '' OR LOWER(editor) NOT IN (${browserEditors().map((e) => `'${e}'`).join(',')}))
    ORDER BY time ASC, id ASC
  `).all(userId, start, nowSec + 1);
  const dayTotals = new Map();
  const prevByDay = new Map();
  for (const row of rows) {
    const day = localDateString(row.time, tz);
    const prev = prevByDay.get(day);
    if (prev !== undefined) {
      const gap = Math.min(Math.max(row.time - prev, 0), HEARTBEAT_TIMEOUT_SECONDS);
      dayTotals.set(day, (dayTotals.get(day) || 0) + gap);
    }
    prevByDay.set(day, row.time);
  }
  const active = new Set();
  for (const [day, sec] of dayTotals) if (sec >= STREAK_DAY_SECONDS) active.add(day);
  let cursor = todayString(tz, nowSec);
  if (!active.has(cursor)) {
    cursor = addDays(cursor, -1);
    if (!active.has(cursor)) return 0;
  }
  let streak = 0;
  while (active.has(cursor) && streak < 1000) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

/** Hackatime's AI leaderboard credit curve. */
export function creditedAiSeconds(seconds) {
  const RATE = 0.9;
  const FULL = 3 * 3600;
  const DECAY = 2 * 3600;
  if (seconds <= 0) return 0;
  if (seconds <= FULL) return RATE * seconds;
  const decayed = DECAY * (1 - Math.exp(-(seconds - FULL) / DECAY));
  return RATE * (FULL + decayed);
}

/**
 * Compute leaderboard for a time window.
 * period: 'daily' -> rolling 24 hours; 'last_7_days' -> last 7 calendar days (UTC).
 */
export function computeLeaderboard(db, period = 'daily', nowSec = Math.floor(Date.now() / 1000)) {
  const startDate = new Date(nowSec * 1000).toISOString().slice(0, 10);
  let startSec;
  let dateRangeText;
  let apiPeriod;
  if (period === 'last_7_days' || period === 'weekly') {
    const weekStartDate = addDays(startDate, -6);
    startSec = startOfDayEpoch(weekStartDate, 'UTC');
    apiPeriod = 'last_7_days';
    const fmt = (d) => {
      const dt = new Date(`${d}T00:00:00Z`);
      return dt.toLocaleDateString('en-US', { month: 'short', day: '2-digit', timeZone: 'UTC' });
    };
    dateRangeText = `${fmt(weekStartDate)} - ${fmt(startDate)}, ${startDate.slice(0, 4)}`;
  } else {
    startSec = nowSec - 24 * 3600;
    apiPeriod = 'daily';
    dateRangeText = 'Last 24 hours';
  }

  const rows = db.prepare(`
    SELECT h.user_id, h.time, h.category
    FROM heartbeats h
    JOIN users u ON u.id = h.user_id
    WHERE h.deleted_at IS NULL AND ${validTimeSql('h')}
      AND h.time >= ? AND h.time <= ?
      AND h.category IN ('coding', 'ai coding')
      AND (h.editor IS NULL OR h.editor = '' OR LOWER(h.editor) NOT IN (${browserEditors().map((e) => `'${e}'`).join(',')}))
      AND (h.project IS NULL OR h.project != '${LAST_PROJECT_SENTINEL}')
      AND u.leaderboard_opt_out = 0
    ORDER BY h.user_id ASC, h.time ASC, h.id ASC
  `).all(startSec, nowSec);

  const perUser = new Map();
  const lastTime = new Map();
  for (const row of rows) {
    let acc = perUser.get(row.user_id);
    if (!acc) {
      acc = { other: 0, aiByDay: new Map() };
      perUser.set(row.user_id, acc);
      lastTime.delete(row.user_id);
    }
    const prev = lastTime.get(row.user_id);
    if (prev !== undefined) {
      const gap = Math.min(Math.max(row.time - prev, 0), HEARTBEAT_TIMEOUT_SECONDS);
      if (row.category === 'ai coding') {
        const day = localDateString(row.time, 'UTC');
        acc.aiByDay.set(day, (acc.aiByDay.get(day) || 0) + gap);
      } else {
        acc.other += gap;
      }
    }
    lastTime.set(row.user_id, row.time);
  }

  const entries = [];
  for (const [userId, acc] of perUser) {
    let aiCredited = 0;
    for (const aiSec of acc.aiByDay.values()) aiCredited += creditedAiSeconds(aiSec);
    const total = Math.round(acc.other + aiCredited);
    if (total <= 60) continue;
    const user = db.prepare('SELECT id, username, display_name FROM users WHERE id = ?').get(userId);
    if (!user) continue;
    entries.push({
      user_id: userId,
      user: {
        id: user.id,
        username: user.display_name || user.username,
        avatar_url: null,
      },
      username: user.username,
      total_seconds: total,
    });
  }
  entries.sort((a, b) => b.total_seconds - a.total_seconds);
  entries.forEach((e, i) => { e.rank = i + 1; });
  return {
    period: apiPeriod,
    start_date: startDate,
    date_range: dateRangeText,
    generated_at: new Date(nowSec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    entries,
  };
}

export function distinctValues(db, userId, field, limit = 200) {
  if (!FILTERABLE_COLUMNS.has(field)) throw new Error(`Invalid field: ${field}`);
  const rows = db.prepare(`
    SELECT DISTINCT ${field} AS value FROM heartbeats
    WHERE user_id = ? AND deleted_at IS NULL AND ${field} IS NOT NULL AND ${field} != ''
    ORDER BY ${field} COLLATE NOCASE ASC
    LIMIT ?
  `).all(userId, limit);
  return rows.map((r) => r.value);
}

function sundayUtcOf(epochSec) {
  const d = new Date(epochSec * 1000);
  const day = d.getUTCDay();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).getTime() / 1000;
}

/**
 * Stacked weekly project durations for the last `weeks` weeks (weeks start Sunday UTC).
 * Returns { [weekStartDate]: { [project]: seconds } }.
 */
export function weeklyProjectStats(db, userId, { weeks = 12, nowSec = Math.floor(Date.now() / 1000), filters = {} } = {}) {
  const currentWeek = sundayUtcOf(nowSec);
  const firstWeek = currentWeek - (weeks - 1) * 7 * 86400;
  const extra = buildFilterClauses(filters);
  const rows = db.prepare(`
    SELECT time, project FROM heartbeats
    WHERE user_id = ? AND deleted_at IS NULL AND ${validTimeSql()}
      AND ${codingFilterSql()}
      AND time >= ? AND time <= ? ${extra.sql}
    ORDER BY time ASC, id ASC
  `).all(userId, firstWeek, nowSec + 1, ...extra.params);
  const out = {};
  for (let i = 0; i < weeks; i++) {
    const d = new Date((firstWeek + i * 7 * 86400) * 1000).toISOString().slice(0, 10);
    out[d] = {};
  }
  let prev = null;
  for (const row of rows) {
    if (prev !== null) {
      const gap = Math.min(Math.max(row.time - prev, 0), HEARTBEAT_TIMEOUT_SECONDS);
      const weekKey = new Date(sundayUtcOf(row.time) * 1000).toISOString().slice(0, 10);
      const project = row.project || 'Other';
      if (out[weekKey]) out[weekKey][project] = (out[weekKey][project] || 0) + gap;
    }
    prev = row.time;
  }
  return out;
}

/**
 * 7x24 coding-rhythm heatmap slots keyed "weekday-hour" with Monday=1..Sunday=7.
 */
export function codingRhythmSlots(db, userId, tz) {
  const rows = db.prepare(`
    SELECT time FROM heartbeats
    WHERE user_id = ? AND deleted_at IS NULL AND ${validTimeSql()}
      AND (category IS NULL OR category NOT IN ('browsing','meeting','communicating'))
      AND (editor IS NULL OR editor = '' OR LOWER(editor) NOT IN (${browserEditors().map((e) => `'${e}'`).join(',')}))
    ORDER BY time ASC, id ASC
  `).all(userId);
  const slots = {};
  let prev = null;
  for (const row of rows) {
    if (prev !== null) {
      const gap = Math.min(Math.max(row.time - prev, 0), HEARTBEAT_TIMEOUT_SECONDS);
      const d = new Date(row.time * 1000);
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz || 'UTC', hourCycle: 'h23', weekday: 'short', hour: 'numeric',
      }).formatToParts(d);
      const weekdayName = parts.find((p) => p.type === 'weekday')?.value || 'Mon';
      const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0) % 24;
      const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(weekdayName) + 1;
      if (weekday >= 1) {
        const key = `${weekday}-${hour}`;
        slots[key] = (slots[key] || 0) + gap;
      }
    }
    prev = row.time;
  }
  for (const k of Object.keys(slots)) slots[k] = Math.round(slots[k]);
  return slots;
}

export function timezoneLabel(tz) {
  const zone = tz || 'UTC';
  let offset = 'GMT+00:00';
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(new Date());
    const raw = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT';
    const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(raw);
    if (m) offset = `GMT${m[1]}${String(m[2]).padStart(2, '0')}:${m[3] || '00'}`;
    else if (raw === 'GMT' || raw === 'UTC') offset = 'GMT+00:00';
  } catch { /* ignore */ }
  return `(${offset}) ${zone}`;
}

export function heartbeatsRecentCount(db, nowSec = Math.floor(Date.now() / 1000), hours = 24) {
  const row = db.prepare('SELECT COUNT(*) AS c FROM heartbeats WHERE deleted_at IS NULL AND time >= ? AND time <= ?')
    .get(nowSec - hours * 3600, nowSec);
  return row?.c || 0;
}

export function hourlyActivity(db, nowSec = Math.floor(Date.now() / 1000), hours = 24) {
  const counts = new Array(hours).fill(0);
  const rows = db.prepare('SELECT time FROM heartbeats WHERE deleted_at IS NULL AND time >= ? AND time <= ?')
    .all(nowSec - hours * 3600, nowSec);
  for (const row of rows) {
    const index = Math.min(hours - 1, Math.max(0, Math.floor((nowSec - row.time) / 3600)));
    counts[hours - 1 - index] += 1;
  }
  const max = Math.max(1, ...counts);
  return counts.map((count) => ({ users: count, height: count > 0 ? Math.max(4, Math.round((count / max) * 32)) : 4 }));
}

export function currentlyHacking(db, nowSec = Math.floor(Date.now() / 1000), windowSeconds = 5 * 60) {
  const since = nowSec - windowSeconds;
  const rows = db.prepare(`
    SELECT h.user_id, h.project, h.entity, h.time, h.category, u.username, u.display_name, u.country_code
    FROM heartbeats h JOIN users u ON u.id = h.user_id
    WHERE h.deleted_at IS NULL AND ${validTimeSql('h')} AND h.time >= ? AND h.time <= ?
      AND (h.category IS NULL OR h.category NOT IN ('browsing','meeting','communicating'))
      AND (h.editor IS NULL OR h.editor = '' OR LOWER(h.editor) NOT IN (${browserEditors().map((e) => `'${e}'`).join(',')}))
      AND (h.project IS NULL OR h.project != '${LAST_PROJECT_SENTINEL}')
      AND u.public_profile = 1
    ORDER BY h.time DESC, h.id DESC
  `).all(since, nowSec);
  const seen = new Set();
  const users = [];
  for (const row of rows) {
    if (seen.has(row.user_id)) continue;
    seen.add(row.user_id);
    users.push({
      display_name: row.display_name || row.username,
      username: row.username,
      avatar_url: null,
      country_code: row.country_code || null,
      working_on: row.project ? { project_name: row.project, repo_url: null } : null,
      last_heartbeat: row.time,
    });
  }
  return { count: users.length, users };
}

/** Daily summary in the shape used by WakaTime /summaries. */
export function dailySummaries(db, user, startDate, endDate, tz, { project = null } = {}) {
  const out = [];
  const startSec = startOfDayEpoch(startDate, tz);
  const endSec = endOfDayEpoch(endDate, tz);
  const dayMap = dailyDurations(db, user.id, tz, { startSec, endSec });
  let cur = startDate;
  for (let i = 0; i < 400; i++) {
    const total = dayMap[cur] || 0;
    const dayStart = startOfDayEpoch(cur, tz);
    const dayEnd = endOfDayEpoch(cur, tz);
    const projectDurations = project
      ? []
      : attributedDurations(db, user.id, 'project', { startSec: dayStart, endSec: dayEnd, limit: 20 });
    out.push({
      grand_total: durationObject(total),
      branches: [],
      categories: [],
      dependencies: [],
      editors: [],
      entities: [],
      languages: attributedDurations(db, user.id, 'language', { startSec: dayStart, endSec: dayEnd, limit: 20 }).map((x) => ({
        ...durationObject(x.total_seconds, total), name: x.name,
      })),
      machines: [],
      operating_systems: [],
      projects: (project ? [] : projectDurations.map((x) => ({
        ...durationObject(x.total_seconds, total), name: x.name,
      }))).filter((p) => p.total_seconds > 0),
      range: {
        date: cur,
        start: new Date(dayStart * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        end: new Date((dayEnd - 1) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        text: cur,
        timezone: tz,
      },
    });
    if (cur === endDate) break;
    cur = addDays(cur, 1);
  }
  const totalSeconds = out.reduce((s, d) => s + d.grand_total.total_seconds, 0);
  const activeDays = out.filter((d) => d.grand_total.total_seconds > 0).length;
  const avg = out.length ? Math.round(totalSeconds / out.length) : 0;
  return {
    data: out,
    cumulative_total: { ...durationObject(totalSeconds), seconds: totalSeconds },
    daily_average: {
      holidays: out.length - activeDays,
      days_including_holidays: out.length,
      days_minus_holidays: activeDays,
      seconds: avg,
      seconds_including_other_language: avg,
      text: humanDuration(avg),
      text_including_other_language: humanDuration(avg),
    },
    start: startDate,
    end: endDate,
  };
}

export function durationObject(seconds, totalForPercent = null) {
  const total = Math.max(0, Math.round(seconds || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const obj = {
    total_seconds: total,
    text: humanDuration(total),
    hours,
    minutes,
    digital: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
  };
  if (totalForPercent != null) {
    obj.percent = totalForPercent > 0 ? Number(((100 * total) / totalForPercent).toFixed(2)) : 0;
  }
  return obj;
}

export function humanDuration(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return `${h} hr${h === 1 ? '' : 's'} ${m} min${m > 1 ? 's' : ''}`;
  if (m > 0) return `${m} min${m === 1 ? '' : 's'}`;
  return `${total} sec${total === 1 ? '' : 's'}`;
}

export function shortDuration(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function isExcludedHeartbeat(editor, category) {
  if (EXCLUDED_CATEGORIES.includes(category)) return true;
  return isBrowserEditor(editor);
}
