// backdrop-harness.js — pure-node test for the window's background layer rule (run: node backdrop-harness.js).
//   1. backdrop.js homeReason(): the picture shows UNBLURRED (Helm's Home look) whenever the window has a
//      still picture, for every still kind and state, and says why when it cannot. Which tab is in front
//      is not an input, so the top band cannot change with the front tab.
//   2. The wiring, read from the source: nothing in the renderer tells the backdrop which tab is in front
//      any more (no setHome), app.js's syncHomeLayer only keeps new tab guests see-through, and the
//      blurred layer still stops drawing once the sharp copy covers it.
//   3. The tint (CONTRACT "2026-11-11: sharp painted glass + tint override"): washFrom() over the vendored
//      look-sync washAlpha (looksync/wash.browser.js): Manual = exactly the Dim; Automatic = max(Dim,
//      Mantle's guard) when valid, at the STORED blur too (blur 5 while Quartz paints sharp), else the
//      Dim with the reason; Quartz's own picture keeps its own dark check; every answer has its row text.
//      That is v1, which no theme paints any more. 3b: both themes are on the islands look (CONTRACT
//      2026-11-24, v2; light: LIGHT.md section 3, a black Dim): paintWashFrom paints the stored Dim only,
//      never raised, "Dim 20%, brightness check per island".
//   4. Sharp and the same in every state: no blur and no saturate on the bitmap whatever the synced blur,
//      no Home-only scrim, hairlines gone whenever a picture is up.
// No Electron, no DOM. Prints one summary line: "backdrop: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
const fails = [];
function ok(cond, name, got) {
  if (cond) pass++;
  else { fail++; fails.push(name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}
// CRLF -> LF: a Windows checkout (core.autocrlf) has CRLF files, and the checks below slice on '\n'.
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8').replace(/\r\n/g, '\n');

try {
  /* ---- 1. the rule --------------------------------------------------- */
  const B = require(path.join(__dirname, 'backdrop.js'));
  ok(B && typeof B.homeReason === 'function', 'backdrop.js loads in plain node and exports homeReason');
  const R = B.homeReason;
  ok(R.length === 5, 'homeReason takes kind, state, reason, hasShown, hasClear (no front-tab input)', R.length);

  for (const kind of ['desktop', 'builtin', 'image']) {
    for (const state of ['ok', 'fallback', 'loading']) {
      // a picture on the layer with its sharp copy: shown, whatever the state says
      ok(R(kind, state, state === 'fallback' ? 'the wallpaper stands in' : null, true, true) === null,
        kind + ' / ' + state + ' with a picture: unblurred', R(kind, state, null, true, true));
    }
    const prep = R(kind, 'loading', null, false, false);
    ok(/being prepared/.test(prep || ''), kind + ' still loading: blurred/plain meanwhile, and says so', prep);
    const noClear = R(kind, 'ok', null, true, false);
    ok(/being prepared/.test(noClear || ''), kind + ' blurred picture up, sharp copy not ready: says so', noClear);
    const fb = R(kind, 'fallback', 'no wallpaper file', false, false);
    ok(/no picture could be shown \(no wallpaper file\)/.test(fb || ''), kind + ' fallback with nothing shown: reason carried', fb);
    const fb2 = R(kind, 'fallback', null, false, false);
    ok(fb2 === 'no picture could be shown', kind + ' fallback with no reason: still says it', fb2);
  }
  const vid = R('video', 'ok', null, true, true);
  ok(typeof vid === 'string' && /clip/.test(vid), 'a clip keeps its blurred still (same with any tab in front), and says why', vid);
  const none = R('none', 'ok', null, false, false);
  ok(none === 'no picture is chosen', 'Plain: no picture, says so', none);
  ok(typeof R('wallpaper', 'ok', null, true, true) === 'string', 'an unknown kind never shows the sharp layer');
  // Deterministic: the same inputs always give the same answer (nothing hidden, e.g. the front tab).
  ok(R('desktop', 'ok', null, true, true) === R('desktop', 'ok', null, true, true), 'same inputs, same answer');

  /* ---- 2. the wiring ------------------------------------------------- */
  const appJs = read('app.js');
  const bjs = read('backdrop.js');
  const bcss = read('backdrop.css');
  const ccss = read('chrome.css');

  const start = appJs.indexOf('function syncHomeLayer()');
  ok(start > 0, 'app.js has syncHomeLayer');
  const body = appJs.slice(start, appJs.indexOf('\n}\n', start));
  ok(/classList\.toggle\('own-layer'/.test(body), 'syncHomeLayer keeps .own-layer on new tab guests', body.slice(0, 200));
  ok(!/Backdrop|setHome|getActiveTab|splitPartner/.test(body), 'syncHomeLayer no longer tells the backdrop which tab is in front', body.slice(0, 400));

  const callers = fs.readdirSync(__dirname).filter((f) => /\.js$/.test(f) && f !== 'backdrop-harness.js')
    .filter((f) => /\.setHome\(|setHome:\s/.test(read(f)));
  ok(callers.length === 0, 'no renderer file calls or exposes Backdrop.setHome', callers);

  const why = bjs.slice(bjs.indexOf('function homeWhyNot()'), bjs.indexOf('\n  }\n', bjs.indexOf('function homeWhyNot()')));
  ok(/return homeReason\(current\.kind, current\.state, current\.reason, !!shown, !!\(shown && shown\.clearUrl\)\)/.test(why),
    'homeWhyNot is homeReason over the layer state only', why);
  ok(!/home\.want|want:/.test(bjs.slice(bjs.indexOf("Helm's Home look"), bjs.indexOf('/* --- decoding'))),
    'backdrop.js Home section keeps no "want" (front tab) flag');
  ok(/home: \{ on, reason \}/.test(bjs), 'backdrop.js header documents state().home as { on, reason }');

  ok(/body\[data-bg-home\] \.backdrop > \.bg-photo \{\s*visibility: hidden;/.test(bcss),
    'backdrop.css: the covered blurred layer stops drawing');
  ok(!/blur\(/.test(bcss.replace(/\/\*[\s\S]*?\*\//g, '')), 'backdrop.css: no CSS blur filter on a full-window layer');
  ok(/\.backdrop > \.bg-clear\[data-on="in"\] \{ animation: bg-home-in 280ms var\(--ease\) backwards; \}/.test(bcss),
    'backdrop.css: the fade-in leaves no animation attached at rest (backwards)');
  ok(/body\[data-bg-home\] #titlebar,\s*body\[data-bg-state="ok"\]:not\(\[data-bg-kind="none"\]\) #titlebar \{ border-bottom-color: transparent; \}/.test(ccss),
    'chrome.css: the strip hairline goes whenever a picture is up (full-size copy or the small one), not per state');
  ok(/body\[data-bg-state="ok"\]:not\(\[data-bg-kind="none"\]\) \.navrow \{ border-bottom-color: transparent; \}/.test(ccss) &&
    /body\[data-bg-state="ok"\]:not\(\[data-bg-kind="none"\]\) #well \{ border-top-color: transparent; \}/.test(ccss),
    'chrome.css: the toolbar and well hairlines follow the same rule');
  ok(!/A web page in front brings them back|A web\s+page in front, or a split, puts the blurred layer back/.test(appJs + ccss),
    'the old "a web page in front puts the blurred layer back" comments are gone');

  /* ---- 3. the tint ---------------------------------------------------- */
  global.window = {};
  require(path.join(__dirname, 'looksync', 'wash.browser.js'));
  const W = global.window.LookWash;
  ok(W && typeof W.washAlpha === 'function', 'looksync/wash.browser.js leaves window.LookWash.washAlpha');
  ok(/<script src="looksync\/wash\.browser\.js"><\/script>/.test(read('index.html')) &&
    read('index.html').indexOf('looksync/wash.browser.js') < read('index.html').indexOf('src="backdrop.js"'),
    'index.html loads wash.browser.js before backdrop.js');
  const { washFrom, deskForWashFrom, normGlass, SEED_GLASS, BITMAP_BLUR_PX } = B;
  ok(typeof washFrom === 'function' && typeof deskForWashFrom === 'function', 'backdrop.js exports washFrom and deskForWashFrom in node');
  ok(SEED_GLASS.dark.dim === 0.2 && SEED_GLASS.light.dim === 0.2 && SEED_GLASS.dark.blurPx === 0 && SEED_GLASS.light.blurPx === 0,
    'seeds: Dim .20 (CONTRACT, 2026-11-24) and blur 0 in both themes', SEED_GLASS);
  ok(normGlass({ dim: 0.4, dimAuto: false }, 'dark').dimAuto === false && !('dimAuto' in normGlass({ dim: 0.4, dimAuto: 'no' }, 'dark')),
    'normGlass keeps a boolean dimAuto and drops anything else');

  const still = 'file:///still.png?rev=4';
  const deskOk = (guard, light) => Object.assign({ state: 'ok', stillUrl: still }, light ? { guardLight: guard } : { guard: guard });
  const band = (alpha, dim, blurPx) => ({ alpha: alpha, dim: dim, blurPx: blurPx, contrast: 4.4 });
  const glass = (o) => Object.assign({ blurPx: 5, dim: 0.3, panel: 0 }, o || {});
  const pre = (d, theme) => deskForWashFrom('desktop', true, d, 'desktop|' + still, theme || 'dark');

  // Automatic, Mantle's guard at the STORED blur 5 (Quartz paints sharp regardless): valid, raises.
  let w = washFrom(W, glass(), 'dark', pre(deskOk(band(0.46, 0.3, 5))), null);
  ok(w.alpha === 0.46 && w.mode === 'auto' && w.raised && w.source === 'shared',
    'auto: a guard worked out at the stored blur 5 is valid and raises the tint', w);
  ok(w.text === 'Automatic: 0.30, raised to 0.46 so text stays readable over this picture', 'auto raised: the row says so', w.text);
  w = washFrom(W, glass(), 'dark', pre(deskOk(band(0.3, 0.3, 5))), null);
  ok(w.alpha === 0.3 && !w.raised && w.source === 'shared' && /text already reads/.test(w.text), 'auto: a valid guard at the Dim leaves it', w.text);
  w = washFrom(W, glass({ blurPx: 0 }), 'dark', pre(deskOk(band(0.46, 0.3, 5))), null);
  ok(w.alpha === 0.3 && w.source === 'dim' && /blur 5 px, not this Dim 0\.30 and blur 0 px/.test(w.reason),
    'auto: a guard for another blur is stale: the Dim, and the row says why', w.text);
  w = washFrom(W, glass({ dim: 0.5 }), 'light', pre(deskOk(band(0.55, 0.5, 5), true), 'light'), null);
  ok(w.alpha === 0.55 && w.raised && w.source === 'shared', 'auto light: guard.light raises the white tint', w);

  // Manual: exactly the Dim, the guard ignored.
  w = washFrom(W, glass({ dim: 0.2, dimAuto: false }), 'dark', pre(deskOk(band(0.8, 0.2, 5))), null);
  ok(w.alpha === 0.2 && w.mode === 'manual' && w.source === 'manual' && w.text === 'Manual: 0.20', 'manual: exactly the Dim, row "Manual: 0.20"', w);
  w = washFrom(W, glass({ dim: 0.25, dimAuto: false }), 'dark', deskForWashFrom('builtin', true, null, 'builtin|x', 'dark'), { alpha: 0.7, ratio: 4.2 });
  ok(w.alpha === 0.25 && w.mode === 'manual', 'manual over an own picture: Quartz\'s own check is ignored too', w);

  // Automatic fallbacks: the Dim, with Quartz's own reasons first.
  const fb = [
    [deskForWashFrom('none', true, null, null, 'dark'), /no picture is shown/],
    [deskForWashFrom('desktop', false, deskOk(band(0.6, 0.3, 5)), 'desktop|' + still, 'dark'), /Look Sync is off/],
    [deskForWashFrom('desktop', true, { state: 'fallback', reason: 'x' }, 'desktop|windows-wallpaper', 'dark'), /Windows' wallpaper, not Mantle's/],
    [deskForWashFrom('desktop', true, deskOk(band(0.6, 0.3, 5)), 'desktop|file:///old.png?rev=3', 'dark'), /still being prepared/],
    [deskForWashFrom('desktop', true, Object.assign(deskOk(null), { guardReason: "Mantle couldn't work out the shared value (decode)" }), 'desktop|' + still, 'dark'), /couldn't work out the shared value \(decode\)/],
    [deskForWashFrom('desktop', true, Object.assign(deskOk(null, true), { guardLightReason: 'light top band not published by Mantle yet' }), 'desktop|' + still, 'light'), /light top band not published/]
  ];
  fb.forEach(([p, re], i) => {
    const r = washFrom(W, glass(), i === fb.length - 1 ? 'light' : 'dark', p, null);
    ok(r.alpha === 0.3 && r.mode === 'auto' && !r.raised && r.source === 'dim' && re.test(r.reason) && /^Automatic: 0\.30, not raised: /.test(r.text),
      'auto fallback ' + i + ': the Dim, with the reason ' + re, r.text);
  });

  // Quartz's own picture: dark keeps its own check (max with the Dim), light says it has none.
  w = washFrom(W, glass(), 'dark', deskForWashFrom('image', true, null, 'image|1', 'dark'), { alpha: 0.52, ratio: 4.21 });
  ok(w.alpha === 0.52 && w.raised && w.source === 'own' && /worked out by Quartz: the background is Quartz's own picture/.test(w.text),
    'own picture, dark, auto: Quartz\'s own check raises it and says so', w.text);
  w = washFrom(W, glass(), 'light', deskForWashFrom('image', true, null, 'image|1', 'light'), { alpha: 0.52, ratio: 4.21 });
  ok(w.alpha === 0.3 && w.source === 'dim' && /own picture/.test(w.reason), 'own picture, light: the Dim, with the reason', w.text);
  // The shared rule missing (script did not load): the Dim, said.
  w = washFrom(null, glass(), 'dark', pre(deskOk(band(0.6, 0.3, 5))), null);
  ok(w.alpha === 0.3 && /wash\.browser\.js\) did not load/.test(w.text), 'no LookWash: the Dim unraised, and the row says why', w.text);

  /* ---- 3b. the islands look (CONTRACT "2026-11-24: the islands look (v2)") ----
     For an app on v2 it supersedes washAlpha as the tint and the shared top band: dark paints the
     STORED Dim only, never raised (by the shared top band or Quartz's own strip check); each island's own
     brightness check keeps the text readable. Light paints the same way (its check lifts instead). */
  const { paintWashFrom, islandsWash, ISLANDS_V2 } = B;
  ok(typeof paintWashFrom === 'function' && typeof islandsWash === 'function' && ISLANDS_V2 && ISLANDS_V2.dark === true && ISLANDS_V2.light === true,
    'backdrop.js exports paintWashFrom / islandsWash; both themes are on the islands look', ISLANDS_V2);
  const v2 = glass({ dim: 0.2, blurPx: 0 });
  // cloud-peaks: Quartz's own check would have raised the dark wash to .76 (v1); v2 paints the Dim.
  w = paintWashFrom(W, v2, 'dark', deskForWashFrom('builtin', true, null, 'builtin|cloud-peaks', 'dark'), { alpha: 0.76, ratio: 4.2 });
  ok(w.alpha === 0.2 && !w.raised && w.source === 'dim' && w.mode === 'islands' && w.check === true,
    'v2 dark, own picture that v1 raised to .76: painted at the Dim .20, not raised', w);
  ok(w.text === 'Dim 20%, brightness check per island', 'v2 dark: the row reads "Dim 20%, brightness check per island"', w.text);
  w = paintWashFrom(W, glass({ dim: 0.2 }), 'dark', pre(deskOk(band(0.6, 0.2, 5))), null);
  ok(w.alpha === 0.2 && !w.raised && w.source === 'dim', "v2 dark, a valid shared top band .60: not used, the Dim .20", w);
  w = paintWashFrom(W, glass({ dim: 0.45 }), 'dark', pre(deskOk(band(0.6, 0.45, 5))), null);
  ok(w.alpha === 0.45 && w.text === 'Dim 45%, brightness check per island', 'v2 dark, a stored Dim .45 wins and the row says 45%', w);
  w = paintWashFrom(W, glass({ dim: 0.1 }), 'dark', null, { alpha: 0.8 });
  ok(w.alpha === 0.2, 'v2 dark, a Dim below .20 paints .20', w);
  w = paintWashFrom(W, glass({ dim: 0.3, dimAuto: false }), 'dark', null, { alpha: 0.8 });
  ok(w.alpha === 0.3 && w.check === false && w.text === 'Dim 30%, brightness check off' && /switched off/.test(w.reason),
    'v2 dark, dimAuto false: the Dim, the check off and said', w);
  w = paintWashFrom(null, v2, 'dark', null, { alpha: 0.76 });
  ok(w.alpha === 0.2 && w.source === 'dim', 'v2 dark needs no washAlpha: the Dim even when wash.browser.js is missing', w);
  // light: the islands look too, a valid desktop.guard.light is not used (the Dim only, as dark)
  w = paintWashFrom(W, glass({ dim: 0.5 }), 'light', pre(deskOk(band(0.55, 0.5, 5), true), 'light'), null);
  ok(w.alpha === 0.5 && !w.raised && w.source === 'dim' && w.mode === 'islands' && w.check === true &&
     w.text === 'Dim 50%, brightness check per island' && /lightens itself/.test(w.reason),
    'v2 light: a valid shared top band .55 is not used, the Dim .50; the islands lighten', w);
  w = paintWashFrom(W, glass({ dim: 0.2, dimAuto: false }), 'light', null, null);
  ok(w.alpha === 0.2 && w.check === false && w.text === 'Dim 20%, brightness check off', 'v2 light, dimAuto false: the Dim, the check off', w);
  // the wiring: washFor goes through paintWashFrom, and the dark refresh paints its answer
  ok(/function washFor\(g, theme, own\) \{[\s\S]{0,200}return paintWashFrom\(window\.LookWash, g, t, ISLANDS_V2\[t\] \? null : deskForWash\(t\), own\);/.test(bjs),
    'washFor uses paintWashFrom (no desktop lookup for a v2 theme)');

  /* ---- 4. sharp, the same in every state ------------------------------ */
  ok(BITMAP_BLUR_PX === 0, 'the bitmap blur is 0 (sharp)');
  const planSrc = bjs.slice(bjs.indexOf('  function plan(cfg) {'), bjs.indexOf('  /** A desktop fallback whose reason changed'));
  ok(/blurPx: BITMAP_BLUR_PX, saturate: 100/.test(planSrc) && !/glassFor\(/.test(planSrc),
    'plan(): the bitmap is never blurred or saturated, whatever the synced blur (it reads no glass)', planSrc.slice(0, 300));
  ok(!/LIGHT_SATURATE/.test(bjs), 'no saturate constant left in backdrop.js');
  ok(/saturate: 100,/.test(bjs.slice(bjs.indexOf('function glassSnapshot()'), bjs.indexOf('function glassKeyOf('))),
    'state().glass.saturate is 100 in both themes');
  const cssCode = bcss.replace(/\/\*[\s\S]*?\*\//g, '');
  // The approved floating look's top shade took the old Home-only 96px scrim's place: theme-free, on
  // whenever a picture is shown (whatever tab is in front), rgb(8 10 12 / .28) at the top, 0 by 180px.
  ok(!/96px/.test(cssCode) && (cssCode.match(/::after/g) || []).length === 3
    && /\.backdrop::after \{[^}]*linear-gradient\(180deg, rgb\(var\(--shade-rgb\) \/ 0\.28\) 0, rgb\(var\(--shade-rgb\) \/ 0\) 180px\)/.test(cssCode)
    && /body\[data-bg-home\] \.backdrop::after/.test(cssCode), "backdrop.css: no Home-only scrim; the design's top shade over the picture");
  ok(!/saturate\(/.test(cssCode), 'backdrop.css: no saturate()');
  ok(/var\(--chrome-glass-a, 0\.2\)\)/.test(cssCode) && !/var\(--chrome-glass-a, 0\.(5|45|3)\)/.test(cssCode),
    'backdrop.css: the wash fallback is the seed Dim .20 in both themes (CONTRACT, 2026-11-24)');

  /* ---- 5. a new picture while the Home is up: a cross-fade ------------- */
  // backdrop.js swapHomePicture over a tiny fake element: the old picture stays on an under-layer (a copy of
  // .bg-clear-img with its lined-up box) while the new one fades in over it, and the under-layer goes when the
  // fade ends (animationend / animationcancel / a fallback timer); reduced motion, or nothing up yet, is a plain swap.
  const fakeEl = (cls) => ({
    className: cls, style: {}, attrs: {}, parentNode: null, children: [], listeners: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
    getAttribute(k) { return this.hasAttribute(k) ? this.attrs[k] : null; },
    cloneNode() { const c = fakeEl(this.className); Object.assign(c.style, this.style); Object.assign(c.attrs, this.attrs); return c; },
    appendChild(n) { n.parentNode = this; this.children.push(n); return n; },
    insertBefore(n, ref) { n.parentNode = this; const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, n); return n; },
    removeChild(n) { this.children = this.children.filter((c) => c !== n); n.parentNode = null; return n; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((g) => g !== f); },
    fire(t, ev) { (this.listeners[t] || []).slice().forEach((f) => f(Object.assign({ type: t, target: this }, ev || {}))); }
  });
  const homeWith = (bg) => {
    const box = fakeEl('bg-clear');
    const img = box.appendChild(fakeEl('bg-clear-img'));
    if (bg) {
      img.style.backgroundImage = bg;
      img.style.width = '2560px'; img.style.height = '1440px'; img.style.transform = 'translate(-120px, -48px)';
      img.setAttribute('data-lined', '');
    }
    return { box, img };
  };
  const S = B.swapHomePicture;
  ok(typeof S === 'function', 'backdrop.js exports swapHomePicture in node');
  if (typeof S === 'function') {
    const realSet = global.setTimeout, realClear = global.clearTimeout;
    let timers = [];
    global.setTimeout = (f, ms) => { timers.push({ f, ms }); return timers.length; };
    global.clearTimeout = () => {};
    try {
      // a second picture while the Home is on: the old one under the new one during the fade
      let h = homeWith('url("file:///a.jpg")');
      let s = S(h.img, 'url("file:///b.jpg")', true);
      const under = s && s.under;
      ok(!!under && h.box.children.length === 2 && h.box.children[0] === under && h.box.children[1] === h.img,
        'second picture, Home on: an under-layer sits right under the picture during the fade', h.box.children.map((c) => c.className));
      ok(!!under && under.style.backgroundImage === 'url("file:///a.jpg")' && h.img.style.backgroundImage === 'url("file:///b.jpg")',
        'the under-layer keeps the OLD picture, the layer above has the new one', under && under.style);
      ok(!!under && under.style.width === '2560px' && under.style.height === '1440px' && under.style.transform === 'translate(-120px, -48px)' &&
        under.hasAttribute('data-lined'), 'the under-layer sits exactly where the old picture sat (the lined-up box and translate)', under && under.style);
      ok(!!under && under.className === 'bg-clear-under' && !under.hasAttribute('data-swap'),
        'the under-layer is not a second .bg-clear-img (frost.js and the e2e find the picture by that class) and does not animate', under && under.className);
      ok(h.img.hasAttribute('data-swap'), 'the new picture fades in (data-swap, backdrop.css bg-home-swap)');
      ok(timers.length === 1 && timers[0].ms >= 280, 'a fallback timer takes the under-layer away even if no animation event comes', timers);
      h.img.fire('animationend', { animationName: 'bg-home-swap' });
      ok(h.box.children.length === 1 && h.box.children[0] === h.img && !h.img.hasAttribute('data-swap') && s.under === null,
        'the fade done: the under-layer is gone and nothing is left animating or filling', h.box.children.map((c) => c.className));
      // cancelled (the layer hidden mid-fade) and the fallback timer both end it too
      timers = [];
      h = homeWith('url("file:///a.jpg")');
      s = S(h.img, 'url("file:///c.jpg")', true);
      h.img.fire('animationcancel', { animationName: 'bg-home-swap' });
      ok(h.box.children.length === 1 && !h.img.hasAttribute('data-swap'), 'animationcancel ends the swap as well');
      timers = [];
      h = homeWith('url("file:///a.jpg")');
      s = S(h.img, 'url("file:///d.jpg")', true);
      if (timers[0]) timers[0].f();
      ok(h.box.children.length === 1 && !h.img.hasAttribute('data-swap') && s && s.under === null, 'the fallback timer ends the swap');
      // reduced motion: a plain swap
      timers = [];
      h = homeWith('url("file:///a.jpg")');
      s = S(h.img, 'url("file:///b.jpg")', false);
      ok(s === null && h.box.children.length === 1 && h.img.style.backgroundImage === 'url("file:///b.jpg")' && !h.img.hasAttribute('data-swap') && timers.length === 0,
        'reduced motion: a plain swap, no under-layer, no fade', h.box.children.map((c) => c.className));
      // nothing up yet (the first show): plain, the layer's own bg-home-in does the fade
      h = homeWith(null);
      s = S(h.img, 'url("file:///b.jpg")', true);
      ok(s === null && h.box.children.length === 1 && h.img.style.backgroundImage === 'url("file:///b.jpg")' && !h.img.hasAttribute('data-swap'),
        'first picture: a plain set (homeIn fades the whole layer in)');
    } finally {
      global.setTimeout = realSet;
      global.clearTimeout = realClear;
    }
  }
  const sync = bjs.slice(bjs.indexOf('  function syncHome() {'), bjs.indexOf('  function homeSnapshot()'));
  ok(/swapHomePicture\(clearImgEl, [^\n]+, home\.on && !reducedMotion\(\)\);/.test(sync),
    'syncHome cross-fades only while the Home is on and motion is not reduced', sync.slice(0, 600));
  const outSrc = bjs.slice(bjs.indexOf('  function homeOut() {'), bjs.indexOf('  function syncHome() {'));
  ok(/endHomeSwap\(\)/.test(outSrc), 'homeOut ends a running swap (no under-layer left behind)');
  ok(/\.bg-clear > \.bg-clear-img\[data-swap\] \{ animation: bg-home-swap 280ms var\(--ease\) backwards; \}/.test(bcss) &&
     /@keyframes bg-home-swap \{ from \{ opacity: 0; \} \}/.test(bcss),
    'backdrop.css: the new picture fades in 280ms with --ease, opacity only (a transform would undo the lined translate), backwards');
  ok(/\.bg-clear > \.bg-clear-img,\s*\.bg-clear > \.bg-clear-under \{/.test(bcss) && /\.bg-clear > \.bg-clear-img\[data-lined\],\s*\.bg-clear > \.bg-clear-under\[data-lined\] \{/.test(bcss),
    'backdrop.css: the under-layer is placed by the same rules as the picture');
  const rm = bcss.slice(bcss.indexOf('@media (prefers-reduced-motion: reduce)'));
  ok(/\.bg-clear > \.bg-clear-img\[data-swap\]/.test(rm), 'backdrop.css: reduced motion, no swap animation');
} catch (e) {
  fail++;
  fails.push('HARNESS ERROR ' + (e && e.stack || e));
}

if (fails.length) console.log(fails.map((f) => 'FAIL ' + f).join('\n'));
console.log(`backdrop: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
