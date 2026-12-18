import {
  ingestHeartbeats, heartbeatToJson, durationForRange, attributedDurations, dailyDurations,
  dailySummaries, durationObject, humanDuration, shortDuration, streakForUser,
  computeLeaderboard, currentlyHacking, validTimeSql, HEARTBEAT_TIMEOUT_SECONDS,
} from './heartbeat.mjs';
import { resolveApiUser, findUserByIdentifier, getApiKey } from './auth.mjs';
import { displayName as displayLanguageName, color as languageColor } from './language.mjs';
import {
  isValidTimeZone, todayString, startOfTodayEpoch, startOfDayEpoch, endOfDayEpoch,
  addDays, daysBetween, localDateString,
} from './time.mjs';
import { displayEditorName, displayOsName } from './ui.mjs';

export function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    ...extraHeaders,
  });
  res.end(payload);
}

export function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    ...extraHeaders,
  });
  res.end(text);
}

export function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function isoNoMs(epochSec) {
  return new Date(epochSec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function formatHrsMins(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h} hrs ${m} mins ${s} secs`.replace(/\b0 secs$/, '').trim();
}

const displayEditor = displayEditorName;
const displayOs = displayOsName;

function categoryStats(db, user, field, startSec, endSec, transform = (x) => x) {
  const rows = attributedDurations(db, user.id, field, { startSec, endSec, limit: 50 });
  const total = rows.reduce((s, r) => s + r.total_seconds, 0);
  return rows.map((r) => {
    const obj = durationObject(r.total_seconds, total);
    const name = transform(r.name);
    return { name, ...obj, seconds: obj.total_seconds % 60 };
  });
}

export function buildLast7DaysStats(db, user, nowSec = Math.floor(Date.now() / 1000)) {
  const tz = user.timezone || 'UTC';
  const today = todayString(tz, nowSec);
  const startDate = addDays(today, -7);
  const startSec = startOfDayEpoch(startDate, tz);
  const endSec = startOfDayEpoch(addDays(today, 1), tz);
  const total = durationForRange(db, user.id, startSec, endSec);
  const dayMap = dailyDurations(db, user.id, tz, { startSec, endSec });
  const daysCovered = Object.values(dayMap).filter((v) => v > 0).length;
  const dailyAverage = daysCovered > 0 ? Math.round((total / daysCovered) * 10) / 10 : 0;
  const languages = categoryStats(db, user, 'language', startSec, endSec, displayLanguageName);
  for (const item of languages) item.color = languageColor(item.name);
  return {
    data: {
      username: user.username,
      user_id: user.username,
      start: isoNoMs(startSec),
      end: isoNoMs(endSec),
      status: 'ok',
      total_seconds: total,
      daily_average: dailyAverage,
      days_including_holidays: daysCovered,
      range: 'last_7_days',
      human_readable_range: 'Last 7 Days',
      human_readable_total: formatHrsMins(total),
      human_readable_daily_average: formatHrsMins(dailyAverage),
      is_coding_activity_visible: true,
      is_other_usage_visible: true,
      editors: categoryStats(db, user, 'editor', startSec, endSec, displayEditor),
      languages,
      machines: categoryStats(db, user, 'machine', startSec, endSec),
      projects: categoryStats(db, user, 'project', startSec, endSec),
      operating_systems: categoryStats(db, user, 'operating_system', startSec, endSec, displayOs),
      categories: [{
        name: 'coding',
        total_seconds: total,
        percent: 100.0,
        digital: durationObject(total).digital,
        text: formatHrsMins(total),
        hours: Math.floor(total / 3600),
        minutes: Math.floor((total % 3600) / 60),
        seconds: total % 60,
      }],
    },
  };
}

function summarizeTotals(db, user, startSec, endSec) {
  const total = durationForRange(db, user.id, startSec, endSec);
  const projects = attributedDurations(db, user.id, 'project', { startSec, endSec }).map((p) => ({
    name: p.name, ...durationObject(p.total_seconds, total),
  }));
  const languages = attributedDurations(db, user.id, 'language', { startSec, endSec }).map((l) => ({
    name: displayLanguageName(l.name), ...durationObject(l.total_seconds, total), color: languageColor(l.name),
  }));
  const editors = attributedDurations(db, user.id, 'editor', { startSec, endSec }).map((e) => ({
    name: displayEditor(e.name), ...durationObject(e.total_seconds, total),
  }));
  return { total_seconds: total, projects, languages, editors };
}

/** Parse the heartbeat body following Hackatime's accepted shapes. */
export function parseHeartbeatPayload(rawBody, isBulk, contentType = '') {
  let parsed;
  if (rawBody && rawBody.trim()) {
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      const err = new Error('Invalid JSON body');
      err.statusCode = 400;
      throw err;
    }
  } else {
    return { heartbeats: [], single: null };
  }
  if (contentType.includes('application/x-www-form-urlencoded')) {
    // Basic form fallback: hackatime[heartbeats][0][time]=...
    parsed = parseFormEncoded(rawBody);
  }

  if (isBulk) {
    let list = null;
    if (Array.isArray(parsed)) list = parsed;
    else if (parsed && Array.isArray(parsed._json)) list = parsed._json;
    else if (parsed && parsed.hackatime && Array.isArray(parsed.hackatime.heartbeats)) list = parsed.hackatime.heartbeats;
    else if (parsed && Array.isArray(parsed.heartbeats)) list = parsed.heartbeats;
    if (!Array.isArray(list)) list = [];
    return { heartbeats: list, single: null };
  }

  let single = null;
  if (Array.isArray(parsed)) single = parsed[0];
  else if (parsed && Array.isArray(parsed._json)) single = parsed._json[0];
  else if (parsed && parsed.hackatime && typeof parsed.hackatime === 'object') {
    single = Array.isArray(parsed.hackatime.heartbeats) ? parsed.hackatime.heartbeats[0] : parsed.hackatime;
  } else if (parsed && typeof parsed === 'object') single = parsed;
  return { heartbeats: single && typeof single === 'object' && !Array.isArray(single) ? [single] : [], single };
}

function parseFormEncoded(raw) {
  const params = new URLSearchParams(raw);
  const out = { hackatime: { heartbeats: [] } };
  for (const [key, value] of params) {
    const m = /^hackatime\[heartbeats\]\[(\d+)\]\[([^\]]+)\]$/.exec(key);
    if (m) {
      const idx = Number(m[1]);
      out.hackatime.heartbeats[idx] ||= {};
      out.hackatime.heartbeats[idx][m[2]] = value;
    }
  }
  if (out.hackatime.heartbeats.length) return out;
  // Simple fields
  const simple = {};
  for (const [key, value] of params) {
    if (key !== 'format') simple[key] = value;
  }
  return Object.keys(simple).length ? simple : null;
}

function parseDateRangeQuery(url, defaultDays = 7) {
  const nowSec = Math.floor(Date.now() / 1000);
  const startParam = url.searchParams.get('start_date') || url.searchParams.get('start');
  const endParam = url.searchParams.get('end_date') || url.searchParams.get('end');
  let startSec = null;
  let endSec = null;
  if (startParam) {
    const t = Date.parse(startParam);
    if (!Number.isNaN(t)) startSec = Math.floor(t / 1000);
  }
  if (endParam) {
    const t = Date.parse(endParam);
    if (!Number.isNaN(t)) endSec = Math.floor(t / 1000) + (endParam.length === 10 ? 86400 : 0);
  }
  if (endSec == null) endSec = nowSec + 1;
  if (startSec == null) startSec = endSec - defaultDays * 86400;
  return { startSec, endSec };
}

function openApiSpec() {
  return {
    openapi: '3.0.1',
    info: {
      title: 'Kittytime API',
      version: 'v1',
      description: 'Kittytime is a free, open-source, WakaTime-compatible coding time tracker for Catalyst 2026 participants. It supports the WakaTime heartbeat protocol used by existing editor plugins.',
      license: { name: 'MIT' },
    },
    paths: {
      '/api/hackatime/v1/users/{id}/heartbeats': { post: { summary: 'Push heartbeats (WakaTime compatible)' } },
      '/api/hackatime/v1/users/{id}/heartbeats.bulk': { post: { summary: 'Push heartbeats in bulk (WakaTime compatible)' } },
      '/api/hackatime/v1/users/{id}': { get: { summary: 'Get current user (WakaTime compatible)' } },
      '/api/hackatime/v1/users/{id}/summaries': { get: { summary: 'Get daily summaries (WakaTime compatible)' } },
      '/api/hackatime/v1/users/{id}/statusbar/today': { get: { summary: 'Get status bar today' } },
      '/api/hackatime/v1/users/current/stats/last_7_days': { get: { summary: 'Get last 7 days stats' } },
      '/api/v1/leaderboard/daily': { get: { summary: 'Get daily leaderboard' } },
      '/api/v1/leaderboard/weekly': { get: { summary: 'Get weekly leaderboard' } },
      '/api/v1/currently_hacking': { get: { summary: 'List users currently hacking' } },
      '/api/v1/users/{username}/stats': { get: { summary: 'Get user stats' } },
      '/api/v1/authenticated/me': { get: { summary: 'Get current user info (API key)' } },
      '/api/v1/authenticated/projects': { get: { summary: 'Get project time (API key)' } },
      '/api/v1/authenticated/hours': { get: { summary: 'Get daily hours (API key)' } },
      '/api/v1/authenticated/streak': { get: { summary: 'Get coding streak (API key)' } },
    },
  };
}

/**
 * Route an API request. Returns true when handled.
 */
export async function handleApiRequest({ req, res, db, url, path, method }) {
  if (!path.startsWith('/api/') && path !== '/openapi.json' && path !== '/api/openapi.json') return false;

  const segments = path.split('/').filter(Boolean);
  const nowSec = Math.floor(Date.now() / 1000);

  // Public docs
  if (method === 'GET' && (path === '/openapi.json' || path === '/api/openapi.json')) {
    sendJson(res, 200, openApiSpec());
    return true;
  }

  // Root redirects matching Hackatime's friendly clients behavior
  if (method === 'GET' && (path === '/api/hackatime/v1' || path === '/api/hackatime/v1/')) {
    res.writeHead(302, { Location: '/' });
    res.end();
    return true;
  }

  // Health
  if (method === 'GET' && path === '/api/v1/health') {
    sendJson(res, 200, { ok: true, service: 'kittytime', time: new Date().toISOString() });
    return true;
  }

  // Leaderboards
  if (method === 'GET' && (path === '/api/v1/leaderboard/daily' || path === '/api/v1/leaderboard/weekly')) {
    const period = path.endsWith('/weekly') ? 'last_7_days' : 'daily';
    const board = computeLeaderboard(db, period, nowSec);
    sendJson(res, 200, {
      ...board,
      entries: board.entries.map((e) => ({
        rank: e.rank,
        user: { id: e.user.id, username: e.user.username, avatar_url: e.user.avatar_url },
        total_seconds: e.total_seconds,
      })),
    });
    return true;
  }

  // Currently hacking
  if (method === 'GET' && path === '/api/v1/currently_hacking') {
    const data = currentlyHacking(db, nowSec);
    sendJson(res, 200, {
      count: data.count,
      users: data.users.map((u) => ({
        display_name: u.display_name, username: u.username, avatar_url: u.avatar_url,
        country_code: u.country_code, working_on: u.working_on,
      })),
    });
    return true;
  }

  // Public user stats: /api/v1/users/:username/stats
  if (method === 'GET' && segments.length === 5 && segments[0] === 'api' && segments[1] === 'v1' && segments[2] === 'users' && segments[4] === 'stats') {
    const user = findUserByIdentifier(db, segments[3]);
    if (!user || !user.public_profile) {
      sendJson(res, 404, { error: 'User not found' });
      return true;
    }
    const { startSec, endSec } = parseDateRangeQuery(url, 30 * 365);
    const totals = summarizeTotals(db, user, startSec, endSec);
    const dailyMap = dailyDurations(db, user.id, user.timezone || 'UTC', { startSec, endSec });
    const daily = Object.entries(dailyMap).sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, total_seconds]) => ({ date, total_seconds }));
    const activeDays = daily.filter((d) => d.total_seconds > 0).length;
    const best = daily.reduce((bestDay, d) => (!bestDay || d.total_seconds > bestDay.total_seconds ? d : bestDay), null);
    sendJson(res, 200, {
      user: {
        id: user.id,
        username: user.username,
        display_name: user.display_name,
        avatar_url: null,
        timezone: user.timezone,
        created_at: new Date(user.created_at * 1000).toISOString(),
      },
      start_date: isoNoMs(startSec),
      end_date: isoNoMs(endSec),
      total_seconds: totals.total_seconds,
      daily_average: activeDays ? Math.round(totals.total_seconds / activeDays) : 0,
      active_days: activeDays,
      best_day: best,
      streak: streakForUser(db, user.id, user.timezone || 'UTC', nowSec),
      projects: totals.projects,
      languages: totals.languages,
      editors: totals.editors,
      daily,
    });
    return true;
  }

  // Authenticated kittytime APIs
  if (path.startsWith('/api/v1/authenticated/') || path === '/api/v1/authenticated' || path === '/api/v1/authenticated/me') {
    if (method !== 'GET') { sendJson(res, 405, { error: 'Method not allowed' }); return true; }
    const user = resolveApiUser(db, req, url, null);
    if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
    const action = segments.slice(3).join('/');
    if (action === '' || action === 'me') {
      const total = durationForRange(db, user.id, null, null);
      sendJson(res, 200, {
        data: {
          id: user.id, username: user.username, display_name: user.display_name,
          email: user.email, timezone: user.timezone, is_admin: Boolean(user.is_admin),
          created_at: new Date(user.created_at * 1000).toISOString(),
          total_seconds: total,
          streak: streakForUser(db, user.id, user.timezone || 'UTC', nowSec),
        },
      });
      return true;
    }
    if (action === 'projects') {
      const rows = attributedDurations(db, user.id, 'project', { limit: 100 });
      sendJson(res, 200, { data: rows, total_seconds: rows.reduce((s, r) => s + r.total_seconds, 0) });
      return true;
    }
    if (action === 'hours') {
      const { startSec, endSec } = parseDateRangeQuery(url, 7);
      const map = dailyDurations(db, user.id, user.timezone || 'UTC', { startSec, endSec });
      const days = Object.entries(map).sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, total_seconds]) => ({ date, total_seconds }));
      sendJson(res, 200, { start: isoNoMs(startSec), end: isoNoMs(endSec), total_seconds: durationForRange(db, user.id, startSec, endSec), days });
      return true;
    }
    if (action === 'streak') {
      sendJson(res, 200, { data: { streak: streakForUser(db, user.id, user.timezone || 'UTC', nowSec), timezone: user.timezone } });
      return true;
    }
    if (action === 'api_keys') {
      const key = getApiKey(db, user.id);
      sendJson(res, 200, { data: key ? [{ id: key.id, name: key.name, token_preview: `${key.token.slice(0, 8)}...`, created_at: new Date(key.created_at * 1000).toISOString() }] : [] });
      return true;
    }
    if (action === 'heartbeats/latest') {
      const row = db.prepare('SELECT * FROM heartbeats WHERE user_id = ? AND deleted_at IS NULL ORDER BY time DESC, id DESC LIMIT 1').get(user.id);
      sendJson(res, 200, { data: heartbeatToJson(row) });
      return true;
    }
    sendJson(res, 404, { error: 'Not found' });
    return true;
  }

  // WakaTime-compatible API (both /api/hackatime/v1 and the plain /api/v1 base)
  let isHackatime = false;
  let rest = null;
  if (segments[0] === 'api' && segments[1] === 'hackatime' && segments[2] === 'v1') {
    isHackatime = true;
    rest = segments.slice(3);
  } else if (segments[0] === 'api' && segments[1] === 'v1' && segments[2] === 'users' &&
             (segments[4] === 'heartbeats' || segments[4] === 'heartbeats.bulk' || segments[4] === 'statusbar' || segments[4] === 'summaries')) {
    rest = segments.slice(2);
    isHackatime = true;
  }
  // GET /api/v1/users/current/stats/last_7_days
  if (segments[0] === 'api' && segments[1] === 'v1' && segments[2] === 'users' && segments[3] === 'current' && segments[4] === 'stats' && segments[5] === 'last_7_days') {
    rest = segments.slice(2);
    isHackatime = true;
  }

  if (isHackatime && rest && rest[0] === 'users') {
    const idParam = decodeURIComponent(rest[1] || '');
    // GET .../users/current/stats/last_7_days
    if (method === 'GET' && idParam === 'current' && rest[2] === 'stats' && rest[3] === 'last_7_days') {
      const user = resolveApiUser(db, req, url, idParam);
      if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
      sendJson(res, 200, buildLast7DaysStats(db, user, nowSec));
      return true;
    }

    if (method === 'POST' && rest[2] === 'heartbeats' || (method === 'POST' && rest[2] === 'heartbeats.bulk')) {
      const user = resolveApiUser(db, req, url, idParam);
      if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
      const pathIsBulk = rest[2] === 'heartbeats.bulk';
      const queryBulk = url.searchParams.get('format') === 'bulk';
      const isBulk = pathIsBulk || queryBulk;
      let rawBody = '';
      try {
        rawBody = await readBody(req);
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message });
        return true;
      }
      let payload;
      try {
        payload = parseHeartbeatPayload(rawBody, isBulk, req.headers['content-type'] || '');
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message });
        return true;
      }
      if (!payload.heartbeats.length) {
        sendJson(res, 400, { error: 'No data provided...' });
        return true;
      }
      if (isBulk && payload.heartbeats.length > 100) {
        sendJson(res, 400, { error: 'Too many heartbeats in a single request (max 100)' });
        return true;
      }
      const ctx = {
        ip_address: req.headers['cf-connecting-ip'] || req.socket?.remoteAddress || null,
        machine: req.headers['x-machine-name'] || null,
        user_agent: req.headers['user-agent'] || null,
      };
      const result = ingestHeartbeats(db, user, payload.heartbeats, ctx);
      if (isBulk) {
        const responses = result.items.map((item) => {
          if (item.status === 'accepted') return [heartbeatToJson(item.heartbeat), 201];
          return [{ error: item.error?.message || 'Invalid heartbeat', type: item.error?.name || 'Error' }, 422];
        });
        sendJson(res, 201, { responses });
      } else {
        const item = result.items[0];
        if (item?.status === 'accepted') {
          sendJson(res, 202, heartbeatToJson(item.heartbeat));
        } else {
          sendJson(res, 422, { error: item?.error?.message || 'Invalid heartbeat', type: item?.error?.name || 'Error' });
        }
      }
      return true;
    }

    if (method === 'GET' && rest.length === 2) {
      const user = resolveApiUser(db, req, url, idParam);
      if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
      sendJson(res, 200, {
        data: {
          id: String(user.id),
          username: user.username,
          display_name: user.display_name,
          full_name: user.display_name,
          photo: null,
          timezone: user.timezone,
          created_at: new Date(user.created_at * 1000).toISOString(),
          modified_at: new Date(user.updated_at * 1000).toISOString(),
          plan: 'free',
        },
      });
      return true;
    }

    if (method === 'GET' && rest[2] === 'summaries') {
      const user = resolveApiUser(db, req, url, idParam);
      if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
      const start = url.searchParams.get('start');
      const end = url.searchParams.get('end');
      const dateRe = /^\d{4}-\d{2}-\d{2}$/;
      if (!dateRe.test(start || '') || !dateRe.test(end || '')) {
        sendJson(res, 400, { error: 'start and end must be valid dates in YYYY-MM-DD format' });
        return true;
      }
      if (end < start) { sendJson(res, 400, { error: 'end must not be before start' }); return true; }
      if (daysBetween(start, end) >= 366) {
        sendJson(res, 400, { error: `date range cannot exceed 366 days` });
        return true;
      }
      const tz = url.searchParams.get('timezone') || user.timezone || 'UTC';
      if (!isValidTimeZone(tz)) { sendJson(res, 400, { error: 'Invalid timezone' }); return true; }
      const project = url.searchParams.get('project') || null;
      sendJson(res, 200, dailySummaries(db, user, start, end, tz, { project }));
      return true;
    }

    if (method === 'GET' && rest[2] === 'statusbar' && rest[3] === 'today') {
      const user = resolveApiUser(db, req, url, idParam);
      if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
      const tz = user.timezone || 'UTC';
      const start = startOfTodayEpoch(tz, nowSec);
      const end = start + 86400;
      const total = durationForRange(db, user.id, start, end);
      sendJson(res, 200, {
        data: {
          grand_total: {
            text: formatHrsMins(total),
            total_seconds: total,
          },
        },
      });
      return true;
    }
  }

  // WakaTime-compatible summary: GET /api/summary
  if (method === 'GET' && path === '/api/summary') {
    const user = resolveApiUser(db, req, url, null);
    if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
    const { startSec, endSec } = parseDateRangeQuery(url, 7);
    const tz = user.timezone || 'UTC';
    const totals = summarizeTotals(db, user, startSec, endSec);
    const days = Math.max(1, Math.round((endSec - startSec) / 86400));
    const projectParam = url.searchParams.get('project');
    let projects = totals.projects;
    let totalSeconds = totals.total_seconds;
    if (projectParam) {
      const wanted = projectParam.split(',').map((s) => s.trim().toLowerCase());
      projects = projects.filter((p) => wanted.includes(String(p.name).toLowerCase()));
      totalSeconds = projects.reduce((s, p) => s + p.total_seconds, 0);
    }
    const summary = {
      username: user.display_name,
      user_id: String(user.id),
      status: 'ok',
      start: isoNoMs(startSec),
      end: isoNoMs(endSec),
      range: 'custom',
      human_readable_range: `${days} days`,
      total_seconds: totalSeconds,
      daily_average: Math.round(totalSeconds / days),
      human_readable_total: humanDuration(totalSeconds),
      human_readable_daily_average: humanDuration(totalSeconds / days),
      is_coding_activity_visible: true,
      is_other_usage_visible: true,
      projects,
      languages: totals.languages,
      editors: totals.editors,
      operating_systems: attributedDurations(db, user.id, 'operating_system', { startSec, endSec }).map((o) => ({ name: displayOs(o.name), ...durationObject(o.total_seconds, totals.total_seconds) })),
      categories: [{
        name: 'coding', total_seconds: totalSeconds, percent: 100,
        digital: durationObject(totalSeconds).digital, text: humanDuration(totalSeconds),
      }],
    };
    sendJson(res, 200, summary);
    return true;
  }

  // Unknown API path
  sendJson(res, 404, { error: 'Not found' });
  return true;
}
