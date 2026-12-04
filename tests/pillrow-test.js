// tests/pillrow-test.js - pure-node test for the row rule on the Home's pills (run: node tests/pillrow-test.js).
// The design (SEPARATION.md "Rows of same-kind pills share one treatment"): a row of same-kind pills that reads
// as one set (the Saved tiles, the shortcut chips) shares ONE film and ONE separation layer:
//   film = the strongest film any pill in the row needs (light: the strongest lift);
//   layer = the strongest any pill asks for, lowered in .02 steps until every pill still meets its text limit
//           under film + layer (dark: the brightest tenth <= .066; light: the darkest tenth >= .386);
//   every pill gets that one pair; it is worked out again, for the whole row at once, whenever any pill's samples,
//   the Dim, the theme or the row's members change. Cards (the soft frost) keep their own check.
// One summary line: "pillrow: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const F = require(path.join(ROOT, 'frost'));

let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

/* ---- a picture: bright sky everywhere, one dark patch under the third pill ----
   The blurred copy is 64 x 16 px; on screen it covers 640 x 160 (10 screen px per copy px).
   Four Saved-sized pills (100 x 30) sit in one row at y 60. */
const W = 64, H = 16;
function picture(sky, patch, patchX0, patchX1) {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = x >= patchX0 && x < patchX1 ? patch : sky;
    const k = (y * W + x) * 4;
    px[k] = c[0]; px[k + 1] = c[1]; px[k + 2] = c[2]; px[k + 3] = 255;
  }
  return { w: W, h: H, px };
}
const SKY = [210, 215, 220], DARK = [25, 27, 30];
const lum = picture(SKY, DARK, 26, 36);                       // copy x 26..35 = screen 260..359: under pill 3
const geo = { ox: 0, oy: 0, cw: 640, ch: 160 };
const PILLS = [20, 140, 260, 380].map((x) => ({ x, y: 60, w: 100, h: 30 }));
const DIM = 0.2;

const own = (theme, pic, dim, pills) => (pills || PILLS).map((r) => ({
  samples: F.samplesFromPixels(pic || lum, geo, r),
  lift: F.liftFromPixels(pic || lum, geo, r, dim == null ? DIM : dim, true, theme),
}));

/* ---- 1. today: each pill gets its own answer (the bug the rule removes) ---- */
const dark = own('dark');
check(dark.every((m) => m.samples && m.samples.length === 40), 'each pill has its 8 x 5 samples');
const alphas = dark.map((m) => m.lift.alpha), seps = dark.map((m) => m.lift.sep);
check(alphas[2] < alphas[0] && seps[2] > 0 && seps[0] === 0,
  'per pill: the pill over the dark patch gets less film and a separation layer, its neighbours film only',
  { alphas, seps });

/* ---- 2. the row rule exists ---- */
const hasRule = typeof F.rowShare === 'function' && typeof F.groupRows === 'function';
check(hasRule, 'frost.js exports the row rule (rowShare, groupRows)', Object.keys(F).filter((k) => /row/i.test(k)));

// The text limit, as look-sync's separation() guards it: the brightest tenth (dark) / darkest tenth (light) of the
// samples after the Dim, under film a then layer k.
function lin(v) { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
const relLum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const over = (c, a, rgb) => [0, 1, 2].map((i) => c[i] * (1 - a) + rgb[i] * a);
function guardLum(samples, dim, theme, a, k) {
  const light = theme === 'light';
  const seen = samples.map((s) => s.map((v) => v * (1 - dim))).map((rgb) => ({ rgb, l: relLum(rgb) }));
  seen.sort(light ? (p, q) => p.l - q.l : (p, q) => q.l - p.l);
  const g = seen[Math.floor(seen.length * 0.1)].rgb;
  const film = light ? [244, 247, 248] : [10, 12, 14];
  const sep = light ? [10, 12, 14] : [255, 255, 255];
  return relLum(over(over(g, a, film), k, sep));
}
const meets = (l, theme) => (theme === 'light' ? l >= 0.386 - 1e-9 : l <= 0.066 + 1e-9);

function ruleChecks(theme, members, dim, label) {
  if (!hasRule) { check(false, label + ': the row pair (no rule to ask)'); return null; }
  const row = F.rowShare(members, dim, theme);
  const maxA = Math.max.apply(null, members.map((m) => m.lift.alpha));
  const maxK = Math.max.apply(null, members.map((m) => m.lift.sep || 0));
  check(row && row.alpha === maxA, label + ': the row film is the strongest any pill needs', { row, maxA });
  check(row && row.sep >= 0 && row.sep <= maxK + 1e-9 && Math.abs(Math.round(row.sep / 0.02) * 0.02 - row.sep) < 1e-9,
    label + ': the row layer is at most the strongest asked for, on the .02 grid', { row, maxK });
  // every pill meets its text limit under the row pair, or is no worse than it was alone
  const bad = members.filter((m) => {
    const l = guardLum(m.samples, dim, theme, row.alpha, row.sep);
    const alone = guardLum(m.samples, dim, theme, m.lift.alpha, m.lift.sep || 0);
    return !(meets(l, theme) || (theme === 'light' ? l >= alone - 1e-9 : l <= alone + 1e-9));
  });
  check(row && bad.length === 0, label + ': every pill keeps its text limit under the row pair', bad.length);
  // the layer is lowered only as far as needed: one step more would break a pill (or it is the strongest asked)
  if (row && row.sep < maxK - 1e-9) {
    const up = Math.round((row.sep + 0.02) * 100) / 100;
    const breaks = members.some((m) => !meets(guardLum(m.samples, dim, theme, row.alpha, up), theme));
    check(breaks, label + ': the layer stops at the first step every pill can take', { row, up });
  }
  check(row && Array.isArray(row.sepRgb) && row.sepRgb.join() === (theme === 'light' ? '10,12,14' : '255,255,255'),
    label + ': the layer colour is the theme\'s', row && row.sepRgb);
  return row;
}

/* ---- 3. dark: one pair for the row ---- */
const rowDark = ruleChecks('dark', dark, DIM, 'dark');
if (rowDark) {
  check(rowDark.sep === 0, 'dark: the bright neighbours leave no room for the dark pill\'s white lift (readability wins)', rowDark);
}

/* ---- 4. light: one pair for the row ---- */
const light = own('light');
ruleChecks('light', light, DIM, 'light');

/* ---- 5. a row of one keeps its own answer; an all-dark row keeps its lift ---- */
if (hasRule) {
  const one = [dark[2]];
  const r1 = F.rowShare(one, DIM, 'dark');
  check(r1.alpha === dark[2].lift.alpha && r1.sep === dark[2].lift.sep, 'a row of one keeps its own pair', { r1, own: dark[2].lift });
  const night = picture(DARK, DARK, 0, 0);
  const allDark = own('dark', night);
  const r2 = F.rowShare(allDark, DIM, 'dark');
  check(r2.sep === allDark[0].lift.sep && r2.sep > 0, 'a row all over a dark picture keeps its separation layer', { r2, own: allDark[0].lift });
}

/* ---- 6. recompute: the pair follows any member, the Dim and the theme, for the whole row at once ---- */
if (hasRule) {
  const base = F.rowShare(dark, DIM, 'dark');
  const lessBright = F.rowShare(own('dark', picture([150, 152, 155], DARK, 26, 36)), DIM, 'dark');
  check(lessBright.alpha < base.alpha, 'a dimmer picture behind the row lowers the one film', { base, lessBright });
  const moreDim = F.rowShare(own('dark', null, 0.6), 0.6, 'dark');
  check(moreDim.alpha < base.alpha, 'a stronger Dim lowers the one film', { base, moreDim });
  const darkOnly = F.rowShare([dark[2]], DIM, 'dark');
  check(darkOnly.alpha < base.alpha, 'removing the bright pills changes the row\'s pair', { base, darkOnly });
  const added = F.rowShare(dark.concat(own('dark', picture([250, 250, 250], DARK, 0, 0), DIM, [{ x: 500, y: 60, w: 100, h: 30 }])), DIM, 'dark');
  check(added.alpha >= base.alpha, 'adding a pill over a brighter patch can only raise the one film', { base, added });
  check(F.rowShare(light, DIM, 'light').sepRgb.join() !== base.sepRgb.join(), 'the theme picks the other check');
  check(F.rowShare([], DIM, 'dark') === null, 'an empty row has no pair');
}

/* ---- 7. which panels form a row ---- */
if (hasRule) {
  const g = F.groupRows([
    { key: 'saved', kind: 'light' }, { key: 'saved', kind: 'light' }, { key: 'chips', kind: 'light' },
    { key: 'saved', kind: 'light' }, { key: null, kind: 'light' }, { key: 'chips', kind: 'light' },
    { key: 'saved', kind: 'soft' }, { key: 'lone', kind: 'light' },
  ]);
  const norm = g.map((x) => x.join(',')).sort();
  check(norm.join(' | ') === ['0,1,3', '2,5'].sort().join(' | '),
    'rows: same key and small frost only; a card, an unmarked panel and a row of one are left alone', norm);
}

/* ---- 8. the wiring: place() shares the pair, the Home marks its rows ---- */
{
  const frostSrc = fs.readFileSync(path.join(ROOT, 'frost.js'), 'utf8');
  const placeBody = (frostSrc.split('function place()')[1] || '').split('\n  }\n')[0];
  check(/groupRows\(/.test(placeBody) && /rowShare\(/.test(placeBody), 'frost.js place() groups the row panels and gives each row one pair');
  check(/pure\.rows\s*=/.test(frostSrc), 'frost.js offers Frost.rows(selector) for a page to mark its rows');
  const nt = fs.readFileSync(path.join(ROOT, 'newtab.js'), 'utf8');
  check(/Frost\.rows\('\.rtile'\)/.test(nt) && /Frost\.rows\('\.chip'\)/.test(nt), 'the Home marks the Saved tiles and the shortcut chips as rows');
}

console.log('pillrow: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
