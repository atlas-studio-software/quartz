// tests/separation-vectors-test.js - look-sync's shared separation vectors through Quartz
// (run: node tests/separation-vectors-test.js).
// tests/fixtures/separation-v24.json and separation-v23.json are look-sync's test/fixtures files of the same
// names, copied byte for byte (CONTRACT "2026-11-28: v2.4: continuous separation", IN FORCE, and "2026-11-26:
// v2.3: separation": apps and ports pass every vector; alpha and sep exactly, S within 1e-6).
//   - v2.4: every one of its vectors must pass.
//   - v2.3: every vector but the 7 that v2.4 changes on purpose (look-sync's separation-v24.test.js CHANGED,
//     all in the bands or where v2.3 jumped to its film fallback) must still pass as it is; those 7 must give
//     another answer than v2.3's, so a stale rule cannot hide behind the old file.
// Every vector runs through:
//   - every vendored copy that carries panelLift (found by scanning looksync/, so a new copy cannot be
//     missed): panelLift(look, theme, samples, { separate: true }), the call Quartz makes;
//   - the vendored separation() in node (the rule itself);
//   - Quartz's own path: brightcheck.js filmFor in node, and in a page context (wash.browser.js ->
//     brightcheck.js -> frost.js) with the 40 samples painted into a bitmap and read back by frost.js.
// panelLift takes a Dim from a look only inside the shared range (RANGES.dim, .20 to .90, the range Quartz
// paints); the vectors also hold Dim 0 (the worked examples as function inputs). For those, this test opens
// RANGES.dim to [0, 1] on the copy it is testing while it runs them and puts it back after, so panelLift
// itself still answers; Quartz's path is checked at the Dims it can paint, and says why outside them.
// Line endings never matter: the blob hash is taken over the file with CR removed, as git stores it.
// One summary line: "separation-vectors: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const COMMIT = '105c045';
// look-sync's separation-v24.test.js CHANGED: the v2.3 vectors v2.4 changes on purpose
const V24_CHANGED = [
  'dark: SEPARATION.md worked example #1E3A3E', 'dark: SEPARATION.md worked example #2D3C42', 'dark: grey 128 at Dim 0.5',
  'dark: seeded random 1', 'dark: seeded random 2', 'light: grey 230 at Dim 0.2',
  'dark: SEPARATION.md second fallback: 34 x #101418 + 6 x #9AA4AC at Dim 0',
];
const FIXTURES = [
  { label: 'separation-v24', file: 'tests/fixtures/separation-v24.json', blob: 'c27488b7066ed1fd8d8d1a51a21dd243cfe45558', count: 161, changed: [] },
  { label: 'separation-v23', file: 'tests/fixtures/separation-v23.json', blob: '2b016ca6e63651d82d99bc8d762a9b3b4b5eed86', count: 76, changed: V24_CHANGED },
];

let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const keyOf = (v) => v.theme + ': ' + v.name;

/* ---- which vendored copies carry panelLift ---- */
const copies = fs.readdirSync(path.join(ROOT, 'looksync')).filter((f) => /\.js$/.test(f) && /function panelLift\(/.test(read('looksync/' + f))).sort();
check(copies.join() === 'look-sync.js,wash.browser.js', 'the vendored copies with panelLift: look-sync.js and wash.browser.js', copies);
for (const f of copies) {
  check(read('looksync/' + f).indexOf('VENDORED from ~/look-sync commit ' + COMMIT) >= 0, 'looksync/' + f + ' is vendored from ' + COMMIT);
}
const gattr = fs.existsSync(path.join(ROOT, '.gitattributes')) ? read('.gitattributes') : '';

/** Each copy, loaded the way Quartz loads it: node require, or a page context for the browser wrap. */
function load(f) {
  if (f === 'wash.browser.js') {
    const ctx = { console, Math, JSON, Number, Array, Object, isFinite };
    ctx.window = ctx; ctx.self = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('looksync/' + f), ctx, { filename: f });
    return ctx.LookWash;
  }
  return require(path.join(ROOT, 'looksync', f));
}

/** S for an answer, worked from the copy's own relLum and LIFT (SEPARATION.md rule 4). */
function sOf(LS, v, alpha, sep, sepRgb) {
  const d = v.dim;
  const seen = v.samples.map((s) => { const rgb = s.map((c) => c * (1 - d)); return { rgb, l: LS.relLum(rgb) }; }).sort((p, q) => p.l - q.l);
  const P = seen[Math.floor(seen.length / 2)].rgb;
  const film = v.theme === 'light' ? LS.LIFT.light.rgb : LS.LIFT.rgb;
  const over = (c, a, k) => c.map((x, i) => x * (1 - a) + k[i] * a);
  const LP = LS.relLum(P), LI = LS.relLum(over(over(P, alpha, film), sep, sepRgb));
  return (Math.max(LP, LI) + 0.05) / (Math.min(LP, LI) + 0.05);
}

const WHITE = '255,255,255', SHADE = '10,12,14';
const look = (v) => ({ glass: { [v.theme]: { dim: v.dim } } });
const ranged = (LS, d) => d >= LS.RANGES.dim[0] && d <= LS.RANGES.dim[1];

function runFixture(spec) {
  const L = spec.label;
  /* ---- the fixture is look-sync's, byte for byte ---- */
  const text = read(spec.file).replace(/\r\n/g, '\n');
  const body = Buffer.from(text, 'utf8');
  const blob = crypto.createHash('sha1').update('blob ' + body.length + '\0').update(body).digest('hex');
  check(blob === spec.blob, spec.file + ' is look-sync\'s file (git blob ' + spec.blob + ')', blob);
  const FIX = JSON.parse(text);   // rev: the string '2' in v2.3's file, the number 2 in v2.4's
  check(String(FIX.rev) === '2' && Array.isArray(FIX.vectors) && FIX.vectors.length === spec.count, L + ': the fixture is rev 2 with exactly ' + spec.count + ' vectors', [FIX.rev, FIX.vectors && FIX.vectors.length]);
  const themes = new Set(FIX.vectors.map((v) => v.theme));
  check(themes.size === 2 && themes.has('dark') && themes.has('light'), L + ': the vectors cover both themes', [...themes]);
  check(FIX.vectors.some((v) => v.sep > 0 && v.theme === 'dark') && FIX.vectors.some((v) => v.sep > 0 && v.theme === 'light'),
    L + ': some vectors lay a separation layer in each theme');
  const re = new RegExp('^' + spec.file.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '\\s+-text\\s*$', 'm');
  check(re.test(gattr), '.gitattributes keeps ' + spec.file + ' byte for byte (-text)');
  const names = new Set(FIX.vectors.map(keyOf));
  check(spec.changed.every((k) => names.has(k)), L + ': every vector v2.4 changes on purpose is in the file (' + spec.changed.length + ')', spec.changed.filter((k) => !names.has(k)));
  const RUN = FIX.vectors.filter((v) => spec.changed.indexOf(keyOf(v)) < 0);
  const COUNT = RUN.length;
  check(COUNT === spec.count - spec.changed.length, L + ': ' + COUNT + ' vectors must pass as they are', COUNT);

  for (const f of copies) {
    const LS = load(f);
    check(LS && typeof LS.panelLift === 'function' && LS.RANGES && Array.isArray(LS.RANGES.dim), L + ' ' + f + ': panelLift and RANGES are there');
    if (!LS || typeof LS.panelLift !== 'function') continue;
    const keep = LS.RANGES.dim.slice();
    let ok = 0, bad = 0, straight = 0;
    // the Dims inside the range, straight through panelLift (nothing opened)
    for (const v of RUN) {
      if (!ranged(LS, v.dim)) continue;
      const p = LS.panelLift(look(v), v.theme, v.samples, { separate: true });
      if (p.alpha === v.alpha && p.sep === v.sep) straight++;
    }
    const inside = RUN.filter((v) => ranged(LS, v.dim)).length;
    check(straight === inside && inside > 0, L + ' ' + f + ': every vector at a Dim panelLift takes (' + inside + ') passes as it is', { straight, inside });
    // all of them, with the range opened for the Dim 0 worked examples
    LS.RANGES.dim = [0, 1];
    let moved = 0;
    try {
      for (const v of RUN) {
        const p = LS.panelLift(look(v), v.theme, v.samples, { separate: true });
        const S = sOf(LS, v, p.alpha, p.sep, p.sepRgb);
        const good = p.check === 'on' && p.alpha === v.alpha && p.sep === v.sep && Math.abs(S - v.S) <= 1e-6 &&
          p.sepRgb.join() === (v.theme === 'light' ? SHADE : WHITE) && p.film.join() === (v.theme === 'light' ? '244,247,248' : '10,12,14');
        if (good) ok++; else bad++;
        check(good, L + ' ' + f + ' panelLift: ' + v.theme + ' "' + v.name + '"', { want: [v.alpha, v.sep, v.S], got: [p.alpha, p.sep, S] });
      }
      for (const v of FIX.vectors) {
        if (spec.changed.indexOf(keyOf(v)) < 0) continue;
        const p = LS.panelLift(look(v), v.theme, v.samples, { separate: true });
        const differs = p.alpha !== v.alpha || p.sep !== v.sep;
        if (differs) moved++;
        check(differs, L + ' ' + f + ' panelLift: v2.4 changes "' + keyOf(v) + '" on purpose', { v23: [v.alpha, v.sep], got: [p.alpha, p.sep] });
      }
    } finally { LS.RANGES.dim = keep; }
    check(LS.RANGES.dim.join() === '0.2,0.9', L + ' ' + f + ': RANGES.dim is back to .20-.90', LS.RANGES.dim);
    check(ok + bad === COUNT, L + ' ' + f + ': ran exactly ' + COUNT + ' vectors', ok + bad);
    console.log(L + ' through ' + f + ' panelLift: ' + ok + ' passed, ' + bad + ' failed' + (spec.changed.length ? '; ' + moved + ' of ' + spec.changed.length + ' changed on purpose' : ''));
  }

  /* ---- the rule itself: the vendored separation() ---- */
  {
    const LS = require(path.join(ROOT, 'looksync', 'look-sync.js'));
    let ok = 0;
    for (const v of RUN) {
      const r = LS.separation(v.samples, v.dim, v.theme);
      const good = r.alpha === v.alpha && r.sep === v.sep && Math.abs(r.S - v.S) <= 1e-6;
      if (good) ok++;
      check(good, L + ' separation(): ' + v.theme + ' "' + v.name + '"', { want: [v.alpha, v.sep, v.S], got: [r.alpha, r.sep, r.S] });
    }
    check(ok === COUNT, L + ' separation(): all ' + COUNT + ' vectors', ok);
    for (const k of Object.keys(FIX.separate)) check(LS.SEPARATE[k] === FIX.separate[k], L + ': SEPARATE.' + k + ' is the fixture\'s', [LS.SEPARATE[k], FIX.separate[k]]);
  }

  /* ---- Quartz's path: brightcheck.js in node, and wash.browser.js -> brightcheck.js -> frost.js in a page ---- */
  {
    for (const m of ['brightcheck.js', 'frost.js', 'looksync/look-sync.js']) delete require.cache[require.resolve(path.join(ROOT, m))];
    const B = require(path.join(ROOT, 'brightcheck.js'));
    const LSN = require(path.join(ROOT, 'looksync', 'look-sync.js'));
    const ctx = { console, Math, JSON, Number, Array, Object, isFinite, Uint8ClampedArray };
    ctx.window = ctx; ctx.self = ctx;
    vm.createContext(ctx);
    for (const f of ['looksync/wash.browser.js', 'brightcheck.js', 'frost.js']) vm.runInContext(read(f), ctx, { filename: f });
    const PF = ctx.Frost, LIFT = ctx.LookWash.LIFT;
    check(ctx.BrightCheck.separates === true && B.separates === true, L + ': brightcheck.js finds panelLift\'s separation in the page and in node');
    function paint(samples, k) {
      const cols = LIFT.cols, rows = LIFT.rows, w = cols * k, h = rows * k, px = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const s = samples[Math.floor(x / k) * rows + Math.floor(y / k)], q = (y * w + x) * 4;
        px[q] = s[0]; px[q + 1] = s[1]; px[q + 2] = s[2]; px[q + 3] = 255;
      }
      return { w, h, px };
    }
    let ok = 0, bad = 0, inside = 0;
    for (const v of RUN) {
      const bmp = paint(v.samples, 6);
      const geo = { ox: 0, oy: 0, cw: bmp.w, ch: bmp.h }, rect = { x: 0, y: 0, w: bmp.w, h: bmp.h };
      const page = PF.liftFromPixels(bmp, geo, rect, v.dim, true, v.theme);
      const node = B.filmFor(v.samples, v.dim, true, v.theme);
      let good;
      if (ranged(LSN, v.dim)) {
        inside++;
        good = page.alpha === v.alpha && page.sep === v.sep && node.alpha === v.alpha && node.sep === v.sep &&
          page.separate === 'on' && node.separate === 'on' && node.sepRgb.join() === (v.theme === 'light' ? SHADE : WHITE);
      } else {
        // a Dim Quartz never paints: the check alone, sep 0, and the answer says why
        good = page.sep === 0 && node.sep === 0 && node.alpha === node.base && /^off: the Dim .* is outside 0\.20 to 0\.90$/.test(node.separate);
      }
      if (good) ok++; else bad++;
      check(good, L + ' Quartz path: ' + v.theme + ' "' + v.name + '" (Dim ' + v.dim + ')', { want: [v.alpha, v.sep], page: [page.alpha, page.sep, page.separate], node: [node.alpha, node.sep, node.separate] });
    }
    check(ok + bad === COUNT && inside > 0, L + ' Quartz path: ran exactly ' + COUNT + ' vectors (' + inside + ' at a Dim Quartz paints)', { n: ok + bad, inside });
    console.log(L + " through Quartz's path (brightcheck.js, frost.js): " + ok + ' passed, ' + bad + ' failed');
  }
}

for (const spec of FIXTURES) runFixture(spec);

console.log('separation-vectors: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
