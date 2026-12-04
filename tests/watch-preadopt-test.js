// tests/watch-preadopt-test.js -- Lumen's player is guarded from its first request (fix B: main-side pre-adopt).
// No Electron, no network: watch-player-main.js with fake guests, plus the wiring in main.js and watch-player.js.
//
// Main's guard (pages of the service stay, other sites open as a sheet, app links are stopped, popups become
// sheets) existed for a player only once the chrome adopted it at its first dom-ready, so the whole first load ran
// unguarded. On Electron 44 the chrome cannot ask earlier (a <webview>'s getWebContentsId throws before dom-ready),
// so main does it: the chrome marks a player <webview> with webpreferences="lumenplayer=<service>"; main reads and
// strips the marker in will-attach-webview and guards the guest at did-attach-webview, before its first request.
// The rules (the CEO's, 2026-12-02):
//   - pre-adopt only RESTRICTS: the guest gets exactly adopt()'s guard, nothing more;
//   - only an explicit list of real playback services is pre-adopted (never TMDB or any guide), and only when the
//     <webview>'s first address belongs to that service; anything else: not pre-adopted, one log line, and the
//     guest is left to today's rules;
//   - the marker never reaches the guest; an unknown or misspelled key or value is ignored and logged;
//   - a <webview> with no marker (a normal tab) is untouched;
//   - tests may map 127.0.0.1/localhost:<port> to a listed service through ONE env var, only with --test-profile.
// One summary line: "watch-preadopt: N passed, M failed".
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const ROOT = path.join(__dirname, '..');
const PM = require(path.join(ROOT, 'watch-player-main'));

let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) { pass++; return; }
  fail++;
  console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 300) : ''));
}

function fakeContents(id, extra) {
  const c = new EventEmitter();
  Object.assign(c, {
    id, destroyed: false, url: '', loads: [], openHandler: null,
    isDestroyed() { return this.destroyed; },
    getType() { return 'webview'; },
    getURL() { return this.url; },
    loadURL(u) { this.loads.push(u); this.url = u; return Promise.resolve(); },
    setWindowOpenHandler(fn) { this.openHandler = fn; },
    close() { this.destroyed = true; this.emit('destroyed'); },
    session: { tag: 'the-player-session' },
  }, extra || {});
  return c;
}

function world(testOpts) {
  const logs = [], sent = [], handlers = {}, views = [], guests = {};
  const chrome = new EventEmitter();
  chrome.tag = 'chrome';
  // as watch-leaks-harness.js's window: a page sheet is a child view of its contentView
  const win = { on() {}, isDestroyed: () => false, webContents: chrome,
    contentView: { kids: [], addChildView(v) { this.kids.push(v); }, removeChildView(v) { this.kids = this.kids.filter((k) => k !== v); } } };
  // the pending entries' expiry runs on these: nothing fires unless a test says so
  const timers = { due: [], set(fn, ms) { const t = { fn, ms, live: true }; this.due.push(t); return t; }, clear(t) { if (t) t.live = false; },
    fire() { const d = this.due.splice(0); d.forEach((t) => { if (t.live) t.fn(); }); } };
  let wcSeq = 500;
  class FakeView {
    constructor(o) { this.opts = o; this.webContents = (o && o.webContents) || fakeContents(++wcSeq); views.push(this); }
    setBackgroundColor() {} setBounds() {} setVisible() {}
  }
  const pm = PM.create({
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'watch-preadopt-')),
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    webContents: { fromId: (id) => guests[id] || null },
    WebContentsView: FakeView,
    send: (ch, p) => sent.push([ch, p]),
    getWindow: () => win,
    isChromeSender: (event) => !(event && event.notChrome),
    log: (l) => logs.push(l),
    drmArg: () => '--quartz-drm-sites=test',
    timers,
    test: testOpts || {},
  });
  pm.registerIpc();
  const guest = (id) => { const g = fakeContents(id, { hostWebContents: win.webContents }); guests[id] = g; return g; };
  const ipc = (ch, p) => handlers[ch]({}, p || {});
  // the same ask from anything but the chrome (a guest page, a sheet): what it gets back, or the error
  const ipcFrom = (ch, p) => { try { return { r: handlers[ch]({ notChrome: true }, p || {}) }; } catch (e) { return { err: String((e && e.message) || e) }; } };
  return { pm, logs, sent, views, guest, ipc, ipcFrom, timers, chrome };
}
/*
 * What Electron 44 shows main of a new <webview> guest (the cloud e2e's trace, 2026-12-04): at did-attach-webview the
 * guest is already loading with no URL yet, and did-start-navigation is never emitted for that first navigation. So
 * these fakes emit none: the first thing main hears is the first page committing (did-navigate), after any server
 * redirect (did-redirect-navigation, main frame).
 */
/** The guest's first page commits (did-navigate is main-frame only: event, url, httpResponseCode, httpStatusText). */
function commit(g, url) { g.emit('did-navigate', {}, url, 200, 'OK'); }
/** A server redirect of the guest's main frame, as Electron 44 emits it (a details object first). */
function redirect(g, url) { g.emit('did-redirect-navigation', { url, isMainFrame: true, isSameDocument: false }, url, false, true); }

const hasApi = typeof PM.create === 'function' && (() => {
  const w = world();
  return typeof w.pm.willAttach === 'function' && typeof w.pm.didAttach === 'function';
})();
check(hasApi, 'watch-player-main.js offers willAttach(webPreferences, params) and didAttach(contents)');
check(Array.isArray(PM.PREADOPT_SERVICES), 'watch-player-main.js exports PREADOPT_SERVICES, an explicit list', PM.PREADOPT_SERVICES);
check(Array.isArray(PM.PREADOPT_SERVICES) && ['youtube', 'disney', 'hulu', 'prime', 'espn'].every((s) => PM.PREADOPT_SERVICES.indexOf(s) >= 0) && PM.PREADOPT_SERVICES.indexOf('tmdb') === -1 && PM.PREADOPT_SERVICES.length === 5,
  'the list is the five playback services, never TMDB', PM.PREADOPT_SERVICES);
const pmSrc = fs.readFileSync(path.join(ROOT, 'watch-player-main.js'), 'utf8');
check(/PREADOPT_SERVICES\s*=\s*Object\.freeze\(\[\s*'youtube',\s*'disney',\s*'hulu',\s*'prime',\s*'espn'\s*\]\)/.test(pmSrc),
  'the list is written out in code, not derived from the hosts table');

const marked = (svc) => ({ webPreferences: { lumenplayer: svc }, params: { src: '', webpreferences: 'lumenplayer=' + svc } });
function attach(w, id, svc, src, extra) {
  const m = marked(svc);
  m.params.src = src;
  if (extra) Object.assign(m, extra(m));
  const r = w.pm.willAttach(m.webPreferences, m.params);
  const g = w.guest(id);
  w.pm.didAttach(g);
  commit(g, src);
  return { r, g, m };
}

if (hasApi) {
  /* ---- 1. a marked Disney+ player is guarded at attach, before any dom-ready ---- */
  {
    const w = world();
    const m = marked('disney'); m.params.src = 'https://www.disneyplus.com/play/abc';
    w.pm.willAttach(m.webPreferences, m.params);
    const g = w.guest(42);
    w.pm.didAttach(g);
    // nothing has been emitted on the guest yet: main pairs it with the marked attach just before its own did-attach
    check(w.ipc('watch-player:alive', { wcId: 42 }).adopted === true && g.listenerCount('will-navigate') === 1 && typeof g.openHandler === 'function',
      'did-attach: a marked Disney+ player is guarded at did-attach itself, before any navigation event');
    check(g.listenerCount('did-start-navigation') === 0, 'the guard does not wait for did-start-navigation (Electron 44 never emits it for the first load)');
    check(!('lumenplayer' in m.webPreferences) && !/lumenplayer/.test(String(m.params.webpreferences || '')), 'the marker is stripped before the guest attaches', m);
    commit(g, 'https://www.disneyplus.com/play/abc');
    check(w.ipc('watch-player:alive', { wcId: 42 }).service === 'disney' && w.logs.length === 0, 'its first page is the marked address: kept as Disney+, nothing said', w.logs);
    check(g.listenerCount('did-navigate') === 0 && g.listenerCount('did-redirect-navigation') === 0, 'only the first page is checked (both listeners go with it)');
    // the guard works on the first load: a cross-site redirect becomes a page sheet, an app link is stopped
    let prevented = false;
    g.emit('will-redirect', { preventDefault() { prevented = true; } }, 'https://away.example/x', false, true);
    check(prevented && w.views.length === 1, 'the first load: a redirect to another site is held in the layer (page sheet)', { prevented, views: w.views.length });
    // no guard means no open handler: a FAIL line, never a crash (a red run must still count every check)
    const r = typeof g.openHandler === 'function' ? g.openHandler({ url: 'disneyplus://open', disposition: 'foreground-tab' }) : null;
    check(r && r.action === 'deny' && w.sent.every((x) => x[0] !== 'open-url'), 'the first load: an app link is stopped, never a tab', r);
    // G2: the first-load page sheet has today's sheet prefs
    const wp = w.views[0] && w.views[0].opts && w.views[0].opts.webPreferences;
    check(wp && wp.sandbox === true && wp.contextIsolation === true && wp.nodeIntegration === false && wp.webviewTag === false && wp.devTools === false &&
      Array.isArray(wp.additionalArguments) && wp.additionalArguments[0] === '--quartz-drm-sites=test' && wp.session === g.session,
      'the first-load page sheet has today\'s prefs (sandbox, isolation, no node, no webviewTag, no devTools, DRM arg, the player\'s session)', wp);
    // the chrome's own adopt at dom-ready finds it guarded: again, no second set of listeners
    const again = w.ipc('watch-player:adopt', { wcId: 42, service: 'disney', origin: 'https://www.disneyplus.com' });
    check(again.ok === true && again.again === true && g.listenerCount('will-navigate') === 1, 'the dom-ready adopt after a pre-adopt is "again", the guard is not doubled', again);
  }

  /* ---- 2. pre-adopt restricts only: exactly adopt()'s guard ---- */
  {
    const a = world(), b = world();
    const { g: pre } = attach(a, 42, 'youtube', 'https://www.youtube.com/watch?v=x');
    const late = b.guest(42);
    b.ipc('watch-player:adopt', { wcId: 42, service: 'youtube', origin: 'https://www.youtube.com' });
    const names = (c) => c.eventNames().map(String).sort().map((n) => n + ':' + c.listenerCount(n)).join(',');
    check(names(pre) === names(late) && typeof pre.openHandler === typeof late.openHandler, 'pre-adopt wires exactly what adopt() wires, nothing more', { pre: names(pre), late: names(late) });
    const keys = (c) => Object.keys(c).filter((k) => !/^_/.test(k)).sort().join(',');
    check(keys(pre) === keys(late), 'pre-adopt sets nothing else on the guest', { pre: keys(pre), late: keys(late) });
  }

  /* ---- 3. what is never pre-adopted ---- */
  {
    const w = world();
    const { r, g } = attach(w, 43, 'tmdb', 'https://www.themoviedb.org/movie/1/watch');
    check(!(r && r.ok) && w.ipc('watch-player:alive', { wcId: 43 }).adopted === false && g.listenerCount('will-navigate') === 0,
      'TMDB (the guide) is not pre-adopted: it keeps its dom-ready adopt', r);
    check(w.logs.filter((l) => /TMDB|tmdb/.test(l) && /not guarded at attach|not pre-adopted/i.test(l)).length === 1, 'TMDB: one log line', w.logs);
  }
  {
    const w = world();
    const { g } = attach(w, 44, 'netflix', 'https://www.netflix.com/watch/1');
    check(g.listenerCount('will-navigate') === 0 && w.ipc('watch-player:alive', { wcId: 44 }).adopted === false, 'an unknown service is not pre-adopted');
    check(w.logs.filter((l) => /not guarded at attach|not pre-adopted/i.test(l)).length === 1, 'an unknown service: one log line', w.logs);
  }
  {
    const w = world();
    const { g } = attach(w, 45, 'disney', 'https://www.hulu.com/watch/1');
    check(g.listenerCount('will-navigate') === 0, 'a known service with another service\'s address is not pre-adopted');
    check(w.logs.filter((l) => /not guarded at attach|not pre-adopted/i.test(l)).length === 1, 'another service\'s address: one log line', w.logs);
  }
  {
    const w = world();
    const m = { webPreferences: { lumenplayr: 'disney' }, params: { src: 'https://www.disneyplus.com/', webpreferences: 'lumenplayr=disney' } };
    w.pm.willAttach(m.webPreferences, m.params);
    const g = w.guest(46);
    w.pm.didAttach(g);
    commit(g, 'https://www.disneyplus.com/');
    check(g.listenerCount('will-navigate') === 0, 'a misspelled marker key is ignored (not pre-adopted)');
    check(!('lumenplayr' in m.webPreferences) && w.logs.filter((l) => /lumenplayr/.test(l)).length === 1, 'a misspelled marker key is stripped and logged once', { wp: m.webPreferences, logs: w.logs });
  }

  /* ---- 4. controls: an unmarked <webview> (a normal tab) is untouched ---- */
  {
    const w = world();
    const wp = { contextIsolation: true }, params = { src: 'https://www.disneyplus.com/' };
    w.pm.willAttach(wp, params);
    const g = w.guest(47);
    w.pm.didAttach(g);
    commit(g, 'https://www.disneyplus.com/');
    check(g.eventNames().length === 0 && g.openHandler === null && w.logs.length === 0 && JSON.stringify(wp) === '{"contextIsolation":true}',
      'an unmarked <webview> (a tab) is untouched: no guard, no log, its prefs as they were', { events: g.eventNames(), logs: w.logs, wp });
  }

  /* ---- 5. order: each guest is paired with the one attach just before its own did-attach ---- */
  {
    // four tiles and a tab, each will-attach followed by its own did-attach (what the burst e2e must show)
    const w = world();
    const srcs = [['youtube', 'https://www.youtube.com/watch?v=a'], ['disney', 'https://www.disneyplus.com/play/b'], ['hulu', 'https://www.hulu.com/watch/c'], ['espn', 'https://www.espn.com/watch/d']];
    const gs = [];
    srcs.forEach(([svc, src], i) => {
      const m = marked(svc); m.params.src = src; w.pm.willAttach(m.webPreferences, m.params);
      const g = w.guest(60 + i); w.pm.didAttach(g); gs.push(g);
      if (i === 1) { w.pm.willAttach({}, { src: 'https://example.com/' }); const t = w.guest(64); w.pm.didAttach(t); gs.tab = t; }
    });
    const tab = gs.tab;
    check(gs.every((g) => g.listenerCount('will-navigate') === 1) && tab.listenerCount('will-navigate') === 0, 'four tiles and a tab, one to one: each tile guarded at its did-attach, the tab untouched', gs.map((g) => g.listenerCount('will-navigate')));
    const held = gs.map((g) => w.ipc('watch-player:alive', { wcId: g.id }).service);
    check(held.join(',') === 'youtube,disney,hulu,espn', 'four tiles: each guarded as its own service (alive.service)', held);
    // the pages commit in another order: each first page is its own marked address, nothing said
    [3, 0, 2, 1].forEach((i) => commit(gs[i], srcs[i][1])); commit(tab, 'https://example.com/');
    check(w.logs.length === 0 && gs.map((g) => w.ipc('watch-player:alive', { wcId: g.id }).service).join(',') === 'youtube,disney,hulu,espn', 'four tiles: every first page checks out, nothing said', w.logs);
    const other = w.ipcFrom('watch-player:alive', { wcId: gs[1].id });
    check(!other.r && /not the chrome/.test(other.err || ''), 'alive (and its service) answers the chrome only: any other sender gets nothing', other);
    check(w.ipc('watch-player:alive', { wcId: 99 }).service === '', 'alive: a guest main does not guard has no service');
    const svcs = gs.map((g) => { const r = w.ipc('watch-player:adopt', { wcId: g.id }); return r && r.again; });
    check(svcs.every(Boolean), 'four tiles: each already guarded when the chrome asks at dom-ready', svcs);
    w.timers.fire();
    check(w.logs.length === 0, 'four tiles: no entry is left to expire', w.logs);
  }
  {
    // two marked attaches before either guest's did-attach: the order says nothing, so neither is paired
    const w = world();
    const a = marked('youtube'); a.params.src = 'https://www.youtube.com/watch?v=a'; w.pm.willAttach(a.webPreferences, a.params);
    const b = marked('hulu'); b.params.src = 'https://www.hulu.com/watch/b'; w.pm.willAttach(b.webPreferences, b.params);
    const ga = w.guest(65), gb = w.guest(66);
    w.pm.didAttach(ga); w.pm.didAttach(gb);
    check(ga.listenerCount('will-navigate') === 0 && gb.listenerCount('will-navigate') === 0 && w.ipc('watch-player:alive', { wcId: 65 }).adopted === false,
      'two attaches before one did-attach (not one to one): neither guest is guarded at attach, never the wrong service');
    check(w.logs.filter((l) => /attach order/.test(l) && /not guarded at attach/.test(l)).length === 1, 'out of order: one line says so', w.logs);
    w.timers.fire();
    check(w.logs.filter((l) => /not guarded at attach/.test(l) && /10 s/.test(l)).length === 2, 'out of order: both entries expire, each said', w.logs);
    const r = w.ipc('watch-player:adopt', { wcId: 65, service: 'youtube', origin: 'https://www.youtube.com' });
    check(r.ok === true && !r.again && w.ipc('watch-player:alive', { wcId: 65 }).service === 'youtube', 'out of order: the chrome\'s dom-ready adopt guards it as before', r);
  }
  {
    // an unmarked attach (a tab) between a marked will-attach and its did-attach breaks the pairing too
    const w = world();
    const m = marked('disney'); m.params.src = 'https://www.disneyplus.com/play/q'; w.pm.willAttach(m.webPreferences, m.params);
    w.pm.willAttach({}, { src: 'https://example.com/' });
    const t = w.guest(67), g = w.guest(68);
    w.pm.didAttach(t); w.pm.didAttach(g);
    check(t.listenerCount('will-navigate') === 0 && g.listenerCount('will-navigate') === 0, 'a tab\'s attach in between: neither the tab nor the player is guarded at attach');
  }

  /* ---- 7. entries are one-shot, expire, and only a guest attached after them may claim them ---- */
  {
    const w = world();
    const early = w.guest(80);
    w.pm.didAttach(early);                       // a guest (a tab) attached BEFORE the player's will-attach
    const m = marked('disney'); m.params.src = 'https://www.disneyplus.com/play/z';
    w.pm.willAttach(m.webPreferences, m.params);
    commit(early, 'https://www.disneyplus.com/play/z');
    check(early.listenerCount('will-navigate') === 0, 'a guest attached before the marked attach never claims it, even at the same address');
    const g = w.guest(81);
    w.pm.didAttach(g);
    check(g.listenerCount('will-navigate') === 1, 'the guest attached right after it claims it');
    const g2 = w.guest(82);
    w.pm.didAttach(g2);
    check(g2.listenerCount('will-navigate') === 0, 'an entry is claimed once: the next guest is not guarded by it');
    commit(g, 'https://www.disneyplus.com/play/z');
    commit(g, 'https://www.disneyplus.com/other');
    check(w.logs.length === 0 && w.ipc('watch-player:alive', { wcId: 81 }).service === 'disney', 'only the first page is checked: a later page of the service says nothing', w.logs);
    w.timers.fire();
    check(w.logs.length === 0, 'a claimed entry never expires into a log line', w.logs);
  }
  {
    const w = world();
    const m = marked('hulu'); m.params.src = 'https://www.hulu.com/watch/q';
    w.pm.willAttach(m.webPreferences, m.params);
    check(w.timers.due.length === 1 && w.timers.due[0].ms === 10000, 'a marked attach waits 10 s for its guest', w.timers.due.map((t) => t.ms));
    w.timers.fire();
    const lines = w.logs.filter((l) => /not guarded at attach/.test(l) && /10 s/.test(l) && /www\.hulu\.com/.test(l));
    check(lines.length === 1 && !/\/watch\/q/.test(lines[0]), 'unclaimed after 10 s: one log line, host only', w.logs);
    const g = w.guest(83);
    w.pm.didAttach(g);
    check(g.listenerCount('will-navigate') === 0, 'an expired entry matches nothing later');
  }
  {
    // the first page is not the marked address: said loudly, and the guest falls back to the chrome's dom-ready adopt
    const w = world();
    const m = marked('prime'); m.params.src = 'https://www.primevideo.com/detail/1';
    w.pm.willAttach(m.webPreferences, m.params);
    const g = w.guest(84);
    w.pm.didAttach(g);
    commit(g, 'https://www.primevideo.com/detail/2');
    check(w.ipc('watch-player:alive', { wcId: 84 }).service === '', 'a first page that is not the marked address: main no longer holds it as Prime Video');
    check(w.logs.filter((l) => /not the marked address/.test(l) && /www\.primevideo\.com/.test(l) && !/detail/.test(l)).length === 1, 'the mismatch is said in one log line, host only', w.logs);
    const r = w.ipc('watch-player:adopt', { wcId: 84, service: 'prime', origin: 'https://www.primevideo.com' });
    check(r.ok === true && w.ipc('watch-player:alive', { wcId: 84 }).service === 'prime', 'the chrome\'s dom-ready adopt then sets the service it knows', r);
  }
  {
    // a tile paired with another tile's attach (Hulu's entry, a Disney+ page): never kept as Hulu
    const w = world();
    const m = marked('hulu'); m.params.src = 'https://www.hulu.com/watch/h';
    w.pm.willAttach(m.webPreferences, m.params);
    const g = w.guest(86);
    w.pm.didAttach(g);
    commit(g, 'https://www.disneyplus.com/play/d');
    check(w.ipc('watch-player:alive', { wcId: 86 }).service === '' && w.logs.filter((l) => /not the marked address/.test(l)).length === 1, 'another service\'s page under a Hulu entry: the Hulu hold is dropped and said', w.logs);
    const v0 = w.views.length;
    const disney = typeof g.openHandler === 'function' ? g.openHandler({ url: 'https://www.disneyplus.com/browse', disposition: 'foreground-tab' }) : null;
    check(disney && disney.action === 'deny' && w.views.length === v0 + 1 && g.loads.length === 0,
      'until the chrome asks, the guard only restricts (no service, no origin: a new-tab link is a page sheet, not loaded in place)', { r: disney, views: w.views.length - v0, loads: g.loads });
    w.ipc('watch-player:adopt', { wcId: 86, service: 'disney', origin: 'https://www.disneyplus.com' });
    check(w.ipc('watch-player:alive', { wcId: 86 }).service === 'disney', 'the chrome\'s dom-ready adopt then holds it as Disney+');
  }
  {
    // a server redirect on the same service: Electron 44 shows the hops after the first, so every hop is the service's
    const w = world();
    const m = marked('disney'); m.params.src = 'https://www.disneyplus.com/play/r';
    w.pm.willAttach(m.webPreferences, m.params);
    const g = w.guest(87);
    w.pm.didAttach(g);
    redirect(g, 'https://www.disneyplus.com/home');
    commit(g, 'https://www.disneyplus.com/home');
    check(w.logs.length === 0 && w.ipc('watch-player:alive', { wcId: 87 }).service === 'disney', 'a redirect that stays on Disney+: kept, nothing said', w.logs);
    const w2 = world();
    w2.pm.willAttach(marked('disney').webPreferences, Object.assign(marked('disney').params, { src: 'https://www.disneyplus.com/play/r' }));
    const g2 = w2.guest(88);
    w2.pm.didAttach(g2);
    redirect(g2, 'https://www.hulu.com/welcome');
    commit(g2, 'https://www.hulu.com/welcome');
    check(w2.ipc('watch-player:alive', { wcId: 88 }).service === '' && w2.logs.filter((l) => /not the marked address/.test(l)).length === 1, 'a redirect that ends on another service: the hold is dropped and said', w2.logs);
  }
  {
    const w = world();
    const m = marked('espn'); m.params.src = 'https://www.espn.com/watch/x';
    w.pm.willAttach(m.webPreferences, m.params);
    w.chrome.emit('destroyed');
    const g = w.guest(85);
    w.pm.didAttach(g);
    check(g.listenerCount('will-navigate') === 0 && w.timers.due.every((t) => !t.live), 'its window closed: the entry is dropped, its timer cleared');
  }

  /* ---- 6. the test host map: one env var, --test-profile only, listed services only ---- */
  {
    const w = world({ preadoptHosts: ['127.0.0.1:8123=disney', 'localhost:9000=tmdb', '127.0.0.1:8124=netflix', 'evil.example:80=disney', 'bad entry'] });
    const { g } = attach(w, 70, 'disney', 'http://127.0.0.1:8123/play/x');
    check(g.listenerCount('will-navigate') === 1, 'test map: a mapped 127.0.0.1:<port> counts as the listed service');
    const { g: g2 } = attach(w, 71, 'tmdb', 'http://localhost:9000/movie/1');
    check(g2.listenerCount('will-navigate') === 0, 'test map: a TMDB mapping is ignored');
    check(w.logs.filter((l) => /test map|test host/i.test(l) && /ignored/i.test(l)).length >= 4, 'test map: each bad entry (TMDB, unknown, not loopback, malformed) is ignored and logged', w.logs);
    const w2 = world();
    const { g: g3 } = attach(w2, 72, 'disney', 'http://127.0.0.1:8123/play/x');
    check(g3.listenerCount('will-navigate') === 0, 'no test map: a loopback address is never a service');
  }

  /* ---- 9. after the claim: the chrome is told, a failed first load is no verdict, the chrome's adopt wins ---- */
  {
    const w = world();
    const m = marked('youtube'); m.params.src = 'https://www.youtube.com/watch?v=k';
    w.pm.willAttach(m.webPreferences, m.params);
    w.pm.didAttach(w.guest(90));
    const told = w.sent.filter((x) => x[0] === 'watch-player:attached');
    check(told.length === 1 && told[0][1].wcId === 90 && told[0][1].url === 'https://www.youtube.com/watch?v=k',
      'a claim tells the chrome the guest id and its marked address (watch-player:attached)', told);
    const w2 = world();
    const a = marked('youtube'); a.params.src = 'https://www.youtube.com/watch?v=a'; w2.pm.willAttach(a.webPreferences, a.params);
    const b = marked('hulu'); b.params.src = 'https://www.hulu.com/watch/b'; w2.pm.willAttach(b.webPreferences, b.params);
    w2.pm.didAttach(w2.guest(91)); w2.pm.didAttach(w2.guest(92));
    w2.pm.willAttach({}, { src: 'https://example.com/' }); w2.pm.didAttach(w2.guest(93));
    check(w2.sent.filter((x) => x[0] === 'watch-player:attached').length === 0, 'no claim (out of order, a tab): the chrome is told nothing', w2.sent.map((x) => x[0]));
  }
  {
    // the marked address fails to load and the fallback (the embed) is the first page to commit: no verdict
    const w = world();
    const m = marked('youtube'); m.params.src = 'https://www.youtube.com/watch?v=failfailfai';
    w.pm.willAttach(m.webPreferences, m.params);
    const g = w.guest(94);
    w.pm.didAttach(g);
    g.emit('did-fail-load', {}, -324, 'ERR_EMPTY_RESPONSE', 'https://www.youtube.com/watch?v=failfailfai', true);
    commit(g, 'https://www.youtube.com/embed/failfailfai?autoplay=1');
    check(w.logs.length === 0 && w.ipc('watch-player:alive', { wcId: 94 }).service === 'youtube',
      'a failed first load ends the check with no verdict: the fallback page is no mismatch, the hold stays', w.logs);
    check(g.listenerCount('did-navigate') === 0 && g.listenerCount('did-redirect-navigation') === 0, 'the failed load takes the check\'s listeners with it');
    const w3 = world();
    const m3 = marked('youtube'); m3.params.src = 'https://www.youtube.com/watch?v=s';
    w3.pm.willAttach(m3.webPreferences, m3.params);
    const g3 = w3.guest(97);
    w3.pm.didAttach(g3);
    g3.emit('did-fail-load', {}, -324, 'ERR_EMPTY_RESPONSE', 'https://ads.example/frame', false);
    commit(g3, 'https://www.youtube.com/watch?v=other');
    check(w3.logs.filter((l) => /not the marked address/.test(l)).length === 1, 'a sub-frame failing is not the first load failing: the page is still checked', w3.logs);
  }
  {
    // the chrome has asked (its own adopt at dom-ready): a first-page mismatch after that never drops its service
    const w = world();
    const m = marked('youtube'); m.params.src = 'https://www.youtube.com/watch?v=c';
    w.pm.willAttach(m.webPreferences, m.params);
    const g = w.guest(95);
    w.pm.didAttach(g);
    w.ipc('watch-player:adopt', { wcId: 95, service: 'youtube', origin: 'https://www.youtube.com' });
    commit(g, 'https://www.youtube.com/watch?v=other');
    check(w.ipc('watch-player:alive', { wcId: 95 }).service === 'youtube' && w.logs.filter((l) => /not the marked address/.test(l)).length === 0,
      'after the chrome\'s own adopt its service wins: no drop, no mismatch line', w.logs);
  }
  {
    // the chrome found no single loading slot for the id it was told: main says so in one line, host only
    const w = world();
    const m = marked('disney'); m.params.src = 'https://www.disneyplus.com/play/m';
    w.pm.willAttach(m.webPreferences, m.params);
    w.pm.didAttach(w.guest(96));
    let r = null;
    try { r = w.ipc('watch-player:attached-miss', { wcId: 96, matches: 2 }); } catch (e) { r = { err: String((e && e.message) || e) }; }
    check(w.logs.filter((l) => /2 loading slots/.test(l) && /www\.disneyplus\.com/.test(l) && !/play\/m/.test(l)).length === 1,
      'the chrome\'s "no single slot" is one log line, host only', { r, logs: w.logs });
    const other = w.ipcFrom('watch-player:attached-miss', { wcId: 96, matches: 0 });
    check(!other.r && /not the chrome/.test(other.err || ''), 'only the chrome may report it', other);
  }
} else {
  check(false, 'the pre-adopt rules (no willAttach/didAttach to ask)');
}

/* ---- 8. the wiring ---- */
{
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const hook = (main.split("win.webContents.on('will-attach-webview'")[1] || '').split('\n  });\n')[0];
  const at = hook.search(/watchPlayer\.willAttach\(webPreferences, params\b/), del = hook.indexOf('delete params.webpreferences');
  check(at >= 0 && del >= 0 && at < del, 'main.js: will-attach-webview hands the marker to watchPlayer.willAttach before the attribute is dropped');
  check(/win\.webContents\.on\('did-attach-webview',[^\n]*\n[\s\S]{0,400}?watchPlayer\.didAttach\(/.test(main), 'main.js: did-attach-webview hands the guest to watchPlayer.didAttach');
  check(/if \(t && env\.QUARTZ_PLAYER_PREADOPT_HOSTS\)/.test(main), 'main.js: the test host map is read only with --test-profile (QUARTZ_PLAYER_PREADOPT_HOSTS)');
  const wp = fs.readFileSync(path.join(ROOT, 'watch-player.js'), 'utf8');
  const start = wp.indexOf('function attachView(s, url) {');
  const body = start >= 0 ? wp.slice(start, start + 2500) : '';
  const mark = body.indexOf("setAttribute('webpreferences', 'lumenplayer=' + "), src = body.indexOf("setAttribute('src'");
  check(mark >= 0 && (src === -1 || mark < src), 'watch-player.js: attachView marks the player <webview> before it gets its address');
}

console.log('watch-preadopt: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
