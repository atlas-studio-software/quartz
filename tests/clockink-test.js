// tests/clockink-test.js - the Home clock's ink decision (clockink.js decide), pure node.
// The clock-ink spec, sections 1-4: light #EEF6F7 or dark #0F1E21 ink for the whole block (time, AM/PM and
// date on one side); each piece's figure is the 4th-lowest of its 40 contrast ratios; a side's score is its
// lowest piece figure; it changes side only when the other side is better by 0.5:1; the first paint takes the
// better side and a re-drawn block starts on its last one; below a floor (time 3:1, AM/PM and date 4.5:1) a
// scrim in .04 steps up to .48, laid over the same samples, with one log line per change at the cap; the scrim
// never changes the side; with the Brightness check off, light ink and no scrim.
// CLOCKINK_ROOT=<dir> runs it against another tree's clockink.js (a tree without one fails every check).
// CRLF-safe. One summary line: "clockink: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = process.env.CLOCKINK_ROOT ? path.resolve(process.env.CLOCKINK_ROOT) : path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(name, fn) {
  let ok = false, got;
  try { const r = fn(); ok = r === true || (r && r.ok === true); got = r && r.got; } catch (e) { got = 'threw: ' + ((e && e.message) || e); }
  if (ok) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}

const file = path.join(ROOT, 'clockink.js');
let CK = null, src = '', loadErr = '';
try { src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'); CK = require(file); } catch (e) { loadErr = (e && e.code) || String(e); }

const grey = (v, n) => Array.from({ length: n || 40 }, () => [v, v, v]);
const mix = (bad, badN, good) => grey(good, 40 - badN).concat(grey(bad, badN));
const near = (a, b) => Math.abs(a - b) < 1e-9;

// ---- the module ----------------------------------------------------------------------------------------
check('clockink.js loads and exports decide()', () => ({ ok: !!CK && typeof CK.decide === 'function', got: loadErr || undefined }));
check('pure: no require, no DOM, no window in its code', () => {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return { ok: !!src && !/\brequire\s*\(/.test(code) && !/\bdocument\b|\bwindow\b|localStorage|getComputedStyle/.test(code), got: src ? undefined : 'no file' };
});
check('the inks: light #EEF6F7, dark #0F1E21', () => CK.INK.light.join() === '238,246,247' && CK.INK.dark.join() === '15,30,33');
check('the scrims: #0A0C0E behind light ink, #F4F7F8 behind dark', () => CK.SCRIM_RGB.light.join() === '10,12,14' && CK.SCRIM_RGB.dark.join() === '244,247,248');
check('the numbers: step .04, cap .48, floors 3 / 4.5 / 4.5, margin 0.5',
  () => ({ ok: CK.SCRIM_STEP === 0.04 && CK.SCRIM_CAP === 0.48 && CK.FLOOR.time === 3 && CK.FLOOR.period === 4.5 && CK.FLOOR.date === 4.5 && CK.MARGIN === 0.5,
    got: [CK.SCRIM_STEP, CK.SCRIM_CAP, CK.FLOOR, CK.MARGIN] }));

// ---- the figure: the 4th-lowest of 40 ------------------------------------------------------------------
check('figure: the 4th-lowest of 40 ratios', () => {
  const r = Array.from({ length: 40 }, (_, i) => 40 - i);   // 40 .. 1, unsorted order
  return { ok: CK.figure(r) === 4, got: CK.figure(r) };
});
check('figure in a decision: 3 bad samples of 40 do not count, the 4th does', () => {
  const three = CK.decide({ pieces: [{ id: 'date', ground: mix(255, 3, 0) }] });
  const four = CK.decide({ pieces: [{ id: 'date', ground: mix(255, 4, 0) }] });
  return { ok: three.side === 'light' && three.figures.date.light > 15 && four.figures.date.light < 1.2, got: [three.figures, four.figures] };
});

// ---- the side ------------------------------------------------------------------------------------------
check('first paint: a pale ground takes the dark ink', () => {
  const d = CK.decide({ last: null, pieces: [{ id: 'time', ground: grey(225) }, { id: 'date', ground: grey(220) }] });
  return { ok: d.side === 'dark' && d.ink.join() === '15,30,33' && d.scrim === 0 && d.check === 'on', got: d };
});
check('first paint: a dark ground takes the light ink', () => {
  const d = CK.decide({ last: null, pieces: [{ id: 'time', ground: grey(30) }, { id: 'date', ground: grey(35) }] });
  return { ok: d.side === 'light' && d.ink.join() === '238,246,247' && d.scrim === 0, got: d };
});
check("a side's score is its LOWEST piece figure", () => {
  const d = CK.decide({ pieces: [{ id: 'time', ground: grey(30) }, { id: 'date', ground: grey(200) }] });
  const f = d.figures;
  return { ok: near(d.scores.light, Math.min(f.time.light, f.date.light)) && near(d.scores.dark, Math.min(f.time.dark, f.date.dark)), got: d.scores };
});
check('together: time over dark, date over pale -> ONE side for the block, the higher score', () => {
  const d = CK.decide({ pieces: [{ id: 'time', ground: grey(15) }, { id: 'period', ground: grey(15) }, { id: 'date', ground: grey(235) }] });
  const want = d.scores.dark > d.scores.light ? 'dark' : 'light';
  return { ok: typeof d.side === 'string' && d.side === want && Object.keys(d.figures).length === 3 && !('sides' in d), got: { side: d.side, scores: d.scores } };
});

// Two greys: the dark ink better by about 0.3:1 and by about 0.7:1 (found by search, so the check never
// hangs on the exact curve).
function greyWithLead(lo, hi) {
  for (let v = 0; v <= 255; v += 0.25) {
    const lead = CK.ratio(CK.INK.dark, [v, v, v]) - CK.ratio(CK.INK.light, [v, v, v]);
    if (lead > lo && lead < hi) return v;
  }
  return null;
}
check('hysteresis: dark better by < 0.5:1 keeps the last light side', () => {
  const v = greyWithLead(0.2, 0.4);
  const d = CK.decide({ last: { side: 'light' }, pieces: [{ id: 'time', ground: grey(v) }] });
  return { ok: v != null && d.side === 'light' && d.scores.dark > d.scores.light && /kept/.test(d.reason), got: { v, d } };
});
check('hysteresis: dark better by >= 0.5:1 switches from light', () => {
  const v = greyWithLead(0.6, 0.9);
  const d = CK.decide({ last: { side: 'light' }, pieces: [{ id: 'time', ground: grey(v) }] });
  return { ok: v != null && d.side === 'dark', got: { v, d } };
});
check('hysteresis the other way: light better by < 0.5:1 keeps the last dark side', () => {
  let v = null;
  for (let x = 0; x <= 255 && v == null; x += 0.25) {
    const lead = CK.ratio(CK.INK.light, [x, x, x]) - CK.ratio(CK.INK.dark, [x, x, x]);
    if (lead > 0.2 && lead < 0.4) v = x;
  }
  const d = CK.decide({ last: { side: 'dark' }, pieces: [{ id: 'time', ground: grey(v) }] });
  return { ok: v != null && d.side === 'dark' && d.scores.light > d.scores.dark, got: { v, d } };
});
check('first paint has no last side: it takes the better side even by a hair', () => {
  const v = greyWithLead(0.2, 0.4);
  const d = CK.decide({ last: null, pieces: [{ id: 'time', ground: grey(v) }] });
  return { ok: v != null && d.side === 'dark', got: d.side };
});
check('a re-drawn block (no ground yet) starts on its last side', () => {
  const d = CK.decide({ last: { side: 'dark' }, pieces: [] });
  const e = CK.decide({ last: null, pieces: [] });
  return { ok: d.side === 'dark' && d.scrim === 0 && e.side === 'light' && e.scrim === 0, got: [d, e] };
});

// ---- the scrim -----------------------------------------------------------------------------------------
check('above every floor nothing is painted', () => {
  const d = CK.decide({ pieces: [{ id: 'time', ground: grey(20) }, { id: 'date', ground: grey(20) }] });
  return { ok: d.scrim === 0 && d.met && !d.capped && d.log === null, got: d };
});
check('below a floor: the smallest .04 step that brings EVERY piece to its floor, over the same samples', () => {
  // Kept on the light side over a mid grey where dark leads by < 0.5:1: the date (4.5:1) misses there.
  const v = greyWithLead(0.2, 0.4);
  const g = grey(v);
  const d = CK.decide({ last: { side: 'light' }, pieces: [{ id: 'time', ground: g }, { id: 'date', ground: g }] });
  const fig = (a) => CK.ratio(CK.INK.light, [v * (1 - a) + 10 * a, v * (1 - a) + 12 * a, v * (1 - a) + 14 * a]);
  const steps = Math.round(d.scrim / 0.04);
  return { ok: d.side === 'light' && d.scrim > 0 && near(d.scrim, Math.round(steps * 0.04 * 100) / 100) && fig(d.scrim) >= 4.5 &&
    fig(Math.round((steps - 1) * 0.04 * 100) / 100) < 4.5 && d.met && !d.capped && d.figures.date.scrimmed >= 4.5, got: d };
});
check('the dark ink gets the #F4F7F8 scrim', () => {
  const g = grey(120);
  const d = CK.decide({ last: { side: 'dark' }, pieces: [{ id: 'date', ground: g }] });
  return { ok: d.side === 'dark' && d.scrim > 0 && d.scrimRgb.join() === '244,247,248', got: d };
});
check('the scrim never changes the side', () => {
  // Dark better by ~0.3:1, so a light last side is kept; light misses the date floor there.
  const v = greyWithLead(0.2, 0.4);
  const d = CK.decide({ last: { side: 'light' }, pieces: [{ id: 'date', ground: grey(v) }] });
  return { ok: v != null && d.side === 'light' && d.scrim > 0 && d.scrimRgb.join() === '10,12,14', got: d };
});
check('the cap: .48, floor still missed -> capped, one log line', () => {
  // AM/PM over black, the date over white: the block takes dark, and the AM/PM cannot reach 4.5:1 by .48.
  const d = CK.decide({ last: null, pieces: [{ id: 'period', ground: grey(0) }, { id: 'date', ground: grey(255) }] });
  return { ok: d.side === 'dark' && d.scrim === 0.48 && d.capped && !d.met && typeof d.log === 'string' && /cap 0\.48/.test(d.log) && /period/.test(d.log), got: d };
});
check('the cap: the same capped decision again writes no second line', () => {
  const pieces = [{ id: 'period', ground: grey(0) }, { id: 'date', ground: grey(255) }];
  const first = CK.decide({ last: null, pieces });
  const again = CK.decide({ last: first, pieces });
  return { ok: first.log && again.capped && again.log === null, got: [first.log, again.log] };
});
check('the cap: a change at the cap (other pieces short) writes a new line', () => {
  const first = CK.decide({ last: null, pieces: [{ id: 'period', ground: grey(0) }, { id: 'date', ground: grey(255) }] });
  // the same block with a second piece short at the cap (a time held to 4.5:1 here, so it misses too)
  const next = CK.decide({ last: first, pieces: [{ id: 'period', ground: grey(0) }, { id: 'time', floor: 4.5, ground: grey(0) }, { id: 'date', ground: grey(255) }] });
  return { ok: next.capped && typeof next.log === 'string' && next.logKey !== first.logKey, got: [first.logKey, next.logKey, next.log] };
});
check('scrim steps run from 0: a met block at 0 never gets .04', () => {
  const d = CK.decide({ pieces: [{ id: 'date', ground: grey(250) }] });
  return { ok: d.side === 'dark' && d.scrim === 0, got: d };
});

// ---- the switch ----------------------------------------------------------------------------------------
check('Brightness check off: light ink, no scrim, whatever the ground', () => {
  const d = CK.decide({ check: false, last: { side: 'dark' }, pieces: [{ id: 'time', ground: grey(250) }, { id: 'date', ground: grey(250) }] });
  return { ok: d.side === 'light' && d.ink.join() === '238,246,247' && d.scrim === 0 && d.check === 'off' && /off/.test(d.reason), got: d };
});

// ---- the ground ----------------------------------------------------------------------------------------
check('groundOf with no wash colour: picture x (1 - Dim) (black), then the top shade over it', () => {
  const a = CK.groundOf([200, 100, 50], 0.2, 0, null);
  const b = CK.groundOf([200, 100, 50], 0.2, 0.28, [8, 10, 12]);
  return { ok: near(a[0], 160) && near(a[1], 80) && near(a[2], 40) && near(b[0], 160 * 0.72 + 8 * 0.28) && near(b[2], 40 * 0.72 + 12 * 0.28), got: [a, b] };
});
// The wash as Quartz paints it (tokens.css --wash-rgb 9 10 11 at the Dim, backdrop.css .bg-wash):
// source-over of rgb(9 10 11 / Dim) on the picture = picture x (1 - Dim) + rgb(9,10,11) x Dim.
const WASH = [9, 10, 11];
for (const d of [0, 0.5, 0.8]) {
  check('groundOf: a flat picture at Dim ' + d + ' is the painted colour (picture x (1 - Dim) + rgb(9,10,11) x Dim)', () => {
    const pic = [200, 120, 40];
    const got = CK.groundOf(pic, d, 0, null, WASH);
    const want = pic.map((c, i) => c * (1 - d) + WASH[i] * d);
    return { ok: got.every((v, i) => near(v, want[i])) && (d > 0 || got.join() === pic.join()), got: { got, want } };
  });
}
check('groundOf: the wash goes under the top shade, the shade over it', () => {
  const got = CK.groundOf([200, 120, 40], 0.5, 0.28, [8, 10, 12], WASH);
  const washed = [200 * 0.5 + 9 * 0.5, 120 * 0.5 + 10 * 0.5, 40 * 0.5 + 11 * 0.5];
  const want = washed.map((c, i) => c * 0.72 + [8, 10, 12][i] * 0.28);
  return { ok: got.every((v, i) => near(v, want[i])), got: { got, want } };
});
check('the painted wash changes the side near the margin: grey 144 at Dim .20, last side dark', () => {
  // Over black the light ink leads by 0.69:1 and the block switches to light; over the painted
  // rgb(9,10,11) wash it leads by 0.47:1, inside the 0.5:1 margin, so the block stays dark.
  const pieces = (w) => [{ id: 'time', ground: grey(144).map((s) => CK.groundOf(s, 0.2, 0, null, w)) },
    { id: 'date', ground: grey(144).map((s) => CK.groundOf(s, 0.2, 0, null, w)) }];
  const black = CK.decide({ last: { side: 'dark' }, pieces: pieces(null) });
  const painted = CK.decide({ last: { side: 'dark' }, pieces: pieces(WASH) });
  return { ok: black.side === 'light' && painted.side === 'dark' && black.scores.light - black.scores.dark >= 0.5 &&
    painted.scores.light - painted.scores.dark < 0.5 && painted.scores.light > painted.scores.dark, got: { black: black.scores, painted: painted.scores } };
});
check('the painted wash changes the first paint: grey 150 at Dim .20 reads dark, not light', () => {
  const pieces = (w) => [{ id: 'time', ground: grey(150).map((s) => CK.groundOf(s, 0.2, 0, null, w)) },
    { id: 'date', ground: grey(150).map((s) => CK.groundOf(s, 0.2, 0, null, w)) }];
  const black = CK.decide({ last: null, pieces: pieces(null) }), painted = CK.decide({ last: null, pieces: pieces(WASH) });
  return { ok: black.side === 'light' && painted.side === 'dark', got: { black: [black.side, black.scores], painted: [painted.side, painted.scores] } };
});
check('a piece with no samples is left out (an empty AM/PM)', () => {
  const d = CK.decide({ pieces: [{ id: 'time', ground: grey(30) }, { id: 'period', ground: [] }, { id: 'date', ground: grey(30) }] });
  return { ok: !('period' in d.figures) && d.side === 'light', got: Object.keys(d.figures) };
});
check('bad input never throws', () => {
  const d1 = CK.decide(null), d2 = CK.decide({ pieces: [{ id: 'time', ground: [[NaN, 1, 2], 'x', null] }] });
  return d1.side === 'light' && d2.side === 'light' && d2.scrim === 0;
});

// ---- the fade (fadeFor) -----------------------------------------------------------------------------------
check('fade: a picture swapped onto a sharp layer already showing takes the normal 200 ms', () => {
  const ms = CK.fadeFor({ first: false, sharpBefore: true, sharpNow: true });
  return { ok: ms === 200 && CK.FADE.normal === 200, got: ms };
});
check("fade: the sharp layer's first appearance (off at the last decision, on now) takes its own 280 ms", () => {
  const ms = CK.fadeFor({ first: false, sharpBefore: false, sharpNow: true });
  return { ok: ms === 280 && CK.FADE.sharpIn === 280, got: ms };
});
check('fade: the first decision that reads the picture lands at once, the sharp layer appearing or not', () => {
  const a = CK.fadeFor({ first: true, sharpBefore: false, sharpNow: true }), b = CK.fadeFor({ first: true, sharpBefore: null, sharpNow: true });
  return { ok: a === 0 && b === 0, got: [a, b] };
});
check('fade: no sharp layer, the layer going, or not told (an older chrome) = the normal 200 ms', () => {
  const got = [CK.fadeFor({ sharpBefore: false, sharpNow: false }), CK.fadeFor({ sharpBefore: true, sharpNow: false }),
    CK.fadeFor({ sharpBefore: null, sharpNow: true }), CK.fadeFor({}), CK.fadeFor(null)];
  return { ok: got.every((ms) => ms === 200), got };
});

console.log('clockink: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
