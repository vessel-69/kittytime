import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash, createHmac } from 'node:crypto';

const SESSION_TTL_SECONDS = 30 * 24 * 3600;
export const SESSION_COOKIE = 'kittytime_session';
export const CSRF_COOKIE = 'kittytime_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const CSRF_SECRET = process.env.SESSION_SECRET || randomBytes(32).toString('hex');
const LOGIN_WINDOW_SECONDS = 15 * 60;
export const LOGIN_MAX_FAILURES_IDENTIFIER = 10;
export const LOGIN_MAX_FAILURES_IP = 30;
export const MAX_PASSWORD_LENGTH = 200;

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [scheme, saltHex, hashHex] = String(stored).split('$');
    if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

// A real scrypt hash used to equalize timing when a username/email does not exist.
const DUMMY_PASSWORD_HASH = hashPassword(randomBytes(32).toString('hex'));

export function verifyUserPassword(user, password) {
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    verifyPassword('invalid', DUMMY_PASSWORD_HASH);
    return false;
  }
  if (!user) {
    verifyPassword(password, DUMMY_PASSWORD_HASH);
    return false;
  }
  return verifyPassword(password, user.password_hash);
}

export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function generateApiKey() {
  return randomUUID();
}

export function generateSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!name) continue;
    try { out[name] = decodeURIComponent(value); } catch { out[name] = value; }
  }
  return out;
}

export function createSession(db, userId) {
  const token = generateSessionToken();
  const now = Math.floor(Date.now() / 1000);
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, now, now + SESSION_TTL_SECONDS);
  return { token, expiresAt: now + SESSION_TTL_SECONDS };
}

export function destroySession(db, token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

export function getSessionUser(db, req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const now = Math.floor(Date.now() / 1000);
  const row = db.prepare(`
    SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(hashToken(token), now);
  if (!row) return null;
  return row;
}

export function sessionCookieHeader(token, { clear = false, secure = false } = {}) {
  const securePart = secure ? '; Secure' : '';
  const base = `${SESSION_COOKIE}=${clear ? '' : token}; Path=/; HttpOnly; SameSite=Lax${securePart}`;
  if (clear) return `${base}; Max-Age=0`;
  return `${base}; Max-Age=${SESSION_TTL_SECONDS}`;
}

export function csrfCookieHeader(nonce, { secure = false } = {}) {
  return `${CSRF_COOKIE}=${nonce}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secure ? '; Secure' : ''}`;
}

function hmacCsrfValue(value) {
  return createHmac('sha256', CSRF_SECRET).update(String(value)).digest('base64url');
}

/**
 * CSRF token for the current request:
 * - authenticated requests: HMAC of the session token hash (bound to the session)
 * - anonymous requests: HMAC of a random HttpOnly double-submit cookie
 */
export function csrfTokenForRequest(req) {
  const cookies = parseCookies(req);
  const sessionToken = cookies[SESSION_COOKIE];
  if (sessionToken) {
    return { token: hmacCsrfValue(hashToken(sessionToken)), newNonce: null };
  }
  let nonce = cookies[CSRF_COOKIE];
  let newNonce = null;
  if (!nonce || !/^[A-Za-z0-9_-]{32,128}$/.test(nonce)) {
    nonce = randomBytes(32).toString('base64url');
    newNonce = nonce;
  }
  return { token: hmacCsrfValue(nonce), newNonce };
}

export function verifyCsrfToken(req, supplied) {
  if (!supplied || typeof supplied !== 'string') return false;
  const { token } = csrfTokenForRequest(req);
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(token, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function authClientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).split(',')[0].trim().slice(0, 64);
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim().slice(0, 64);
  const remote = req.socket?.remoteAddress || '';
  return String(remote).replace(/^::ffff:/, '').slice(0, 64) || 'unknown';
}

export function loginThrottleStatus(db, identifier, ip, nowSec = Math.floor(Date.now() / 1000)) {
  const since = nowSec - LOGIN_WINDOW_SECONDS;
  const identRow = db.prepare(`
    SELECT COUNT(*) AS c, MIN(attempted_at) AS oldest FROM login_attempts
    WHERE identifier = ? AND success = 0 AND attempted_at > ?
  `).get(identifier, since);
  const ipRow = db.prepare(`
    SELECT COUNT(*) AS c, MIN(attempted_at) AS oldest FROM login_attempts
    WHERE ip = ? AND success = 0 AND attempted_at > ?
  `).get(ip, since);
  const blockedIdent = (identRow?.c || 0) >= LOGIN_MAX_FAILURES_IDENTIFIER;
  const blockedIp = (ipRow?.c || 0) >= LOGIN_MAX_FAILURES_IP;
  if (!blockedIdent && !blockedIp) return { blocked: false, retryAfter: 0 };
  const oldest = blockedIdent ? (identRow?.oldest || nowSec) : (ipRow?.oldest || nowSec);
  const retryAfter = Math.max(1, Math.min(LOGIN_WINDOW_SECONDS, Math.ceil(oldest + LOGIN_WINDOW_SECONDS - nowSec)));
  return { blocked: true, retryAfter };
}

export function recordLoginAttempt(db, identifier, ip, success, nowSec = Math.floor(Date.now() / 1000)) {
  db.prepare('DELETE FROM login_attempts WHERE attempted_at < ?').run(nowSec - 86400);
  db.prepare('INSERT INTO login_attempts (identifier, ip, attempted_at, success) VALUES (?, ?, ?, ?)')
    .run(identifier, ip, nowSec, success ? 1 : 0);
  if (success) {
    db.prepare('DELETE FROM login_attempts WHERE identifier = ? AND success = 0').run(identifier);
  }
}

export function safeNextPath(next) {
  if (typeof next !== 'string' || !next) return null;
  if (!/^\/(?!\/|\\)[^\r\n]*$/.test(next)) return null;
  return next;
}

export function createApiKey(db, userId, name = 'default') {
  const token = generateApiKey();
  const now = Math.floor(Date.now() / 1000);
  db.prepare('INSERT INTO api_keys (user_id, name, token, created_at) VALUES (?, ?, ?, ?)')
    .run(userId, name, token, now);
  return token;
}

export function getApiKey(db, userId) {
  return db.prepare('SELECT * FROM api_keys WHERE user_id = ? ORDER BY id ASC LIMIT 1').get(userId);
}

export function rotateApiKey(db, userId) {
  const now = Math.floor(Date.now() / 1000);
  db.prepare('DELETE FROM api_keys WHERE user_id = ?').run(userId);
  return createApiKey(db, userId, 'default');
}

export function findUserByApiToken(db, token) {
  if (!token || typeof token !== 'string') return null;
  const trimmed = token.trim();
  if (!trimmed) return null;
  const row = db.prepare(`
    SELECT u.*, k.id AS api_key_id FROM api_keys k JOIN users u ON u.id = k.user_id
    WHERE k.token = ?
  `).get(trimmed);
  if (!row) return null;
  db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?')
    .run(Math.floor(Date.now() / 1000), row.api_key_id);
  return row;
}

function tokenFromBasic(headerValue) {
  let decoded;
  try {
    decoded = Buffer.from(headerValue, 'base64').toString('utf8');
  } catch {
    return [];
  }
  // WakaTime clients send Basic base64(api_key) or base64(api_key:)
  const candidates = new Set([decoded]);
  const colon = decoded.indexOf(':');
  if (colon !== -1) {
    candidates.add(decoded.slice(0, colon));
    candidates.add(decoded.slice(colon + 1));
  }
  return [...candidates].filter(Boolean);
}

/**
 * Resolve an API user from Bearer / Basic / api_key query / path id.
 * Matches Hackatime's WakaTime-compatible credential sources.
 */
export function resolveApiUser(db, req, url, pathUserId) {
  const authHeader = req.headers.authorization || '';
  const [scheme, ...rest] = authHeader.split(/\s+/);
  const authToken = rest.join(' ');
  let user = null;

  if (scheme && scheme.toLowerCase() === 'bearer' && authToken) {
    user = findUserByApiToken(db, authToken);
  } else if (scheme && scheme.toLowerCase() === 'basic' && authToken) {
    for (const candidate of tokenFromBasic(authToken)) {
      user = findUserByApiToken(db, candidate);
      if (user) break;
    }
  }
  if (!user) {
    const queryKey = url.searchParams.get('api_key');
    if (queryKey) user = findUserByApiToken(db, queryKey);
  }
  let resolvedByPathKey = false;
  if (!user && pathUserId && pathUserId !== 'current' && pathUserId !== 'me') {
    // Legacy WakaTime path style: /users/{api_key}/heartbeats
    const byPath = findUserByApiToken(db, pathUserId);
    if (byPath) {
      user = byPath;
      resolvedByPathKey = true;
    }
  }
  if (!user) return null;
  if (!resolvedByPathKey && pathUserId && pathUserId !== 'current' && pathUserId !== 'me') {
    // Path id must name the authenticated user (numeric id, username, or email).
    const identifiers = new Set([String(user.id), user.username.toLowerCase(), user.email.toLowerCase()]);
    if (!identifiers.has(String(pathUserId).toLowerCase())) return null;
  }
  return user;
}

export function findUserByIdentifier(db, identifier) {
  if (identifier == null) return null;
  const value = String(identifier).trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) {
    const byId = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(value));
    if (byId) return byId;
  }
  return db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE LIMIT 1')
    .get(value, value) || null;
}

export function sanitizeUsername(input) {
  return String(input || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
}
