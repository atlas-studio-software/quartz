'use strict';

/*
 * adblock-hooks.js -- the ad blocker's hooks into the browser session.
 *
 * Ghostery's adapter offers enableBlockingInSession(session), which registers
 * listeners BOUND TO ONE ENGINE: its webRequest.onBeforeRequest and
 * onHeadersReceived, a frame preload for cosmetic filtering, and two IPC
 * handlers the preload calls. That shape is a problem twice over:
 *
 *   1. Swapping in a refreshed engine (adblock-refresh.js) would mean
 *      disableBlockingInSession(old) + enableBlockingInSession(new). Electron
 *      keeps ONE listener per webRequest event per session, so disable() can
 *      only clear the event outright (onBeforeRequest(null)), and the preload
 *      is unregistered and registered again around it. Correct on paper, but
 *      it is churn on the very path every request takes.
 *   2. Its onHeadersReceived is registered for <all_urls> with no type filter,
 *      yet it only ever acts on mainFrame/subFrame responses (to merge $csp
 *      filters into the page's Content-Security-Policy) and answers {} for
 *      everything else. Every image, script, XHR and media response of every
 *      tab was handed to a main-process JS callback for nothing.
 *
 * So the hooks are registered here ONCE, and each callback asks for the
 * engine in use at the moment it runs (getBlocker()). A refresh is then one
 * assignment in main.js -- no listener is ever missing or doubled -- and the
 * headers hook carries a `types: ['mainFrame', 'subFrame']` filter (Electron's
 * WebRequestFilter in Electron 44 has `types`; see electron.d.ts), which drops it to a
 * couple of calls per page with no change in what is blocked.
 *
 * onBeforeRequest keeps <all_urls> and every type: a `types` list would also
 * leave out requests Electron reports as 'other' (beacons, prefetches), and
 * those must still be blocked.
 *
 * The callbacks this file calls -- onBeforeRequest, onHeadersReceived,
 * onInjectCosmeticFilters, onIsMutationObserverEnabled -- are the public
 * methods of Ghostery's ElectronBlocker (2.x), the same ones its own
 * BlockingContext calls. Nothing of Ghostery's is patched: the cosmetic
 * handler is handed a stand-in event whose executeJavaScript collects the
 * scriptlets, which then go in as one script (joinScriptlets, below).
 *
 * Other Quartz features use webRequest too: main.js's client-hints fix owns
 * onBeforeSendHeaders. Only onBeforeRequest and onHeadersReceived are ever
 * set or cleared here, so it is never touched.
 *
 * Counters. Every callback bumps a per-resource-type count (an object
 * increment, nothing else) and adds the time it spent to a per-hook total
 * (two performance.now() reads and a number add: no allocation per call), so
 * the saving above is measured rather than assumed: stats() hands them out,
 * summaryWords() says them in one line for quartz.log, and hooksText() in
 * shield.js puts the same numbers on the shield's status line.
 *
 * The response hook also gates itself: if it is ever handed a response that
 * is not a page or a frame (an Electron that refused the `types` filter, see
 * enable()), it answers {} at once without asking the engine -- exactly what
 * the engine would have answered, since its onHeadersReceived only acts on
 * mainFrame/subFrame. Those calls are still counted, under their own type
 * and in `headersGated`, so a filter that stopped working shows up.
 */

const INJECT_CHANNEL = '@ghostery/adblocker/inject-cosmetic-filters';
const MUTATION_CHANNEL = '@ghostery/adblocker/is-mutation-observer-enabled';
const FRAME_TYPES = ['mainFrame', 'subFrame'];

/*
 * The page a request belongs to.
 *
 * Ghostery's Electron adapter (fromElectronDetails) takes the request's
 * source -- the page every $domain, $third-party and allowlist rule is judged
 * against -- from details.referrer. The referrer is what the page CHOSE to
 * send, not where the request came from: a page with
 * `Referrer-Policy: no-referrer` sends none, so the allowlist's
 * `@@*$domain=<host>` (main.js allowRulesFor) never matched it and an
 * allowlisted site was still blocked; `$domain=` rules judged no page at all.
 *
 * So the source is taken from what Electron knows about the request:
 *   - a page load (mainFrame): the URL being loaded is the page;
 *   - anything a frame asked for (subresources, subframes, beacons sent while
 *     the frame is alive, dedicated workers' requests when Electron ties them
 *     to the frame): the TOP-level document of that frame (frame.top.url), so
 *     an ad inside an iframe is judged against the tab's site;
 *   - no frame (it navigated or closed before the request was seen, e.g. a
 *     beacon at unload; a service or shared worker): the referrer if it is a
 *     real web address -- that is the page that sent it, while the tab may
 *     already show the next one; workers' scripts are same-origin, so their
 *     referrer names the right site;
 *   - else the tab's current URL (details.webContents.getURL()).
 * about:, blob: and data: addresses name no site and are skipped at every step.
 * When nothing better is known the referrer stays as it was.
 *
 * Every read is guarded: a frame that is gone mid-request throws in Electron,
 * and a request must still be answered.
 */
const PAGE_URL = /^(https?|wss?|file):/i;
function usablePage(u) { return typeof u === 'string' && PAGE_URL.test(u); }

function pageOf(details) {
  if (!details) return '';
  if (details.resourceType === 'mainFrame') return usablePage(details.url) ? details.url : (details.referrer || '');
  let frame = null;
  try { frame = details.frame || null; } catch { frame = null; }
  if (frame) {
    let top = null;
    try { top = frame.top || frame; } catch { top = frame; }
    let u = '';
    try { u = top.url; } catch { u = ''; }
    if (usablePage(u)) return u;
  }
  if (usablePage(details.referrer)) return details.referrer;
  let wc = null;
  try { wc = details.webContents || null; } catch { wc = null; }
  if (wc && typeof wc.getURL === 'function') {
    let u = '';
    try { u = wc.getURL(); } catch { u = ''; }
    if (usablePage(u)) return u;
  }
  return details.referrer || '';
}

/**
 * The details as the engine should see them: the same object when the
 * referrer already names the page (no allocation on the common path), else a
 * shallow copy with `referrer` set to the page. Electron's own object is never
 * changed.
 */
function withPage(details) {
  if (!details) return details;
  const page = pageOf(details);
  if (page === (details.referrer || '')) return details;
  return Object.assign({}, details, { referrer: page });
}

/*
 * A page's scriptlets go in as ONE script, with each shared helper in it once.
 *
 * The library assembles every scriptlet on its own (resources.js assembleScript):
 *   `if (typeof scriptletGlobals === 'undefined') { var scriptletGlobals = {}; }` ; dep ; dep ; (body)(args)
 * and its adapter runs each with its own executeJavaScript. The deps are top-level function
 * declarations, so in the page they are globals, and the next scriptlet's copy replaces the
 * last one's. The fetch/apply wrapper helper keeps its state on its own function object and
 * wraps Function.prototype.toString the first time it runs: the second copy finds no state,
 * wraps toString again, and the inner wrapper, looking its state up through the (now replaced)
 * global, calls the outer one back -- "Maximum call stack size exceeded" the first time the
 * page calls toString. Two prevent-fetch scriptlets on one page were enough (the ChatGPT case).
 *
 * So each assembled script is taken apart again -- the fixed first line, then any of the
 * engine's known dependency bodies, then the call -- and put back together as
 *   (function () { <first line> ; <each dep once> ; try { call } catch ... ; ... })();
 * The function scope keeps the helpers out of the page's globals, so even a second injection
 * into the same page (another frame's) cannot replace the first one's helpers. Each call has its
 * own try, as each had its own script before: one scriptlet that throws stops no other.
 * A script that does not have that shape (a surrogate resource) goes in on its own, as before.
 */
const SCRIPTLET_HEAD = "if (typeof scriptletGlobals === 'undefined') { var scriptletGlobals = {}; }";

/** Every dependency body the engine's resources know, cached per resources object. */
const depCache = new WeakMap();
function dependencyBodies(blocker) {
  const res = blocker && blocker.resources;
  if (!res || typeof res !== 'object') return [];
  const hit = depCache.get(res);
  if (hit) return hit;
  const bodies = new Set();
  const list = Array.isArray(res.scriptlets) ? res.scriptlets : [];
  // Dependencies are looked up the way the library does (scriptletsByName, getScriptletDependencies):
  // its getRawScriptlet refuses `.fn` names, which is what most helpers are called.
  const byName = res.scriptletsByName instanceof Map ? res.scriptletsByName : null;
  for (const s of list) {
    for (const name of (s && Array.isArray(s.dependencies) ? s.dependencies : [])) {
      const dep = byName ? byName.get(name) : list.find((x) => x && (x.name === name || (Array.isArray(x.aliases) && x.aliases.includes(name))));
      if (dep && typeof dep.body === 'string' && dep.body) bodies.add(dep.body);
    }
  }
  // Longest first: a body that starts another body must not be taken for it.
  const out = [...bodies].sort((a, b) => b.length - a.length);
  depCache.set(res, out);
  return out;
}

/** One assembled script -> { deps: [body], call } or null when it is not that shape. */
function splitScriptlet(code, deps) {
  if (typeof code !== 'string' || !code.startsWith(SCRIPTLET_HEAD + ';')) return null;
  let rest = code.slice(SCRIPTLET_HEAD.length + 1);
  const found = [];
  for (;;) {
    const dep = deps.find((b) => rest.startsWith(b + ';'));
    if (!dep) break;
    found.push(dep);
    rest = rest.slice(dep.length + 1);
  }
  if (!rest.startsWith('(')) return null;
  return { deps: found, call: rest };
}

/**
 * scripts (as the library assembled them) -> { joined: string|null, separate: [string] }.
 * `joined` holds every script of the usual shape, each dependency once; `separate` the rest.
 */
function joinScriptlets(scripts, deps) {
  const parts = [];
  const separate = [];
  for (const code of scripts || []) {
    const p = splitScriptlet(code, deps || []);
    if (p) parts.push(p); else separate.push(String(code));
  }
  if (!parts.length) return { joined: null, separate };
  const seen = new Set();
  const depsOnce = [];
  for (const p of parts) for (const b of p.deps) if (!seen.has(b)) { seen.add(b); depsOnce.push(b); }
  const calls = parts.map((p) => 'try {\n' + p.call + '\n} catch (e) { try { console.error(e); } catch (_) { /* no console */ } }');
  const joined = '(function () {\n' + SCRIPTLET_HEAD + ';\n' + depsOnce.join(';\n') + (depsOnce.length ? ';\n' : '')
    + calls.join('\n') + '\n})();';
  return { joined, separate };
}

/** The frame that asked is the tab's top frame (Electron's senderFrame has no parent). */
function isTopFrame(event) {
  try {
    const f = event && event.senderFrame;
    if (f) return !f.parent;
  } catch { /* gone */ }
  return true;
}

/* A sub-millisecond clock for the time counters; Date.now as a last resort. */
const perfNow = (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
  ? () => performance.now() : () => Date.now();

/**
 * d = {
 *   ipcMain,                 // Electron's
 *   preloadPath,             // Ghostery's PRELOAD_PATH
 *   getBlocker(): engine|null
 *   log(line)                // optional, quartz.log
 *   now()                    // optional, for the harness (wall clock, "since")
 *   clock()                  // optional, for the harness (ms, the time counters)
 * }
 */
function createAdblockHooks(d) {
  const now = d.now || Date.now;
  let sess = null;
  let preloadId;
  let headersFiltered = false;
  const clock = d.clock || perfNow;
  const counts = { request: Object.create(null), headers: Object.create(null), since: now() };
  // Time inside each hook (ms, summed) and its slowest single call; plain numbers, bumped in place.
  const time = { requestMs: 0, headersMs: 0, requestMaxMs: 0, headersMaxMs: 0, headersGated: 0 };
  const inject = { calls: { top: 0, sub: 0 }, scripts: { top: 0, sub: 0 }, joined: 0, separate: 0, failed: 0, skippedSub: 0 };

  function bump(table, details) {
    const t = (details && details.resourceType) || 'other';
    table[t] = (table[t] || 0) + 1;
  }

  /**
   * Calls the engine, and guarantees the request is answered exactly once:
   * a throw before the engine answered lets the request through untouched
   * (an ad shown beats a page that never loads), a throw after it is ignored.
   */
  function relay(method, details, callback) {
    const blocker = d.getBlocker();
    if (!blocker) { callback({}); return; }
    let answered = false;
    const once = (response) => { if (answered) return; answered = true; callback(response); };
    try {
      blocker[method](details, once);
    } catch {
      once({});
    }
  }

  function onBeforeRequest(details, callback) {
    const t0 = clock();
    bump(counts.request, details);
    const standins = d.standins || null;
    if (standins && standins.isStandin(details && details.url)) {
      // Our own stand-in, already chosen by the engine: never judged again.
      callback({});
    } else if (standins) {
      // A $redirect answer comes back as a data: URL, which Chromium refuses for a page's
      // request; adblock-standins.js serves the same body from its own scheme instead.
      relay('onBeforeRequest', withPage(details), (response) => callback(standins.rewrite(response)));
    } else {
      relay('onBeforeRequest', withPage(details), callback);
    }
    const ms = clock() - t0;
    time.requestMs += ms;
    if (ms > time.requestMaxMs) time.requestMaxMs = ms;
  }

  function onHeadersReceived(details, callback) {
    const t0 = clock();
    bump(counts.headers, details);
    const t = details && details.resourceType;
    if (t === 'mainFrame' || t === 'subFrame') {
      relay('onHeadersReceived', withPage(details), callback);
    } else {
      // Not a page or a frame: the engine's answer would be {} -- give it without the call.
      time.headersGated++;
      callback({});
    }
    const ms = clock() - t0;
    time.headersMs += ms;
    if (ms > time.headersMaxMs) time.headersMaxMs = ms;
  }

  /*
   * The library's cosmetic handler answers any frame in the session --
   * including our own chrome, which is a file:// page and would get the
   * generic "hide anything that looks like an ad" stylesheet injected into the
   * UI. Only real web pages are served.
   */
  function onInjectCosmeticFilters(event, url, msg) {
    let scheme = '';
    try { scheme = new URL(url).protocol; } catch { return undefined; }
    if (scheme !== 'http:' && scheme !== 'https:') return undefined;
    const blocker = d.getBlocker();
    if (!blocker) return undefined;
    // A frame inside the page: the adapter would put that frame host's CSS and scriptlets on
    // event.sender, the TOP page, which is the wrong page. Nothing is injected for it, and it is
    // counted (inject.skippedSub) so the shield's hook line can say so. Today no iframe asks
    // (guests keep nodeIntegrationInSubFrames off, so the library's preload runs in main frames
    // only; iframe-scriptlets-e2e.js measures it): this guard keeps that true if one ever does.
    if (!isTopFrame(event)) {
      inject.skippedSub++;
      return undefined;
    }
    const sender = event && event.sender;
    if (!sender || typeof sender.executeJavaScript !== 'function') return blocker.onInjectCosmeticFilters(event, url, msg);
    // The library's handler runs as it is (which rules, which CSS, inserted by it), but the
    // scriptlets it would put in one executeJavaScript at a time are collected here and go in
    // as ONE script (joinScriptlets). Where they run is unchanged: the library's
    // event.sender.executeJavaScript, i.e. the tab's top frame -- which is right, since only the
    // top frame gets this far (the guard above).
    const scripts = [];
    const ev = {
      frameId: event.frameId,
      processId: event.processId,
      sender: {
        insertCSS: (css, opts) => sender.insertCSS(css, opts),
        executeJavaScript: (code) => { scripts.push(String(code)); return Promise.resolve(undefined); },
      },
    };
    const top = isTopFrame(event);
    const flush = () => {
      if (!scripts.length) return;
      inject.calls[top ? 'top' : 'sub']++;
      inject.scripts[top ? 'top' : 'sub'] += scripts.length;
      const plan = joinScriptlets(scripts, dependencyBodies(blocker));
      if (plan.joined) inject.joined++;
      inject.separate += plan.separate.length;
      for (const code of (plan.joined ? [plan.joined] : []).concat(plan.separate)) {
        let p = null;
        try { p = sender.executeJavaScript(code, true); } catch { p = null; inject.failed++; }
        if (p && typeof p.then === 'function') p.then(undefined, () => { inject.failed++; });
      }
    };
    let r;
    try {
      r = blocker.onInjectCosmeticFilters(ev, url, msg);
    } catch (err) {
      flush();
      throw err;
    }
    if (r && typeof r.then === 'function') return r.then((v) => { flush(); return v; }, (err) => { flush(); throw err; });
    flush();
    return r;
  }

  function onIsMutationObserverEnabled(event) {
    const blocker = d.getBlocker();
    if (!blocker) return false;
    return blocker.onIsMutationObserverEnabled(event);
  }

  function enable(session) {
    if (sess) return;
    sess = session;
    preloadId = session.registerPreloadScript({ type: 'frame', filePath: d.preloadPath });
    d.ipcMain.removeHandler(INJECT_CHANNEL);
    d.ipcMain.handle(INJECT_CHANNEL, onInjectCosmeticFilters);
    d.ipcMain.removeHandler(MUTATION_CHANNEL);
    d.ipcMain.handle(MUTATION_CHANNEL, onIsMutationObserverEnabled);
    try {
      session.webRequest.onHeadersReceived({ urls: ['<all_urls>'], types: FRAME_TYPES }, onHeadersReceived);
      headersFiltered = true;
    } catch (err) {
      // An Electron without `types` on the filter: the unfiltered hook still blocks correctly.
      session.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, onHeadersReceived);
      headersFiltered = false;
      if (d.log) d.log('The ad blocker could not limit its response hook to pages and frames ('
        + ((err && err.message) || err) + '); every response goes through it.');
    }
    session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, onBeforeRequest);
  }

  function disable() {
    if (!sess) return;
    const s = sess;
    sess = null;
    // One listener per event per session: null clears ours, and only ours,
    // since nothing else in the app registers on these two events.
    try { s.webRequest.onHeadersReceived(null); } catch { /* session gone */ }
    try { s.webRequest.onBeforeRequest(null); } catch { /* session gone */ }
    if (preloadId !== undefined) {
      try { s.unregisterPreloadScript(preloadId); } catch { /* session gone */ }
      preloadId = undefined;
    }
    d.ipcMain.removeHandler(INJECT_CHANNEL);
    d.ipcMain.removeHandler(MUTATION_CHANNEL);
  }

  function isEnabled() { return !!sess; }

  function stats() {
    const sum = (t) => Object.values(t).reduce((a, b) => a + b, 0);
    return {
      since: counts.since,
      headersFiltered,
      request: Object.assign({}, counts.request),
      headers: Object.assign({}, counts.headers),
      requestTotal: sum(counts.request),
      headersTotal: sum(counts.headers),
      headersGated: time.headersGated,
      // Rounded to 0.01 ms: the IPC copy needs no more, and the shield shows whole ms.
      requestMs: Math.round(time.requestMs * 100) / 100,
      headersMs: Math.round(time.headersMs * 100) / 100,
      requestMaxMs: Math.round(time.requestMaxMs * 100) / 100,
      headersMaxMs: Math.round(time.headersMaxMs * 100) / 100,
      // Scriptlet injections: how many asked from the top frame vs an iframe, how many scripts
      // they held, how many went in joined, how many had to go in on their own, how many
      // executeJavaScript calls failed, and how many requests from inside a frame were skipped
      // (nothing injected: the adapter would have put them on the top page).
      inject: {
        calls: Object.assign({}, inject.calls),
        scripts: Object.assign({}, inject.scripts),
        joined: inject.joined,
        separate: inject.separate,
        failed: inject.failed,
        skippedSub: inject.skippedSub,
      },
      // $redirect stand-ins (adblock-standins.js): redirects moved off data:, bodies served,
      // requests blocked because the scheme is off; `off` holds the reason when it is.
      standins: d.standins ? d.standins.stats() : null,
    };
  }

  /** "the response hook ran 12 times for 840 requests (828 calls saved) ..." */
  function summaryWords() {
    const s = stats();
    if (!s.requestTotal) return '';
    const top = Object.entries(s.request).sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([k, v]) => k + ' ' + v).join(', ');
    const saved = headersFiltered ? Math.max(0, s.requestTotal - s.headersTotal) : 0;
    return 'Ad blocker hooks since ' + new Date(s.since).toISOString().slice(0, 16).replace('T', ' ')
      + ': ' + s.requestTotal + ' requests checked (' + top + '); the response hook ran '
      + s.headersTotal + (s.headersTotal === 1 ? ' time' : ' times') + (headersFiltered ? ' (pages and frames only, about ' + saved + ' calls saved)' : ' (unfiltered, ' + s.headersGated + ' answered without the engine)')
      + '; ' + fmtMs(s.requestMs + s.headersMs) + ' ms in the hooks in all (request hook ' + fmtMs(s.requestMs)
      + ' ms, slowest call ' + fmtMs(s.requestMaxMs) + ' ms; response hook ' + fmtMs(s.headersMs) + ' ms).';
  }

  function fmtMs(v) { return v >= 10 ? String(Math.round(v)) : (Math.round(v * 10) / 10).toFixed(1); }

  return { enable, disable, isEnabled, stats, summaryWords,
    // for the harness
    _handlers: { onBeforeRequest, onHeadersReceived, onInjectCosmeticFilters, onIsMutationObserverEnabled } };
}

module.exports = { createAdblockHooks, pageOf, withPage, joinScriptlets, splitScriptlet, SCRIPTLET_HEAD, FRAME_TYPES, INJECT_CHANNEL, MUTATION_CHANNEL };
