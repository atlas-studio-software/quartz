// tests/watch-multi-ready-test.js -- multiview runs a tile's page scripts only once that page has
// reached dom-ready (watch-player-multi.js armPage / toEmbed), not merely once the slot knows its
// guest id. The player layer learns the id at attach (watch-player.js attachView adopts the guest
// there, before its page parses), so "s.wcId is set" no longer means "the page is ready": a layout
// in between (a second tile added while the first still loads) would ask a page that cannot answer
// yet (Electron refuses executeJavaScript before dom-ready), leaving the stream-limit watch marked
// armed but never running, and converting a YouTube tile with no play time.
//
// The unit is watch-player-multi.js itself, in a bare window with fake tiles. No Electron, no network.
// One summary line: "watch-multi-ready-test: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0, fail = 0;
function check(cond, label, detail) {
  if (cond) pass++; else fail++;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (detail !== undefined && !cond ? '  ' + JSON.stringify(detail).slice(0, 300) : ''));
}
const ROOT = path.join(__dirname, '..');
const SRC = process.env.WATCH_MULTI_SRC || path.join(ROOT, 'watch-player-multi.js');

/** Enough of an element for the tile head and the layer (classes, attributes, children, listeners). */
function fakeEl() {
  const cls = new Set();
  const e = {
    className: '', textContent: '', title: '', hidden: false, type: '', disabled: false, children: [], attrs: {},
    classList: { toggle: (c, on) => { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); }, contains: (c) => cls.has(c), add: (c) => cls.add(c), remove: (c) => cls.delete(c) },
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    appendChild(c) { this.children.push(c); return c; }, insertBefore(c) { this.children.unshift(c); return c; },
    addEventListener() {}, querySelector() { return fakeEl(); },
  };
  e.firstChild = null;
  return e;
}

/** A tile's <webview>: page scripts are answered only after dom-ready, as Electron's are. */
function fakeView(name) {
  const ls = {};
  return {
    name, ready: false, scripts: [], loads: [],
    addEventListener(n, f) { (ls[n] = ls[n] || []).push(f); },
    fire(n) { if (n === 'dom-ready') this.ready = true; if (n === 'did-start-loading') this.ready = false; (ls[n] || []).forEach((f) => f({})); },
    executeJavaScript(code) {
      this.scripts.push({ code, ready: this.ready });
      if (!this.ready) return Promise.reject(new Error('The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called.'));
      return Promise.resolve(/currentTime/.test(code) ? 95 : 1);
    },
    setAudioMuted() {}, setAttribute() {},
    loadURL(u) { this.loads.push(u); return Promise.resolve(); },
  };
}

const win = { WatchPlayerHosts: require(path.join(ROOT, 'watch-player-hosts')), WatchPlayerYT: require(path.join(ROOT, 'watch-player-yt')) };
const ctxVm = vm.createContext({ window: win, document: { createElement: () => fakeEl() }, URL, setTimeout, clearTimeout, Promise, console, JSON, Math, Number, String, Object, Date, isFinite });
vm.runInContext(fs.readFileSync(SRC, 'utf8'), ctxVm, { filename: 'watch-player-multi.js' });
const Multi = win.WatchPlayerMulti;
check(!!Multi && typeof Multi.layout === 'function' && typeof Multi.attach === 'function' && typeof Multi.slot === 'function', 'watch-player-multi.js loads and exposes slot/attach/layout');

const L = { slots: [], focus: 1, el: fakeEl(), grid: fakeEl() };
const notes = [];
const ctx = { L, NAME: 'Lumen', svcName: (id) => ({ disney: 'Disney+', youtube: 'YouTube' }[id] || ''), note: (t) => notes.push(t), toast() {}, focused: () => L.slots[L.focus] || null, place() {} };
const mk = (service, url, name) => ({ service, url, title: '', wcId: null, tile: fakeEl(), state: fakeEl(), view: fakeView(name), multi: false });
const LIMIT = (v) => v.scripts.filter((x) => /__lumenLimit/.test(x.code));
const TIME = (v) => v.scripts.filter((x) => /currentTime/.test(x.code));
const tick = () => new Promise((r) => setImmediate(r));

(async () => {
  // Tile 1 (Disney+, has a stream-limit watch) and tile 2 (a YouTube watch page, becomes its embed).
  const a = mk('disney', 'https://www.disneyplus.com/play/abc', 'A');
  const b = mk('youtube', 'https://www.youtube.com/watch?v=abcdefghijk', 'B');
  for (const s of [a, b]) { L.slots.push(s); Multi.slot(ctx, s, {}); Multi.attach(ctx, s, s.view); }
  check(a._mv && b._mv && b._mv.converted === false, 'two tiles set up; the YouTube watch page is not converted yet', { a: !!a._mv, b: b._mv && b._mv.converted });

  // 1. Attached (the slots know their guest ids, as after an adopt at attach), pages not ready: a layout asks nothing.
  a.wcId = 42; b.wcId = 43;
  Multi.layout(ctx);
  await tick();
  check(LIMIT(a.view).length === 0, 'a layout between attach and dom-ready does not run the stream-limit watch on the tile (its page cannot answer yet)', a.view.scripts.map((x) => x.ready));
  check(a._mv.limitIn === false, 'the stream-limit watch is not marked armed before the page is ready', a._mv.limitIn);
  check(TIME(b.view).length === 0 && b._mv.converted === false, 'a layout between attach and dom-ready does not convert the YouTube tile (no play time to be had yet)', { asked: TIME(b.view).length, converted: b._mv.converted });

  // 2. dom-ready: now both happen, once.
  a.view.fire('dom-ready'); b.view.fire('dom-ready');
  await tick(); await tick();
  check(LIMIT(a.view).length === 1 && LIMIT(a.view)[0].ready === true, 'after dom-ready the stream-limit watch runs on a ready page, once', LIMIT(a.view).map((x) => x.ready));
  check(a._mv.limitIn === true, 'after dom-ready the stream-limit watch is marked armed', a._mv.limitIn);
  check(TIME(b.view).length === 1 && TIME(b.view)[0].ready === true && b._mv.converted === true, 'after dom-ready the YouTube tile asks its play time on a ready page and converts', { asked: TIME(b.view).map((x) => x.ready), converted: b._mv.converted });
  check(b.view.loads.length === 1 && /\/embed\/abcdefghijk/.test(b.view.loads[0]) && /start=95/.test(b.view.loads[0]), 'the converted tile loads its embed at the play time (95 s)', b.view.loads);

  // 3. A later layout on ready pages adds nothing.
  Multi.layout(ctx);
  await tick();
  check(LIMIT(a.view).length === 1 && TIME(b.view).length === 1, 'a later layout on ready pages runs neither again', { limit: LIMIT(a.view).length, time: TIME(b.view).length });

  // 4. A new page in the tile: not ready again until its own dom-ready.
  a.view.fire('did-start-loading');
  Multi.layout(ctx);
  await tick();
  check(LIMIT(a.view).length === 1, 'after did-start-loading a layout does not run the watch on the half-loaded page', LIMIT(a.view).map((x) => x.ready));
  a.view.fire('dom-ready');
  await tick();
  check(LIMIT(a.view).length === 2 && LIMIT(a.view)[1].ready === true, 'the new page\'s dom-ready runs the watch again, on a ready page', LIMIT(a.view).map((x) => x.ready));

  console.log('watch-multi-ready-test: ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.log('FAIL the test threw: ' + (e && e.stack || e)); console.log('watch-multi-ready-test: ' + pass + ' passed, ' + (fail + 1) + ' failed'); process.exitCode = 1; });
