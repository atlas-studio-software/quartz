// tests/drm-watch-scope-test.js - the DRM page watcher wraps EME only on the known streaming sites
// (drm-sites.js watchesUrl: SITES + WATCH_ONLY). Plain node: drm-preload.js runs in a vm with a stand-in
// electron module whose sendSync goes to the real drm-main.js handler, and a stand-in page whose EME
// functions are plain functions we can compare by identity.
//   - on a page that is not a streaming site (auth.openai.com, chatgpt.com, youtube.com, a shop page on
//     amazon.com) navigator.requestMediaKeySystemAccess, MediaKeys.prototype.createSession and
//     MediaKeySession.prototype.update stay the page's own functions, and no 'encrypted' listener is added;
//   - on a listed site (netflix.com, amazon.com/gp/video, tv.youtube.com, ESPN) they are wrapped and a refused
//     Widevine request still reaches main as 'drm:eme' (the bar keeps working there);
//   - a frame on another host inside a listed page is watched (its top frame is listed);
//   - main always answers the sync question (false for the chrome, false when anything throws), and never
//     registers the preload when it has no IPC to answer with.
//   node tests/drm-watch-scope-test.js     -> "drm-watch-scope: N passed, M failed"
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const S = require(path.join(ROOT, 'drm-sites.js'));
const DrmMain = require(path.join(ROOT, 'drm-main.js'));
const PRELOAD = fs.readFileSync(path.join(ROOT, 'drm-preload.js'), 'utf8');

let pass = 0, fail = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  got ' + JSON.stringify(got) + ' want ' + JSON.stringify(want)));
}

// ---- main's side: the real handler on a stand-in ipcMain ---------------------------------------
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

// ---- the page's side: drm-preload.js in a vm --------------------------------------------------
function runPreload(href, topHref) {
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
  const win = {
    Navigator, MediaKeys, MediaKeySession, Promise, setTimeout, clearTimeout, WeakMap, Proxy, Reflect, Object, String,
    addEventListener: (type) => listeners.push(type),
  };
  win.window = win; win.top = win;
  const event = { sender: GUEST, senderFrame: { url: href, top: { url: topHref || href } } };
  const electron = {
    ipcRenderer: {
      send: (c, p) => sentToMain.push([c, p]),
      sendSync: (c, arg) => {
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
    location: new URL(href),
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

  // A player frame on another host inside a listed page.
  eq('a frame inside a listed page is watched', runPreload('https://cdn.example.net/player', 'https://www.hulu.com/watch/1').own, ALL_WRAPPED);
  eq('a listed frame inside an unlisted page is watched', runPreload('https://www.netflix.com/embed', 'https://example.org/').own, ALL_WRAPPED);

  // The one list.
  eq('watchesUrl: auth.openai.com no', S.watchesUrl('https://auth.openai.com/log-in'), false);
  eq('watchesUrl: every SITES service yes', S.SITES.map((s) => S.watchesUrl('https://' + (s.exact ? s.exact[0] : 'www.' + s.hosts[0]) + '/')), S.SITES.map(() => true));
  eq('watchesUrl: ESPN (watch only) yes, and no bar by address', [S.watchesUrl('https://www.espn.com/'), S.siteForUrl('https://www.espn.com/')], [true, null]);
  eq('watchesUrl: a look-alike host no', S.watchesUrl('https://netflix.com.example.org/'), false);
  eq('watchesUrl: not http(s) no', [S.watchesUrl('file:///C:/x.html'), S.watchesUrl('about:blank'), S.watchesUrl(''), S.watchesUrl(null)], [false, false, false, false]);
  eq('watchesUrl: test rows only when passed', [S.watchesUrl('http://127.0.0.2:5/'), S.watchesUrl('http://127.0.0.2:5/', [], [{ id: 't', exact: ['127.0.0.2'] }])], [false, true]);

  // main always answers.
  const ask = (ev, arg) => { main.on['drm:watch-here'](ev, arg); return ev.returnValue; };
  eq('main: the chrome is never watched', ask({ sender: CHROME, senderFrame: { url: 'https://www.netflix.com/' } }, 'https://www.netflix.com/'), false);
  const throwing = { sender: GUEST };
  Object.defineProperty(throwing, 'senderFrame', { get() { throw new Error('gone'); } });
  eq('main: answers false when the frame is gone', ask(throwing, 'https://example.org/'), false);
  eq('main: a bad argument is no', ask({ sender: GUEST, senderFrame: null }, { href: 'https://www.netflix.com/' }), false);
  const noIpc = makeMain({ ipcMain: null });
  noIpc.m.start();
  eq('main: no IPC, no preload, and Settings says why', [noIpc.reg.length, /no way to ask which sites to watch/.test(noIpc.m.state().detection)], [0, true]);
  const withIpc = makeMain();
  withIpc.m.start();
  eq('main: the preload is registered as before', withIpc.reg.map((o) => [o.type, path.basename(o.filePath)]), [['frame', 'drm-preload.js']]);
  eq('main: Settings names the scope', /on the known streaming sites only/.test(withIpc.m.state().detection), true);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('drm-watch-scope: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('HARNESS ERROR ' + (e && e.stack || e)); console.log('drm-watch-scope: ' + pass + ' passed, ' + (fail + 1) + ' failed'); process.exit(1); });
