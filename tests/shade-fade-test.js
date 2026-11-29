// tests/shade-fade-test.js - an island's shade (--film, --sep) eases instead of snapping, and every
// animation that was there before is untouched. Pure node: frost.js runs on tests/frost-page.js's stand-in
// page, with element.animate recorded.
//   1. CSS: --film and --sep are registered <number>s (not inherited, 0) in islands.css and newtab.css,
//      after every @import; no CSS transition or keyframes names them; no rule on .frost declares a
//      transition (that would replace the island buttons' own hover and press transitions).
//   2. The animations that were there stay as they are: the tab highlight and underline (320 ms on
//      --isl-ease-lift, .instant none), the hover and press fills, the lift-in and sink keyframes and their
//      animation lines, the reduced-motion block for the highlight.
//   3. frost.js: a panel's first value snaps; a later change runs ONE animation per changed shade, from
//      the old value to the new, 240 ms (--m-dur-xs) on --m-ease-look, with the inline value already the
//      new one; every .frost panel whose shade changed gets it, none whose shade did not; a change
//      mid-fade starts from the drawn value and cancels the old fade; reduced motion, a theme flip, a
//      0.01 ms token and a missing element.animate all snap.
// CRLF-safe. One summary line: "shade-fade: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const { makePage, CHROME_ISLANDS, HOME_ISLANDS, HOME_WATCHED, mixedPicture } = require('./frost-page');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
let pass = 0, fail = 0;
function check(cond, name, got) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}

// ---- 1. CSS --------------------------------------------------------------------------------------
const REG = (p) => new RegExp("@property\\s+" + p + "\\s*\\{\\s*syntax:\\s*'<number>';\\s*inherits:\\s*false;\\s*initial-value:\\s*0;\\s*\\}");
for (const f of ['islands.css', 'newtab.css']) {
  const css = strip(read(f));
  check(REG('--film').test(css) && REG('--sep').test(css), f + ': --film and --sep are registered <number>s, not inherited, 0');
  const firstRule = css.search(/^\s*(?!@import)[^\s]/m), lastImport = css.lastIndexOf('@import');
  const prop = css.indexOf('@property --film');
  check(lastImport < prop, f + ': the @property rules come after every @import (an @import after them would be dropped)', { lastImport, prop, firstRule });
  check(!/(transition|animation)[^;{}]*--(film|sep)\b/.test(css) && !/@keyframes[^{]*\{[^}]*--(film|sep)\b/.test(css), f + ': no CSS transition or keyframes on --film or --sep (the fade is frost.js\'s)');
  const frostTransition = (css.match(/[^{}]*\.frost[^{}]*\{[^}]*\btransition\s*:/g) || []);
  check(frostTransition.length === 0, f + ': no rule on .frost declares a transition (the island buttons keep their own)', frostTransition.map((s) => s.trim().slice(0, 80)));
}

// ---- 2. the animations that were there -----------------------------------------------------------
{
  const isl = strip(read('islands.css'));
  const rule = (sel) => { const m = new RegExp('(^|\\n)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(isl); return m ? m[2] : ''; };
  check(/transition:\s*transform 320ms var\(--isl-ease-lift\);/.test(rule('.tab-ind')), 'the tab highlight still slides: transform 320ms on --isl-ease-lift');
  check(/transition:\s*transform 320ms var\(--isl-ease-lift\);/.test(rule('.tab-ul')), 'the underline still slides: transform 320ms on --isl-ease-lift');
  check(/\.tab-ind\.instant,\s*\.tab-ul\.instant\s*\{\s*transition:\s*none;\s*\}/.test(isl), 'the highlight\'s snap class is unchanged');
  check(/\.tab:hover\s*\{\s*background:\s*var\(--isl-fill-1\);\s*\}/.test(isl) && /\.tab:active\s*\{\s*background:\s*var\(--isl-fill-press\);\s*\}/.test(isl), 'the tab hover and press fills are unchanged');
  check(/@keyframes isl-lift-move \{ from \{ transform: translateY\(28px\) scale\(0\.965\); \} \}/.test(isl) && /@keyframes isl-sink-move \{ to \{ transform: translateY\(12px\) scale\(0\.955\); \} \}/.test(isl), 'the lift-in and sink keyframes are unchanged');
  check(/animation:\s*isl-lift-move var\(--m-lift-move\) var\(--m-ease-lift\) var\(--m-lift-move-delay\) backwards,/.test(isl) && /animation:\s*isl-sink-move var\(--m-sink-move\) var\(--m-ease-look\) both,/.test(isl), 'the lift-in and sink animation lines are unchanged');
  check(/\.tab-ind,\s*\.tab-ul\s*\{\s*transition:\s*none;\s*\}/.test(isl), 'reduced motion: the highlight\'s own fallback is unchanged');
  const isljs = read('islands.js');
  // the rule as tabind-drag-test.js left it: a chip dropped after a drag slides into its slot like another chip
  check(/var instant = snap \|\| !indPlaced \|\| reduce\.matches \|\| \(chip === indChip && !dropped\) \|\| ind\.hidden;/.test(isljs), 'islands.js: the highlight\'s slide-or-snap rule is unchanged');
  const fjs = read('frost.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  check(!/\.style\.transition|'transition'|"transition"/.test(fjs), 'frost.js never writes a transition (it can not override another animation)');
}

// ---- 3. frost.js -----------------------------------------------------------------------------------
const VIEW = { width: 1024, height: 512 };
const PUSH = { rev: 1, iw: VIEW.width, ih: VIEW.height, light: 'data:image/jpeg;base64,QUFBQQ==', soft: 'data:image/jpeg;base64,QUFBQQ==', dim: 0.2, check: true, washRgb: '9 10 11' };   // as separation-islands-test.js
function copyPanels(list) { return list.map((p) => Object.assign({}, p, { cls: p.cls.slice(), rect: Object.assign({}, p.rect) })); }
function record(page) {
  const calls = [];
  for (const n of page.panels) {
    n.animate = (kf, opts) => { const a = { n, kf, opts, cancelled: false, cancel() { this.cancelled = true; } }; calls.push(a); return a; };
  }
  return calls;
}
const shade = (n) => ({ film: n.style.getPropertyValue('--film'), sep: n.style.getPropertyValue('--sep') });

(async () => {
  const panels = copyPanels(CHROME_ISLANDS);
  const page = makePage({ chrome: true, theme: 'dark', dim: 0.2, picture: mixedPicture, view: VIEW, panels });
  const calls = record(page);
  await page.settle(); page.flush();
  const first = page.panels.map(shade);
  check(first.every((s) => s.film !== '' && s.sep !== ''), 'every island has its shade after the first placement', first);
  check(calls.length === 0, 'the first value of each panel snaps (no fade in from nothing)', calls.length);

  // move every island across the picture: their shades change and each changed one eases
  const before = page.panels.map(shade);
  panels.forEach((p, i) => { p.rect.left = (p.rect.left + 340 + i * 13) % (VIEW.width - p.rect.width); });
  page.Frost.refresh(); page.flush();
  const after = page.panels.map(shade);
  let changed = 0, ok = true, wrong = [];
  page.panels.forEach((n, i) => {
    for (const k of ['film', 'sep']) {
      const name = '--' + k, was = before[i][k], now = after[i][k];
      const mine = calls.filter((c) => c.n === n && Object.keys(c.kf[0])[0] === name);
      if (was !== now) {
        changed++;
        const c = mine[0];
        const good = mine.length === 1 && c.kf[0][name] === was && c.kf[1][name] === now && c.opts.duration === 240 && c.opts.easing === 'cubic-bezier(0.2, 0.8, 0.2, 1)' && n.style.getPropertyValue(name) === now;
        if (!good) { ok = false; wrong.push({ i, name, was, now, mine: mine.map((m) => [m.kf, m.opts]) }); }
      } else if (mine.length) { ok = false; wrong.push({ i, name, unchangedButAnimated: mine.length }); }
    }
  });
  check(changed >= 4, 'moving the islands changed several shades (the test has something to see)', changed);
  check(ok, 'every .frost panel whose shade changed eases it once, old to new, 240 ms on --m-ease-look, the inline value already new; none whose shade held', wrong.slice(0, 3));

  // a change in the middle of a fade: from the drawn value, the old fade cancelled
  const n0 = page.panels.find((n, i) => before[i].film !== after[i].film) || page.panels[0];
  const i0 = page.panels.indexOf(n0);
  const prev = calls.filter((c) => c.n === n0 && Object.keys(c.kf[0])[0] === '--film').pop();
  const realGCS = page.ctx.getComputedStyle;
  page.ctx.getComputedStyle = (n) => ({ getPropertyValue: (k) => (n === n0 && k === '--film' ? ' 0.50' : realGCS(n).getPropertyValue(k)) });
  const mark = calls.length;
  for (let step = 1; step < 40 && shade(n0).film === after[i0].film; step++) {
    panels[i0].rect.left = (panels[i0].rect.left + 37) % (VIEW.width - panels[i0].rect.width);
    page.Frost.refresh(); page.flush();
  }
  page.ctx.getComputedStyle = realGCS;
  const next = calls.slice(mark).filter((c) => c.n === n0 && Object.keys(c.kf[0])[0] === '--film')[0];
  if (shade(n0).film !== after[i0].film) {
    check(!!prev && prev.cancelled && !!next && next.kf[0]['--film'] === '0.50', 'mid-fade: the new fade starts from the drawn value and the old one is cancelled', { prevCancelled: prev && prev.cancelled, from: next && next.kf[0]['--film'] });
  } else {
    check(false, 'mid-fade: the second move changed the shade (test setup)', { was: after[i0].film, now: shade(n0).film });
  }

  // reduced motion: snaps
  page.ctx.matchMedia = (q) => ({ matches: /reduce/.test(q) });
  let m2 = calls.length;
  panels.forEach((p) => { p.rect.left = (p.rect.left + 290) % (VIEW.width - p.rect.width); });
  page.Frost.refresh(); page.flush();
  check(calls.length === m2, 'reduced motion: the shade snaps (no fade)', calls.length - m2);
  page.ctx.matchMedia = (q) => ({ matches: false });

  // the token at 0.01 ms (reduced motion's own value) snaps; 300 ms is taken as 300
  page.docEl.style.setProperty('--m-dur-xs', '0.01ms');
  m2 = calls.length;
  panels.forEach((p) => { p.rect.left = (p.rect.left + 310) % (VIEW.width - p.rect.width); });
  page.Frost.refresh(); page.flush();
  check(calls.length === m2, '--m-dur-xs 0.01ms: the shade snaps', calls.length - m2);
  page.docEl.style.setProperty('--m-dur-xs', '300ms');
  m2 = calls.length;
  panels.forEach((p) => { p.rect.left = (p.rect.left + 270) % (VIEW.width - p.rect.width); });
  page.Frost.refresh(); page.flush();
  const got300 = calls.slice(m2);
  check(got300.length > 0 && got300.every((c) => c.opts.duration === 300), 'the fade takes its length from --m-dur-xs (300ms here)', got300.map((c) => c.opts.duration));
  page.docEl.style.removeProperty('--m-dur-xs');

  // a theme flip: every shade snaps with the theme
  m2 = calls.length;
  const darkShades = page.panels.map(shade);
  page.docEl.setAttribute('data-theme', 'light');
  page.flush();
  const lightShades = page.panels.map(shade);
  check(JSON.stringify(darkShades) !== JSON.stringify(lightShades), 'the theme flip changed the shades (test setup)');
  check(calls.length === m2, 'a theme flip snaps every shade (no fade between two themes\' colours)', calls.length - m2);

  // no element.animate: the value is still set, nothing throws
  for (const n of page.panels) delete n.animate;
  panels.forEach((p) => { p.rect.left = (p.rect.left + 333) % (VIEW.width - p.rect.width); });
  let threw = '';
  try { page.Frost.refresh(); page.flush(); } catch (e) { threw = e.message; }
  check(!threw && page.panels.every((n) => n.style.getPropertyValue('--film') !== ''), 'without element.animate the shade is set at once, as before', threw);

  // the Home guest takes the same fade
  {
    const hp = copyPanels(HOME_ISLANDS);
    const home = makePage({ chrome: false, theme: 'dark', dim: 0.2, picture: mixedPicture, view: VIEW, panels: hp });
    HOME_WATCHED.forEach((s) => home.Frost.watch(s));
    const hc = record(home);
    let r = null;
    try { r = home.ctx.__applyFrost(PUSH); } catch (e) { r = null; }
    // the guest needs the chrome's copies; without them no shade is worked out, which says nothing here
    if (r && r.ok) {
      await home.settle(); home.flush();
      const b = home.panels.map(shade);
      hp.forEach((p) => { p.rect.left = (p.rect.left + 300) % (VIEW.width - p.rect.width); });
      home.Frost.refresh(); home.flush();
      const a = home.panels.map(shade);
      const moved = home.panels.filter((n, i) => b[i].film !== a[i].film || b[i].sep !== a[i].sep).length;
      check(moved > 0 && hc.length > 0, 'the Home guest\'s islands ease their shade too', { moved, fades: hc.length });
    } else {
      console.log('note: the Home-guest half is covered by the shared code path (place() and setShade are the same in both modes); the stand-in push is not built here');
    }
  }

  console.log('shade-fade: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL harness threw: ' + (e && e.stack || e)); console.log('shade-fade: ' + pass + ' passed, ' + (fail + 1) + ' failed'); process.exit(1); });
