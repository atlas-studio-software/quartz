// tests/drm-watch-scope-test.js - the DRM page watcher wraps EME only on the known streaming sites
// (drm-sites.js watchesUrl: SITES + WATCH_ONLY), and learns them with no message to main. Plain node:
// drm-preload.js runs in a vm with a stand-in electron module and a stand-in page whose EME functions are plain
// functions we can compare by identity; its process.argv carries what main.js gives every guest
// (drm-main.js preloadArg, webPreferences.additionalArguments).
//   - the preload never calls ipcRenderer.sendSync: the site list is there at creation, not asked for per frame;
//   - on a page that is not a streaming site (auth.openai.com, chatgpt.com, youtube.com, a shop page on
//     amazon.com) navigator.requestMediaKeySystemAccess, MediaKeys.prototype.createSession and
//     MediaKeySession.prototype.update stay the page's own functions, and no 'encrypted' listener is added;
//   - on a listed site (netflix.com, amazon.com/gp/video, tv.youtube.com, ESPN, disneyplus.com) they are wrapped
//     and a refused Widevine request still reaches main as 'drm:eme' (the bar keeps working there);
//   - a frame on another host inside a listed page is watched (its top frame is listed), same origin or not;
//   - the preload's matcher is drm-sites.js watchesByRules, line for line, and main hands over watchRules();
//   - no list in argv: nothing is wrapped, and the top frame tells main why (Settings says it).
//   node tests/drm-watch-scope-test.js     -> "drm-watch-scope: N passed, M failed"
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const S = require(path.join(ROOT, 'drm-sites.js'));
const DrmMain = require(path.join(ROOT, 'drm-main.js'));
// LF only: a Windows checkout may have CRLF line ends, and the matcher check below reads lines.
const PRELOAD = fs.readFileSync(path.join(ROOT, 'drm-preload.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  got ' + JSON.stringify(got) + ' want ' + JSON.stringify(want)));
}

// ---- main's side: the real module on a stand-in ipcMain -----------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drm-watch-scope-'));
const CHROME = { id: 1, getURL: () => 'file:///index.html' };
const GUEST = { id: 7, getURL: () => '' };
function makeMain(extraOpts) {
  const on = {}, handle = {};
  const ipc = { on: (c, f) => { on[c] = f; }, handle: (c, f) => { handle[c] = f; } };
  const reg = [];
  const m = DrmMain.create(Object.assign({
    app: { getPath: () => tmp },
    ipcMain: ipc,
    session: { defaultSession: { registerPreloadScript: (o) => { reg.push(o); return 'id'; } } },
    isChromeSender: (e) => e.sender === CHROME,
    send: () => {},
    env: {},
    exists: () => false,
  }, extraOpts || {}));
  return { m, on, reg };
}
const main = makeMain();
// What main.js puts in every guest's webPreferences.additionalArguments (nothing, on sources without it).
const ARG = typeof main.m.preloadArg === 'function' ? main.m.preloadArg() : null;

// ---- the page's side: drm-preload.js in a vm --------------------------------------------------
let syncCalls = 0;
// topHref: the top frame's address; crossOrigin: this frame may not read it (only its origin, ancestorOrigins).
function runPreload(href, topHref, opt) {
  const o = opt || {};
  const sentToMain = [];
  const listeners = [];
  function requestMediaKeySystemAccess(ks) { return Promise.reject(Object.assign(new Error('no'), { name: 'NotSupportedError' })); }
  function createSession() { return { addEventListener() {} }; }
  function update() { return Promise.resolve(); }
  const Navigator = function Navigator() {};
  Object.defineProperty(Navigator.prototype, 'requestMediaKeySystemAccess', { value: requestMediaKeySystemAccess, writable: true, enumerable: true, configurable: true });
  const MediaKeys = function MediaKeys() {};
  Object.defineProperty(MediaKeys.prototype, 'createSession', { value: createSession, writable: true, enumerable: true, configurable: true });
  const MediaKeySession = function MediaKeySession() {};
  Object.defineProperty(MediaKeySession.prototype, 'update', { value: update, writable: true, enumerable: true, configurable: true });
  const sub = !!topHref && topHref !== href;
  const ancestors = sub ? [new URL(topHref).origin] : [];
  const win = {
    Navigator, MediaKeys, MediaKeySession, Promise, setTimeout, clearTimeout, WeakMap, Proxy, Reflect, Object, String, URL,
    addEventListener: (type) => listeners.push(type),
    location: { href, protocol: new URL(href).protocol, ancestorOrigins: ancestors },
    process: { argv: ['quartz.exe', '--type=renderer'].concat(o.noArg || !ARG ? [] : [ARG]) },
  };
  win.window = win;
  if (!sub) win.top = win;
  else if (o.crossOrigin) win.top = { get location() { throw new Error('SecurityError: cross-origin'); } };
  else win.top = { location: { href: topHref } };
  // A sync question per frame is what this test is against. On sources that still ask, answer it the way their
  // main did (the frame's own address and its top frame's), so the verdicts below can still be compared.
  const event = { sender: GUEST, senderFrame: { url: href, top: { url: topHref || href } } };
  const electron = {
    ipcRenderer: {
      send: (c, p) => sentToMain.push([c, p]),
      sendSync: (c, arg) => {
        syncCalls++;
        const ev = Object.assign({}, event);
        if (typeof main.on[c] !== 'function') return undefined;
        main.on[c](ev, arg);
        return ev.returnValue;
      },
    },
    contextBridge: {
      executeInMainWorld: ({ func, args }) => vm.runInContext('(' + func.toString() + ')', ctx).apply(null, args),
    },
  };
  const ctx = vm.createContext(Object.assign(win, {
    require: (n) => { if (n === 'electron') return electron; throw new Error('no ' + n); },
  }));
  vm.runInContext(PRELOAD, ctx, { filename: 'drm-preload.js' });
  const own = {
    request: Navigator.prototype.requestMediaKeySystemAccess === requestMediaKeySystemAccess,
    createSession: MediaKeys.prototype.createSession === createSession,
    update: MediaKeySession.prototype.update === update,
  };
  return { own, listeners, sentToMain, call: () => new Navigator().requestMediaKeySystemAccess('com.widevine.alpha', []).catch(() => 0) };
}

const ALL_OWN = { request: true, createSession: true, update: true };
const ALL_WRAPPED = { request: false, createSession: false, update: false };

(async () => {
  // Main hands the list over at creation.
  eq('main: a preload argument carrying the watch list', typeof ARG === 'string' && ARG.indexOf('--quartz-drm-watch=') === 0, true);
  let decoded = null;
  try { decoded = JSON.parse(decodeURIComponent(String(ARG).slice('--quartz-drm-watch='.length))); } catch (e) { decoded = String(e.message); }
  eq('main: the argument is drm-sites.js watchRules(), as JSON', decoded, typeof S.watchRules === 'function' ? S.watchRules() : 'no watchRules');
  eq('main: the argument is one argv entry (no spaces or quotes)', typeof ARG === 'string' && !/[\s"']/.test(ARG), true);
  eq('main: no sync question to answer per frame', typeof main.on['drm:watch-here'], 'undefined');

  // Not streaming sites: the browser's own functions, no listener, nothing said to main.
  for (const url of ['https://auth.openai.com/log-in', 'https://chatgpt.com/', 'https://www.youtube.com/watch?v=x', 'https://www.amazon.com/dp/B000', 'https://example.org/']) {
    const p = runPreload(url);
    eq('not a streaming site, EME is the page\'s own: ' + url, p.own, ALL_OWN);
    eq('not a streaming site, no encrypted listener: ' + url, p.listeners.indexOf('encrypted'), -1);
    await p.call();
    await new Promise((r) => setTimeout(r, 5));
    eq('not a streaming site, nothing reported to main: ' + url, p.sentToMain.length, 0);
  }

  // Listed streaming sites: wrapped, and a refused Widevine request still reaches main.
  for (const url of ['https://www.netflix.com/watch/1', 'https://www.amazon.com/gp/video/detail/x', 'https://tv.youtube.com/', 'https://www.espn.com/watch/player', 'https://www.disneyplus.com/play/x']) {
    const p = runPreload(url);
    eq('streaming site, EME watched: ' + url, p.own, ALL_WRAPPED);
    eq('streaming site, encrypted listener on: ' + url, p.listeners.indexOf('encrypted') !== -1, true);
    await p.call();
    await new Promise((r) => setTimeout(r, 5));
    eq('streaming site, the refusal reaches main (the bar still works): ' + url, p.sentToMain.filter((x) => x[0] === 'drm:eme').map((x) => [x[1].kind, x[1].keySystem, x[1].granted]),
      [['request', 'com.widevine.alpha', false]]);
  }

  // Frames inside other frames.
  eq('a frame inside a listed page is watched', runPreload('https://cdn.example.net/player', 'https://www.hulu.com/watch/1').own, ALL_WRAPPED);
  eq('a cross-origin frame inside a listed page is watched (by the top origin)', runPreload('https://cdn.example.net/player', 'https://www.hulu.com/watch/1', { crossOrigin: true }).own, ALL_WRAPPED);
  eq('a listed frame inside an unlisted page is watched', runPreload('https://www.netflix.com/embed', 'https://example.org/').own, ALL_WRAPPED);
  // The one judgement that changed: a cross-origin frame sees only its top frame's ORIGIN, so the Prime Video path
  // rule (amazon.<tld>/gp/video) can't be applied to the top; such a frame is watched only by its own address.
  eq('a cross-origin frame inside amazon.com/gp/video is not watched (top origin only)', runPreload('https://cdn.example.net/player', 'https://www.amazon.com/gp/video/detail/x', { crossOrigin: true }).own, ALL_OWN);
  eq('a same-origin frame inside amazon.com/gp/video is watched (full top address)', runPreload('https://www.amazon.com/gp/video/frame', 'https://www.amazon.com/gp/video/detail/x').own, ALL_WRAPPED);
  eq('an unlisted frame inside an unlisted page is not', runPreload('https://cdn.example.net/player', 'https://example.org/', { crossOrigin: true }).own, ALL_OWN);

  // The sync question is gone.
  eq('the preload asked main nothing synchronously, in any frame above', syncCalls, 0);

  // No list: nothing wrapped, and the top frame says why.
  const bare = runPreload('https://www.netflix.com/watch/1', null, { noArg: true });
  eq('no list in argv: nothing wrapped, even on a listed site', bare.own, ALL_OWN);
  eq('no list in argv: the top frame tells main why', bare.sentToMain.filter((x) => x[0] === 'drm:hook').map((x) => x[1]), [{ ok: false, result: 'no site list' }]);

  // The one list, and the preload's copy of its matcher.
  eq('watchesUrl: auth.openai.com no', S.watchesUrl('https://auth.openai.com/log-in'), false);
  eq('watchesUrl: every SITES service yes', S.SITES.map((s) => S.watchesUrl('https://' + (s.exact ? s.exact[0] : 'www.' + s.hosts[0]) + '/')), S.SITES.map(() => true));
  eq('watchesUrl: ESPN (watch only) yes, and no bar by address', [S.watchesUrl('https://www.espn.com/'), S.siteForUrl('https://www.espn.com/')], [true, null]);
  eq('watchesUrl: a look-alike host no', S.watchesUrl('https://netflix.com.example.org/'), false);
  eq('watchesUrl: not http(s) no', [S.watchesUrl('file:///C:/x.html'), S.watchesUrl('about:blank'), S.watchesUrl(''), S.watchesUrl(null)], [false, false, false, false]);
  eq('watchesUrl: test rows only when passed', [S.watchesUrl('http://127.0.0.2:5/'), S.watchesUrl('http://127.0.0.2:5/', [], [{ id: 't', exact: ['127.0.0.2'] }])], [false, true]);
  eq('watchesUrl agrees with the address list (siteForUrl) on every service host', S.SITES.every((s) => (s.hosts || []).concat(s.exact || []).every((h) => S.watchesUrl('https://' + h + '/x') === !!S.siteForUrl('https://' + h + '/x'))), true);
  const fnLines = (text) => text.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
  const m = /\nfunction watchesByRules\(rules, urls\) \{\n[\s\S]*?\n\}\n/.exec(PRELOAD);
  eq('drm-preload.js carries drm-sites.js watchesByRules line for line',
    m && typeof S.watchesByRules === 'function' ? JSON.stringify(fnLines(m[0])) === JSON.stringify(fnLines(S.watchesByRules.toString())) : false, true);
  const withTest = makeMain({ extraSites: [{ id: 'test', name: 'Test Stream', exact: ['localhost'] }], extraWatch: [{ id: 'testwatch', name: 'Test Watch', exact: ['127.0.0.2'] }] });
  const tRules = typeof withTest.m.preloadArg === 'function' ? JSON.parse(decodeURIComponent(withTest.m.preloadArg().slice('--quartz-drm-watch='.length))) : null;
  eq('main: a test profile\'s extra hosts ride in the argument', !!tRules && tRules.exact.indexOf('localhost') !== -1 && tRules.exact.indexOf('127.0.0.2') !== -1, true);

  const withIpc = makeMain();
  withIpc.m.start();
  eq('main: the preload is registered as before', withIpc.reg.map((o) => [o.type, path.basename(o.filePath)]), [['frame', 'drm-preload.js']]);
  eq('main: Settings names the scope', /on the known streaming sites only/.test(withIpc.m.state().detection), true);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('drm-watch-scope: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('HARNESS ERROR ' + (e && e.stack || e)); console.log('drm-watch-scope: ' + pass + ' passed, ' + (fail + 1) + ' failed'); process.exit(1); });
