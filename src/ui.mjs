export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function displayEditorName(name) {
  const map = {
    vscode: 'VSCode', 'code-oss': 'Code OSS', vscodium: 'VSCodium', cursor: 'Cursor',
    windsurf: 'Windsurf', jetbrains: 'JetBrains', intellijidea: 'IntelliJ IDEA', pycharm: 'PyCharm',
    webstorm: 'WebStorm', goland: 'GoLand', clion: 'CLion', rider: 'Rider', datagrip: 'DataGrip',
    phpstorm: 'PhpStorm', rubymine: 'RubyMine', rustrover: 'RustRover', androidstudio: 'Android Studio',
    sublime: 'Sublime Text', neovim: 'Neovim', vim: 'Vim', emacs: 'Emacs', zed: 'Zed',
    xcode: 'Xcode', godot: 'Godot', figma: 'Figma', obsidian: 'Obsidian', terminal: 'Terminal',
    fish: 'Fish', zsh: 'Zsh', bash: 'Bash',
  };
  if (!name) return 'Unknown';
  return map[String(name).toLowerCase()] || name;
}

export function displayOsName(name) {
  const map = {
    linux: 'Linux', macos: 'macOS', darwin: 'macOS', windows: 'Windows', win: 'Windows',
    wsl: 'WSL', freebsd: 'FreeBSD', android: 'Android', ios: 'iOS',
  };
  if (!name) return 'Unknown';
  return map[String(name).toLowerCase()] || name;
}

// Hackatime-style durations
export function fmtDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (!total) return '0m';
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

export function fmtDetailed(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (s > 0) parts.push(`${s}s`);
  return parts.join(' ') || '0s';
}

export function fmtCompact(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return h > 0 ? `${h}h` : `${m}m`;
}

export function fmtHours(seconds) {
  return ((Number(seconds) || 0) / 3600).toFixed(1);
}

export function fmtDate(epochSec) {
  return new Date(epochSec * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function fmtRelative(epochSec, nowSec = Math.floor(Date.now() / 1000)) {
  const diff = Math.max(0, nowSec - epochSec);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function hashCode(str) {
  let h = 0;
  for (let i = 0; i < String(str).length; i++) h = (h * 31 + String(str).charCodeAt(i)) | 0;
  return Math.abs(h);
}

const AVATAR_COLORS = [
  ['#69a6ff', '#a633d6'], ['#ff8c37', '#ff4d6d'], ['#33d6a6', '#338eda'],
  ['#ffd166', '#ff8c37'], ['#c9a8ff', '#69a6ff'], ['#7dfc6a', '#33d6a6'],
  ['#f472b6', '#fb923c'], ['#6fd7ff', '#69a6ff'],
];

export function avatarHtml(name, size = 36, extraClass = '') {
  const text = String(name || '?').trim();
  const initials = text.split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() || '').join('') || '?';
  const colors = AVATAR_COLORS[hashCode(text || 'kitty') % AVATAR_COLORS.length];
  return `<span class="avatar ${extraClass}" style="--av-size:${size}px;--av-a:${colors[0]};--av-b:${colors[1]}" aria-hidden="true">${escapeHtml(initials)}</span>`;
}

export const CAT_LOGO = `<svg class="logo-cat" viewBox="0 0 64 64" width="32" height="32" aria-hidden="true">
  <defs>
    <linearGradient id="kittygrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#d7ff6a"/>
      <stop offset="100%" stop-color="#7dfc6a"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="64" height="64" rx="14" fill="#1c241f"/>
  <path fill="url(#kittygrad)" d="M10 26 8 5l16 10a28 28 0 0 1 16 0L56 5l-2 21c4 6 5 14 3 21-3 11-13 15-25 15S10 58 7 47c-2-7-1-15 3-21Z"/>
  <circle cx="23" cy="35" r="3.4" fill="#13160d"/>
  <circle cx="41" cy="35" r="3.4" fill="#13160d"/>
  <path d="M28 43c2.6 2.2 5.4 2.2 8 0" stroke="#13160d" stroke-width="2.6" stroke-linecap="round" fill="none"/>
</svg>`;

export function logoHtml(size = 40, showName = true, nameClass = '') {
  return `<span class="brand-lockup">
    ${CAT_LOGO.replace('width="32" height="32"', `width="${size}" height="${size}"`)}
    ${showName ? `<span class="brand-word ${nameClass}">kittytime</span>` : ''}
  </span>`;
}

export const FLAME_SVG = '<svg class="flame-icon" viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M12 2c.7 3.2-.8 4.9-2.3 6.4C8.1 10 6.5 11.7 6.5 14.2A5.5 5.5 0 0 0 12 19.7a5.5 5.5 0 0 0 5.5-5.5c0-1.8-.8-3.2-1.8-4.5-.4 1.4-1.3 2.2-2.3 2.4.6-3.1-.2-7.2-1.4-10.1Z"/></svg>';

export function streakBadgeHtml(streak, { small = false } = {}) {
  if (!streak || streak <= 0) return '';
  const tier = streak >= 30 ? 'streak-blue' : streak >= 7 ? 'streak-red' : 'streak-orange';
  const label = streak >= 1000 ? '1000+' : String(streak);
  return `<span class="streak-pill ${tier}${small ? ' streak-pill-sm' : ''}" title="${label} day streak"><span class="streak-fire">${FLAME_SVG}</span> <span class="streak-count">${label}</span>${small ? '' : ' <span class="streak-unit">day streak</span>'}</span>`;
}

export function statCardHtml({ label, value, highlight = false, subtitle = '' }) {
  return `<div class="stat-card${highlight ? ' highlight' : ''}">
    <div class="stat-label">${escapeHtml(label)}</div>
    <div class="stat-value${String(value ?? '').length > 15 ? ' long' : ''}">${escapeHtml(value ?? '—')}</div>
    ${subtitle ? `<div class="stat-subtitle">${escapeHtml(subtitle)}</div>` : ''}
  </div>`;
}

export function flashHtml(message, type = 'success') {
  if (!message) return '';
  return `<div class="flash-message flash-${type}" role="status">${escapeHtml(message)}</div>`;
}

function marketingHeader(user) {
  const cta = user
    ? `<a href="/dashboard" class="btn btn-primary btn-sm">Dashboard</a>`
    : `<a href="/signin" class="btn btn-primary btn-sm">Sign in</a>`;
  return `<header class="marketing-header">
    <div class="marketing-header-inner">
      <a href="/" class="marketing-brand" aria-label="Kittytime home">${logoHtml(40, true, 'brand-word-lg')}</a>
      <nav class="marketing-nav" aria-label="Main">
        <a href="#features">Features</a>
        <a href="#integrations">Integrations</a>
        <a href="#faq">FAQ</a>
        <a href="/docs">Docs</a>
        ${cta}
      </nav>
    </div>
  </header>`;
}

export function marketingFooter() {
  return `<footer class="marketing-footer">
    <div class="marketing-footer-inner">
      <div>
        <a href="/" class="marketing-footer-brand">${logoHtml(32, true, 'brand-word-md')}</a>
        <p class="marketing-footer-blurb">A coding time tracker for Catalyst 2026 participants.</p>
      </div>
      <div>
        <h5>Platform</h5>
        <div class="footer-links">
          <a href="/docs">Documentation</a>
          <a href="/leaderboards">Leaderboards</a>
          <a href="/setup">Editor Setup</a>
        </div>
      </div>
      <div>
        <h5>Resources</h5>
        <div class="footer-links">
          <a href="/openapi.json">OpenAPI</a>
          <a href="/docs#api">API reference</a>
          <a href="https://hackatime.hackclub.com" target="_blank" rel="noopener">Hackatime</a>
        </div>
      </div>
      <div>
        <h5>Legal</h5>
        <div class="footer-links">
          <a href="/docs#privacy">Privacy</a>
          <a href="/docs#faq">FAQ</a>
          <a href="https://opensource.org/licenses/MIT" target="_blank" rel="noopener">MIT License</a>
        </div>
      </div>
    </div>
  </footer>`;
}

export function marketingLayout({ title, body, description = '', user = null }) {
  return `<!doctype html>
<html lang="en" data-theme="neon" data-color-scheme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description || 'Kittytime is a free, open-source replacement for WakaTime, built for Catalyst 2026. Your coding habits, project breakdowns and language stats belong to you.')}">
  <meta name="color-scheme" content="dark">
  <meta name="theme-color" content="#d7ff6a">
  <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
  <link rel="preload" href="/assets/fonts/spline-sans.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/assets/styles.css">
  <script defer src="/assets/app.js"></script>
</head>
<body class="marketing-body">
  ${marketingHeader(user)}
  ${body}
  ${marketingFooter()}
</body>
</html>`;
}

export function authLayout({ title, body }) {
  return `<!doctype html>
<html lang="en" data-theme="neon" data-color-scheme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="color-scheme" content="dark">
  <meta name="theme-color" content="#d7ff6a">
  <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
  <link rel="preload" href="/assets/fonts/spline-sans.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/assets/styles.css">
  <script defer src="/assets/app.js"></script>
</head>
<body class="auth-body">
  <div class="auth-shell">
    <div class="auth-center">
      <div class="auth-inner">
        ${body}
      </div>
    </div>
    <p class="auth-terms">By signing in, you agree to the <a href="/docs#privacy">Privacy Policy</a>.</p>
  </div>
</body>
</html>`;
}

export function bareLayout({ title, body, description = '' }) {
  return `<!doctype html>
<html lang="en" data-theme="neon" data-color-scheme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description || 'Kittytime — coding time tracker for Catalyst 2026.')}">
  <meta name="color-scheme" content="dark">
  <meta name="theme-color" content="#d7ff6a">
  <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
  <link rel="preload" href="/assets/fonts/spline-sans.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/assets/styles.css">
  <script defer src="/assets/app.js"></script>
</head>
<body class="bare-body">
  ${body}
</body>
</html>`;
}

export function currentlyHackingPanelHtml(data) {
  const count = data?.count ?? 0;
  const users = data?.users ?? [];
  const list = users.length
    ? users.map((u) => `<div class="hacking-user">
        <div class="hacking-user-row">
          ${avatarHtml(u.display_name || u.username, 24)}
          <a href="/@${encodeURIComponent(u.username)}" class="hacking-user-name">${escapeHtml(u.display_name || u.username)}</a>
        </div>
        ${u.working_on?.project_name ? `<div class="hacking-user-project">working on <span>${escapeHtml(u.working_on.project_name)}</span></div>` : ''}
      </div>`).join('')
    : '<div class="hacking-empty">No one is currently hacking.</div>';
  return `<div class="currently-hacking-panel">
    <button type="button" class="hacking-toggle" data-hacking-toggle aria-expanded="false" aria-label="Toggle currently hacking list">
      <span class="hacking-dot"></span>
      <span class="hacking-label"><span data-live-hacking>${count}</span> ${count === 1 ? 'person' : 'people'} currently hacking</span>
    </button>
    <div class="currently-hacking-list" hidden>
      ${list}
    </div>
  </div>`;
}

export function appFooterHtml({ heartbeatRecentCount = 0, activityBars = [] } = {}) {
  const bars = activityBars.length
    ? `<div class="app-footer-bars">${activityBars.map((b) => `<div class="app-footer-bar" style="height:${Math.max(4, b.height)}px" title="${b.users} heartbeat${b.users === 1 ? '' : 's'} in this hour"></div>`).join('')}</div>`
    : '';
  return `<footer class="app-footer">
    <p class="app-footer-text">Kittytime · Catalyst 2026 · <strong>${heartbeatRecentCount}</strong> heartbeat${heartbeatRecentCount === 1 ? '' : 's'} in the past 24 hours</p>
    ${bars}
  </footer>`;
}

export function appLayout({
  title, user, active = '', body, currentlyHacking = null, footer = {}, flash = null, hideSidebar = false,
}) {
  const initials = user?.display_name || user?.username || '';
  const navItems = [
    { key: 'dashboard', href: '/dashboard', label: 'Dashboard' },
    { key: 'leaderboards', href: '/leaderboards', label: 'Leaderboards' },
    { key: 'setup', href: '/setup', label: 'Setup' },
    { key: 'docs', href: '/docs', label: 'Docs' },
  ];
  if (user?.is_admin) navItems.push({ key: 'admin', href: '/admin', label: 'Admin' });
  const links = navItems.map((item) =>
    `<a href="${item.href}" class="nav-item${active === item.key ? ' active' : ''}">${escapeHtml(item.label)}</a>`
  ).join('');

  const sidebar = user && !hideSidebar ? `
  <button type="button" class="mobile-nav-button" data-nav-toggle aria-label="Toggle navigation menu" aria-expanded="false">
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
  </button>
  <button type="button" class="nav-overlay" data-nav-close aria-label="Close navigation menu"></button>
  <aside class="app-sidebar" data-nav-target="nav">
    <div class="sidebar-top">
      <div class="sidebar-user">
        <div class="sidebar-user-row">
          ${avatarHtml(initials, 32, 'avatar-outline')}
          <span class="sidebar-user-name">${escapeHtml(initials)}</span>
        </div>
        ${streakBadgeHtml(user.streak_days || 0, { small: false })}
      </div>
      <nav class="sidebar-nav" aria-label="App navigation">
        ${links}
        <div class="sidebar-divider"></div>
        <form method="post" action="/signout" class="sidebar-logout-form">
          <button type="submit" class="nav-item nav-logout">Logout</button>
        </form>
      </nav>
    </div>
  </aside>` : '';

  const footerData = {
    heartbeatRecentCount: footer.heartbeatRecentCount ?? 0,
    activityBars: footer.activityBars ?? [],
  };

  return `<!doctype html>
<html lang="en" data-theme="neon" data-color-scheme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} | Kittytime</title>
  <meta name="color-scheme" content="dark">
  <meta name="theme-color" content="#d7ff6a">
  <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
  <link rel="preload" href="/assets/fonts/spline-sans.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/assets/styles.css">
  <script defer src="/assets/app.js"></script>
</head>
<body class="app-body">
  ${flash ? flashHtml(flash.message, flash.type || 'success') : ''}
  ${sidebar}
  <main class="app-main${user && !hideSidebar ? ' with-sidebar' : ''}">
    <div class="app-content">
      ${body}
      ${appFooterHtml(footerData)}
    </div>
  </main>
  ${currentlyHacking ? currentlyHackingPanelHtml(currentlyHacking) : ''}
</body>
</html>`;
}

export function errorPage({ status = 404, title = 'Page not found', message = 'The page you were looking for does not exist.', user = null }) {
  const inner = `<div class="error-box">
    <div class="error-code">${status}</div>
    <h1>${escapeHtml(title)}</h1>
    <p class="text-secondary">${escapeHtml(message)}</p>
    <p><a class="btn btn-primary" href="${user ? '/dashboard' : '/'}">${user ? 'Back to dashboard' : 'Back to Kittytime'}</a></p>
  </div>`;
  if (user) {
    return appLayout({ title: `${status} ${title}`, user, body: inner, hideSidebar: false });
  }
  return bareLayout({ title: `${status} ${title}`, body: `<main class="bare-center">${inner}</main>` });
}

export function pageTitleHtml(title, subtitle = '') {
  return `<div class="page-heading-block">
    <h1 class="page-heading">${escapeHtml(title)}</h1>
    ${subtitle ? `<p class="page-subheading">${escapeHtml(subtitle)}</p>` : ''}
  </div>`;
}
