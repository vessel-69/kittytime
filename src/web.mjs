import {
  createSession, destroySession, sessionCookieHeader, getSessionUser, hashPassword,
  verifyUserPassword, createApiKey, getApiKey, rotateApiKey, findUserByIdentifier, sanitizeUsername,
  SESSION_COOKIE, CSRF_HEADER, parseCookies, csrfTokenForRequest, verifyCsrfToken, csrfCookieHeader,
  authClientIp, loginThrottleStatus, recordLoginAttempt, safeNextPath, MAX_PASSWORD_LENGTH,
} from './auth.mjs';
import {
  durationForRange, attributedDurations, dailyDurations, streakForUser, computeLeaderboard,
  currentlyHacking, validTimeSql, humanDuration, heartbeatToJson, distinctValues,
  weeklyProjectStats, codingRhythmSlots, timezoneLabel, heartbeatsRecentCount, hourlyActivity,
} from './heartbeat.mjs';
import { displayName as displayLanguageName, color as languageColor } from './language.mjs';
import {
  isValidTimeZone, normalizeTimeZone, todayString, startOfDayEpoch, addDays, localDateString,
  localTimeString, tzOffsetMs,
} from './time.mjs';
import { readBody } from './api.mjs';
import {
  escapeHtml, fmtDuration, fmtDetailed, fmtCompact, fmtHours, fmtDate, fmtRelative, avatarHtml,
  marketingLayout, authLayout, bareLayout, appLayout, appFooterHtml, statCardHtml, errorPage,
  CAT_LOGO, logoHtml, streakBadgeHtml, flashHtml, displayEditorName, displayOsName, FLAME_SVG,
} from './ui.mjs';

const CHART_COLORS = [
  '#60a5fa', '#f472b6', '#fb923c', '#facc15', '#4ade80',
  '#2dd4bf', '#a78bfa', '#f87171', '#38bdf8', '#e879f9',
  '#34d399', '#fbbf24', '#818cf8', '#fb7185', '#22d3ee',
  '#a3e635', '#c084fc', '#f97316', '#14b8a6', '#8b5cf6',
  '#ec4899', '#84cc16', '#06b6d4', '#d946ef', '#10b981',
];

function injectCsrfFields(html, token) {
  if (!token || typeof html !== 'string') return html;
  return html.replace(/<form method="post"([^>]*)>/g, (match) =>
    `${match}<input type="hidden" name="_csrf" value="${token}">`);
}

function sendHtml(res, status, html, headers = {}) {
  if (res.csrfToken) html = injectCsrfFields(html, res.csrfToken);
  const cookieHeaders = [];
  if (res.csrfSetCookie) cookieHeaders.push(res.csrfSetCookie);
  const baseHeaders = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    ...(res.isHttps ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
    ...headers,
  };
  if (cookieHeaders.length && !baseHeaders['Set-Cookie']) baseHeaders['Set-Cookie'] = cookieHeaders;
  res.writeHead(status, baseHeaders);
  res.end(html);
}

function redirect(res, location, headers = {}) {
  const baseHeaders = {
    Location: location,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...(res.isHttps ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
    ...headers,
  };
  if (res.csrfSetCookie && !baseHeaders['Set-Cookie']) baseHeaders['Set-Cookie'] = res.csrfSetCookie;
  res.writeHead(302, baseHeaders);
  res.end();
}

function sameOrigin(req) {
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const host = forwardedHost || req.headers.host || '';
  const origin = req.headers.origin;
  if (origin) {
    try { if (new URL(origin).host !== host) return false; } catch { return false; }
  }
  const referer = req.headers.referer;
  if (referer) {
    try { if (new URL(referer).host !== host) return false; } catch { return false; }
  }
  return true;
}

async function readForm(req) {
  if (req._parsedForm) return req._parsedForm;
  const raw = await readBody(req, 64 * 1024);
  const params = new URLSearchParams(raw);
  const out = {};
  for (const [k, v] of params) out[k] = v;
  return out;
}

function parseFormBody(raw) {
  const params = new URLSearchParams(raw);
  const out = {};
  for (const [k, v] of params) out[k] = v;
  return out;
}

function basename(entity) {
  const s = String(entity || '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return i === -1 ? s : s.slice(i + 1);
}

function toSentence(items) {
  if (!items.length) return '';
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function logScale(value, maxVal) {
  if (!value) return 0;
  const minPercent = 5;
  const maxPercent = 100;
  const linearRatio = value / maxVal;
  const logRatio = Math.log(value + 1) / Math.log(maxVal + 1);
  const scaled = minPercent + (0.8 * linearRatio + 0.2 * logRatio) * (maxPercent - minPercent);
  return Math.min(Math.round(scaled), maxPercent);
}

function displayLanguage(raw) {
  return displayLanguageName(raw || '');
}

function timeAgoFromEpoch(epochSec, nowSec) {
  const diff = Math.max(0, nowSec - epochSec);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} minute${Math.floor(diff / 60) === 1 ? '' : 's'} ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} hour${Math.floor(diff / 3600) === 1 ? '' : 's'} ago`;
  return `${Math.floor(diff / 86400)} day${Math.floor(diff / 86400) === 1 ? '' : 's'} ago`;
}

function appChrome(db, nowSec) {
  return {
    currentlyHacking: currentlyHacking(db, nowSec),
    footer: {
      heartbeatRecentCount: heartbeatsRecentCount(db, nowSec),
      activityBars: hourlyActivity(db, nowSec),
    },
  };
}

function withStreak(db, user, nowSec) {
  if (!user) return user;
  return { ...user, streak_days: streakForUser(db, user.id, normalizeTimeZone(user.timezone), nowSec) };
}

// ---------------------------------------------------------------------------
// Charts / dashboard components (server-rendered, Hackatime-inspired)
// ---------------------------------------------------------------------------

function pieChartHtml(title, entries, { emptyText = 'No data yet.' } = {}) {
  const data = entries.filter((e) => e.seconds > 0);
  if (!data.length) {
    return `<div class="chart-card"><h3 class="chart-title">${escapeHtml(title)}</h3><p class="chart-empty">${escapeHtml(emptyText)}</p></div>`;
  }
  const total = data.reduce((s, d) => s + d.seconds, 0) || 1;
  const cx = 150, cy = 128, r = 112;
  let angle = -Math.PI / 2;
  const slices = data.map((d, i) => {
    const frac = d.seconds / total;
    const sweep = Math.max(frac * Math.PI * 2, 0.0005);
    const start = angle;
    const end = angle + sweep;
    angle = end;
    const color = d.color || CHART_COLORS[i % CHART_COLORS.length];
    const x1 = cx + r * Math.cos(start), y1 = cy + r * Math.sin(start);
    const x2 = cx + r * Math.cos(end), y2 = cy + r * Math.sin(end);
    const large = sweep > Math.PI ? 1 : 0;
    const path = sweep >= Math.PI * 2 - 0.001
      ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
      : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`;
    return `<path d="${path}" fill="${escapeHtml(color)}" class="pie-slice"><title>${escapeHtml(d.name)}: ${escapeHtml(fmtDetailed(d.seconds))} (${Math.round(frac * 100)}%)</title></path>`;
  }).join('');
  const legend = data.slice(0, 12).map((d, i) => {
    const color = d.color || CHART_COLORS[i % CHART_COLORS.length];
    return `<span class="pie-legend-item" title="${escapeHtml(d.name)}: ${escapeHtml(fmtDetailed(d.seconds))}"><span class="pie-dot" style="background:${escapeHtml(color)}"></span>${escapeHtml(d.name)}</span>`;
  }).join('');
  return `<div class="chart-card">
    <h3 class="chart-title">${escapeHtml(title)}</h3>
    <div class="pie-wrap">
      <svg class="pie-svg" viewBox="0 0 300 256" role="img" aria-label="${escapeHtml(title)}">${slices}</svg>
      <div class="pie-legend">${legend}</div>
    </div>
  </div>`;
}

function horizontalBarsHtml(title, entries, { emptyText = 'No data yet.' } = {}) {
  const items = entries.filter((e) => e.seconds > 0).slice(0, 10);
  if (!items.length) {
    return `<div class="chart-card"><h3 class="chart-title">${escapeHtml(title)}</h3><p class="chart-empty">${escapeHtml(emptyText)}</p></div>`;
  }
  const maxVal = Math.max(...items.map((i) => i.seconds), 1);
  const rows = items.map((item) => {
    const width = Math.max(logScale(item.seconds, maxVal), 15);
    return `<div class="hbar-row">
      <div class="hbar-label" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
      <div class="hbar-track">
        <div class="hbar-fill" style="width:${width}%"><span class="hbar-value">${escapeHtml(fmtDuration(item.seconds))}</span></div>
      </div>
    </div>`;
  }).join('');
  return `<div class="chart-card">
    <h3 class="chart-title">${escapeHtml(title)}</h3>
    <div class="hbar-list">${rows}</div>
  </div>`;
}

function niceCeil(value) {
  if (value <= 0) return 1;
  const exp = Math.floor(Math.log10(value));
  const base = Math.pow(10, exp);
  const n = value / base;
  let nice;
  if (n <= 1) nice = 1;
  else if (n <= 2) nice = 2;
  else if (n <= 5) nice = 5;
  else nice = 10;
  return nice * base;
}

function axisLabel(seconds) {
  if (seconds <= 0) return '0m';
  const hours = seconds / 3600;
  if (hours >= 1) return `${Math.round(hours)}h`;
  return `${Math.max(1, Math.round(seconds / 60))}m`;
}

function stackedTimelineHtml(weeklyStats) {
  const weeks = Object.keys(weeklyStats).sort();
  if (!weeks.length) {
    return `<div class="chart-card chart-wide"><h3 class="chart-title">Project Timeline</h3><p class="chart-empty">No data yet.</p></div>`;
  }
  const totals = new Map();
  for (const week of Object.values(weeklyStats)) {
    for (const [project, seconds] of Object.entries(week)) {
      totals.set(project, (totals.get(project) || 0) + seconds);
    }
  }
  const allProjects = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const chartProjects = allProjects.slice(0, 10);
  const otherProjects = allProjects.slice(10);
  const series = [
    ...chartProjects.map((name, i) => ({ key: name, label: name, color: CHART_COLORS[i % CHART_COLORS.length] })),
    ...(otherProjects.length ? [{ key: '__other__', label: 'Other projects', color: '#9ca3af' }] : []),
  ];
  const data = weeks.map((week) => {
    const row = { week };
    const ws = weeklyStats[week] || {};
    for (const p of chartProjects) row[p] = ws[p] || 0;
    if (otherProjects.length) row.__other__ = otherProjects.reduce((s, p) => s + (ws[p] || 0), 0);
    row.total = series.reduce((s, x) => s + (row[x.key] || 0), 0);
    return row;
  });
  const maxTotal = Math.max(...data.map((d) => d.total), 1);
  const yMax = niceCeil(maxTotal);
  const W = 760, H = 260;
  const pad = { top: 12, right: 12, bottom: 28, left: 44 };
  const innerW = W - pad.left - pad.right;
  const innerH = H - pad.top - pad.bottom;
  const band = innerW / Math.max(data.length, 1);
  const barW = Math.min(46, band * 0.62);
  const y = (v) => pad.top + innerH * (1 - v / yMax);
  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((frac) => {
    const val = yMax * frac;
    const yy = y(val);
    return `<line x1="${pad.left}" y1="${yy}" x2="${W - pad.right}" y2="${yy}" stroke="#1c2422" stroke-width="1"/>
      <text x="${pad.left - 8}" y="${yy + 4}" text-anchor="end" class="chart-axis-text">${axisLabel(val)}</text>`;
  }).join('');
  const bars = data.map((row, idx) => {
    const x = pad.left + idx * band + (band - barW) / 2;
    let cursor = pad.top + innerH;
    const rects = [];
    for (const s of series) {
      const val = row[s.key] || 0;
      if (val <= 0) continue;
      const h = Math.max((val / yMax) * innerH, 1);
      cursor -= h;
      rects.push(`<rect x="${x.toFixed(1)}" y="${cursor.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${escapeHtml(s.color)}"><title>${escapeHtml(row.week)} · ${escapeHtml(s.label)}: ${escapeHtml(fmtDetailed(val))}</title></rect>`);
    }
    const [yy, mm, dd] = row.week.split('-').map(Number);
    const label = new Date(Date.UTC(yy, mm - 1, dd)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    return `${rects.join('')}<text x="${(x + barW / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="chart-axis-text">${escapeHtml(label)}</text>`;
  }).join('');
  const legend = series.slice(0, 8).map((s) => `<span class="pie-legend-item"><span class="pie-dot" style="background:${escapeHtml(s.color)}"></span>${escapeHtml(s.label)}</span>`).join('');
  return `<div class="chart-card chart-wide">
    <h3 class="chart-title">Project Timeline</h3>
    <div class="timeline-wrap">
      <svg class="timeline-svg" viewBox="0 0 ${W} ${H}" role="figure" aria-label="Stacked project coding time by week">
        ${gridLines}${bars}
      </svg>
    </div>
    <div class="pie-legend timeline-legend">${legend}</div>
  </div>`;
}

function codingRhythmHtml(slots, tzLabel) {
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const maxSeconds = Math.max(0, ...Object.values(slots));
  const positive = Object.values(slots).filter((v) => v > 0).sort((a, b) => a - b);
  const ceiling = positive[Math.round((positive.length - 1) * 0.9)] || maxSeconds || 1;
  const hourLabel = (h) => (h === 0 ? '12 AM' : h === 12 ? '12 PM' : `${h % 12} ${h < 12 ? 'AM' : 'PM'}`);
  const headerCells = Array.from({ length: 24 }, (_, h) => {
    const label = h % 6 === 0 ? hourLabel(h) : '';
    return `<span class="rhythm-hour-label">${label}</span>`;
  }).join('');
  const rows = days.map((day, di) => {
    const cells = Array.from({ length: 24 }, (_, h) => {
      const sec = slots[`${di + 1}-${h}`] || 0;
      let bg = 'rgba(32,40,38,0.55)';
      if (sec > 0) {
        const ratio = Math.min(sec / ceiling, 1);
        const alpha = 0.10 + Math.pow(ratio, 2) * 0.86;
        bg = `rgba(215,255,106,${alpha.toFixed(2)})`;
      }
      const title = `${day}, ${hourLabel(h)}–${hourLabel((h + 1) % 24)} · ${fmtDuration(sec)}`;
      return `<span class="rhythm-cell" style="background:${bg}" title="${escapeHtml(title)}"></span>`;
    }).join('');
    return `<div class="rhythm-row"><span class="rhythm-day-label">${day.slice(0, 3)}</span>${cells}</div>`;
  }).join('');
  return `<section class="chart-card chart-wide rhythm-card">
    <div class="rhythm-head">
      <h3 class="chart-title">Coding Rhythm</h3>
      <p class="chart-subtitle">When you code, calculated in ${escapeHtml(tzLabel)}</p>
    </div>
    <div class="rhythm-scroll">
      <div class="rhythm-grid">
        <div class="rhythm-row rhythm-head-row"><span class="rhythm-day-label"></span>${headerCells}</div>
        ${rows}
      </div>
    </div>
  </section>`;
}

function codingTimeCardHtml({ todaySeconds, averageSeconds, percent, changePercent, changeLabel }) {
  const gaugePercent = Math.min(Math.max(percent, 0), 100);
  const changeClass = averageSeconds > 0 ? (changePercent > 0 ? 'gauge-up' : changePercent < 0 ? 'gauge-down' : '') : '';
  return `<section class="chart-card gauge-card">
    <div>
      <h3 class="chart-title">Coding Time Today</h3>
      <p class="chart-subtitle">Compared with your last eight matching weekdays</p>
    </div>
    <div class="gauge-body">
      <svg viewBox="0 0 180 105" class="gauge-svg" role="figure" aria-label="${percent}% of your usual coding time today">
        <path d="M 20 90 A 70 70 0 0 1 160 90" pathLength="100" fill="none" stroke="#1b2321" stroke-width="18" stroke-linecap="round"/>
        <path d="M 20 90 A 70 70 0 0 1 160 90" pathLength="100" fill="none" stroke="#d7ff6a" stroke-width="18" stroke-linecap="round" stroke-dasharray="100" stroke-dashoffset="${(100 - gaugePercent).toFixed(1)}"/>
        <text x="90" y="88" text-anchor="middle" class="gauge-percent">${percent}%</text>
      </svg>
      <p class="gauge-change ${changeClass}">${escapeHtml(changeLabel)}</p>
      <p class="gauge-compare">Today <strong>${escapeHtml(fmtDuration(todaySeconds))}</strong> · Usual <strong>${escapeHtml(fmtDuration(averageSeconds))}</strong></p>
    </div>
  </section>`;
}

function codingTimeAverageHtml({ averageSeconds, totalSeconds, dayCount }) {
  return `<section class="chart-card gauge-card">
    <div>
      <h3 class="chart-title">Average Coding Time Per Day</h3>
      <p class="chart-subtitle">Across the selected period</p>
    </div>
    <div class="gauge-body gauge-average">
      <p class="gauge-big">${escapeHtml(fmtDuration(averageSeconds))}</p>
      <p class="gauge-compare">per day across ${dayCount} ${dayCount === 1 ? 'day' : 'days'}</p>
      <p class="gauge-compare"><strong>${escapeHtml(fmtDuration(totalSeconds))}</strong> total</p>
    </div>
  </section>`;
}

function aiMeterHtml(categoryStats) {
  const aiSeconds = categoryStats['ai coding'] || 0;
  const humanSeconds = categoryStats.coding || 0;
  const totalSeconds = aiSeconds + humanSeconds;
  const aiPercent = totalSeconds > 0 ? Math.round((aiSeconds / totalSeconds) * 100) : 0;
  const humanPercent = totalSeconds > 0 ? 100 - aiPercent : 0;
  return `<section class="chart-card gauge-card ai-card">
    <div>
      <h3 class="chart-title">AI vs Human Coding</h3>
      <p class="chart-subtitle">Based on coding category duration</p>
    </div>
    <div class="ai-body">
      <div class="ai-bar" role="figure" aria-label="${aiPercent}% AI coding and ${humanPercent}% human coding">
        ${totalSeconds > 0 ? `<div class="ai-bar-ai" style="width:${aiPercent}%"></div><div class="ai-bar-human" style="width:${humanPercent}%"></div>` : ''}
      </div>
      <div class="ai-legend">
        <div>
          <div class="ai-legend-label"><span class="pie-dot" style="background:#d7ff6a"></span>AI coding</div>
          <p class="ai-percent">${aiPercent}%</p>
          <p class="ai-seconds">${escapeHtml(fmtDuration(aiSeconds))}</p>
        </div>
        <div class="ai-legend-right">
          <div class="ai-legend-label">Human coding<span class="pie-dot" style="background:#69a6ff"></span></div>
          <p class="ai-percent">${humanPercent}%</p>
          <p class="ai-seconds">${escapeHtml(fmtDuration(humanSeconds))}</p>
        </div>
      </div>
    </div>
    ${totalSeconds === 0 ? '<p class="chart-empty center">No coding category data yet.</p>' : ''}
  </section>`;
}

function activityHeatmapHtml(dailyMap, tz, nowSec) {
  const today = todayString(tz, nowSec);
  const p = new Date(`${today}T00:00:00Z`);
  const weekday = p.getUTCDay(); // Sunday = 0
  const weekEnd = addDays(today, 6 - weekday); // Saturday of current week
  const startDay = addDays(weekEnd, -370);
  const days = [];
  for (let i = 0; i < 371; i++) days.push(addDays(startDay, i));
  const max = Math.max(1, ...days.map((d) => dailyMap[d] || 0));
  const cells = days.map((date) => {
    const sec = dailyMap[date] || 0;
    let level = 0;
    if (sec > 0) {
      const ratio = sec / max;
      level = ratio > 0.75 ? 4 : ratio > 0.5 ? 3 : ratio > 0.25 ? 2 : 1;
    }
    const label = sec > 0 ? `you hacked for ${humanDuration(sec)} on ${date}` : `no activity on ${date}`;
    return `<span class="activity-cell activity-cell--${level}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"></span>`;
  }).join('');
  return `<div class="activity-block">
    <div class="activity-heatmap" role="img" aria-label="Coding activity over the last year">${cells}</div>
    <p class="activity-tz">Calculated in ${escapeHtml(timezoneLabel(tz))}</p>
  </div>`;
}

function todaySecondsForGauge(db, userId, tz, nowSec, filters = {}) {
  const today = todayString(tz, nowSec);
  const endSec = startOfDayEpoch(addDays(today, 1), tz);
  const startSec = startOfDayEpoch(addDays(today, -8 * 7), tz);
  const map = dailyDurations(db, userId, tz, { startSec, endSec, filters });
  const todaySeconds = map[today] || 0;
  let sum = 0;
  for (let i = 1; i <= 8; i++) sum += map[addDays(today, -i * 7)] || 0;
  const averageSeconds = Math.round(sum / 8);
  const percent = averageSeconds > 0 ? Math.round((todaySeconds / averageSeconds) * 100) : (todaySeconds > 0 ? 100 : 0);
  const changePercent = percent - 100;
  let changeLabel;
  if (averageSeconds === 0) changeLabel = todaySeconds > 0 ? 'First comparable session' : 'No coding yet today';
  else if (changePercent === 0) changeLabel = 'Equal to your usual daily total';
  else if (changePercent > 0) changeLabel = `+${changePercent}% vs usual daily total`;
  else changeLabel = `${Math.abs(changePercent)}% below usual daily total`;
  return { todaySeconds, averageSeconds, percent, changePercent, changeLabel };
}

function filterOptions(db, user) {
  return {
    project: distinctValues(db, user.id, 'project', 100),
    language: distinctValues(db, user.id, 'language', 100),
    editor: distinctValues(db, user.id, 'editor', 100),
    operating_system: distinctValues(db, user.id, 'operating_system', 100),
    category: distinctValues(db, user.id, 'category', 100),
  };
}

function filterFormHtml(options, selected) {
  const intervals = [
    ['all_time', 'All Time'], ['today', 'Today'], ['last_7_days', 'Last 7 Days'],
    ['last_30_days', 'Last 30 Days'], ['last_90_days', 'Last 90 Days'],
  ];
  const select = (name, label, values, display = (v) => v) => `
    <label class="filter-field">
      <span>${escapeHtml(label)}</span>
      <select name="${name}" data-autosubmit>
        <option value="">All</option>
        ${values.map((v) => `<option value="${escapeHtml(v)}"${selected[name] === v ? ' selected' : ''}>${escapeHtml(display(v))}</option>`).join('')}
      </select>
    </label>`;
  return `<form method="get" action="/dashboard" class="filter-row" data-filter-form>
    <label class="filter-field">
      <span>Date Range</span>
      <select name="interval" data-autosubmit>
        ${intervals.map(([v, l]) => `<option value="${v}"${(selected.interval || 'all_time') === v ? ' selected' : ''}>${l}</option>`).join('')}
      </select>
    </label>
    ${select('project', 'Project', options.project)}
    ${select('language', 'Language', options.language, displayLanguage)}
    ${select('operating_system', 'OS', options.operating_system, displayOsName)}
    ${select('editor', 'Editor', options.editor, displayEditorName)}
    ${select('category', 'Category', options.category, (v) => v === 'ai coding' ? 'AI Coding' : (v.charAt(0).toUpperCase() + v.slice(1)))}
  </form>`;
}

function todaySentenceHtml(db, user, tz, nowSec) {
  const today = todayString(tz, nowSec);
  const start = startOfDayEpoch(today, tz);
  const end = startOfDayEpoch(addDays(today, 1), tz);
  const seconds = durationForRange(db, user.id, start, end);
  if (!seconds) return `<p class="today-sentence">No time logged today.</p>`;
  const langs = attributedDurations(db, user.id, 'language', { startSec: start, endSec: end, limit: 10 }).map((l) => displayLanguage(l.name));
  const editors = attributedDurations(db, user.id, 'editor', { startSec: start, endSec: end, limit: 4 }).map((e) => displayEditorName(e.name));
  let across = '';
  if (langs.length >= 4) across = `${langs.slice(0, 2).join(', ')} (& ${langs.length - 2} other languages)`;
  else if (langs.length > 0) across = toSentence(langs.slice(0, 3));
  const useEditors = editors.slice(0, 3);
  const usingPart = useEditors.length ? (across ? ` using ${toSentence(useEditors)}` : `using ${toSentence(useEditors)}`) : '';
  return `<p class="today-sentence">Today, you've logged <strong>${escapeHtml(fmtDuration(seconds))}</strong>${across ? ` across ${escapeHtml(across)}` : ''}${usingPart ? ` ${escapeHtml(usingPart)}` : ''}.</p>`;
}

// ---------------------------------------------------------------------------
// Landing (Hackatime SignedOut layout)
// ---------------------------------------------------------------------------

function landingPage(db, user, origin, nowSec) {
  const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const totalRow = db.prepare(`
    SELECT COALESCE(SUM(dur), 0) AS total FROM (
      SELECT MIN(COALESCE(time - LAG(time) OVER (PARTITION BY user_id ORDER BY time, id), 0), 120) AS dur
      FROM heartbeats WHERE deleted_at IS NULL AND ${validTimeSql()}
        AND (category IS NULL OR category NOT IN ('browsing','meeting','communicating'))
    )
  `).get();
  const totalSeconds = Math.round(totalRow?.total || 0);
  const hoursTracked = Math.floor(totalSeconds / 3600);
  const fmtNum = (n) => Number(n).toLocaleString('en-US');

  const editorTiles = [
    ['VS Code', 'vs-code', '/setup'], ['JetBrains', 'intellij-idea', '/setup'], ['Vim', 'vim', '/setup'],
    ['Neovim', 'neovim', '/setup'], ['Sublime', 'sublime-text', '/setup'], ['Cursor', 'cursor', '/setup'],
    ['Zed', 'zed', '/setup'], ['Terminal', 'terminal', '/setup'], ['Figma', 'figma', '/setup'], ['Godot', 'godot', '/setup'],
  ].map(([name, slug, href]) => `<a href="${href}" class="editor-tile">
      <div class="editor-tile-box"><img src="/assets/images/editor-icons/${slug}-128.png" alt="${escapeHtml(name)}" loading="lazy"></div>
      <span>${escapeHtml(name)}</span>
    </a>`).join('');

  const featureCards = [
    {
      title: 'Time tracking',
      body: 'Automatic tracking that starts when you type and stops when you take a break.',
      icon: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    },
    {
      title: 'Language stats',
      body: 'See your actual tech stack - how much time do you spend writing React vs Svelte?',
      icon: '<svg viewBox="0 0 24 24"><path d="M8 6 3 12l5 6M16 6l5 6-5 6M13.5 5l-3 14"/></svg>',
    },
    {
      title: 'File-level insights',
      body: 'Drill into specific files and find the ones consuming all your time.',
      icon: '<svg viewBox="0 0 24 24"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h5M10 17h5"/></svg>',
    },
    {
      title: 'Zero lock-in',
      body: 'Your data is yours. Export your entire history as JSON.',
      icon: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 11l5 5 5-5M5 20h14"/></svg>',
    },
    {
      title: 'Leaderboards',
      body: 'Compete with Catalyst 2026 participants on daily and 7-day coding leaderboards.',
      icon: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 5.5a3 3 0 0 1 0 5.5M18 14.5c1.8.8 3 2.6 3 5.5"/></svg>',
    },
    {
      title: 'Privacy-first',
      body: 'We never see your code, so your projects stay private.',
      icon: '<svg viewBox="0 0 24 24"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>',
    },
  ].map((f) => `<article class="feature-card">
      <div class="feature-icon">${f.icon}</div>
      <h3>${escapeHtml(f.title)}</h3>
      <p>${escapeHtml(f.body)}</p>
    </article>`).join('');

  const faqs = [
    ['Is this really free?', "Yes. Kittytime is free and open source for Catalyst 2026 participants, with no paid tiers or limits on history."],
    ['How do I migrate from WakaTime?', "Point your existing WakaTime plugin at Kittytime's API URL and enter your Kittytime API key. All existing editor plugins keep working."],
    ['Is my code private?', 'Kittytime only receives metadata (e.g. file names, project names, timestamps, language). It never receives your source code.'],
    ['Can I self-host this?', 'Yes. The entire codebase is open source (MIT), so you can run your own instance.'],
  ].map(([q, a]) => `<div><h4>${escapeHtml(q)}</h4><p class="text-secondary">${escapeHtml(a)}</p></div>`).join('');

  const body = `<main class="landing">
  <section class="hero">
    <div class="container-900">
      <h1 class="hero-title">The open-source coding time tracker</h1>
      <p class="hero-sub">Kittytime is a free, open-source replacement for WakaTime, built for Catalyst 2026. Your coding habits, project breakdowns and language stats belong to you - not a proprietary database.</p>
      <div class="hero-actions">
        <a href="${user ? '/dashboard' : '/signin'}" class="btn-hero-primary">Start tracking</a>
        <a href="/docs" class="btn-hero-secondary">Read the docs</a>
      </div>
      ${(hoursTracked > 0 || userCount > 0) ? `<div class="hero-stats">
        ${userCount > 0 ? `<div><span class="hero-stat-value">${fmtNum(userCount)}</span><span class="hero-stat-label">users</span></div>` : ''}
        ${hoursTracked > 0 ? `<div><span class="hero-stat-value">${fmtNum(hoursTracked)}</span><span class="hero-stat-label">hours tracked</span></div>` : ''}
      </div>` : '<div class="hero-spacer"></div>'}
      <div class="preview-window">
        <div class="preview-dots"><span class="dot dot-primary"></span><span class="dot dot-orange"></span><span class="dot dot-cyan"></span></div>
        <img src="/assets/images/dashboard-preview.png" alt="Kittytime Dashboard" class="preview-img">
      </div>
    </div>
  </section>

  <section id="features" class="section">
    <div class="container-1100">
      <div class="section-heading">
        <h2>Everything you need, nothing you don't.</h2>
        <p class="text-secondary">Granular telemetry for your development environment that helps you stay productive.</p>
      </div>
      <div class="features-grid">${featureCards}</div>
    </div>
  </section>

  <section id="integrations" class="section section-surface100">
    <div class="container-1100 text-center">
      <h2 class="section-title">Works where you work.</h2>
      <p class="text-secondary integrations-sub">Kittytime uses the open-source WakaTime plugin ecosystem. If your editor has a plugin, it works with Kittytime.</p>
      <div class="editor-grid">${editorTiles}
        <a href="/docs#editors" class="editor-tile">
          <div class="editor-tile-box editor-tile-more">+</div>
          <span>More</span>
        </a>
      </div>
    </div>
  </section>

  <section class="section">
    <div class="container-1100">
      <h2 class="section-title text-center how-title">Start tracking in 30 seconds.</h2>
      <div class="steps-grid">
        <div class="step-col">
          <span class="step-number">01</span>
          <h3>Register</h3>
          <p class="text-secondary">Create a free account on Kittytime. You'll get an API key — that's how your editor identifies you.</p>
        </div>
        <div class="step-col">
          <span class="step-number">02</span>
          <h3>Install Plugin</h3>
          <p class="text-secondary">Install the WakaTime plugin for your editor (VS Code, JetBrains, Vim, etc.) from its extension marketplace.</p>
        </div>
        <div class="step-col">
          <span class="step-number">03</span>
          <h3>Configure</h3>
          <p class="text-secondary">Enter your API key and set the <code class="inline-code">api_url</code> to Kittytime. Done.</p>
        </div>
      </div>
    </div>
  </section>

  <section id="faq" class="section section-surface">
    <div class="container-1100">
      <h2 class="section-title faq-title">Frequently Asked Questions</h2>
      <div class="faq-grid">${faqs}</div>
    </div>
  </section>

  <section class="section section-primary">
    <div class="container-1100 text-center">
      <h2 class="cta-title">Start tracking your code.</h2>
      <p class="cta-sub">Join ${fmtNum(userCount)} users who have tracked ${fmtNum(hoursTracked)}+ hours of coding with Kittytime.</p>
      <a href="/signin" class="cta-button">Create free account</a>
      <div class="cta-small">Free to use, forever · Open source (MIT)</div>
    </div>
  </section>
</main>`;

  return marketingLayout({
    title: 'Kittytime - Track your coding time',
    description: 'Free and open-source coding time tracker for Catalyst 2026. Works with VS Code, JetBrains, Vim, Neovim, Zed and 70+ editors.',
    body,
    user,
  });
}

// ---------------------------------------------------------------------------
// Auth pages
// ---------------------------------------------------------------------------

function signinPage({ error = '', email = '', next = '' } = {}) {
  const body = `<div class="auth-logo"><a href="/" class="auth-brand">${logoHtml(48, true, 'brand-word-xl')}</a></div>
    ${error ? `<div class="auth-error" role="alert">${escapeHtml(error)}</div>` : ''}
    <div class="auth-card">
      <form method="post" action="/signin" class="form-stack">
        <input type="hidden" name="next" value="${escapeHtml(next)}">
        <input type="hidden" name="tz" data-tz-fill value="">
        <label class="form-label"><span>Email or username</span>
          <input class="auth-input" name="email" type="text" autocomplete="username" required value="${escapeHtml(email)}" autofocus placeholder="you@email.com">
        </label>
        <label class="form-label"><span>Password</span>
          <input class="auth-input" name="password" type="password" autocomplete="current-password" required placeholder="••••••••">
        </label>
        <button type="submit" class="btn btn-primary btn-auth">Sign in</button>
      </form>
    </div>
    <div class="auth-links">
      <a href="/register">New to Kittytime? <span class="auth-link-strong">Create an account</span></a>
      <a href="/" class="auth-back">← Back to home</a>
    </div>`;
  return authLayout({ title: 'Sign in', body });
}

function registerPage({ error = '', values = {} } = {}) {
  const body = `<div class="auth-logo"><a href="/" class="auth-brand">${logoHtml(48, true, 'brand-word-xl')}</a></div>
    ${error ? `<div class="auth-error" role="alert">${escapeHtml(error)}</div>` : ''}
    <div class="auth-card">
      <form method="post" action="/register" class="form-stack">
        <input type="hidden" name="tz" data-tz-fill value="">
        <label class="form-label"><span>Display name</span>
          <input class="auth-input" name="display_name" type="text" maxlength="60" required value="${escapeHtml(values.display_name || '')}" placeholder="Ada Lovelace" autofocus>
        </label>
        <label class="form-label"><span>Email</span>
          <input class="auth-input" name="email" type="email" maxlength="254" required value="${escapeHtml(values.email || '')}" placeholder="you@email.com">
        </label>
        <label class="form-label"><span>Username <span class="text-muted">(optional — your profile URL)</span></span>
          <input class="auth-input" name="username" type="text" maxlength="32" pattern="[a-zA-Z0-9_-]+" value="${escapeHtml(values.username || '')}" placeholder="ada">
        </label>
        <label class="form-label"><span>Password <span class="text-muted">(8+ characters)</span></span>
          <input class="auth-input" name="password" type="password" minlength="8" maxlength="200" required autocomplete="new-password" placeholder="••••••••">
        </label>
        <button type="submit" class="btn btn-primary btn-auth">Create free account</button>
      </form>
    </div>
    <div class="auth-links">
      <a href="/signin">Already have an account? <span class="auth-link-strong">Sign in</span></a>
      <a href="/" class="auth-back">← Back to home</a>
    </div>`;
  return authLayout({ title: 'Create account', body });
}

// ---------------------------------------------------------------------------
// Signed-in dashboard
// ---------------------------------------------------------------------------

function parseDashboardFilters(url, tz, nowSec, user) {
  const today = todayString(tz, nowSec);
  const interval = url.searchParams.get('interval') || 'all_time';
  let startSec = null;
  let endSec = null;
  const tomorrow = startOfDayEpoch(addDays(today, 1), tz);
  if (interval === 'today') { startSec = startOfDayEpoch(today, tz); endSec = tomorrow; }
  else if (interval === 'last_7_days') { startSec = startOfDayEpoch(addDays(today, -6), tz); endSec = tomorrow; }
  else if (interval === 'last_30_days') { startSec = startOfDayEpoch(addDays(today, -29), tz); endSec = tomorrow; }
  else if (interval === 'last_90_days') { startSec = startOfDayEpoch(addDays(today, -89), tz); endSec = tomorrow; }
  const filters = {};
  for (const key of ['project', 'language', 'editor', 'operating_system', 'category']) {
    const value = url.searchParams.get(key);
    if (value) filters[key] = value;
  }
  const selected = { interval, ...filters };
  return { interval, startSec, endSec, filters, selected };
}

function dashboardChartsHtml({ projectEntries, languages, editors, osStats, categoryStats, weeklyStats, rhythmSlots, tzLabel, gauge, filters }) {
  const projectList = projectEntries.map((p) => ({ name: p.name, seconds: p.total_seconds }));
  const langList = languages.map((l) => ({ name: displayLanguage(l.name), seconds: l.total_seconds, color: languageColor(l.name) !== '#888888' ? languageColor(l.name) : undefined }));
  const editorList = editors.map((e) => ({ name: displayEditorName(e.name), seconds: e.total_seconds }));
  const osList = osStats.map((o) => ({ name: displayOsName(o.name), seconds: o.total_seconds }));
  const parts = [];
  if (projectList.length) parts.push(horizontalBarsHtml('Project Durations', projectList, { emptyText: 'No project data for this interval.' }));
  if (langList.length) parts.push(pieChartHtml('Languages', langList));
  if (editorList.length) parts.push(pieChartHtml('Editors', editorList));
  if (osList.length) parts.push(pieChartHtml('Operating Systems', osList));
  parts.push(stackedTimelineHtml(weeklyStats));
  parts.push(codingRhythmHtml(rhythmSlots, tzLabel));
  parts.push(codingTimeCardHtml(gauge));
  parts.push(aiMeterHtml(categoryStats));
  return `<div class="charts-grid">${parts.join('')}</div>`;
}

function renderDashboard(db, user, origin, nowSec, flash, parsed) {
  const tz = normalizeTimeZone(user.timezone);
  const { interval, startSec, endSec, filters, selected } = parsed;
  const today = todayString(tz, nowSec);

  const totalTime = durationForRange(db, user.id, startSec, endSec, { filters });
  const projectsAll = attributedDurations(db, user.id, 'project', { startSec, endSec, filters, limit: 50 });
  const languages = attributedDurations(db, user.id, 'language', { startSec, endSec, filters, limit: 50 });
  const editors = attributedDurations(db, user.id, 'editor', { startSec, endSec, filters, limit: 50 });
  const osStats = attributedDurations(db, user.id, 'operating_system', { startSec, endSec, filters, limit: 50 });
  const categoryRows = attributedDurations(db, user.id, 'category', { startSec, endSec, filters, limit: 50 });
  const categoryStats = {};
  for (const row of categoryRows) categoryStats[row.name] = row.total_seconds;

  const topProject = projectsAll[0]?.name || 'None';
  const topLanguage = languages[0] ? displayLanguage(languages[0].name) : 'Unknown';
  const topOs = osStats[0] ? displayOsName(osStats[0].name) : 'Unknown';
  const topEditor = editors[0] ? displayEditorName(editors[0].name) : 'Unknown';
  const topCategoryRaw = categoryRows[0]?.name;
  const topCategory = topCategoryRaw === 'ai coding' ? 'AI Coding' : topCategoryRaw ? topCategoryRaw.charAt(0).toUpperCase() + topCategoryRaw.slice(1) : 'Unknown';

  const options = filterOptions(db, user);
  const heartbeatCount = db.prepare('SELECT COUNT(*) AS c FROM heartbeats WHERE user_id = ? AND deleted_at IS NULL').get(user.id).c;
  const showSetupNotice = heartbeatCount === 0;

  const weeklyStats = weeklyProjectStats(db, user.id, { weeks: 12, nowSec, filters });
  const rhythmSlots = codingRhythmSlots(db, user.id, tz);
  const tzLabel = timezoneLabel(tz);
  const gauge = todaySecondsForGauge(db, user.id, tz, nowSec, filters);

  const recent = db.prepare(`
    SELECT * FROM heartbeats WHERE user_id = ? AND deleted_at IS NULL
    ORDER BY time DESC, id DESC LIMIT 8
  `).all(user.id);
  const apiKey = getApiKey(db, user.id);
  const keyValue = apiKey?.token || '';

  const recentRows = recent.length
    ? `<div class="table-wrap"><table class="data-table compact">
        <thead><tr><th>File</th><th>Project</th><th>Language</th><th>When</th></tr></thead>
        <tbody>${recent.map((h) => `<tr>
          <td class="mono">${escapeHtml(basename(h.entity) || '—')}</td>
          <td>${escapeHtml(h.project || '—')}</td>
          <td>${escapeHtml(displayLanguage(h.language || ''))}</td>
          <td class="text-muted">${escapeHtml(fmtRelative(h.time, nowSec))}</td>
        </tr>`).join('')}</tbody>
      </table></div>`
    : '<p class="text-muted text-sm">No heartbeats yet. Follow the setup guide to send your first one.</p>';

  const chrome = appChrome(db, nowSec);

  const body = `
    <div class="dash-top">
      <h1 class="dash-title">Keep Track of <span class="text-primary">Your</span> Coding Time</h1>
    </div>

    ${showSetupNotice ? `<div class="setup-notice">
      <div>
        <p class="setup-notice-title">Finish setting up WakaTime</p>
        <p class="text-secondary text-sm">Install a WakaTime plugin in your editor and point it at Kittytime to start logging time.</p>
      </div>
      <a href="/setup" class="btn btn-primary btn-sm">Setup guide</a>
    </div>` : ''}

    ${todaySentenceHtml(db, user, tz, nowSec)}

    ${filterFormHtml(options, selected)}

    <div class="stat-grid">
      ${statCardHtml({ label: 'Total Time', value: fmtDuration(totalTime), highlight: true })}
      ${statCardHtml({ label: 'Top Project', value: topProject })}
      ${statCardHtml({ label: 'Top Language', value: topLanguage })}
      ${statCardHtml({ label: 'Top OS', value: topOs })}
      ${statCardHtml({ label: 'Top Editor', value: topEditor })}
      ${statCardHtml({ label: 'Top Category', value: topCategory })}
    </div>

    ${dashboardChartsHtml({
      projectEntries: projectsAll, languages, editors, osStats, categoryStats,
      weeklyStats, rhythmSlots, tzLabel, gauge, filters,
    })}

    <div class="lower-grid">
      <section class="chart-card">
        <div class="panel-head-row"><h3 class="chart-title">Recent heartbeats</h3><span class="text-muted text-xs">latest metadata received</span></div>
        ${recentRows}
      </section>
      <section class="chart-card">
        <h3 class="chart-title">API key</h3>
        <p class="text-secondary text-sm">Use this key in <code class="inline-code">~/.wakatime.cfg</code> or with the Kittytime API.</p>
        <div class="key-box">
          <code id="api-key-value">${escapeHtml(keyValue)}</code>
          <button class="btn btn-surface btn-xs" type="button" data-copy="#api-key-value">Copy</button>
        </div>
        <div class="key-actions">
          <form method="post" action="/settings/rotate-key" data-confirm="Rotate your API key? Your editor will stop reporting until you update ~/.wakatime.cfg.">
            <button class="btn btn-surface btn-xs" type="submit">Rotate key</button>
          </form>
          <a href="/setup" class="link-primary text-sm">Setup guide →</a>
          <a href="/@${encodeURIComponent(user.username)}" class="link-primary text-sm">View profile →</a>
        </div>
      </section>
    </div>

    <section class="chart-card settings-card">
      <h3 class="chart-title">Settings</h3>
      <form method="post" action="/settings/profile" class="settings-form">
        <input type="hidden" name="tz" data-tz-fill value="${escapeHtml(tz)}">
        <label class="form-label"><span>Display name</span><input class="auth-input" name="display_name" type="text" maxlength="60" required value="${escapeHtml(user.display_name || '')}"></label>
        <label class="form-label"><span>Timezone</span><input class="auth-input" name="timezone" type="text" list="tz-list" required value="${escapeHtml(tz)}"><datalist id="tz-list"></datalist></label>
        <label class="form-label"><span>Bio <span class="text-muted">(optional)</span></span><input class="auth-input" name="bio" type="text" maxlength="140" value="${escapeHtml(user.bio || '')}" placeholder="Building a project at Catalyst 2026"></label>
        <label class="check-label"><input type="checkbox" name="leaderboard_opt_out" value="1" ${user.leaderboard_opt_out ? 'checked' : ''}><span>Hide me from public leaderboards</span></label>
        <label class="check-label"><input type="checkbox" name="public_profile" value="1" ${user.public_profile ? 'checked' : ''}><span>Make my profile page public</span></label>
        <div><button class="btn btn-primary btn-sm" type="submit">Save settings</button></div>
      </form>
    </section>`;

  return appLayout({
    title: 'Dashboard',
    user,
    active: 'dashboard',
    body,
    currentlyHacking: chrome.currentlyHacking,
    footer: chrome.footer,
    flash: flash ? { message: flash, type: 'success' } : null,
  });
}

function setupPage(db, user, origin, nowSec, { welcome = false, rotated = false } = {}) {
  const apiKey = getApiKey(db, user.id);
  const key = apiKey?.token || '';
  const apiUrl = `${origin}/api/hackatime/v1`;
  const config = `[settings]\napi_url = ${apiUrl}\napi_key = ${key}\nheartbeat_rate_limit_seconds = 30`;
  const shellCmd = `mkdir -p ~/.wakatime && cat > ~/.wakatime.cfg <<'EOF'\n${config}\nEOF`;
  const curlCmd = `curl -X POST ${origin}/api/hackatime/v1/users/current/heartbeats \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"entity":"hello.py","type":"file","category":"coding","project":"kittytime-test","language":"Python","time":'$(date +%s)'}'`;
  const pwshCmd = `New-Item -ItemType Directory -Force -Path "$HOME\\.wakatime" | Out-Null\nSet-Content -Path "$HOME\\.wakatime.cfg" -Value @'\n${config}\n'@`;
  const chrome = appChrome(db, nowSec);

  const editorTiles = [
    ['VS Code', 'vs-code'], ['JetBrains', 'intellij-idea'], ['Vim', 'vim'], ['Neovim', 'neovim'],
    ['Sublime', 'sublime-text'], ['Cursor', 'cursor'], ['Zed', 'zed'], ['Terminal', 'terminal'],
    ['Figma', 'figma'], ['Godot', 'godot'],
  ].map(([name, slug]) => `<div class="setup-editor-tile"><div class="editor-tile-box"><img src="/assets/images/editor-icons/${slug}-128.png" alt="${escapeHtml(name)}" loading="lazy"></div><span>${escapeHtml(name)}</span></div>`).join('');

  const body = `
  <div class="setup-grid" aria-hidden="true"></div>
  <div class="setup-wrap">
    ${welcome ? `<div class="flash-message flash-success setup-flash" role="status">Welcome to Kittytime, ${escapeHtml(user.display_name)}. Your account and API key are ready.</div>` : ''}
    ${rotated ? '<div class="flash-message flash-success setup-flash" role="status">API key rotated. Update ~/.wakatime.cfg with your new key below.</div>' : ''}

    <div class="setup-hero">
      <h1>${welcome ? 'Welcome to Kittytime' : 'Set up your editor'}</h1>
      <p class="text-secondary">Kittytime tracks the time you spend coding with any WakaTime editor plugin. Follow the steps below to get set up.</p>
    </div>

    <section class="setup-step-card">
      <div class="setup-step-head"><span class="step-number">01</span><h2>Install the WakaTime plugin in your editor</h2></div>
      <p class="text-secondary">Install the WakaTime extension for your editor from its marketplace / plugin manager:</p>
      <div class="setup-editor-grid">${editorTiles}</div>
    </section>

    <section class="setup-step-card">
      <div class="setup-step-head"><span class="step-number">02</span><h2>Configure <code class="inline-code">~/.wakatime.cfg</code></h2></div>
      <p class="text-secondary">Your personal API key is already filled in below. Pick your operating system:</p>
      <div class="os-tabs" role="tablist">
        <button type="button" class="os-tab active" data-os-tab="unix">macOS / Linux</button>
        <button type="button" class="os-tab" data-os-tab="windows">Windows</button>
      </div>
      <div class="os-panel" data-os-panel="unix">
        <ol class="setup-instructions">
          <li><span class="setup-num">1</span><span>Open Terminal (Spotlight → "Terminal" on macOS, or Ctrl + Alt + T on Linux).</span></li>
          <li><span class="setup-num">2</span><span>Copy the command below, paste it into the terminal, and press Enter.</span></li>
        </ol>
        <div class="code-block">
          <pre><code id="shell-snippet">${escapeHtml(shellCmd)}</code></pre>
          <button class="code-copy-btn" type="button" data-copy="#shell-snippet">Copy</button>
        </div>
        <p class="text-muted text-xs">Or create the file manually:</p>
        <div class="code-block">
          <button class="code-copy-btn" type="button" data-copy="#cfg-snippet">Copy</button>
          <pre><code id="cfg-snippet">${escapeHtml(config)}</code></pre>
        </div>
      </div>
      <div class="os-panel" data-os-panel="windows" hidden>
        <ol class="setup-instructions">
          <li><span class="setup-num">1</span><span>Open the Start menu, type "PowerShell", and open Windows PowerShell.</span></li>
          <li><span class="setup-num">2</span><span>Copy the command below, paste it in (right-click or Ctrl + V), and press Enter.</span></li>
        </ol>
        <div class="code-block">
          <pre><code id="ps-snippet">${escapeHtml(pwshCmd)}</code></pre>
          <button class="code-copy-btn" type="button" data-copy="#ps-snippet">Copy</button>
        </div>
      </div>
      <p class="text-muted text-xs setup-endpoint">API endpoint: <code class="inline-code">${escapeHtml(apiUrl)}</code> · Your key: <code class="inline-code">${escapeHtml(key)}</code></p>
    </section>

    <section class="setup-step-card">
      <div class="setup-step-head"><span class="step-number">03</span><h2>Send a test heartbeat</h2></div>
      <p class="text-secondary">Run this in your terminal to verify everything works. Then check your dashboard — the test heartbeat appears instantly.</p>
      <div class="code-block">
        <pre><code id="curl-snippet">${escapeHtml(curlCmd)}</code></pre>
        <button class="code-copy-btn" type="button" data-copy="#curl-snippet">Copy</button>
      </div>
      <div class="setup-test-row">
        <button class="btn btn-surface btn-sm" type="button" data-send-test-heartbeat="${escapeHtml(key)}">Send test heartbeat from this page</button>
        <span class="text-muted text-sm" id="test-heartbeat-status" aria-live="polite"></span>
      </div>
    </section>

    <section class="setup-step-card">
      <div class="setup-step-head"><span class="step-number">04</span><h2>You're all set</h2></div>
      <p class="text-secondary">Open a project in your editor and start typing. Heartbeats appear within seconds, and your time shows up on the leaderboard.</p>
      <div class="setup-finish">
        <a href="/dashboard" class="btn btn-primary btn-lg">Go to dashboard</a>
      </div>
    </section>
  </div>`;

  return appLayout({
    title: 'Set up your editor',
    user,
    active: 'setup',
    body,
    currentlyHacking: chrome.currentlyHacking,
    footer: chrome.footer,
  });
}

// ---------------------------------------------------------------------------
// Leaderboards
// ---------------------------------------------------------------------------

function leaderboardsPage(db, user, origin, nowSec, periodParam) {
  const period = periodParam === 'last_7_days' || periodParam === 'weekly' ? 'last_7_days' : 'daily';
  const board = computeLeaderboard(db, period, nowSec);
  const hacking = currentlyHacking(db, nowSec);
  const activeByUser = new Map(hacking.users.map((u) => [u.username, u]));
  const medals = ['🥇', '🥈', '🥉'];

  const rowsHtml = board.entries.length
    ? board.entries.map((e, idx) => {
      const active = activeByUser.get(e.username);
      const isMe = user && e.user_id === user.id;
      const streak = streakForUser(db, e.user_id, 'UTC', nowSec);
      const displayName = e.user.username;
      const profileUser = db.prepare('SELECT username, display_name FROM users WHERE id = ?').get(e.user_id);
      const handle = profileUser?.username || e.username;
      const search = [displayName, handle, active?.working_on?.project_name || ''].join(' ').toLowerCase();
      const rankGlyph = idx < 3 ? medals[idx] : String(idx + 1);
      const tier = streak >= 30 ? 'streak-blue' : streak >= 7 ? 'streak-red' : 'streak-orange';
      return `<div class="lb-row${isMe ? ' lb-row-me' : ''}" role="listitem" data-search="${escapeHtml(search)}">
        <a href="/@${encodeURIComponent(handle)}" class="lb-row-overlay" aria-label="View ${escapeHtml(displayName)}'s profile"></a>
        <div class="lb-rank">${idx < 3 ? `<span class="lb-medal">${rankGlyph}</span>` : rankGlyph}</div>
        <div class="lb-main">
          <div class="lb-main-top">
            <div class="lb-user">
              ${avatarHtml(displayName, 32, 'avatar-outline')}
              <a href="/@${encodeURIComponent(handle)}" class="lb-name">${escapeHtml(displayName)}</a>
            </div>
            ${streak > 0 ? `<span class="lb-streak ${tier}" title="${streak} day streak">${FLAME_SVG} ${streak}</span>` : ''}
          </div>
          ${active?.working_on?.project_name ? `<div class="lb-working">working on <span class="lb-working-name">${escapeHtml(active.working_on.project_name)}</span></div>` : ''}
        </div>
        <div class="lb-time">${escapeHtml(fmtDetailed(e.total_seconds))}</div>
      </div>`;
    }).join('')
    : `<div class="lb-empty"><h3>No data available</h3><p class="text-muted">Check back later for ${period === 'last_7_days' ? 'last 7 days' : 'last 24 hours'} results.</p></div>`;

  const updated = board.generated_at ? `• Updated just now.` : '';
  const content = `
    <div class="lb-container">
      <div class="lb-head">
        <h1 class="lb-title">Leaderboards</h1>
        <div class="lb-tabs-row">
          <div class="pill-tabs">
            <span class="tab-pill active">🌐<span class="tab-pill-text">Global</span></span>
            <span class="tab-pill disabled" title="Country leaderboards are not available yet">🏳️<span class="tab-pill-text">Country</span></span>
          </div>
          <div class="pill-tabs">
            <a href="/leaderboards?period_type=daily" class="tab-pill${period === 'daily' ? ' active' : ''}"><span class="tab-label-short">24h</span><span class="tab-label-long">Last 24 Hours</span></a>
            <a href="/leaderboards?period_type=last_7_days" class="tab-pill${period === 'last_7_days' ? ' active' : ''}"><span class="tab-label-short">7d</span><span class="tab-label-long">Last 7 Days</span></a>
          </div>
        </div>
        <div class="lb-meta-row">
          <div class="lb-date">${escapeHtml(board.date_range)} <span class="italic">${updated}</span></div>
          <div class="lb-search">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
            <input id="leaderboard-search" type="search" placeholder="Find user" aria-label="Find a leaderboard user" autocomplete="off">
          </div>
        </div>
      </div>
      <div class="leaderboard-list" id="leaderboard-list" role="list">${rowsHtml}</div>
      <div class="lb-empty" id="leaderboard-no-matches" hidden><h3>No matches</h3><p class="text-muted">No users match your search.</p></div>
      <p class="lb-footnote">API: <a href="/api/v1/leaderboard/${period === 'daily' ? 'daily' : 'weekly'}">/api/v1/leaderboard/${period === 'daily' ? 'daily' : 'weekly'}</a> · Only coding activity counts. Browser activity, browsing category and sessions under 60s are excluded; AI coding time is credited at 90% then decays after the first 3 hours each day.</p>
      ${user?.leaderboard_opt_out ? '<div class="lb-notice">You are currently hidden from public leaderboards. You can change that in Dashboard → Settings.</div>' : ''}
    </div>`;

  if (user) {
    const chrome = appChrome(db, nowSec);
    return appLayout({
      title: 'Leaderboards', user, active: 'leaderboards', body: content,
      currentlyHacking: chrome.currentlyHacking, footer: chrome.footer,
    });
  }
  const body = `<main class="bare-main">${content}${appFooterHtml({
    heartbeatRecentCount: heartbeatsRecentCount(db, nowSec),
    activityBars: hourlyActivity(db, nowSec),
  })}</main>`;
  return bareLayout({ title: 'Leaderboards | Kittytime', body });
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

function profilePage(db, usernameParam, viewer, origin, nowSec) {
  const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(String(usernameParam || ''));
  if (!user) {
    return errorPage({ status: 404, title: 'Profile not found', message: 'This participant does not exist.', user: viewer });
  }
  const isOwner = viewer && viewer.id === user.id;
  const isAdmin = viewer?.is_admin;
  const canViewStats = Boolean(user.public_profile) || isOwner || isAdmin;

  const tz = normalizeTimeZone(user.timezone);
  const today = todayString(tz, nowSec);
  const allTime = durationForRange(db, user.id, null, null);
  const streak = streakForUser(db, user.id, tz, nowSec);

  let statsAndCharts = '';
  if (canViewStats) {
    const projects = attributedDurations(db, user.id, 'project', { limit: 50 });
    const languages = attributedDurations(db, user.id, 'language', { limit: 50 });
    const editors = attributedDurations(db, user.id, 'editor', { limit: 50 });
    const osStats = attributedDurations(db, user.id, 'operating_system', { limit: 50 });
    const categories = attributedDurations(db, user.id, 'category', { limit: 50 });
    const categoryStats = {};
    for (const c of categories) categoryStats[c.name] = c.total_seconds;
    const topProject = projects[0]?.name || 'None';
    const topLanguage = languages[0] ? displayLanguage(languages[0].name) : 'Unknown';
    const topOs = osStats[0] ? displayOsName(osStats[0].name) : 'Unknown';
    const topEditor = editors[0] ? displayEditorName(editors[0].name) : 'Unknown';
    const topCategoryRaw = categories[0]?.name;
    const topCategory = topCategoryRaw === 'ai coding' ? 'AI Coding' : topCategoryRaw ? topCategoryRaw.charAt(0).toUpperCase() + topCategoryRaw.slice(1) : 'Unknown';

    const weeklyStats = weeklyProjectStats(db, user.id, { weeks: 12, nowSec });
    const startYear = addDays(today, -364);
    const dailyMap = dailyDurations(db, user.id, tz, {
      startSec: startOfDayEpoch(startYear, tz), endSec: startOfDayEpoch(addDays(today, 1), tz),
    });

    const projectList = projects.map((p) => ({ name: p.name, seconds: p.total_seconds }));
    const langList = languages.map((l) => ({ name: displayLanguage(l.name), seconds: l.total_seconds, color: languageColor(l.name) !== '#888888' ? languageColor(l.name) : undefined }));
    const editorList = editors.map((e) => ({ name: displayEditorName(e.name), seconds: e.total_seconds }));
    const osList = osStats.map((o) => ({ name: displayOsName(o.name), seconds: o.total_seconds }));

    statsAndCharts = `
      <div class="stat-grid">
        ${statCardHtml({ label: 'Total Time', value: fmtDuration(allTime), highlight: true })}
        ${statCardHtml({ label: 'Top Project', value: topProject })}
        ${statCardHtml({ label: 'Top Language', value: topLanguage })}
        ${statCardHtml({ label: 'Top OS', value: topOs })}
        ${statCardHtml({ label: 'Top Editor', value: topEditor })}
        ${statCardHtml({ label: 'Top Category', value: topCategory })}
      </div>
      <div class="charts-grid">
        ${projectList.length ? horizontalBarsHtml('Project Durations', projectList) : ''}
        ${langList.length ? pieChartHtml('Languages', langList) : ''}
        ${editorList.length ? pieChartHtml('Editors', editorList) : ''}
        ${osList.length ? pieChartHtml('Operating Systems', osList) : ''}
        ${stackedTimelineHtml(weeklyStats)}
      </div>
      <section class="activity-panel">
        <h2>Activity</h2>
        ${activityHeatmapHtml(dailyMap, tz, nowSec)}
      </section>`;
  }

  const profileHeader = `<section class="profile-card">
    <div class="profile-card-inner">
      <div class="profile-left">
        ${avatarHtml(user.display_name || user.username, 80, 'avatar-profile avatar-outline')}
        <div class="profile-info">
          <div class="profile-name-row">
            <h1>${escapeHtml(user.display_name || user.username)}</h1>
            ${streak > 0 ? `<span class="profile-streak">Streak: ${streak} days</span>` : ''}
          </div>
          <p class="profile-handle">@${escapeHtml(user.username)}</p>
          ${user.bio ? `<p class="profile-bio">${escapeHtml(user.bio)}</p>` : ''}
          <p class="profile-meta text-muted text-xs">Joined ${escapeHtml(fmtDate(user.created_at))} · ${escapeHtml(tz)}</p>
        </div>
      </div>
      ${isOwner ? `<a href="/dashboard" class="btn btn-primary btn-sm">Edit Profile</a>` : ''}
    </div>
  </section>`;

  const content = canViewStats
    ? `<div class="profile-page">${profileHeader}${statsAndCharts}
        <div class="profile-footer-link"><a href="/leaderboards" class="link-underline">Explore leaderboards</a></div>
      </div>`
    : `<div class="profile-page">${profileHeader}
        <section class="private-card"><p class="private-title">Stats are private</p><p class="text-secondary text-sm">This user chose not to share coding stats publicly.</p></section>
        <div class="profile-footer-link"><a href="/leaderboards" class="link-underline">Explore leaderboards</a></div>
      </div>`;

  if (viewer) {
    const chrome = appChrome(db, nowSec);
    return appLayout({
      title: `${user.display_name || user.username} (@${user.username})`,
      user: viewer, active: 'leaderboards', body: content,
      currentlyHacking: chrome.currentlyHacking, footer: chrome.footer,
    });
  }
  const body = `<main class="bare-main">${content}${appFooterHtml({
    heartbeatRecentCount: heartbeatsRecentCount(db, nowSec),
    activityBars: hourlyActivity(db, nowSec),
  })}</main>`;
  return bareLayout({ title: `${user.display_name || user.username} (@${user.username}) | Kittytime`, body });
}

// ---------------------------------------------------------------------------
// Docs (Hackatime-style docs layout)
// ---------------------------------------------------------------------------

function docsPage(user, origin) {
  const apiUrl = `${origin}/api/hackatime/v1`;
  const navItems = [
    ['#overview', 'Overview'], ['#quickstart', 'Getting started'], ['#editors', 'Editors'],
    ['#configuration', 'Configuration'], ['#api', 'API reference'], ['#heartbeats', 'Heartbeat format'],
    ['#duration', 'How time is counted'], ['#privacy', 'Privacy'], ['#faq', 'Troubleshooting'],
  ];
  const sidebar = navItems.map(([href, label], i) =>
    `<a href="${href}" class="docs-nav-item${i === 0 ? ' active' : ''}">${escapeHtml(label)}</a>`
  ).join('');
  const toc = [['#quickstart', 'Quick start'], ['#editors', 'Editor guides'], ['#api', 'API reference'], ['#privacy', 'Privacy']]
    .map(([href, label]) => `<a href="${href}">${escapeHtml(label)}</a>`).join('');

  const quickCards = [
    ['🚀', 'Quick start', 'Set up Kittytime in minutes.', '#quickstart'],
    ['🧩', 'Install an editor plugin', 'Choose your editor plugin.', '#editors'],
    ['⚙️', 'Configuration', 'Manage projects, privacy and plugins.', '#configuration'],
    ['🔑', 'API reference', `Browse Kittytime endpoints, or fetch the OpenAPI spec from /openapi.json.`, '#api'],
  ].map(([emoji, title, body, href]) => `<a href="${href}" class="docs-card">
      <span class="docs-card-icon">${emoji}</span>
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(body)}</p>
    </a>`).join('');

  const editorCards = [
    ['vs-code', 'VS Code', 'Install the WakaTime extension and point it at Kittytime.'],
    ['intellij-idea', 'IntelliJ IDEA', 'Set up the WakaTime plugin for JetBrains IDEs.'],
    ['neovim', 'Neovim', 'Track your time straight from the terminal.'],
  ].map(([slug, name, desc]) => `<a href="#configuration" class="docs-editor-card">
      <div class="docs-editor-tile"><img src="/assets/images/editor-icons/${slug}-128.png" alt="${escapeHtml(name)}" loading="lazy"></div>
      <h3>${escapeHtml(name)} →</h3>
      <p>${escapeHtml(desc)}</p>
    </a>`).join('');

  const body = `<main class="docs-main-wrap">
  <header class="docs-topbar">
    <a href="/" class="docs-brand">${logoHtml(28, true, 'brand-word-sm')}</a>
    <div class="docs-topbar-right">
      <a href="${user ? '/dashboard' : '/signin'}" class="docs-top-link">${user ? 'Dashboard' : 'Sign in'}</a>
      <a href="/setup" class="btn btn-primary btn-xs">Setup</a>
    </div>
  </header>
  <div class="docs-layout">
    <aside class="docs-sidebar" aria-label="Docs navigation">
      <nav class="docs-nav">${sidebar}</nav>
    </aside>
    <article class="docs-article">
      <section id="overview">
        <h1 class="docs-title">Kittytime Documentation</h1>
        <p class="docs-lead">Free, open-source coding time tracking for Catalyst 2026.</p>
        <p>Get Kittytime running in your editor, customise your setup or build an integration.</p>
        <div class="docs-card-grid">${quickCards}</div>
      </section>

      <section id="editors">
        <h2>Editor guides</h2>
        <div class="docs-editor-grid">${editorCards}</div>
        <p>Or choose from more than 70 supported editors using the WakaTime plugin ecosystem. Every editor with a WakaTime plugin works with Kittytime.</p>
      </section>

      <section id="quickstart">
        <h2>Quick start</h2>
        <ol class="doc-list">
          <li><a href="/register">Create a Kittytime account</a> — you'll receive an API key.</li>
          <li>Open the <a href="/setup">Setup page</a> — it fills in your key and gives you a copy-paste command.</li>
          <li>Install the WakaTime plugin for your editor (VS Code, JetBrains, Vim, Neovim, Zed, Sublime, Cursor, Emacs, …).</li>
          <li>Point <code class="inline-code">api_url</code> at <code class="inline-code">${escapeHtml(apiUrl)}</code> and start coding.</li>
        </ol>
      </section>

      <section id="configuration">
        <h2>Configuration</h2>
        <p>WakaTime-compatible plugins read <code class="inline-code">~/.wakatime.cfg</code> (<code class="inline-code">%USERPROFILE%\\.wakatime.cfg</code> on Windows):</p>
        <div class="code-block"><pre><code>[settings]
api_url = ${escapeHtml(apiUrl)}
api_key = YOUR_API_KEY
heartbeat_rate_limit_seconds = 30</code></pre></div>
        <p class="text-muted text-sm">Keep your API key private — it identifies your account. You can rotate it from your dashboard at any time. Restart your editor after editing the config file.</p>
      </section>

      <section id="api">
        <h2>API reference</h2>
        <p>Kittytime is WakaTime-compatible. Authenticate with <code class="inline-code">Authorization: Bearer &lt;api_key&gt;</code>, HTTP Basic auth, the <code class="inline-code">api_key</code> query parameter, or the legacy path <code class="inline-code">/users/&lt;api_key&gt;/…</code>. A machine-readable spec is at <a href="/openapi.json">/openapi.json</a>.</p>
        <div class="table-wrap"><table class="data-table compact">
          <thead><tr><th>Method</th><th>Endpoint</th><th>Description</th></tr></thead>
          <tbody>
            <tr><td><span class="method post">POST</span></td><td><code class="inline-code">/api/hackatime/v1/users/:id/heartbeats</code></td><td>Send one heartbeat (also <code class="inline-code">/users/current/heartbeats</code>)</td></tr>
            <tr><td><span class="method post">POST</span></td><td><code class="inline-code">/api/hackatime/v1/users/:id/heartbeats.bulk</code></td><td>Send up to 100 heartbeats at once</td></tr>
            <tr><td><span class="method get">GET</span></td><td><code class="inline-code">/api/hackatime/v1/users/:id</code></td><td>Current user info (WakaTime format)</td></tr>
            <tr><td><span class="method get">GET</span></td><td><code class="inline-code">/api/hackatime/v1/users/:id/statusbar/today</code></td><td>Today's total for the editor status bar</td></tr>
            <tr><td><span class="method get">GET</span></td><td><code class="inline-code">/api/hackatime/v1/users/:id/summaries?start=&amp;end=</code></td><td>Daily summaries between two dates</td></tr>
            <tr><td><span class="method get">GET</span></td><td><code class="inline-code">/api/hackatime/v1/users/current/stats/last_7_days</code></td><td>Last 7 days stats by language/editor/project</td></tr>
            <tr><td><span class="method get">GET</span></td><td><code class="inline-code">/api/summary</code></td><td>WakaTime-compatible summary</td></tr>
            <tr><td><span class="method get">GET</span></td><td><code class="inline-code">/api/v1/leaderboard/daily</code> · <code class="inline-code">/weekly</code></td><td>Rolling 24-hour and 7-day leaderboards</td></tr>
            <tr><td><span class="method get">GET</span></td><td><code class="inline-code">/api/v1/currently_hacking</code></td><td>Coders with a heartbeat in the last 5 minutes</td></tr>
            <tr><td><span class="method get">GET</span></td><td><code class="inline-code">/api/v1/users/:username/stats</code></td><td>Public profile stats (JSON)</td></tr>
            <tr><td><span class="method get">GET</span></td><td><code class="inline-code">/api/v1/authenticated/me</code> · <code class="inline-code">/projects</code> · <code class="inline-code">/hours</code> · <code class="inline-code">/streak</code></td><td>Your account APIs (API key)</td></tr>
          </tbody>
        </table></div>
        <div class="code-block">
          <button class="code-copy-btn" type="button" data-copy="#docs-curl">Copy</button>
          <pre><code id="docs-curl">curl -X POST ${escapeHtml(origin)}/api/hackatime/v1/users/current/heartbeats.bulk \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '[{"entity":"app.py","type":"file","category":"coding","project":"catalyst-demo","language":"Python","time":'$(date +%s)'}]'</code></pre>
        </div>
      </section>

      <section id="heartbeats">
        <h2>Heartbeat format</h2>
        <p>A heartbeat is a small JSON object describing one activity event. Only metadata is sent — never file contents.</p>
        <div class="code-block"><pre><code>{
  "entity": "src/App.svelte",     // file path or browser domain
  "type": "file",                 // file | app | domain | url
  "category": "coding",           // coding | ai coding | browsing | …
  "project": "catalyst-demo",
  "branch": "main",
  "language": "Svelte",           // inferred from extension if omitted
  "editor": "vscode",             // inferred from user_agent if omitted
  "machine": "my-laptop",
  "user_agent": "wakatime/13.0.7 (Linux-6.6-x86_64) vscode/1.85.0",
  "time": 1766000000,             // Unix epoch seconds
  "is_write": true,
  "lineno": 42,
  "lines": 120,
  "cursorpos": 17
}</code></pre></div>
        <p class="text-muted text-sm">Duplicate heartbeats (same user, time and metadata) are ignored safely. Placeholders like <code class="inline-code">&lt;&lt;LAST_PROJECT&gt;&gt;</code>, <code class="inline-code">&lt;&lt;LAST_LANGUAGE&gt;&gt;</code> and <code class="inline-code">&lt;&lt;LAST_BRANCH&gt;&gt;</code> are resolved like Hackatime does.</p>
      </section>

      <section id="duration">
        <h2>How time is counted</h2>
        <ul class="doc-list">
          <li>The first heartbeat contributes 0 seconds.</li>
          <li>Each later heartbeat adds the gap since the previous heartbeat, capped at <strong>2 minutes</strong> (120 s).</li>
          <li>Long breaks start a new session naturally because gaps over 2 minutes are capped.</li>
          <li>Coding time excludes the <code class="inline-code">browsing</code>, <code class="inline-code">meeting</code> and <code class="inline-code">communicating</code> categories and browser-extension editors (chrome, firefox, safari, …).</li>
          <li>Day boundaries and streaks use your account timezone.</li>
          <li>Leaderboard entries need more than 60 seconds in the period. AI coding time is credited at 90% for the first 3 hours per day, then decays exponentially.</li>
        </ul>
      </section>

      <section id="privacy">
        <h2>Privacy</h2>
        <p>Kittytime stores only heartbeat metadata: file paths/names, project names, branches, languages, editors, machines, timestamps and optional line counts. It never receives file contents. Your profile is public by default — you can hide your profile or opt out of leaderboards from Dashboard → Settings.</p>
      </section>

      <section id="faq">
        <h2>Still need help?</h2>
        <h3>My heartbeats aren't showing up</h3>
        <p>Check that <code class="inline-code">api_url</code> ends with <code class="inline-code">/api/hackatime/v1</code> and your API key matches Dashboard → API key. Try the test curl on the <a href="/setup">Setup page</a>. Restart your editor after editing <code class="inline-code">~/.wakatime.cfg</code>.</p>
        <h3>Do I need to install WakaTime CLI separately?</h3>
        <p>No — most editor plugins bundle WakaTime CLI automatically. If you use the standalone CLI, it reads the same <code class="inline-code">~/.wakatime.cfg</code>.</p>
        <h3>Can I migrate my time from Hackatime?</h3>
        <p>Not automatically, but you can export heartbeats from Hackatime's API and POST them to Kittytime's bulk heartbeat endpoint.</p>
      </section>
      <p class="docs-back"><a href="/">← Back to Kittytime</a></p>
    </article>
    <aside class="docs-toc">
      <h4>On this page</h4>
      ${toc}
      <div class="docs-toc-divider"></div>
      <a href="/openapi.json">OpenAPI spec</a>
      <a href="/setup">Editor setup</a>
    </aside>
  </div>
</main>`;
  return bareLayout({ title: 'Kittytime Documentation', body });
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

function adminPage(db, user, origin, nowSec, msg = '') {
  const users = db.prepare('SELECT * FROM users ORDER BY id ASC').all();
  const heartbeatCount = db.prepare('SELECT COUNT(*) AS c FROM heartbeats WHERE deleted_at IS NULL').get().c;
  const totalRow = db.prepare(`
    SELECT COALESCE(SUM(dur), 0) AS total FROM (
      SELECT MIN(COALESCE(time - LAG(time) OVER (PARTITION BY user_id ORDER BY time, id), 0), 120) AS dur
      FROM heartbeats WHERE deleted_at IS NULL AND ${validTimeSql()}
        AND (category IS NULL OR category NOT IN ('browsing','meeting','communicating'))
    )
  `).get();
  const totalSeconds = Math.round(totalRow?.total || 0);
  const hacking = currentlyHacking(db, nowSec).count;
  const activeToday = db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM heartbeats WHERE deleted_at IS NULL AND time >= ?').get(nowSec - 86400).c;
  const adminCount = users.filter((u) => u.is_admin).length;

  const rows = users.map((u) => {
    const total = durationForRange(db, u.id, null, null);
    const hbCount = db.prepare('SELECT COUNT(*) AS c FROM heartbeats WHERE user_id = ? AND deleted_at IS NULL').get(u.id).c;
    const last = db.prepare('SELECT MAX(time) AS t FROM heartbeats WHERE user_id = ? AND deleted_at IS NULL').get(u.id)?.t;
    const isSelf = u.id === user.id;
    return `<tr>
      <td>
        <div class="user-cell">
          ${avatarHtml(u.display_name || u.username, 32, 'avatar-outline')}
          <div>
            <a class="table-user-link" href="/@${encodeURIComponent(u.username)}">${escapeHtml(u.display_name || u.username)}</a>
            <div class="text-muted text-xs">@${escapeHtml(u.username)} · ${escapeHtml(u.email)}</div>
          </div>
        </div>
      </td>
      <td>${escapeHtml(fmtDuration(total))}<div class="text-muted text-xs">${hbCount} beats</div></td>
      <td class="text-muted">${last ? escapeHtml(fmtRelative(last, nowSec)) : '—'}</td>
      <td>
        ${u.is_admin ? '<span class="badge badge-admin">admin</span>' : ''}
        ${u.leaderboard_opt_out ? '<span class="badge badge-warn">hidden</span>' : ''}
        ${!u.public_profile ? '<span class="badge">private</span>' : ''}
        ${isSelf ? '<span class="badge badge-you">you</span>' : ''}
      </td>
      <td class="admin-actions">
        <form method="post" action="/admin/users/${u.id}/action" class="inline-form">
          <input type="hidden" name="action" value="${u.is_admin ? 'demote' : 'promote'}">
          <button class="btn btn-surface btn-xs" type="submit">${u.is_admin ? 'Demote' : 'Make admin'}</button>
        </form>
        <form method="post" action="/admin/users/${u.id}/action" class="inline-form">
          <input type="hidden" name="action" value="toggle_opt_out">
          <button class="btn btn-surface btn-xs" type="submit">${u.leaderboard_opt_out ? 'Show on board' : 'Hide from board'}</button>
        </form>
        <form method="post" action="/admin/users/${u.id}/action" class="inline-form">
          <input type="hidden" name="action" value="rotate_key">
          <button class="btn btn-surface btn-xs" type="submit">Rotate key</button>
        </form>
        ${isSelf ? '' : `<form method="post" action="/admin/users/${u.id}/action" class="inline-form" data-confirm="Delete ${escapeHtml(u.username)} and all of their heartbeats? This cannot be undone.">
          <input type="hidden" name="action" value="delete">
          <button class="btn btn-danger btn-xs" type="submit">Delete</button>
        </form>`}
      </td>
    </tr>`;
  }).join('');

  const body = `
    <div class="dash-top">
      <h1 class="dash-title">Admin</h1>
      <p class="text-secondary">Manage participants, API keys and leaderboard visibility. Share <code class="inline-code">${escapeHtml(origin)}/register</code> with participants.</p>
    </div>
    <div class="stat-grid">
      ${statCardHtml({ label: 'Participants', value: users.length.toLocaleString('en-US'), subtitle: `${adminCount} admin${adminCount === 1 ? '' : 's'}`, highlight: true })}
      ${statCardHtml({ label: 'Total Tracked', value: fmtDuration(totalSeconds) })}
      ${statCardHtml({ label: 'Heartbeats', value: heartbeatCount.toLocaleString('en-US') })}
      ${statCardHtml({ label: 'Active (24h)', value: activeToday.toLocaleString('en-US'), subtitle: `${hacking} hacking now` })}
    </div>
    <section class="chart-card table-panel">
      <h3 class="chart-title">Participants</h3>
      <div class="table-wrap">
        <table class="data-table admin-table">
          <thead><tr><th>Participant</th><th>Tracked</th><th>Last beat</th><th>Flags</th><th>Actions</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </section>`;
  const chrome = appChrome(db, nowSec);
  return appLayout({
    title: 'Admin', user, active: 'admin', body,
    currentlyHacking: chrome.currentlyHacking, footer: chrome.footer,
    flash: msg ? { message: msg, type: 'success' } : null,
  });
}

// ---------------------------------------------------------------------------
// Request handler
// ---------------------------------------------------------------------------

export async function handleWebRequest({ req, res, db, url, path, method, origin, nowSec }) {
  if (path.startsWith('/api/') || path === '/openapi.json' || path === '/api/openapi.json') return false;

  res.isHttps = String(origin || '').startsWith('https://');
  const csrfInfo = csrfTokenForRequest(req);
  res.csrfToken = csrfInfo.token;
  if (csrfInfo.newNonce) {
    res.csrfSetCookie = csrfCookieHeader(csrfInfo.newNonce, { secure: res.isHttps });
  }

  let baseUser = getSessionUser(db, req);
  if (baseUser) baseUser = withStreak(db, baseUser, nowSec);
  const user = baseUser;

  // Parse and verify every state-changing browser request before routing.
  if (method === 'POST') {
    let raw = '';
    try {
      raw = await readBody(req, 64 * 1024);
    } catch (err) {
      sendHtml(res, err.statusCode || 400, errorPage({ status: err.statusCode || 400, title: 'Bad request', message: 'The request could not be processed.', user }));
      return true;
    }
    req._parsedForm = parseFormBody(raw);
    const suppliedToken = req._parsedForm._csrf || req.headers[CSRF_HEADER];
    if (!sameOrigin(req) || !verifyCsrfToken(req, suppliedToken)) {
      sendHtml(res, 403, errorPage({ status: 403, title: 'Forbidden', message: 'Invalid or missing request verification token. Reload the page and try again.', user }));
      return true;
    }
  }

  if (method === 'GET' && path === '/') {
    if (user) { redirect(res, '/dashboard'); return true; }
    sendHtml(res, 200, landingPage(db, null, origin, nowSec));
    return true;
  }

  if (method === 'GET' && path === '/signin') {
    if (user) { redirect(res, '/dashboard'); return true; }
    sendHtml(res, 200, signinPage({ next: url.searchParams.get('next') || '' }));
    return true;
  }

  if (method === 'POST' && path === '/signin') {
    const form = await readForm(req);
    const identifierRaw = String(form.email || '').trim().slice(0, 254);
    const identifier = identifierRaw.toLowerCase();
    const password = typeof form.password === 'string' ? form.password : '';
    const next = String(form.next || '');
    const ip = authClientIp(req);
    const attemptNow = Math.floor(Date.now() / 1000);
    const retryPage = (retryAfter) => {
      sendHtml(
        res,
        429,
        signinPage({ error: 'Too many sign-in attempts. Try again in a few minutes.', email: identifierRaw, next }),
        { 'Retry-After': String(retryAfter) },
      );
    };

    const throttle = loginThrottleStatus(db, identifier, ip, attemptNow);
    if (throttle.blocked) {
      retryPage(throttle.retryAfter);
      return true;
    }

    const target = identifier ? findUserByIdentifier(db, identifierRaw) : null;
    const passwordOk = verifyUserPassword(target, password);
    if (!target || !passwordOk) {
      recordLoginAttempt(db, identifier || '(empty)', ip, false, attemptNow);
      const after = loginThrottleStatus(db, identifier || '(empty)', ip, attemptNow);
      if (after.blocked) {
        retryPage(after.retryAfter);
      } else {
        sendHtml(res, 401, signinPage({ error: 'Invalid email/username or password.', email: identifierRaw, next }));
      }
      return true;
    }

    recordLoginAttempt(db, identifier, ip, true, attemptNow);
    // Rotate sessions on login (prevents session fixation).
    const existingCookies = parseCookies(req);
    destroySession(db, existingCookies[SESSION_COOKIE]);
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(attemptNow);
    const session = createSession(db, target.id);
    const safeNext = safeNextPath(next) || '/dashboard';
    redirect(res, safeNext, { 'Set-Cookie': sessionCookieHeader(session.token, { secure: res.isHttps }) });
    return true;
  }

  if (method === 'GET' && path === '/register') {
    if (user) { redirect(res, '/dashboard'); return true; }
    sendHtml(res, 200, registerPage({}));
    return true;
  }

  if (method === 'POST' && path === '/register') {
    if (user) { redirect(res, '/dashboard'); return true; }
    const form = await readForm(req);
    const displayName = String(form.display_name || '').trim();
    const email = String(form.email || '').trim().toLowerCase();
    const usernameInput = String(form.username || '').trim();
    const password = String(form.password || '');
    const tzInput = String(form.tz || '').trim();
    const timezone = isValidTimeZone(tzInput) ? tzInput : 'UTC';
    const values = { display_name: displayName, email, username: usernameInput };
    const fail = (msg) => { sendHtml(res, 422, registerPage({ error: msg, values })); return true; };
    if (displayName.length < 1 || displayName.length > 60) return fail('Please enter a display name (1–60 characters).');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return fail('Please enter a valid email address.');
    if (password.length < 8) return fail('Password must be at least 8 characters.');
    if (password.length > MAX_PASSWORD_LENGTH) return fail(`Password must be at most ${MAX_PASSWORD_LENGTH} characters.`);
    if (db.prepare('SELECT 1 FROM users WHERE email = ? COLLATE NOCASE').get(email)) return fail('An account with that email already exists. Try signing in.');
    let username = usernameInput ? sanitizeUsername(usernameInput) : sanitizeUsername(email.split('@')[0]);
    if (usernameInput && username !== usernameInput.toLowerCase()) return fail('Username may only contain letters, numbers, underscores and hyphens.');
    if (username.length < 2) username = `coder${Math.floor(1000 + Math.random() * 9000)}`;
    let suffix = 0;
    let candidate = username;
    while (db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE').get(candidate)) {
      suffix += 1;
      candidate = `${username}${suffix}`;
    }
    username = candidate;
    const now = Math.floor(Date.now() / 1000);
    const isFirstUser = db.prepare('SELECT COUNT(*) AS c FROM users').get().c === 0;
    const adminEmails = (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const isAdmin = isFirstUser || adminEmails.includes(email) ? 1 : 0;
    const result = db.prepare(`
      INSERT INTO users (email, username, display_name, password_hash, timezone, is_admin, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(email, username, displayName, hashPassword(password), timezone, isAdmin, now, now);
    const userId = Number(result.lastInsertRowid);
    createApiKey(db, userId, 'default');
    const priorCookies = parseCookies(req);
    destroySession(db, priorCookies[SESSION_COOKIE]);
    const session = createSession(db, userId);
    redirect(res, '/setup?welcome=1', { 'Set-Cookie': sessionCookieHeader(session.token, { secure: res.isHttps }) });
    return true;
  }

  if (method === 'POST' && path === '/signout') {
    const cookies = parseCookies(req);
    destroySession(db, cookies[SESSION_COOKIE]);
    redirect(res, '/', {
      'Set-Cookie': sessionCookieHeader('', { clear: true, secure: res.isHttps }),
      'Clear-Site-Data': '"cache"',
    });
    return true;
  }

  if (method === 'GET' && path === '/dashboard') {
    if (!user) { redirect(res, '/signin?next=%2Fdashboard'); return true; }
    const flashMap = { settings: 'Settings saved.', profile: 'Profile updated.' };
    const flash = flashMap[url.searchParams.get('updated')] || '';
    const tz = normalizeTimeZone(user.timezone);
    const parsed = parseDashboardFilters(url, tz, nowSec, user);
    sendHtml(res, 200, renderDashboard(db, user, origin, nowSec, flash, parsed));
    return true;
  }

  if (method === 'GET' && path === '/setup') {
    if (!user) { redirect(res, '/signin?next=%2Fsetup'); return true; }
    sendHtml(res, 200, setupPage(db, user, origin, nowSec, {
      welcome: url.searchParams.get('welcome') === '1',
      rotated: url.searchParams.get('rotated') === '1',
    }));
    return true;
  }

  if (method === 'POST' && path === '/settings/profile') {
    if (!user) { redirect(res, '/signin'); return true; }
    if (!sameOrigin(req)) { sendHtml(res, 403, errorPage({ status: 403, title: 'Forbidden', message: 'Cross-origin request blocked.', user })); return true; }
    const form = await readForm(req);
    const displayName = String(form.display_name || user.display_name).trim().slice(0, 60) || user.display_name;
    const tz = isValidTimeZone(String(form.timezone || '').trim()) ? String(form.timezone).trim() : user.timezone;
    const bio = String(form.bio || '').trim().slice(0, 140);
    const optOut = form.leaderboard_opt_out === '1' ? 1 : 0;
    const publicProfile = form.public_profile === '1' ? 1 : 0;
    db.prepare(`
      UPDATE users SET display_name = ?, timezone = ?, bio = ?, leaderboard_opt_out = ?, public_profile = ?, updated_at = ?
      WHERE id = ?
    `).run(displayName, tz, bio || null, optOut, publicProfile, Math.floor(Date.now() / 1000), user.id);
    redirect(res, '/dashboard?updated=settings');
    return true;
  }

  if (method === 'POST' && path === '/settings/rotate-key') {
    if (!user) redirect(res, '/signin');
    else if (!sameOrigin(req)) sendHtml(res, 403, errorPage({ status: 403, title: 'Forbidden', message: 'Cross-origin request blocked.', user }));
    else {
      rotateApiKey(db, user.id);
      redirect(res, '/setup?rotated=1');
    }
    return true;
  }

  if (method === 'GET' && (path === '/leaderboards' || path === '/leaderboard')) {
    if (path === '/leaderboard') { redirect(res, '/leaderboards'); return true; }
    const periodParam = url.searchParams.get('period_type') || url.searchParams.get('period');
    sendHtml(res, 200, leaderboardsPage(db, user, origin, nowSec, periodParam));
    return true;
  }

  if (method === 'GET' && path === '/docs') {
    sendHtml(res, 200, docsPage(user, origin));
    return true;
  }

  if (method === 'GET' && path === '/admin') {
    if (!user) { redirect(res, '/signin?next=%2Fadmin'); return true; }
    if (!user.is_admin) { sendHtml(res, 403, errorPage({ status: 403, title: 'Admins only', message: 'You do not have access to the admin area.', user })); return true; }
    const msgMap = {
      promoted: 'User promoted to admin.', demoted: 'Admin access removed.', opted_out: 'User hidden from leaderboards.',
      opted_in: 'User shown on leaderboards.', key_rotated: 'API key rotated.', deleted: 'User deleted.', error: 'Could not complete that action.',
    };
    sendHtml(res, 200, adminPage(db, user, origin, nowSec, msgMap[url.searchParams.get('msg')] || ''));
    return true;
  }

  if (method === 'POST' && /^\/admin\/users\/\d+\/action$/.test(path)) {
    if (!user || !user.is_admin) { sendHtml(res, 403, errorPage({ status: 403, title: 'Admins only', message: 'You do not have access to the admin area.', user })); return true; }
    if (!sameOrigin(req)) { sendHtml(res, 403, errorPage({ status: 403, title: 'Forbidden', message: 'Cross-origin request blocked.', user })); return true; }
    const targetId = Number(path.split('/')[3]);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
    if (!target) { redirect(res, '/admin?msg=error'); return true; }
    const form = await readForm(req);
    const action = String(form.action || '');
    const adminCount = db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_admin = 1').get().c;
    let msg = 'error';
    if (action === 'promote') {
      db.prepare('UPDATE users SET is_admin = 1, updated_at = ? WHERE id = ?').run(Math.floor(Date.now() / 1000), target.id);
      msg = 'promoted';
    } else if (action === 'demote') {
      if (target.id === user.id && adminCount <= 1) msg = 'error';
      else {
        db.prepare('UPDATE users SET is_admin = 0, updated_at = ? WHERE id = ?').run(Math.floor(Date.now() / 1000), target.id);
        msg = 'demoted';
      }
    } else if (action === 'toggle_opt_out') {
      const next = target.leaderboard_opt_out ? 0 : 1;
      db.prepare('UPDATE users SET leaderboard_opt_out = ?, updated_at = ? WHERE id = ?').run(next, Math.floor(Date.now() / 1000), target.id);
      msg = next ? 'opted_out' : 'opted_in';
    } else if (action === 'rotate_key') {
      rotateApiKey(db, target.id);
      msg = 'key_rotated';
    } else if (action === 'delete') {
      if (target.id !== user.id) {
        db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
        msg = 'deleted';
      }
    }
    redirect(res, `/admin?msg=${msg}`);
    return true;
  }

  const profileMatch = /^\/@([^/]+)\/?$/.exec(path);
  if (method === 'GET' && profileMatch) {
    let username;
    try { username = decodeURIComponent(profileMatch[1]); } catch { username = profileMatch[1]; }
    sendHtml(res, 200, profilePage(db, username, user, origin, nowSec));
    return true;
  }

  sendHtml(res, 404, errorPage({ status: 404, title: 'Page not found', message: 'The page you were looking for does not exist.', user }));
  return true;
}
