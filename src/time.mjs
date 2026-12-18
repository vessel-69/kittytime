// Timezone-aware date helpers built on Intl (no external dependencies).

const dtfCache = new Map();

function getFormatter(tz) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    dtfCache.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    getFormatter(tz);
    return true;
  } catch {
    return false;
  }
}

export function normalizeTimeZone(tz, fallback = 'UTC') {
  return isValidTimeZone(tz) ? tz : fallback;
}

/** Return {year, month, day, hour, minute, second} in the given timezone. */
export function localParts(epochSec, tz) {
  const parts = getFormatter(normalizeTimeZone(tz)).formatToParts(new Date(epochSec * 1000));
  const out = {};
  for (const p of parts) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  if (out.hour === 24) out.hour = 0;
  return out;
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function localDateString(epochSec, tz) {
  const p = localParts(epochSec, tz);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

export function localTimeString(epochSec, tz) {
  const p = localParts(epochSec, tz);
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** Local wall-clock time expressed as if it were UTC (ms). */
function wallClockAsUtcMs(epochMs, tz) {
  const p = localParts(epochMs / 1000, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** Offset in ms such that local = utc + offset. */
export function tzOffsetMs(epochMs, tz) {
  return wallClockAsUtcMs(epochMs, tz) - Math.floor(epochMs / 1000) * 1000;
}

export function parseDateString(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, mo, d };
}

export function addDays(dateStr, n) {
  const p = parseDateString(dateStr);
  if (!p) throw new Error(`Invalid date: ${dateStr}`);
  const dt = new Date(Date.UTC(p.y, p.mo - 1, p.d + n));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/** Epoch seconds for local midnight of dateStr in tz. */
export function startOfDayEpoch(dateStr, tz) {
  const p = parseDateString(dateStr);
  if (!p) throw new Error(`Invalid date: ${dateStr}`);
  const tzName = normalizeTimeZone(tz);
  const target = Date.UTC(p.y, p.mo - 1, p.d, 0, 0, 0);
  // Iteratively correct for the timezone offset at the target instant (handles DST).
  let utcMs = target - tzOffsetMs(target, tzName);
  for (let i = 0; i < 3; i++) {
    const next = target - tzOffsetMs(utcMs, tzName);
    if (next === utcMs) break;
    utcMs = next;
  }
  return Math.floor(utcMs / 1000);
}

export function endOfDayEpoch(dateStr, tz) {
  return startOfDayEpoch(addDays(dateStr, 1), tz);
}

export function todayString(tz = 'UTC', nowSec = Math.floor(Date.now() / 1000)) {
  return localDateString(nowSec, tz);
}

export function startOfTodayEpoch(tz = 'UTC', nowSec = Math.floor(Date.now() / 1000)) {
  return startOfDayEpoch(todayString(tz, nowSec), tz);
}

export function dateRangeList(startDate, endDate) {
  const out = [];
  let cur = startDate;
  for (let i = 0; i < 400; i++) {
    out.push(cur);
    if (cur === endDate) break;
    cur = addDays(cur, 1);
  }
  return out;
}

export function daysBetween(startDate, endDate) {
  const a = parseDateString(startDate);
  const b = parseDateString(endDate);
  if (!a || !b) return 0;
  return Math.round((Date.UTC(b.y, b.mo - 1, b.d) - Date.UTC(a.y, a.mo - 1, a.d)) / 86400000);
}
