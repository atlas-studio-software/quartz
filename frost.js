/* ============================================================
   frost.js — the floating islands' glass: the picture, blurred, under
   every panel, at the picture's own colours.

   The look (the user, 2026-11-24): everything floats over the wallpaper as
   islands with gaps and soft shadows; a panel shows ONLY the blurred
   picture behind it. No tint film, no sheen, no hairline edge.

   How it stays cheap (no live backdrop-filter, which the integrated GPU
   pays for on every frame):
   - The picture backdrop.js shows (.bg-clear-img when it is up, else the
     small .bg-photo) is blurred TWICE, once, into 512 px wide canvases:
       light  BLURS.light px  (about 16 px on screen): small chrome
       soft   BLURS.soft px   (about 40 px on screen): big panels
     A panel is BIG when its short side is >= BIG_MIN and its area >=
     BIG_AREA (isBig). The copies become two blob URLs on :root
     (--frost, --frost-soft).
   - Every .frost element paints its copy at the picture's on-screen size
     (--fw / --fh on :root) and offset (--fx / --fy on the element), so it
     shows exactly the blurred picture behind it. Placing is a few rect
     reads, coalesced into one animation frame, and runs only when
     something moved: a resize, the picture or its layer moving (the
     window moving, lined up with the monitor), a panel appearing or
     changing size. Nothing runs at rest.
   - The user's Dim (the window's one wash, --chrome-glass-a) is painted
     into every panel too, the same colour as the wash under it, so a
     panel is the blurred version of what is around it.

   Brightness check (LEGIBILITY_FLOOR; v2.1): a panel samples the blurred
   picture behind it at look-sync's 8 x 5 liftPoints, in full colour
   ([r, g, b], before the Dim), and brightcheck.js filmFor(samples, dim,
   checkOn), which is look-sync's own liftAlpha, says how much neutral
   rgb(10,12,14) it needs: each sample dimmed per channel, the brightest
   tenth brought to luminance TARGET (.066) or less, in FILM_STEP steps up
   to FILM_MAX (.72); 0 over a dark area. The alpha goes on the panel as
   --film; the CSS lays rgb(var(--island-film-rgb)) at that alpha, which
   the compositor mixes per channel (tokens.css --island-film-rgb is the
   check's film, LIFT.rgb). The switch is glass.<theme>.dimAuto (absent or
   true = on): backdrop.js marks :root [data-check-off] when it is false,
   and then every panel's film is 0 (pure blur over the dimmed picture).
   Light theme (LIGHT.md section 4b, look-sync v2.1): the same samples, the
   other end: the darkest tenth is LIFTED toward #F4F7F8 until its
   luminance is .386 or more (liftAlpha(samples, dim, 'light'), the same
   steps and cap), for the dark ink on a light island. The alpha goes in
   the same --film; tokens.css makes --island-film-rgb #F4F7F8 in light
   (panelLift's `film` for the theme), so the dark film is never laid in
   light. Only one check runs at a time: the theme in effect. Before (or
   without) the blurred copies a light island shows the flat FALLBACK_RGB
   ground (tokens.css --island-ground) and is lifted from that colour (.60
   at the seed Dim), so dark ink never sits on an unlifted dark ground.

   Separation (look-sync v2.3, both themes): the same answer (brightcheck.js
   filmFor, which is panelLift(..., { separate: true })) also says how far
   the island must move away from the picture under it to stand out over
   dark and pale pictures too: the film may go on past the check's own
   stop, and a separation layer `sep` of `sepRgb` (white in dark, #0A0C0E in
   light) goes over it. Each panel gets --sep and --sep-rgb next to --film;
   the CSS paints, bottom to top: the picture (blurred, dimmed), the film,
   the separation layer, the hover sheen. It is worked out in place() with
   the film, so it recomputes exactly when the check does and never per
   frame at rest; it is a background layer of the panel itself (no layer
   of its own, nothing animates). With the check off, sep is 0.

   Dim default (DIM_DEFAULT, 20%): see effectiveDim. Look Sync is
   untouched: this file never writes look.json or the shared glass; it only
   decides what Quartz paints.

   Pure parts (frost-harness.js): isBig, kindFor, coverGeometry, lumOf,
   samplesFromPixels, liftFromPixels, filmFromPixels, effectiveDim; rowShare, groupRows
   (tests/pillrow-test.js). The DOM part runs only in the chrome window.

   Public surface: window.Frost = { refresh(), state(), ...pure }.
   ============================================================ */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory(node ? require('./brightcheck') : root.BrightCheck || null);
  if (node) module.exports = api;
  else root.Frost = api;
})(typeof self !== 'undefined' ? self : this, function (BC) {
  'use strict';

  /* ---- the tuning knobs (the prototype's, 2026-11-24) ---- */
  var BITMAP_W = 512;
  var BLURS = { light: 6, soft: 15 };     // px on the 512 px bitmap
  var BIG_MIN = 48;
  var BIG_AREA = 20000;
  // The brightness check's numbers are look-sync's LIFT, via brightcheck.js (shown here for Settings and the harness).
  var TARGET = BC ? BC.TARGET : 0.066;
  var FILM_RGB = BC ? BC.FILM_RGB : [10, 12, 14];
  var FILM_MAX = BC ? BC.FILM_MAX : 0.72;
  var FILM_STEP = BC ? BC.FILM_STEP : 0.04;
  var GRID = { cols: BC ? BC.COLS : 8, rows: BC ? BC.ROWS : 5 };
  var CHECK_MISSING = !BC ? 'brightcheck.js did not load, so no panel is darkened over a bright picture'
    : !BC.ok ? BC.missing : '';
  var CHECK_OFF = 'off: the brightness check is switched off in Settings, so the panels show the Dim only';
  /* The flat ground a light island shows until the blurred copies exist (the
     design's flat tint, LIGHT.md section 4.2; tokens.css --island-ground). */
  var FALLBACK_RGB = [44, 82, 88];
  // the separation layer's colour per theme (look-sync SEPARATE via brightcheck.js)
  var SEP_RGB = BC && BC.SEP_RGB ? BC.SEP_RGB : { dark: [255, 255, 255], light: [10, 12, 14] };
  var LEGIBILITY_FLOOR = true;
  var DIM_DEFAULT = 0.20;
  var DIM_MIN = 0.20, DIM_MAX = 0.90;     // the Dim's range (Settings, Look Sync)

  /* ---- pure ---- */

  function isBig(w, h) {
    w = Number(w) || 0; h = Number(h) || 0;
    return Math.min(w, h) >= BIG_MIN && w * h >= BIG_AREA;
  }

  function kindFor(w, h) { return isBig(w, h) ? 'soft' : 'light'; }

  /** The picture's rect when painted `cover` into box {left, top, width, height}. */
  function coverGeometry(box, iw, ih) {
    if (!box || !(iw > 0) || !(ih > 0) || !(box.width > 0) || !(box.height > 0)) return null;
    var s = Math.max(box.width / iw, box.height / ih);
    var cw = iw * s, ch = ih * s;
    return { ox: box.left + (box.width - cw) / 2, oy: box.top + (box.height - ch) / 2, cw: cw, ch: ch };
  }

  function lin(v) { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }

  /** Relative luminance of rgb (0..255) under a FILM_RGB film of alpha a. */
  function lumOf(rgb, a) {
    a = a || 0;
    var r = rgb[0] * (1 - a) + FILM_RGB[0] * a;
    var g = rgb[1] * (1 - a) + FILM_RGB[1] * a;
    var b = rgb[2] * (1 - a) + FILM_RGB[2] * a;
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  /**
   * The samples behind one panel, before the Dim: the input look-sync's
   * liftAlpha takes. lum = { w, h, px } (RGBA bytes of the blurred copy it
   * shows); geo = coverGeometry of the picture on screen; rect = the panel
   * {x, y, w, h} in the same px. -> [[r, g, b], ...] at the panel's
   * liftPoints (look-sync's order), full colour, or null.
   */
  function samplesFromPixels(lum, geo, rect) {
    if (!BC || !lum || !lum.px || !geo || !rect || !(rect.w > 0) || !(rect.h > 0) || !(geo.cw > 0) || !(geo.ch > 0)) return null;
    var pts = BC.points(rect.x, rect.y, rect.w, rect.h);
    var out = [];
    for (var n = 0; n < pts.length; n++) {
      var bx = Math.min(lum.w - 1, Math.max(0, Math.floor(((pts[n].x - geo.ox) / geo.cw) * lum.w)));
      var by = Math.min(lum.h - 1, Math.max(0, Math.floor(((pts[n].y - geo.oy) / geo.ch) * lum.h)));
      var k = (by * lum.w + bx) * 4;
      out.push([lum.px[k], lum.px[k + 1], lum.px[k + 2]]);
    }
    return out;
  }

  /**
   * One panel's film (dark) or lift (light): brightcheck.js filmFor on its
   * samples. dim = the wash alpha (towards black, both themes); checkOn
   * false = glass.<theme>.dimAuto false; theme 'light' = the lift.
   * -> { alpha, base, sep, sepRgb, separate, film, check, text }: alpha the
   * film to lay (with separation), sep the separation layer over it.
   */
  function liftFromPixels(lum, geo, rect, dim, checkOn, theme) {
    if (!LEGIBILITY_FLOOR || !BC) {
      return { alpha: 0, base: 0, sep: 0, sepRgb: SEP_RGB[theme === 'light' ? 'light' : 'dark'].slice(), separate: 'off: ' + CHECK_MISSING,
        film: FILM_RGB.slice(), check: 'off', text: 'Brightness check off: ' + CHECK_MISSING };
    }
    return BC.filmFor(samplesFromPixels(lum, geo, rect) || [], dim, checkOn, theme);
  }

  /** The alpha one panel needs: liftFromPixels(...).alpha. */
  function filmFromPixels(lum, geo, rect, dim, checkOn, theme) {
    return liftFromPixels(lum, geo, rect, dim, checkOn, theme).alpha;
  }

  /**
   * A light island before (or without) the blurred copies: brightcheck.js
   * filmFor over its flat ground (FALLBACK_RGB) under the Dim (lift .60 at
   * .20, no separation layer); fallbackLift is its alpha.
   */
  function fallbackFilm(dim, checkOn) {
    if (!LEGIBILITY_FLOOR || !BC) return liftFromPixels(null, null, null, dim, checkOn, 'light');
    var samples = [];
    for (var i = 0; i < GRID.cols * GRID.rows; i++) samples.push(FALLBACK_RGB.slice());
    return BC.filmFor(samples, dim, checkOn, 'light');
  }

  function fallbackLift(dim, checkOn) { return fallbackFilm(dim, checkOn).alpha; }

  /**
   * The Dim Quartz paints (Look Sync untouched). g = the glass in effect
   * ({ dim }); `shared` = it came through Look Sync rather than Quartz's own
   * saved settings. CONTRACT (seed Dim .20 since 2026-11-24): a seed only
   * fills a missing value and a stored Dim keeps its value until the user
   * changes it, so no stored number is special: nothing stored paints the
   * default 20%, a stored number paints itself, held to 0.20..0.90.
   * -> { dim, source: 'saved' | 'shared' | 'default', reason }
   */
  function effectiveDim(g, shared) {
    var d = g && typeof g.dim === 'number' && isFinite(g.dim) ? g.dim : null;
    if (d == null) return { dim: DIM_DEFAULT, source: 'default', reason: 'no Dim is set, so Quartz uses its default 20%' };
    d = Math.round(Math.min(DIM_MAX, Math.max(DIM_MIN, d)) * 100) / 100;
    return shared
      ? { dim: d, source: 'shared', reason: 'the Dim shared through Look Sync' }
      : { dim: d, source: 'saved', reason: 'your saved Dim' };
  }

  /* ---- rows (SEPARATION.md "Rows of same-kind pills share one treatment") ----
     A row of same-kind pills that reads as one set (the Home's Saved tiles, its shortcut chips) shares
     ONE film and ONE separation layer, so the set never looks patchy over a picture that changes under it:
       film  = the strongest film any pill in the row needs (light: the strongest lift);
       layer = the strongest any pill asks for, lowered in SEP_STEP steps until every pill still meets its
               text limit under film + layer (dark: the brightest tenth's luminance <= TARGET; light: the
               darkest tenth's >= the lift's target), or is no worse than under its own pair.
     The guard is look-sync's (separation()'s guardOk): the samples dimmed per channel, sorted by luminance,
     the QUANTILE pick, the film then the layer laid over it. Readability wins over separation: a dark pill
     among bright ones loses its white lift rather than push its neighbours' text past the limit. Cards (the
     soft frost) and unmarked panels keep their own answer; a row of one is not a row. */
  var SEP_STEP = 0.02;
  var QUANTILE = BC && typeof BC.QUANTILE === 'number' ? BC.QUANTILE : 0.1;
  var LIFT_RGB = BC && BC.LIFT_RGB ? BC.LIFT_RGB : [244, 247, 248];
  var LIFT_TARGET = BC && typeof BC.LIFT_TARGET === 'number' ? BC.LIFT_TARGET : 0.386;

  function relLum(c) { return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]); }
  function over(c, a, rgb) { return [c[0] * (1 - a) + rgb[0] * a, c[1] * (1 - a) + rgb[1] * a, c[2] * (1 - a) + rgb[2] * a]; }
  function r2(v) { return Math.round(v * 100) / 100; }

  /** The guard sample's luminance under film a then layer k (look-sync's separation() guard); null = no samples. */
  function rowGuard(samples, dim, light, a, k) {
    if (!Array.isArray(samples) || !samples.length) return null;
    var keep = 1 - dim, seen = [];
    for (var i = 0; i < samples.length; i++) {
      var s = samples[i];
      if (!Array.isArray(s) || s.length < 3) continue;
      var rgb = [s[0] * keep, s[1] * keep, s[2] * keep];
      seen.push({ rgb: rgb, l: relLum(rgb) });
    }
    if (!seen.length) return null;
    seen.sort(light ? function (p, q) { return p.l - q.l; } : function (p, q) { return q.l - p.l; });
    var g = seen[Math.floor(seen.length * QUANTILE)].rgb;
    return relLum(over(over(g, a, light ? LIFT_RGB : FILM_RGB), k, SEP_RGB[light ? 'light' : 'dark']));
  }

  /**
   * One pair for a row. members = [{ samples, lift: { alpha, sep } }] (samples as samplesFromPixels, lift as
   * liftFromPixels, both before the row rule); dim the wash alpha; theme 'dark' | 'light'.
   * -> { alpha, sep, sepRgb }, or null for an empty row. A row of one keeps its own pair.
   */
  function rowShare(members, dim, theme) {
    if (!Array.isArray(members)) return null;
    var list = members.filter(function (m) { return m && m.lift && typeof m.lift.alpha === 'number'; });
    if (!list.length) return null;
    var light = theme === 'light';
    var sepRgb = SEP_RGB[light ? 'light' : 'dark'].slice();
    if (list.length === 1) return { alpha: list[0].lift.alpha, sep: list[0].lift.sep > 0 ? list[0].lift.sep : 0, sepRgb: sepRgb };
    var d = typeof dim === 'number' && isFinite(dim) ? dim : DIM_DEFAULT;
    var a = 0, k = 0, i;
    for (i = 0; i < list.length; i++) {
      if (list[i].lift.alpha > a) a = list[i].lift.alpha;
      if (list[i].lift.sep > k) k = list[i].lift.sep;
    }
    k = r2(Math.floor(r2(k / SEP_STEP)) * SEP_STEP);
    function fits(m) {
      var l = rowGuard(m.samples, d, light, a, k);
      if (l == null) return true;
      if (light ? l >= LIFT_TARGET - 1e-9 : l <= TARGET + 1e-9) return true;
      var alone = rowGuard(m.samples, d, light, m.lift.alpha, m.lift.sep > 0 ? m.lift.sep : 0);
      return light ? l >= alone - 1e-9 : l <= alone + 1e-9;
    }
    while (k > 0 && !list.every(fits)) k = Math.max(0, r2(k - SEP_STEP));
    return { alpha: a, sep: k, sepRgb: sepRgb };
  }

  /**
   * Which panels form a row: list = [{ key, kind }] in panel order (key = the row a page marked, null = none;
   * kind = kindFor). -> [[index, ...], ...]: same key and the small frost ('light') only, two or more each.
   */
  function groupRows(list) {
    var byKey = {}, order = [];
    for (var i = 0; i < (list ? list.length : 0); i++) {
      var p = list[i];
      if (!p || p.key == null || p.key === '' || p.kind !== 'light') continue;
      var key = String(p.key);
      if (!Object.prototype.hasOwnProperty.call(byKey, key)) { byKey[key] = []; order.push(key); }
      byKey[key].push(i);
    }
    return order.map(function (key) { return byKey[key]; }).filter(function (g) { return g.length >= 2; });
  }

  var pure = {
    BITMAP_W: BITMAP_W, BLURS: BLURS, BIG_MIN: BIG_MIN, BIG_AREA: BIG_AREA, TARGET: TARGET, FILM_RGB: FILM_RGB,
    FILM_MAX: FILM_MAX, FILM_STEP: FILM_STEP, GRID: GRID, LEGIBILITY_FLOOR: LEGIBILITY_FLOOR,
    DIM_DEFAULT: DIM_DEFAULT, DIM_MIN: DIM_MIN, DIM_MAX: DIM_MAX, FALLBACK_RGB: FALLBACK_RGB,
    isBig: isBig, kindFor: kindFor, coverGeometry: coverGeometry, lumOf: lumOf,
    samplesFromPixels: samplesFromPixels, liftFromPixels: liftFromPixels, filmFromPixels: filmFromPixels,
    fallbackLift: fallbackLift, fallbackFilm: fallbackFilm, SEP_RGB: SEP_RGB,
    effectiveDim: effectiveDim, rowShare: rowShare, groupRows: groupRows, SEP_STEP: SEP_STEP,
    check:CHECK_MISSING ? 'off: ' + CHECK_MISSING : 'on',
  };
  if (typeof document === 'undefined' || typeof window === 'undefined') return pure;

  /* ---- DOM ----
     Two documents use this file:
       the chrome  (index.html): it blurs the picture backdrop.js shows and
                   lines the copies up under its own panels, and offers the
                   copies to the Home guest (payload(), 'frostchange');
       the Home    (newtab.html, a preload-less file:// guest): it never
                   blurs anything itself (a file: picture would taint its
                   canvas); the chrome pushes the two copies in as data:
                   URLs with the wash (window.__applyFrost), and newtab.js
                   says where the picture sits (setPictureBox). */

  var docEl = document.documentElement;
  var photoEl = document.querySelector('.backdrop > .bg-photo');
  var clearImgEl = document.querySelector('.bg-clear > .bg-clear-img');
  var chromeMode = !!photoEl;
  var copies = { light: null, soft: null };      // { url, lum, dataUrl? }
  var srcUrl = '';
  var img = { w: 0, h: 0 };
  var buildSeq = 0;
  var rev = 0;
  var pending = false;
  var pictureBox = null;                         // guest: the picture's box, or null = cover on the page
  var guestPaint = null;                         // guest: lined up, the monitor's box (where the chrome lays it); null = the whole window
  var healLoggedAt = -Infinity, healLogged = {}, healKeys = 0;   // guest: the heal's log lines (healed)
  var guestDim = null;
  var guestShade = { top: 0, on: false };        // guest: the chrome's top shade (start in page px, shown)
  var guestHeld = false;                         // guest: a Dim drag is still previewing in Settings
  var guestSharp = null;                         // guest: the chrome's full-size picture layer is up (null = not told)
  var groundSent = '';                           // guest: the last ground announced ('frostground')
  var selector = '.frost';                       // + what a page adds with watch()
  var st = { state: 'waiting', reason: 'no picture yet', panels: 0, films: 0, seps: 0, source: '', mode: chromeMode ? 'chrome' : 'guest', heal: '', heals: 0 };

  function urlOfBg(el) {
    if (!el) return '';
    var m = /url\(["']?(.*?)["']?\)/.exec(el.style.backgroundImage || '');
    return m ? m[1] : '';
  }

  /** The chrome: the element whose picture is on screen now, and its URL. */
  function pictureNow() {
    var home = document.body && document.body.hasAttribute('data-bg-home');
    var el = home && urlOfBg(clearImgEl) ? clearImgEl : photoEl;
    return { el: el, url: urlOfBg(el) };
  }

  function lumOfImage(source, w, h) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    var g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(source, 0, 0, w, h);
    return { canvas: c, lum: { w: w, h: h, px: g.getImageData(0, 0, w, h).data } };
  }

  function blurCopy(source, w, h, blurPx) {
    var p = Math.ceil(blurPx * 3);
    var a = document.createElement('canvas'); a.width = w + 2 * p; a.height = h + 2 * p;
    var ga = a.getContext('2d');
    ga.fillStyle = '#1b2023'; ga.fillRect(0, 0, a.width, a.height);
    ga.drawImage(source, p, p, w, h);
    // stretched edges, so the blur does not fade to the ground at the borders
    ga.drawImage(source, 0, 0, img.w, 1, p, 0, w, p);
    ga.drawImage(source, 0, img.h - 1, img.w, 1, p, p + h, w, p);
    ga.drawImage(source, 0, 0, 1, img.h, 0, p, p, h);
    ga.drawImage(source, img.w - 1, 0, 1, img.h, p + w, p, p, h);
    var b = document.createElement('canvas'); b.width = a.width; b.height = a.height;
    var gb = b.getContext('2d');
    gb.filter = 'blur(' + blurPx + 'px)';
    gb.drawImage(a, 0, 0);
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    var gc = c.getContext('2d', { willReadFrequently: true });
    gc.drawImage(b, p, p, w, h, 0, 0, w, h);
    return { canvas: c, lum: { w: w, h: h, px: gc.getImageData(0, 0, w, h).data } };
  }

  function setCopy(name, entry) {
    var old = copies[name];
    copies[name] = entry;
    docEl.style.setProperty(name === 'light' ? '--frost' : '--frost-soft', entry ? 'url("' + entry.url + '")' : 'none');
    if (old && old.url && old.url.indexOf('blob:') === 0) { try { URL.revokeObjectURL(old.url); } catch (e) { /* gone */ } }
  }

  function says(state, reason) {
    st.state = state; st.reason = reason || '';
    if (state === 'ok') docEl.setAttribute('data-frost', ''); else docEl.removeAttribute('data-frost');
    if (state === 'fallback' && reason) console.warn('[frost] ' + reason);
  }

  /** The chrome: re-blur when the picture's URL changes; nothing else ever re-blurs. */
  function rebuild() {
    if (!chromeMode) return;
    var now = pictureNow();
    if (!now.url) {
      if (srcUrl) { srcUrl = ''; setCopy('light', null); setCopy('soft', null); rev++; announce(); }
      says('waiting', 'no picture is shown, so the panels show the plain ground');
      return;
    }
    if (now.url === srcUrl) return;
    srcUrl = now.url;
    var my = ++buildSeq;
    var im = new Image();
    im.src = now.url;
    (typeof im.decode === 'function' ? im.decode() : Promise.resolve()).then(function () {
      if (my !== buildSeq) return;
      img.w = im.naturalWidth; img.h = im.naturalHeight;
      var w = BITMAP_W, h = Math.max(1, Math.round(w * img.h / img.w));
      var left = 2;
      Object.keys(BLURS).forEach(function (name) {
        var made;
        try { made = blurCopy(im, w, h, BLURS[name]); } catch (err) {
          says('fallback', 'the picture could not be blurred for the panels (' + ((err && err.message) || err) + '), so they show the plain ground');
          return;
        }
        var dataUrl = '';
        try { dataUrl = made.canvas.toDataURL('image/jpeg', 0.86); } catch (err) { dataUrl = ''; }
        made.canvas.toBlob(function (blob) {
          if (my !== buildSeq) return;
          if (blob) setCopy(name, { url: URL.createObjectURL(blob), lum: made.lum, dataUrl: dataUrl });
          if (--left === 0) {
            st.source = now.el === clearImgEl ? 'full picture' : 'small picture';
            says('ok');
            rev++;
            queue();
            announce();
          }
        }, 'image/jpeg', 0.92);
      });
    }, function (err) {
      if (my !== buildSeq) return;
      says('fallback', 'the picture could not be decoded for the panels\' blur (' + ((err && err.message) || err) + '), so they show the plain ground');
    });
  }

  function announce() {
    try { document.dispatchEvent(new CustomEvent('frostchange', { detail: { rev: rev } })); } catch (e) { /* old engine */ }
  }

  /** The chrome: what the Home guest needs, or null while there is nothing. */
  function payload() {
    if (!chromeMode || !copies.light || !copies.soft || !copies.light.dataUrl || !copies.soft.dataUrl) return null;
    var now = pictureNow();
    var r = now.el ? now.el.getBoundingClientRect() : null;
    return { rev: rev, iw: img.w, ih: img.h, light: copies.light.dataUrl, soft: copies.soft.dataUrl,
             dim: dimNow(), check: checkOnNow(), washRgb: getComputedStyle(docEl).getPropertyValue('--wash-rgb').trim(),
             picture: r && r.width ? { left: r.left, top: r.top, width: r.width, height: r.height } : null };
  }

  var DATA_JPEG = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
  var MAX_DATA = 4 * 1024 * 1024;

  /** The Home guest: the chrome's copies arrive. Checked before anything is drawn. */
  function applyGuest(p) {
    if (chromeMode) return { ok: false, reason: 'only the Home page takes pushed copies' };
    if (!p || typeof p !== 'object') return { ok: false, reason: 'no copies were sent' };
    if (typeof p.dim === 'number' && isFinite(p.dim)) {
      guestDim = Math.max(0, Math.min(1, p.dim));
      docEl.style.setProperty('--chrome-glass-a', String(guestDim));
    }
    // the brightness check's switch (glass.dark.dimAuto), as the chrome has it
    if (typeof p.check === 'boolean') {
      if (p.check) docEl.removeAttribute('data-check-off'); else docEl.setAttribute('data-check-off', '');
    }
    if (typeof p.washRgb === 'string' && /^\d{1,3} \d{1,3} \d{1,3}$/.test(p.washRgb)) docEl.style.setProperty('--wash-rgb', p.washRgb);
    // the chrome's top shade (backdrop.css .backdrop::after): where it starts in this page's px, shown or not
    if (p.shade && typeof p.shade === 'object' && isFinite(p.shade.top) && typeof p.shade.on === 'boolean') {
      guestShade = { top: Number(p.shade.top), on: p.shade.on };
    }
    if (typeof p.held === 'boolean') guestHeld = p.held;
    if (typeof p.sharp === 'boolean') guestSharp = p.sharp;
    // lined up, where the chrome lays its picture (the monitor's box) in this page's px; null = the whole window
    if (p.paint !== undefined) guestPaint = boxOrNull(p.paint);
    // where the chrome's picture sits, in this page's px (null = cover on the page)
    if (p.box !== undefined) setPictureBox(p.box);
    if (p.light === undefined && p.soft === undefined) { queue(); groundMaybeChanged(); return { ok: true, reason: 'the wash only' }; }
    var bad = ['light', 'soft'].filter(function (k) { return typeof p[k] !== 'string' || p[k].length > MAX_DATA || !DATA_JPEG.test(p[k]); });
    if (bad.length || !(p.iw > 0) || !(p.ih > 0)) {
      says('fallback', 'the chrome sent copies this page cannot use, so the pieces show the plain ground');
      return { ok: false, reason: st.reason };
    }
    if (p.rev === rev && copies.light) return { ok: true, reason: 'already shown' };
    var my = ++buildSeq;
    img.w = p.iw; img.h = p.ih;
    var left = 2;
    ['light', 'soft'].forEach(function (name) {
      var im = new Image();
      im.src = p[name];
      (typeof im.decode === 'function' ? im.decode() : Promise.resolve()).then(function () {
        if (my !== buildSeq) return;
        var made = lumOfImage(im, im.naturalWidth || BITMAP_W, im.naturalHeight || 1);
        setCopy(name, { url: p[name], lum: made.lum });
        if (--left === 0) { rev = p.rev; st.source = 'the chrome'; says('ok'); queue(); groundMaybeChanged(); }
      }, function () {
        if (my !== buildSeq) return;
        says('fallback', 'the copies the chrome sent did not decode, so the pieces show the plain ground');
      });
    });
    return { ok: true, reason: '' };
  }

  /** The Home guest: where the picture sits ({left, top, width, height}), or null = cover on the page. */
  function setPictureBox(box) {
    pictureBox = boxOrNull(box);
    queue();
  }

  function boxOrNull(box) {
    var ok = box && isFinite(box.left) && isFinite(box.top) && box.width > 0 && box.height > 0 && isFinite(box.width) && isFinite(box.height);
    return ok ? { left: box.left, top: box.top, width: box.width, height: box.height } : null;
  }

  function dimNow() {
    var v = parseFloat(getComputedStyle(docEl).getPropertyValue('--chrome-glass-a'));
    return isFinite(v) ? v : (guestDim == null ? DIM_DEFAULT : guestDim);
  }

  /** The brightness check's switch: off while :root has [data-check-off] (backdrop.js, or the chrome's push). */
  function checkOnNow() { return !docEl.hasAttribute('data-check-off'); }

  function geometryNow() {
    if (chromeMode) {
      var now = pictureNow();
      return now.el ? coverGeometry(now.el.getBoundingClientRect(), img.w, img.h) : null;
    }
    var box = pictureBox || { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    return coverGeometry(box, img.w, img.h);
  }

  /** The guest: what lies under a bare piece (the Home clock), as the chrome last told it. */
  function groundNow() {
    return { ready: !chromeMode && !!(copies.light && copies.light.lum && img.w), rev: rev, dim: dimNow(), check: checkOnNow(),
             shade: { top: guestShade.top, on: guestShade.on }, held: guestHeld, sharp: guestSharp, box: pictureBox ? Object.assign({}, pictureBox) : null };
  }

  /* The guest: a 'frostground' event when the ground under bare text changed (a new picture, the Dim, the
     check switch, the picture's place, the top shade) or a Dim drag started or ended; detail.changed names
     which. Once per push that changed something, never per frame. */
  function groundMaybeChanged() {
    if (chromeMode) return;
    var g = groundNow();
    var parts = { picture: g.ready ? String(g.rev) : '', dim: g.dim.toFixed(2), check: String(g.check),
                  box: JSON.stringify(g.box), shade: g.shade.top + '/' + g.shade.on, held: String(g.held), sharp: String(g.sharp) };
    var key = JSON.stringify(parts);
    if (key === groundSent) return;
    var before = groundSent ? JSON.parse(groundSent) : {};
    groundSent = key;
    var changed = Object.keys(parts).filter(function (k) { return before[k] !== parts[k]; });
    try { document.dispatchEvent(new CustomEvent('frostground', { detail: { changed: changed, ground: g } })); } catch (e) { /* old engine */ }
  }

  /**
   * The guest: the 8 x 5 samples (liftPoints) of the LIGHT blurred copy under a rect in this page's px,
   * before the Dim: { samples: [[r, g, b], ...], points: [{ x, y }, ...] } in the same order, or null
   * while there is no copy.
   */
  function samplesAt(rect) {
    if (chromeMode || !BC || !copies.light || !copies.light.lum || !img.w || !rect) return null;
    var geo = geometryNow();
    var s = samplesFromPixels(copies.light.lum, geo, rect);
    return s ? { samples: s, points: BC.points(rect.x, rect.y, rect.w, rect.h) } : null;
  }

  /* The guest's heal. The chrome tells the Home where its picture sits (pictureBox). A stale or wrong
     box (one measured before the Home's view had its size, or not told again after a wake) puts the
     copy's edge inside the page, and every island past that edge shows only the bare ground: a black
     strip in dark. The chrome's picture covers the window, so a copy that leaves part of this page's
     viewport uncovered (by more than HEAL_SLACK px) is wrong: the islands then take the picture covering
     the page, and the page says so in one newtab:frost-heal line (numbers only) that the chrome writes
     to quartz.log. A box whose copy covers the page is kept as it is, so a lined-up picture is never
     dropped. At most one line per distinct box and page size, one per HEAL_LOG_MS, HEAL_KEYS_MAX boxes.
     Only the islands' placing heals: samplesAt (the Home clock's ink) reads the box as told.
     Lined up with the monitor, the chrome also sends where it lays the picture (guestPaint: the monitor's
     box, from the window's place, not the measured box). Past the monitor's edge the chrome shows bare
     ground, so only the part of the page inside that box must be covered, and a heal takes the picture
     covering that box (where the chrome lays it) instead of the page. Not lined up, the whole page. */
  var HEAL_SLACK = 1;
  var HEAL_LOG_MS = 60 * 1000;
  var HEAL_KEYS_MAX = 100;
  var HEAL_REASON = 'the picture box the chrome gave leaves part of this page uncovered, so the panels show the picture covering the page';
  var HEAL_REASON_LINED = 'the picture box the chrome gave leaves part of this page uncovered where the window shows its picture lined up with the monitor, so the panels show the picture where the window lays it';

  /** Does geo's copy cover need ({l, t, r, b}, page px)? */
  function coversRect(geo, need) {
    return geo.ox <= need.l + HEAL_SLACK && geo.oy <= need.t + HEAL_SLACK && geo.ox + geo.cw >= need.r - HEAL_SLACK && geo.oy + geo.ch >= need.b - HEAL_SLACK;
  }

  function tenth(v) { return Math.round(v * 10) / 10; }

  /** The guest: geo, or (when geo, from the chrome's box, leaves part of the page bare where the chrome
      shows its picture) the picture covering the monitor's box when lined up, else the page's own cover. */
  function healed(geo) {
    if (chromeMode || !geo || !pictureBox) { st.heal = ''; return geo; }
    var vw = window.innerWidth, vh = window.innerHeight;
    if (!(vw > 0) || !(vh > 0)) { st.heal = ''; return geo; }
    var need = { l: 0, t: 0, r: vw, b: vh };
    if (guestPaint) {
      need = { l: Math.max(0, guestPaint.left), t: Math.max(0, guestPaint.top),
               r: Math.min(vw, guestPaint.left + guestPaint.width), b: Math.min(vh, guestPaint.top + guestPaint.height) };
      // the page lies wholly past the monitor's edge: the chrome shows no picture behind it, nothing to cover
      if (need.r - need.l <= HEAL_SLACK || need.b - need.t <= HEAL_SLACK) { st.heal = ''; return geo; }
    }
    if (coversRect(geo, need)) { st.heal = ''; return geo; }
    var page = coverGeometry(guestPaint || { left: 0, top: 0, width: vw, height: vh }, img.w, img.h);
    if (!page) return geo;
    st.heal = guestPaint ? HEAL_REASON_LINED : HEAL_REASON;
    st.heals++;
    var box = [tenth(pictureBox.left), tenth(pictureBox.top), tenth(pictureBox.width), tenth(pictureBox.height)];
    var key = box.join(',') + '|' + vw + 'x' + vh;
    var now = Date.now();
    if (healLogged[key] || now - healLoggedAt < HEAL_LOG_MS || healKeys >= HEAL_KEYS_MAX) return page;
    healLogged[key] = true; healKeys++; healLoggedAt = now;
    try {
      console.log('newtab:frost-heal ' + JSON.stringify({ box: box, view: [vw, vh],
        copy: [tenth(geo.ox), tenth(geo.oy), tenth(geo.ox + geo.cw), tenth(geo.oy + geo.ch)] }));
    } catch (e) { /* the islands are healed either way */ }
    return page;
  }

  /* Rows a page marked (Frost.rows): a panel matching a marked selector is in that selector's row within
     its Home piece (the nearest [data-piece] or .module, else its parent), so a row is the set the user reads as one, across
     however many lines it wraps to. */
  var rowSels = [];
  var rowScopes = typeof WeakMap === 'function' ? new WeakMap() : null, rowScopeN = 0;
  function rowKeyOf(f) {
    if (!rowSels.length || !rowScopes) return null;
    for (var i = 0; i < rowSels.length; i++) {
      var hit = false;
      try { hit = f.matches(rowSels[i]); } catch (e) { hit = false; }
      if (!hit) continue;
      var scope = (typeof f.closest === 'function' && f.closest('[data-piece], .module')) || f.parentElement;
      if (!scope) return null;
      var id = rowScopes.get(scope);
      if (id == null) { id = ++rowScopeN; rowScopes.set(scope, id); }
      return rowSels[i] + '#' + id;
    }
    return null;
  }

  function place() {
    pending = false;
    var geo = img.w ? healed(geometryNow()) : null;
    if (geo) {
      docEl.style.setProperty('--fw', geo.cw.toFixed(1) + 'px');
      docEl.style.setProperty('--fh', geo.ch.toFixed(1) + 'px');
    }
    var dim = dimNow();
    var light = docEl.getAttribute('data-theme') === 'light';
    var checkOn = checkOnNow();
    var panels = document.querySelectorAll(selector);
    var films = 0, seps = 0, count = 0;
    var sepRgbNone = SEP_RGB[light ? 'light' : 'dark'].join(' ');
    // a theme flip repaints every colour at once: its shades snap with it (no fade between two themes' colours)
    var themeNow = light ? 'light' : 'dark', themeFlipped = shadeTheme !== null && shadeTheme !== themeNow;
    shadeTheme = themeNow;
    // pass 1: each panel's own answer (and, for a panel in a marked row, its samples)
    var seen = [];
    for (var i = 0; i < panels.length; i++) {
      var f = panels[i];
      if (!f.offsetWidth && !f.offsetHeight) continue;
      count++;
      var r = f.getBoundingClientRect();
      var kind = kindFor(f.offsetWidth, f.offsetHeight);
      f.classList.toggle('soft', kind === 'soft');
      if (geo) {
        var fx = (geo.ox - r.left).toFixed(1) + 'px', fy = (geo.oy - r.top).toFixed(1) + 'px';
        if (f.style.getPropertyValue('--fx') !== fx) f.style.setProperty('--fx', fx);
        if (f.style.getPropertyValue('--fy') !== fy) f.style.setProperty('--fy', fy);
      }
      var copy = copies[kind];
      // the theme's own check only: the dark film in dark, the lift in light, and with it the
      // separation layer (sep of sepRgb over the film; 0 = none). Check off: neither.
      var lift = !checkOn ? null
        : copy && geo ? liftFromPixels(copy.lum, geo, { x: r.left, y: r.top, w: f.offsetWidth, h: f.offsetHeight }, dim, checkOn, light ? 'light' : 'dark')
        : light ? fallbackFilm(dim, checkOn) : null;
      var key = rowKeyOf(f);
      seen.push({ f: f, kind: kind, key: key, lift: lift,
        samples: key != null && lift && copy && geo ? samplesFromPixels(copy.lum, geo, { x: r.left, y: r.top, w: f.offsetWidth, h: f.offsetHeight }) : null });
    }
    // pass 2: a marked row of pills shares one pair (rowShare), worked out for the whole row at once
    var rows = groupRows(seen);
    for (var g = 0; g < rows.length; g++) {
      var members = rows[g].map(function (n) { return seen[n]; });
      var pair = rowShare(members, dim, themeNow);
      if (!pair) continue;
      for (var m = 0; m < members.length; m++) {
        // a pill with no answer of its own (the check off, no copy yet in dark) stays as it is
        if (members[m].lift) members[m].lift = { alpha: pair.alpha, sep: pair.sep, sepRgb: pair.sepRgb, row: true };
      }
    }
    // pass 3: paint
    for (var j = 0; j < seen.length; j++) {
      f = seen[j].f;
      lift = seen[j].lift;
      var a = lift ? lift.alpha : 0;
      var k = lift && lift.sep > 0 ? lift.sep : 0;
      if (a > 0) films++;
      if (k > 0) seps++;
      var s = a.toFixed(2), ks = k.toFixed(2), krgb = lift && lift.sepRgb ? lift.sepRgb.join(' ') : sepRgbNone;
      setShade(f, '--film', s, themeFlipped);
      setShade(f, '--sep', ks, themeFlipped);
      if (f.style.getPropertyValue('--sep-rgb') !== krgb) f.style.setProperty('--sep-rgb', krgb);
    }
    st.panels = count; st.films = films; st.seps = seps;
  }

  /* The shade fade. A change of a panel's --film or --sep (the brightness check's film and the
     separation layer, worked out again when a plate grows with the tabs, a button moves along the
     strip, the picture or the Dim changes) eases instead of snapping. Both are registered <number>s
     (@property in islands.css and newtab.css), so the Web Animations API interpolates them. It is a
     Web Animation, not a CSS transition: a `transition` on .frost would replace the transition lists
     the island buttons already declare for their own hover and press. The inline value is written
     first, so the end state is right whatever happens to the animation, and the fade runs from the
     value drawn NOW, so a change in the middle of a fade carries on from where it is. It runs once
     per change and never at rest. It snaps, as before, on a panel's first value, on a theme flip,
     under reduced motion and where element.animate is missing. Its length is the motion token
     --m-dur-xs (240 ms; 0.01 ms under reduced motion), on --m-ease-look. */
  var SHADE_MS = 240;                                // --m-dur-xs when the token can not be read
  var SHADE_EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)'; // --m-ease-look
  var shadeTheme = null;
  var shadeAnims = typeof WeakMap === 'function' ? new WeakMap() : null;
  function shadeReduced() {
    try { return !!(typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
  function shadeMs() {
    var t = '';
    try { t = String(getComputedStyle(docEl).getPropertyValue('--m-dur-xs') || '').trim(); } catch (e) { t = ''; }
    var m = /^([0-9.]+)(ms|s)$/.exec(t);
    return m ? parseFloat(m[1]) * (m[2] === 's' ? 1000 : 1) : SHADE_MS;
  }
  function setShade(f, name, value, snap) {
    var old = f.style.getPropertyValue(name);
    if (old === value) return;
    var runs = shadeAnims ? shadeAnims.get(f) : null;
    var from = old;
    if (runs && runs[name]) {
      // mid-fade: start from what is drawn now, then stop the old fade
      try { var drawn = String(getComputedStyle(f).getPropertyValue(name) || '').trim(); if (drawn !== '' && isFinite(parseFloat(drawn))) from = drawn; } catch (e) { /* the inline value */ }
      try { runs[name].cancel(); } catch (e) { /* already gone */ }
      runs[name] = null;
    }
    f.style.setProperty(name, value);
    if (snap || old === '' || !isFinite(parseFloat(from)) || typeof f.animate !== 'function' || shadeReduced()) return;
    var ms = shadeMs();
    if (!(ms > 1)) return;
    var k0 = {}, k1 = {};
    k0[name] = from; k1[name] = value;
    try {
      var an = f.animate([k0, k1], { duration: ms, easing: SHADE_EASE });
      if (shadeAnims) {
        if (!runs) { runs = {}; shadeAnims.set(f, runs); }
        runs[name] = an;
        an.onfinish = function () { if (runs[name] === an) runs[name] = null; };
      }
    } catch (e) { /* the value is already set: it snaps, as before */ }
  }

  function queue() {
    if (pending) return;
    pending = true;
    window.requestAnimationFrame(place);
  }

  function refresh() { rebuild(); queue(); }

  // What moves a panel's picture: the picture changing or its layer moving
  // (backdrop.js writes its style), the window resizing, a panel appearing,
  // going or changing size, the page scrolling. A panel MOVED by script
  // (islands.js plates, a Home piece placed or dragged) calls Frost.refresh().
  // All of it is coalesced into one frame. Style changes are not watched: a
  // progress bar ticking would re-place every panel for nothing.
  var mo = typeof MutationObserver === 'function' && chromeMode ? new MutationObserver(function () { refresh(); }) : null;
  // A theme flip re-places (the other theme's check), as does the check being
  // switched on or off, in the chrome and the Home.
  var themeMo = typeof MutationObserver === 'function' ? new MutationObserver(function () { queue(); }) : null;
  if (themeMo) themeMo.observe(docEl, { attributes: true, attributeFilter: ['data-theme', 'data-check-off'] });
  if (mo) {
    mo.observe(photoEl, { attributes: true, attributeFilter: ['style', 'data-ready'] });
    if (clearImgEl) mo.observe(clearImgEl, { attributes: true, attributeFilter: ['style'] });
    if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ['data-bg-home'] });
  }
  var ro = typeof ResizeObserver === 'function' ? new ResizeObserver(function () { queue(); }) : null;
  var watched = typeof WeakSet === 'function' ? new WeakSet() : null;
  function watchPanels() {
    if (!ro || !watched) return;
    var panels = document.querySelectorAll(selector);
    for (var i = 0; i < panels.length; i++) if (!watched.has(panels[i])) { watched.add(panels[i]); ro.observe(panels[i]); }
  }
  function startTree() {
    var tree = typeof MutationObserver === 'function' ? new MutationObserver(function () { watchPanels(); queue(); }) : null;
    if (tree && document.body) tree.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
    watchPanels();
  }
  if (document.body) startTree(); else document.addEventListener('DOMContentLoaded', startTree, { once: true });
  window.addEventListener('resize', queue);
  window.addEventListener('scroll', queue, { passive: true, capture: true });
  if (chromeMode) document.addEventListener('backdropchange', refresh);
  else window.__applyFrost = applyGuest;
  refresh();

  pure.refresh = refresh;
  pure.payload = payload;
  pure.setPictureBox = setPictureBox;
  pure.ground = groundNow;
  pure.samplesAt = samplesAt;
  /** Also line up elements a page makes on the fly (the Home's chips and tiles), by selector. */
  pure.watch = function (sel) {
    if (typeof sel !== 'string' || !sel || selector.split(', ').indexOf(sel) >= 0) return;
    selector += ', ' + sel;
    watchPanels();
    queue();
  };
  /** Mark the panels matching sel as one row each per Home piece: they share one film and one separation
      layer (rowShare). Lines them up too (watch). */
  pure.rows = function (sel) {
    if (typeof sel !== 'string' || !sel) return;
    pure.watch(sel);
    if (rowSels.indexOf(sel) >= 0) return;
    rowSels.push(sel);
    queue();
  };
  if (CHECK_MISSING) console.warn('[frost] ' + CHECK_MISSING);
  pure.state = function () {
    var check = CHECK_MISSING ? pure.check : checkOnNow() ? 'on' : CHECK_OFF;
    return { state: st.state, reason: st.reason, panels: st.panels, films: st.films, seps: st.seps, source: st.source, mode: st.mode, check: check,
             heal: st.heal, heals: st.heals };
  };
  return pure;
});
