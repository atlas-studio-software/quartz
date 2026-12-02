// tests/tabind-kit.js - a stand-in tab row for the tab highlight tests (tabind-*-test.js): islands.js's
// browser half runs in plain node (vm) on a small model of #titlebar and #tabstrip, with every rect worked
// out from that model, so a test can drive a tab switch, a drag, a drop or a scroll the way app.js and
// tabfit.js do and read where the highlight (.tab-ind) and its underline (.tab-ul) are DRAWN.
//
// The model: #titlebar at 0,0 (1280 x 44); #tabstrip at 100,6, 600 x 32, padding 3, chips 26 tall, 2 apart,
// each `width` wide (208 unless given), laid out in DOM order and moved left by scrollLeft. A chip's
// transform (style.transform as app.js writes it: translate3d(Npx, 0, 0) scale(s); or chip.anim, a computed
// matrix() standing for a transition under way) is a scale about its centre, then the shift, as in CSS.
// The highlight's own elements and their layers are drawn by composing their left/top and transform up to
// #titlebar (transform-origin 0 0, as islands.css gives them), clipped by any ancestor .tab-ind-clip
// (islands.css: overflow hidden). Transitions are not run: what is drawn is where a transform is headed.
//
// Placements: islands.js starts every highlight placement with ind.classList.add('instant') and commits its
// start with `void ind.offsetWidth`; the kit records each one as { before, start, end, ulBefore, ulStart,
// ulEnd } (drawn boxes), so a test can tell a slide (start != end) from a snap, and see a jump (before !=
// start). requestAnimationFrame callbacks run only in kit.frame(); MutationObserver callbacks only in
// kit.mutate() (the microtask after app.js changed the strip).
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const IND_FAMILY = ['tab-ind', 'tab-ul', 'tab-ind-follow', 'tab-ind-clip', 'tab-ind-track'];

// ---- transforms: { sx, sy, tx, ty }, x' = sx * x + tx -------------------------------------------------
const ID = () => ({ sx: 1, sy: 1, tx: 0, ty: 0 });
// a then b: apply b first, then a
const compose = (a, b) => ({ sx: a.sx * b.sx, sy: a.sy * b.sy, tx: a.sx * b.tx + a.tx, ty: a.sy * b.ty + a.ty });
const num = (s) => parseFloat(String(s).trim()) || 0;
function parseTransform(str) {
  let m = ID();
  const re = /(\w+)\(([^)]*)\)/g;
  let t;
  while ((t = re.exec(String(str || '')))) {
    const a = t[2].split(',').map(num);
    let f = ID();
    switch (t[1]) {
      case 'translate': f = { sx: 1, sy: 1, tx: a[0], ty: a.length > 1 ? a[1] : 0 }; break;
      case 'translate3d': f = { sx: 1, sy: 1, tx: a[0], ty: a[1] || 0 }; break;
      case 'translateX': f = { sx: 1, sy: 1, tx: a[0], ty: 0 }; break;
      case 'translateY': f = { sx: 1, sy: 1, tx: 0, ty: a[0] }; break;
      case 'scale': f = { sx: a[0], sy: a.length > 1 ? a[1] : a[0], tx: 0, ty: 0 }; break;
      case 'scaleX': f = { sx: a[0], sy: 1, tx: 0, ty: 0 }; break;
      case 'scaleY': f = { sx: 1, sy: a[0], tx: 0, ty: 0 }; break;
      case 'matrix': f = { sx: a[0], sy: a[3], tx: a[4], ty: a[5] }; break;
      default: throw new Error('tabind-kit: transform ' + t[1] + ' not modelled');
    }
    m = compose(m, f);
  }
  return m;
}
const R = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
const apply = (m, r) => R(m.sx * r.left + m.tx, m.sy * r.top + m.ty, m.sx * r.width, m.sy * r.height);
function intersect(a, b) {
  const l = Math.max(a.left, b.left), t = Math.max(a.top, b.top);
  const r = Math.min(a.right, b.right), btm = Math.min(a.bottom, b.bottom);
  return r > l && btm > t ? R(l, t, r - l, btm - t) : R(l, t, 0, 0);
}

function makeRow(opts) {
  const o = opts || {};
  const src = fs.readFileSync(o.src || path.join(ROOT, 'islands.js'), 'utf8');
  const raf = [];
  const observers = [];
  const kit = { placements: [], indWrites: 0, frames: 0, scrollListeners: [] };
  let open = null;

  class ClassList {
    constructor(el) { this.el = el; this.set = new Set(); }
    add(...c) {
      for (const x of c) {
        if (x === 'instant' && this.el.isInd) beginPlacement();
        this.set.add(x);
      }
    }
    remove(...c) { for (const x of c) this.set.delete(x); }
    contains(c) { return this.set.has(c); }
    toggle(c, on) { if (on === undefined ? !this.set.has(c) : on) this.set.add(c); else this.set.delete(c); }
  }
  class Style {
    constructor(el) { this.el = el; this._t = ''; }
    get transform() { return this._t; }
    set transform(v) { if (this.el.isInd) kit.indWrites++; this._t = String(v); }
    setProperty(k, v) { this[k] = v; }
    removeProperty(k) { delete this[k]; }
  }
  class El {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase(); this.children = []; this.parentNode = null; this.attrs = {};
      this.hidden = false; this.classList = new ClassList(this); this.style = new Style(this); this.listeners = {}; this.id = '';
    }
    get className() { return [...this.classList.set].join(' '); }
    set className(v) { this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get isInd() { return this.classList.contains('tab-ind'); }
    get firstChild() { return this.children[0] || null; }
    get nextSibling() { const p = this.parentNode; if (!p) return null; const i = p.children.indexOf(this); return p.children[i + 1] || null; }
    get previousElementSibling() { const p = this.parentNode; if (!p) return null; const i = p.children.indexOf(this); return p.children[i - 1] || null; }
    get isConnected() { let e = this; while (e.parentNode) e = e.parentNode; return e === doc.root; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    hasAttribute(k) { return k in this.attrs; }
    appendChild(c) { return this.insertBefore(c, null); }
    insertBefore(c, ref) {
      if (c.parentNode) c.parentNode.children.splice(c.parentNode.children.indexOf(c), 1);
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
      c.parentNode = this;
      return c;
    }
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
    querySelector(sel) {
      if (sel === '.tab.active:not([hidden])') return this.children.find((c) => c.classList.contains('tab') && c.classList.contains('active') && !c.hidden) || null;
      if (sel === '.tab-title') return this.children.find((c) => c.classList.contains('tab-title')) || null;
      return null;   // the plates' ':scope > .isl-plate[...]': none yet, islands.js builds them
    }
    get offsetWidth() {
      if (this.isInd) recordStart();
      return Math.round(this.box().width);
    }
    get offsetHeight() { return Math.round(this.box().height); }
    getBoundingClientRect() { return this.drawn(); }
    // the element's own box in its parent's px, before its transform
    box() {
      const w = num(this.style.width), h = num(this.style.height);
      if (this.classList.contains('tab-ul')) return R(num(this.style.left), num(this.style.top), 16, 2);
      if (this.classList.contains('tab-ind')) return R(0, 0, w, this.style.height ? h : 30);
      return R(num(this.style.left), num(this.style.top), w, h);
    }
    drawn() {
      if (IND_FAMILY.some((c) => this.classList.contains(c)) || this.classList.contains('isl-plate')) return drawnLayer(this);
      return R(0, 0, 0, 0);
    }
  }

  // A highlight layer: its box through its own and every ancestor's left/top and transform, up to the titlebar.
  function chain(el) {
    let m = ID();
    for (let e = el; e && e !== titlebar; e = e.parentNode) {
      const b = e.box();
      m = compose(compose({ sx: 1, sy: 1, tx: b.left, ty: b.top }, parseTransform(e.style.transform)), m);
    }
    return m;
  }
  function drawnLayer(el) {
    const b = el.box();
    let r = apply(chain(el), R(0, 0, b.width, b.height));
    for (let a = el.parentNode; a && a !== titlebar; a = a.parentNode) {
      if (a.classList.contains('tab-ind-clip')) {
        const ab = a.box();
        r = intersect(r, apply(chain(a), R(0, 0, ab.width, ab.height)));
      }
    }
    return r;
  }

  const doc = {
    root: new El('html'),
    body: null,
    byId: {},
    getElementById(id) { return this.byId[id] || null; },
    querySelector() { return null; },   // .navrow: no toolbar in this model
    createElement(tag) { return new El(tag); },
    createRange() {
      return {
        el: null,
        selectNodeContents(n) { this.el = n; },
        getBoundingClientRect() { const t = this.el; const r = t.drawnTitle(); return R(r.left, r.top, Math.min(t.words * t.chipScale(), r.width), r.height); },
      };
    },
  };
  doc.body = new El('body');
  doc.root.appendChild(doc.body);

  const titlebar = new El('div'); titlebar.id = 'titlebar';
  titlebar.box = () => R(0, 0, 1280, 44);
  titlebar.getBoundingClientRect = () => R(0, 0, 1280, 44);
  doc.body.appendChild(titlebar);
  const strip = new El('div'); strip.id = 'tabstrip';
  const SR = R(100, 6, 600, 32);
  strip.getBoundingClientRect = () => SR;
  Object.defineProperty(strip, 'offsetWidth', { get: () => 600 });
  Object.defineProperty(strip, 'offsetHeight', { get: () => 32 });
  strip._scroll = 0;
  strip.clientWidth = 600;
  Object.defineProperty(strip, 'scrollWidth', { get: () => Math.max(600, contentRight() + 3) });
  Object.defineProperty(strip, 'scrollLeft', {
    get: () => strip._scroll,
    set: (v) => { strip._scroll = Math.max(0, Math.min(strip.scrollWidth - 600, Number(v) || 0)); },
  });
  titlebar.appendChild(strip);
  doc.byId.titlebar = titlebar; doc.byId.tabstrip = strip;

  const chips = [];
  function chipEls() { return strip.children.filter((c) => c.classList.contains('tab') && !c.hidden); }
  // a chip's layout box in viewport px (no transform), from its place in the row and the strip's scroll
  function layout(chip) {
    let x = 3;
    for (const c of chipEls()) {
      if (c === chip) return R(SR.left + x - strip._scroll, SR.top + 3, c.w, 26);
      x += c.w + 2;
    }
    return R(0, 0, 0, 0);
  }
  function contentRight() { let x = 3; const cs = chipEls(); cs.forEach((c, i) => { x += c.w + (i ? 2 : 0); }); return x; }
  // the chip's transform as getComputedStyle reports it
  function computed(chip) {
    if (chip.anim) return chip.anim;
    const t = String(chip.style.transform || '');
    if (!t) return 'none';
    const m = parseTransform(t);
    return 'matrix(' + m.sx + ', 0, 0, ' + m.sy + ', ' + m.tx + ', ' + m.ty + ')';
  }
  function chipDraw(chip, r) {
    const L = layout(chip);
    const m = parseTransform(computed(chip) === 'none' ? '' : computed(chip));
    const cx = L.left + L.width / 2, cy = L.top + L.height / 2;
    // chip.glide { x, y }: a `translate` under way (app.js stripGlide, .tab.is-born), drawn on top of the transform
    const gx = chip.glide ? chip.glide.x : 0, gy = chip.glide ? chip.glide.y : 0;
    return R(cx + m.sx * (r.left - cx) + m.tx + gx, cy + m.sy * (r.top - cy) + m.ty + gy, m.sx * r.width, m.sy * r.height);
  }
  const n = o.chips == null ? 5 : o.chips;
  for (let i = 0; i < n; i++) {
    const c = new El('div');
    c.className = 'tab';
    c.w = o.widths ? o.widths[i] : (o.width || 208);
    c.anim = null;
    c.getBoundingClientRect = () => chipDraw(c, layout(c));
    Object.defineProperty(c, 'offsetWidth', { get: () => (c.hidden ? 0 : Math.round(c.w)) });
    Object.defineProperty(c, 'offsetHeight', { get: () => (c.hidden ? 0 : 26) });
    const t = new El('span');
    t.className = 'tab-title';
    t.words = 60;
    t.children.push({ text: 'Tab ' + i });   // a firstChild: the title has words
    t.chipScale = () => parseTransform(computed(c) === 'none' ? '' : computed(c)).sx;
    // the title starts after the 10 px padding, the 16 px icon and the 8 px gap and ends before the close button
    t.drawnTitle = () => { const L = layout(c); return chipDraw(c, R(L.left + 34, L.top + 5, c.w - 34 - 28, 16)); };
    t.getBoundingClientRect = () => t.drawnTitle();
    c.appendChild(t);
    c.title = t;
    strip.appendChild(c);
    chips.push(c);
  }
  if (o.active != null) chips[o.active].classList.add('active');

  function beginPlacement() {
    closePlacement();
    open = { before: snap(kit.ind), ulBefore: snap(kit.ul), start: null, ulStart: null, end: null, ulEnd: null };
  }
  function recordStart() { if (open && !open.start) { open.start = snap(kit.ind); open.ulStart = snap(kit.ul); } }
  function closePlacement() {
    if (!open) return;
    open.end = snap(kit.ind); open.ulEnd = snap(kit.ul);
    kit.placements.push(open);
    open = null;
  }
  function snap(el) { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right, b: r.bottom }; }

  const win = {
    innerWidth: 1280,
    matchMedia: () => ({ matches: !!o.reduce }),
    requestAnimationFrame: (fn) => { raf.push(fn); return raf.length; },
    getComputedStyle: (el) => ({ transform: el.classList && el.classList.contains('tab') ? computed(el) : (el.style.transform || 'none'),
      translate: el.glide ? el.glide.x + 'px ' + el.glide.y + 'px' : 'none', columnGap: '0', paddingLeft: '0' }),
    addEventListener() {},
  };
  strip.addEventListener = (t, fn) => { if (t === 'scroll') kit.scrollListeners.push(fn); };
  // each observer keeps what it observes, so kit.mutateAttr() can deliver an attribute change only to the observers
  // a real browser would tell (kit.mutate() still calls every one)
  class MO { constructor(fn) { this.fn = fn; this.on = []; observers.push(this); } observe(target, opts) { this.on.push({ target, opts: opts || {} }); } disconnect() { this.on = []; } }
  class RO { constructor(fn) { this.fn = fn; } observe() {} disconnect() {} }
  const ctx = { window: win, document: doc, self: win, MutationObserver: MO, ResizeObserver: RO, console };
  vm.createContext(ctx);
  vm.runInContext(src, ctx, { filename: 'islands.js' });

  const find = (cls) => {
    const walk = (e) => { if (e.classList && e.classList.contains(cls)) return e; for (const c of e.children || []) { if (c instanceof El) { const f = walk(c); if (f) return f; } } return null; };
    return walk(titlebar);
  };
  kit.ind = find('tab-ind');
  kit.ul = find('tab-ul');
  kit.titlebar = titlebar;
  kit.strip = strip;
  kit.body = doc.body;
  kit.chips = chips;
  kit.layer = find;
  kit.pendingFrames = () => raf.length;
  kit.frame = (count) => {
    for (let k = 0; k < (count || 1); k++) {
      const now = raf.splice(0);
      for (const fn of now) fn(16 * ++kit.frames);
      closePlacement();
    }
  };
  kit.mutate = () => { for (const ob of observers) ob.fn([]); };
  // an attribute `name` of `el` changed: only the observers watching it (el itself, or an ancestor with subtree)
  // with attributes on and `name` in their filter (or no filter) hear of it. -> how many did.
  kit.mutateAttr = (el, name) => {
    let told = 0;
    const isUnder = (anc, e) => { for (let p = e; p; p = p.parentNode) if (p === anc) return true; return false; };
    for (const ob of observers) {
      const hit = ob.on.some(({ target, opts }) => (target === el || (opts.subtree && isUnder(target, el)))
        && (opts.attributes || opts.attributeFilter) && (!opts.attributeFilter || opts.attributeFilter.includes(name)));
      if (hit) { told++; ob.fn([{ type: 'attributes', target: el, attributeName: name }]); }
    }
    return told;
  };
  kit.activate = (chip) => { for (const c of chips) c.classList.remove('active'); chip.classList.add('active'); };
  kit.moveTo = (chip, index) => { const rest = chipEls().filter((c) => c !== chip); strip.insertBefore(chip, rest[index] || null); };
  kit.scrollTo = (v) => { strip.scrollLeft = v; for (const fn of kit.scrollListeners) fn({}); };
  kit.drawn = (el) => snap(el);
  kit.chipBox = (chip) => snap(chip);
  kit.stripBox = () => ({ x: SR.left, y: SR.top, w: SR.width, h: SR.height, r: SR.right, b: SR.bottom });
  kit.last = () => kit.placements[kit.placements.length - 1] || null;
  kit.ctx = ctx;
  return kit;
}

// close enough: two drawn boxes within tol px on left and width (and top / height when asked)
function near(a, b, tol, withY) {
  const t = tol == null ? 0.5 : tol;
  if (!a || !b) return false;
  if (Math.abs(a.x - b.x) > t || Math.abs(a.w - b.w) > t) return false;
  if (withY && (Math.abs(a.y - b.y) > t || Math.abs(a.h - b.h) > t)) return false;
  return true;
}
const fmt = (b) => (b ? { x: +b.x.toFixed(1), w: +b.w.toFixed(1), y: +b.y.toFixed(1), h: +b.h.toFixed(1) } : b);

module.exports = { makeRow, near, fmt, parseTransform };
