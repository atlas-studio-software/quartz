// tests/home-rise-test.js -- the window's first Home rises (LOOK.md section 10: "First load only: pieces rise 10 with
// opacity, 520, staggered 45. Never replayed when moved."). Pure node, no Electron, no DOM engine.
//   node tests/home-rise-test.js
//
//   1. The chrome decides (app.js, the "SLICE-START: home rise" block, in a vm): the first new-tab guest a window
//      builds gets ?rise=1, every later one (a second tab's Home, a woken one) never; a web page neither gets it nor
//      spends it; any rise= an address already carries (a saved session, a typed address) is dropped first.
//      buildWebview builds every guest on that answer.
//   2. The page decides (newtab-rise.js, loaded in plain node): only the chrome's exact rise=1 rises, never with
//      reduced motion; the flag is taken out of the address so a reload never rises again. newtab.html loads it in
//      <head>, before the stylesheet, so a rising page never paints its pieces at rest first.
//   3. The look (newtab.css / tokens.css, read as text): the pieces rise on transform-free opacity + translate with
//      the --m-* tokens (520, staggered 45, from 60, --m-ease-look), only while <html data-rise> is up, and
//      reduced motion switches it off.
//   4. The page's wiring (newtab.js): the pieces are numbered after the first layout, the attribute goes once the
//      last piece has landed (nothing left attached), Customize and a re-laid Home end it at once, and the glass
//      follows the pieces while they move.
// One summary line: "home-rise: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
// A missing file reads as '' (its checks fail by name instead of the harness throwing).
const read = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'); } catch (e) { return ''; } };

let pass = 0, fail = 0;
function ok(cond, name, got) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}

const NT = 'file:///app/newtab.html';
const q = (url) => { try { return new URL(url).searchParams; } catch (e) { return new URLSearchParams(); } };

try {
  // ---- 1. the chrome decides -----------------------------------------------------------------
  {
    const src = read('app.js');
    const start = src.indexOf('SLICE-START: home rise');
    const end = src.indexOf('/* SLICE-END: home rise */');
    ok(start > 0 && end > start, 'app.js has the home rise slice');
    if (start > 0 && end > start) {
      const body = src.slice(src.indexOf('*/', start) + 2, end);
      const ctx = { NEWTAB_URL: NT, URL, URLSearchParams };
      vm.createContext(ctx);
      vm.runInContext(body + '\n;globalThis.__src = homeRiseSrc; globalThis.__url = homeRiseUrl;', ctx);
      const srcFor = ctx.__src;
      const web = srcFor('https://example.com/?rise=1');
      ok(web === 'https://example.com/?rise=1', 'a web page is built on its own address, rise= and all (not the Home)', web);
      const first = srcFor(NT + '?theme=dark&bg=desktop');
      ok(q(first).get('rise') === '1' && q(first).get('theme') === 'dark' && q(first).get('bg') === 'desktop',
        "the window's first Home is built with ?rise=1, its other params kept (a web page before it spent nothing)", first);
      const second = srcFor(NT + '?theme=dark');
      ok(!q(second).has('rise') && second === NT + '?theme=dark', "a second tab's Home is built without it", second);
      const restored = srcFor(NT + '?theme=light&rise=1');
      ok(!q(restored).has('rise') && q(restored).get('theme') === 'light', 'an address that already carries rise= (a saved session) loses it', restored);
      const twice = srcFor(NT + '?rise=1&rise=1');
      ok(!q(twice).has('rise'), 'every rise= is dropped, not just one', twice);
      ok(srcFor(NT) === NT, 'a later bare Home address is left as it is');
      // a fresh window (a fresh context): the first Home rises even when it carried a stale rise=
      const ctx2 = { NEWTAB_URL: NT, URL, URLSearchParams };
      vm.createContext(ctx2);
      vm.runInContext(body + '\n;globalThis.__src = homeRiseSrc;', ctx2);
      const again = ctx2.__src(NT + '?theme=dark&rise=7');
      ok(q(again).getAll('rise').join() === '1', "another window's first Home: exactly one rise=1, a stale value replaced", again);
      ok(ctx.__url('not a url', NT, true) === 'not a url', 'homeRiseUrl leaves an address it cannot read alone');
    }
    ok(/viewEl\.setAttribute\('src', homeRiseSrc\(url\)\);/.test(src), 'buildWebview builds every guest (createTab and wakeTab) on homeRiseSrc');
    ok((src.match(/homeRiseSpent = true/g) || []).length === 1, 'the flag is spent in one place only');
  }

  // ---- 2. the page decides -------------------------------------------------------------------
  {
    let R = null;
    try { R = require(path.join(ROOT, 'newtab-rise.js')); } catch (e) { R = null; }
    ok(!!R && typeof R.riseFor === 'function' && typeof R.withoutRise === 'function', 'newtab-rise.js loads in plain node and exports riseFor / withoutRise');
    if (R && typeof R.riseFor === 'function') {
      ok(R.riseFor('?theme=dark&rise=1', false) === true, "the first Home (?rise=1) rises");
      ok(R.riseFor('?theme=dark', false) === false, "a second tab's Home (no rise=) does not");
      ok(R.riseFor('?theme=dark&rise=1', true) === false, 'reduced motion: no rise, even on the first Home');
      const junk = ['?rise=true', '?rise=2', '?rise=', '?rise', '?rise=1&rise=1', '?RISE=1', '', null, undefined, 42];
      ok(junk.every((s) => R.riseFor(s, false) === false), 'only the exact single rise=1 counts', junk.map((s) => R.riseFor(s, false)));
      const clean = R.withoutRise(NT + '?theme=dark&rise=1&bg=desktop');
      ok(clean === NT + '?theme=dark&bg=desktop', 'the flag is taken out of the address, the rest kept in order', clean);
      ok(R.withoutRise(NT + '?theme=dark') === null, 'an address without it is left alone (null: nothing to replace)');
      ok(R.withoutRise('::') === null, 'an address it cannot read is left alone');
    }
    const rs = read('newtab-rise.js');
    ok(/window\.history\.replaceState\(window\.history\.state, '', clean\)/.test(rs), 'the page replaces its address without rise= (a reload never rises again)');
    ok(/document\.documentElement\.setAttribute\('data-rise', ''\)/.test(rs) && /prefers-reduced-motion: reduce/.test(rs),
      'the page wears <html data-rise> only when it rises, and asks for reduced motion itself');
    const html = read('newtab.html');
    const head = html.slice(0, html.indexOf('</head>'));
    const iTheme = head.indexOf('<script src="newtab-theme.js"></script>');
    const iRise = head.indexOf('<script src="newtab-rise.js"></script>');
    const iCss = head.indexOf('<link rel="stylesheet" href="newtab.css">');
    ok(iRise > iTheme && iTheme > 0 && iRise < iCss, 'newtab.html loads newtab-rise.js in <head>, after the theme and before the stylesheet', { iTheme, iRise, iCss });
  }

  // ---- 3. the look ---------------------------------------------------------------------------
  {
    const css = read('newtab.css');
    const tok = read('tokens.css');
    const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
    ok(tok.indexOf('--m-rise: 520ms;') >= 0 && tok.indexOf('--m-rise-step: 45ms;') >= 0 && tok.indexOf('--m-rise-from: 60ms;') >= 0 && tok.indexOf('--m-rise-y: 10px;') >= 0,
      'tokens: rise 520, staggered 45, from 60, 10 px');
    const rule = code.match(/html\[data-rise\] \.home \[data-piece\] \{([^}]*)\}/);
    ok(!!rule && /animation: home-rise var\(--m-rise\) var\(--m-ease-look\) both;/.test(rule[1])
      && /animation-delay: calc\(var\(--m-rise-from\) \+ var\(--rise-n, 0\) \* var\(--m-rise-step\)\);/.test(rule[1]),
      'the pieces rise 520 on --m-ease-look, each 45 after the one before, from 60, only under html[data-rise]', rule && rule[1]);
    const kf = code.match(/@keyframes home-rise \{([^}]*\})\s*\}/);
    ok(!!kf && /from \{ opacity: 0; translate: 0 var\(--m-rise-y\); \}/.test(kf[1]) && !/transform/.test(kf[1]),
      'home-rise: opacity and translate only (a carried piece keeps its own transform)', kf && kf[1]);
    const uses = code.match(/home-rise/g) || [];
    ok(uses.length === 2, 'home-rise is used by that one rule only (no piece rises outside html[data-rise])', uses.length);
    const rm = code.slice(code.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
    const rmAll = code.split('@media (prefers-reduced-motion: reduce)').slice(1).join('');
    ok(/html\[data-rise\] \.home \[data-piece\] \{ animation: none; \}/.test(rmAll), 'reduced motion: the rise is switched off', rm.slice(0, 200));
    ok(code.indexOf('html[data-rise] .home [data-piece] { animation: none; }') > code.indexOf('html[data-rise] .home [data-piece] {\n'),
      'the reduced-motion rule comes after the rise (same selector, so it wins)');
  }

  // ---- 4. the page's wiring ------------------------------------------------------------------
  {
    const js = read('newtab.js');
    const fnStart = js.indexOf('function startHomeRise() {');
    const fnEnd = js.indexOf('function endHomeRise() {');
    ok(fnStart > 0 && fnEnd > fnStart, 'newtab.js has startHomeRise and endHomeRise');
    const start = js.slice(fnStart, fnEnd);
    const endFn = js.slice(fnEnd, js.indexOf('\n}\n', fnEnd));
    ok(/if \(!docEl\.hasAttribute\('data-rise'\)\) return;/.test(start), 'a Home that does not rise does nothing at all');
    ok(/querySelectorAll\('\.home \[data-piece\]'\)/.test(start) && /setProperty\('--rise-n', String\(i\)\)/.test(start), 'the shown pieces are numbered in page order');
    ok(/riseMs\('--m-rise-from', 60\) \+ Math\.max\(0, pieces\.length - 1\) \* riseMs\('--m-rise-step', 45\) \+ riseMs\('--m-rise', 520\)/.test(start)
      && /setTimeout\(endHomeRise,/.test(start), 'the rise ends when the last piece has landed (read from the tokens)');
    ok(/window\.Frost\.refresh\(\)/.test(start) && /requestAnimationFrame\(follow\)/.test(start), 'the glass follows the pieces while they move (as a dragged piece does)');
    ok(/docEl\.removeAttribute\('data-rise'\)/.test(endFn) && /removeProperty\('--rise-n'\)/.test(endFn) && /cancelAnimationFrame/.test(endFn) && /frostHome\(\)/.test(endFn),
      'at the end: the attribute and the numbers go, the frame loop stops, and the glass is lined up at rest');
    const init = js.slice(js.indexOf('function init() {'), js.indexOf('function init() {') + 600);
    ok(/initHome\(params\);\s*\n\s*startHomeRise\(\);/.test(init), 'init starts the rise right after the first layout');
    const edit = js.slice(js.indexOf('function setHomeEditing(on) {'), js.indexOf('function setHomeEditing(on) {') + 600);
    ok(/if \(on\) endHomeRise\(\);/.test(edit), 'Customize ends the rise at once');
    const render = js.slice(js.indexOf('function renderHome(layout) {'), js.indexOf('function renderHome(layout) {') + 900);
    ok(/if \(!firstDraw\) endHomeRise\(\);/.test(render), 'a re-laid Home (a piece moved) ends it at once: nothing rises again');
  }
} catch (err) {
  fail++;
  console.log('FAIL the harness threw: ' + String(err && err.stack || err).slice(0, 400));
}

console.log('home-rise: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
