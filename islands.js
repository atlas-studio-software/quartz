/* ============================================================
   islands.js — the chrome as floating islands (the user, 2026-11-24).

   The toolbar's buttons must stay direct children of .navrow (shield.js,
   downloads.js and reader.js insert theirs next to #theme / #lumen with
   navrow.insertBefore), and the tab strip is read by tabfit.js. So the
   islands are not wrappers: each group gets a PLATE, an empty .frost
   element placed behind it (frost.js paints the blurred picture into it):

     tabs   #tabstrip itself              (the workspace pill and the + are islands of their own)
     nav    #back .. #reload
     tools  the first shown control after #omnibox .. the last one, not
            counting the ones that sit INSIDE the address bar (IN_BAR)

   The address bar (#omnibox) is an island itself, 760 px at most, centred
   in the WINDOW (LOOK.md section 2), not between the nav and tools
   islands; when the window is too narrow for that it keeps ISL_AIR from
   each of them (barBox). The site-info lock (siteinfo.js), the zoom
   readout and the save star ride inside it (the design's #omni-save is
   in its .omni island), absolutely placed: the star at its right end,
   the readout before it, and the field's right padding makes room
   (seats). With a page in front the bar and the tools island are the
   same as on Home.

   The active tab: ONE highlight (.tab-ind) slides between chips, with the
   accent underline under the title's WORDS (not the chip's middle). It
   snaps on the first placement and under reduced motion; it slides on a
   tab switch. It is placed in the strip's own scrolled coordinates (the
   track layer, moved by the strip's scroll alone), so a scroll, tabfit's
   eased reveal included, carries a slide under way along with the chips
   and it still ends on its tab. While a tab is dragged it is drawn
   where the active chip is drawn (the follow layer, one read per frame only
   while body.tab-dragging is on), and at the drop it slides from there into
   the chip's new slot. Nothing runs at rest: placing is
   coalesced into one animation frame and only runs when something moved.
   The slide animates transform only (LOOK.md section 10: never width).
   It is a FLIP: the highlight takes its new width at once, starts drawn
   at the old place and width (translate + scaleX), and transitions to
   scaleX(1) at the new place. At rest its scale is 1, so its corners are
   true. The underline (.tab-ul) is a separate element of its own fixed
   16 px, moved by translate only, so the scale never stretches it.

   No pointer-follow motion of any kind (the user, 2026-11-24).

   Pure parts (islands-harness.js): span(), underlineX(), indMove(), barBox().
   ============================================================ */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Islands = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PAD = 4;              // the plate's air around its first and last control
  var UL_W = 16;            // the underline's width
  var BAR_MAX = 760;        // the address bar's widest
  var ISL_AIR = 6;          // air between toolbar islands (LOOK.md section 2)
  var BAR_END = 6;          // the design's .omni: 6 of air after the star
  var BAR_TEXT = 8;         // ...and 8 between the text and the first control
  var BAR_GAP = 4;          // between two controls in the bar
  // the controls that ride INSIDE the address bar, never on the tools island;
  // RIGHT ones are seated from its right end, in this order (star outermost)
  var IN_BAR = ['siteinfo', 'zoom-badge', 'save-star'];
  var BAR_RIGHT = ['save-star', 'zoom-badge'];

  /** The plate box covering rects a..b (container-relative), padded. */
  function span(container, first, last, pad) {
    if (!container || !first || !last) return null;
    var p = pad == null ? PAD : pad;
    var left = Math.min(first.left, last.left) - container.left - p;
    var right = Math.max(first.right, last.right) - container.left + p;
    var top = Math.min(first.top, last.top) - container.top - p;
    var bottom = Math.max(first.bottom, last.bottom) - container.top + p;
    if (!(right > left) || !(bottom > top)) return null;
    return { left: left, top: top, width: right - left, height: bottom - top };
  }

  /** The underline's x inside the chip: centred under the title's words. */
  function underlineX(chip, title, textW) {
    if (!chip || !title) return null;
    var w = Math.min(Number(textW) || 0, title.width);
    return Math.round(title.left - chip.left + w / 2 - UL_W / 2);
  }

  function px(n) { return (Math.round(n * 10) / 10) + 'px'; }

  /**
   * The highlight's move (titlebar-relative boxes { x, y, w, h }). from =
   * where it is drawn now (null: nowhere yet), to = the new chip. ->
   * { width, height, start, end }: set width/height and start with no
   * transition, then end with one. start === end means a snap.
   */
  function indMove(from, to) {
    if (!to || !(to.w > 0)) return null;
    var end = 'translate(' + px(to.x) + ', ' + px(to.y) + ') scaleX(1)';
    var start = end;
    if (from && from.w > 0) {
      var s = Math.round((from.w / to.w) * 10000) / 10000;
      start = 'translate(' + px(from.x) + ', ' + px(from.y) + ') scaleX(' + s + ')';
    }
    return { width: px(to.w), height: px(to.h), start: start, end: end };
  }

  /*
   * A tab drag (app.js dragTabTo) moves chips by their own transform: the
   * lifted one under the pointer (translate3d + scale 1.03), the ones it
   * passes stepping aside on .tab.drag-shift's transition. The highlight is
   * placed on the active chip's SLOT (its box with that transform taken off)
   * inside a follow layer (.tab-ind-follow), and while body.tab-dragging is
   * on the layer copies the chip's transform every frame, so the highlight
   * and the underline are drawn where the chip is drawn, mid-transition
   * included, and a slide already under way carries on inside the layer.
   */

  /**
   * A chip's computed transform ('none', 'matrix(a, b, c, d, e, f)' or
   * 'matrix3d(...)', as getComputedStyle gives it) -> { a, e, f }: its scale
   * and its shift in px. null for none, the identity or anything unreadable.
   */
  function chipShift(str) {
    var m = /^matrix(3d)?\(([^)]*)\)$/.exec(String(str == null ? '' : str).trim());
    if (!m) return null;
    var n = m[2].split(',').map(Number);
    if (n.length !== (m[1] ? 16 : 6) || n.some(function (v) { return !isFinite(v); })) return null;
    var s = m[1] ? { a: n[0], e: n[12], f: n[13] } : { a: n[0], e: n[4], f: n[5] };
    if (!(s.a > 0)) return null;
    if (Math.abs(s.a - 1) < 1e-4 && Math.abs(s.e) < 0.05 && Math.abs(s.f) < 0.05) return null;
    return s;
  }

  /**
   * A chip's computed `translate` ('none', '10px', '10px 6px', '10px 6px 0px'
   * as getComputedStyle gives it) -> { x, y } in px; null for none, zero or
   * anything unreadable. It is the motion that moves a chip without moving
   * its slot and always ends at 0: app.js stripGlide (the chips closing a
   * gap glide there) and chrome.css .tab.is-born (a new tab's 6 px rise).
   * The highlight is placed where that motion ENDS, so it never stays where
   * a chip was drawn mid-glide.
   */
  function glideShift(str) {
    var t = String(str == null ? '' : str).trim();
    if (!t || t === 'none') return null;
    var p = t.split(/\s+/);
    var x = /^-?[\d.]+px$/.test(p[0]) ? parseFloat(p[0]) : NaN;
    var y = p.length > 1 ? (/^-?[\d.]+px$/.test(p[1]) ? parseFloat(p[1]) : NaN) : 0;
    if (!isFinite(x) || !isFinite(y)) return null;
    if (Math.abs(x) < 0.05 && Math.abs(y) < 0.05) return null;
    return { x: x, y: y };
  }

  /**
   * The slot a chip holds in the row: its drawn box (getBoundingClientRect)
   * with its transform s (chipShift: a scale about the chip's centre, CSS's
   * default origin, then the shift) taken off. -> { left, top, width, height }.
   */
  function slotOf(rect, s) {
    if (!rect) return null;
    if (!s) return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    var w = rect.width / s.a, h = rect.height / s.a;
    var cx = rect.left + rect.width / 2 - s.e, cy = rect.top + rect.height / 2 - s.f;
    return { left: cx - w / 2, top: cy - h / 2, width: w, height: h };
  }

  /**
   * The follow layer's move that draws a box placed on the slot `to` ({ x, y,
   * w, h }, the layer's own px) where the chip is drawn: the chip's scale
   * about the slot's centre, then its shift. -> { a, x, y }, applied as
   * translate(x, y) scale(a) from the layer's 0 0; null: no move.
   */
  function followOf(to, s) {
    if (!to || !s) return null;
    var cx = to.x + to.w / 2, cy = to.y + to.h / 2;
    return { a: s.a, x: (1 - s.a) * cx + s.e, y: (1 - s.a) * cy + s.f };
  }

  function followCss(f) {
    return f ? 'translate(' + px(f.x) + ', ' + px(f.y) + ') scale(' + Math.round(f.a * 10000) / 10000 + ')' : '';
  }

  /** A box drawn through the follow layer f, in the layer's own px: where to put it to stay drawn where it is. */
  function unfollow(box, f) {
    if (!box || !f) return box;
    return { x: (box.x - f.x) / f.a, y: (box.y - f.y) / f.a, w: box.w / f.a, h: box.h / f.a };
  }

  /**
   * The address bar's box in window px. winW = the window's width; lo = the
   * nav island's right edge, hi = the tools island's left edge. Centred in
   * the window and BAR_MAX at most; never closer than ISL_AIR to either
   * island. -> { left, width } or null when there is no room at all.
   */
  function barBox(winW, lo, hi) {
    var a = lo + ISL_AIR, b = hi - ISL_AIR;
    if (!(winW > 0) || !(b > a)) return null;
    var w = Math.min(BAR_MAX, b - a);
    var left = Math.max(a, Math.min(b - w, (winW - w) / 2));
    return { left: Math.round(left * 10) / 10, width: Math.round(w * 10) / 10 };
  }

  function inBar(el) { return !!el && IN_BAR.indexOf(el.id) >= 0; }

  /**
   * The tools group among the row's children (in DOM order): the first and
   * the last control after the address bar that is shown (isShown), not a
   * plate and not one of the bar's own controls. -> [first, last] or null.
   */
  function toolsOf(kids, bar, isShown) {
    var first = null, last = null, after = false;
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      if (c === bar) { after = true; continue; }
      if (!after || inBar(c) || (c.classList && c.classList.contains('isl-plate')) || !isShown(c)) continue;
      if (!first) first = c;
      last = c;
    }
    return first ? [first, last] : null;
  }

  /**
   * Seats for the controls at the bar's right end. right = the bar's right
   * edge (row px), widths = the shown ones' widths, outermost first. ->
   * { lefts, pad }: each control's left, and the bar's right padding that
   * keeps its text clear of them (0: nothing there, the CSS padding stays).
   */
  function seats(right, widths) {
    var x = right - BAR_END, lefts = [];
    for (var i = 0; i < widths.length; i++) {
      if (i) x -= BAR_GAP;
      x -= widths[i];
      lefts.push(Math.round(x * 10) / 10);
    }
    var pad = lefts.length ? Math.round((right - x + BAR_TEXT) * 10) / 10 : 0;
    return { lefts: lefts, pad: pad };
  }

  var pure = { PAD: PAD, UL_W: UL_W, BAR_MAX: BAR_MAX, ISL_AIR: ISL_AIR, BAR_END: BAR_END, IN_BAR: IN_BAR,
    span: span, underlineX: underlineX, indMove: indMove, barBox: barBox, inBar: inBar, toolsOf: toolsOf, seats: seats,
    chipShift: chipShift, slotOf: slotOf, followOf: followOf, followCss: followCss, unfollow: unfollow, glideShift: glideShift };
  if (typeof document === 'undefined' || typeof window === 'undefined') return pure;

  var reduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  var titlebar = document.getElementById('titlebar');
  var navrow = document.querySelector('.navrow');
  var tabstrip = document.getElementById('tabstrip');
  var omnibox = document.getElementById('omnibox');
  var pending = false;

  function plate(container, name) {
    if (!container) return null;
    var p = container.querySelector(':scope > .isl-plate[data-isl="' + name + '"]');
    if (p) return p;
    p = document.createElement('div');
    p.className = 'isl-plate frost island';
    p.setAttribute('data-isl', name);
    p.setAttribute('aria-hidden', 'true');
    container.insertBefore(p, container.firstChild);
    return p;
  }

  var plates = {
    tabs: plate(titlebar, 'tabs'),
    nav: plate(navrow, 'nav'),
    tools: plate(navrow, 'tools'),
  };
  var ind = null, ul = null, fol = null, clip = null, clipSent = '', track = null, trackSent = '';
  if (titlebar) {
    // the clip: the strip's own box (islands.css: overflow hidden, the strip's fades), so the highlight
    // of a chip half scrolled out ends at the strip's edge, never over its fade or the + after it
    clip = document.createElement('span');
    clip.className = 'tab-ind-clip';
    clip.setAttribute('aria-hidden', 'true');
    titlebar.insertBefore(clip, titlebar.firstChild.nextSibling);
    // the follow layer (a tab drag, chipShift above) holds the highlight and its underline
    fol = document.createElement('span');
    fol.className = 'tab-ind-follow';
    fol.setAttribute('aria-hidden', 'true');
    // the track: the strip's scroll and nothing else (syncTrack), so what it holds is placed in the
    // strip's scrolled coordinates and moves with the chips
    track = document.createElement('span');
    track.className = 'tab-ind-track';
    track.setAttribute('aria-hidden', 'true');
    clip.appendChild(track);
    track.appendChild(fol);
    ind = document.createElement('span');
    ind.className = 'tab-ind';
    ind.setAttribute('aria-hidden', 'true');
    fol.appendChild(ind);
    ul = document.createElement('span');
    ul.className = 'tab-ul';
    ul.setAttribute('aria-hidden', 'true');
    fol.appendChild(ul);
  }
  var indPlaced = false, indChip = null, indKey = '', indTo = null;
  // the follow layer's move as drawn (followOf; null: none), and its one frame loop while a tab is dragged
  var follow = null, followSent = '', followRaf = 0;

  function dragging() { return !!(document.body && document.body.classList.contains('tab-dragging')); }

  function setFollow(f) {
    follow = f;
    var css = followCss(f);
    if (css === followSent) return;
    followSent = css;
    fol.style.transform = css;
  }

  // Every frame of a drag: draw the highlight where the active chip is drawn. Off at the drop
  // (the class goes), where the highlight slides from there into the chip's new slot.
  function followFrame() {
    followRaf = 0;
    if (!dragging()) { if (follow) placeInd(false); return; }
    if (indChip && indChip.isConnected && indTo && !ind.hidden) {
      setFollow(followOf(indTo, chipShift(window.getComputedStyle(indChip).transform)));
    }
    followRaf = window.requestAnimationFrame(followFrame);
  }

  function shown(el) { return !!el && !el.hidden && el.offsetWidth > 0 && el.offsetHeight > 0; }

  function toolsRange() {
    if (!navrow || !omnibox) return null;
    return toolsOf(navrow.children, omnibox, shown);
  }

  /** The star and the zoom readout inside the bar's right end; one write per real change. */
  var seatSent = '';
  function placeInBar() {
    if (!navrow || !omnibox) return;
    var els = [], widths = [];
    BAR_RIGHT.forEach(function (id) {
      var el = document.getElementById(id);
      if (el && el.parentNode === navrow && shown(el)) { els.push(el); widths.push(el.offsetWidth); }
    });
    var right = shown(omnibox) ? omnibox.getBoundingClientRect().right - navrow.getBoundingClientRect().left : 0;
    var s = seats(right, widths);
    var key = s.lefts.join(',') + '/' + s.pad;
    if (key === seatSent) return;
    seatSent = key;
    els.forEach(function (el, i) { el.style.left = s.lefts[i].toFixed(1) + 'px'; });
    if (s.pad) omnibox.style.paddingRight = s.pad.toFixed(1) + 'px';
    else omnibox.style.removeProperty('padding-right');
  }

  /** The address bar centred in the window (barBox); one style write per real change. */
  var barSent = '';
  function placeBar() {
    if (!navrow || !omnibox || !shown(omnibox)) return;
    var before = null;
    for (var c = omnibox.previousElementSibling; c; c = c.previousElementSibling) {
      if (!c.classList.contains('isl-plate') && shown(c)) { before = c; break; }
    }
    var t = toolsRange();
    var nr = navrow.getBoundingClientRect();
    var cs = window.getComputedStyle(navrow);
    var flexGap = parseFloat(cs.columnGap) || 0;
    var startX = before ? before.getBoundingClientRect().right + flexGap : nr.left + (parseFloat(cs.paddingLeft) || 0);
    var lo = before ? before.getBoundingClientRect().right + PAD : nr.left;
    var hi = t ? t[0].getBoundingClientRect().left - PAD : nr.right;
    var box = barBox(window.innerWidth, lo, hi);
    var key = box ? box.left + '/' + box.width + '/' + lo : '';
    if (key === barSent) return;
    barSent = key;
    if (!box) { omnibox.style.removeProperty('flex'); omnibox.style.removeProperty('margin-left'); omnibox.style.removeProperty('margin-right'); return; }
    // the margin from where the bar would start with none: after the element before it and the row's gap
    var ml = Math.max(0, box.left - startX);
    omnibox.style.flex = '0 0 ' + box.width + 'px';
    omnibox.style.marginLeft = ml.toFixed(1) + 'px';
    omnibox.style.marginRight = 'auto';
  }

  function putPlate(p, container, first, last, pad) {
    if (!p) return;
    var box = first && last && shown(first) && shown(last)
      ? span(container.getBoundingClientRect(), first.getBoundingClientRect(), last.getBoundingClientRect(), pad)
      : null;
    if (!box) { p.hidden = true; return; }
    p.hidden = false;
    p.style.left = box.left.toFixed(1) + 'px';
    p.style.top = box.top.toFixed(1) + 'px';
    p.style.width = box.width.toFixed(1) + 'px';
    p.style.height = box.height.toFixed(1) + 'px';
  }

  /** The track follows the strip's scroll: one write per real change. -> the scroll it was given. */
  function syncTrack() {
    if (!track || !tabstrip) return 0;
    var sl = tabstrip.scrollLeft || 0;
    var css = sl ? 'translateX(' + px(-sl) + ')' : '';
    if (css !== trackSent) { trackSent = css; track.style.transform = css; }
    return sl;
  }

  function hideInd() {
    ind.hidden = true;
    ul.hidden = true;
    indKey = '';
    setFollow(null);
  }

  function placeInd(snap) {
    if (!ind || !titlebar || !tabstrip) return;
    var drag = dragging();
    if (drag && !followRaf) followRaf = window.requestAnimationFrame(followFrame);
    var chip = tabstrip.querySelector('.tab.active:not([hidden])');
    if (!chip || !shown(chip)) { hideInd(); indPlaced = false; return; }
    var tb = titlebar.getBoundingClientRect(), cr = chip.getBoundingClientRect(), sr = tabstrip.getBoundingClientRect();
    // the clip sits on the strip's box; one write per real change
    var ck = [sr.left - tb.left, sr.top - tb.top, sr.width, sr.height].map(px).join(' ');
    if (ck !== clipSent) {
      clipSent = ck;
      clip.style.left = px(sr.left - tb.left);
      clip.style.top = px(sr.top - tb.top);
      clip.style.width = px(sr.width);
      clip.style.height = px(sr.height);
    }
    // everything below is in the track's px: the strip's scrolled coordinates, its origin (o) where the
    // strip's content starts on screen; a chip out of view is placed too, out of the clip's box
    var sl = syncTrack();
    var o = { left: sr.left - sl, top: sr.top };
    // in a drag the chip is drawn off its slot by its own transform: place on the slot, the follow layer does the rest
    var ccs = window.getComputedStyle(chip);
    var s = drag ? chipShift(ccs.transform) : null;
    // a glide or a new tab's rise under way (translate, always ending at 0): place where it ends
    var g = glideShift(ccs.translate);
    var settled = g ? { left: cr.left - g.x, top: cr.top - g.y, width: cr.width, height: cr.height } : cr;
    var slot = slotOf(settled, s), k = s ? s.a : 1;
    var to = { x: slot.left - o.left, y: slot.top - o.top, w: slot.width, h: slot.height };
    var title = chip.querySelector('.tab-title');
    var ux = null;
    if (title && title.firstChild) {
      var rg = document.createRange();
      rg.selectNodeContents(title);
      var tr = title.getBoundingClientRect();
      // in the slot's own px (a lifted chip is drawn 1.03 times its size)
      ux = underlineX({ left: 0 }, { left: (tr.left - cr.left) / k, width: tr.width / k }, rg.getBoundingClientRect().width / k);
    }
    if (ux == null) ux = Math.round(to.w / 2 - UL_W / 2);
    var key = [to.x, to.y, to.w, to.h, ux].map(px).join(' ');
    var f = drag ? followOf(to, s) : null;
    // the drop: the highlight slides from where the drag left it into the chip's new slot
    var dropped = !drag && !!follow;
    // the same chip at the same place: leave it be (a slide under way runs on)
    if (!snap && !dropped && chip === indChip && key === indKey && !ind.hidden) { setFollow(f); return; }
    // the same chip again (a resize, a title change) snaps; another chip slides, and so does a dropped one
    var instant = snap || !indPlaced || reduce.matches || (chip === indChip && !dropped) || ind.hidden;
    // where it is DRAWN now (mid-slide included), so an interrupted slide carries on from there; in the
    // follow layer's px as it is about to be (f), so changing the layer moves nothing on screen
    var now = null, ulNow = null;
    if (!instant) {
      var ir = ind.getBoundingClientRect();
      if (ir.width > 0) now = unfollow({ x: ir.left - o.left, y: ir.top - o.top, w: ir.width, h: ir.height }, f);
      if (followCss(f) !== followSent) {
        var ur = ul.getBoundingClientRect();
        if (ur.width > 0) ulNow = unfollow({ x: ur.left - o.left, y: ur.top - o.top, w: ur.width, h: ur.height }, f);
      }
    }
    var mv = indMove(instant ? null : now, to);
    ind.hidden = false;
    ul.hidden = false;
    ind.classList.add('instant');
    ul.classList.add('instant');
    setFollow(f);
    ind.style.width = mv.width;
    ind.style.height = mv.height;
    ind.style.transform = mv.start;
    var ulEnd = 'translate(' + px(to.x + ux) + ', ' + px(to.y + to.h - 4) + ')';   // the design: 2 above the chip's foot
    if (instant) ul.style.transform = ulEnd;
    else if (ulNow) ul.style.transform = 'translate(' + px(ulNow.x) + ', ' + px(ulNow.y) + ')';
    void ind.offsetWidth;                 // commit the start with no transition
    ind.classList.remove('instant');
    ul.classList.remove('instant');
    ind.style.transform = mv.end;
    ul.style.transform = ulEnd;
    indPlaced = true;
    indChip = chip;
    indKey = key;
    indTo = to;
  }

  function place(snap) {
    pending = false;
    var ws = document.getElementById('workspace-pill');
    if (ws && !ws.classList.contains('frost')) ws.classList.add('frost', 'island');
    if (omnibox && !omnibox.classList.contains('frost')) omnibox.classList.add('frost', 'island');
    // the new-tab button is an island of its own (the design's .new-tab)
    var nt = document.getElementById('newtab');
    if (nt && !nt.classList.contains('frost')) nt.classList.add('frost', 'island');
    // ...and so is the tab-search button after it (tabsearch.js adds it; the design's #tab-search)
    var ts = document.getElementById('tabsearch-btn');
    if (ts && !ts.classList.contains('frost')) ts.classList.add('frost', 'island');
    placeBar();
    placeInBar();
    // the tabs island is the strip's own box: its 3px padding is the island's air (islands.css)
    putPlate(plates.tabs, titlebar, tabstrip, tabstrip, 0);
    putPlate(plates.nav, navrow, document.getElementById('back'), document.getElementById('reload'));
    var t = toolsRange();
    putPlate(plates.tools, navrow, t && t[0], t && t[1]);
    placeInd(snap === true);
    // the plates moved: line their glass up again (frost.js)
    if (window.Frost && typeof window.Frost.refresh === 'function') window.Frost.refresh();
  }

  function queue() {
    if (pending) return;
    pending = true;
    window.requestAnimationFrame(function () { place(false); });
  }

  if (typeof MutationObserver === 'function') {
    var mo = new MutationObserver(queue);
    if (tabstrip) mo.observe(tabstrip, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    if (navrow) mo.observe(navrow, { childList: true, attributes: true, subtree: true, attributeFilter: ['hidden'] });
    if (titlebar) mo.observe(titlebar, { childList: true });
    // tabfit.js fits the chips by the strip's OWN --tab-fit-w (its style) and data-fit: every chip after the
    // first narrowed one moves, while the strip's box and the chips' classes stay the same, so neither the
    // observer above nor the ResizeObserver below hears of it. A second observer, on the strip alone (not its
    // subtree: a drag writes the chips' style every frame), so the first one's options stay as they are.
    var fitMo = new MutationObserver(queue);
    if (tabstrip) fitMo.observe(tabstrip, { attributes: true, attributeFilter: ['style', 'data-fit'] });
  }
  if (typeof ResizeObserver === 'function') {
    var ro = new ResizeObserver(queue);
    [titlebar, navrow, tabstrip, omnibox].forEach(function (el) { if (el) ro.observe(el); });
  }
  // a scroll moves the track only: the highlight, a slide under way included, goes with the chips
  if (tabstrip) tabstrip.addEventListener('scroll', function () { window.requestAnimationFrame(syncTrack); }, { passive: true });
  window.addEventListener('resize', queue);
  queue();

  pure.refresh = queue;
  return pure;
});
