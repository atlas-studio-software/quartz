// tests/lift-vectors-test.js - the shared v2.1 brightness-check vectors through Quartz (run: node tests/lift-vectors-test.js).
// tests/fixtures/lift-v2.json (dark) and lift-light.json (light) are look-sync's shared vectors, copied
// unchanged (CONTRACT "2026-11-24: the islands look (v2)", v2.1: every port passes every vector of the
// themes it draws).
//   Dark: every vector goes through Quartz's dark path as the page loads it: looksync/wash.browser.js ->
//   brightcheck.js -> frost.js, the 40 samples painted into a bitmap at the panel's liftPoints and read
//   back by frost.js filmFromPixels. Also straight through brightcheck.js in node, and with the check
//   off (always 0).
//   Light (LIGHT.md section 4b): every vector goes through Quartz's light path the same way (frost.js
//   filmFromPixels(..., 'light') over brightcheck.js), plus the vendored liftAlpha in node and in the
//   page, and with the check off (always 0). The dark film is never laid in light.
//   Since look-sync v2.3 (separation) the film laid can be more than the v2.1 alpha: each vector's v2.1
//   alpha is checked as the check alone (alphaFor, filmFor's base), the laid film and sep against
//   panelLift(..., { separate: true }); tests/separation-vectors-test.js runs the v2.3 vectors.
// One summary line: "lift-vectors: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const dark = JSON.parse(read('tests/fixtures/lift-v2.json'));
const light = JSON.parse(read('tests/fixtures/lift-light.json'));

check(dark.rev === '2.1' && dark.theme === 'dark' && dark.vectors.length === 27, 'lift-v2.json: rev 2.1, dark, 27 vectors', [dark.rev, dark.theme, dark.vectors.length]);
check(light.rev === '2.1' && light.theme === 'light' && light.vectors.length === 29, 'lift-light.json: rev 2.1, light, 29 vectors', [light.rev, light.theme, light.vectors.length]);

/* ---- the page's way in: wash.browser.js, brightcheck.js, frost.js in one window-like context ---- */
const ctx = { console, Math, JSON, Number, Array, Object, isFinite, Uint8ClampedArray };
ctx.window = ctx; ctx.self = ctx;
vm.createContext(ctx);
for (const f of ['looksync/wash.browser.js', 'brightcheck.js', 'frost.js']) vm.runInContext(read(f), ctx, { filename: f });
const PB = ctx.BrightCheck, PF = ctx.Frost;
check(PB && PB.ok === true && PF && PF.check === 'on', 'page: brightcheck.js found look-sync\'s check on window.LookWash; frost.js says on', PF && PF.check);
const LIFT = ctx.LookWash.LIFT;
check(LIFT.target === 0.066 && LIFT.max === 0.72 && LIFT.step === 0.04 && LIFT.rgb.join() === '10,12,14' &&
      LIFT.light.target === 0.386 && LIFT.light.rgb.join() === '244,247,248', 'the vendored LIFT is v2.1', LIFT);
check(JSON.stringify(dark.lift) === JSON.stringify(LIFT), 'the vectors were made for the vendored LIFT', dark.lift);

/** The 40 samples painted into a bitmap, cell (i, j) = sample i * rows + j (liftPoints' order). */
function paint(samples, k) {
  const cols = LIFT.cols, rows = LIFT.rows, w = cols * k, h = rows * k, px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = samples[Math.floor(x / k) * rows + Math.floor(y / k)], q = (y * w + x) * 4;
    px[q] = s[0]; px[q + 1] = s[1]; px[q + 2] = s[2]; px[q + 3] = 255;
  }
  return { w, h, px };
}
const whole = (s) => s.every((c) => c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255));

/* Since look-sync v2.3 the film Quartz LAYS is the check's with separation (panelLift's
   { separate: true }: equal to the v2.1 alpha, or more, plus a sep layer). The v2.1 vector is the
   check alone: alphaFor, and filmFor's `base`. The laid film is panelLift's separated answer at the
   same Dim; a Dim panelLift does not take (outside .20-.90, e.g. 0) lays the check alone, sep 0. */
const LSN = require(path.join(ROOT, 'looksync', 'look-sync.js'));
function separated(v, theme) {
  const inRange = v.dim >= LSN.RANGES.dim[0] && v.dim <= LSN.RANGES.dim[1];
  if (!inRange) return { alpha: v.alpha, sep: 0 };
  const p = LSN.panelLift({ glass: { [theme]: { dim: v.dim } } }, theme, v.samples, { separate: true });
  return { alpha: p.alpha, sep: p.sep };
}

/* ---- dark: Quartz's dark path ---- */
{
  const B = require(path.join(ROOT, 'brightcheck.js'));
  let ok = 0, bad = 0;
  for (const v of dark.vectors) {
    const k = 10, bmp = paint(v.samples, k);
    const geo = { ox: 0, oy: 0, cw: bmp.w, ch: bmp.h }, rect = { x: 0, y: 0, w: bmp.w, h: bmp.h };
    const back = PF.samplesFromPixels(bmp, geo, rect);
    const pageLift = PF.liftFromPixels(bmp, geo, rect, v.dim, true);
    const page = pageLift.base, laid = pageLift.alpha;
    const node = B.alphaFor(v.samples, v.dim);
    const lift = B.filmFor(v.samples, v.dim, true);
    const off = PF.filmFromPixels(bmp, geo, rect, v.dim, false);
    const want = separated(v, 'dark');
    const good = whole(v.samples) && JSON.stringify(back) === JSON.stringify(v.samples) &&
      page === v.alpha && node === v.alpha && lift.base === v.alpha && lift.check === 'on' && off === 0 &&
      laid === want.alpha && lift.alpha === want.alpha && pageLift.sep === want.sep && lift.sep === want.sep && laid >= v.alpha;
    if (good) ok++; else bad++;
    check(good, 'lift-v2 "' + v.name + '": ' + v.alpha, { page, node, base: lift.base, laid, lift: lift.alpha, sep: lift.sep, want, off, samplesBack: JSON.stringify(back) === JSON.stringify(v.samples) });
  }
  console.log("lift-v2 (dark, Quartz's dark path): " + ok + ' passed, ' + bad + ' failed');
  const white = dark.vectors.find((v) => /white everywhere at the seed Dim/.test(v.name));
  check(white && white.dim === 0.2 && B.alphaFor(white.samples, 0.2) === 0.72, 'a white picture at Dim .20 gets .72 (was .48)');
}

/* ---- light: Quartz's light path (frost.js -> brightcheck.js -> the vendored liftAlpha) ---- */
{
  const LS = require(path.join(ROOT, 'looksync', 'look-sync.js'));
  const B = require(path.join(ROOT, 'brightcheck.js'));
  let ok = 0, bad = 0;
  for (const v of light.vectors) {
    const k = 10, bmp = paint(v.samples, k);
    const geo = { ox: 0, oy: 0, cw: bmp.w, ch: bmp.h }, rect = { x: 0, y: 0, w: bmp.w, h: bmp.h };
    const pageLift = PF.liftFromPixels(bmp, geo, rect, v.dim, true, 'light');
    const page = pageLift.base, laid = pageLift.alpha;
    const lift = B.filmFor(v.samples, v.dim, true, 'light');
    const off = PF.filmFromPixels(bmp, geo, rect, v.dim, false, 'light');
    const a = LS.liftAlpha(v.samples, v.dim, 'light');
    const b = ctx.LookWash.liftAlpha(v.samples, v.dim, 'light');
    const p = LS.panelLift({ glass: { light: { dim: Math.max(0.2, v.dim) } } }, 'light', v.samples);
    const want = separated(v, 'light');
    const good = whole(v.samples) && page === v.alpha && lift.base === v.alpha && lift.check === 'on' && off === 0 &&
      lift.film.join() === '244,247,248' && a === v.alpha && b === v.alpha && p.film.join() === '244,247,248' &&
      laid === want.alpha && lift.alpha === want.alpha && pageLift.sep === want.sep && lift.sep === want.sep && laid >= v.alpha &&
      lift.sepRgb.join() === '10,12,14';
    if (good) ok++; else bad++;
    check(good, 'lift-light "' + v.name + '": ' + v.alpha, { page, base: lift.base, laid, lift: lift.alpha, sep: lift.sep, want, off, node: a, wash: b });
  }
  console.log("lift-light (light, Quartz's light path): " + ok + ' passed, ' + bad + ' failed');
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const bjs = strip(read('brightcheck.js')), fjs = strip(read('frost.js'));
  check(/liftAlpha\(samples, dim, theme === 'light' \? 'light' : 'dark'\)/.test(bjs) && /\(light \? L\.light\.rgb : L\.rgb\)/.test(bjs),
    "brightcheck.js asks for the theme's own check and hands back that theme's neutral");
  check(/dim, checkOn, light \? 'light' : 'dark'\)/.test(fjs), 'frost.js runs the check of the theme in effect, one at a time');
  // the dark film is never laid in light: the light film colour is the lift's
  const tokens = read('tokens.css');
  const lm = /html\[data-theme="light"\] \{[\s\S]*?--island-film-rgb:\s*(\d+) (\d+) (\d+);/.exec(tokens);
  check(lm && [lm[1], lm[2], lm[3]].join() === LIFT.light.rgb.join(), 'tokens.css light --island-film-rgb is LIFT.light.rgb (#F4F7F8)', lm && lm.slice(1));
}

/* ---- the film laid is the check's film, per channel ---- */
{
  const tokens = read('tokens.css');
  const m = /--island-film-rgb:\s*(\d+) (\d+) (\d+);/.exec(tokens);
  check(m && [m[1], m[2], m[3]].join() === LIFT.rgb.join(), "tokens.css --island-film-rgb is LIFT.rgb (the film the check works out)", m && m.slice(1));
  for (const f of ['islands.css', 'newtab.css']) {
    check(/rgb\(var\(--island-film-rgb\) \/ var\(--film, 0\)\)/.test(read(f)), f + ': the film is rgb(--island-film-rgb) at --film, mixed per channel');
  }
}

/* ---- the check missing is said, never silent ---- */
{
  const bare = { console, Math, JSON, Number, Array, Object, isFinite };
  bare.window = bare; bare.self = bare;
  vm.createContext(bare);
  for (const f of ['brightcheck.js', 'frost.js']) vm.runInContext(read(f), bare, { filename: f });
  check(bare.BrightCheck.ok === false && bare.BrightCheck.alphaFor([[255, 255, 255]], 0.2) === 0, 'no wash.browser.js: no film');
  check(/^off: .*did not load/.test(bare.Frost.check), 'no wash.browser.js: frost.js says the check is off and why', bare.Frost.check);
  const nh = read('newtab.html'), ih = read('index.html');
  for (const [name, h] of [['newtab.html', nh], ['index.html', ih]]) {
    const w = h.indexOf('<script src="looksync/wash.browser.js"></script>'), b = h.indexOf('<script src="brightcheck.js"></script>');
    check(w > 0 && b > w, name + ': wash.browser.js loads before brightcheck.js', { w, b });
  }
}

console.log('lift-vectors: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
