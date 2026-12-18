import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDatabase } from '../src/db.mjs';
import { createApiKey, hashPassword, createSession, sessionCookieHeader, csrfTokenForRequest } from '../src/auth.mjs';
import { createApp } from '../server.mjs';
import {
  ingestHeartbeats, durationForRange, attributedDurations, dailyDurations, creditedAiSeconds,
  computeLeaderboard, streakForUser, humanDuration, HEARTBEAT_TIMEOUT_SECONDS,
} from '../src/heartbeat.mjs';
import { localDateString, startOfDayEpoch, endOfDayEpoch, addDays, isValidTimeZone } from '../src/time.mjs';
import { fillMissingLanguage, displayName, color, findName } from '../src/language.mjs';
import { parseUserAgent, isBrowserEditor } from '../src/useragent.mjs';
import { verifyPassword } from '../src/auth.mjs';

function makeUser(db, overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const user = {
    email: overrides.email || `user${Math.random().toString(36).slice(2)}@example.com`,
    username: overrides.username || `user${Math.random().toString(36).slice(2, 8)}`,
    display_name: overrides.display_name || 'Test User',
    password_hash: hashPassword(overrides.password || 'password123'),
    timezone: overrides.timezone || 'UTC',
    is_admin: overrides.is_admin ?? 0,
    leaderboard_opt_out: overrides.leaderboard_opt_out ?? 0,
    public_profile: overrides.public_profile ?? 1,
  };
  const r = db.prepare(`INSERT INTO users (email, username, display_name, password_hash, timezone, is_admin, leaderboard_opt_out, public_profile, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    user.email, user.username, user.display_name, user.password_hash, user.timezone, user.is_admin,
    user.leaderboard_opt_out, user.public_profile, now, now,
  );
  user.id = Number(r.lastInsertRowid);
  user.api_key = createApiKey(db, user.id);
  return user;
}

function postHeartbeat(origin, key, body, { path = '/api/hackatime/v1/users/current/heartbeats', headers = {}, method = 'POST' } = {}) {
  return fetch(`${origin}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('time helpers', () => {
  test('timezone day boundaries', () => {
    assert.ok(isValidTimeZone('Asia/Kathmandu'));
    assert.ok(!isValidTimeZone('Not/AZone'));
    // Kathmandu is UTC+05:45 -> local midnight is 18:15 UTC previous day
    assert.equal(startOfDayEpoch('2026-01-15', 'Asia/Kathmandu'), Date.UTC(2026, 0, 14, 18, 15, 0) / 1000);
    assert.equal(endOfDayEpoch('2026-01-15', 'Asia/Kathmandu'), startOfDayEpoch('2026-01-16', 'Asia/Kathmandu'));
    // DST in America/New_York: 2026-03-08 starts at 05:00 UTC, 2026-03-09 starts at 04:00 UTC
    assert.equal(startOfDayEpoch('2026-03-08', 'America/New_York'), Date.UTC(2026, 2, 8, 5, 0, 0) / 1000);
    assert.equal(startOfDayEpoch('2026-03-09', 'America/New_York'), Date.UTC(2026, 2, 9, 4, 0, 0) / 1000);
    assert.equal(localDateString(Date.UTC(2026, 0, 14, 18, 20, 0) / 1000, 'Asia/Kathmandu'), '2026-01-15');
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  });
});

describe('language detection', () => {
  test('fill missing language from filename and extension', () => {
    assert.equal(fillMissingLanguage(null, { entity: 'src/app.py', type: 'file' }), 'Python');
    assert.equal(fillMissingLanguage('', { entity: 'Makefile', type: 'file' }), 'Makefile');
    assert.equal(fillMissingLanguage('AUTO_DETECTED', { entity: 'main.rs', type: 'file' }), 'Rust');
    assert.equal(fillMissingLanguage(null, { entity: 'index.ts', type: 'file' }), 'TypeScript');
    assert.equal(fillMissingLanguage(null, { entity: 'App.svelte', type: 'file' }), 'Svelte');
    assert.equal(fillMissingLanguage('AUTO_DETECTED', { entity: 'mystery.zzz', type: 'file' }), 'Unknown');
    assert.equal(fillMissingLanguage('JavaScript', { entity: 'App.svelte', type: 'file' }), 'JavaScript');
    assert.equal(fillMissingLanguage('', { entity: 'github.com', type: 'domain' }), null);
    assert.equal(fillMissingLanguage('', { entity: 'main.luau', type: 'file' }), 'Luau');
    assert.equal(fillMissingLanguage('AUTO_DETECTED', { entity: 'weird', editor: 'idle', type: 'file' }), 'Python');
  });

  test('display names and colors', () => {
    assert.equal(findName('js'), 'JavaScript');
    assert.equal(displayName('js'), 'JavaScript');
    assert.equal(displayName(''), 'Unknown');
    assert.equal(color('Python'), '#3572A5');
  });
});

describe('user agent parsing', () => {
  test('wakatime CLI modern format', () => {
    const p = parseUserAgent('wakatime/13.0.7 (Linux-6.1.0-x86_64) vscode/1.85.0 vscode-wakatime/24.0.0');
    assert.equal(p.os, 'linux');
    assert.equal(p.editor, 'vscode');
    const m = parseUserAgent('wakatime/13.0.7 (Darwin-23.4.0-arm64) JetBrains/2024.1');
    assert.equal(m.os, 'macos');
    assert.equal(m.editor, 'jetbrains');
    const w = parseUserAgent('wakatime/13.0.7 (Windows-10.0.19045) sublime/4152');
    assert.equal(w.os, 'windows');
    assert.equal(w.editor, 'sublime');
  });

  test('browser user agents', () => {
    const p = parseUserAgent('Chrome/120.0.6099.109');
    assert.equal(p.editor, 'chrome');
    assert.ok(isBrowserEditor('chrome'));
    assert.ok(isBrowserEditor('firefox'));
    assert.ok(!isBrowserEditor('vscode'));
  });
});

describe('heartbeat ingestion and duration math', () => {
  let db;
  let user;
  before(() => {
    db = createMemoryDatabase();
    user = makeUser(db, { username: 'tester' });
  });

  test('ingest normalizes fields and repairs timestamps', () => {
    const now = Math.floor(Date.now() / 1000);
    const res = ingestHeartbeats(db, user, [
      { entity: 'src/main.py', type: 'file', project: 'demo', time: now * 1000, user_agent: 'wakatime/13.0.7 (Linux-6.1-x86_64) vscode/1.85.0' },
      { entity: 'README.md', type: 'file', project: 'demo', time: now + 1, category: 'browsing', language: 'Markdown' },
      { entity: 'x.txt', type: 'file', project: 'demo', time: new Date((now + 2) * 1000).toISOString() },
    ], {});
    assert.equal(res.persisted_count, 3);
    assert.equal(res.duplicate_count, 0);
    const first = res.items[0].heartbeat;
    assert.equal(first.entity, 'src/main.py');
    assert.equal(first.language, 'Python');
    assert.equal(first.category, 'coding');
    assert.equal(first.editor, 'vscode');
    assert.equal(first.operating_system, 'linux');
    assert.equal(first.time, now);
    const browsing = res.items[1].heartbeat;
    assert.equal(browsing.category, 'browsing');
    const iso = res.items[2].heartbeat;
    assert.equal(iso.time, now + 2);
    // Duplicate heartbeat is deduplicated
    const again = ingestHeartbeats(db, user, [{ entity: 'src/main.py', type: 'file', project: 'demo', time: now * 1000, user_agent: 'wakatime/13.0.7 (Linux-6.1-x86_64) vscode/1.85.0' }], {});
    assert.equal(again.persisted_count, 0);
    assert.equal(again.duplicate_count, 1);
    assert.equal(again.items[0].status, 'accepted');
    assert.equal(again.items[0].heartbeat.id, first.id);
  });

  test('placeholders resolve within a batch', () => {
    const base = Math.floor(Date.now() / 1000) + 1000;
    const res = ingestHeartbeats(db, user, [
      { entity: 'a.py', type: 'file', project: 'ph', branch: 'main', language: 'Python', time: base },
      { entity: 'b.py', type: 'file', project: '<<LAST_PROJECT>>', branch: '<<LAST_BRANCH>>', language: '<<LAST_LANGUAGE>>', time: base + 10 },
    ], {});
    assert.equal(res.persisted_count, 2);
    assert.equal(res.items[1].heartbeat.project, '<<LAST_PROJECT>>');
    assert.equal(res.items[1].heartbeat.language, 'Python');
    assert.equal(res.items[1].heartbeat.branch, 'main');
  });

  test('invalid time fails with 422-style error', () => {
    const res = ingestHeartbeats(db, user, [{ entity: 'a.py', time: 42 }], {});
    assert.equal(res.failed_count, 1);
    assert.equal(res.items[0].status, 'failed');
    assert.match(res.items[0].error.message, /Unix epoch seconds/);
  });

  test('test.txt is stored as test_entry', () => {
    const res = ingestHeartbeats(db, user, [{ entity: 'test.txt', time: Math.floor(Date.now() / 1000) + 2000 }], {});
    assert.equal(res.items[0].heartbeat.source_type, 'test_entry');
  });

  test('duration gaps are capped at 2 minutes', () => {
    const db2 = createMemoryDatabase();
    const u = makeUser(db2);
    const t0 = 1766000000;
    ingestHeartbeats(db2, u, [
      { entity: 'a.py', project: 'p', language: 'Python', time: t0 },
      { entity: 'a.py', project: 'p', language: 'Python', time: t0 + 60 },
      { entity: 'a.py', project: 'p', language: 'Python', time: t0 + 300 }, // gap 240 -> capped 120
    ], {});
    assert.equal(durationForRange(db2, u.id, t0 - 10, t0 + 1000), 180);
    const byLang = attributedDurations(db2, u.id, 'language');
    assert.deepEqual(byLang, [{ name: 'Python', total_seconds: 180 }]);
    // Excluding browser editor: add chrome heartbeats and ensure ignored
    ingestHeartbeats(db2, u, [
      { entity: 'github.com', type: 'url', category: 'coding', editor: 'chrome', project: 'web', time: t0 + 500 },
      { entity: 'github.com', type: 'url', category: 'coding', editor: 'chrome', project: 'web', time: t0 + 560 },
    ], {});
    assert.equal(durationForRange(db2, u.id, t0 - 10, t0 + 1000), 180);
    // Daily durations respect timezone; first beat of each day contributes 0
    const tz = 'UTC';
    const map = dailyDurations(db2, u.id, tz, { startSec: t0 - 10, endSec: t0 + 1000 });
    assert.equal(Object.values(map).reduce((a, b) => a + b, 0), 180);
    assert.equal(HEARTBEAT_TIMEOUT_SECONDS, 120);
  });

  test('streak counts consecutive days with 15+ minutes', () => {
    const db2 = createMemoryDatabase();
    const u = makeUser(db2, { timezone: 'UTC' });
    const now = Math.floor(Date.now() / 1000);
    const today = localDateString(now, 'UTC');
    const dayStart = startOfDayEpoch(today, 'UTC');
    // Build 20 beats on each of today and yesterday, 60s apart => 19*60 = 1140s (>900)
    const beats = [];
    for (const offset of [0, -1]) {
      const base = dayStart + offset * 86400 + 3600;
      for (let i = 0; i < 20; i++) {
        beats.push({ entity: 'a.py', project: 'streak', language: 'Python', time: base + i * 60 });
      }
    }
    ingestHeartbeats(db2, u, beats, {});
    assert.equal(streakForUser(db2, u.id, 'UTC', now), 2);
  });

  test('human duration formatting', () => {
    assert.equal(humanDuration(0), '0 secs');
    assert.equal(humanDuration(90), '1 min');
    assert.equal(humanDuration(3600), '1 hr 0 min');
    assert.equal(humanDuration(3660), '1 hr 1 min');
  });
});

describe('leaderboard', () => {
  test('eligibility, ordering, AI credit', () => {
    const db = createMemoryDatabase();
    const now = Math.floor(Date.now() / 1000);
    const a = makeUser(db, { username: 'alice', display_name: 'Alice', leaderboard_opt_out: 0 });
    const b = makeUser(db, { username: 'bob', display_name: 'Bob', leaderboard_opt_out: 0 });
    const c = makeUser(db, { username: 'carol', display_name: 'Carol', leaderboard_opt_out: 1 });
    const base = now - 3600;
    // 11 heartbeats, 60s apart => 10 gaps * 60s = 600s
    const series = (entity, category, offset = 0) =>
      Array.from({ length: 11 }, (_, i) => ({ entity, project: 'p', category, time: base + offset + i * 60 }));
    ingestHeartbeats(db, a, series('a.py', 'coding'), {});
    ingestHeartbeats(db, b, series('b.py', 'ai coding'), {});
    ingestHeartbeats(db, c, series('c.py', 'coding'), {});
    // browser editor must not count
    ingestHeartbeats(db, b, series('web', 'coding').map((x) => ({ ...x, type: 'url', editor: 'chrome', time: x.time + 1000 })), {});
    const board = computeLeaderboard(db, 'daily', now);
    assert.equal(board.period, 'daily');
    assert.equal(board.entries.length, 2);
    assert.equal(board.entries[0].username, 'alice');
    assert.equal(board.entries[0].total_seconds, 600);
    // bob's 600s AI -> 540s credited (0.9 * 600)
    assert.equal(board.entries[1].username, 'bob');
    assert.equal(board.entries[1].total_seconds, 540);
    assert.equal(creditedAiSeconds(0), 0);
    assert.equal(creditedAiSeconds(3600), 3240);
    assert.ok(creditedAiSeconds(5 * 3600) < 0.9 * 5 * 3600);
    assert.equal(creditedAiSeconds(10000), 0.9 * 10000);
  });
});

describe('HTTP API + web app', () => {
  let db;
  let server;
  let origin;
  let user;

  before(async () => {
    db = createMemoryDatabase();
    user = makeUser(db, { username: 'alice', display_name: 'Alice', email: 'alice@example.com', password: 'password123' });
    server = createApp(db);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    origin = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  function setCookiePairs(res) {
    if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
    const raw = res.headers.get('set-cookie') || '';
    return raw ? raw.split(/,(?=\s*[A-Za-z0-9_-]+=)/) : [];
  }

  function extractCookie(pairs, name) {
    for (const pair of pairs) {
      const first = pair.split(';')[0];
      if (first.startsWith(`${name}=`)) return first;
    }
    return null;
  }

  async function getForm(path, cookie) {
    const res = await fetch(`${origin}${path}`, {
      headers: cookie ? { Cookie: cookie } : {},
      redirect: 'manual',
    });
    const html = await res.text();
    const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1] || null;
    return { res, html, token, cookies: setCookiePairs(res) };
  }

  async function anonCsrf(path) {
    const page = await getForm(path);
    return { token: page.token, cookie: extractCookie(page.cookies, 'kittytime_csrf') };
  }

  test('heartbeat endpoints accept auth via Bearer, Basic, query and path key', async () => {
    const now = Math.floor(Date.now() / 1000);
    const hb = { entity: 'app.py', type: 'file', project: 'api-test', time: now, language: 'Python' };
    let res = await postHeartbeat(origin, user.api_key, hb);
    assert.equal(res.status, 202);
    const data = await res.json();
    assert.equal(data.entity, 'app.py');
    assert.equal(data.project, 'api-test');
    assert.equal(data.language, 'Python');

    const basic = Buffer.from(`${user.api_key}:`).toString('base64');
    res = await postHeartbeat(origin, null, { ...hb, time: now + 1 }, { headers: { Authorization: `Basic ${basic}` } });
    assert.equal(res.status, 202);

    res = await postHeartbeat(origin, null, { ...hb, time: now + 2 }, { path: `/api/hackatime/v1/users/current/heartbeats?api_key=${user.api_key}` });
    assert.equal(res.status, 202);

    res = await postHeartbeat(origin, null, { ...hb, time: now + 3 }, { path: `/api/hackatime/v1/users/${user.api_key}/heartbeats` });
    assert.equal(res.status, 202);

    res = await postHeartbeat(origin, 'not-a-real-key', { ...hb, time: now + 4 });
    assert.equal(res.status, 401);
  });

  test('bulk heartbeat endpoint returns per-item responses', async () => {
    const now = Math.floor(Date.now() / 1000);
    const payload = [
      { entity: 'a.py', type: 'file', project: 'bulk', time: now - 300 },
      { entity: 'a.py', type: 'file', project: 'bulk', time: now - 240 },
      { entity: 'b.py', type: 'file', project: 'bulk', time: now - 180 },
      { entity: 'bad.py', type: 'file', project: 'bulk', time: 'not-a-time' },
    ];
    const res = await postHeartbeat(origin, user.api_key, payload, { path: '/api/hackatime/v1/users/current/heartbeats.bulk' });
    assert.equal(res.status, 201);
    const data = await res.json();
    assert.equal(data.responses.length, 4);
    assert.equal(data.responses[0][1], 201);
    assert.equal(data.responses[1][1], 201);
    assert.equal(data.responses[2][1], 201);
    assert.equal(data.responses[3][1], 422);
    assert.ok(data.responses[3][0].error);
    // text/plain JSON body is also accepted
    const res2 = await postHeartbeat(origin, user.api_key, JSON.stringify([{ entity: 'c.py', type: 'file', project: 'bulk', time: now + 120 }]), {
      path: '/api/hackatime/v1/users/current/heartbeats.bulk',
      headers: { 'Content-Type': 'text/plain' },
    });
    assert.equal(res2.status, 201);
    // empty payload -> 400
    const res3 = await postHeartbeat(origin, user.api_key, [], { path: '/api/hackatime/v1/users/current/heartbeats.bulk' });
    assert.equal(res3.status, 400);
  });

  test('WakaTime-compatible read endpoints', async () => {
    const headers = { Authorization: `Bearer ${user.api_key}` };
    let res = await fetch(`${origin}/api/hackatime/v1/users/current`, { headers });
    assert.equal(res.status, 200);
    let data = await res.json();
    assert.equal(data.data.username, 'alice');
    assert.equal(data.data.plan, 'free');

    res = await fetch(`${origin}/api/hackatime/v1/users/current/statusbar/today`, { headers });
    assert.equal(res.status, 200);
    data = await res.json();
    assert.equal(typeof data.data.grand_total.total_seconds, 'number');

    const today = new Date().toISOString().slice(0, 10);
    res = await fetch(`${origin}/api/hackatime/v1/users/current/summaries?start=${today}&end=${today}`, { headers });
    assert.equal(res.status, 200);
    data = await res.json();
    assert.equal(data.data.length, 1);
    assert.equal(data.start, today);

    res = await fetch(`${origin}/api/hackatime/v1/users/current/summaries?start=bad&end=${today}`, { headers });
    assert.equal(res.status, 400);

    res = await fetch(`${origin}/api/hackatime/v1/users/current/stats/last_7_days`, { headers });
    assert.equal(res.status, 200);
    data = await res.json();
    assert.equal(data.data.range, 'last_7_days');
    assert.ok(Array.isArray(data.data.languages));

    res = await fetch(`${origin}/api/summary?start=${today}&end=${today}`, { headers });
    assert.equal(res.status, 200);
    data = await res.json();
    assert.equal(data.status, 'ok');
  });

  test('public kittytime APIs', async () => {
    let res = await fetch(`${origin}/api/v1/health`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);

    res = await fetch(`${origin}/openapi.json`);
    assert.equal(res.status, 200);
    const spec = await res.json();
    assert.equal(spec.openapi, '3.0.1');
    assert.ok(spec.paths['/api/hackatime/v1/users/{id}/heartbeats']);

    res = await fetch(`${origin}/api/v1/leaderboard/daily`);
    assert.equal(res.status, 200);
    const board = await res.json();
    assert.equal(board.period, 'daily');
    assert.ok(board.entries.some((e) => e.user.username === 'Alice'));

    res = await fetch(`${origin}/api/v1/leaderboard/weekly`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).period, 'last_7_days');

    res = await fetch(`${origin}/api/v1/currently_hacking`);
    assert.equal(res.status, 200);
    const hacking = await res.json();
    assert.equal(typeof hacking.count, 'number');

    res = await fetch(`${origin}/api/v1/users/alice/stats`);
    assert.equal(res.status, 200);
    const stats = await res.json();
    assert.equal(stats.user.username, 'alice');
    assert.ok(stats.total_seconds >= 0);
    assert.ok(Array.isArray(stats.projects));

    res = await fetch(`${origin}/api/v1/authenticated/me`, { headers: { Authorization: `Bearer ${user.api_key}` } });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).data.username, 'alice');
    res = await fetch(`${origin}/api/v1/authenticated/me`);
    assert.equal(res.status, 401);
  });

  test('web pages render', async () => {
    let res = await fetch(`${origin}/`);
    assert.equal(res.status, 200);
    let html = await res.text();
    assert.match(html, /Kittytime/);
    assert.match(html, /The open-source coding time tracker/);
    assert.match(html, /Works where you work/);

    res = await fetch(`${origin}/leaderboards`);
    assert.equal(res.status, 200);
    html = await res.text();
    assert.match(html, /<h1 class="lb-title">Leaderboards<\/h1>/);
    assert.match(html, /Last 24 Hours/);

    res = await fetch(`${origin}/@alice`);
    assert.equal(res.status, 200);
    html = await res.text();
    assert.match(html, /@alice/);
    assert.match(html, /Project Durations/);

    res = await fetch(`${origin}/docs`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /API reference/);

    res = await fetch(`${origin}/signin`);
    assert.equal(res.status, 200);
    const signinHtml = await res.text();
    assert.match(signinHtml, /Sign in/);
    assert.match(signinHtml, /name="_csrf" value="[A-Za-z0-9_-]+"/);
    assert.match(res.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    const csrfCookie = extractCookie(setCookiePairs(res), 'kittytime_csrf');
    assert.ok(csrfCookie);
    assert.match((setCookiePairs(res).find((c) => c.startsWith('kittytime_csrf=')) || ''), /HttpOnly/);

    res = await fetch(`${origin}/admin`, { redirect: 'manual' });
    assert.equal(res.status, 302); // not logged in -> redirect to signin
    assert.match(res.headers.get('location'), /^\/signin/);
  });

  test('register, session, dashboard, setup and settings flows', async () => {
    const csrf = await anonCsrf('/register');
    assert.ok(csrf.token && csrf.cookie);
    const form = new URLSearchParams({
      display_name: 'New Coder', email: 'new@example.com', username: 'newcoder',
      password: 'supersecret1', tz: 'Asia/Kathmandu', _csrf: csrf.token,
    });
    let res = await fetch(`${origin}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: csrf.cookie },
      body: form,
      redirect: 'manual',
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/setup?welcome=1');
    const registerCookies = setCookiePairs(res);
    const sessionSetCookie = registerCookies.find((c) => c.startsWith('kittytime_session=')) || '';
    assert.match(sessionSetCookie, /HttpOnly/);
    assert.match(sessionSetCookie, /SameSite=Lax/);
    const cookie = extractCookie(registerCookies, 'kittytime_session');

    const created = db.prepare('SELECT * FROM users WHERE username = ?').get('newcoder');
    assert.equal(created.timezone, 'Asia/Kathmandu');
    // alice was inserted directly, so this is not the first registered user
    assert.equal(created.is_admin, 0);

    res = await fetch(`${origin}/setup`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    const setupHtml = await res.text();
    const keyRow = db.prepare('SELECT token FROM api_keys WHERE user_id = ?').get(created.id);
    assert.ok(setupHtml.includes(keyRow.token));
    assert.ok(setupHtml.includes('/api/hackatime/v1'));
    const sessionCsrf = /name="_csrf" value="([^"]+)"/.exec(setupHtml)?.[1];
    assert.ok(sessionCsrf);

    res = await fetch(`${origin}/dashboard`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    const dashHtml = await res.text();
    assert.match(dashHtml, /New Coder/);
    assert.ok(dashHtml.includes(keyRow.token));

    // missing CSRF token is rejected
    res = await fetch(`${origin}/settings/profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ display_name: 'No Token' }),
      redirect: 'manual',
    });
    assert.equal(res.status, 403);

    // cross-origin POST is rejected even with a valid token
    res = await fetch(`${origin}/settings/profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie, Origin: 'http://evil.example' },
      body: new URLSearchParams({ display_name: 'Evil', _csrf: sessionCsrf }),
      redirect: 'manual',
    });
    assert.equal(res.status, 403);

    res = await fetch(`${origin}/settings/profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ display_name: 'Renamed Coder', timezone: 'America/New_York', bio: 'hi', public_profile: '1', _csrf: sessionCsrf }),
      redirect: 'manual',
    });
    assert.equal(res.status, 302);
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(created.id);
    assert.equal(updated.display_name, 'Renamed Coder');
    assert.equal(updated.timezone, 'America/New_York');
    assert.equal(updated.leaderboard_opt_out, 0);

    res = await fetch(`${origin}/settings/rotate-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ _csrf: sessionCsrf }),
      redirect: 'manual',
    });
    assert.equal(res.status, 302);
    const newKey = db.prepare('SELECT token FROM api_keys WHERE user_id = ?').get(created.id);
    assert.notEqual(newKey.token, keyRow.token);

    // signin with email + password (with CSRF token)
    const signinCsrf = await anonCsrf('/signin');
    res = await fetch(`${origin}/signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: signinCsrf.cookie },
      body: new URLSearchParams({ email: 'new@example.com', password: 'supersecret1', _csrf: signinCsrf.token }),
      redirect: 'manual',
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/dashboard');
    const loginSession = extractCookie(setCookiePairs(res), 'kittytime_session');
    assert.ok(loginSession);

    // wrong password
    res = await fetch(`${origin}/signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: signinCsrf.cookie },
      body: new URLSearchParams({ email: 'new@example.com', password: 'wrongpass', _csrf: signinCsrf.token }),
    });
    assert.equal(res.status, 401);

    // duplicate email registration rejected
    const dupCsrf = await anonCsrf('/register');
    res = await fetch(`${origin}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: dupCsrf.cookie },
      body: new URLSearchParams({ display_name: 'Dup', email: 'new@example.com', password: 'supersecret1', _csrf: dupCsrf.token }),
    });
    assert.equal(res.status, 422);

    // admin page still forbidden for non-admin
    res = await fetch(`${origin}/admin`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 403);

    // sign out destroys the session and clears the cookie
    const dashPage = await getForm('/dashboard', loginSession);
    res = await fetch(`${origin}/signout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: loginSession },
      body: new URLSearchParams({ _csrf: dashPage.token }),
      redirect: 'manual',
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/');
    assert.match((setCookiePairs(res).find((c) => c.startsWith('kittytime_session=')) || ''), /Max-Age=0/);
    res = await fetch(`${origin}/dashboard`, { headers: { Cookie: loginSession }, redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.match(res.headers.get('location'), /^\/signin/);
  });

  test('signin rejects missing CSRF tokens and throttles brute-force attempts', async () => {
    // login CSRF required
    let res = await fetch(`${origin}/signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ email: 'new@example.com', password: 'supersecret1' }),
    });
    assert.equal(res.status, 403);

    const csrf = await anonCsrf('/signin');
    for (let i = 1; i <= 10; i++) {
      res = await fetch(`${origin}/signin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: csrf.cookie },
        body: new URLSearchParams({ email: 'lockme@example.com', password: `wrong-${i}`, _csrf: csrf.token }),
      });
      if (i < 10) assert.equal(res.status, 401);
      else {
        assert.equal(res.status, 429);
        assert.ok(Number(res.headers.get('retry-after')) > 0);
      }
    }
    res = await fetch(`${origin}/signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: csrf.cookie },
      body: new URLSearchParams({ email: 'lockme@example.com', password: 'wrong-again', _csrf: csrf.token }),
    });
    assert.equal(res.status, 429);

    // session cookie hardening helper
    const secureCookie = sessionCookieHeader('token', { secure: true });
    assert.match(secureCookie, /HttpOnly/);
    assert.match(secureCookie, /SameSite=Lax/);
    assert.match(secureCookie, /; Secure/);
    const csrfForAnon = csrfTokenForRequest({ headers: { cookie: 'kittytime_csrf=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } });
    assert.equal(typeof csrfForAnon.token, 'string');
    assert.ok(csrfForAnon.token.length >= 32);
  });

  test('password hashing verifies correctly', () => {
    const h = hashPassword('hunter2hunter2');
    assert.equal(verifyPassword('hunter2hunter2', h), true);
    assert.equal(verifyPassword('wrong', h), false);
  });
});
