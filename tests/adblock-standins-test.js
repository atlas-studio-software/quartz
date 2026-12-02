'use strict';

/*
 * tests/adblock-standins-test.js -- a $redirect stand-in reaches the page as a script it can run.
 *
 * Ghostery's Electron adapter answers a $redirect match with { redirectURL: 'data:...' }, and
 * Chromium refuses a redirect from a page's request to a data: URL, so the stand-in never ran and
 * the page's ga() / gtag() / dataLayer.push() threw as if the script were simply blocked.
 * adblock-hooks.js now hands that answer to adblock-standins.js, which redirects to its own
 * privileged scheme and serves the very same body from memory.
 *
 * Pure node, no Electron: a fake session dispatches Electron-shaped details to the hooks, which
 * call a REAL Ghostery engine (ElectronBlocker.parse + updateResources) holding test resources.
 * The served body is then run in a vm with a page-like global, and the page's own calls must not
 * throw. Whether Chromium follows the redirect to the scheme is adblock-standin-e2e.js's job.
 *
 * One summary line: "adblock-standins: N passed, M failed".
 */

const vm = require('vm');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');
// ADBLOCK_HOOKS_SRC=<path> runs the same checks against another copy of adblock-hooks.js (the fail-first run).
const H = require(process.env.ADBLOCK_HOOKS_SRC || '../adblock-hooks');
const S = require('../adblock-standins');

let pass = 0;
let fail = 0;
function check(ok, name, extra) {
  if (ok) { pass++; return; }
  fail++;
  console.log('FAIL ' + name + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra).slice(0, 400)));
}

/* Test stand-ins shaped like the real ones: they define what pages call, and leave a marker. */
const GTM_BODY = '(function(){var w=window;w.__standin=(w.__standin||[]).concat("gtm");'
  + 'w.dataLayer=w.dataLayer||[];w.dataLayer.push=function(o){if(o&&typeof o.eventCallback==="function")o.eventCallback();return 1;};'
  + 'w.google_tag_manager={};w.gtag=w.gtag||function(){};})();';
const GA_BODY = '(function(){var w=window;w.__standin=(w.__standin||[]).concat("ga");'
  + 'var ga=function(){var a=arguments[arguments.length-1];if(a&&typeof a.hitCallback==="function")a.hitCallback();};'
  + 'ga.create=function(){return{get:function(){},set:function(){},send:function(){}}};ga.getAll=function(){return[]};'
  + 'ga.loaded=true;w.ga=ga;w.GoogleAnalyticsObject="ga";})();';
// The adapter's other shape: a content type with ";" goes in raw. '%' and '#' must survive.
const HTML_BODY = '<!doctype html><p>100% stand-in #1</p>';
const RESOURCES = JSON.stringify({
  redirects: [
    { name: 'googletagmanager_gtm.js', aliases: [], body: GTM_BODY, contentType: 'application/javascript' },
    { name: 'google-analytics_analytics.js', aliases: ['analytics.js'], body: GA_BODY, contentType: 'application/javascript' },
    { name: 'quartz-test-frame.html', aliases: [], body: HTML_BODY, contentType: 'text/html;charset=utf-8' },
  ],
  scriptlets: [],
});

const LISTS = [
  '||tags.example/gtm.js$script,redirect=googletagmanager_gtm.js',
  '||stats.example/analytics.js$script,redirect=google-analytics_analytics.js',
  '||frames.example/ad.html$subdocument,redirect=quartz-test-frame.html',
  '||ads.example^',
].join('\n');

const engine = ElectronBlocker.parse(LISTS);
engine.updateResources(RESOURCES, 'test-1');

/* ---- a fake session: one handler per event, as Electron keeps ---- */
const reg = { request: null };
const session = {
  webRequest: {
    onBeforeRequest: (filter, fn) => { reg.request = filter === null ? null : fn; },
    onHeadersReceived: () => {},
  },
  registerPreloadScript: () => 'p1',
  unregisterPreloadScript: () => {},
};
const ipcMain = { handle: () => {}, removeHandler: () => {}, on: () => {}, removeListener: () => {}, removeAllListeners: () => {} };
let engineCalls = 0;
const counted = new Proxy(engine, {
  get(t, k) {
    if (k === 'onBeforeRequest') return (d, cb) => { engineCalls++; return t.onBeforeRequest(d, cb); };
    const v = t[k];
    return typeof v === 'function' ? v.bind(t) : v;
  },
});
const standins = S.createStandins();
const hooks = H.createAdblockHooks({ ipcMain, preloadPath: 'x', getBlocker: () => counted, standins });
hooks.enable(session);

let nextId = 1;
const PAGE = 'https://news.example/story';
function ask(url, resourceType) {
  const top = { url: PAGE };
  top.top = top;
  const details = { id: nextId++, url, method: 'GET', resourceType, referrer: PAGE, frame: top, webContents: { getURL: () => PAGE } };
  let got;
  let n = 0;
  reg.request(details, (r) => { n++; got = r; });
  return { r: got, n };
}

/** Runs a served body in a page-like global and then the page's own calls; returns what happened. */
function runInPage(code, pageCalls) {
  const win = {};
  win.window = win;
  const ctx = vm.createContext(win);
  let loadError = '';
  try { vm.runInContext(code, ctx, { timeout: 1000 }); } catch (e) { loadError = String(e && e.message); }
  let callError = '';
  try { vm.runInContext(pageCalls, ctx, { timeout: 1000 }); } catch (e) { callError = String(e && e.message); }
  return { loadError, callError, win };
}

const PAGE_CALLS = 'var done = {}; '
  + 'ga("create", "UA-1-1", "auto"); ga("send", "pageview", { hitCallback: function () { done.hit = 1; } }); '
  + 'gtag("event", "x"); dataLayer.push({ event: "y", eventCallback: function () { done.cb = 1; } }); window.__done = done;';

/* ---- 1. the gtm.js and analytics.js redirects never hand Chromium a data: URL ---- */
for (const [label, url, body, type] of [
  ['gtm.js', 'https://tags.example/gtm.js?id=GTM-1', GTM_BODY, 'application/javascript'],
  ['analytics.js', 'https://stats.example/analytics.js', GA_BODY, 'application/javascript'],
]) {
  const { r, n } = ask(url, 'script');
  check(n === 1, label + ': the request is answered exactly once', n);
  const to = (r && r.redirectURL) || '';
  check(!!to, label + ': it is still redirected to a stand-in (not blocked, not let through)', r);
  check(!/^data:/i.test(to), label + ': the redirect is not a data: URL (Chromium refuses those for a page)', to.slice(0, 60));
  check(to.startsWith(S.PREFIX), label + ': the redirect goes to the stand-in scheme', to.slice(0, 60));
  const out = standins.serve(to);
  check(out.status === 200, label + ': the scheme serves it', out.status);
  check(out.contentType === type, label + ': with the resource\'s content type', out.contentType);
  check(out.bytes.toString('utf8') === body, label + ': the body is the engine\'s resource, byte for byte');
}

/* ---- 2. what the page sees: the stand-ins run, and its own calls do not throw ---- */
{
  const gtm = standins.serve(ask('https://tags.example/gtm.js', 'script').r.redirectURL);
  const ga = standins.serve(ask('https://stats.example/analytics.js', 'script').r.redirectURL);
  const page = runInPage(gtm.bytes.toString('utf8') + '\n;\n' + ga.bytes.toString('utf8'), PAGE_CALLS);
  check(!page.loadError, 'the served stand-ins run in a page', page.loadError);
  check(JSON.stringify(page.win.__standin) === '["gtm","ga"]', 'both stand-ins ran (their markers are set)', page.win.__standin);
  check(!page.callError, 'the page\'s ga() / gtag() / dataLayer.push() do not throw', page.callError);
  check(page.win.__done && page.win.__done.hit === 1 && page.win.__done.cb === 1, 'the page\'s hitCallback and eventCallback are called (no hung navigation)', page.win.__done);
  // What the page got before: the data: redirect failed, so no stand-in ran and the same calls threw.
  const before = runInPage('', PAGE_CALLS);
  check(/ga is not defined/.test(before.callError), 'control: with no stand-in loaded the same calls throw', before.callError);
}

/* ---- 3. a raw (";" content type) resource keeps its exact bytes ---- */
{
  const { r } = ask('https://frames.example/ad.html', 'subFrame');
  const to = (r && r.redirectURL) || '';
  check(to.startsWith(S.PREFIX), 'a frame redirect also goes to the stand-in scheme', to.slice(0, 60));
  const out = standins.serve(to);
  check(out.bytes.toString('utf8') === HTML_BODY && out.contentType === 'text/html;charset=utf-8', 'a raw-shaped resource is served verbatim, % and # included', { body: out.bytes.toString('utf8'), ct: out.contentType });
}

/* ---- 4. plain blocks and pass-throughs are untouched ---- */
{
  const blocked = ask('https://ads.example/banner.js', 'script').r;
  check(blocked && blocked.cancel === true && !blocked.redirectURL, 'a plain block is still { cancel: true }', blocked);
  const through = ask('https://news.example/app.js', 'script').r;
  check(through && Object.keys(through).length === 0, 'an unmatched request is still {}', through);
}

/* ---- 5. the stand-in's own request is never judged by the engine ---- */
{
  const to = ask('https://tags.example/gtm.js', 'script').r.redirectURL;
  const before = engineCalls;
  const { r, n } = ask(to, 'script');
  check(n === 1 && r && Object.keys(r).length === 0, 'a request for the stand-in URL is let through as is', r);
  check(engineCalls === before, 'the engine is not asked about the stand-in URL', engineCalls - before);
}

/* ---- 6. one URL per body, unknown keys 404, the counters ---- */
{
  const a = ask('https://tags.example/gtm.js?a=1', 'script').r.redirectURL;
  const b = ask('https://tags.example/gtm.js?b=2', 'script').r.redirectURL;
  check(a === b, 'the same body always gets the same stand-in URL', [a, b]);
  const miss = standins.serve(S.PREFIX + '0123456789abcdef0123456789abcdef');
  check(miss.status === 404, 'an unknown key is a 404, never someone else\'s body', miss.status);
  const st = hooks.stats().standins;
  check(st && st.rewritten >= 6 && st.entries === 3 && st.refused === 0 && !st.off, 'the hook stats count the stand-ins', st);
}

/* ---- 7. the scheme off: redirects are blocked and the reason is kept ---- */
{
  const off = S.createStandins();
  off.setOff('its address scheme could not be registered (test)');
  const r = off.rewrite({ redirectURL: 'data:application/javascript;base64,dm9pZCAwOw==' });
  check(r && r.cancel === true && !r.redirectURL, 'with the scheme off a redirect becomes a block, never a data: URL', r);
  check(off.stats().refused === 1 && /could not be registered/.test(off.stats().off), 'and the reason is kept for the shield', off.stats());
}

/* ---- 8. the store has a cap ---- */
{
  const capped = S.createStandins();
  let last = null;
  for (let i = 0; i <= S.MAX_ENTRIES; i++) last = capped.rewrite({ redirectURL: 'data:text/plain;base64,' + Buffer.from('x' + i).toString('base64') });
  check(last && last.cancel === true && capped.stats().entries === S.MAX_ENTRIES, 'past the cap a new body is blocked, the store stops growing', capped.stats());
}

/* ---- 9. parseDataUrl, both shapes ---- */
{
  const b = S.parseDataUrl('data:application/javascript;base64,' + Buffer.from('a=1').toString('base64'));
  check(b && b.contentType === 'application/javascript' && b.bytes.toString() === 'a=1', 'base64 data URL parsed', b && b.contentType);
  const r = S.parseDataUrl('data:text/html;charset=utf-8,<p>a,b</p>');
  check(r && r.contentType === 'text/html;charset=utf-8' && r.bytes.toString() === '<p>a,b</p>', 'raw data URL parsed at its first comma', r && r.bytes.toString());
  check(S.parseDataUrl('https://x.example/') === null && S.parseDataUrl('data:nocomma') === null, 'non-data and broken URLs give null');
}

/* ---- 10. no cross-site probe: a key nobody was redirected to can't be computed ---- */
{
  const crypto = require('crypto');
  // Site A's page is redirected to the gtm stand-in; site B never was, but knows the engine's
  // public resource body and so its data: URL.
  const aUrl = ask('https://tags.example/gtm.js?site=a', 'script').r.redirectURL;
  const dataUrl = 'data:application/javascript;base64,' + Buffer.from(GTM_BODY).toString('base64');
  const computed = S.PREFIX + crypto.createHash('sha256').update(dataUrl).digest('hex').slice(0, 32);
  check(computed !== aUrl, 'the stand-in URL is not a hash of the body anyone could compute', { computed, aUrl });
  check(standins.serve(computed).status === 404, 'site B asking for the computed key gets a 404, not "site A was served this"', standins.serve(computed).status);
  const key = aUrl.slice(S.PREFIX.length);
  check(/^[0-9a-f]{32}$/.test(key), 'the key is 32 hex characters (16 random bytes)', key);
  check(standins.serve(S.PREFIX + crypto.randomBytes(16).toString('hex')).status === 404, 'a guessed key is a 404');
  // Random per body, not per call: the same body keeps its key; a fresh store gives a new one.
  const fresh = S.createStandins();
  const f1 = fresh.rewrite({ redirectURL: dataUrl }).redirectURL;
  const f2 = fresh.rewrite({ redirectURL: dataUrl }).redirectURL;
  check(f1 === f2 && f1 !== aUrl, 'one key per body in a store, and a new store draws a new one', [f1, f2, aUrl]);
}

/* ---- 11. the privileges, the answer's headers, and the test-only privilege switches ---- */
if (typeof S.dropList !== 'function' || typeof S.privilegesWithout !== 'function') {
  check(false, 'adblock-standins.js exports dropList and privilegesWithout (the test-only privilege switches)');
} else {
  check(JSON.stringify(S.PRIVILEGES) === '{"standard":true,"secure":true,"corsEnabled":true,"bypassCSP":true}',
    'the scheme asks for exactly standard, secure, corsEnabled and bypassCSP (the e2e showed supportFetchAPI unneeded)', S.PRIVILEGES);
  const st = S.createStandins();
  const u1 = st.rewrite({ redirectURL: 'data:application/json;base64,' + Buffer.from('{}').toString('base64') }).redirectURL;
  const h = st.handler({ url: u1 }).headers;
  check(h.get('access-control-allow-origin') === null && h.get('x-content-type-options') === 'nosniff',
    'answers carry nosniff and no Access-Control-Allow-Origin (the e2e showed it unneeded)');
  check(JSON.stringify(S.dropList('bypassCSP, corsEnabled,standard,supportFetchAPI,acao,bogus')) === '["bypassCSP","corsEnabled"]',
    'only bypassCSP and corsEnabled can be switched off; standard and secure never', S.dropList('bypassCSP, corsEnabled,standard,supportFetchAPI,acao,bogus'));
  const p = S.privilegesWithout(['bypassCSP']);
  check(p.bypassCSP === false && p.standard && p.secure && p.corsEnabled && S.PRIVILEGES.bypassCSP === true, 'privilegesWithout changes a copy only', p);
}

/* ---- 12. only an engine $redirect answer can add to the map ---- */
{
  const st = S.createStandins();
  const count = () => st.stats().entries;
  const seed = st.rewrite({ redirectURL: 'data:application/javascript;base64,' + Buffer.from('void 0;').toString('base64') });
  check(count() === 1 && seed.redirectURL.startsWith(S.PREFIX), 'one engine data: redirect adds exactly one entry', count());
  const before = count();
  // serve(): any key, path, query or fragment -- never adds.
  for (const u of [S.PREFIX + 'unknown', S.PREFIX + 'a/b/c?x=1#y', S.PREFIX, 'quartz-standin://other/' + 'x',
    S.PREFIX + encodeURIComponent('data:text/plain,hi'), S.PREFIX + 'data:text/plain;base64,aGk=', seed.redirectURL + '?more']) {
    const out = st.serve(u);
    check(u === seed.redirectURL + '?more' ? out.status === 200 : out.status === 404, 'serve(' + u.slice(0, 50) + ') answers ' + (u === seed.redirectURL + '?more' ? 'the stored body' : '404'), out.status);
  }
  check(count() === before, 'serve() never adds an entry, whatever the URL', { before, after: count() });
  // The protocol handler with any method, path, query or body -- never adds.
  for (const req of [{ url: S.PREFIX + 'x', method: 'POST', body: 'data:text/plain,hi' },
    { url: S.PREFIX + 'y?redirectURL=data:text/plain,hi', method: 'PUT' }, { url: 'quartz-standin://s/' + 'z'.repeat(400) }]) {
    check(st.handler(req).status === 404, 'a page request to the scheme (' + (req.method || 'GET') + ') gets a 404');
  }
  check(count() === before, 'a page request to quartz-standin://s/<anything> never adds an entry', { before, after: count() });
  // rewrite(): anything but a data: redirect passes through untouched and adds nothing.
  for (const r of [{ redirectURL: 'https://x.example/a.js' }, { redirectURL: S.PREFIX + 'abc' }, { redirectURL: 'javascript:void 0' },
    { redirectURL: 'blob:https://x.example/1' }, { cancel: true }, {}, null, undefined, { redirectURL: 42 }]) {
    const out = st.rewrite(r);
    check(out === r, 'rewrite() hands back a non-data: answer as it was (' + JSON.stringify(r) + ')', out);
  }
  check(count() === before, 'rewrite() adds nothing for a non-data: redirect', { before, after: count() });
  // Through the hooks: a page's own request for the scheme (any path or query) never reaches rewrite().
  const n0 = standins.stats().entries;
  for (const u of [S.PREFIX + 'deadbeef', S.PREFIX + 'q?data:text/plain,hi', 'quartz-standin://s/../../etc']) ask(u, 'script');
  check(standins.stats().entries === n0, 'a page asking the hook for quartz-standin:// URLs adds no entry', { n0, after: standins.stats().entries });
}

console.log('adblock-standins: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
