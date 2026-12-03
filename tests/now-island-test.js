// tests/now-island-test.js - the Home's Now playing island: its buttons say when they did not work, and its
// progress line follows the song (it is never left behind, and a stale or frozen host value never drags it back).
// Pure node, no Electron. The real code runs end to end:
//   - the page: newtab.js's Now playing section, in a vm on stand-in elements (clicks, a fake clock);
//   - the chrome: app.js's "now playing: the poll, the push and the controls" section, in a vm; its pushes into
//     the page are evaluated in the page's vm, exactly as executeJavaScript would;
//   - main: main.js's normaliseMediaCmd, nowRoute, bridgeJson and bridgeCall, sliced out and run against
//   - a host on a free 127.0.0.1 port: a fake one shaped like a host that refuses control and replays a frozen
//     positionMs, and Quartz's own host (autopause-compat.js createCompat, name 'quartz', fake helper).
// Groups:
//   A. buttons: one press = exactly one POST /control {"cmd":...}; a refusal ({ ok: false, reason }), or no host at
//      all, puts a short note on the island ("Can’t ..."), which goes by itself; ok: true shows none.
//   B. the line: a Home shown again after time away is within 1 s of the true position; a frozen host value, or a
//      small step back, never drags it back; a real seek back is followed; it stops at the song's length; a plain
//      2 s poll still pushes nothing (no redraw every poll).
// One summary line: "now-island: N passed, M failed". Env NOW_ROOT=<dir> runs another tree's sources.
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.NOW_ROOT ? path.resolve(process.env.NOW_ROOT) : path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
function check(cond, name, got) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}

const M = require(path.join(ROOT, 'music.js'));
const { createCompat } = require(path.join(ROOT, 'autopause-compat.js'));

/* ---- one clock for everything: the page, the chrome, the hosts ---------------------------------------------- */
function makeClock() {
  const c = { t: 100000, timers: [], seq: 0 };
  c.set = (fn, ms, every) => { const id = ++c.seq; c.timers.push({ id, at: c.t + Math.max(0, ms | 0), fn, every: every ? Math.max(1, ms | 0) : 0 }); return id; };
  c.clear = (id) => { c.timers = c.timers.filter((x) => x.id !== id); };
  c.advance = (ms) => {
    const end = c.t + ms;
    for (;;) {
      const due = c.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      c.t = Math.max(c.t, due.at);
      if (due.every) due.at += due.every; else c.clear(due.id);
      try { due.fn(); } catch (e) { console.log('timer threw: ' + e.message); }
    }
    c.t = end;
  };
  return c;
}

/* ---- the page ------------------------------------------------------------------------------------------------ */
function makePage(clock) {
  const src = read('newtab.js');
  const a = src.indexOf("const mediaModule = document.getElementById('mod-media');");
  const b = src.indexOf('/* The instrument strip');
  if (a < 0 || b < a) throw new Error('newtab.js: the Now playing section was not found');
  const body = src.slice(a, src.lastIndexOf('/* ----', b));
  const els = {};
  const el = (id) => els[id] || (els[id] = {
    id, textContent: '', hidden: true, disabled: false, attrs: {}, style: {}, listeners: {},
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; },
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
    click() { for (const fn of this.listeners.click || []) fn({}); },
  });
  const lines = [];
  const doc = { getElementById: el, hidden: false, listeners: {}, addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); } };
  const ctx = {
    window: { listeners: {}, addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); } },
    document: doc, performance: { now: () => clock.t },
    setInterval: (fn, ms) => clock.set(fn, ms, true), clearInterval: (id) => clock.clear(id),
    setTimeout: (fn, ms) => clock.set(fn, ms, false), clearTimeout: (id) => clock.clear(id),
    console: { log: (s) => lines.push(String(s)), warn() {}, error() {} }, Image: function () {},
    homePieceVisible: () => true,
    setText(e, t) { if (e && e.textContent !== t) e.textContent = t; },
  };
  vm.createContext(ctx);
  vm.runInContext(body, ctx, { filename: 'newtab.js (Now playing)' });
  vm.runInContext('wireMedia()', ctx);
  const media = () => vm.runInContext('window.__media()', ctx);
  return {
    ctx, els, lines, media,
    pos: () => { const m = media(); return Math.round(m.fraction * (ctx.__dur || 0)); },
    eval: (code) => vm.runInContext(code, ctx),
    setHidden(h) { doc.hidden = h; for (const fn of doc.listeners.visibilitychange || []) fn({}); },
  };
}

/* ---- main's bridge half, sliced out of main.js --------------------------------------------------------------- */
function fnSource(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('main.js: function ' + name + ' not found');
  const from = src.lastIndexOf('\n', start) + 1;
  let i = src.indexOf('{', start), depth = 0, q = '';
  for (; i < src.length; i++) {
    const ch = src[i];
    if (q) { if (ch === '\\') { i++; continue; } if (ch === q) q = ''; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { q = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(from, i + 1); }
  }
  throw new Error('main.js: function ' + name + ' never closes');
}
function makeMain(getPort) {
  const src = read('main.js');
  const code = ['normaliseMediaCmd', 'nowRoute', 'bridgeJson', 'bridgeMediaPort', 'bridgeCall'].map((n) => fnSource(src, n)).join('\n');
  const ctx = {
    http, Buffer, JSON, Promise, String, Number,
    MEDIA_CMDS: ['play', 'pause', 'toggle', 'next', 'prev'], MEDIA_TIMEOUT_MS: 1500,
    autoPause: { _bridge: { get port() { return getPort(); }, discover: async () => (getPort() == null ? null : { port: getPort() }), forget() {} } },
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx, { filename: 'main.js (media bridge)' });
  return {
    now: (artHash) => ctx.bridgeCall('GET', ctx.nowRoute(artHash), null),
    control: (cmd) => {
      const clean = ctx.normaliseMediaCmd(cmd);
      if (!clean) return Promise.resolve({ ok: false, reason: 'bad cmd' });
      return ctx.bridgeCall('POST', '/control', { cmd: clean });
    },
  };
}

/* ---- the chrome ---------------------------------------------------------------------------------------------- */
function makeChrome(clock, page, api) {
  const src = read('app.js');
  const a = src.indexOf('/* --- now playing: the poll, the push and the controls');
  const b = src.indexOf('/* Process icons for the new tab');
  if (a < 0 || b < a) throw new Error('app.js: the now playing section was not found');
  const decl = src.slice(src.indexOf('const MEDIA_POLL_MS'), src.indexOf('/** The music group, or null'));
  const body = src.slice(a, src.lastIndexOf('/* ----', b));
  const state = { focused: true, homeShown: true, pushes: [] };
  const tab = {
    url: 'quartz://newtab', memo: {},
    viewEl: { executeJavaScript(codeText) { state.pushes.push(codeText); try { return Promise.resolve(page.current.eval(codeText)); } catch (e) { return Promise.reject(e); } } },
  };
  const ctx = {
    window: {
      MusicPlayer: M, api: { media: api },
      setInterval: (fn, ms) => clock.set(fn, ms, true), clearInterval: (id) => clock.clear(id),
      setTimeout: (fn, ms) => clock.set(fn, ms, false), clearTimeout: (id) => clock.clear(id),
    },
    performance: { now: () => clock.t }, Date: Object.assign(function () {}, { now: () => clock.t }), console, JSON, Math, Number, String, Promise,
    musicFocused: () => state.focused, windowHasFocus: () => state.focused, activeIsNewTab: () => true,
    homeShown: () => state.homeShown, musicSettings: () => null, setMusicSettings: () => null,
    syncMusicPlayback() {}, pushMusicToTab() {}, getActiveTab: () => tab, isViewUsable: () => true, isNewTabUrl: () => true,
    pushUnchanged(t, key, text) { if (t.memo[key] === text) return true; t.memo[key] = text; return false; },
    pushFailed(t, key) { delete t.memo[key]; },
    mediaApi: () => api,
  };
  vm.createContext(ctx);
  vm.runInContext(decl + '\n' + body, ctx, { filename: 'app.js (now playing)' });
  return {
    ctx, state, tab,
    presence: () => vm.runInContext('syncIdlePresence()', ctx),
    line: (text) => ctx.handleMediaLine(tab, tab.viewEl, text),
    poll: () => vm.runInContext('pollMediaOnce()', ctx),
  };
}

/* ---- hosts ------------------------------------------------------------------------------------------------- */
// A song whose true position runs on the shared clock: pos(t) = base + (t - since) while playing.
function makeSong(clock, o) {
  const s = Object.assign({ title: 'Song', artist: 'Calvin Harris', album: '', durationMs: 200000, status: 'playing', base: 10000, canNext: true, canPrev: false }, o || {});
  s.since = clock.t;
  s.pos = () => Math.min(s.durationMs, s.status === 'playing' ? s.base + (clock.t - s.since) : s.base);
  s.seek = (ms) => { s.base = ms; s.since = clock.t; };
  return s;
}
function startFakeHost(clock, song, opts) {
  const o = Object.assign({ frozenAt: null, control: { ok: true } }, opts || {});
  const seen = { control: [], now: 0 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      let j = { ok: false, reason: 'not found' };
      if (url.pathname === '/now') {
        seen.now++;
        j = { ok: true, source: 'Spotify.exe', title: song.title, artist: song.artist, album: song.album, status: song.status,
          positionMs: o.frozenAt != null ? o.frozenAt : Math.round(song.pos()), durationMs: song.durationMs,
          canNext: song.canNext, canPrev: song.canPrev, art: null, artHash: '' };
      } else if (url.pathname === '/control' && req.method === 'POST') {
        let cmd = '';
        try { cmd = JSON.parse(body).cmd; } catch (e) { cmd = '?'; }
        seen.control.push(cmd);
        j = o.control.ok ? { ok: true, cmd, result: true } : Object.assign({ cmd }, o.control);
      }
      const text = JSON.stringify(j);
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
      res.end(text);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, seen, opts: o, close: () => new Promise((r) => server.close(r)) })));
}
function freePort() {
  return new Promise((resolve) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}
async function startQuartzHost(clock, song, controlAnswer) {
  const port = await freePort();
  const seen = { control: [] };
  const engine = {
    config: { httpHoldTtlMs: 0 },
    snapshot: () => ({ wePaused: false, holds: [], tracks: [], episodeRepauses: 0, suppressed: false, suppressedForMs: 0 }),
  };
  const host = createCompat({
    name: 'quartz', ports: [port], engine, log() {}, now: () => clock.t, changed() {},
    spotify: () => ({ found: true, state: song.status, aumid: 'Spotify.exe' }),
    media: () => ({ sessions: [{ aumid: 'Spotify.exe', title: song.title, artist: song.artist, album: song.album, status: song.status, playing: song.status === 'playing',
      timeline: { positionNowMs: song.pos(), positionMs: song.pos(), durationMs: song.durationMs }, can: { next: song.canNext, previous: song.canPrev, toggle: true } }] }),
    control: async (cmd) => { seen.control.push(cmd); return controlAnswer; },
  });
  const p = await host.start();
  return { port: p, seen, close: async () => host.stop('test') };
}

/* Real I/O (the host) settles in real time; the shared clock only moves when a test moves it. */
const settle = () => new Promise((r) => setTimeout(r, 60));
async function settleAll() { for (let i = 0; i < 4; i++) await settle(); }

/* One rig: a page, the chrome, main's bridge, a host. */
async function rig(kind, songOpts, hostOpts) {
  const clock = makeClock();
  const song = makeSong(clock, songOpts);
  const host = kind === 'quartz' ? await startQuartzHost(clock, song, (hostOpts && hostOpts.quartzControl) || { ok: true }) : await startFakeHost(clock, song, hostOpts);
  let port = host.port;
  const main = makeMain(() => port);
  const pageRef = { current: makePage(clock) };
  pageRef.current.ctx.__dur = song.durationMs;
  const chrome = makeChrome(clock, pageRef, main);
  return {
    clock, song, host, main, chrome,
    get page() { return pageRef.current; },
    newPage() { pageRef.current = makePage(clock); pageRef.current.ctx.__dur = song.durationMs; chrome.tab.memo = {}; return pageRef.current; },
    hostDown() { port = null; },
    close: () => host.close(),
  };
}
async function press(r, which) {
  const before = r.page.lines.length;
  r.page.els['media-' + which].click();
  const line = r.page.lines.slice(before).find((l) => l.indexOf('newtab:media ') === 0) || '';
  r.chrome.line(line);
  await settleAll();
  return line;
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

(async () => {
  /* ---- A. buttons ---------------------------------------------------------------------------------------- */
  for (const kind of ['fake', 'quartz']) {
    const label = kind === 'fake' ? 'a host that refuses control' : 'Quartz’s own host';
    const r = await rig(kind, {}, kind === 'fake' ? { control: { ok: false, reason: 'off' } } : { quartzControl: { ok: false, reason: 'no session' } });
    r.chrome.presence();
    await settleAll();
    const line = await press(r, 'next');
    check(line === 'newtab:media {"cmd":"next"}', 'A ' + label + ': pressing Next sends one newtab:media next line', line);
    const sent = r.host.seen.control;
    check(sent.length === 1 && sent[0] === 'next', 'A ' + label + ': exactly one POST /control {"cmd":"next"} reaches the host', sent);
    const m = r.page.media();
    check(typeof m.note === 'string' && /^Can’t /.test(m.note), 'A ' + label + ': the refusal puts a "Can’t ..." note on the island', m.note);
    check(!!m.note && m.artist === m.note, 'A ' + label + ': the note is shown on the island’s second line', { artist: m.artist, note: m.note });
    if (kind === 'fake') check(typeof m.note === 'string' && m.note.indexOf('off') !== 0 && m.note !== 'off', 'A the bare host token is not the note', m.note);
    r.clock.advance(6000);
    const later = r.page.media();
    check(later.note === '' && later.artist === 'Calvin Harris', 'A ' + label + ': the note goes by itself (the artist line is back)', { note: later.note, artist: later.artist });
    await r.close();
  }
  {
    const r = await rig('fake', {}, { control: { ok: true } });
    r.chrome.presence();
    await settleAll();
    await press(r, 'toggle');
    const m = r.page.media();
    check(r.host.seen.control.length === 1 && r.host.seen.control[0] === 'toggle', 'A ok:true: one POST /control {"cmd":"toggle"}', r.host.seen.control);
    check(!m.note && m.artist === 'Calvin Harris', 'A ok:true: no note, the island as it was', { note: m.note, artist: m.artist });
    await r.close();
  }
  {
    const r = await rig('fake', {}, { control: { ok: true } });
    r.chrome.presence();
    await settleAll();
    r.hostDown();
    await press(r, 'next');
    const m = r.page.media();
    check(typeof m.note === 'string' && /^Can’t /.test(m.note), 'A no host at all: pressing Next still says it could not', m.note);
    await r.close();
  }

  /* ---- B. the line ----------------------------------------------------------------------------------------- */
  for (const kind of ['fake', 'quartz']) {
    const label = kind === 'fake' ? 'a live host' : 'Quartz’s own host';
    // 60 s with the window away (no polls), then a Home shown again as a fresh page.
    const r = await rig(kind, { base: 10000 });
    r.chrome.presence();
    await settleAll();
    r.clock.advance(1000);
    r.chrome.state.focused = false;
    r.chrome.presence();
    r.clock.advance(60000);
    r.chrome.state.focused = true;
    r.newPage();
    r.chrome.presence();
    await settleAll();
    const want = Math.round(r.song.pos());
    check(near(r.page.pos(), want, 1000), 'B ' + label + ': a Home shown again after 60 s away is within 1 s of the true position', { page: r.page.pos(), host: want });
    await r.close();
  }
  {
    // A fresh Home 1.9 s after the last poll, while polling: the answer it is given is 1.9 s old.
    const r = await rig('fake', { base: 30000 });
    r.chrome.presence();
    await settleAll();
    r.clock.advance(1900);
    r.newPage();
    r.chrome.presence();
    await settleAll();
    check(near(r.page.pos(), Math.round(r.song.pos()), 1000), 'B a new Home 1.9 s after a poll starts where the song is', { page: r.page.pos(), host: Math.round(r.song.pos()) });
    await r.close();
  }
  {
    // The same page hidden for 60 s and back (control: this worked before and must keep working).
    const r = await rig('fake', { base: 10000 });
    r.chrome.presence();
    await settleAll();
    r.page.setHidden(true);
    r.clock.advance(60000);
    r.page.setHidden(false);
    check(near(r.page.pos(), Math.round(r.song.pos()), 1000), 'B (control) the same page hidden 60 s and back is within 1 s', { page: r.page.pos(), host: Math.round(r.song.pos()) });
    await r.close();
  }
  {
    // A host that replays one frozen positionMs while playing.
    const r = await rig('fake', { base: 45637 }, { frozenAt: 45637 });
    r.chrome.presence();
    await settleAll();
    const pushes0 = r.chrome.state.pushes.length;
    for (let i = 0; i < 10; i++) { r.clock.advance(2000); r.chrome.poll(); await settle(); }
    await settleAll();
    check(r.chrome.state.pushes.length === pushes0, 'B (control) a frozen host polled 10 times pushes nothing', r.chrome.state.pushes.length - pushes0);
    r.song.canPrev = true;   // something the page draws moves: that push carries the frozen value again
    r.chrome.poll();
    await settleAll();
    check(near(r.page.pos(), 45637 + 20000, 1000), 'B a frozen host value never drags the line back (20 s in, still ~65.6 s)', { page: r.page.pos(), want: 45637 + 20000 });
    await r.close();
  }
  {
    // A small step back (1.5 s) that arrives with a push: noise, not a seek.
    const r = await rig('fake', { base: 50000 });
    r.chrome.presence();
    await settleAll();
    r.clock.advance(10000);
    const truth = Math.round(r.song.pos());
    r.song.seek(truth - 1500);
    r.song.canPrev = true;
    r.chrome.poll();
    await settleAll();
    check(near(r.page.pos(), truth, 300), 'B a step back of 1.5 s while playing is ignored', { page: r.page.pos(), want: truth });
    await r.close();
  }
  {
    // A real seek back (30 s), nothing else changes: the next poll moves the line there.
    const r = await rig('fake', { base: 60000 });
    r.chrome.presence();
    await settleAll();
    r.clock.advance(4000);
    r.song.seek(34000);
    r.clock.advance(2000);
    r.chrome.poll();
    await settleAll();
    check(near(r.page.pos(), Math.round(r.song.pos()), 1000), 'B a real seek back (30 s) is followed on the next poll', { page: r.page.pos(), want: Math.round(r.song.pos()) });
    await r.close();
  }
  {
    // A live, correct host: a dozen 2 s polls push nothing after the first (control: no redraw every poll).
    const r = await rig('fake', { base: 10000 });
    r.chrome.presence();
    await settleAll();
    const p0 = r.chrome.state.pushes.length;
    for (let i = 0; i < 12; i++) { r.clock.advance(2000); r.chrome.poll(); await settle(); }
    await settleAll();
    check(r.chrome.state.pushes.length === p0, 'B (control) twelve plain 2 s polls push nothing', r.chrome.state.pushes.length - p0);
    await r.close();
  }
  {
    // The end of the song: the line stops at its length (control).
    const r = await rig('fake', { base: 199000, durationMs: 200000 });
    r.chrome.presence();
    await settleAll();
    r.clock.advance(10000);
    const m = r.page.media();
    check(m.fraction === 1, 'B (control) the line stops at the song’s length', m.fraction);
    await r.close();
  }

  console.log('now-island: ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => {
  console.log('FAIL the harness itself: ' + (e && e.stack || e));
  console.log('now-island: ' + pass + ' passed, ' + (fail + 1) + ' failed');
  process.exitCode = 1;
});
