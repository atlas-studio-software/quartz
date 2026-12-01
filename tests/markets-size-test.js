// tests/markets-size-test.js -- the Home's Markets card sizes, S / M / L, pure node, no Electron, no DOM engine.
//   node tests/markets-size-test.js
//
//   1. The chrome's store (settings.js, loaded as it ships into tests/fake-dom.js): 'marketsSize' reads 'm' on a
//      fresh profile and on one from before the sizes, and loading writes nothing for it (no migration); only
//      's', 'm' and 'l' are kept, anything else (stored or set) reads and stores as 'm'; a size set survives a
//      save and a fresh load on the same storage (a restart); a change is announced as 'marketsSize'.
//   2. The chrome's channel (app.js, the "SLICE-START: markets size" block, in a vm): parseMarketsLine takes
//      only `newtab:markets {json}` with a usable seq, and any size but s / m / l is 'm'; the first-paint ?mk
//      is absent for M; marketsSizeNow falls back to 'm'.
//   3. The page (newtab.html / newtab.js): the markup is M, the + sits in the head, the page's own check of a
//      size agrees with the chrome's, and the line it logs has the prefix app.js listens for.
//   4. The CSS (newtab.css, read as text, CRLF-safe): the heights per size (S 92, M 176, L 332) from the
//      card's own numbers, the lines per size (1, 4, all), and the Customize geometry: the size control sits in
//      the head row and the edit box's name tag and x stay clear of the head's title and chip.
// One summary line: "markets-size: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
function ok(cond, name, got) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}

function fakeStorage(map) {
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    key: (i) => Array.from(map.keys())[i] || null,
    get length() { return map.size; }
  };
}

/** settings.js on one storage map (shared across boots: the same profile after a restart). */
function bootSettings(map) {
  const { makeWindow } = require('./fake-dom');
  const w = makeWindow({ localStorage: fakeStorage(map) });
  let err = null;
  try { w.load(path.join(ROOT, 'settings.js')); } catch (e) { err = e; }
  return { S: w.win.Settings, err };
}
const stored = (map) => { try { return JSON.parse(map.get('settings') || '{}'); } catch (e) { return null; } };

try {
  // ---- 1. the chrome's store ----------------------------------------------------------------
  {
    const map = new Map();
    const b = bootSettings(map);
    ok(!!b.S && !b.err, 'settings.js loads in the fake DOM', b.err && String(b.err.stack || b.err).slice(0, 300));
    if (!b.S) throw new Error('settings.js did not load');
    const S = b.S;
    ok(typeof S.marketsSize === 'function' && typeof S.setMarketsSize === 'function' && typeof S._normalizeMarketsSize === 'function',
      'Settings has marketsSize / setMarketsSize / _normalizeMarketsSize');
    ok(S.get('marketsSize') === 'm' && S.marketsSize() === 'm', 'fresh profile: the size is M', S.get('marketsSize'));
    ok(!('marketsSize' in (stored(map) || {})), 'fresh profile: loading writes no marketsSize (no migration)', stored(map));

    const n = S._normalizeMarketsSize;
    ok(n('s') === 's' && n('m') === 'm' && n('l') === 'l', 'validation keeps s, m and l');
    const junk = ['S', 'L', 'xl', 'small', '', ' s', 's ', null, undefined, 0, 1, true, false, {}, ['s'], NaN];
    ok(junk.every((v) => n(v) === 'm'), 'validation: anything else is m (case, words, blanks, types)', junk.map((v) => n(v)));

    // a profile from before the sizes: other keys stored, none for the size
    const oldMap = new Map([['settings', JSON.stringify({ searchEngine: 'bing', homeLayout: null, bgMigration: 1, claudeSkipMigration: 1 })]]);
    const old = bootSettings(oldMap).S;
    ok(old.marketsSize() === 'm', 'a profile from before the sizes lands on M', old.marketsSize());
    ok(!('marketsSize' in (stored(oldMap) || {})), 'a profile from before the sizes: nothing is written for it', stored(oldMap));

    // stored garbage reads as M
    for (const bad of ['XL', 3, null, { s: 1 }, 'large']) {
      const m = new Map([['settings', JSON.stringify({ marketsSize: bad, bgMigration: 1, claudeSkipMigration: 1 })]]);
      const s = bootSettings(m).S;
      ok(s.marketsSize() === 'm' && s.get('marketsSize') === 'm', 'stored ' + JSON.stringify(bad) + ' reads as M', s.get('marketsSize'));
    }

    // set, announce, save, restart
    const heard = [];
    S.on((all, keys) => heard.push({ keys, size: all.marketsSize }));
    ok(S.setMarketsSize('s') === 's' && S.marketsSize() === 's', 'setMarketsSize("s") answers and reads s');
    ok((stored(map) || {}).marketsSize === 's', 'the size is in the saved settings object', stored(map));
    ok(heard.some((h) => Array.isArray(h.keys) && h.keys.indexOf('marketsSize') >= 0 && h.size === 's'),
      'the change is announced as marketsSize (app.js re-pushes the page on it)', heard);
    ok(bootSettings(map).S.marketsSize() === 's', 'restart: S survives a save and a fresh load');
    S.setMarketsSize('l');
    ok(bootSettings(map).S.marketsSize() === 'l', 'restart: L survives a save and a fresh load');
    S.setMarketsSize('m');
    ok(bootSettings(map).S.marketsSize() === 'm', 'restart: M chosen again survives too');
    ok(S.setMarketsSize('huge') === 'm' && (stored(map) || {}).marketsSize === 'm', 'setMarketsSize("huge") stores m');
    S.set({ marketsSize: 'l' });
    S.set({ marketsSize: 'XXL' });
    ok(S.get('marketsSize') === 'm' && (stored(map) || {}).marketsSize === 'm', 'the generic set() path validates too (XXL -> m)', stored(map));
  }

  // ---- 2. the chrome's channel (app.js slice) -----------------------------------------------
  {
    const src = read('app.js');
    const start = src.indexOf('SLICE-START: markets size');
    const end = src.indexOf('/* SLICE-END: markets size */');
    ok(start > 0 && end > start, 'app.js has the markets size slice');
    const body = src.slice(src.indexOf('*/', start) + 2, end);
    const run = (win, expr) => {
      const ctx = { window: win || {}, console };
      vm.createContext(ctx);
      vm.runInContext(body + '\n;globalThis.__out = (' + expr + ');', ctx);
      return ctx.__out;
    };
    const parse = (line) => JSON.parse(JSON.stringify(run({}, 'parseMarketsLine(' + JSON.stringify(line) + ')') || null));
    ok(JSON.stringify(parse('newtab:markets {"size":"s","seq":3}')) === '{"seq":3,"size":"s"}', 'a request parses: size s, seq 3', parse('newtab:markets {"size":"s","seq":3}'));
    ok(parse('  newtab:markets {"size":"l","seq":1}  ').size === 'l', 'surrounding space is fine');
    ok(parse('newtab:markets {"size":"xl","seq":2}').size === 'm', 'an unknown size is m');
    ok(parse('newtab:markets {"size":"L","seq":2}').size === 'm', 'a capital L is not l: m');
    ok(parse('newtab:markets {"seq":2}').size === 'm', 'no size is m');
    ok(parse('newtab:markets {"size":["s"],"seq":2}').size === 'm', 'a size that is not a string is m');
    const refused = ['newtab:markets {"size":"s"}', 'newtab:markets {"size":"s","seq":0}', 'newtab:markets {"size":"s","seq":1.5}',
      'newtab:markets {"size":"s","seq":"1"}', 'newtab:markets {"size":"s","seq":2000000000}', 'newtab:markets not json',
      'newtab:markets ["s",1]', 'newtab:markets null', 'newtab:home {"size":"s","seq":1}', 'newtab:marketsx {"size":"s","seq":1}', ''];
    ok(refused.every((l) => parse(l) === null), 'no usable seq, not JSON, not an object or another prefix: ignored', refused.map(parse));
    ok(run({}, 'parseMarketsLine(42)') === null, 'a non-string line is ignored');
    ok(run({}, '[marketsSizeParam("m"), marketsSizeParam(undefined), marketsSizeParam("zz"), marketsSizeParam("s"), marketsSizeParam("l")].join(",")') === ',,,s,l',
      'first-paint ?mk: absent for M (and for anything that reads as M), s / l otherwise');
    ok(run({ Settings: { marketsSize: () => 'nope' } }, 'marketsSizeNow()') === 'm', 'marketsSizeNow: a bad answer from Settings is m');
    ok(run({ Settings: { marketsSize: () => { throw new Error('x'); } } }, 'marketsSizeNow()') === 'm', 'marketsSizeNow: a throwing Settings is m');
    ok(run({}, 'marketsSizeNow()') === 'm', 'marketsSizeNow: no Settings is m');
    ok(run({ Settings: { marketsSize: () => 'l' } }, 'marketsSizeNow()') === 'l', 'marketsSizeNow: the stored l');
    ok(/handleMarketsLine\(tab, viewEl, event && event\.message\)/.test(src), 'app.js hears the line on every guest (console-message)');
    ok(/pushMarketsSizeToTab\(tab, false, null\);/.test(src) && /keys\.indexOf\('marketsSize'\) >= 0\) pushMarketsSizeToAll\(\)/.test(src),
      'app.js pushes the size on dom-ready and after every marketsSize change');
    ok(/params\.set\('mk', mkParam\)/.test(src), 'newTabUrl carries ?mk for the first paint');
  }

  // ---- 3. the page --------------------------------------------------------------------------
  {
    const html = read('newtab.html');
    const js = read('newtab.js');
    const section = (html.match(/<section id="mod-stocks"[^>]*>/) || [''])[0];
    ok(/data-size="m"/.test(section), 'the markup is M (the default) before any push', section);
    const head = html.slice(html.indexOf('<div class="stk-head">'), html.indexOf('<p id="stk-note"'));
    ok(/id="stk-tools"/.test(head) && /id="stk-add"[^>]*aria-label="Add a symbol"/.test(head) && /id="stk-add-field"/.test(head),
      'the + (Add a symbol) and its field sit in the head', head.slice(0, 200));
    const foot = html.slice(html.indexOf('<div class="stk-foot">'), html.indexOf('</section>', html.indexOf('<div class="stk-foot">')));
    ok(/id="stk-as-of"/.test(foot) && !/id="stk-add"/.test(foot), 'the foot keeps "As of" (L moves the + back in)', foot);
    const fn = js.match(/function sizeOf\(value\) \{[\s\S]*?\n  \}/);
    ok(!!fn, 'newtab.js has the page check sizeOf');
    if (fn) {
      const sizeOf = vm.runInNewContext('(' + fn[0] + ')');
      const vals = ['s', 'm', 'l', 'S', 'xl', '', null, undefined, 2, {}];
      const want = ['s', 'm', 'l', 'm', 'm', 'm', 'm', 'm', 'm', 'm'];
      ok(vals.every((v, i) => sizeOf(v) === want[i]), 'the page check agrees with the chrome: s / m / l, else m', vals.map(sizeOf));
    }
    ok(/console\.log\('newtab:markets ' \+ JSON\.stringify\(\{ size: next, seq: sizeSeq \}\)\)/.test(js), 'the page logs newtab:markets {size, seq}');
    ok(/window\.__applyMarketsSize = function/.test(js), 'the page answers on window.__applyMarketsSize');
    ok(/setTimeout\(function \(\) \{[\s\S]{0,200}drawSize\(sizeConfirmed\);[\s\S]{0,120}homeSay\('Not saved/.test(js), 'no answer: the page puts the size back and says so');
    ok(/el\.setAttribute\('aria-label', 'Markets size'\)/.test(js) && /b\.setAttribute\('aria-label', 'Markets size '/.test(js) && /aria-pressed/.test(js),
      'the control is a labelled group of labelled, pressed-state buttons');
    ok(/ArrowLeft/.test(js.slice(js.indexOf('function onSizeKey'))), 'the control answers the arrow keys');
    ok(/closest\('\.home-box-x, \.home-box-extra'\)/.test(js), 'a press on the control never starts a drag');
    ok(/if \(size !== 'l'\) openFromLine\(symbol, btn\);/.test(js), 'S / M: a line opens the big chart for its symbol');
  }

  // ---- 4. the CSS ---------------------------------------------------------------------------
  {
    const css = read('newtab.css');
    const js = read('newtab.js');
    const num = (re, what) => { const m = css.match(re); ok(!!m, 'css: ' + what, re.source); return m ? Number(m[1]) : NaN; };
    const pad = num(/\.module\.frost,\n\.stats\.frost,\n\.dock\.is-alone \{[^}]*padding: (\d+)px/, 'the card pads 16 all round');
    const headRule = css.match(/\.module-stocks \.stk-head \{[^}]*height: (\d+)px;[^}]*margin: (-?\d+)px 0 (\d+)px/);
    ok(!!headRule, 'css: the head is 28 tall, pulled up 4, 12 above the box');
    const headH = headRule ? Number(headRule[1]) : NaN;
    const headUp = headRule ? Number(headRule[2]) : NaN;
    const headGapL = headRule ? Number(headRule[3]) : NaN;
    const box = num(/\.module-stocks \.stk-chart \{[^}]*height: (\d+)px/, 'the chart box height');
    const rowsTopL = num(/\.module-stocks \.stk-rows \{ margin: (\d+)px -6px 0; \}/, 'the lines start 8 under the box');
    const rowL = num(/\.module-stocks \.stk-row \{[^}]*height: (\d+)px/, 'an L line height');
    const footRule = css.match(/\.module-stocks \.stk-foot \{ height: (\d+)px; margin-top: (\d+)px; \}/);
    ok(!!footRule, 'css: the foot is 28 tall, 8 under the lines');
    const SM = '.module-stocks:is([data-size="s"], [data-size="m"])';
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const headGapSM = num(new RegExp(esc(SM) + ' \\.stk-head \\{ margin-bottom: (\\d+)px; \\}'), 'S / M: 8 under the head');
    const rowSM = num(new RegExp(esc(SM) + ' \\.stk-row \\{ height: (\\d+)px; \\}'), 'S / M: a line height');
    ok(new RegExp(esc(SM) + ' \\.stk-chart,\\n' + esc(SM) + ' \\.stk-foot \\{ display: none; \\}').test(css), 'S / M: no chart box, no foot');
    ok(new RegExp(esc(SM) + ' \\.stk-rows \\{ margin-top: 0; \\}').test(css), 'S / M: the lines start right under the head');
    const mCut = num(/\.module-stocks\[data-size="m"\] \.stk-rows > li:nth-child\(n \+ (\d+)\) \{ display: none; \}/, 'M hides from the 5th line');
    const sCut = num(/\.module-stocks\[data-size="s"\] \.stk-rows > li:nth-child\(n \+ (\d+)\) \{ display: none; \}/, 'S hides from the 2nd line');
    ok(!/\.module-stocks\[data-size="l"\][^{]*nth-child/.test(css), 'L hides no line (as the card always was)');
    // The selected line (is-on: the symbol the chart shows) has a fill only where the chart is: L. In S / M the
    // chart is hidden, so is-on paints nothing there; hover and press keep the same fills as every other line.
    const fillOf = (sel) => { const m = css.match(new RegExp(esc(sel) + ' \\{ background: ([^;]+);')); return m ? m[1] : null; };
    const hoverFill = fillOf('.module-stocks .stk-row:hover');
    const pressFill = fillOf('.module-stocks .stk-row:active');
    ok(/\.module-stocks \.stk-row\.is-on \{ background: var\(--chart-row-on\); color: var\(--text\); \}/.test(css),
      'L: the selected line keeps its --chart-row-on fill (unchanged)');
    ok(fillOf(SM + ' .stk-row.is-on') === 'none', 'S / M: the selected line has no fill (no chart to be selected for)', fillOf(SM + ' .stk-row.is-on'));
    ok(!!hoverFill && fillOf(SM + ' .stk-row.is-on:hover') === hoverFill, 'S / M: hovering the selected line shows the hover fill every line has', { hoverFill, got: fillOf(SM + ' .stk-row.is-on:hover') });
    ok(!!pressFill && fillOf(SM + ' .stk-row.is-on:active') === pressFill, 'S / M: pressing it shows the press fill every line has', { pressFill, got: fillOf(SM + ' .stk-row.is-on:active') });
    const isOnSM = css.indexOf(SM + ' .stk-row.is-on {'), hoverSM = css.indexOf(SM + ' .stk-row.is-on:hover'), pressSM = css.indexOf(SM + ' .stk-row.is-on:active');
    ok(isOnSM > css.indexOf('.module-stocks .stk-row.is-on {') && isOnSM < hoverSM && hoverSM < pressSM,
      'S / M: the rules come after the L one, press after hover (so press wins while held)', { isOnSM, hoverSM, pressSM });
    const linesS = sCut - 1, linesM = mCut - 1, linesL = 4;
    ok(linesS === 1 && linesM === 4, 'lines: S 1, M up to 4', { linesS, linesM });
    ok(rowSM === 28 && rowL === 32, 'lines are 28 in S / M, 32 in L', { rowSM, rowL });
    const hS = pad + headUp + headH + headGapSM + linesS * rowSM + pad;
    const hM = pad + headUp + headH + headGapSM + linesM * rowSM + pad;
    const footH = footRule ? Number(footRule[1]) : NaN, footGap = footRule ? Number(footRule[2]) : NaN;
    const hL = pad + headUp + headH + headGapL + box + rowsTopL + linesL * rowL + footGap + footH + pad;
    ok(hS === 92, 'S is 92 tall', hS);
    ok(hM === 176, 'M is 176 tall', hM);
    ok(hL === 332, 'L is 332 tall (the card as it was, with four lines)', hL);

    // Customize mode: the head's + makes way, the control fills the head row, the tag and x stay clear.
    ok(/\.home\.is-editing \.module-stocks \.stk-tools > \.stk-add,\n\.home\.is-editing \.module-stocks \.stk-tools > \.stk-add-field \{ display: none; \}/.test(css),
      'Customize: the head\'s + and field make way for the control');
    ok(/\.home-box-size\[hidden\] \{ display: none; \}/.test(css), 'the control has its explicit [hidden] rule');
    const padBox = Number((js.match(/var HOME_BOX_PAD = (\d+);/) || [])[1]);
    const furn = css.match(/\.home-box-tag,\n\.home-box-x \{[^}]*top: (-?\d+)px;[^}]*height: (\d+)px;/);
    // right may be a bare 0 (customize-layout keeps the x inside the card's edge)
    const xr = css.match(/\.home-box-x \{[^}]*right: (-?\d+)(?:px)?;[^}]*width: (\d+)px;/);
    const seg = css.match(/\.home-box-size \{[^}]*top: (\d+)px;[^}]*gap: (\d+)px;[^}]*height: (\d+)px;[^}]*padding: (\d+)px;[^}]*border: (\d+)px solid/);
    const segBtn = css.match(/\.home-box-size button \{[^}]*min-width: (\d+)px;/);
    ok(padBox === 6 && !!furn && !!xr && !!seg && !!segBtn, 'css / js: the edit box, its tag and x, and the control are readable',
      { padBox, furn: !!furn, xr: !!xr, seg: !!seg, segBtn: !!segBtn });
    if (furn && xr && seg && segBtn) {
      const headTop = pad + headUp;                              // the head row, in the card: 12..40
      const furnBottom = -padBox + Number(furn[1]) + Number(furn[2]);  // tag and x, in the card: -17..5
      const segTop = Number(seg[1]) - padBox, segH = Number(seg[3]);
      ok(segTop === headTop && segH === headH, 'the control fills the head row (card y ' + headTop + '..' + (headTop + headH) + ')', { segTop, segH });
      ok(furnBottom < headTop, 'the name tag and the x end ' + (headTop - furnBottom) + ' px above the head row: clear of the title and the chip', { furnBottom, headTop });
      const xLeftFromRight = padBox + Number(xr[1]);           // the x's left edge, px inside the card's right edge
      ok(-xLeftFromRight < pad, 'the x starts ' + (-xLeftFromRight) + ' px inside the right edge, the chip ends ' + pad + ' inside: no overlap either way', xLeftFromRight);
      ok(furnBottom < segTop, 'the control is under the tag and the x, never under them', { furnBottom, segTop });
      const segW = 2 * Number(seg[5]) + 2 * Number(seg[4]) + 3 * Number(segBtn[1]) + 2 * Number(seg[2]);
      // Estimates of the text at the look's sizes: the title "Markets" about 50, the widest chip
      // ("After hours", 10 + 6 + 6 + about 62 + 10) about 94. The rail is 280 at its narrowest.
      const need = 50 + 8 + segW + 8 + 94;
      ok(segW === 82 && need <= 280 - 2 * pad, 'the control (' + segW + ' wide) fits between the title and the widest chip on the narrowest rail: ' + need + ' <= ' + (280 - 2 * pad), { segW, need });
    }
  }
} catch (err) {
  fail++;
  console.log('FAIL the harness threw: ' + String(err && err.stack || err).slice(0, 400));
}

console.log('markets-size: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
