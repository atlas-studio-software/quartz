// tests/separation-layers-test.js - the separation layer's place in the islands' CSS
// (run: node tests/separation-layers-test.js).
// CONTRACT "v2.3: separation" rule 7, SEPARATION.md rule 6: paint order, bottom to top: the picture (blurred,
// under the Dim's wash), the film, the separation layer, the hover sheen. A CSS background lists its layers
// top first, so in every island background: sheen, then sep, then film, then wash, then the picture.
// Also: every background that lays the film lays the separation layer too (chrome islands and the Home
// guest's), its colour is a token per theme that equals look-sync's SEPARATE white / shade, it is a layer of
// the island's own background (no element or compositing layer of its own) and nothing animates it.
// One summary line: "separation-layers: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Split a declaration value on its top-level commas. */
function layers(value) {
  const out = []; let depth = 0, cur = '';
  for (const ch of value) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Every rule of a stylesheet: { sel, body }. */
function rules(css) {
  const out = []; const re = /([^{}]+)\{([^{}]*)\}/g; let m;
  while ((m = re.exec(css))) out.push({ sel: m[1].trim(), body: m[2] });
  return out;
}

const SEP_LAYER = 'linear-gradient(rgb(var(--sep-rgb, var(--island-sep-rgb)) / var(--sep, 0)), rgb(var(--sep-rgb, var(--island-sep-rgb)) / var(--sep, 0)))';
const kindOf = (l) => /--sheen\b|--frost-hover/.test(l) ? 'sheen'
  : /--sep\b/.test(l) ? 'sep'
  : /--film\b/.test(l) ? 'film'
  : /--chrome-glass-a/.test(l) ? 'wash'
  : /^var\(--frost\)/.test(l) ? 'picture'
  : /--island-ground/.test(l) ? 'ground' : 'other';

/* ---- every island background, in every stylesheet that lays the film ---- */
const sheets = fs.readdirSync(ROOT).filter((f) => /\.css$/.test(f));
const want = { 'islands.css': 1, 'newtab.css': 2 };
const found = {};
for (const f of sheets) {
  const css = strip(read(f));
  for (const r of rules(css)) {
    const m = /(?:^|;)\s*background\s*:([^;]*)/.exec(r.body);
    if (!m || !/--film\b/.test(m[1])) continue;
    found[f] = (found[f] || 0) + 1;
    const ls = layers(m[1]);
    const order = ls.map(kindOf);
    const at = f + ' "' + r.sel.replace(/\s+/g, ' ').slice(0, 60) + '"';
    check(order.join(' > ') === 'sheen > sep > film > wash > picture > ground', at + ': top to bottom sheen, sep, film, wash, picture, ground', order);
    check(ls[order.indexOf('sep')] === SEP_LAYER, at + ': the sep layer is --sep-rgb (the token by default) at --sep (0 by default)', ls[order.indexOf('sep')]);
    const live = r.body.replace(/(-webkit-)?backdrop-filter\s*:\s*none\s*;?/g, '');
    check(!/transition|animation|will-change|backdrop-filter/.test(live), at + ': no transition, animation, will-change or live backdrop-filter on the island', live.trim().slice(0, 80));
  }
}
check(JSON.stringify(found) === JSON.stringify(want), 'the film is laid in islands.css (1 rule) and newtab.css (2: the islands, the chips and tiles), and each lays sep', found);

/* ---- the selectors that get the layer: the chrome's islands and the Home's ---- */
{
  const isl = strip(read('islands.css')), nt = strip(read('newtab.css'));
  const selOf = (css) => rules(css).filter((r) => /background\s*:[^;]*--sep\b/.test(r.body)).map((r) => r.sel.replace(/\s+/g, ' ')).join(' | ');
  const a = selOf(isl), b = selOf(nt);
  check(/(^|, )\.frost(,|$)/.test(a) && /#omnibox\.frost/.test(a) && /#workspace-pill\.frost:hover/.test(a) && /#newtab\.frost:hover/.test(a) && /#tabsearch-btn\.frost:hover/.test(a),
    'islands.css: every .frost (plates, address bar) and the island buttons get the layer', a);
  check(/(^|, )\.frost(,|$)/.test(b) && /\.module\.frost/.test(b) && /\.dock\.is-alone/.test(b) && /\.home-edit-btn/.test(b) && /\.chip, ?\.rtile/.test(b),
    'newtab.css: the cards, search box, lone Apps card, Edit pencil, chips and Saved tiles get the layer', b);
}

/* ---- the colour: a token per theme, = look-sync's SEPARATE ---- */
{
  const LS = require(path.join(ROOT, 'looksync', 'look-sync.js'));
  const tok = strip(read('tokens.css'));
  const lightAt = tok.indexOf('html[data-theme="light"] {');
  const dark = /--island-sep-rgb:\s*(\d+) (\d+) (\d+);/.exec(tok.slice(0, lightAt));
  const light = /--island-sep-rgb:\s*(\d+) (\d+) (\d+);/.exec(tok.slice(lightAt));
  check(lightAt > 0 && dark && dark.slice(1).join() === LS.SEPARATE.white.join(), 'tokens.css --island-sep-rgb (dark) is SEPARATE.white', dark && dark.slice(1));
  check(light && light.slice(1).join() === LS.SEPARATE.shade.join(), 'tokens.css --island-sep-rgb (light) is SEPARATE.shade (#0A0C0E)', light && light.slice(1));
  check(/@import url\("tokens\.css"\)/.test(read('newtab.css')), 'newtab.css takes the tokens (the Home guest has the token too)');
}

/* ---- no CSS animates the layer, nothing makes it a layer of its own. Its one motion is frost.js's
   shade fade (a one-shot Web Animation per change, tests/shade-fade-test.js), which needs --sep
   registered as a number, not inherited. ---- */
{
  for (const f of sheets) {
    const css = strip(read(f));
    if (f === 'islands.css' || f === 'newtab.css') {
      check(/@property\s+--sep\s*\{\s*syntax:\s*'<number>';\s*inherits:\s*false;\s*initial-value:\s*0;\s*\}/.test(css), f + ': --sep is a registered <number>, not inherited, 0 by default (for the shade fade)');
    } else {
      check(!/@property\s+--sep\b/.test(css), f + ': --sep is registered only by the two sheets that paint it');
    }
    check(!/(transition|animation)[^;{}]*--sep\b/.test(css) && !/@keyframes[^{]*\{[^}]*--sep\b/.test(css), f + ': no transition or keyframes on --sep');
  }
  const pseudo = sheets.some((f) => rules(strip(read(f))).some((r) => /::?(before|after)/.test(r.sel) && /--sep\b/.test(r.body)));
  check(!pseudo, 'the layer is painted in the island\'s own background, not by a pseudo-element of its own');
}

console.log('separation-layers: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
