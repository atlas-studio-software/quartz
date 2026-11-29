// tests/tabind-scroll-test.js - a slide of the tab highlight (.tab-ind) that is under way when the strip
// scrolls (tabfit.js's eased reveal, a wheel, a page step) keeps its end point in the strip's own
// coordinates: it carries on with the chips and finishes on its tab, never turned into snaps. Pure node:
// islands.js's browser half on tests/tabind-kit.js's stand-in tab row; the reveal is tabfit.js glideTo's
// own ease (1 - (1 - t)^3), one scrollLeft write and one scroll event per frame.
//   1. A switch to a chip half out of view, then the reveal glide: the slide is written once, never
//      rewritten or snapped during the glide, and its end is on the chip at every frame and at the end.
//   2. A switch to a chip fully out of view (keyboard), then the glide: the same.
//   3. A drop followed by revealActive's scroll jump: the drop's slide is not cut short.
//   4. A wheel scroll at rest moves the highlight with its chip and writes nothing to it.
// One summary line: "tabind-scroll: N passed, M failed".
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

// the highlight's END box (where its transform is headed: the kit draws no transition), unclipped
function endBox(k) {
  const clip = k.layer('tab-ind-clip');
  if (clip) clip.classList.remove('tab-ind-clip');
  const b = k.drawn(k.ind);
  if (clip) clip.classList.add('tab-ind-clip');
  return b;
}

function glide(k, to, frames) {
  const from = k.strip.scrollLeft, out = { writes: 0, placements: 0, offFrames: [] };
  const w0 = k.indWrites, p0 = k.placements.length;
  for (let i = 1; i <= frames; i++) {
    const t = i / frames, e = 1 - Math.pow(1 - t, 3);
    k.scrollTo(from + (to - from) * e);
    k.frame();
    const b = endBox(k), c = k.chipBox(k.chips.find((x) => x.classList.contains('active')));
    if (!near(b, c, 0.5, true)) out.offFrames.push({ frame: i, end: fmt(b), chip: fmt(c) });
  }
  out.writes = k.indWrites - w0;
  out.placements = k.placements.length - p0;
  return out;
}

// ---- 1. half out of view, then the reveal glide --------------------------------------------------------
{
  const k = makeRow({ chips: 8, active: 0, src });
  k.frame(2);
  k.activate(k.chips[2]); k.mutate();
  const p0 = k.placements.length;
  k.frame();
  const p = k.placements[p0];
  check(slide(p), 'half out: the switch starts the slide', p && { start: fmt(p.start), end: fmt(p.end) });
  // chip 2 is 423..631 in the strip's content; the reveal brings its right end in: scrollLeft 31 + air
  const g = glide(k, 40, 12);
  check(g.writes === 0 && g.placements === 0, 'half out: during the reveal glide the slide is never rewritten or snapped', g);
  check(g.offFrames.length === 0, 'half out: at every frame of the glide the slide is still headed for the chip', g.offFrames.slice(0, 2));
  k.frame(3);
  check(near(k.drawn(k.ind), k.chipBox(k.chips[2]), 0.5, true), 'half out: after the glide it is on the chip', { ind: fmt(k.drawn(k.ind)), chip: fmt(k.chipBox(k.chips[2])) });
}

// ---- 2. fully out of view (a keyboard switch), then the glide -------------------------------------------
{
  const k = makeRow({ chips: 8, active: 0, src });
  k.frame(2);
  k.activate(k.chips[5]); k.mutate();
  const p0 = k.placements.length;
  k.frame();
  const p = k.placements[p0];
  check(slide(p), 'out of view: the switch starts the slide (in the strip\'s coordinates)', p ? { start: fmt(p.start), end: fmt(p.end) } : 'no placement');
  // chip 5 is 1053..1261: its right end in view at scrollLeft 664
  const g = glide(k, 664, 14);
  check(g.writes === 0 && g.placements === 0, 'out of view: during the glide the slide is never rewritten or snapped', g);
  check(g.offFrames.length === 0, 'out of view: at every frame the slide is still headed for the chip', g.offFrames.slice(0, 2));
  k.frame(3);
  check(near(k.drawn(k.ind), k.chipBox(k.chips[5]), 0.5, true) && !k.ind.hidden, 'out of view: after the glide it is on the chip, shown', { ind: fmt(k.drawn(k.ind)), chip: fmt(k.chipBox(k.chips[5])), hidden: k.ind.hidden });
}

// ---- 3. a drop, then revealActive's jump ------------------------------------------------------------------
{
  const k = makeRow({ chips: 8, width: 110, active: 1, src });
  k.frame(2);
  const me = k.chips[1];
  me.classList.add('dragging');
  k.body.classList.add('tab-dragging');
  me.style.transform = 'translate3d(200px, 0, 0) scale(1.03)';
  k.mutate(); k.frame(2);
  me.style.transform = '';
  me.classList.remove('dragging');
  k.body.classList.remove('tab-dragging');
  k.moveTo(me, 3);
  k.mutate();
  k.strip.scrollLeft = 120;            // TabFit.revealActive in endTabDrag: setScroll, the same task
  for (const fn of k.scrollListeners) fn({});
  const p0 = k.placements.length;
  k.frame(3);
  const ps = k.placements.slice(p0);
  check(ps.length === 1 && slide(ps[0]), 'drop then reveal: one placement, a slide, not cut short by the scroll', ps.map((x) => ({ start: fmt(x.start), end: fmt(x.end) })));
  check(near(k.drawn(k.ind), k.chipBox(me), 0.5, true), 'drop then reveal: it ends on the dropped chip', { ind: fmt(k.drawn(k.ind)), chip: fmt(k.chipBox(me)) });
}

// ---- 4. a wheel scroll at rest ------------------------------------------------------------------------------
{
  const k = makeRow({ chips: 8, active: 2, src });
  k.frame(2);
  const w0 = k.indWrites;
  k.scrollTo(80); k.frame();
  const c = k.chipBox(k.chips[2]);
  check(k.indWrites === w0, 'wheel at rest: nothing is written to the highlight', k.indWrites - w0);
  check(near(endBox(k), c, 0.5, true), 'wheel at rest: it moved with its chip', { end: fmt(endBox(k)), chip: fmt(c) });
}

console.log('tabind-scroll: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
