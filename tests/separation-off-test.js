// tests/separation-off-test.js - with the brightness check off, there is no separation layer
// (run: node tests/separation-off-test.js).
// CONTRACT "v2.3: separation" rule 6 / SEPARATION.md "Switch": separation is part of the brightness check.
// It runs only while the check is on (glass.<theme>.dimAuto not false) and has no Settings row of its own.
// Checked: every shared vector, both themes, through each vendored panelLift with dimAuto false and through
// brightcheck.js with the check off: film 0, sep 0. In the stand-in pages (tests/frost-page.js) with
// :root [data-check-off] (backdrop.js sets it in the chrome; the chrome's push sets it in the Home guest):
// every island carries --film 0.00 and --sep 0.00; switching the check back on brings the layer back.
// One summary line: "separation-off: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makePage, CHROME_ISLANDS, HOME_ISLANDS, HOME_WATCHED, mixedPicture } = require('./frost-page');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const FIX = JSON.parse(read('tests/fixtures/separation-v23.json'));
check(FIX.vectors.length === 76, 'the shared vectors: 76', FIX.vectors.length);

/* ---- panelLift, every vendored copy: dimAuto false -> alpha 0, sep 0 ---- */
{
  const node = require(path.join(ROOT, 'looksync', 'look-sync.js'));
  const ctx = { console, Math, JSON, Number, Array, Object, isFinite };
  ctx.window = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('looksync/wash.browser.js'), ctx, { filename: 'wash.browser.js' });
  for (const [name, LS] of [['look-sync.js', node], ['wash.browser.js', ctx.LookWash]]) {
    let ok = 0;
    for (const v of FIX.vectors) {
      const d = Math.max(0.2, v.dim);
      const p = LS.panelLift({ glass: { [v.theme]: { dim: d, dimAuto: false } } }, v.theme, v.samples, { separate: true });
      if (p.check === 'off' && p.alpha === 0 && p.sep === 0) ok++;
    }
    check(ok === 76, name + ' panelLift, check off: film 0 and sep 0 for all 76 vectors', ok);
  }
}

/* ---- brightcheck.js with the check off ---- */
{
  const B = require(path.join(ROOT, 'brightcheck.js'));
  let ok = 0, onSep = 0;
  for (const v of FIX.vectors) {
    const d = Math.max(0.2, v.dim);
    const off = B.filmFor(v.samples, d, false, v.theme);
    if (off.check === 'off' && off.alpha === 0 && off.sep === 0 && /^off: the brightness check is switched off$/.test(off.separate)) ok++;
    if (B.filmFor(v.samples, d, true, v.theme).sep > 0) onSep++;
  }
  check(ok === 76, 'brightcheck.js filmFor, check off: film 0 and sep 0 for all 76 vectors, and it says why', ok);
  check(onSep > 0, 'the same vectors with the check on do lay a separation layer (the off case is not trivial)', onSep);
}

/* ---- the pages: [data-check-off] means no layer on any island ---- */
const PUSH = { rev: 1, iw: 1024, ih: 512, light: 'data:image/jpeg;base64,QUFBQQ==', soft: 'data:image/jpeg;base64,QUFBQQ==', dim: 0.2, washRgb: '9 10 11' };
(async () => {
  for (const chrome of [true, false]) {
    for (const theme of ['dark', 'light']) {
      const label = (chrome ? 'chrome' : 'Home guest') + ', ' + theme;
      const page = makePage({ chrome, theme, checkOff: chrome, dim: 0.2, picture: mixedPicture, panels: chrome ? CHROME_ISLANDS : HOME_ISLANDS });
      if (!chrome) {
        HOME_WATCHED.forEach((s) => page.Frost.watch(s));
        page.ctx.__applyFrost(Object.assign({}, PUSH, { check: false }));
        check(page.docEl.hasAttribute('data-check-off'), label + ': the chrome\'s push (check false) switches the check off in the guest');
      }
      await page.settle(); page.flush();
      const all = page.panels.map((n) => page.sep(n));
      check(all.every((s) => s.film === '0.00' && s.sep === '0.00'), label + ', check off: every island has --film 0.00 and --sep 0.00', all);
      check(page.Frost.state().seps === 0 && /switched off in Settings/.test(page.Frost.state().check), label + ', check off: no island counted with a layer, and the state says the check is off', page.Frost.state());
      // back on: one frame, and the layer is back where the picture needs it
      if (chrome) page.docEl.removeAttribute('data-check-off');
      else page.ctx.__applyFrost(Object.assign({}, PUSH, { check: true, light: undefined, soft: undefined }));
      check(page.pendingFrames() === 1, label + ': switching the check on queues one frame');
      page.flush();
      check(page.panels.some((n) => Number(page.sep(n).sep) > 0), label + ', check on again: some island has its separation layer back');
    }
  }

  /* ---- no switch of its own ---- */
  {
    const s = read('settings.js');
    check(!/separation|sepAuto|glass\.[a-z]+\.sep\b/i.test(s), 'settings.js has no Settings row for separation: Dim and the check stay the look\'s settings');
    const bc = read('brightcheck.js').replace(/\/\*[\s\S]*?\*\//g, '');
    check(/function filmFor\(samples, dim, checkOn, theme\)/.test(bc) && !/sepAuto|separateOn|dimSep/.test(bc), 'brightcheck.js: the only switch is the check\'s own (checkOn)');
  }

  console.log('separation-off: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL the test threw: ' + (e && e.stack || e)); console.log('separation-off: ' + pass + ' passed, ' + (fail + 1) + ' failed'); process.exit(1); });
