/* VENDORED from ~/look-sync commit 105c045 (look-sync.js).
   Do not edit this copy: change ~/look-sync, run its tests, then `node looksync/vendor.js <commit>`. */
'use strict';
/*
 * look-sync.js - one shared look file for Helm, Quartz and Mantle.
 * Spec: CONTRACT.md (sections 2, 3, 5) plus the user's answers of 2026-10-10.
 * Zero dependencies (Node built-ins only), CommonJS. Each app VENDORS (copies)
 * this file; do not edit a vendored copy, change it here and re-copy.
 *
 * Store: %APPDATA%\look-sync\look.json (override: opts.dir or env LOOK_SYNC_DIR).
 *
 *   const LS = require('./look-sync');
 *   const sync = LS.create({ app: 'helm', enabled: true, local: () => ({ theme, accent, glass }) });
 *   sync.on('status',  s => ...)  // { state: ok|missing|corrupt|newer|off|error, reason, rev, by, at, skipped }
 *                                 //   recovered: 'corrupt' on the ok right after a damaged file was moved aside and re-seeded
 *   sync.on('apply',   e => ...)  // { changes: { theme?, accent?, glass? }, by, rev, cause: remote|adopt|seed }
 *   sync.on('desktop', d => ...)  // the desktop record (or null) + reason; delivered even while sync is OFF
 *   sync.start();                 // read (seed if missing), then watch the folder
 *   await sync.publish('theme', 'light');   // -> { ok, rev, reason }   (never throws)
 *   await sync.setEnabled(false|true);      // the per-app switch, section 5
 *   sync.readOnlyNow();           // -> reason while a newer-schema file is on disk NOW, else null
 *   sync.refresh();               // call on window focus and on resume from sleep
 *   sync.close();
 *   LS.washAlpha(look, desktop, theme)    // v1 tint over the painted desktop (kept for apps not yet on v2)
 *   LS.panelLift(look, theme, samples)    // v2 islands look: one panel's film, the same in every app
 *   LS.frostKind(w, h), LS.liftPoints(x, y, w, h), LS.liftAlpha(samples, dim, theme), LS.FROST, LS.LIFT
 *   LS.separation(samples, dim, theme), LS.SEPARATE   // v2.3: islands stand out (opt-in, panelLift opts.separate)
 *
 * Errors are never thrown out of the stream: every failure becomes a status
 * with a reason, because each app shows that state in its UI.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const SCHEMA = 1;
const FILE = 'look.json';
const FIELDS = ['theme', 'accent', 'glass'];
const APP_NAMES = { helm: 'Helm', quartz: 'Quartz', mantle: 'Mantle' };

// ==== pure (browser-safe): begin ====
// Everything from here to the matching "end" line is plain JS with no
// require() and no reference to anything outside it, so an app may lift it
// into a page script (Quartz's looksync/vendor.js builds wash.browser.js from
// it) and the native port translates it one to one. Keep it that way.

// The first seed: Match Windows (2026-10-14, when the user un-held the light look;
// the 2026-10-10 seed was Dark). Glass (2026-11-11, CONTRACT "sharp painted
// glass + tint override"): blur 0 in both themes (the picture is painted
// sharp) and a lighter dim .30 in both, raised automatically where a picture
// needs it (washAlpha). dimAuto is absent: absent means automatic.
// Dim .20 in both themes (the user, 2026-11-24, the islands look, CONTRACT
// "2026-11-24: the islands look (v2)"); the range stays 0.20-0.90.
const SEED = Object.freeze({
  theme: 'system',
  accent: Object.freeze({ hue: null }),
  glass: Object.freeze({
    dark: Object.freeze({ blurPx: 0, dim: 0.20, panel: 0 }),
    light: Object.freeze({ blurPx: 0, dim: 0.20, panel: 0 }),
    render: 'picture'
  })
});

const RANGES = { blurPx: [0, 64], dim: [0.20, 0.90], panel: [-0.30, 0.15] };

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v, [lo, hi]) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

// The guard's ceiling (Mantle's dark --lg-fill-pop alpha; CONTRACT desktop.guard).
const WASH_CEIL = 0.88;
const r2 = n => Math.round(n * 100) / 100;
const a2 = n => (typeof n === 'number' && Number.isFinite(n) ? n.toFixed(2) : JSON.stringify(n));

/**
 * The tint (wash alpha) every app lays over the painted desktop, worked out
 * the same way everywhere (CONTRACT "2026-11-11: sharp painted glass + tint
 * override").
 *   look    the look values { glass } (or shared()'s { glass: { v } })
 *   desktop the desktop record the app is painting (doc.desktop), or null
 *   theme   'dark' | 'light': the theme in effect (never 'system')
 *   opts    { unusable: 'reason' } when the app can't use this record's
 *           top band right now (it isn't painting this still yet, sync is
 *           off, its own picture shows): automatic then stays at Dim.
 * Manual (glass.<theme>.dimAuto === false): exactly Dim, the guard ignored.
 * Automatic (dimAuto absent or true): max(Dim, desktop.guard.<theme>.alpha)
 * when that guard is valid (an alpha 0..1, worked out for this Dim and blur,
 * at most max(.88, Dim)), else Dim, with the reason.
 * -> { alpha, mode: 'auto'|'manual', raised, guarded, reason, dim, contrast, text }
 *    guarded = Mantle's top band was valid and taken into the max (auto only).
 *    text is the Settings row, e.g. "Automatic: 0.30, raised to 0.46 so text
 *    stays readable over this picture" or "Manual: 0.20". Never throws.
 */
function washAlpha(look, desktop, theme, opts) {
  const t = theme === 'light' ? 'light' : 'dark';
  let glass = isObj(look) ? look.glass : null;
  if (isObj(glass) && isObj(glass.v) && !isObj(glass[t])) glass = glass.v;   // shared() shape
  const g = isObj(glass) && isObj(glass[t]) ? glass[t] : null;
  const seed = SEED.glass[t];
  const dimOk = !!g && num(g.dim, RANGES.dim);
  const dim = dimOk ? g.dim : seed.dim;
  const blur = g && num(g.blurPx, RANGES.blurPx) ? g.blurPx : seed.blurPx;
  const badDim = dimOk ? null
    : 'glass.' + t + '.dim is missing or outside ' + a2(RANGES.dim[0]) + '-' + a2(RANGES.dim[1]) + ', so the default ' + a2(seed.dim);
  if (g && g.dimAuto === false) {
    return { alpha: dim, mode: 'manual', raised: false, guarded: false, dim, contrast: null,
      reason: badDim || 'Dim is set by hand, so the picture never changes it',
      text: 'Manual: ' + a2(dim) + (badDim ? ' (' + badDim + ')' : '') };
  }
  const plain = why => {
    why = badDim ? badDim + '; ' + why : why;
    return { alpha: dim, mode: 'auto', raised: false, guarded: false, dim, contrast: null, reason: why,
      text: 'Automatic: ' + a2(dim) + ', not raised: ' + why };
  };
  const o = isObj(opts) ? opts : {};
  if (typeof o.unusable === 'string' && o.unusable) return plain(o.unusable);
  if (!isObj(desktop)) return plain('no desktop picture from Mantle');
  if (desktop.ok === false) {
    return plain('Mantle has no desktop picture' + (typeof desktop.reason === 'string' && desktop.reason ? ' (' + desktop.reason + ')' : ''));
  }
  if (typeof desktop.still !== 'string' || !desktop.still) return plain("Mantle's desktop record names no picture");
  const gd = desktop.guard;
  if (!isObj(gd)) {
    return plain(typeof desktop.guardReason === 'string' && desktop.guardReason
      ? "Mantle couldn't work out the top band (" + desktop.guardReason + ')'
      : 'Mantle has not published a top band for this picture');
  }
  const e = gd[t];
  if (!isObj(e)) return plain('Mantle has not published the ' + t + ' top band yet');
  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  if (!isNum(e.alpha) || e.alpha < 0 || e.alpha > 1) return plain("Mantle's " + t + ' top band ' + a2(e.alpha) + ' is not an alpha (0-1)');
  if (!isNum(e.dim)) return plain("Mantle's " + t + ' top band names no Dim');
  if (!isNum(e.blurPx)) return plain("Mantle's " + t + ' top band names no blur');
  if (r2(e.dim) !== r2(dim) || r2(e.blurPx) !== r2(blur)) {
    return plain('Mantle worked out the ' + t + ' top band for Dim ' + a2(e.dim) + ' and blur ' + e.blurPx +
      ' px, not this Dim ' + a2(dim) + ' and blur ' + blur + ' px (waiting for Mantle to work it out again)');
  }
  const ceil = Math.max(WASH_CEIL, dim);
  const a = r2(e.alpha);
  if (a > ceil + 1e-9) return plain("Mantle's " + t + ' top band ' + a2(a) + ' is above the ' + a2(ceil) + ' ceiling');
  const contrast = isNum(e.contrast) ? e.contrast : null;
  if (a > dim + 1e-9) {
    return { alpha: a, mode: 'auto', raised: true, guarded: true, dim, contrast,
      reason: 'raised to ' + a2(a) + ' so text stays readable over this picture',
      text: 'Automatic: ' + a2(dim) + ', raised to ' + a2(a) + ' so text stays readable over this picture' };
  }
  const why = badDim ? badDim + '; ' : '';
  return { alpha: dim, mode: 'auto', raised: false, guarded: true, dim, contrast,
    reason: why + 'text already reads over this picture at this Dim',
    text: 'Automatic: ' + a2(dim) + ', ' + why + 'text already reads over this picture at this Dim' };
}

// ---- v2: the islands look (the user, 2026-11-24; CONTRACT "2026-11-24: the islands look (v2)") ----
// Panels show the wallpaper still, dimmed by Dim and blurred by size, at its own
// colours. Two copies are blurred ONCE (not live): 'light' for small chrome and
// 'soft' for big panels. Where the picture behind a panel is too bright for white
// text, the panel gets just enough neutral film (liftAlpha) for its brightest tenth.

// The two pre-blurred copies: blurPx on a bitmapWidth-wide copy of the still
// (about 16 and 40 px on a 1440p screen). A panel is big when its short side is
// at least bigMin px AND its area at least bigArea px² (layout px / DIP).
const FROST = Object.freeze({
  bitmapWidth: 512,
  light: Object.freeze({ blurPx: 6 }),
  soft: Object.freeze({ blurPx: 15 }),
  bigMin: 48,
  bigArea: 20000
});

// The brightness check: a cols x rows grid of samples over the panel.
// Dark theme: the sample at index floor(n * quantile) after sorting brightest
// first (the 5th of 40) is darkened with film rgb in steps of step, up to max,
// until its relative luminance is at most target.
// Light theme (LIGHT.md section 4b): the same index after sorting DARKEST first is
// lightened with light.rgb (#F4F7F8) until its luminance is at least light.target.
// Targets (v2.1, the user 2026-11-24 option (b)): the worst of text-2, ok and down
// reaches 4.5:1 at the floor in both themes, over any hue. Dark 0.066 is set by
// down #FF9D95 (0.163 only covered the main ink); light 0.386 by text-2 (ink .76).
// max .72 is what white at the lowest Dim (.20) needs in dark; black needs .68 in light.
const LIFT = Object.freeze({
  cols: 8, rows: 5, quantile: 0.1,
  rgb: Object.freeze([10, 12, 14]),
  target: 0.066, step: 0.04, max: 0.72,
  light: Object.freeze({ rgb: Object.freeze([244, 247, 248]), target: 0.386 })
});

/** 'soft' for a big panel, else 'light'. w, h: the panel's layout size in px. */
function frostKind(w, h) {
  const ok = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (!ok(w) || !ok(h)) return 'light';
  return Math.min(w, h) >= FROST.bigMin && w * h >= FROST.bigArea ? 'soft' : 'light';
}

/** The cols x rows sample points (cell centres) of a panel at x, y, size w x h. */
function liftPoints(x, y, w, h) {
  const pts = [];
  for (let i = 0; i < LIFT.cols; i++) {
    for (let j = 0; j < LIFT.rows; j++) {
      pts.push({ x: x + ((i + 0.5) / LIFT.cols) * w, y: y + ((j + 0.5) / LIFT.rows) * h });
    }
  }
  return pts;
}

const srgbLin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
/** Relative luminance (WCAG) of [r, g, b] in 0..255. */
function relLum(rgb) {
  return 0.2126 * srgbLin(rgb[0]) + 0.7152 * srgbLin(rgb[1]) + 0.0722 * srgbLin(rgb[2]);
}
const filmOver = (rgb, a, film) => [0, 1, 2].map(k => rgb[k] * (1 - a) + (film || LIFT.rgb)[k] * a);

/**
 * The film alpha for one panel.
 *   samples  [[r, g, b], ...] in 0..255: the panel's liftPoints read from the
 *            blurred copy that panel shows (frostKind), BEFORE Dim
 *   dim      the Dim in effect (0..1); anything else = the seed Dim
 *   theme    'light' = the LIGHT.md 4b lift toward LIFT.light.rgb; anything else = dark
 * What is behind the panel is the copy times (1 - dim): Dim is a black wash in
 * both themes.
 * -> 0, or a multiple of step up to max (2 decimals). 0 when no sample is
 *    usable (the panel stays pure blur). Never throws.
 */
function liftAlpha(samples, dim, theme) {
  const light = theme === 'light';
  const d = typeof dim === 'number' && Number.isFinite(dim) && dim >= 0 && dim <= 1 ? dim : SEED.glass.dark.dim;
  const ch = v => (typeof v === 'number' && Number.isFinite(v) ? Math.min(255, Math.max(0, v)) : null);
  const keep = 1 - d;
  const seen = [];
  if (Array.isArray(samples)) {
    for (const s of samples) {
      if (!Array.isArray(s) || s.length < 3) continue;
      const rgb = [ch(s[0]), ch(s[1]), ch(s[2])];
      if (rgb.includes(null)) continue;
      const dimmed = rgb.map(v => v * keep);
      seen.push({ rgb: dimmed, l: relLum(dimmed) });
    }
  }
  if (!seen.length) return 0;
  seen.sort(light ? (p, q) => p.l - q.l : (p, q) => q.l - p.l);   // light: darkest first
  const pick = seen[Math.floor(seen.length * LIFT.quantile)].rgb;
  const at = k => Math.round(k * LIFT.step * 100) / 100;
  const short = light
    ? a => relLum(filmOver(pick, a, LIFT.light.rgb)) < LIFT.light.target
    : a => relLum(filmOver(pick, a)) > LIFT.target;
  let n = 0;
  while (at(n) < LIFT.max && short(at(n))) n++;
  return Math.min(LIFT.max, at(n));
}

// v2.3 (CONTRACT "v2.3: separation"; proto/designs apps-r3/SEPARATION.md 6051417): an island also
// stands out from the picture under it. P = the median sample (index n/2 darkest first, after the dim); I = P under
// the brightness-check film. If S = ratio(L(I), L(P)) < target, the island moves AWAY from the picture: in dark a
// white lift (only where the check left it untouched and L(P) <= splitDark), else the dark film goes on past its
// stop; in light the #F4F7F8 lift goes on (where it already lifted, or L(P) <= splitLight), else a #0A0C0E shade.
// The lift/shade never lets the guard sample (the check's own pick) cross the check's text target. If the lift/shade
// stops short of the target, the film goes on instead when that separates more (fallback); if the film ends at its cap
// still short, the lift/shade goes on top of it, keeping the best S (second fallback). FROZEN at 6051417.
// v2.4 DRAFT (CONTRACT "v2.4: continuous separation"): the two rows no longer switch at one point. The lift/shade row
// alone (no jump to the film fallback) blends into the film rows across a band past the split and as the check's own
// film grows, so one grey of picture moves each layer by at most one step of its grid.
const SEPARATE = Object.freeze({
  target: 1.30, splitDark: 0.039, splitLight: 0.55, step: 0.02, max: 0.16,
  bandDark: 0.5, bandLight: 0.1, bandCheck: 0.12, bandGain: 0.2,   // v2.4: the blend bands (CONTRACT "v2.4: continuous separation")
  white: Object.freeze([255, 255, 255]), shade: Object.freeze([10, 12, 14])
});
const lumRatio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/**
 * The separation step for one panel, on top of liftAlpha.
 *   samples, dim, theme  as liftAlpha
 * -> { alpha, sep, sepRgb, LP, LI, S }: alpha = the film (dark #0A0C0E, light #F4F7F8) to lay instead of
 *    liftAlpha's (equal to it, or more); sep = the alpha of sepRgb laid over that (dark white lift, light
 *    #0A0C0E shade; 0 = none); LP, LI = the luminances of P and of the finished island; S their ratio.
 *    No usable sample -> { alpha 0, sep 0, LP/LI/S null }. Never throws.
 */
function separation(samples, dim, theme) {
  const light = theme === 'light';
  const d = typeof dim === 'number' && Number.isFinite(dim) && dim >= 0 && dim <= 1 ? dim : SEED.glass.dark.dim;
  const ch = v => (typeof v === 'number' && Number.isFinite(v) ? Math.min(255, Math.max(0, v)) : null);
  const seen = [];
  if (Array.isArray(samples)) {
    for (const s of samples) {
      if (!Array.isArray(s) || s.length < 3) continue;
      const rgb = [ch(s[0]), ch(s[1]), ch(s[2])];
      if (rgb.includes(null)) continue;
      const dimmed = rgb.map(v => v * (1 - d));
      seen.push({ rgb: dimmed, l: relLum(dimmed) });
    }
  }
  const sepRgb = (light ? SEPARATE.shade : SEPARATE.white).slice();
  if (!seen.length) return { alpha: 0, sep: 0, sepRgb, LP: null, LI: null, S: null };
  const asc = seen.slice().sort((p, q) => p.l - q.l);
  const P = asc[Math.floor(asc.length / 2)].rgb;
  const guard = (light ? asc : seen.slice().sort((p, q) => q.l - p.l))[Math.floor(seen.length * LIFT.quantile)].rgb;
  const filmRgb = light ? LIFT.light.rgb : LIFT.rgb;
  const r2 = v => Math.round(v * 100) / 100;
  const island = (c, a, k) => filmOver(filmOver(c, a, filmRgb), k, sepRgb);
  const LP = relLum(P), T = SEPARATE.target;
  const make = (a, k) => { const LI = relLum(island(P, a, k)); return { alpha: a, sep: k, LI, S: lumRatio(LI, LP) }; };
  const guardOk = (a, k) => { const g = relLum(island(guard, a, k)); return light ? g >= LIFT.light.target : g <= LIFT.target; };
  const a0 = liftAlpha(samples, d, theme);
  // the lift (dark white) or shade (light) over film a, best or last step, text contrast first
  const layer = (a, keepBest) => {
    let k = 0, r = make(a, 0), top = null;
    while (r.S < T && k < SEPARATE.max - 1e-9) {
      const next = r2(k + SEPARATE.step);
      if (!guardOk(a, next)) break;                                 // stop one step before the guard would cross
      k = next; r = make(a, k);
      if (!top || r.S > top.S) top = r;
    }
    return keepBest ? top : r;
  };
  const check = make(a0, 0);                                        // (a) the brightness check alone
  // ON: the lift/shade row alone, (a) else (b). v2.4: no jump to the film fallback from here.
  const rowOn = () => (check.S >= T ? check : layer(a0, false));
  // OFF: v2.3's film rows, (a) then (c), then (d) at the cap; the highest S, a tie keeps the earlier
  const rowOff = () => {
    let best = check;
    const consider = r => { if (r.S > best.S) best = r; };
    if (best.S < T) {
      let a = a0, r = make(a, 0);                                   // (c) the film goes on past its stop
      while (r.S < T && a < LIFT.max - 1e-9) { a = Math.min(LIFT.max, r2(a + LIFT.step)); r = make(a, 0); }
      consider(r);
      if (r.S < T && a >= LIFT.max - 1e-9) {                        // (d) at the cap still short: the layer on top
        // v2.4: the layer on top is scaled by what it gains (bandGain of S = the full layer), so (d) fades in and
        // out over a grey or two instead of switching up to .16 at once; known limit "6 steps, worst .04 lift"
        const top = layer(a, true);
        if (top && top.S > r.S) {
          const g = Math.min(1, (top.S - r.S) / SEPARATE.bandGain);
          const k = r2(Math.round(top.sep * g / SEPARATE.step) * SEPARATE.step);
          if (k > 0) best = make(a, k);                             // forced: a scaled-down layer may sit below the full one in S
        }
      }
    }
    return best;
  };
  // v2.4: w = 0 (L(P) on the row's side of the split, and the check left the island alone) is ON; w = 1 (past the
  // band, or the check's film a0 >= bandCheck) is OFF; in between each layer is ON blended into OFF by w, on its grid.
  // The band lies on the film side: dark L(P) from splitDark to splitDark * (1 + bandDark), light from splitLight
  // down to splitLight - bandLight.
  const past = light ? (SEPARATE.splitLight - LP) / SEPARATE.bandLight
    : (LP - SEPARATE.splitDark) / (SEPARATE.splitDark * SEPARATE.bandDark);
  const w = Math.max(Math.min(1, Math.max(0, past)), Math.min(1, a0 / SEPARATE.bandCheck));
  let best;
  if (w <= 0) best = rowOn();
  else if (w >= 1) best = rowOff();
  else {
    const on = rowOn(), off = rowOff();
    const grid = (v, step, max) => Math.min(max, Math.max(0, r2(Math.round(v / step) * step)));
    best = make(grid(on.alpha + w * (off.alpha - on.alpha), LIFT.step, LIFT.max),
      grid(on.sep + w * (off.sep - on.sep), SEPARATE.step, SEPARATE.max));
  }
  const { alpha, sep, LI, S } = best;
  return { alpha, sep, sepRgb, LP, LI, S };
}

/**
 * One panel's film in the theme in effect, with the Settings row.
 *   look     { glass } (or shared()'s { glass: { v } }); theme 'dark' | 'light'
 *   samples  as liftAlpha
 * Check on (glass.<theme>.dimAuto absent or true): alpha = liftAlpha(samples, dim, theme).
 * Check off (dimAuto false): alpha 0; the panel is pure blur over the dimmed picture.
 * film: the neutral to lay at alpha: rgb(10,12,14) in dark, #F4F7F8 in light (LIGHT.md section 4b).
 * An app that has not built its light look yet does not call this in light.
 * opts.separate === true (v2.3, opt-in): alpha comes from separation() and the result adds
 *   sep / sepRgb (the layer over the film; 0 = none). Without it the result is exactly v2.1's.
 * -> { alpha, check: 'on'|'off', dim, film, text[, sep, sepRgb] }. Never throws.
 */
function panelLift(look, theme, samples, opts) {
  const t = theme === 'light' ? 'light' : 'dark';
  let glass = isObj(look) ? look.glass : null;
  if (isObj(glass) && isObj(glass.v) && !isObj(glass[t])) glass = glass.v;   // shared() shape
  const g = isObj(glass) && isObj(glass[t]) ? glass[t] : null;
  const dim = g && num(g.dim, RANGES.dim) ? g.dim : SEED.glass[t].dim;
  const film = (t === 'light' ? LIFT.light.rgb : LIFT.rgb).slice();
  const sepOn = isObj(opts) && opts.separate === true;
  if (g && g.dimAuto === false) {
    const off = { alpha: 0, check: 'off', dim, film, text: 'Brightness check off: Dim ' + a2(dim) + ' only' };
    if (sepOn) { off.sep = 0; off.sepRgb = (t === 'light' ? SEPARATE.shade : SEPARATE.white).slice(); }
    return off;
  }
  const sp = sepOn ? separation(samples, dim, t) : null;
  const alpha = sp ? sp.alpha : liftAlpha(samples, dim, t);
  const did = t === 'light' ? ['lightened', 'dark', 'lighten'] : ['darkened', 'bright', 'darken'];
  const out = { alpha, check: 'on', dim, film,
    text: alpha > 0
      ? 'Brightness check on: Dim ' + a2(dim) + ', ' + did[0] + ' ' + a2(alpha) + ' where the picture is ' + did[1]
      : 'Brightness check on: Dim ' + a2(dim) + ', nothing to ' + did[2] + ' here' };
  if (sp) { out.sep = sp.sep; out.sepRgb = sp.sepRgb; }
  return out;
}
// ==== pure (browser-safe): end ====

function defaultDir() {
  if (process.env.LOOK_SYNC_DIR) return process.env.LOOK_SYNC_DIR;
  const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(base, 'look-sync');
}

const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex');
const appName = a => APP_NAMES[a] || String(a || 'another app');

// ---- validation -----------------------------------------------------------

// Returns null when the value is valid, else a short reason.
function checkValue(field, v) {
  if (field === 'theme') return ['system', 'light', 'dark'].includes(v) ? null : 'theme must be system, light or dark';
  if (field === 'accent') {
    if (!isObj(v) || !('hue' in v)) return 'accent must be { hue }';
    if (v.hue === null) return null;
    return Number.isInteger(v.hue) && v.hue >= 0 && v.hue <= 360 ? null : 'accent hue must be null or an integer 0..360';
  }
  if (field === 'glass') {
    if (!isObj(v)) return 'glass must be an object';
    for (const t of ['dark', 'light']) {
      const g = v[t];
      if (!isObj(g)) return 'glass.' + t + ' missing';
      for (const k of Object.keys(RANGES)) {
        if (!num(g[k], RANGES[k])) return 'glass.' + t + '.' + k + ' must be ' + RANGES[k][0] + '..' + RANGES[k][1];
      }
      // Optional (2026-11-11): absent = automatic tint (washAlpha).
      if (g.dimAuto !== undefined && typeof g.dimAuto !== 'boolean') return 'glass.' + t + '.dimAuto must be true or false';
    }
    return ['picture', 'seeThrough'].includes(v.render) ? null : 'glass.render must be picture or seeThrough';
  }
  return 'unknown field ' + field;
}

function checkDesktop(d) {
  if (!isObj(d)) return 'desktop must be an object';
  if (!Number.isInteger(d.rev) || d.rev < 0) return 'desktop.rev must be a whole number';
  if (typeof d.ok !== 'boolean') return 'desktop.ok must be true or false';
  for (const k of ['id', 'type', 'title', 'file', 'still', 'reason']) {
    if (d[k] !== undefined && d[k] !== null && typeof d[k] !== 'string') return 'desktop.' + k + ' must be text or null';
  }
  if (d.stillSize !== undefined && d.stillSize !== null &&
      !(Array.isArray(d.stillSize) && d.stillSize.length === 2 && d.stillSize.every(n => Number.isInteger(n) && n > 0))) {
    return 'desktop.stillSize must be [width, height]';
  }
  return null;
}

// Older-shape fixes. v1 drafts carried wallpaperRequest; the user dropped it
// (pictures are chosen only on the desktop, in Mantle), so it is stripped.
function migrate(doc) {
  if (doc && doc.schema === SCHEMA && 'wallpaperRequest' in doc) {
    doc = Object.assign({}, doc);
    delete doc.wallpaperRequest;
  }
  return doc;
}

// Parse + validate the bytes of look.json. Never throws.
// -> { state: 'ok'|'corrupt'|'newer', doc, skipped: [{field, reason}], reason }
function parse(text) {
  let raw;
  try { raw = JSON.parse(text); } catch (e) {
    return { state: 'corrupt', doc: null, skipped: [], reason: 'not valid JSON (' + e.message + ')' };
  }
  if (!isObj(raw)) return { state: 'corrupt', doc: null, skipped: [], reason: 'top level is not an object' };
  if (!Number.isInteger(raw.schema) || raw.schema < 1) return { state: 'corrupt', doc: null, skipped: [], reason: 'schema is missing' };
  if (raw.schema > SCHEMA) {
    return { state: 'newer', doc: null, skipped: [], schema: raw.schema,
      reason: 'Shared look is from a newer version (schema ' + raw.schema + '); update this app' };
  }
  if (!Number.isInteger(raw.rev) || raw.rev < 0) return { state: 'corrupt', doc: null, skipped: [], reason: 'rev is missing' };
  raw = migrate(raw);
  const doc = { schema: SCHEMA, rev: raw.rev, writer: isObj(raw.writer) ? raw.writer : {}, look: {} };
  const skipped = [];
  const look = isObj(raw.look) ? raw.look : {};
  for (const f of FIELDS) {
    const e = look[f];
    if (e === undefined) continue;
    let why = !isObj(e) ? 'not an object'
      : !Number.isInteger(e.rev) || e.rev < 0 ? 'rev must be a whole number'
      : checkValue(f, e.v);
    if (why) { skipped.push({ field: f, by: isObj(e) ? e.by : undefined, reason: why }); continue; }
    doc.look[f] = { v: clone(e.v), rev: e.rev, by: typeof e.by === 'string' ? e.by : null };
  }
  if (raw.desktop !== undefined && raw.desktop !== null) {
    const why = checkDesktop(raw.desktop);
    if (why) skipped.push({ field: 'desktop', by: raw.desktop && raw.desktop.by, reason: why });
    else doc.desktop = clone(raw.desktop);
  }
  return { state: 'ok', doc, skipped, reason: null };
}

// Read look.json from dir. Never throws.
// -> { state: 'ok'|'missing'|'corrupt'|'newer'|'error', doc, hash, text, skipped, reason }
function read(dir, xfs) {
  xfs = xfs || fs;
  const file = path.join(dir, FILE);
  let buf;
  try { buf = xfs.readFileSync(file); } catch (e) {
    if (e.code === 'ENOENT') return { state: 'missing', doc: null, hash: null, skipped: [], reason: 'no shared look file yet' };
    return { state: 'error', doc: null, hash: null, skipped: [], reason: "Can't read " + file + ': ' + (e.code || e.message), code: e.code };
  }
  const p = parse(buf.toString('utf8'));
  return Object.assign(p, { hash: sha1(buf), text: buf.toString('utf8') });
}

// ---- atomic write ---------------------------------------------------------

const sleep = ms => new Promise(r => setTimeout(r, ms));
const RETRY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

// Write text to dir/look.json via a temp file + rename. Retries the rename on
// EBUSY/EPERM/EACCES (antivirus, a reader holding the file). Never throws.
// -> { ok: true } | { ok: false, code, reason }
async function writeAtomic(dir, text, opts) {
  opts = opts || {};
  const xfs = opts.fs || fs;
  const delays = opts.retryDelays || [50, 100, 200];
  const file = path.join(dir, FILE);
  const tmp = path.join(dir, FILE + '.' + (opts.app || 'app') + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp');
  try {
    xfs.mkdirSync(dir, { recursive: true });
    xfs.writeFileSync(tmp, text);
  } catch (e) {
    try { xfs.unlinkSync(tmp); } catch (_) {}
    return { ok: false, code: e.code, reason: "Can't write " + dir + ': ' + (e.code || e.message) };
  }
  let last;
  for (let i = 0; i <= delays.length; i++) {
    try { xfs.renameSync(tmp, file); return { ok: true, tries: i + 1 }; } catch (e) {
      last = e;
      if (!RETRY_CODES.has(e.code) || i === delays.length) break;
      await sleep(delays[i]);
    }
  }
  try { xfs.unlinkSync(tmp); } catch (_) {}
  return { ok: false, code: last.code, reason: "Can't write " + dir + ': ' + (last.code || last.message) + ' (after ' + (delays.length + 1) + ' tries)' };
}

// ---- the sync instance ----------------------------------------------------

function validLocal(local) {
  const out = {};
  if (!isObj(local)) return out;
  for (const f of FIELDS) if (local[f] !== undefined && !checkValue(f, local[f])) out[f] = clone(local[f]);
  return out;
}

function sameValue(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

function describeChange(field, v) {
  if (field === 'theme') return 'theme changed to ' + ({ system: 'Match Windows', light: 'Light', dark: 'Dark' })[v];
  if (field === 'accent') return v.hue === null ? 'accent back to default' : 'accent hue ' + v.hue;
  return 'glass changed';
}

class LookSync extends EventEmitter {
  constructor(opts) {
    super();
    if (!opts || typeof opts.app !== 'string' || !opts.app) throw new TypeError('look-sync: opts.app is required');
    this.app = opts.app;
    this.instance = opts.instance || crypto.randomUUID();
    this.dir = opts.dir || defaultDir();
    this.file = path.join(this.dir, FILE);
    this.enabled = opts.enabled !== false;
    this.local = typeof opts.local === 'function' ? opts.local : () => ({});
    this.fs = opts.fs || fs;
    this.retryDelays = opts.retryDelays || [50, 100, 200];
    this.debounceMs = opts.debounceMs != null ? opts.debounceMs : 50; // writes are atomic renames: 50 ms coalesces the burst (was 150; the 1 s follow target)
    this.corruptRetryMs = opts.corruptRetryMs != null ? opts.corruptRetryMs : 250;
    this.recheckMs = opts.recheckMs != null ? opts.recheckMs : 1000; // a read still refused after its retries: look again this much later
    this.rewatchDelays = opts.rewatchDelays || [1000, 5000, 30000];
    this.now = opts.now || (() => new Date());

    this.doc = null;          // last good doc seen (validated)
    this.lastHash = null;     // hash of the bytes last handled
    this.lastDocRev = -1;     // highest doc rev seen, to spot a re-seed (rev went down)
    this.applied = {};        // field -> rev applied (or written) by this instance
    this.desktopRev = null;
    this.readOnly = false;    // newer schema on disk
    this.hadFile = false;
    this.watcher = null;
    this.debounce = null;
    this.rewatchTimer = null;
    this.rewatchStep = 0;
    this.recheckTimer = null;
    this.closed = false;
    this.queue = Promise.resolve();
    this._status = { state: this.enabled ? 'missing' : 'off', reason: 'not started', rev: null };
  }

  status() { return Object.assign({}, this._status); }
  desktop() {
    const d = this.doc && this.doc.desktop;
    if (!d) return { record: null, reason: "Mantle hasn't shared a desktop wallpaper yet" };
    return { record: clone(d), reason: d.ok ? null : (d.reason || 'Mantle reported the wallpaper is unavailable') };
  }
  // Read-only RIGHT NOW? Re-reads the file (sync, cheap) instead of trusting the last status, so a newer
  // file that was just deleted or replaced never blocks a change while its watch event is still in flight
  // (or was missed). When it is no longer newer, a check is queued so the status catches up. -> reason | null
  readOnlyNow() {
    if (this.closed) return null;
    const r = read(this.dir, this.fs);
    if (r.state === 'newer') { this.readOnly = true; return r.reason; }
    if (this.readOnly || this._status.state === 'newer') { this.readOnly = false; this.lastHash = null; this._check({}); }
    return null;
  }
  shared() { return this.doc ? clone(this.doc.look) : null; }

  _emitStatus(state, reason, extra) {
    const d = this.doc;
    const s = Object.assign({
      state, reason: reason || null,
      rev: d ? d.rev : null,
      by: d && d.writer ? d.writer.app || null : null,
      at: d && d.writer ? d.writer.at || null : null,
      skipped: []
    }, extra || {});
    if (!this.enabled && state !== 'error' && state !== 'newer') {
      s.state = 'off';
      s.reason = s.reason && state !== 'ok' ? s.reason : "Sync is off; this app keeps its own look";
    }
    this._status = s;
    this.emit('status', s);
  }

  start() {
    if (this.closed) return this;
    this._watch();
    this._check({ startup: true });
    return this;
  }

  close() {
    this.closed = true;
    clearTimeout(this.debounce); clearTimeout(this.rewatchTimer); clearTimeout(this.recheckTimer);
    if (this.watcher) { try { this.watcher.close(); } catch (_) {} this.watcher = null; }
  }

  refresh() { if (!this.closed) this._check({}); }

  // ---- watching ----
  _watch() {
    if (this.closed || this.watcher) return;
    try {
      this.fs.mkdirSync(this.dir, { recursive: true });
      const w = fs.watch(this.dir, { persistent: false }, (ev, name) => this._onEvent(ev, name));
      w.on('error', e => this._lostWatch(e.code || e.message));
      this.watcher = w;
      this.rewatchStep = 0;
      return true;
    } catch (e) {
      this._lostWatch(e.code || e.message);
      return false;
    }
  }

  _onEvent(ev, name) {
    if (this.closed) return;
    // Windows: deleting the watched folder floods 'rename' events carrying the
    // folder's own absolute path. Close at once (no event storm) and re-watch.
    if (name && (path.isAbsolute(String(name)) || /[\\/]/.test(String(name)))) {
      return this._lostWatch('folder was removed');
    }
    if (name && String(name) !== FILE) return; // temp files, stills, bad copies
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this._check({}), this.debounceMs);
  }

  _lostWatch(why) {
    if (this.closed) return;
    if (this.watcher) { try { this.watcher.close(); } catch (_) {} this.watcher = null; }
    clearTimeout(this.debounce);
    if (this.rewatchTimer) return; // already scheduled
    const delays = this.rewatchDelays;
    const ms = delays[Math.min(this.rewatchStep, delays.length - 1)];
    this.rewatchStep++;
    this._emitStatus('error', 'Watching ' + this.dir + ' stopped (' + why + '); retrying in ' + (ms >= 1000 ? ms / 1000 + ' s' : ms + ' ms'));
    this.rewatchTimer = setTimeout(() => {
      this.rewatchTimer = null;
      if (this._watch()) this._check({});
    }, ms);
    if (this.rewatchTimer.unref) this.rewatchTimer.unref();
  }

  _recheckLater() {
    if (this.closed || this.recheckTimer) return;
    this.recheckTimer = setTimeout(() => { this.recheckTimer = null; this._check({}); }, this.recheckMs);
    if (this.recheckTimer.unref) this.recheckTimer.unref();
  }

  // ---- reading + applying ----
  // Coalesce: at most one queued check; it runs on the same queue as writes,
  // so a check never interleaves with a publish, a seed or a recovery.
  _check(ctx) {
    if (this.closed) return Promise.resolve();
    if (this.pendingCtx) { Object.assign(this.pendingCtx, ctx); return this.pendingP; }
    this.pendingCtx = Object.assign({}, ctx);
    this.pendingP = this._serial(() => {
      const c = this.pendingCtx; this.pendingCtx = null;
      return this._checkNow(c);
    });
    return this.pendingP;
  }

  async _checkNow(ctx) {
    if (this.closed) return;
    let r = read(this.dir, this.fs);
    // Windows refuses an open for a moment while a scanner or another app holds the file, or while a
    // replace-rename is landing: the same 50/100/200 ms retries a writer gets, before it is an error.
    for (let i = 0; r.state === 'error' && RETRY_CODES.has(r.code) && i < this.retryDelays.length; i++) {
      await sleep(this.retryDelays[i]);
      if (this.closed) return;
      r = read(this.dir, this.fs);
    }
    if (r.state === 'corrupt') {
      await sleep(this.corruptRetryMs); // a torn read mid-write: retry once
      if (this.closed) return;
      r = read(this.dir, this.fs);
    }
    if (this.closed) return;
    if (r.hash && r.hash === this.lastHash && r.state === 'ok') return; // no-op event

    if (r.state === 'missing') {
      this.lastHash = null; this.readOnly = false; // a deleted newer file no longer makes this app read-only
      if (ctx.startup && this.enabled) return this._seed('first');
      if (this.hadFile) return this._emitStatus('missing', 'Not shared yet: file was removed');
      return this._emitStatus('missing', 'Not shared yet');
    }
    if (r.state === 'error') {
      // Still refused: say so, and look again later, so a change that has already landed is followed
      // late rather than lost (no further watch event comes for it).
      if (RETRY_CODES.has(r.code)) this._recheckLater();
      return this._emitStatus('error', r.reason);
    }
    if (r.state === 'newer') {
      this.readOnly = true; this.lastHash = r.hash; this.hadFile = true;
      return this._emitStatus('newer', r.reason);
    }
    this.readOnly = false;
    if (r.state === 'corrupt') {
      this.lastHash = null;
      if (!this.enabled) return this._emitStatus('corrupt', 'Shared look file is damaged: ' + r.reason);
      return this._recoverCorrupt(r.reason);
    }
    this._take(r, ctx.cause);
  }

  // A good doc arrived (from disk). Loop guard + per-field apply.
  _take(r, cause) {
    const doc = r.doc;
    this.lastHash = r.hash;
    this.hadFile = true;
    if (doc.rev < this.lastDocRev) this.applied = {}; // the file was re-seeded: shared values win again
    this.lastDocRev = doc.rev;
    this.doc = doc;

    // The desktop record is a fact about the screen: delivered even when sync is OFF.
    const d = doc.desktop;
    if (d && d.rev !== this.desktopRev) {
      this.desktopRev = d.rev;
      this.emit('desktop', this.desktop());
    }

    const skipped = r.skipped.map(s => Object.assign({}, s, {
      text: 'Ignored bad ' + s.field + ' value' + (s.by ? ' from ' + appName(s.by) : '') + ': ' + s.reason
    }));
    const own = doc.writer && doc.writer.instance === this.instance;
    if (this.enabled && (!own || cause === 'adopt')) {
      const changes = {};
      for (const f of FIELDS) {
        const e = doc.look[f];
        if (!e) continue;
        if (cause === 'adopt' || !(f in this.applied) || e.rev > this.applied[f]) {
          this.applied[f] = e.rev;
          changes[f] = clone(e.v);
        }
      }
      if (Object.keys(changes).length) {
        this.emit('apply', { changes, by: doc.writer.app || null, rev: doc.rev, cause: cause || 'remote', fromSync: true });
      }
    }
    const reason = skipped.length ? skipped.map(s => s.text).join('; ') : null;
    this._emitStatus('ok', reason, { skipped });
  }

  _baseDoc() {
    return { schema: SCHEMA, rev: Math.max(this.lastDocRev, 0), writer: {}, look: {} };
  }

  async _seed(kind, corruptNote) {
    // kind 'first': the agreed SEED (Match Windows). 'local': this app's values.
    const vals = kind === 'first' ? clone(SEED) : Object.assign(clone(SEED), validLocal(this.local()));
    const doc = this._baseDoc();
    if (this.doc && this.doc.desktop) doc.desktop = clone(this.doc.desktop);
    const rev = doc.rev + 1;
    for (const f of FIELDS) doc.look[f] = { v: vals[f], rev, by: this.app };
    const res = await this._writeDoc(doc, rev);
    if (!res.ok) return this._emitStatus('error', res.reason);
    for (const f of FIELDS) this.applied[f] = rev;
    if (kind === 'first') {
      // This app adopts the seed so all three start on the same look.
      this.emit('apply', { changes: clone(vals), by: this.app, rev, cause: 'seed', fromSync: true });
      return this._emitStatus('ok', 'Look sync started from the shared defaults (Match Windows), seeded by ' + appName(this.app));
    }
    if (corruptNote) {
      // Say the damage once (apps toast a 'corrupt' fallback), then the TRUE state: the file is healthy again,
      // written from this app's values. The reason rides on the 'ok' status until the next change.
      this._emitStatus('corrupt', corruptNote);
      return this._emitStatus('ok', corruptNote, { recovered: 'corrupt' });
    }
    return this._emitStatus('ok', 'Look sync started from ' + appName(this.app) + "'s settings");
  }

  async _recoverCorrupt(why) {
    const ts = this.now().toISOString().replace(/[:.]/g, '-');
    const bad = FILE + '.bad-' + ts;
    let moved = true;
    try { this.fs.renameSync(this.file, path.join(this.dir, bad)); } catch (e) { moved = e.code === 'ENOENT'; }
    if (!moved) return this._emitStatus('corrupt', 'Shared look file is damaged (' + why + ") and couldn't be moved aside; using this app's own look");
    return this._seed('local', 'Shared look file was damaged; restarted from ' + appName(this.app) + "'s settings (old copy: " + bad + ')');
  }

  async _writeDoc(doc, rev) {
    doc.rev = rev;
    doc.writer = { app: this.app, instance: this.instance, pid: process.pid, at: this.now().toISOString() };
    const text = JSON.stringify(doc, null, 2) + '\n';
    const res = await writeAtomic(this.dir, text, { fs: this.fs, retryDelays: this.retryDelays, app: this.app });
    if (res.ok) {
      this.doc = doc; this.lastHash = sha1(Buffer.from(text)); this.lastDocRev = rev; this.hadFile = true;
    }
    return res;
  }

  // ---- writing (serialised per instance) ----
  _serial(fn) {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  // Publish one look field. Call from the app's setter only when the change did
  // NOT come from sync ({fromSync:true} never publishes). -> { ok, rev, reason }
  publish(field, value) {
    return this._serial(async () => {
      if (!FIELDS.includes(field)) return { ok: false, reason: 'unknown field ' + field };
      const bad = checkValue(field, value);
      if (bad) return { ok: false, reason: bad };
      if (!this.enabled) return { ok: false, reason: 'Sync is off' };
      return this._mutate(doc => {
        doc.look[field] = { v: clone(value), rev: doc.rev + 1, by: this.app };
      }, rev => { this.applied[field] = rev; });
    });
  }

  // Mantle only: the desktop wallpaper record. Published even while sync is OFF.
  publishDesktop(record) {
    return this._serial(async () => {
      if (this.app !== 'mantle') return { ok: false, reason: 'only Mantle publishes the desktop record' };
      const rec = Object.assign({}, clone(record), { rev: 0, by: this.app });
      const bad = checkDesktop(rec);
      if (bad) return { ok: false, reason: bad };
      return this._mutate(doc => { rec.rev = doc.rev + 1; doc.desktop = rec; },
        rev => { this.desktopRev = rev; });
    });
  }

  async _mutate(change, after) {
    // Re-read so only the one field changes.
    const r = read(this.dir, this.fs);
    let doc;
    if (r.state === 'newer') {
      this.readOnly = true;
      this._emitStatus('newer', r.reason);
      return { ok: false, reason: r.reason };
    }
    if (r.state === 'error') { this._emitStatus('error', r.reason); return { ok: false, reason: r.reason }; }
    if (r.state === 'ok') {
      doc = r.doc;
      if (doc.rev < this.lastDocRev) this.applied = {};
    } else {
      // missing (re-create from current values) or corrupt (rebuild from the last good doc + local)
      doc = this._baseDoc();
      const vals = Object.assign(clone(SEED), this.doc ? Object.fromEntries(FIELDS.filter(f => this.doc.look[f]).map(f => [f, this.doc.look[f].v])) : {}, this.enabled ? validLocal(this.local()) : {});
      const rev0 = doc.rev + 1;
      if (this.enabled) for (const f of FIELDS) doc.look[f] = { v: vals[f], rev: rev0, by: this.app };
      if (this.doc && this.doc.desktop) doc.desktop = clone(this.doc.desktop);
      doc.rev = rev0;
    }
    change(doc);
    const rev = doc.rev + 1;
    for (const f of FIELDS) if (doc.look[f] && doc.look[f].rev > doc.rev) doc.look[f].rev = rev;
    const res = await this._writeDoc(doc, rev);
    if (!res.ok) { this._emitStatus('error', res.reason); return { ok: false, rev: null, reason: res.reason, code: res.code }; }
    after(rev);
    this.readOnly = false;
    this._emitStatus('ok', null);
    return { ok: true, rev, reason: null };
  }

  // The per-app switch (section 5). Turning ON adopts the shared values (shared wins).
  setEnabled(on) {
    return this._serial(async () => {
      on = !!on;
      if (on === this.enabled) return { ok: true, changed: false };
      this.enabled = on;
      if (!on) { this._emitStatus('off', null); return { ok: true, changed: true }; }
      const r = read(this.dir, this.fs);
      if (r.state === 'missing') { await this._seed('local'); return { ok: true, changed: true }; }
      if (r.state !== 'ok') { this.lastHash = null; await this._checkNow({}); return { ok: true, changed: true }; }
      const before = validLocal(this.local());
      let applied = null;
      const grab = e => { applied = e; };
      this.once('apply', grab);
      this.lastHash = null;
      this._take(r, 'adopt');
      this.removeListener('apply', grab);
      const notes = applied ? Object.keys(applied.changes).filter(f => !(f in before) || !sameValue(before[f], applied.changes[f])).map(f => describeChange(f, applied.changes[f])) : [];
      this._emitStatus('ok', 'Now matching the others' + (notes.length ? ' (' + notes.join(', ') + ')' : ''));
      return { ok: true, changed: true };
    });
  }
}

function create(opts) { return new LookSync(opts); }

module.exports = {
  create, LookSync, read, parse, migrate, writeAtomic, checkValue, checkDesktop,
  washAlpha, defaultDir, SEED, SCHEMA, FILE, FIELDS, RANGES, WASH_CEIL,
  FROST, LIFT, frostKind, liftPoints, relLum, liftAlpha, panelLift, SEPARATE, separation
};
