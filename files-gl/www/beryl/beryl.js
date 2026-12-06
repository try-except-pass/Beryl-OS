/* Beryl: hides GL.iNet UI features that don't work on the Raspberry Pi.
 * Reads /beryl/features.json and turns it into "display: none" rules, so hidden
 * items stay hidden when Vue re-renders. Also redirects away from hidden views
 * and puts a GitHub link where GL's support button was (the fixed header items
 * are hidden by beryl.css). ES5, no dependencies. A failure here must never
 * break GL's UI, so everything is wrapped in try/catch. */
(function () {
  'use strict';
  try {
    var CACHE_KEY = 'beryl-features'; // last features.json, applied before the fetch returns
    var HIDE = '{display:none!important}';
    var NAME = /^[\w-]+$/;
    var NO_RETURN = { login: 1, welcome: 1, process: 1 }; // never redirect back to these
    var features = null;            // parsed features.json
    var hiddenGroups = [];          // top-level menu categories with nothing available in them
    var lastAllowed = 'internet';   // where to go instead of a hidden view
    var toastTimer = null;
    var routerHooked = false;
    var GITHUB_MARK =
      '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 ' +
      '2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94' +
      '-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07' +
      '-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 ' +
      '1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 ' +
      '3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 ' +
      '16 8c0-4.42-3.58-8-8-8z"/></svg>';

    // ---- helpers ----------------------------------------------------------

    function isHidden(view) {
      var v = features && features.views;
      return !!(v && Object.prototype.hasOwnProperty.call(v, view) && v[view] === 'na');
    }

    // "#/view?x=1" -> "view" (first path segment, query stripped)
    function viewFromPath(p) {
      return String(p || '').replace(/^#?\/?/, '').split('?')[0].split('/')[0];
    }

    function showToast(text) {
      try {
        var t = document.getElementById('beryl-toast');
        if (!t) {
          t = document.createElement('div');
          t.id = 'beryl-toast';
          document.body.appendChild(t);
        }
        t.textContent = text;
        // Force a reflow so the fade-in restarts on repeated messages.
        void t.offsetWidth;
        t.classList.add('beryl-show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { t.classList.remove('beryl-show'); }, 2500);
      } catch (e) { /* ignore */ }
    }

    function viewMessage(view) {
      var note = features && features.notes && features.notes[view];
      return 'Not available on Raspberry Pi' + (note ? ': ' + note : '');
    }

    // ---- hiding -----------------------------------------------------------

    function buildCss() {
      var css = [], view, i, c, prefix;
      if (!features) { return ''; }
      for (view in features.views) {
        if (isHidden(view) && NAME.test(view)) {
          // Menu entries only (not category headers, which can share a name: "cloud").
          css.push('li.el-menu-item[data-testid^="navbar."][data-testid$=".' + view + '.button"]' + HIDE);
        }
      }
      for (i = 0; i < hiddenGroups.length; i++) {
        css.push('li.el-submenu[data-testid="navbar.' + hiddenGroups[i] + '.button"]' + HIDE);
      }
      var cards = features.cards || [];
      for (i = 0; i < cards.length; i++) {
        c = cards[i];
        if (!c || !c.sel || /[{}]/.test(c.sel)) { continue; }
        // "view": only on that page. Such an entry must hold a single selector (no comma list).
        prefix = c.view && NAME.test(c.view) ? 'html[data-beryl-view="' + c.view + '"] ' : '';
        // One rule per entry, so a selector the browser doesn't know only loses itself.
        css.push(prefix + c.sel + HIDE);
      }
      return css.join('\n');
    }

    function writeStyle() {
      var style = document.getElementById('beryl-hide');
      if (!style) {
        style = document.createElement('style');
        style.id = 'beryl-hide';
        document.head.appendChild(style);
      }
      var css = buildCss();
      if (style.textContent !== css) { style.textContent = css; }
    }

    // A category is hidden when it has entries and none of them is available.
    function findGroups() {
      var groups = document.querySelectorAll('li.el-submenu[data-testid^="navbar."]');
      if (!groups.length) { return; } // menu not rendered: keep what we know
      var result = [], i, j, parent, kids, parts, allHidden;
      for (i = 0; i < groups.length; i++) {
        parent = groups[i].getAttribute('data-testid').split('.')[1];
        if (!NAME.test(parent)) { continue; }
        kids = groups[i].querySelectorAll('li.el-menu-item[data-testid^="navbar.' + parent + '."]');
        if (!kids.length) { continue; }
        allHidden = true;
        for (j = 0; j < kids.length; j++) {
          parts = kids[j].getAttribute('data-testid').split('.');
          if (!isHidden(parts[parts.length - 2])) { allHidden = false; break; }
        }
        if (allHidden) { result.push(parent); }
      }
      hiddenGroups = result;
    }

    // Current view on <html>, for the cards that apply to one page only.
    function noteView() {
      var view = viewFromPath(location.hash);
      if (document.documentElement.getAttribute('data-beryl-view') !== view) {
        document.documentElement.setAttribute('data-beryl-view', view);
      }
      if (view && !isHidden(view) && !NO_RETURN[view]) { lastAllowed = view; }
    }

    // ---- GitHub link ------------------------------------------------------

    function githubUrl() {
      var u = features && features.githubUrl;
      return typeof u === 'string' && /^https?:\/\//i.test(u) ? u : '';
    }

    function githubClick(e) {
      if (githubUrl()) { return; }
      e.preventDefault();
      showToast('The GitHub link is not set yet');
    }

    // Without an href the placeholder gets no click from the keyboard on its own.
    function githubKey(e) {
      if (e.key === 'Enter' && !githubUrl()) { githubClick(e); }
    }

    // Sits just before GL's .switch block, where the support button was. GL hides
    // .switch on phones, so the link is outside it and shows at every width.
    function ensureGithub() {
      var right = document.querySelector('.hd-wrapper .hd-right');
      var sw = right && right.querySelector('.switch');
      if (!sw || sw.parentNode !== right) { return; }
      var a = right.querySelector('.beryl-gh');
      if (!a) {
        a = document.createElement('a');
        a.className = 'btn-icon beryl-gh';
        a.setAttribute('data-testid', 'beryl.github');
        a.innerHTML = GITHUB_MARK;
        a.addEventListener('click', githubClick);
        a.addEventListener('keydown', githubKey);
        right.insertBefore(a, sw);
      }
      var url = githubUrl();
      if (a.getAttribute('data-url') === url) { return; }
      a.setAttribute('data-url', url);
      if (url) {
        a.setAttribute('href', url);
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
        a.removeAttribute('role');
        a.removeAttribute('tabindex');
        a.setAttribute('title', 'Project page on GitHub');
      } else {
        a.removeAttribute('href');
        a.removeAttribute('target');
        a.removeAttribute('rel');
        a.setAttribute('role', 'link');
        a.setAttribute('tabindex', '0');
        a.setAttribute('title', 'Project page on GitHub (link not set yet)');
      }
      a.setAttribute('aria-label', a.getAttribute('title'));
    }

    // ---- disclaimer on System > Overview -----------------------------------

    var DISCLAIMER = 'Disclaimer. This image and all its content are provided free of charge, for personal use only, ' +
      'and are not intended for paid distribution. Some support links in this admin panel lead to the GL.iNet website, ' +
      'whose documentation is comprehensive and applicable to this tool. All rights to that content remain with GL.iNet.';

    function ensureDisclaimer() {
      var wrap = document.querySelector('.overview-wrapper');
      if (!wrap || wrap.querySelector('.beryl-disclaimer')) { return; }
      var d = document.createElement('div');
      d.className = 'beryl-disclaimer';
      d.setAttribute('data-testid', 'beryl.disclaimer');
      d.textContent = DISCLAIMER;
      wrap.appendChild(d);
    }

    // ---- router clock -----------------------------------------------------
    // The Pi has no clock battery: after a boot it shows the time it was switched off at, until NTP works (which needs
    // the internet). Tailscale refuses to talk to its server while the clock is wrong ("certificate is not yet valid"),
    // so the browser's time is applied after login (only ever forwards) and from the Time page's button.

    var CLOCK_SLACK = 120;   // seconds the router may be behind the browser before the browser's time is applied
    var CLOCK_WARN = 300;    // difference at which the Tailscale note turns into a warning
    var clockOffset = null;  // browser time minus router time, in seconds (null = not read yet)
    var clockSid = '', clockDone = false, clockBusy = false, clockTried = 0, clockLast = 0;

    function sessionId() {
      var m = /(?:^|;\s*)Admin-Token=([^;]*)/.exec(document.cookie);
      return m ? decodeURIComponent(m[1]) : '';
    }

    function nowSec() { return Math.round(Date.now() / 1000); }

    function rpcCall(sid, object, method, params) {
      return fetch('/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [sid, object, method, params || {}] })
      }).then(function (r) { return r.json(); }).then(function (j) {
        if (!j || j.error || !j.result || j.result.err_code) { throw new Error('rpc'); }
        return j.result;
      });
    }

    // Reads the router's clock. Applies the browser's time when the router is behind it (or when force is set).
    // Resolves true when the clock was set. GL's own call is used, so GL's "time is synced" state follows.
    function syncClock(force) {
      var sid = sessionId();
      if (!sid || !window.fetch || clockBusy) { return Promise.resolve(false); }
      clockBusy = true;
      return rpcCall(sid, 'system', 'get_timezone_config').then(function (cfg) {
        var diff = nowSec() - Number(cfg.timestamp);
        if (!isFinite(diff)) { throw new Error('time'); }
        clockOffset = diff;
        if (!force && diff <= CLOCK_SLACK) { return false; }
        return rpcCall(sid, 'system', 'set_timezone_config',
          { zonename: cfg.zonename, timezone: cfg.timezone, localtime: nowSec() }).then(function () {
          clockOffset = 0;
          return true;
        });
      }).then(function (changed) {
        clockBusy = false;
        clockDone = true;
        return changed;
      }, function () {
        clockBusy = false;
        return false;
      });
    }

    // Once per login (a new session id starts again), at most 3 tries, 8 s apart.
    function ensureClock() {
      var sid = sessionId();
      if (!sid || clockBusy) { return; }
      if (sid !== clockSid) { clockSid = sid; clockDone = false; clockTried = 0; }
      if (clockDone || clockTried >= 3 || Date.now() - clockLast < 8000) { return; }
      clockLast = Date.now();
      clockTried++;
      syncClock(false).then(function (changed) {
        if (changed) { showToast('Router clock set from your browser'); }
      });
    }

    function readClock() {
      var sid = sessionId();
      if (!sid || !window.fetch) { return; }
      rpcCall(sid, 'system', 'get_timezone_config').then(function (cfg) {
        var diff = nowSec() - Number(cfg.timestamp);
        if (isFinite(diff)) { clockOffset = diff; ensureClockNote(); }
      }, function () { /* ignore */ });
    }

    // Tailscale page: a note about the clock; amber, with a button, when the clock is off.
    function ensureClockNote() {
      var wrap = document.querySelector('.tailscale-wrapper');
      if (!wrap) { return; }
      var note = wrap.querySelector('.beryl-clock-note');
      if (!note) {
        note = document.createElement('div');
        note.setAttribute('data-testid', 'beryl.clocknote');
        var title = wrap.firstElementChild;
        wrap.insertBefore(note, title ? title.nextSibling : null);
        readClock();
      }
      var bad = clockOffset !== null && Math.abs(clockOffset) > CLOCK_WARN;
      var state = bad ? 'bad' : 'ok';
      if (note.getAttribute('data-state') === state) { return; }
      note.setAttribute('data-state', state);
      note.className = 'beryl-clock-note' + (bad ? ' beryl-clock-bad' : '');
      if (!bad) {
        note.textContent = 'Tailscale needs the correct time to create its login link. The router takes the time from ' +
          'your browser when you log in; you can also set it under System > Time.';
        return;
      }
      note.textContent = "The router's clock is wrong, so Tailscale can't create a login link yet. ";
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Sync with browser';
      b.addEventListener('click', function () {
        syncClock(true).then(function (ok) {
          showToast(ok ? 'Router clock set from your browser' : 'Could not set the clock');
          ensureClockNote();
        });
      });
      note.appendChild(b);
    }

    // ---- VPN light on the Internet diagram ---------------------------------
    // GL lights the VPN item only for WireGuard and OpenVPN clients. Tailscale is GL's "tailscale" service in the
    // store, status 1 when connected (the same value its own page uses). While it is up, <html> gets a class and
    // beryl.css colors the VPN item like GL's active items.
    function tailscaleUp() {
      var app = document.querySelector('#app');
      var store = app && app.__vue__ && app.__vue__.$store;
      var list = store && store.state && store.state.systemStatus && store.state.systemStatus.service;
      if (!list) { return false; }
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].name === 'tailscale') { return list[i].status === 1; }
      }
      return false;
    }

    function ensureTailscaleVpn() {
      var on = tailscaleUp();
      var root = document.documentElement;
      if (root.classList.contains('beryl-ts-on') !== on) {
        if (on) { root.classList.add('beryl-ts-on'); } else { root.classList.remove('beryl-ts-on'); }
      }
    }

    // ---- Waveshare HAT option (Internet page) -------------------------------
    // Stored by rpc/beryl in uci beryl.hat.enabled; /usr/sbin/hat-usb-watch acts on it at boot. While it is on, <html>
    // has the class beryl-hat and beryl.css shows the HAT picture instead of the bare Pi. /beryl-state.json is public,
    // so the login and first-visit pages get the right picture too; the last value is kept to avoid a flash.

    var HAT_KEY = 'beryl-hat';
    var HAT_LABEL = "I'm using the Waveshare ETH/USB HUB HAT (B)";
    var HAT_TEXT = [
      "When this is on, the router checks at boot that the HAT's Ethernet port is found. If it isn't, the status LED " +
        'blinks 3 times in a row. That means the HAT is not connected: switch the router off at the power, wait a few ' +
        'seconds, and switch it on again.'
    ];
    var hatBusy = false;

    function setHat(on) {
      var root = document.documentElement;
      if (root.classList.contains('beryl-hat') !== on) {
        if (on) { root.classList.add('beryl-hat'); } else { root.classList.remove('beryl-hat'); }
      }
      try { localStorage.setItem(HAT_KEY, on ? '1' : '0'); } catch (e) { /* ignore */ }
      var sw = document.querySelector('.beryl-hat-card .beryl-switch');
      if (sw) { sw.setAttribute('aria-checked', on ? 'true' : 'false'); }
    }

    function loadHatState() {
      try { if (localStorage.getItem(HAT_KEY) === '1') { setHat(true); } } catch (e) { /* ignore */ }
      if (!window.fetch) { return; }
      fetch('/beryl-state.json', { cache: 'no-cache' })
        .then(function (r) { if (!r.ok) { throw new Error(r.status); } return r.json(); })
        .then(function (j) { if (j && typeof j.hat === 'boolean') { setHat(j.hat); } })
        .catch(function () { /* keep the last value */ });
    }

    function ensureHatCard() {
      var visual = document.querySelector('.internet-wrapper > .router-visual-wrapper');
      if (!visual || visual.parentNode.querySelector('.beryl-hat-card')) { return; }
      var card = document.createElement('div');
      card.className = 'beryl-hat-card';
      card.setAttribute('data-testid', 'beryl.hatcard');
      var head = document.createElement('div');
      head.className = 'beryl-hat-head';
      head.textContent = 'Hardware';
      var body = document.createElement('div');
      body.className = 'beryl-hat-body';
      var row = document.createElement('label');
      row.className = 'beryl-hat-row';
      var text = document.createElement('span');
      text.textContent = HAT_LABEL;
      var sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'beryl-switch';
      sw.setAttribute('role', 'switch');
      sw.setAttribute('data-testid', 'beryl.hatswitch');
      sw.setAttribute('aria-checked', document.documentElement.classList.contains('beryl-hat') ? 'true' : 'false');
      sw.addEventListener('click', function () {
        var sid = sessionId();
        if (hatBusy || !sid) { return; }
        var want = sw.getAttribute('aria-checked') !== 'true';
        hatBusy = true;
        sw.disabled = true;
        rpcCall(sid, 'beryl', 'set_hat', { enabled: want }).then(function () {
          setHat(want);
          showToast(want ? 'HAT checks at boot are on' : 'HAT checks at boot are off');
        }, function () {
          showToast('Could not save the setting');
        }).then(function () {
          hatBusy = false;
          sw.disabled = false;
        });
      });
      row.appendChild(text);
      row.appendChild(sw);
      body.appendChild(row);
      for (var i = 0; i < HAT_TEXT.length; i++) {
        var p = document.createElement('p');
        p.textContent = HAT_TEXT[i];
        body.appendChild(p);
      }
      card.appendChild(head);
      card.appendChild(body);
      visual.parentNode.insertBefore(card, visual.nextSibling);
      // The saved value wins over the public file (same thing, unless someone changed it in another browser)
      var sid = sessionId();
      if (sid) {
        rpcCall(sid, 'beryl', 'get_hat').then(function (r) { setHat(!!r.enabled); }, function () { /* ignore */ });
      }
    }

    // ---- route guard ------------------------------------------------------

    function checkHash() {
      try {
        var view = viewFromPath(location.hash);
        if (view && isHidden(view)) {
          showToast(viewMessage(view));
          location.replace(location.pathname + location.search + '#/' + lastAllowed);
          return;
        }
        noteView();
      } catch (e) { /* ignore */ }
    }

    // In-app navigation doesn't fire "hashchange", so ask vue-router too.
    function hookRouter() {
      if (routerHooked) { return; }
      try {
        var app = document.querySelector('#app');
        var router = app && app.__vue__ && app.__vue__.$router;
        if (!router || typeof router.beforeEach !== 'function') { return; }
        router.beforeEach(function (to, from, next) {
          try {
            var v = viewFromPath(to.path);
            var bad = isHidden(v) ? v : (to.name && isHidden(to.name) ? to.name : null);
            if (bad) {
              showToast(viewMessage(bad));
              var here = viewFromPath(from && from.path);
              // Staying put is only right when there is a page to stay on.
              if (here && !NO_RETURN[here]) { return next(false); }
              return next({ path: '/' + lastAllowed, replace: true });
            }
          } catch (e) { /* fall through */ }
          next();
        });
        routerHooked = true;
      } catch (e) { /* ignore */ }
    }

    // ---- start ------------------------------------------------------------

    // Each step on its own, so one failing doesn't stop the others.
    function apply() {
      try { hookRouter(); } catch (e) { /* ignore */ }
      try { noteView(); } catch (e) { /* ignore */ }
      try { findGroups(); writeStyle(); } catch (e) { /* ignore */ }
      try { ensureGithub(); } catch (e) { /* ignore */ }
      try { ensureDisclaimer(); } catch (e) { /* ignore */ }
      try { ensureClock(); } catch (e) { /* ignore */ }
      try { ensureClockNote(); } catch (e) { /* ignore */ }
      try { ensureTailscaleVpn(); } catch (e) { /* ignore */ }
      try { ensureHatCard(); } catch (e) { /* ignore */ }
    }

    function use(data) {
      if (!data || typeof data !== 'object') { return; }
      features = data;
      checkHash();
      apply();
    }

    window.addEventListener('hashchange', checkHash);
    try { loadHatState(); } catch (e) { /* ignore */ }

    try {
      use(JSON.parse(localStorage.getItem(CACHE_KEY)));
    } catch (e) { /* no cache or storage blocked */ }

    // The menu and header are rendered after login, so keep watching the DOM. apply() runs
    // straight from the observer, i.e. before the browser paints, so nothing flashes. It only
    // touches the DOM when something is missing, so it can't keep triggering itself.
    if (window.MutationObserver) {
      new MutationObserver(apply).observe(document.body, { childList: true, subtree: true });
    }

    if (window.fetch) {
      fetch('/beryl/features.json', { cache: 'no-cache' })
        .then(function (r) { if (!r.ok) { throw new Error(r.status); } return r.json(); })
        .then(function (data) {
          use(data);
          try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch (e) { /* ignore */ }
        })
        .catch(function () { /* do nothing, never break the app */ });
    }
  } catch (e) { /* never break GL's UI */ }
})();
