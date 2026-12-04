// tests/watch-adopt-test.js -- when Lumen's player layer hands a new player page to main's guard
// (watch-player.js attachView -> api.adopt -> watch-player-main.js adopt). No Electron, no network.
//
// Main's guard (pages of the service stay, other sites open as a sheet, app links are stopped,
// popups become sheets) only exists for a guest once it is adopted. Asked at the first dom-ready,
// the whole first load (its redirects, its scripts in <head>, an app link in a frame, a popup it
// opens) ran before the guard: a cross-site redirect stayed in the player, a popup became a normal
// tab, an app link got the generic "open in another app" question. On Electron 44 the chrome can't ask
// earlier (getWebContentsId throws before dom-ready), so main guards it at attach instead (fix B,
// tests/watch-preadopt-test.js): the chrome only MARKS the player <webview> (webpreferences
// "lumenplayer=<service>"); its own ask at the first dom-ready stays, as the fallback.
//
// The unit is watch-player.js's real attachView, run on its own with a fake <webview>.
// One summary line: "watch-adopt-test: N passed, M failed".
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
const SRC = process.env.WATCH_ADOPT_SRC || path.join(ROOT, 'watch-player.js');
const wpSrc = fs.readFileSync(SRC, 'utf8');

function sliceFn(src, head) {
  const at = src.indexOf(head);
  if (at === -1) return '';
  for (let i = src.indexOf('{', at), depth = 0; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  return '';
}
const attachSrc = sliceFn(wpSrc, 'function attachView(s, url) {');
check(attachSrc.length > 0, 'watch-player.js has attachView');

/** A <webview> as far as attachView uses it. getWebContentsId throws until attached, as Electron's does. */
function fakeView(opts) {
  const ls = {};
  const v = {
    attrs: {}, focused: 0, attached: false, className: '',
    setAttribute(k, val) { this.attrs[k] = val; },
    addEventListener(n, f) { (ls[n] = ls[n] || []).push(f); },
    getWebContentsId() {
      if (!this.attached || opts.noIdAtAttach && !this.ready || opts.noIdEver) throw new Error('The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called.');
      return opts.id;
    },
    focus() { this.focused++; },
    fire(n, e) { (ls[n] || []).forEach((f) => f(e || {})); },
    has(n) { return !!(ls[n] && ls[n].length); },
  };
  return v;
}

/** Run attachView once in a fresh context; returns the slot, its view and what the layer was asked to do. */
function run(opts) {
  opts = Object.assign({ id: 42, adoptAnswer: { ok: true }, open: false }, opts);
  const asks = [], notes = [];
  const view = fakeView(opts);
  const s = { service: 'disney', url: 'https://www.disneyplus.com/browse', wcId: null, tile: { insertBefore() {} }, state: {} };
  const L = { open: opts.open };
  const ctx = vm.createContext({
    document: { createElement: (t) => (t === 'webview' ? view : null) },
    api: { adopt: (id, svc, origin) => { asks.push({ id, svc, origin }); return opts.adoptAnswer instanceof Error ? Promise.reject(opts.adoptAnswer) : Promise.resolve(opts.adoptAnswer); } },
    L, note: (t) => notes.push(t), focused: () => s,
    originOf: (u) => { try { return new URL(u).origin; } catch (e) { return ''; } },
    MV() {}, X() { return ''; }, dropMovedTitle() {}, syncBar() {}, trackPlayer() {}, showState() {}, svcName: () => 'Disney+',
    enterFs() {}, leaveFs() {}, URL, Promise, String,
  });
  vm.runInContext(attachSrc, ctx, { filename: 'watch-player.js attachView' });
  ctx.attachView(s, s.url);
  return { s, view, asks, notes, L };
}
const tick = () => new Promise((r) => setImmediate(r));

(async () => {
  // 1. The player <webview> is marked for main's guard at attach (fix B, main pre-adopts it), and the chrome's
  //    own adopt at the first dom-ready stays, as the fallback (main answers "again" when it already guards it).
  {
    const r = run({});
    check(/^lumenplayer=disney(:[A-Za-z0-9]+)?$/.test(String(r.view.attrs.webpreferences || '')),
      'attachView marks the player for main\'s guard at attach (webpreferences "lumenplayer=disney")', r.view.attrs);
    r.view.attached = true;
    r.view.fire('did-attach');
    await tick();
    check(r.asks.length === 0, 'did-attach: the chrome asks nothing itself (main guards a marked guest at attach)', r.asks);
    r.view.ready = true;
    r.view.fire('dom-ready');
    await tick();
    check(r.asks.length === 1 && r.asks[0].id === 42 && r.asks[0].svc === 'disney' && r.asks[0].origin === 'https://www.disneyplus.com',
      'the first dom-ready asks once (wcId 42, service disney, origin https://www.disneyplus.com)', r.asks);
    check(r.s.wcId === 42, 'the first dom-ready: the slot knows its guest id', r.s.wcId);
    r.view.fire('dom-ready');
    await tick();
    check(r.asks.length === 1, 'a later document\'s dom-ready asks no second time', r.asks.length);
    check(r.notes.length === 0, 'an adopt that answered ok says nothing', r.notes);
  }
  // 2. The first dom-ready still focuses the player when the layer is open (that was keyed on "first").
  {
    const r = run({ open: true });
    r.view.attached = true;
    r.view.fire('did-attach');
    await tick();
    r.view.ready = true;
    r.view.fire('dom-ready');
    check(r.view.focused === 1, 'the first dom-ready focuses the player in an open layer, after an adopt at attach', r.view.focused);
    r.view.fire('dom-ready');
    check(r.view.focused === 1, 'a later dom-ready does not take the focus again', r.view.focused);
  }
  // 3. No id at attach (Electron refusing it before dom-ready): the first dom-ready adopts, once.
  {
    const r = run({ noIdAtAttach: true });
    r.view.attached = true;
    r.view.fire('did-attach');
    await tick();
    check(r.asks.length === 0 && r.s.wcId === null, 'did-attach with no id to be had: nothing asked yet, the id stays unknown', { asks: r.asks, wcId: r.s.wcId });
    r.view.ready = true;
    r.view.fire('dom-ready');
    await tick();
    check(r.asks.length === 1 && r.asks[0].id === 42, 'fallback: the first dom-ready adopts', r.asks);
    r.view.fire('dom-ready');
    await tick();
    check(r.asks.length === 1, 'fallback: a later dom-ready asks no second time', r.asks.length);
  }
  // 4. A refused or failed adopt says so in the layer (no silent failure).
  {
    const r = run({ adoptAnswer: { ok: false, reason: 'not a player guest of this window' } });
    r.view.attached = true;
    r.view.fire('did-attach');
    r.view.ready = true;
    r.view.fire('dom-ready');
    await tick(); await tick();
    check(r.notes.length === 1 && /could not be guarded: not a player guest of this window/.test(r.notes[0]), 'a refused adopt is said in the layer, with main\'s reason', r.notes);
    const r2 = run({ adoptAnswer: new Error('no handler') });
    r2.view.attached = true;
    r2.view.fire('did-attach');
    r2.view.ready = true;
    r2.view.fire('dom-ready');
    await tick(); await tick();
    check(r2.notes.length === 1 && /could not be guarded: no handler/.test(r2.notes[0]), 'a failed adopt is said in the layer, with the error', r2.notes);
  }
  // 5. A view the slot has already replaced is not adopted.
  {
    const r = run({});
    r.s.view = { other: true };
    r.view.attached = true;
    r.view.fire('did-attach');
    r.view.ready = true;
    r.view.fire('dom-ready');
    await tick();
    check(r.asks.length === 0, 'a replaced view (s.view is another) is never adopted', r.asks);
  }
  // 6. Main told the chrome the guest id at attach (watch-player:attached sets s.wcId before dom-ready): the chrome's
  //    own ask at the first dom-ready still comes, once; an id that can't be read there keeps main's; a different one wins.
  {
    const r = run({});
    check(r.s.attachUrl === r.s.url, 'attachView keeps the address it gave the <webview> (s.attachUrl), for main\'s id at attach', { attachUrl: r.s.attachUrl, url: r.s.url });
    r.view.attached = true;
    r.view.fire('did-attach');
    r.s.wcId = 42;                                  // what onAttached sets
    r.view.ready = true;
    r.view.fire('dom-ready');
    await tick();
    check(r.asks.length === 1 && r.asks[0].id === 42, 'an id from main at attach: the first dom-ready still asks once', r.asks);
    r.view.fire('dom-ready');
    await tick();
    check(r.asks.length === 1, 'an id from main at attach: a later dom-ready asks no second time', r.asks.length);
  }
  {
    const r = run({ noIdEver: true, open: true });
    r.view.attached = true;
    r.s.wcId = 42;
    r.view.ready = true;
    r.view.fire('dom-ready');
    await tick();
    check(r.s.wcId === 42 && r.asks.length === 1 && r.asks[0].id === 42, 'an id that can\'t be read at dom-ready keeps main\'s id, and asks with it', { wcId: r.s.wcId, asks: r.asks });
    check(r.view.focused === 1, 'the first dom-ready still focuses the player in an open layer', r.view.focused);
  }
  {
    const r = run({ id: 42 });
    r.view.attached = true;
    r.s.wcId = 41;
    r.view.ready = true;
    r.view.fire('dom-ready');
    await tick();
    check(r.s.wcId === 42 && r.asks.length === 1 && r.asks[0].id === 42, 'the id read at dom-ready wins over a different one from main', { wcId: r.s.wcId, asks: r.asks });
  }
  console.log('watch-adopt-test: ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.log('FAIL the test threw: ' + (e && e.stack || e)); console.log('watch-adopt-test: ' + pass + ' passed, ' + (fail + 1) + ' failed'); process.exitCode = 1; });
