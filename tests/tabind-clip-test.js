// tests/tabind-clip-test.js - the tab highlight (.tab-ind) and its underline (.tab-ul) never draw past the
// strip's visible box: a chip half scrolled out of #tabstrip keeps its highlight inside the strip, never
// over the strip's fade or the + after it. Pure node: islands.js's browser half on tests/tabind-kit.js's
// stand-in tab row (strip 100..700), plus the CSS that makes the clip a clip.
//   1. A chip half out at the right end, and one half out at the left: the drawn highlight and underline
//      end at the strip's edge; the part in view is still exactly the chip's.
//   2. A chip fully in view: unclipped, on the chip.
//   3. The CSS: the clip is overflow hidden, out of the titlebar's flex row, and fades with the strip
//      (the same three data-fade masks, one rule each with #tabstrip's).
//   4. A switch to the half-scrolled chip still slides (the slide is unchanged).
// One summary line: "tabind-clip: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const { makeRow, near, fmt } = require('./tabind-kit');

let pass = 0, fail = 0;
function check(cond, name, got) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}
const src = process.env.TABIND_SRC ? path.resolve(process.env.TABIND_SRC) : undefined;
const ROOT = process.env.TABIND_ROOT ? path.resolve(process.env.TABIND_ROOT) : path.join(__dirname, '..');
const inside = (b, s) => !!b && b.x >= s.x - 0.5 && b.r <= s.r + 0.5;
// the chip's drawn box cut to the strip: what the highlight should cover
const visible = (c, s) => { const x = Math.max(c.x, s.x), r = Math.min(c.r, s.r); return { x, w: r - x, y: c.y, h: c.h, r }; };

// ---- 1. half out at the right, then at the left -------------------------------------------------------
{
  // 8 chips of 208: chip 2 at 523..731 in a strip ending at 700
  const k = makeRow({ chips: 8, active: 2, src });
  k.frame(2);
  const s = k.stripBox(), c = k.chipBox(k.chips[2]), ind = k.drawn(k.ind), ul = k.drawn(k.ul);
  check(c.r > s.r && c.x < s.r, 'set-up: the active chip is half out at the strip\'s right end', { chip: fmt(c), strip: fmt(s) });
  check(inside(ind, s), 'half out at the right: the highlight ends at the strip\'s edge', { ind: fmt(ind), strip: fmt(s) });
  check(near(ind, visible(c, s), 0.5), 'half out at the right: it still covers the part of the chip in view', { ind: fmt(ind), want: fmt(visible(c, s)) });
  check(!ul || ul.w === 0 || inside(ul, s), 'half out at the right: the underline stays inside the strip', { ul: fmt(ul) });
  k.scrollTo(600);
  k.frame(2);
  const c2 = k.chipBox(k.chips[2]), ind2 = k.drawn(k.ind);
  check(c2.x < s.x && c2.r > s.x, 'set-up: scrolled 600, the active chip is half out at the left end', { chip: fmt(c2) });
  check(inside(ind2, s) && near(ind2, visible(c2, s), 0.5), 'half out at the left: the highlight starts at the strip\'s edge, on the part in view', { ind: fmt(ind2), want: fmt(visible(c2, s)) });
  check(inside(k.drawn(k.ul), s) || k.drawn(k.ul).w === 0, 'half out at the left: the underline stays inside the strip', { ul: fmt(k.drawn(k.ul)) });
}

// ---- 2. fully in view: unclipped ------------------------------------------------------------------------
{
  const k = makeRow({ chips: 8, active: 1, src });
  k.frame(2);
  check(near(k.drawn(k.ind), k.chipBox(k.chips[1]), 0.5, true), 'in view: the highlight is the whole chip, nothing cut', { ind: fmt(k.drawn(k.ind)), chip: fmt(k.chipBox(k.chips[1])) });
  check(k.drawn(k.ul).w === 16, 'in view: the underline is its whole 16 px', fmt(k.drawn(k.ul)));
}

// ---- 3. the CSS that makes it a clip -----------------------------------------------------------------
{
  const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
  const isl = strip(fs.readFileSync(path.join(ROOT, 'islands.css'), 'utf8').replace(/\r\n/g, '\n'));
  const chrome = strip(fs.readFileSync(path.join(ROOT, 'chrome.css'), 'utf8').replace(/\r\n/g, '\n'));
  const i = isl.indexOf('.tab-ind-clip {');
  const rule = i < 0 ? '' : isl.slice(i, isl.indexOf('}', i));
  check(/overflow:\s*hidden;/.test(rule) && /position:\s*absolute;/.test(rule) && /pointer-events:\s*none;/.test(rule) && !/transition/.test(rule),
    'islands.css: .tab-ind-clip is absolute, overflow hidden, takes no pointer, never transitions', rule);
  const flex = (isl.match(/#titlebar\s*>\s*:not\(([^)]*)\)\s*\{[^}]*position:\s*relative/) || [])[1] || '';
  check(/\.tab-ind-clip\b/.test(flex), 'islands.css: the clip stays out of the titlebar\'s flex row', flex);
  for (const f of ['l', 'r', 'lr']) {
    const re = new RegExp('#tabstrip\\[data-fade="' + f + '"\\],\\s*#titlebar:has\\(> #tabstrip\\[data-fade="' + f + '"\\]\\) > \\.tab-ind-clip\\s*\\{\\s*mask-image:');
    check(re.test(chrome), 'chrome.css: data-fade="' + f + '": the clip fades with the strip, in the strip\'s own rule');
  }
}

// ---- 4. the slide to a half-scrolled chip is still the slide ------------------------------------------
{
  const k = makeRow({ chips: 8, active: 0, src });
  k.frame(2);
  const n0 = k.placements.length;
  k.activate(k.chips[2]); k.mutate(); k.frame();
  const p = k.placements[n0];
  check(!!p && !near(p.start, p.end, 0.5) && /scaleX\(1\)$/.test(k.ind.style.transform), 'a switch to the half-out chip still slides (FLIP, ending at scaleX(1))', p && { start: fmt(p.start), end: fmt(p.end) });
}

console.log('tabind-clip: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
