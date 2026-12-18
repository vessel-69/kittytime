#!/usr/bin/env node
// Seed Kittytime with demo Catalyst 2026 participants and realistic heartbeats.
// Usage: DATA_DIR=./data node scripts/seed.mjs   (or: npm run seed)
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db.mjs';
import { hashPassword, createApiKey } from '../src/auth.mjs';
import { ingestHeartbeats } from '../src/heartbeat.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.DATA_DIR || join(__dirname, '..', 'data');
const db = openDatabase(dataDir);

const PASSWORD = 'kittytime123';

const DEMO_USERS = [
  {
    username: 'ada', display_name: 'Ada Meow', email: 'ada@catalyst.dev', timezone: 'UTC', is_admin: 1,
    bio: 'Building the Catalyst mascot bot',
    projects: [
      { project: 'catalyst-mascot', entity: 'src/App.svelte', language: 'Svelte', editor: 'vscode', ua: 'wakatime/13.0.7 (Linux-6.1.0-x86_64) vscode/1.85.0', minutes: 240 },
      { project: 'kittytime-cli', entity: 'cmd/sync.go', language: 'Go', editor: 'neovim', ua: 'wakatime/13.0.7 (Darwin-23.4.0-arm64) neovim/0.10.0', minutes: 110 },
    ],
  },
  {
    username: 'bob', display_name: 'Bob Whiskers', email: 'bob@catalyst.dev', timezone: 'UTC',
    bio: 'Training a cat detector',
    projects: [
      { project: 'ml-cat', entity: 'train.py', language: 'Python', editor: 'cursor', ua: 'wakatime/13.0.7 (Linux-6.1.0-x86_64) cursor/0.45.0', minutes: 170, category: 'ai coding' },
      { project: 'ferris-cat', entity: 'src/main.rs', language: 'Rust', editor: 'vscode', ua: 'wakatime/13.0.7 (Linux-6.1.0-x86_64) vscode/1.85.0', minutes: 95 },
    ],
  },
  {
    username: 'carol', display_name: 'Carol Paws', email: 'carol@catalyst.dev', timezone: 'UTC',
    bio: 'Writing a game engine',
    projects: [
      { project: 'meow-engine', entity: 'engine/renderer.cpp', language: 'C++', editor: 'clion', ua: 'wakatime/13.0.7 (Windows-10.0.19045) jetbrains/2024.1', minutes: 190 },
      { project: 'meow-engine', entity: 'scripts/player.lua', language: 'Lua', editor: 'clion', ua: 'wakatime/13.0.7 (Windows-10.0.19045) jetbrains/2024.1', minutes: 45 },
    ],
  },
  {
    username: 'dave', display_name: 'Dave Tabby', email: 'dave@catalyst.dev', timezone: 'UTC',
    bio: 'Front-end for the hackathon portal',
    projects: [
      { project: 'hackathon-site', entity: 'src/pages/index.tsx', language: 'TypeScript', editor: 'vscode', ua: 'wakatime/13.0.7 (Linux-6.1.0-x86_64) vscode/1.85.0', minutes: 150 },
      { project: 'hackathon-site', entity: 'src/theme.css', language: 'CSS', editor: 'vscode', ua: 'wakatime/13.0.7 (Linux-6.1.0-x86_64) vscode/1.85.0', minutes: 40 },
    ],
  },
  {
    username: 'erin', display_name: 'Erin Purr', email: 'erin@catalyst.dev', timezone: 'UTC',
    bio: 'Backend API for purr-api',
    projects: [
      { project: 'purr-api', entity: 'app/controllers/cats.py', language: 'Python', editor: 'pycharm', ua: 'wakatime/13.0.7 (Linux-6.1.0-x86_64) jetbrains/2024.1', minutes: 135 },
      { project: 'purr-api', entity: 'web/src/Client.ts', language: 'TypeScript', editor: 'pycharm', ua: 'wakatime/13.0.7 (Linux-6.1.0-x86_64) jetbrains/2024.1', minutes: 55 },
    ],
  },
  {
    username: 'frank', display_name: 'Frank Feline', email: 'frank@catalyst.dev', timezone: 'Asia/Kathmandu',
    bio: 'Tracking from Kathmandu',
    projects: [
      { project: 'cat-chat', entity: 'server.js', language: 'JavaScript', editor: 'zed', ua: 'wakatime/13.0.7 (Linux-6.1.0-x86_64) zed/0.140.0', minutes: 160 },
    ],
  },
];

const nowSec = Math.floor(Date.now() / 1000);
const todayUtcStart = Math.floor(nowSec / 86400) * 86400;

function upsertUser(spec) {
  let existing = db.prepare('SELECT * FROM users WHERE email = ?').get(spec.email);
  if (existing) {
    const keyRow = db.prepare('SELECT token FROM api_keys WHERE user_id = ?').get(existing.id);
    if (!keyRow) createApiKey(db, existing.id);
    return existing;
  }
  const now = Math.floor(Date.now() / 1000);
  const r = db.prepare(`
    INSERT INTO users (email, username, display_name, password_hash, timezone, bio, is_admin, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(spec.email, spec.username, spec.display_name, hashPassword(PASSWORD), spec.timezone, spec.bio, spec.is_admin || 0, now - 86400 * 20, now);
  const id = Number(r.lastInsertRowid);
  createApiKey(db, id, 'default');
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

function buildBeatsForDay(userSpec, dayStart, dayIndex, isToday) {
  const beats = [];
  // Scale time on earlier days so today's numbers are fresh and interesting.
  const factor = isToday
    ? 0.65
    : dayIndex === 1
      ? 0.85
      : dayIndex <= 6
        ? 0.7 + ((dayIndex * 17) % 30) / 100
        : 0.3 + ((dayIndex * 13) % 7) * 0.07;
  // Deterministic pseudo-random start offset within the day.
  let cursor = dayStart + 9 * 3600 + ((dayIndex * 3607 + userSpec.username.length * 613) % (6 * 3600));
  let dayBudget = 0;
  for (const p of userSpec.projects) {
    const totalMinutes = Math.round(p.minutes * factor);
    if (totalMinutes <= 0) continue;
    // split into a couple of focus sessions
    const sessions = totalMinutes > 150 ? [Math.round(totalMinutes * 0.55), totalMinutes - Math.round(totalMinutes * 0.55)] : [totalMinutes];
    for (const sessionMinutes of sessions) {
      let remaining = sessionMinutes * 60;
      while (remaining > 0) {
        const step = 60 + ((remaining + dayBudget) % 3 === 0 ? 25 : 0);
        const t = cursor + step;
        if (isToday && t > nowSec - 5) break;
        beats.push({
          entity: p.entity,
          type: 'file',
          category: p.category || 'coding',
          project: p.project,
          branch: 'main',
          language: p.language,
          is_write: (dayBudget % 120) < 15,
          lineno: (dayBudget % 200) + 1,
          lines: 120,
          cursorpos: (dayBudget % 60) + 1,
          machine: `${userSpec.username}-laptop`,
          user_agent: p.ua,
          time: t,
        });
        cursor = t;
        remaining -= step;
        dayBudget += step;
        if (beats.length > 1200) break;
      }
      cursor += 20 * 60; // short break between focus sessions (exceeds 2 min timeout)
    }
  }
  return beats;
}

let created = 0;
for (const spec of DEMO_USERS) {
  const user = upsertUser(spec);
  const existingCount = db.prepare('SELECT COUNT(*) AS c FROM heartbeats WHERE user_id = ?').get(user.id).c;
  if (existingCount > 50) {
    console.log(`• ${spec.username}: already seeded (${existingCount} heartbeats)`);
    continue;
  }
  const allBeats = [];
  for (let back = 83; back >= 0; back--) {
    const dayStart = todayUtcStart - back * 86400;
    const isToday = back === 0;
    allBeats.push(...buildBeatsForDay(spec, dayStart, back, isToday));
  }
  // Add a "currently hacking" heartbeat in the last minute.
  if (spec.projects[0]) {
    const p = spec.projects[0];
    allBeats.push({
      entity: p.entity, type: 'file', category: p.category || 'coding', project: p.project,
      branch: 'main', language: p.language, is_write: true, lineno: 24, lines: 120,
      cursorpos: 12, machine: `${spec.username}-laptop`, user_agent: p.ua, time: nowSec - 25,
    });
    allBeats.push({
      entity: p.entity, type: 'file', category: p.category || 'coding', project: p.project,
      branch: 'main', language: p.language, is_write: false, lineno: 25, lines: 120,
      cursorpos: 15, machine: `${spec.username}-laptop`, user_agent: p.ua, time: nowSec - 5,
    });
  }
  // Also add browser activity that should be excluded from coding stats/leaderboard.
  if (spec.username === 'dave') {
    for (let i = 0; i < 10; i++) {
      allBeats.push({
        entity: 'github.com', type: 'url', category: 'browsing', project: 'Google Chrome',
        language: 'HTML', editor: 'chrome', machine: 'dave-laptop',
        user_agent: 'Chrome/120.0.6099.109', time: nowSec - 1800 + i * 60,
      });
    }
  }
  const result = ingestHeartbeats(db, user, allBeats, { ip_address: '127.0.0.1' });
  created += result.persisted_count;
  const key = db.prepare('SELECT token FROM api_keys WHERE user_id = ?').get(user.id).token;
  console.log(`✓ ${spec.username.padEnd(6)} ${spec.display_name.padEnd(14)} beats=${String(result.persisted_count).padStart(4)}  key=${key}`);
}

console.log(`\n🐱 Seed complete — ${created} new heartbeats. All demo accounts use password: ${PASSWORD}`);
console.log('   Sign in at /signin with ada@catalyst.dev (admin) or any other @catalyst.dev email.');
console.log(`   Database: ${process.env.DATABASE_PATH || join(dataDir, 'kittytime.db')}`);
