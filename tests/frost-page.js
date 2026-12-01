// tests/frost-page.js - a small stand-in page for frost.js's DOM half, so the islands' glass runs in plain node
// (no Electron, no browser): the chrome (index.html: a .bg-photo picture it blurs itself) or the Home guest
// (newtab.html: the chrome pushes the copies in through window.__applyFrost). The page loads the same three
// scripts the real pages do, in their order: looksync/wash.browser.js, brightcheck.js, frost.js.
//   Canvas reads answer a picture the test gives as picture(fx, fy) -> [r, g, b] (fx, fy 0..1 across the
//   bitmap), so frost.js's blurred copies are that picture; requestAnimationFrame only queues, flush() runs
//   the queue; MutationObserver is told about attribute changes made through the stand-in elements.
// Used by tests/separation-islands-test.js and tests/separation-off-test.js.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SCRIPTS = ['looksync/wash.browser.js', 'brightcheck.js', 'frost.js'];

function makeStyle() {
  const m = new Map();
  return {
    setProperty(k, v) { m.set(k, String(v)); },
    getPropertyValue(k) { return m.has(k) ? m.get(k) : ''; },
    removeProperty(k) { m.delete(k); },
    backgroundImage: '',
    writes: 0,
    _m: m,
  };
}

/**
 * opts: { chrome: true | false, theme: 'dark' | 'light', checkOff: bool, dim: number,
 *         picture(fx, fy) -> [r, g, b], panels: [{ name, id, cls: [...], rect: { left, top, width, height } }],
 *         view: { width, height }, console: { log, warn, error } (default: silent) }
 */
function makePage(opts) {
  const view = opts.view || { width: 1024, height: 512 };
  const observers = [];
  const rafs = [];
  let rafCalls = 0;
  const winListeners = {}, docListeners = {};

  function notify(target, name) {
    for (const o of observers) {
      for (const w of o.watch) {
        if (w.target !== target || !w.opts.attributes) continue;
        if (w.opts.attributeFilter && w.opts.attributeFilter.indexOf(name) < 0) continue;
        o.cb([{ type: 'attributes', target, attributeName: name }], o);
      }
    }
  }

  function el(tag, init) {
    const attrs = {};
    const classes = new Set((init && init.cls) || []);
    const rect = (init && init.rect) || { left: 0, top: 0, width: 0, height: 0 };
    const node = {
      tagName: String(tag).toUpperCase(), id: (init && init.id) || '', name: (init && init.name) || '',
      style: makeStyle(),
      get offsetWidth() { return rect.width; },
      get offsetHeight() { return rect.height; },
      getBoundingClientRect() { return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top }; },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
      setAttribute(k, v) { const was = attrs[k]; attrs[k] = String(v); if (was !== attrs[k]) notify(node, k); },
      removeAttribute(k) { if (Object.prototype.hasOwnProperty.call(attrs, k)) { delete attrs[k]; notify(node, k); } },
      classList: {
        add(...c) { c.forEach((x) => classes.add(x)); },
        remove(...c) { c.forEach((x) => classes.delete(x)); },
        contains(c) { return classes.has(c); },
        toggle(c, force) { const on = force === undefined ? !classes.has(c) : !!force; if (on) classes.add(c); else classes.delete(c); return on; },
      },
      _classes: classes,
    };
    return node;
  }

  const docEl = el('html');
  if (opts.theme === 'light') docEl.setAttribute('data-theme', 'light');
  if (opts.checkOff) docEl.setAttribute('data-check-off', '');
  docEl.style.setProperty('--chrome-glass-a', String(opts.dim == null ? 0.2 : opts.dim));
  const body = el('body');
  const photo = opts.chrome ? el('div', { cls: ['bg-photo'], rect: { left: 0, top: 0, width: view.width, height: view.height } }) : null;
  if (photo) photo.style.backgroundImage = 'url("picture.jpg")';
  const panels = (opts.panels || []).map((p) => el('div', p));

  function matches(n, sel) {
    return sel.split(',').some((one) => {
      const cls = one.trim().split('.').filter(Boolean);
      return cls.length > 0 && cls.every((c) => n._classes.has(c));
    });
  }

  function bitmap(w, h) {
    const px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const c = opts.picture((x + 0.5) / w, (y + 0.5) / h), k = (y * w + x) * 4;
      px[k] = c[0]; px[k + 1] = c[1]; px[k + 2] = c[2]; px[k + 3] = 255;
    }
    return px;
  }

  function canvas() {
    const c = { width: 0, height: 0 };
    c.getContext = () => ({
      fillStyle: '', filter: 'none',
      fillRect() {}, drawImage() {},
      getImageData(x, y, w, h) { return { data: bitmap(w, h) }; },
    });
    c.toDataURL = () => 'data:image/jpeg;base64,QUFBQQ==';
    c.toBlob = (cb) => { Promise.resolve().then(() => cb({ size: 1 })); };
    return c;
  }

  const doc = {
    documentElement: docEl,
    body,
    querySelector(sel) {
      if (sel === '.backdrop > .bg-photo') return photo;
      return null;
    },
    querySelectorAll(sel) { return panels.filter((n) => matches(n, sel)); },
    createElement(tag) { return tag === 'canvas' ? canvas() : el(tag); },
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    dispatchEvent(ev) { (docListeners[ev.type] || []).forEach((fn) => fn(ev)); return true; },
  };

  class Img {
    constructor() { this.naturalWidth = 0; this.naturalHeight = 0; this._src = ''; }
    set src(v) { this._src = v; this.naturalWidth = view.width; this.naturalHeight = view.height; }
    get src() { return this._src; }
    decode() { return Promise.resolve(); }
  }
  class MO {
    constructor(cb) { this.cb = cb; this.watch = []; observers.push(this); }
    observe(target, o) { this.watch.push({ target, opts: o || {} }); }
    disconnect() { this.watch = []; }
  }
  class RO { constructor(cb) { this.cb = cb; } observe() {} unobserve() {} disconnect() {} }

  let blobs = 0;
  const ctx = {
    console: opts.console || { log() {}, warn() {}, error() {} },
    Math, JSON, Number, Array, Object, String, isFinite, parseFloat, Promise, Uint8ClampedArray, WeakSet, Error,
    document: doc,
    Image: Img,
    MutationObserver: MO,
    ResizeObserver: RO,
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
    URL: { createObjectURL() { blobs++; return 'blob:copy-' + blobs; }, revokeObjectURL() {} },
    getComputedStyle(n) { return { getPropertyValue: (k) => n.style.getPropertyValue(k) }; },
    requestAnimationFrame(cb) { rafCalls++; rafs.push(cb); return rafCalls; },
    innerWidth: view.width, innerHeight: view.height,
    addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
  };
  ctx.window = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  for (const f of SCRIPTS) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });

  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  const flush = () => { let n = 0; while (rafs.length) { rafs.shift()(); n++; } return n; };

  return {
    ctx, doc, docEl, panels, photo,
    Frost: ctx.Frost, BrightCheck: ctx.BrightCheck, LookWash: ctx.LookWash,
    settle, flush,
    pendingFrames: () => rafs.length,
    rafCalls: () => rafCalls,
    fireWindow(type) { (winListeners[type] || []).forEach((fn) => fn({ type })); },
    fireDoc(type) { doc.dispatchEvent({ type }); },
    /** The lum frost.js holds for a copy: the picture at the size it reads it. */
    lum(w, h) { return { w, h, px: bitmap(w, h) }; },
    sep(n) { return { film: n.style.getPropertyValue('--film'), sep: n.style.getPropertyValue('--sep'), rgb: n.style.getPropertyValue('--sep-rgb') }; },
  };
}

/** The islands each page has, as islands.js (chrome) and newtab.js frostHome (Home) mark them. */
const CHROME_ISLANDS = [
  { name: 'tabs plate', cls: ['isl-plate', 'frost', 'island'], rect: { left: 8, top: 4, width: 620, height: 36 } },
  { name: 'nav plate', cls: ['isl-plate', 'frost', 'island'], rect: { left: 8, top: 48, width: 110, height: 40 } },
  { name: 'tools plate', cls: ['isl-plate', 'frost', 'island'], rect: { left: 880, top: 48, width: 136, height: 40 } },
  { name: 'workspace pill', id: 'workspace-pill', cls: ['frost', 'island'], rect: { left: 640, top: 6, width: 120, height: 32 } },
  { name: 'address bar', id: 'omnibox', cls: ['frost', 'island'], rect: { left: 130, top: 48, width: 740, height: 40 } },
  { name: 'new-tab button', id: 'newtab', cls: ['frost', 'island'], rect: { left: 770, top: 6, width: 32, height: 32 } },
  { name: 'tab search', id: 'tabsearch-btn', cls: ['frost', 'island'], rect: { left: 810, top: 6, width: 32, height: 32 } },
];
const HOME_ISLANDS = [
  { name: 'a card', cls: ['module', 'frost'], rect: { left: 40, top: 120, width: 300, height: 180 } },
  { name: 'another card', cls: ['module', 'frost'], rect: { left: 700, top: 120, width: 300, height: 180 } },
  { name: 'the search box', id: 'search', cls: ['search', 'frost'], rect: { left: 262, top: 40, width: 500, height: 48 } },
  { name: 'the System card', id: 'stats', cls: ['stats', 'frost'], rect: { left: 360, top: 320, width: 300, height: 160 } },
  { name: 'a shortcut chip', cls: ['chip'], rect: { left: 300, top: 100, width: 120, height: 36 } },
  { name: 'a Saved tile', cls: ['rtile'], rect: { left: 440, top: 100, width: 160, height: 90 } },
  { name: 'the lone Apps card', cls: ['dock', 'is-alone'], rect: { left: 40, top: 320, width: 260, height: 120 } },
  { name: 'the Edit pencil', cls: ['home-edit-btn'], rect: { left: 980, top: 470, width: 32, height: 32 } },
];
const HOME_WATCHED = ['.chip', '.rtile', '.dock.is-alone', '.home-edit-btn'];

/** A picture with dark, mid and bright areas, so the islands get film, a lift or a shade, or nothing. */
function mixedPicture(fx, fy) {
  if (fx < 0.33) return [10 + Math.round(fy * 12), 14 + Math.round(fy * 14), 18 + Math.round(fy * 16)];   // near black
  if (fx < 0.66) return [40 + Math.round(fx * 60), 60 + Math.round(fx * 60), 70 + Math.round(fx * 60)];  // dark to mid
  if (fy < 0.3) return [255, 255, 255];                                                                   // white cloud
  return [200 + Math.round(fy * 55), 215 + Math.round(fy * 40), 225 + Math.round(fy * 30)];            // pale sky
}

module.exports = { makePage, CHROME_ISLANDS, HOME_ISLANDS, HOME_WATCHED, mixedPicture };
