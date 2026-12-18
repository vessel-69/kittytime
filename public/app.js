// Kittytime client-side enhancements — no build step, no dependencies.
(function () {
  'use strict';

  // Fill timezone fields with the browser's timezone when they are empty.
  var tz = 'UTC';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) {}
  document.querySelectorAll('[data-tz-fill]').forEach(function (input) {
    if (!input.value) input.value = tz;
  });

  // Populate the timezone datalist when present.
  var tzList = document.getElementById('tz-list');
  if (tzList && typeof Intl.supportedValuesOf === 'function') {
    try {
      Intl.supportedValuesOf('timeZone').forEach(function (zone) {
        var opt = document.createElement('option');
        opt.value = zone;
        tzList.appendChild(opt);
      });
    } catch (e) {}
  }

  function fallbackCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(area);
  }

  document.addEventListener('click', function (event) {
    // Copy-to-clipboard buttons: <button data-copy="#selector">
    var btn = event.target.closest('[data-copy]');
    if (btn) {
      var target = document.querySelector(btn.getAttribute('data-copy'));
      if (!target) return;
      var text = target.textContent || '';
      var done = function () {
        var old = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(function () { btn.textContent = old; }, 1500);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
      } else {
        fallbackCopy(text);
        done();
      }
      return;
    }

    // Send a test heartbeat from the setup page.
    var testBtn = event.target.closest('[data-send-test-heartbeat]');
    if (testBtn) {
      var key = testBtn.getAttribute('data-send-test-heartbeat');
      var status = document.getElementById('test-heartbeat-status');
      if (status) status.textContent = 'Sending…';
      var payload = {
        entity: 'hello.py', type: 'file', category: 'coding',
        project: 'kittytime-test', language: 'Python',
        time: Math.floor(Date.now() / 1000), is_write: true, lines: 1, lineno: 1
      };
      fetch('/api/hackatime/v1/users/current/heartbeats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
        body: JSON.stringify(payload)
      }).then(function (res) {
        return res.json().then(function (data) { return { ok: res.ok, status: res.status, data: data }; });
      }).then(function (result) {
        if (status) {
          status.textContent = result.ok
            ? 'Heartbeat received. Check your dashboard.'
            : 'Failed (' + result.status + '): ' + (result.data && result.data.error ? result.data.error : 'unknown error');
        }
      }).catch(function (err) {
        if (status) status.textContent = 'Network error: ' + err.message;
      });
      return;
    }

    // Mobile sidebar navigation.
    var navToggle = event.target.closest('[data-nav-toggle]');
    if (navToggle) {
      var sidebar = document.querySelector('[data-nav-target="nav"]');
      var overlay = document.querySelector('[data-nav-close]');
      if (sidebar) {
        var open = !sidebar.classList.contains('open');
        sidebar.classList.toggle('open', open);
        if (overlay) overlay.classList.toggle('open', open);
        navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        document.body.classList.toggle('nav-open', open);
      }
      return;
    }
    var navClose = event.target.closest('[data-nav-close]');
    if (navClose) {
      var sidebar2 = document.querySelector('[data-nav-target="nav"]');
      if (sidebar2) sidebar2.classList.remove('open');
      navClose.classList.remove('open');
      var btn2 = document.querySelector('[data-nav-toggle]');
      if (btn2) btn2.setAttribute('aria-expanded', 'false');
      document.body.classList.remove('nav-open');
      return;
    }
    if (event.target.closest('.app-sidebar .nav-item')) {
      var sidebar3 = document.querySelector('[data-nav-target="nav"]');
      var overlay3 = document.querySelector('[data-nav-close]');
      if (sidebar3) sidebar3.classList.remove('open');
      if (overlay3) overlay3.classList.remove('open');
    }

    // Currently hacking panel toggle.
    var hackingToggle = event.target.closest('[data-hacking-toggle]');
    if (hackingToggle) {
      var panel = hackingToggle.closest('.currently-hacking-panel');
      var list = panel && panel.querySelector('.currently-hacking-list');
      if (list) {
        var show = list.hidden;
        list.hidden = !show;
        hackingToggle.setAttribute('aria-expanded', show ? 'true' : 'false');
      }
      return;
    }

    // Setup OS tabs.
    var osTab = event.target.closest('[data-os-tab]');
    if (osTab) {
      var os = osTab.getAttribute('data-os-tab');
      document.querySelectorAll('[data-os-tab]').forEach(function (t) {
        t.classList.toggle('active', t === osTab);
      });
      document.querySelectorAll('[data-os-panel]').forEach(function (panelEl) {
        panelEl.hidden = panelEl.getAttribute('data-os-panel') !== os;
      });
    }
  });

  // Auto-submit dashboard filters on change.
  document.addEventListener('change', function (event) {
    var select = event.target.closest('select[data-autosubmit]');
    if (select) {
      var form = select.closest('form');
      if (form) form.submit();
    }
  });

  // Leaderboard search filter.
  var search = document.getElementById('leaderboard-search');
  if (search) {
    var rows = Array.prototype.slice.call(document.querySelectorAll('#leaderboard-list .lb-row'));
    var noMatches = document.getElementById('leaderboard-no-matches');
    var listEl = document.getElementById('leaderboard-list');
    var applySearch = function () {
      var q = search.value.trim().toLowerCase();
      var visible = 0;
      rows.forEach(function (row) {
        var match = !q || (row.getAttribute('data-search') || '').indexOf(q) !== -1;
        row.classList.toggle('hidden', !match);
        if (match) visible += 1;
      });
      if (noMatches) noMatches.hidden = !(q && visible === 0 && rows.length > 0);
      if (listEl) listEl.hidden = q && visible === 0 && rows.length > 0;
    };
    search.addEventListener('input', applySearch);
  }

  // Prevent double-submits on auth forms and show pending state.
  document.querySelectorAll('form[action="/signin"], form[action="/register"]').forEach(function (form) {
    form.addEventListener('submit', function () {
      var btn = form.querySelector('button[type="submit"]');
      if (!btn || btn.disabled) return;
      btn.dataset.originalText = btn.textContent;
      btn.disabled = true;
      btn.textContent = form.getAttribute('action') === '/signin' ? 'Signing in…' : 'Creating account…';
    });
  });
  window.addEventListener('pageshow', function () {
    document.querySelectorAll('form[action="/signin"] button[disabled], form[action="/register"] button[disabled]').forEach(function (btn) {
      btn.disabled = false;
      if (btn.dataset.originalText) btn.textContent = btn.dataset.originalText;
    });
  });

  // Confirm dialogs for destructive forms.
  document.addEventListener('submit', function (event) {
    var form = event.target.closest('form[data-confirm]');
    if (!form) return;
    var message = form.getAttribute('data-confirm');
    if (message && !window.confirm(message)) event.preventDefault();
  });

  // Live-refresh "currently hacking" counts every 60s when tab visible.
  if (document.querySelector('[data-live-hacking]')) {
    var refresh = function () {
      if (document.hidden) return;
      fetch('/api/v1/currently_hacking').then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
        if (!data) return;
        document.querySelectorAll('[data-live-hacking]').forEach(function (el) { el.textContent = data.count; });
      }).catch(function () {});
    };
    setInterval(refresh, 60000);
  }
})();
