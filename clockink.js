/* ============================================================
   clockink.js - the Home clock's ink from the picture under it: light or
   dark ink for the whole block (time, AM/PM, date), and a soft scrim behind
   it only where the chosen ink still misses its contrast floor.

   The rule is the Product Designer's clock-ink spec (sections 1-4), built on
   look-sync's top-bar rule: each piece reads the ground under its own box,
   the block shares one side, and a 0.5:1 margin stops it flipping.

   PURE: numbers in, a decision out. No DOM, no require, no state, never
   throws, so the same file can move into look-sync for other apps unchanged.
   newtab.js does the sampling and the painting.

     decide({ check, last, pieces }) -> decision
       check   false = the Brightness check is off: light ink, no scrim
               (the look from before this rule). Anything else = on.
       last    the previous decision for this block ({ side, logKey }), or
               null on the first paint.
       pieces  [{ id, floor, ground: [[r, g, b], ...] }, ...]: each piece's
               8 x 5 samples (0..255) of what is drawn under its ink box
               WITHOUT the text (the picture as laid, the Dim, the app's own
               layers: groundOf below). A piece with no samples is left out
               (an empty AM/PM in a 24-hour locale).
     -> { side: 'light' | 'dark', ink: [r, g, b], scrim: 0..CAP,
          scrimRgb: [r, g, b], capped, met, scores: { light, dark },
          figures: { <id>: { light, dark, scrimmed } }, check, reason,
          logKey, log }
       log is one line when the decision lands at the cap and the last one
       did not land there the same way (logKey), else null: one line per
       change, never one per re-decide.

     groundOf(rgb, dim, shadeAlpha, shadeRgb, washRgb) -> [r, g, b]
       one sample of the ground as the app paints it: the Dim's wash over
       the picture, picture x (1 - Dim) + washRgb x Dim (Quartz: its
       --wash-rgb, 9 10 11; none given = black), then the app's own layer
       over it (the desktop's top shade) at shadeAlpha.
     ratio(rgbA, rgbB) -> the WCAG contrast ratio of two opaque colours.
     figure(ratios) -> the piece's figure: the worst tenth (RANK).
     fadeFor({ first, sharpBefore, sharpNow }) -> ms
       how long the ink's change takes. 0 for the first decision that reads
       the picture (the block is only appearing). FADE.sharpIn (280, the
       sharp picture's own fade-in, backdrop.css bg-home-in) when the sharp
       layer was off at the last decision and is on now: it is fading in
       with this change. Anything else FADE.normal (200, --dur-slow): a new
       picture swapped onto a sharp layer already showing has no fade of its
       own, so the ink takes the normal one. sharpBefore / sharpNow are
       true, false, or anything else = not known (an older chrome).
   ============================================================ */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ClockInk = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* Section 1: the inks, the same in both themes. */
  var INK = { light: [238, 246, 247], dark: [15, 30, 33] };       // #EEF6F7, #0F1E21
  /* Section 4: the scrim behind each ink (the film colour, the lift colour). */
  var SCRIM_RGB = { light: [10, 12, 14], dark: [244, 247, 248] }; // #0A0C0E, #F4F7F8
  var SCRIM_STEP = 0.04;
  var SCRIM_CAP = 0.48;
  /* Section 4: time is large text; the date and AM/PM are held to 4.5:1. */
  var FLOOR = { time: 3, period: 4.5, date: 4.5 };
  /* Section 3: change side only when the other side is better by this much. */
  var MARGIN = 0.5;
  /* Section 3: a piece's figure is the 4th-lowest of its 40 ratios (index 3
     sorted lowest first): the worst tenth. For another count, the last
     sample inside its lowest tenth. */
  var RANK_OF_40 = 3;
  /* The ink's fade: the sharp layer's own fade-in, or the normal one. */
  var FADE = { sharpIn: 280, normal: 200 };

  function lin(v) { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
  function lum(rgb) { return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]); }
  function ratio(a, b) {
    var la = lum(a), lb = lum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  function over(rgb, a, film) {
    return [rgb[0] * (1 - a) + film[0] * a, rgb[1] * (1 - a) + film[1] * a, rgb[2] * (1 - a) + film[2] * a];
  }
  function ch(v) { return typeof v === 'number' && isFinite(v) ? Math.min(255, Math.max(0, v)) : null; }
  function clean(s) {
    if (!s || s.length < 3) return null;
    var c = [ch(s[0]), ch(s[1]), ch(s[2])];
    return c[0] == null || c[1] == null || c[2] == null ? null : c;
  }
  function at(n) { return Math.round(n * SCRIM_STEP * 100) / 100; }
  function r2(v) { return Math.round(v * 100) / 100; }

  function rankOf(n) { return n === 40 ? RANK_OF_40 : Math.max(0, Math.ceil(n * 0.1) - 1); }

  /** The worst tenth of a piece's ratios. */
  function figure(ratios) {
    if (!ratios || !ratios.length) return 0;
    var s = ratios.slice().sort(function (p, q) { return p - q; });
    return s[Math.min(s.length - 1, rankOf(s.length))];
  }

  /** One sample of the ground: the Dim's wash over the picture, the app's own layer over that. */
  function groundOf(rgb, dim, shadeAlpha, shadeRgb, washRgb) {
    var c = clean(rgb) || [0, 0, 0];
    var d = typeof dim === 'number' && isFinite(dim) ? Math.min(1, Math.max(0, dim)) : 0;
    var g = over(c, d, clean(washRgb) || [0, 0, 0]);
    var a = typeof shadeAlpha === 'number' && isFinite(shadeAlpha) ? Math.min(1, Math.max(0, shadeAlpha)) : 0;
    return a > 0 && clean(shadeRgb) ? over(g, a, clean(shadeRgb)) : g;
  }

  /** A piece's figure for one ink, with the scrim at alpha a laid over its samples. */
  function figureFor(ground, side, a) {
    var ink = INK[side], film = SCRIM_RGB[side], out = [];
    for (var i = 0; i < ground.length; i++) out.push(ratio(ink, a > 0 ? over(ground[i], a, film) : ground[i]));
    return figure(out);
  }

  function result(side, scrim, extra) {
    var d = {
      side: side, ink: INK[side].slice(), scrim: scrim, scrimRgb: SCRIM_RGB[side].slice(),
      capped: false, met: true, scores: { light: null, dark: null }, figures: {},
      check: 'on', reason: '', logKey: '', log: null,
    };
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) d[k] = extra[k];
    return d;
  }

  function decide(input) {
    var o = input && typeof input === 'object' ? input : {};
    if (o.check === false) {
      return result('light', 0, { check: 'off', reason: 'the Brightness check is off, so the clock keeps the light ink with no scrim' });
    }
    var pieces = [];
    var list = Array.isArray(o.pieces) ? o.pieces : [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || typeof p.id !== 'string') continue;
      var g = [];
      var raw = Array.isArray(p.ground) ? p.ground : [];
      for (var j = 0; j < raw.length; j++) { var c = clean(raw[j]); if (c) g.push(c); }
      if (!g.length) continue;
      var floor = typeof p.floor === 'number' && isFinite(p.floor) ? p.floor : (FLOOR[p.id] || FLOOR.date);
      pieces.push({ id: p.id, floor: floor, ground: g });
    }
    var last = o.last && (o.last.side === 'light' || o.last.side === 'dark') ? o.last : null;
    if (!pieces.length) {
      // Nothing to read under the block (no picture yet): today's look, and the
      // last side is kept so a block that comes back does not flip.
      return result(last ? last.side : 'light', 0, { met: false, reason: 'no ground under the clock was read, so it keeps ' + (last ? 'its last' : 'the light') + ' ink with no scrim' });
    }

    // Section 3: each side's score is its lowest piece figure, without a scrim.
    var figures = {}, score = { light: Infinity, dark: Infinity };
    for (var n = 0; n < pieces.length; n++) {
      var q = pieces[n];
      var f = { light: figureFor(q.ground, 'light', 0), dark: figureFor(q.ground, 'dark', 0), scrimmed: null };
      figures[q.id] = f;
      score.light = Math.min(score.light, f.light);
      score.dark = Math.min(score.dark, f.dark);
    }
    var side;
    if (!last) side = score.dark > score.light ? 'dark' : 'light';
    else {
      var other = last.side === 'light' ? 'dark' : 'light';
      side = score[other] >= score[last.side] + MARGIN ? other : last.side;
    }

    // Section 4: the chosen side's scrim only, from 0 in steps, to the cap.
    var k = 0, a = 0, short = [];
    for (;;) {
      a = at(k);
      short = [];
      for (var m = 0; m < pieces.length; m++) {
        var fig = figureFor(pieces[m].ground, side, a);
        figures[pieces[m].id].scrimmed = r2(fig);
        if (fig < pieces[m].floor) short.push(pieces[m].id);
      }
      if (!short.length || a >= SCRIM_CAP) break;
      k++;
    }
    var capped = short.length > 0;
    for (var id in figures) {
      if (!Object.prototype.hasOwnProperty.call(figures, id)) continue;
      figures[id].light = r2(figures[id].light);
      figures[id].dark = r2(figures[id].dark);
    }
    var logKey = capped ? side + ':cap:' + short.join(',') : '';
    var log = capped && (!last || last.logKey !== logKey)
      ? 'clock ink: ' + side + ' ink with the scrim at its cap ' + SCRIM_CAP.toFixed(2) + ' still misses the floor for ' +
        short.map(function (s) { return s + ' (' + figures[s].scrimmed.toFixed(2) + ':1 < ' + pieceFloor(pieces, s) + ':1)'; }).join(', ')
      : null;
    var better = score.dark > score.light ? 'dark' : 'light';
    var why = last && side === last.side && side !== better ? ' (kept: the other side is not better by ' + MARGIN + ':1)' : '';
    return result(side, a, {
      capped: capped, met: !capped, scores: { light: r2(score.light), dark: r2(score.dark) }, figures: figures,
      reason: side + ' ink' + why + (a > 0 ? ', scrim ' + a.toFixed(2) + (capped ? ' (at the cap, floor not met)' : '') : ', no scrim'),
      logKey: logKey, log: log,
    });
  }

  function fadeFor(input) {
    var i = input && typeof input === 'object' ? input : {};
    if (i.first === true) return 0;
    if (i.sharpBefore === false && i.sharpNow === true) return FADE.sharpIn;
    return FADE.normal;
  }

  function pieceFloor(pieces, id) {
    for (var i = 0; i < pieces.length; i++) if (pieces[i].id === id) return pieces[i].floor;
    return '?';
  }

  return {
    INK: { light: INK.light.slice(), dark: INK.dark.slice() },
    SCRIM_RGB: { light: SCRIM_RGB.light.slice(), dark: SCRIM_RGB.dark.slice() },
    SCRIM_STEP: SCRIM_STEP, SCRIM_CAP: SCRIM_CAP, FLOOR: { time: FLOOR.time, period: FLOOR.period, date: FLOOR.date },
    MARGIN: MARGIN, RANK_OF_40: RANK_OF_40, FADE: { sharpIn: FADE.sharpIn, normal: FADE.normal },
    decide: decide, groundOf: groundOf, ratio: ratio, figure: figure, fadeFor: fadeFor,
  };
});
