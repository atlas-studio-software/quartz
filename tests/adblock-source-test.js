'use strict';

/*
 * tests/adblock-source-test.js -- the ad blocker judges a request against the page it really
 * belongs to, not against the referrer the page chose to send.
 *
 * Ghostery's Electron adapter takes the request's source from details.referrer. A page with
 * `Referrer-Policy: no-referrer` sends none, so the allowlist rule `@@*$domain=<host>` (main.js
 * allowRulesFor) never matched it and an allowlisted site was still blocked. adblock-hooks.js now
 * hands the engine the top-level page of the requesting frame (or the URL itself for a page load).
 *
 * Pure node, no Electron: a fake session dispatches Electron-shaped details (with `frame` /
 * `webContents` stand-ins) to the hooks, which call a REAL Ghostery engine (ElectronBlocker.parse)
 * with the allowlist rules exactly as main.js builds them.
 *
 * One summary line: "adblock-source: N passed, M failed".
 */

const { ElectronBlocker } = require('@ghostery/adblocker-electron');
// ADBLOCK_HOOKS_SRC=<path> runs the same checks against another copy of adblock-hooks.js (the fail-first run).
const H = require(process.env.ADBLOCK_HOOKS_SRC || '../adblock-hooks');

let pass = 0;
let fail = 0;
function check(ok, name, extra) {
  if (ok) { pass++; return; }
  fail++;
  console.log('FAIL ' + name + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra).slice(0, 400)));
}

// main.js allowRulesFor(host), copied: the two exception rules per allowlisted host.
const allowRulesFor = (host) => [`@@*$domain=${host}`, `@@||${host}^$elemhide`];

const LISTS = [
  '||ads.example^',
  '||tp.example^$third-party',
  '||only-on.example^$domain=news.example',
].concat(allowRulesFor('allowed.example'), allowRulesFor('127.0.0.1')).join('\n');

const engine = ElectronBlocker.parse(LISTS);

/* ---- a fake session: one handler per event, as Electron keeps ---- */
const reg = { request: null, headers: null };
const session = {
  webRequest: {
    onBeforeRequest: (filter, fn) => { reg.request = filter === null ? null : fn; },
    onHeadersReceived: (filter, fn) => { reg.headers = filter === null ? null : fn; },
  },
  registerPreloadScript: () => 'p1',
  unregisterPreloadScript: () => {},
};
const ipcMain = { handle: () => {}, removeHandler: () => {}, on: () => {}, removeListener: () => {}, removeAllListeners: () => {} };
const hooks = H.createAdblockHooks({ ipcMain, preloadPath: 'x', getBlocker: () => engine });
hooks.enable(session);

let nextId = 1;
function frameAt(topUrl, ownUrl) {
  const top = { url: topUrl };
  top.top = top;
  return ownUrl === undefined ? top : { url: ownUrl, top };
}
function req(o) {
  const details = Object.assign({ id: nextId++, method: 'GET', resourceType: 'script', referrer: '', webContentsId: 7 }, o);
  let answer;
  reg.request(details, (r) => { answer = r; });
  return { answer, details };
}
const blocked = (r) => !!(r && (r.cancel || r.redirectURL));
const wc = (u) => ({ getURL: () => u });

/* ---- 1. the reported case: a no-referrer page on an allowlisted host ---- */
{
  const r = req({ url: 'https://ads.example/ad.js', referrer: '', frame: frameAt('https://allowed.example/article') });
  check(!blocked(r.answer), 'no-referrer page on an allowlisted host: its ad request is let through (0 blocks)', r.answer);
}
{
  let blocks = 0;
  for (const u of ['https://ads.example/a.js', 'https://ads.example/b.gif', 'https://tp.example/px']) {
    const r = req({ url: u, resourceType: u.endsWith('.gif') ? 'image' : 'script', referrer: '', frame: frameAt('https://allowed.example/') });
    if (blocked(r.answer)) blocks++;
  }
  check(blocks === 0, 'no-referrer allowlisted page: 0 of 3 ad/tracker requests blocked', blocks);
}

/* ---- 2. the blocker still blocks where it should ---- */
{
  const r = req({ url: 'https://ads.example/ad.js', referrer: '', frame: frameAt('https://plain.example/') });
  check(blocked(r.answer), 'no-referrer page NOT allowlisted: a third-party ad is still blocked', r.answer);
}
{
  const r = req({ url: 'https://tp.example/px', resourceType: 'image', referrer: '', frame: frameAt('https://plain.example/') });
  check(blocked(r.answer), 'no-referrer page NOT allowlisted: a $third-party rule now sees the page and blocks', r.answer);
}
{
  const r = req({ url: 'https://only-on.example/x.js', referrer: '', frame: frameAt('https://news.example/story') });
  check(blocked(r.answer), 'a $domain= rule judges the real page on a no-referrer page', r.answer);
  const r2 = req({ url: 'https://only-on.example/x.js', referrer: '', frame: frameAt('https://elsewhere.example/') });
  check(!blocked(r2.answer), 'the same $domain= rule leaves other pages alone', r2.answer);
}
{
  const r = req({ url: 'https://ads.example/ad.js', referrer: 'https://allowed.example/', frame: frameAt('https://allowed.example/a') });
  check(!blocked(r.answer), 'control: an origin-only referrer on the allowlisted host is let through', r.answer);
}

/* ---- 3. frames: an ad inside an iframe is judged against the tab's site ---- */
{
  const r = req({ url: 'https://ads.example/in-frame.js', referrer: '', frame: frameAt('https://allowed.example/', 'https://widget.example/embed') });
  check(!blocked(r.answer), 'an iframe on an allowlisted page: the frame\'s requests follow the top page\'s allowlist', r.answer);
  const r2 = req({ url: 'https://ads.example/in-frame.js', referrer: 'https://widget.example/embed', frame: frameAt('https://plain.example/', 'https://widget.example/embed') });
  check(blocked(r2.answer), 'an iframe on a page that is not allowlisted: still blocked', r2.answer);
}
{
  const r = req({ url: 'https://ads.example/frame.html', resourceType: 'subFrame', referrer: '', frame: frameAt('https://allowed.example/') });
  check(!blocked(r.answer), 'a subframe load on a no-referrer allowlisted page is let through', r.answer);
}

/* ---- 4. workers and beacons ---- */
{
  const r = req({ url: 'https://ads.example/w.js', resourceType: 'other', referrer: '', frame: null, webContents: wc('https://allowed.example/app') });
  check(!blocked(r.answer), 'a worker request with no frame and no referrer: the tab\'s page decides (allowlisted)', r.answer);
}
{
  const r = req({ url: 'https://ads.example/beacon', resourceType: 'ping', referrer: 'https://allowed.example/leaving', frame: null, webContents: wc('https://plain.example/next') });
  check(!blocked(r.answer), 'a beacon sent at unload: the page that sent it (its referrer) decides, not the next page', r.answer);
}
{
  const r = req({ url: 'https://ads.example/beacon', resourceType: 'ping', referrer: '', frame: frameAt('https://allowed.example/') });
  check(!blocked(r.answer), 'a no-referrer beacon from a live frame on an allowlisted page is let through', r.answer);
}

/* ---- 5. pageOf itself ---- */
const P = typeof H.pageOf === 'function' ? H.pageOf : null;
check(!!P, 'adblock-hooks exports pageOf');
if (P) {
  check(P({ resourceType: 'mainFrame', url: 'https://allowed.example/new', referrer: 'https://old.example/', frame: frameAt('https://old.example/') }) === 'https://allowed.example/new',
    'a page load: the page is the URL being loaded (not the old document)');
  check(P({ resourceType: 'image', url: 'https://x.example/i', referrer: '', frame: frameAt('about:blank'), webContents: wc('https://allowed.example/') }) === 'https://allowed.example/',
    'an about:blank top falls through to the tab\'s URL');
  const thrower = {}; Object.defineProperty(thrower, 'frame', { get() { throw new Error('Render frame was disposed'); } });
  Object.assign(thrower, { resourceType: 'script', url: 'https://x.example/s', referrer: 'https://ref.example/' });
  let got;
  try { got = P(thrower); } catch (e) { got = 'THREW ' + e.message; }
  check(got === 'https://ref.example/', 'a frame that throws on read: falls back to the referrer, no throw', got);
  const badTop = { url: 'https://child.example/' }; Object.defineProperty(badTop, 'top', { get() { throw new Error('gone'); } });
  check(P({ resourceType: 'script', url: 'https://x.example/s', referrer: '', frame: badTop }) === 'https://child.example/',
    'a frame whose top throws: its own URL is used');
  check(P({ resourceType: 'script', url: 'https://x.example/s', referrer: 'blob:https://allowed.example/1', webContents: wc('https://allowed.example/') }) === 'https://allowed.example/',
    'a blob: referrer names no site: the tab\'s URL is used');
  check(P({ resourceType: 'script', url: 'https://x.example/s', referrer: '' }) === '', 'nothing known: the empty referrer stays');
  check(P({ resourceType: 'script', url: 'https://x.example/s', referrer: '', webContents: { getURL() { throw new Error('destroyed'); } } }) === '',
    'a destroyed webContents: no throw, nothing invented');
}
if (typeof H.withPage === 'function') {
  const d = { resourceType: 'script', url: 'https://x.example/s', referrer: 'https://allowed.example/', frame: frameAt('https://allowed.example/') };
  check(H.withPage(d) === d, 'withPage: the same object when the referrer already names the page (no copy)');
  const d2 = { resourceType: 'script', url: 'https://x.example/s', referrer: '', frame: frameAt('https://allowed.example/') };
  const w = H.withPage(d2);
  check(w !== d2 && w.referrer === 'https://allowed.example/' && d2.referrer === '', 'withPage: a copy with the page as referrer; Electron\'s object untouched', { w: w.referrer, d2: d2.referrer });
} else {
  check(false, 'adblock-hooks exports withPage');
}

/* ---- 6. the response hook hands the engine the page too ---- */
// Ghostery 2.18 applies $csp to top pages only (adblock-hooks-harness.js), so what is checked here is the
// page the engine is given, on a spy engine: a frame's response carries its top page, a page load its own URL.
{
  const seen = [];
  const spy = { onHeadersReceived: (details, cb) => { seen.push(details.referrer); cb({}); } };
  const reg2 = { headers: null };
  const s2 = { webRequest: { onBeforeRequest: () => {}, onHeadersReceived: (f, fn) => { reg2.headers = fn; } }, registerPreloadScript: () => 'p', unregisterPreloadScript: () => {} };
  const h2 = H.createAdblockHooks({ ipcMain, preloadPath: 'x', getBlocker: () => spy });
  h2.enable(s2);
  const original = { id: 9001, url: 'https://frames.example/embed', resourceType: 'subFrame', referrer: '', frame: frameAt('https://allowed.example/'), responseHeaders: {} };
  reg2.headers(original, () => {});
  reg2.headers({ id: 9002, url: 'https://allowed.example/next', resourceType: 'mainFrame', referrer: '', frame: frameAt('https://old.example/'), responseHeaders: {} }, () => {});
  check(seen[0] === 'https://allowed.example/', 'the response hook: a no-referrer subframe is judged against its top page', seen[0]);
  check(seen[1] === 'https://allowed.example/next', 'the response hook: a page load is judged against its own URL', seen[1]);
  check(original.referrer === '', 'the response hook: Electron\'s details object is left as it was', original.referrer);
  h2.disable();
}

/* ---- 7. an IP host (what the e2e's local server is) allowlists the same way ---- */
{
  const r = req({ url: 'https://ads.example/ip.js', referrer: '', frame: frameAt('http://127.0.0.1:5555/page.html') });
  check(!blocked(r.answer), 'an allowlisted IP host (127.0.0.1) with no referrer is let through', r.answer);
}

hooks.disable();
console.log(`adblock-source: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
