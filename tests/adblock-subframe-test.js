'use strict';

/*
 * tests/adblock-subframe-test.js -- a rule request from inside a frame injects nothing anywhere.
 *
 * Ghostery's adapter answers a frame's cosmetic request (its host's hiding CSS and scriptlets) on
 * event.sender, the tab's webContents, i.e. the TOP page: a frame's rules would land on the wrong
 * page. Today no frame asks (guests keep nodeIntegrationInSubFrames off, so the library's preload
 * runs in main frames only; iframe-scriptlets-e2e.js measures it). adblock-hooks.js now skips any
 * request whose senderFrame has a parent, counts it (stats().inject.skippedSub), and the shield's
 * hook line says so. A top-frame request is unchanged.
 *
 * Pure node, no Electron: a REAL Ghostery engine (ElectronBlocker.parse + updateResources) with one
 * hiding rule and one scriptlet for frame.example, asked through the hooks' own IPC handler.
 *
 * ADBLOCK_HOOKS_SRC=<path> runs the same checks on another copy of adblock-hooks.js (fail-first).
 * One summary line: "adblock-subframe: N passed, M failed".
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');
const H = require(process.env.ADBLOCK_HOOKS_SRC || '../adblock-hooks');

let pass = 0;
let fail = 0;
function check(ok, name, extra) {
  if (ok) { pass++; return; }
  fail++;
  console.log('FAIL ' + name + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra).slice(0, 400)));
}

const RESOURCES = JSON.stringify({ redirects: [], scriptlets: [
  { name: 'quartz-test.js', aliases: ['quartz-test'], body: 'function quartzTest() { window.__quartzTest = 1; }', dependencies: [], executionWorld: 'MAIN', requiresTrust: false },
] });
const engine = ElectronBlocker.parse('frame.example##.ad-in-frame\nframe.example##+js(quartz-test)\n');
engine.updateResources(RESOURCES, 'test-1');

const handlers = {};
const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; }, removeHandler: (ch) => { delete handlers[ch]; } };
const session = {
  webRequest: { onBeforeRequest: () => {}, onHeadersReceived: () => {} },
  registerPreloadScript: () => 'p1',
  unregisterPreloadScript: () => {},
};
const hooks = H.createAdblockHooks({ ipcMain, preloadPath: 'x', getBlocker: () => engine });
hooks.enable(session);
const inject = handlers[H.INJECT_CHANNEL];

/** One first-run inject call as the preload makes it, from the top frame or from a frame inside it. */
async function ask(url, frame) {
  const got = { css: [], scripts: [], framed: [] };
  const event = {
    frameId: frame === 'sub' ? 7 : 1,
    processId: 3,
    senderFrame: { parent: frame === 'sub' ? {} : null, executeJavaScript: (c) => { got.framed.push(c); return Promise.resolve(); } },
    sender: {
      insertCSS: (css) => { got.css.push(css); return Promise.resolve('k'); },
      executeJavaScript: (code) => { got.scripts.push(code); return Promise.resolve(); },
    },
  };
  await inject(event, url, undefined);
  await new Promise((r) => setTimeout(r, 0));
  return got;
}

(async () => {
  /* ---- control: the top frame on frame.example gets its CSS and its scriptlet ---- */
  const top = await ask('https://frame.example/page', 'top');
  check(top.css.length === 1 && /ad-in-frame/.test(top.css[0]), 'control: a top-frame request inserts the host\'s hiding CSS', top.css);
  check(top.scripts.length === 1 && /__quartzTest/.test(top.scripts[0]), 'control: and runs the host\'s scriptlet', top.scripts.length);

  /* ---- a frame inside the page asks with ITS url: nothing reaches the top page, or anywhere ---- */
  const before = hooks.stats().inject;
  const sub = await ask('https://frame.example/widget', 'sub');
  check(sub.css.length === 0, 'a frame\'s hiding CSS is not inserted into the top page', sub.css);
  check(sub.scripts.length === 0, 'a frame\'s scriptlets are not run in the top page', sub.scripts.length);
  check(sub.framed.length === 0, 'nor anywhere else (no per-frame injection)', sub.framed.length);
  const after = hooks.stats().inject;
  check((after.skippedSub || 0) - (before.skippedSub || 0) === 1, 'the skipped request is counted (inject.skippedSub)', after);

  /* ---- the top frame afterwards is unchanged ---- */
  const again = await ask('https://frame.example/page', 'top');
  check(again.css.length === 1 && again.scripts.length === 1, 'a top-frame request after a skipped one is served as before', { css: again.css.length, scripts: again.scripts.length });

  /* ---- the shield's hook line says it ---- */
  {
    const src = fs.readFileSync(path.join(__dirname, '..', 'shield.js'), 'utf8');
    const ctx = { window: {}, document: { readyState: 'loading', addEventListener() {} }, URL, Date, Math, Number, String, Map };
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    const S = ctx.window.Shield._helpers;
    const base = { requestTotal: 10, request: { script: 10 }, requestMs: 1, headersMs: 0, headersTotal: 1, headersFiltered: true };
    const one = S.hooksText(Object.assign({}, base, { inject: { skippedSub: 1 } }));
    const many = S.hooksText(Object.assign({}, base, { inject: { skippedSub: 3 } }));
    const none = S.hooksText(Object.assign({}, base, { inject: { skippedSub: 0 } }));
    check(/1 request from inside a frame was skipped: their hiding rules and scripts would have run on the page itself, not in the frame\.$/.test(one), 'shield: one skipped request is said in the hook line', one);
    check(/3 requests from inside frames were skipped/.test(many), 'shield: several, plural', many);
    check(!/inside a frame|inside frames/.test(none), 'shield: none skipped, nothing said', none);
  }

  hooks.disable();
  console.log(`adblock-subframe: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
