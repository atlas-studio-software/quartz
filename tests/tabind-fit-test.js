// tests/tabind-fit-test.js - the tab highlight (.tab-ind) and its underline end on the active chip after the chips
// move without the strip changing size: tabfit.js re-fitting them (the strip's own --tab-fit-w and data-fit, e.g.
// after tabs open or close), app.js stripGlide (the chips closing a gap glide there by `translate`) and a new tab's
// rise (chrome.css .tab.is-born, `translate: 0 6px`). The user's report: after opening and closing tabs fast, a
// "New tab" highlight drawn over the tab before it, its close button outside the highlight, an underline left of
// the tab's icon. Pure node: islands.js's browser half on tests/tabind-kit.js's stand-in tab row.
//   1. tabfit widens the chips before the active one (the strip's style): the highlight is placed again and ends
//      on the chip; so it does for data-fit.
//   2. A chip's own style write (a drag frame) still wakes nothing new.
//   3. A switch to a chip mid-glide: the highlight ends where the glide ends (the chip's slot), not where the
//      chip was drawn at that frame, and it still SLIDES there (the motion is kept).
//   4. A new tab's rise (translate 0 6px): the highlight ends at the chip's resting height.
// TABIND_SRC=<islands.js copy> runs the same checks on other sources (fail-first).
// One summary line: "tabind-fit: N passed, M failed".
'use strict';
const path = require('path');
const { makeRow, near, fmt } = require('./tabind-kit');

let pass = 0, fail = 0;
function check(cond, name, got) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}
const src = process.env.TABIND_SRC ? path.resolve(process.env.TABIND_SRC) : undefined;
const slide = (p) => !!(p && p.start && p.end && !near(p.start, p.end, 0.5));

// the highlight's END box (where its transform is headed), unclipped
function endBox(k) {
  const clip = k.layer('tab-ind-clip');
  if (clip) clip.classList.remove('tab-ind-clip');
  const b = k.drawn(k.ind);
  if (clip) clip.classList.add('tab-ind-clip');
  return b;
}
// a chip's resting box: with its glide taken off
function restBox(k, chip) {
  const g = chip.glide;
  chip.glide = null;
  const b = k.chipBox(chip);
  chip.glide = g;
  return b;
}
const ulOn = (k, chip) => { const u = k.drawn(k.ul), c = restBox(k, chip); return u && c && u.x >= c.x - 0.5 && u.r <= c.r + 0.5; };

// ---- 1. tabfit re-fits the chips ---------------------------------------------------------------------------
{
  const k = makeRow({ src, widths: [100, 100, 100, 100, 150], active: 4 });
  k.mutate(); k.frame();
  const c4 = k.chips[4];
  check(near(endBox(k), k.chipBox(c4)), '1: the first placement is on the active chip', { ind: fmt(endBox(k)), chip: fmt(k.chipBox(c4)) });
  // a tab closed somewhere else: tabfit gives the four inactive chips more room (one --tab-fit-w write on the strip)
  for (let i = 0; i < 4; i++) k.chips[i].w = 110;
  const told = k.mutateAttr(k.strip, 'style');
  k.frame();
  check(told > 0, '1: a --tab-fit-w write on the strip is heard', told);
  check(near(endBox(k), k.chipBox(c4)), '1: after the re-fit the highlight ends on the active chip (40 px further right)', { ind: fmt(endBox(k)), chip: fmt(k.chipBox(c4)) });
  check(ulOn(k, c4), '1: the underline is inside the active chip', { ul: fmt(k.drawn(k.ul)), chip: fmt(k.chipBox(c4)) });
  for (let i = 0; i < 4; i++) k.chips[i].w = 96;
  const told2 = k.mutateAttr(k.strip, 'data-fit');
  k.frame();
  check(told2 > 0, '1: a data-fit change on the strip is heard', told2);
  check(near(endBox(k), k.chipBox(c4)), '1: after data-fit changes the highlight ends on the active chip', { ind: fmt(endBox(k)), chip: fmt(k.chipBox(c4)) });

  // ---- 2. a drag frame's style write on a chip --------------------------------------------------------------
  check(k.mutateAttr(k.chips[1], 'style') === 0, '2: a chip\'s own style write (a drag frame) wakes no observer');
}

// ---- 3. a switch to a chip mid-glide ---------------------------------------------------------------------
{
  const k = makeRow({ src, widths: [120, 120, 120, 120], active: 0 });
  k.mutate(); k.frame();
  const c2 = k.chips[2];
  c2.glide = { x: 30, y: 0 };            // drawn 30 px right of its slot, gliding to 0 (a gap to its left closed)
  k.activate(c2);
  k.mutate(); k.frame();
  check(near(endBox(k), restBox(k, c2)), '3: the highlight ends where the glide ends (the chip\'s slot)', { ind: fmt(endBox(k)), slot: fmt(restBox(k, c2)), drawn: fmt(k.chipBox(c2)) });
  check(slide(k.last()), '3: it still slides there (the motion is kept)', k.last() && { start: fmt(k.last().start), end: fmt(k.last().end) });
  c2.glide = null;                       // the glide ends; nothing has to move
  check(near(endBox(k), k.chipBox(c2)), '3: when the glide ends the highlight is on the chip');
  check(ulOn(k, c2), '3: the underline is inside the chip');
}

// ---- 4. a new tab's rise ---------------------------------------------------------------------------------
{
  const k = makeRow({ src, widths: [120, 120, 120], active: 0 });
  k.mutate(); k.frame();
  const c2 = k.chips[2];
  c2.glide = { x: 0, y: 6 };             // .tab.is-born: translate 0 6px, rising to 0
  k.activate(c2);
  k.mutate(); k.frame();
  check(near(endBox(k), restBox(k, c2), 0.5, true), '4: mid-rise, the highlight ends at the chip\'s resting height', { ind: fmt(endBox(k)), rest: fmt(restBox(k, c2)) });
}

console.log('tabind-fit: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
