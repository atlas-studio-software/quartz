// tests/tabind-drag-test.js - the tab highlight (.tab-ind) and its underline (.tab-ul) follow a tab drag.
// Pure node: islands.js's browser half on tests/tabind-kit.js's stand-in tab row, driven the way app.js's
// drag code drives the strip (startTabDrag / dragTabTo / endTabDrag: body.tab-dragging, the chip's own
// transform, .drag-shift neighbours, then a reorder at the drop).
//   1. At rest and on a plain tab switch nothing changed: the highlight sits on the active chip, and a
//      switch is still the FLIP slide (start drawn at the old chip, end on the new one).
//   2. Dragging the active chip: the highlight and the underline are drawn where the chip is drawn, the
//      1.03 lift included, at every frame of the drag, with no strip mutation in between.
//   3. The drop: the highlight SLIDES from where the drag left it into the chip's new slot (no snap, no
//      jump), and so does the underline; then nothing runs at rest.
//   4. Dragging a neighbour: app.js raises it, the highlight slides to it and follows it.
//   5. The active chip pushed aside mid-transition (a computed transform between two values): the
//      highlight is drawn on it at each frame.
// One summary line: "tabind-drag: N passed, M failed".
'use strict';
const path = require('path');
const { makeRow, near, fmt } = require('./tabind-kit');

let pass = 0, fail = 0;
function check(cond, name, got) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}
const src = process.env.TABIND_SRC ? path.resolve(process.env.TABIND_SRC) : undefined;

// the underline: 16 wide, under the chip's words (inside the drawn chip) and 2 above its drawn foot
function ulOn(k, chip) {
  const u = k.drawn(k.ul), c = k.chipBox(chip);
  return { ok: u.x >= c.x - 0.5 && u.r <= c.r + 0.5 && Math.abs(u.b - (c.b - 2 * (c.h / 26))) <= 1, ul: fmt(u), chip: fmt(c) };
}
const slide = (p) => !!(p && p.start && p.end && !near(p.start, p.end, 0.5));

// ---- 1. rest and a plain switch --------------------------------------------------------------------
{
  const k = makeRow({ chips: 5, active: 1, width: 110, src });
  k.frame(2);
  check(near(k.drawn(k.ind), k.chipBox(k.chips[1]), 0.5, true), 'rest: the highlight sits on the active chip', { ind: fmt(k.drawn(k.ind)), chip: fmt(k.chipBox(k.chips[1])) });
  check(ulOn(k, k.chips[1]).ok, 'rest: the underline sits under the active chip\'s words', ulOn(k, k.chips[1]));
  const n0 = k.placements.length;
  k.activate(k.chips[3]); k.mutate(); k.frame();
  const p = k.last();
  check(k.placements.length === n0 + 1 && slide(p) && near(p.start, k.chipBox(k.chips[1])) && near(p.end, k.chipBox(k.chips[3])),
    'a tab switch is still the slide: drawn at the old chip first, ending on the new one', p && { start: fmt(p.start), end: fmt(p.end) });
  check(/^translate\([-\d.]+px, [-\d.]+px\) scaleX\(1\)$/.test(k.ind.style.transform), 'the slide still ends at scaleX(1) (true corners at rest)', k.ind.style.transform);
  k.frame(3);
  check(k.pendingFrames() === 0, 'at rest nothing is queued for the next frame', k.pendingFrames());
}

// ---- 2. and 3. drag the active chip, then drop it two slots on -------------------------------------
{
  const k = makeRow({ chips: 5, active: 1, width: 110, src });
  k.frame(2);
  const me = k.chips[1];
  // startTabDrag + the first dragTabTo, in one pointermove
  me.classList.add('dragging');
  k.body.classList.add('tab-dragging');
  for (const c of k.chips) if (c !== me) c.classList.add('drag-shift');
  me.style.transform = 'translate3d(90px, 0, 0) scale(1.03)';
  k.mutate();
  k.frame(2);
  let ind = k.drawn(k.ind), chip = k.chipBox(me);
  check(near(ind, chip, 0.5, true), 'drag: the highlight is drawn where the lifted chip is (+90 px, scale 1.03)', { ind: fmt(ind), chip: fmt(chip) });
  check(ulOn(k, me).ok, 'drag: the underline is under the lifted chip\'s words', ulOn(k, me));
  // the pointer moves on: dragTabTo writes the transform only (no class change, nothing observed)
  me.style.transform = 'translate3d(260px, 0, 0) scale(1.03)';
  k.chips[2].style.transform = 'translate3d(-210px, 0, 0)';
  k.frame();
  ind = k.drawn(k.ind); chip = k.chipBox(me);
  check(near(ind, chip, 0.5, true), 'drag: one frame later it is still on the chip (+260 px), with no strip mutation in between', { ind: fmt(ind), chip: fmt(chip) });
  check(ulOn(k, me).ok, 'drag: the underline came along', ulOn(k, me));
  const before = k.drawn(k.ind), ulBefore = k.drawn(k.ul);
  // endTabDrag: transforms and classes off, then moveTabToIndex puts the chip in slot 2
  me.style.transform = '';
  me.classList.remove('dragging');
  k.body.classList.remove('tab-dragging');
  for (const c of k.chips) { c.classList.remove('drag-shift'); if (c !== me) c.style.transform = ''; }
  k.moveTo(me, 2);
  k.mutate();
  const n0 = k.placements.length;
  k.frame();
  const drops = k.placements.slice(n0);
  const p = drops[drops.length - 1];
  check(drops.length >= 1 && slide(p), 'drop: the highlight SLIDES into the new slot (not a snap)', p && { start: fmt(p.start), end: fmt(p.end) });
  check(p && near(p.start, before, 0.5), 'drop: the slide starts where the drag left it drawn (no jump)', p && { before: fmt(before), start: fmt(p.start) });
  check(p && near(p.end, k.chipBox(me), 0.5, true), 'drop: it ends on the chip in its new slot', p && { end: fmt(p.end), chip: fmt(k.chipBox(me)) });
  check(p && p.ulStart && Math.abs(p.ulStart.x - ulBefore.x) <= 0.5 && ulOn(k, me).ok, 'drop: the underline slides from where it was drawn to the new slot', p && { ulBefore: fmt(ulBefore), ulStart: fmt(p.ulStart), now: ulOn(k, me) });
  k.frame(3);
  check(k.placements.length === n0 + drops.length, 'after the drop no later placement cuts the slide short', k.placements.length - n0);
  check(k.pendingFrames() === 0, 'after the drop nothing runs at rest (the frame loop stopped)', k.pendingFrames());
}

// ---- 4. drag a neighbour: app.js raises it, the highlight slides to it and follows it ---------------
{
  const k = makeRow({ chips: 5, active: 2, width: 110, src });
  k.frame(2);
  const nb = k.chips[3];
  nb.classList.add('dragging', 'drag-raised');
  k.chips[2].classList.add('drag-lowered');
  k.body.classList.add('tab-dragging');
  for (const c of k.chips) if (c !== nb) c.classList.add('drag-shift');
  nb.style.transform = 'translate3d(-120px, 0, 0) scale(1.03)';
  k.activate(nb);
  k.mutate();
  const n0 = k.placements.length;
  k.frame();
  const p = k.placements[n0];
  check(slide(p) && near(p.start, k.chipBox(k.chips[2])), 'neighbour drag: the highlight slides from the old active chip', p && { start: fmt(p.start), end: fmt(p.end) });
  k.frame();
  check(near(k.drawn(k.ind), k.chipBox(nb), 0.5, true), 'neighbour drag: it ends on the raised chip, drawn where that chip is', { ind: fmt(k.drawn(k.ind)), chip: fmt(k.chipBox(nb)) });
  nb.style.transform = 'translate3d(-200px, 0, 0) scale(1.03)';
  k.chips[2].style.transform = 'translate3d(210px, 0, 0)';
  k.frame();
  check(near(k.drawn(k.ind), k.chipBox(nb), 0.5, true), 'neighbour drag: and follows it on', { ind: fmt(k.drawn(k.ind)), chip: fmt(k.chipBox(nb)) });
}

// ---- 5. the active chip pushed aside mid-transition (.drag-shift, a computed value under way) --------
{
  const k = makeRow({ chips: 5, active: 2, width: 110, src });
  k.frame(2);
  k.body.classList.add('tab-dragging');
  k.chips[1].classList.add('dragging');
  k.chips[2].classList.add('drag-shift');
  k.chips[2].anim = 'matrix(1, 0, 0, 1, -52.5, 0)';
  k.mutate();
  k.frame(2);
  check(near(k.drawn(k.ind), k.chipBox(k.chips[2]), 0.5, true), 'pushed aside: drawn on the active chip halfway through its step (-52.5 px)', { ind: fmt(k.drawn(k.ind)), chip: fmt(k.chipBox(k.chips[2])) });
  k.chips[2].anim = 'matrix(1, 0, 0, 1, -210, 0)';
  k.frame();
  check(near(k.drawn(k.ind), k.chipBox(k.chips[2]), 0.5, true), 'pushed aside: and at the end of the step (-210 px)', { ind: fmt(k.drawn(k.ind)), chip: fmt(k.chipBox(k.chips[2])) });
}

console.log('tabind-drag: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
