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
/** The guest's first main-frame navigation, as Electron 44 emits it (a details object first). */
function nav(g, url) { g.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false }, url, false, true); }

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
  nav(g, src);
  return { r, g, m };
}

if (hasApi) {
  /* ---- 1. a marked Disney+ player is guarded at attach, before any dom-ready ---- */
  {
    const w = world();
    const { g, m } = attach(w, 42, 'disney', 'https://www.disneyplus.com/play/abc');
    check(w.ipc('watch-player:alive', { wcId: 42 }).adopted === true && g.listenerCount('will-navigate') === 1 && typeof g.openHandler === 'function',
      'did-attach: a marked Disney+ player is guarded before its first dom-ready');
    check(!('lumenplayer' in m.webPreferences) && !/lumenplayer/.test(String(m.params.webpreferences || '')), 'the marker is stripped before the guest attaches', m);
    // the guard works on the first load: a cross-site redirect becomes a page sheet, an app link is stopped
    let prevented = false;
    g.emit('will-redirect', { preventDefault() { prevented = true; } }, 'https://away.example/x', false, true);
    check(prevented && w.views.length === 1, 'the first load: a redirect to another site is held in the layer (page sheet)', { prevented, views: w.views.length });
    const r = g.openHandler({ url: 'disneyplus://open', disposition: 'foreground-tab' });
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
    nav(g, 'https://www.disneyplus.com/');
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
    nav(g, 'https://www.disneyplus.com/');
    check(g.eventNames().length === 0 && g.openHandler === null && w.logs.length === 0 && JSON.stringify(wp) === '{"contextIsolation":true}',
      'an unmarked <webview> (a tab) is untouched: no guard, no log, its prefs as they were', { events: g.eventNames(), logs: w.logs, wp });
  }

  /* ---- 5. order: four tiles at once, then a tab, each matched to its own attach ---- */
  {
    const w = world();
    const srcs = [['youtube', 'https://www.youtube.com/watch?v=a'], ['disney', 'https://www.disneyplus.com/play/b'], ['hulu', 'https://www.hulu.com/watch/c'], ['espn', 'https://www.espn.com/watch/d']];
    for (const [svc, src] of srcs) { const m = marked(svc); m.params.src = src; w.pm.willAttach(m.webPreferences, m.params); }
    w.pm.willAttach({}, { src: 'https://example.com/' });
    const gs = [60, 61, 62, 63].map((id) => w.guest(id)), tab = w.guest(64);
    // attached and started out of order: each is matched by its own first address, not by order
    [gs[2], tab, gs[0], gs[3], gs[1]].forEach((g) => w.pm.didAttach(g));
    nav(gs[3], srcs[3][1]); nav(tab, 'https://example.com/'); nav(gs[1], srcs[1][1]); nav(gs[0], srcs[0][1]); nav(gs[2], srcs[2][1]);
    check(gs.every((g) => g.listenerCount('will-navigate') === 1) && tab.listenerCount('will-navigate') === 0, 'four tiles and a tab out of order: each guest matched to its own attach', gs.map((g) => g.listenerCount('will-navigate')));
    const held = gs.map((g) => w.ipc('watch-player:alive', { wcId: g.id }).service);
    check(held.join(',') === 'youtube,disney,hulu,espn', 'four tiles: the chrome can read which service main guards each as (alive.service)', held);
    const other = w.ipcFrom('watch-player:alive', { wcId: gs[1].id });
    check(!other.r && /not the chrome/.test(other.err || ''), 'alive (and its service) answers the chrome only: any other sender gets nothing', other);
    check(w.ipc('watch-player:alive', { wcId: 99 }).service === '', 'alive: a guest main does not guard has no service');
    const svcs = gs.map((g) => { const r = w.ipc('watch-player:adopt', { wcId: g.id }); return r && r.again; });
    check(svcs.every(Boolean), 'four tiles: each already guarded when the chrome asks at dom-ready', svcs);
    // the tab started while tiles were still waiting: it matched none of them, which is said (loud on purpose)
    check(w.logs.length === 1 && /matched no marked player/.test(w.logs[0]) && /example\.com/.test(w.logs[0]),
      'four tiles and a tab: only the tab is said (its first address matched no marked player)', w.logs);
  }

  /* ---- 7. entries are one-shot, expire, and only a guest attached after them may claim them ---- */
  {
    const w = world();
    const early = w.guest(80);
    w.pm.didAttach(early);                       // a guest (a tab) attached BEFORE the player's will-attach
    const m = marked('disney'); m.params.src = 'https://www.disneyplus.com/play/z';
    w.pm.willAttach(m.webPreferences, m.params);
    nav(early, 'https://www.disneyplus.com/play/z');
    check(early.listenerCount('will-navigate') === 0, 'a guest attached before the marked attach never claims it, even at the same address');
    const g = w.guest(81);
    w.pm.didAttach(g);
    nav(g, 'https://www.disneyplus.com/play/z');
    check(g.listenerCount('will-navigate') === 1, 'the guest attached after it claims it');
    const g2 = w.guest(82);
    w.pm.didAttach(g2);
    nav(g2, 'https://www.disneyplus.com/play/z');
    check(g2.listenerCount('will-navigate') === 0, 'an entry is claimed once: a second guest at the same address is not guarded by it');
    nav(g, 'https://www.disneyplus.com/other');
    check(g.listenerCount('did-start-navigation') === 0, 'only the first main-frame navigation is looked at (the listener is gone)');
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
    nav(g, 'https://www.hulu.com/watch/q');
    check(g.listenerCount('will-navigate') === 0, 'an expired entry matches nothing later');
  }
  {
    const w = world();
    const m = marked('prime'); m.params.src = 'https://www.primevideo.com/detail/1';
    w.pm.willAttach(m.webPreferences, m.params);
    const g = w.guest(84);
    w.pm.didAttach(g);
    nav(g, 'https://www.primevideo.com/detail/2');
    check(g.listenerCount('will-navigate') === 0, 'a first address that is no marked player\'s: not guarded at attach');
    check(w.logs.filter((l) => /matched no marked player/.test(l) && /www\.primevideo\.com/.test(l) && !/detail/.test(l)).length === 1, 'the mismatch is said in one log line, host only', w.logs);
  }
  {
    const w = world();
    const m = marked('espn'); m.params.src = 'https://www.espn.com/watch/x';
    w.pm.willAttach(m.webPreferences, m.params);
    w.chrome.emit('destroyed');
    const g = w.guest(85);
    w.pm.didAttach(g);
    nav(g, 'https://www.espn.com/watch/x');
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
