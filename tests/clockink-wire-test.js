// tests/clockink-wire-test.js - the Home clock's ink, wired: what newtab.html, newtab.css, tokens.css,
// newtab.js, frost.js, app.js and log.js must carry for clockink.js's decision to reach the screen and the log.
// Pure node: source reads (comments stripped), app.js's parseClockInkLine run in a vm, log.js's words
// written to a file in the OS temp folder.
//   - newtab.html loads clockink.js after frost.js and before newtab.js, and has the scrim element;
//   - the inks, lifts and scrims are tokens with the spec's exact values; the three pieces read one ink;
//     colour, lift and scrim fade together on --m-ease-look; reduced motion = instant;
//   - newtab.js decides through ClockInk.decide, sets data-ink="dark" and --clock-scrim, and never listens
//     to the theme; frost.js lends the LIGHT copy's samples; the chrome sends the shade and the drag state;
//   - the cap's console line is checked by the chrome and worded by log.js.
// CLOCKINK_ROOT=<dir> reads another tree. CRLF-safe. One summary line: "clockink-wire: N passed, M failed".
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.CLOCKINK_ROOT ? path.resolve(process.env.CLOCKINK_ROOT) : path.join(__dirname, '..');
const read = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'); } catch (e) { return ''; } };
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
let pass = 0, fail = 0;
function check(name, fn) {
  let ok = false, got;
  try { const r = fn(); ok = r === true || (r && r.ok === true); got = r && r.got; } catch (e) { got = 'threw: ' + ((e && e.message) || e); }
  if (ok) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}

const html = read('newtab.html');
const css = strip(read('newtab.css'));
const tok = strip(read('tokens.css'));
const njs = strip(read('newtab.js'));
const fjs = strip(read('frost.js'));
const ajs = read('app.js');
const ljs = strip(read('log.js'));
const rule = (sel) => { const m = css.match(new RegExp('(^|\\n)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}')); return m ? m[2] : ''; };

// ---- the page ------------------------------------------------------------------------------------------
check('newtab.html loads clockink.js after frost.js and before newtab.js', () => {
  const a = html.indexOf('<script src="frost.js">'), b = html.indexOf('<script src="clockink.js">'), c = html.indexOf('<script src="newtab.js">');
  return { ok: a > 0 && b > a && c > b, got: [a, b, c] };
});
check('the clock has its scrim element, hidden from assistive tech', () => /<section id="mod-clock"[\s\S]*?<span class="clock-scrim" aria-hidden="true"><\/span>[\s\S]*?<\/section>/.test(html));

// ---- the look ------------------------------------------------------------------------------------------
check("tokens: the dark ink's lift is the spec's paper shadow", () => /--text-lift-paper: 0 1px 2px rgba\(244, 247, 248, 0\.35\), 0 2px 18px rgba\(244, 247, 248, 0\.28\);/.test(tok));
check("tokens: the light ink's lift is today's --text-lift", () => /--text-lift: 0 1px 2px rgba\(0, 14, 18, 0\.35\), 0 2px 18px rgba\(0, 14, 18, 0\.28\);/.test(tok));
check('tokens: the scrims #0A0C0E and #F4F7F8; the inks #eef6f7 and #0f1e21', () =>
  /--scrim-shade-rgb: 10 12 14;/.test(tok) && /--scrim-paper-rgb: 244 247 248;/.test(tok) && /--look-text: #eef6f7;/.test(tok) && /--look-ink: #0f1e21;/.test(tok));
check('.module-clock: light ink and lift by default, isolated for its scrim', () => {
  const r = rule('.module-clock');
  return { ok: /--clock-ink: var\(--look-text\)/.test(r) && /--clock-lift: var\(--text-lift\)/.test(r) && /--clock-scrim-rgb: var\(--scrim-shade-rgb\)/.test(r)
    && /--clock-fade: var\(--dur-slow\)/.test(r) && /isolation: isolate/.test(r), got: r };
});
check('.module-clock[data-ink="dark"]: dark ink, the paper lift, the paper scrim', () => {
  const r = rule('.module-clock[data-ink="dark"]');
  return { ok: /--clock-ink: var\(--look-ink\)/.test(r) && /--clock-lift: var\(--text-lift-paper\)/.test(r) && /--clock-scrim-rgb: var\(--scrim-paper-rgb\)/.test(r), got: r };
});
check('time, AM/PM and date read the one ink at full strength (no --look-text-2 left)', () => {
  const t = rule('.mod-time'), p = rule('.mod-time-period'), d = rule('.mod-date');
  return { ok: /color: var\(--clock-ink\)/.test(t) && /color: inherit/.test(p) && /color: var\(--clock-ink\)/.test(d)
    && !/look-text-2/.test(t + p + d) && /text-shadow: var\(--clock-lift\)/.test(t) && /text-shadow: var\(--clock-lift\)/.test(d), got: [t, p, d] };
});
check('colour, lift and scrim fade together over --clock-fade on --m-ease-look', () => {
  const t = rule('.mod-time'), d = rule('.mod-date'), s = rule('.clock-scrim'), b = rule('.clock-scrim::before');
  const both = /transition: color var\(--clock-fade\) var\(--m-ease-look\), text-shadow var\(--clock-fade\) var\(--m-ease-look\)/;
  return { ok: both.test(t) && both.test(d) && /transition: opacity var\(--clock-fade\) var\(--m-ease-look\)/.test(s)
    && /transition: background-color var\(--clock-fade\) var\(--m-ease-look\)/.test(b) && /opacity: var\(--clock-scrim, 0\)/.test(s), got: [t, d, s, b] };
});
check('reduced motion: the change is instant', () => /@media \(prefers-reduced-motion: reduce\) \{\s*\.mod-time, \.mod-date, \.clock-scrim, \.clock-scrim::before \{ transition: none; \}/.test(css));
check('the scrim: one rounded rect, blurred into its feather, behind the text, never a band; [hidden] wins', () => {
  const s = rule('.clock-scrim'), b = rule('.clock-scrim::before');
  return { ok: /z-index: -1/.test(s) && /overflow: hidden/.test(s) && /pointer-events: none/.test(s) && /border-radius: var\(--look-r-l\)/.test(b)
    && /filter: blur\(8px\)/.test(b) && /\.clock-scrim\[hidden\] \{ display: none; \}/.test(css) && !/width: 100(vw|%)/.test(s), got: [s, b] };
});

// ---- the Home's code -----------------------------------------------------------------------------------
check('newtab.js decides through ClockInk.decide with the check, the last side and three pieces', () =>
  /CK\.decide\(\{ check: g\.check, last: clockInkLast, pieces: pieces \}\)/.test(njs) && /\['time', clockTime\], \['period', clockPeriod\], \['date', clockDate\]/.test(njs));
check('newtab.js paints data-ink="dark" and --clock-scrim on .module-clock', () =>
  /clockModule\.setAttribute\('data-ink', 'dark'\)/.test(njs) && /clockModule\.style\.setProperty\('--clock-scrim'/.test(njs));
check('the ground: samples under the painted wash (--wash-rgb x Dim) with the top shade (0.28 over 180 px) from Frost, never a capture', () =>
  /F\.samplesAt\(box\)/.test(njs) && /CK\.groundOf\(got\.samples\[k\], g\.dim, a, shadeRgb, washRgb\)/.test(njs) && /const washRgb = clockRgbVar\('--wash-rgb'\)/.test(njs)
  && /--wash-rgb: 9 10 11;/.test(tok) && /background: rgb\(var\(--wash-rgb\) \/ var\(--chrome-glass-a, 0\.2\)\)/.test(read('backdrop.css')) && /alpha: 0\.28, reach: 180/.test(njs)
  && !/capturePage|getDisplayMedia|drawImage\(video/.test(njs));
check('re-decides on the ground, a resize when it ends, the boxes, a layout; never on the theme, never per frame', () => {
  const block = (njs.match(/function clockInkSoon[\s\S]*?window\.__clockInk = /) || [''])[0];
  return { ok: /addEventListener\('frostground'/.test(block) && /clockInkSoon\('resize', CLOCK_INK_RESIZE_MS\)/.test(block) && /new ResizeObserver\(function \(\) \{ clockInkSoon\('boxes'\); \}\)/.test(block)
    && /clockInkSoon\('layout'\)/.test(njs) && !/data-theme|requestAnimationFrame|setInterval/.test(block), got: block.length };
});
check('a Dim drag decides on its release (held), and the last side is kept for a re-drawn block', () =>
  /if \(g\.held\)/.test(njs) && /localStorage\.setItem\(CLOCK_INK_KEY, d\.side\)/.test(njs) && /clockInkLast = \{ side: s, logKey: '' \}/.test(njs));
check("the ink's fade comes from ClockInk.fadeFor: 280 ms only with the sharp layer's bg-home-in, else --dur-slow 200 ms", () =>
  /CLOCK_FADE_MS = \{ sharpIn: 280, normal: 200 \}/.test(njs) && /bg-home-in 280ms/.test(read('backdrop.css'))
  && /--dur-slow: 200ms/.test(tok) && /--clock-fade: var\(--dur-slow\)/.test(css)
  && /CK\.fadeFor\(\{ first: first, sharpBefore: clockSharpSeen, sharpNow: sharpNow \}\)/.test(njs)
  && /clockSharpSeen = sharpNow/.test(njs) && !/CLOCK_PICTURE_FADE_MS|byPicture/.test(njs));
check('a swap on a sharp layer already showing sets no 280 ms fade (vm: paintClockInk with fade 200 vs 280)', () => {
  const m = njs.match(/function paintClockInk\(d, boxes, fade\) \{[\s\S]*?\n\}/);
  if (!m) return { ok: false, got: 'no paintClockInk(d, boxes, fade)' };
  const run = (fade) => {
    const props = {}, attrs = {};
    const mod = { title: '', removeAttribute: (k) => { delete attrs[k]; }, setAttribute: (k, v) => { attrs[k] = v; },
      style: { setProperty: (k, v) => { props[k] = v; }, removeProperty: (k) => { delete props[k]; } } };
    vm.runInNewContext(m[0] + '\npaintClockInk({ side: "light", scrim: 0 }, [], fade);',
      { clockModule: mod, clockScrim: null, clockScrimShown: 0, CLOCK_FADE_MS: { sharpIn: 280, normal: 200 }, fade, setTimeout: () => 0, getComputedStyle: () => ({}) });
    return props['--clock-fade'];
  };
  const swap = run(200), first = run(280), instant = run(0);
  return { ok: swap === undefined && first === '280ms' && instant === '0s', got: { swap, first, instant } };
});
check("the chrome says whether the sharp picture layer is up, and re-pushes when it comes or goes; the Home keeps it", () =>
  /const sharp = !!\(document\.body && document\.body\.hasAttribute\('data-bg-home'\)\)/.test(ajs) && /held: glassHeld, sharp \}/.test(ajs)
  && /new MutationObserver\(scheduleLookAlign\)\.observe\(document\.body, \{ attributes: true, attributeFilter: \['data-bg-home'\] \}\)/.test(ajs)
  && /if \(typeof p\.sharp === 'boolean'\) guestSharp = p\.sharp/.test(fjs) && /sharp: guestSharp/.test(fjs) && /sharp: String\(g\.sharp\)/.test(fjs));
check('frost.js lends the LIGHT blurred copy under a rect, and announces ground changes', () =>
  /samplesFromPixels\(copies\.light\.lum, geo, rect\)/.test(fjs) && /new CustomEvent\('frostground'/.test(fjs) && /pure\.samplesAt = samplesAt/.test(fjs));
check("the chrome sends the top shade's place and the Dim drag's state with the frost push", () =>
  /shade: frostShadeFor\(vr\), held: glassHeld/.test(ajs) && /addEventListener\('lookglass'/.test(ajs) && /getComputedStyle\(backdropEl, '::after'\)/.test(ajs));

// ---- the cap's log line --------------------------------------------------------------------------------
let parse = null;
try {
  const a = ajs.indexOf("const CLOCK_INK_PREFIX = 'newtab:clock-ink ';"), b = ajs.indexOf('function handleClockInkLine(');
  if (a > 0 && b > a) { const ctx = {}; vm.runInNewContext(ajs.slice(a, b) + '\nthis.parse = parseClockInkLine;', ctx); parse = ctx.parse; }
} catch (e) { parse = null; }
check("app.js parses the cap line: side, scrim and the short pieces, numbers only", () => {
  const m = parse && parse('newtab:clock-ink ' + JSON.stringify({ side: 'dark', scrim: 0.48, short: [{ id: 'period', ratio: 3.712, floor: 4.5 }] }));
  return { ok: !!m && m.side === 'dark' && m.scrim === 0.48 && m.short.length === 1 && m.short[0].ratio === 3.71, got: m };
});
check('app.js refuses a line with other pieces, text or no short piece', () => {
  if (!parse) return false;
  const bad = [
    'newtab:clock-ink ' + JSON.stringify({ side: 'grey', scrim: 0.48, short: [{ id: 'date', ratio: 1, floor: 4.5 }] }),
    'newtab:clock-ink ' + JSON.stringify({ side: 'dark', scrim: 0.48, short: [{ id: '<b>x</b>', ratio: 1, floor: 4.5 }] }),
    'newtab:clock-ink ' + JSON.stringify({ side: 'dark', scrim: 0.48, short: [] }),
    'newtab:clock-ink not json',
  ];
  return { ok: bad.every((l) => parse(l) === null), got: bad.map((l) => parse(l)) };
});
check('log.js words the cap line in its own words', () => {
  const L = require(path.join(ROOT, 'log.js'));
  const file = path.join(os.tmpdir(), 'clockink-wire-' + process.pid + '.log');
  try { fs.unlinkSync(file); } catch (e) { /* none */ }
  const log = L.createQuartzLog({ file, appDir: 'C:\\app', home: 'C:\\Users\\you', user: 'you', say: () => {} });
  const wrote = typeof log.clockInk === 'function' && log.clockInk({ side: 'dark', scrim: 0.48, short: [{ id: 'period', ratio: 3.71, floor: 4.5 }] });
  const refused = typeof log.clockInk === 'function' && log.clockInk({ side: 'dark', scrim: 0.48, short: [{ id: 'nope', ratio: 1, floor: 1 }] });
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { text = ''; }
  try { fs.unlinkSync(file); } catch (e) { /* gone */ }
  return { ok: !!wrote && !refused && /Home clock: dark ink with its scrim at the cap 0\.48 still misses the floor for AM\/PM \(3\.71:1, floor 4\.5:1\)/.test(text), got: text.split('\n').slice(-3) };
});
check("log.js's chrome handler takes kind 'clock-ink'", () => /p\.kind === 'clock-ink'\) log\.clockInk\(/.test(ljs));

// ---- the tests and the pictures ------------------------------------------------------------------------
check('the suite lists clockink-e2e', () => /\{ name: 'clockink-e2e', file: 'clockink-e2e\.js', e2e: true \}/.test(read('tools/run-suite.js')));
check("look-shots' clock-ink set: Peaks in cloud, Misty woods, Sand ripples, Dark water, all built-in", () => {
  const ls = read('tools/look-shots.js');
  const m = ls.match(/const SETS = \{ 'clock-ink': \[([^\]]*)\] \};/);
  const ids = m ? m[1].split(',').map((s) => s.trim().replace(/'/g, '')) : [];
  const cat = JSON.parse(read('assets/backgrounds/catalog.json') || '[]');
  const list = Array.isArray(cat) ? cat : [];
  const titles = ids.map((id) => (list.find((x) => x.file === id + '.jpg') || {}).title);
  return { ok: ids.join() === 'cloud-peaks,misty-woods,sand-ripples,dark-water' && titles.join() === 'Peaks in cloud,Misty woods,Sand ripples,Dark water'
    && ids.every((id) => fs.existsSync(path.join(ROOT, 'assets', 'backgrounds', id + '.jpg'))) && !/desktop|wallpaper/i.test(m ? m[1] : 'x'), got: { ids, titles } };
});

console.log('clockink-wire: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
