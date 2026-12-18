import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  country_code TEXT,
  bio TEXT,
  is_admin INTEGER NOT NULL DEFAULT 0,
  leaderboard_opt_out INTEGER NOT NULL DEFAULT 0,
  public_profile INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'default',
  token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  identifier TEXT NOT NULL,
  ip TEXT NOT NULL,
  attempted_at INTEGER NOT NULL,
  success INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_identifier ON login_attempts(identifier, attempted_at);
CREATE INDEX IF NOT EXISTS idx_login_attempts_ip ON login_attempts(ip, attempted_at);

CREATE TABLE IF NOT EXISTS heartbeats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  time REAL NOT NULL,
  entity TEXT,
  project TEXT,
  branch TEXT,
  category TEXT,
  language TEXT,
  editor TEXT,
  operating_system TEXT,
  machine TEXT,
  user_agent TEXT,
  type TEXT,
  is_write INTEGER DEFAULT 0,
  lineno INTEGER,
  cursorpos INTEGER,
  lines INTEGER,
  line_additions INTEGER,
  line_deletions INTEGER,
  dependencies TEXT,
  project_root_count INTEGER,
  ai_model TEXT,
  ai_session TEXT,
  ai_subscription_plan TEXT,
  ai_input_tokens INTEGER,
  ai_output_tokens INTEGER,
  ai_prompt_length INTEGER,
  ai_line_changes INTEGER,
  human_line_changes INTEGER,
  ip_address TEXT,
  source_type TEXT NOT NULL DEFAULT 'direct_entry',
  fields_hash TEXT NOT NULL,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(user_id, fields_hash)
);
CREATE INDEX IF NOT EXISTS idx_heartbeats_user_time ON heartbeats(user_id, time);
CREATE INDEX IF NOT EXISTS idx_heartbeats_time ON heartbeats(time);
CREATE INDEX IF NOT EXISTS idx_heartbeats_user_project_time ON heartbeats(user_id, project, time);
CREATE INDEX IF NOT EXISTS idx_heartbeats_fields_hash ON heartbeats(user_id, fields_hash);
`;

export function openDatabase(dataDir = process.env.DATA_DIR || join(process.cwd(), 'data')) {
  mkdirSync(dataDir, { recursive: true });
  const dbPath = process.env.DATABASE_PATH || join(dataDir, 'kittytime.db');
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);
  return db;
}

export function createMemoryDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  return db;
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}
