// tests/watch-attached-test.js -- the chrome learns a Lumen player's guest id from main at attach (fix B, part A).
// No Electron, no network: watch-player.js's own onAttached / onSheet / slotOf, run on their own with a fake layer.
//
// Main guards a marked player at did-attach (tests/watch-preadopt-test.js), so its page sheets (a link or a redirect
// to another site) can open before the page's first dom-ready. The chrome knew a slot's guest id only from that
// dom-ready, and onSheet drops a sheet whose opener no slot knows: a redirect stopped while the page was still
// parsing showed nothing (the cloud e2e, 2026-12-04: that page never reached dom-ready). Main now sends
// watch-player:attached { wcId, url } when it claims a guest; the chrome sets the id on the ONE loading slot whose
// <webview> was given that address. More than one, or none: nothing is set, and main is told (it logs one line).
// A slot that already has an id is never given another; an id some slot already has is ignored.
// One summary line: "watch-attached: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0, fail = 0;
function check(cond, label, detail) {
  if (cond) pass++; else fail++;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (detail !== undefined && !cond ? '  ' + JSON.stringify(detail).slice(0, 300) : ''));
}
const ROOT = path.join(__dirname, '..');
const SRC = process.env.WATCH_ATTACHED_SRC || path.join(ROOT, 'watch-player.js');
const wpSrc = fs.readFileSync(SRC, 'utf8');

function sliceFn(src, head) {
  const at = src.indexOf(head);
  if (at === -1) return '';
  for (let i = src.indexOf('{', at), depth = 0; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  return '';
}
const parts = {
  onAttached: sliceFn(wpSrc, 'function onAttached(m) {'),
  onSheet: sliceFn(wpSrc, 'function onSheet(m) {'),
  slotOf: sliceFn(wpSrc, 'function slotOf(wcId) {'),
};
check(parts.onAttached.length > 0, 'watch-player.js has onAttached(m) (main\'s guest id at attach)');
check(parts.onSheet.length > 0 && parts.slotOf.length > 0, 'watch-player.js has onSheet and slotOf');
check(/api\.on\('attached', onAttached\)/.test(wpSrc), 'the layer listens for main\'s "attached"');
const preload = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
check(/watch-player:\(([a-z-]+\|)*attached(\|[a-z-]+)*\)/.test(preload), 'preload lets watch-player:attached through to the chrome');
check(/attachedMiss: \(wcId, matches\) => ipcRenderer\.invoke\('watch-player:attached-miss'/.test(preload), 'preload offers attachedMiss(wcId, matches) to tell main');

/** A fresh layer with these slots; returns the context's L, the misses told to main, and the run functions. */
function layer(slots) {
  const misses = [];
  const sheetEl = { hidden: true, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, querySelector: () => ({ textContent: '' }) };
  const L = { open: true, slots, sheet: null, sheetEl, sheetCloseBtn: { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; }, title: '' } };
  const ctx = vm.createContext({
    L, URL, String, Number,
    api: { attachedMiss: (wcId, matches) => { misses.push({ wcId, matches }); return Promise.resolve(); } },
    placeSheet() {},
  });
  const src = [parts.slotOf, parts.onSheet, parts.onAttached].filter(Boolean).join('\n');
  try { vm.runInContext(src, ctx, { filename: 'watch-player.js parts' }); } catch (e) { check(false, 'the parts run on their own', String(e && e.message)); }
  return { L, misses, ctx };
}
const slot = (url, wcId) => ({ service: 'youtube', url, attachUrl: url, wcId: wcId === undefined ? null : wcId, view: {} });
const has = (ctx, fn) => typeof ctx[fn] === 'function';
const AWAY = 'http://127.0.0.1:5000/__first/away';

// 0. Why: before main's id, a sheet from that player is dropped (the control the fix leaves as it is)
{
  const { L, ctx } = layer([slot(AWAY)]);
  if (has(ctx, 'onSheet')) ctx.onSheet({ id: 1, opener: 31, kind: 'page', host: '127.0.0.1:5001', fresh: true });
  check(L.sheet === null && L.sheetEl.hidden === true, 'control: a sheet whose opener no slot knows is still not shown (onSheet unchanged)', L.sheet);
}
// 1. A player that never reaches dom-ready: main's id at attach lets its page sheet open
{
  const { L, misses, ctx } = layer([slot(AWAY), slot('http://127.0.0.1:5000/__p/other', 12)]);
  if (has(ctx, 'onAttached')) ctx.onAttached({ wcId: 31, url: AWAY });
  check(L.slots[0].wcId === 31 && L.slots[1].wcId === 12 && misses.length === 0, 'main\'s id at attach is set on the one loading slot with that address, nothing else', L.slots.map((s) => s.wcId));
  if (has(ctx, 'onSheet')) ctx.onSheet({ id: 2, opener: 31, kind: 'page', host: '127.0.0.1:5001', fresh: true });
  check(!!L.sheet && L.sheet.kind === 'page' && L.sheetEl.hidden === false, 'a page sheet from a player that has not reached dom-ready opens in the layer', L.sheet);
}
// 2. The address is compared as a URL (what main normalised), not as raw text
{
  const { L, ctx } = layer([slot('https://www.youtube.com')]);
  if (has(ctx, 'onAttached')) ctx.onAttached({ wcId: 40, url: 'https://www.youtube.com/' });
  check(L.slots[0].wcId === 40, 'the address is compared as a URL (no trailing-slash miss)', L.slots[0].wcId);
}
// 3. No guessing: two loading slots with that address, or none
{
  const { L, misses, ctx } = layer([slot(AWAY), slot(AWAY)]);
  if (has(ctx, 'onAttached')) ctx.onAttached({ wcId: 33, url: AWAY });
  check(L.slots.every((s) => s.wcId === null) && misses.length === 1 && misses[0].wcId === 33 && misses[0].matches === 2,
    'two loading slots with that address: neither gets the id, main is told (2)', { ids: L.slots.map((s) => s.wcId), misses });
}
{
  const { L, misses, ctx } = layer([slot('http://127.0.0.1:5000/__p/x')]);
  if (has(ctx, 'onAttached')) ctx.onAttached({ wcId: 34, url: AWAY });
  check(L.slots[0].wcId === null && misses.length === 1 && misses[0].matches === 0, 'no loading slot with that address: nothing set, main is told (0)', { id: L.slots[0].wcId, misses });
}
// 4. Never trusted over an id a slot already has, never a second slot for one id
{
  const { L, misses, ctx } = layer([slot(AWAY, 7)]);
  if (has(ctx, 'onAttached')) ctx.onAttached({ wcId: 35, url: AWAY });
  check(L.slots[0].wcId === 7 && misses.length === 1 && misses[0].matches === 0, 'a slot that already has an id keeps it (only loading slots count)', { id: L.slots[0].wcId, misses });
}
{
  const { L, misses, ctx } = layer([slot(AWAY, 36), slot(AWAY)]);
  if (has(ctx, 'onAttached')) ctx.onAttached({ wcId: 36, url: AWAY });
  check(L.slots[1].wcId === null && misses.length === 0, 'an id some slot already has is ignored (no second slot for it)', { ids: L.slots.map((s) => s.wcId), misses });
}
// 5. Bad messages change nothing
{
  const { L, misses, ctx } = layer([slot(AWAY)]);
  if (has(ctx, 'onAttached')) { ctx.onAttached(null); ctx.onAttached({ wcId: '31', url: AWAY }); ctx.onAttached({ wcId: 31 }); }
  check(L.slots[0].wcId === null && misses.length === 0, 'a message without a numeric id and an address changes nothing', { id: L.slots[0].wcId, misses });
}
// 6. A closed layer has no slots to give an id to
{
  const { L, misses, ctx } = layer([slot(AWAY)]);
  L.open = false;
  if (has(ctx, 'onAttached')) ctx.onAttached({ wcId: 31, url: AWAY });
  check(L.slots[0].wcId === null && misses.length === 0, 'a closed layer takes no id', { id: L.slots[0].wcId, misses });
}

console.log('watch-attached: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
