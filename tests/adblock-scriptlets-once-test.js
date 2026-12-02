'use strict';

/*
 * tests/adblock-scriptlets-once-test.js -- a page's ad-block scriptlets go in as ONE script, each
 * shared helper once (adblock-hooks.js joinScriptlets).
 *
 * The library assembles each scriptlet with its own copy of its helpers as top-level function
 * declarations, and its adapter runs each with its own executeJavaScript. The fetch/apply wrapper
 * helper keeps its state on its function object and wraps Function.prototype.toString once; a
 * second scriptlet's copy replaced the first as a page global, wrapped toString again, and the
 * page's toString then recursed until "Maximum call stack size exceeded" (the ChatGPT "hit a snag"
 * page, two prevent-fetch scriptlets).
 *
 * Pure node, no Electron. A REAL Ghostery engine (ElectronBlocker.parse + updateResources) answers
 * through the hooks' own IPC handler on a stand-in event; every executeJavaScript string is then run
 * as a classic script in one vm context (what a page does with them). The test scriptlets follow the
 * helper pattern of the real list's wrapper (state kept on the helper function, toString wrapped on
 * first use, the state looked up through the helper's global name).
 *
 * Also pinned: an iframe's request injects nothing (the adapter would call event.sender.executeJavaScript,
 * i.e. the TOP frame, never the frame that asked; adblock-hooks.js skips it, see adblock-subframe-test.js).
 *
 * ADBLOCK_HOOKS_SRC=<path> runs the same checks on another copy of adblock-hooks.js (fail-first).
 * One summary line: "adblock-scriptlets-once: N passed, M failed".
 */

const vm = require('vm');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');
const H = require(process.env.ADBLOCK_HOOKS_SRC || '../adblock-hooks');

let pass = 0;
let fail = 0;
function check(ok, name, extra) {
  if (ok) { pass++; return; }
  fail++;
  console.log('FAIL ' + name + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra).slice(0, 400)));
}

/* ---- test resources: the wrapper pattern of the real list ---- */
const PROXY_APPLY = `function proxyApplyFn(target = '', handler = '') {
  let context = globalThis;
  let prop = target;
  for (;;) {
    const pos = prop.indexOf('.');
    if (pos === -1) { break; }
    context = context[prop.slice(0, pos)];
    if (context instanceof Object === false) { return; }
    prop = prop.slice(pos + 1);
  }
  const fn = context[prop];
  if (typeof fn !== 'function') { return; }
  if (proxyApplyFn.ready === undefined) {
    proxyApplyFn.ready = true;
    proxyApplyFn.proxies = new WeakMap();
    proxyApplyFn.nativeToString = Function.prototype.toString;
    const proxiedToString = new Proxy(Function.prototype.toString, {
      apply(target, thisArg) {
        let proxied = thisArg;
        for (;;) {
          const f = proxyApplyFn.proxies.get(proxied);
          if (f === undefined) { break; }
          proxied = f;
        }
        return proxyApplyFn.nativeToString.call(proxied);
      },
    });
    proxyApplyFn.proxies.set(proxiedToString, proxyApplyFn.nativeToString);
    Function.prototype.toString = proxiedToString;
  }
  const proxied = new Proxy(fn, { apply(t, thisArg, args) { return handler(t, thisArg, args); } });
  proxyApplyFn.proxies.set(proxied, fn);
  context[prop] = proxied;
}`;
const SAFE_SELF = `function safeSelf() {
  if (scriptletGlobals.safeSelf) { return scriptletGlobals.safeSelf; }
  const s = { hits: 0 };
  scriptletGlobals.safeSelf = s;
  return s;
}`;
const PREVENT_FETCH = `function preventFetch(pattern = '') {
  const safe = safeSelf();
  proxyApplyFn('fetch', function (t, thisArg, args) {
    const u = String(args[0]);
    if (pattern && u.includes(pattern)) { safe.hits++; return Promise.resolve({ prevented: u }); }
    return Reflect.apply(t, thisArg, args);
  });
}`;
const SET_FLAG = `function setFlag(name = '') { globalThis['flag_' + name] = true; }`;
const THROWS = `function throwsNow() { throw new Error('a scriptlet that throws'); }`;
const RESOURCES = JSON.stringify({ redirects: [], scriptlets: [
  { name: 'proxy-apply.fn', aliases: [], body: PROXY_APPLY, dependencies: [], executionWorld: 'MAIN', requiresTrust: false },
  { name: 'safe-self.fn', aliases: [], body: SAFE_SELF, dependencies: [], executionWorld: 'MAIN', requiresTrust: false },
  { name: 'prevent-fetch.js', aliases: ['prevent-fetch'], body: PREVENT_FETCH, dependencies: ['proxy-apply.fn', 'safe-self.fn'], executionWorld: 'MAIN', requiresTrust: false },
  { name: 'set-flag.js', aliases: ['set-flag'], body: SET_FLAG, dependencies: ['safe-self.fn'], executionWorld: 'MAIN', requiresTrust: false },
  { name: 'throws-now.js', aliases: ['throws-now'], body: THROWS, dependencies: [], executionWorld: 'MAIN', requiresTrust: false },
] });

const LISTS = [
  'two.example##+js(prevent-fetch, /ces/v1/)',
  'two.example##+js(prevent-fetch, /v1/rgstr)',
  'one.example##+js(prevent-fetch, /ads/)',
  'mixed.example##+js(throws-now)',
  'mixed.example##+js(set-flag, after)',
  'mixed.example##+js(prevent-fetch, /track)',
  'frame.example##+js(set-flag, framed)',
].join('\n');
const engine = ElectronBlocker.parse(LISTS, { loadCosmeticFilters: true, loadNetworkFilters: true });
engine.updateResources(RESOURCES, 'once-test');

/* ---- the hooks, with a stand-in ipcMain that keeps the handlers ---- */
const handlers = {};
const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; }, removeHandler: (ch) => { delete handlers[ch]; } };
const session = {
  webRequest: { onBeforeRequest: () => {}, onHeadersReceived: () => {} },
  registerPreloadScript: () => 'p1',
  unregisterPreloadScript: () => {},
};
const hooks = H.createAdblockHooks({ ipcMain, preloadPath: 'x', getBlocker: () => engine });
hooks.enable(session);
const inject = handlers[H.INJECT_CHANNEL];
check(typeof inject === 'function', 'the hooks answer the inject channel');

/** One inject call as the preload makes it (first run: no msg). Returns what the page got. */
async function injectFor(url, frame) {
  const top = { sent: [], css: [] };
  const framed = { sent: [] };
  const senderFrame = frame === 'sub'
    ? { parent: {}, executeJavaScript: (c) => { framed.sent.push(c); return Promise.resolve(); } }
    : { parent: null, executeJavaScript: (c) => { framed.sent.push(c); return Promise.resolve(); } };
  const event = {
    frameId: frame === 'sub' ? 7 : 1,
    processId: 3,
    senderFrame,
    sender: {
      insertCSS: (css) => { top.css.push(css); return Promise.resolve('k'); },
      executeJavaScript: (code) => { top.sent.push(code); return Promise.resolve(); },
    },
  };
  await inject(event, url, undefined);
  await new Promise((r) => setTimeout(r, 0));
  return { sent: top.sent, framed: framed.sent };
}

/** A page: a vm context with fetch; each executeJavaScript string runs as a classic script. */
function pageRun(scripts) {
  const fetched = [];
  const ctx = { console: { error: () => {}, log: () => {} } };
  vm.createContext(ctx);
  // The page's own fetch, made inside the page's realm (its Function.prototype is the page's).
  ctx.__record = (u) => { fetched.push(String(u)); };
  vm.runInContext('globalThis.fetch = function fetch(u) { __record(u); return Promise.resolve({ ok: true, url: String(u) }); };', ctx);
  const errors = [];
  for (const s of scripts) {
    try { vm.runInContext(s, ctx); } catch (e) { errors.push(String(e && e.message)); }
  }
  return { ctx, fetched, errors };
}
function toStringOk(ctx) {
  try {
    const a = vm.runInContext('Function.prototype.toString.call(function pageFn() { return 1; })', ctx);
    const b = vm.runInContext('Function.prototype.toString.call(Math.max)', ctx);
    const c = vm.runInContext('Function.prototype.toString.call(fetch)', ctx);
    return { ok: /pageFn/.test(a) && /native code/.test(b) && /function fetch/.test(c), a, b, c };
  } catch (e) {
    return { ok: false, error: String(e && e.message) };
  }
}

(async () => {
  /* ---- 1. the reported case: two scriptlets with the same wrapper helper on one page ---- */
  {
    const r = await injectFor('https://two.example/c/1', 'top');
    check(r.sent.length === 1, 'two scriptlets on one page go in as ONE executeJavaScript', r.sent.length);
    const p = pageRun(r.sent);
    check(p.errors.length === 0, 'the joined script runs without an error', p.errors);
    const ts = toStringOk(p.ctx);
    check(ts.ok, 'the page\'s Function.prototype.toString still works (no stack overflow)', ts);
    const helpers = r.sent.length ? (r.sent[0].match(/function proxyApplyFn\(/g) || []).length : -1;
    check(helpers === 1, 'the wrapper helper is in the script ONCE', helpers);
    const out = await vm.runInContext('Promise.all([fetch("https://two.example/ces/v1/t"), fetch("https://two.example/v1/rgstr"), fetch("https://two.example/ok")])', p.ctx);
    check(out[0].prevented && out[1].prevented && !out[2].prevented, 'both prevent-fetch rules act (each URL they name is answered in-page)', out);
    check(p.fetched.length === 1 && /\/ok$/.test(p.fetched[0]), 'every other fetch reaches the page\'s fetch', p.fetched);
    const globals = vm.runInContext('typeof proxyApplyFn + "," + typeof preventFetch', p.ctx);
    check(globals === 'undefined,undefined', 'the helpers stay out of the page\'s globals', globals);
  }

  /* ---- 2. a second injection into the same page cannot break the first ---- */
  // (Before the frame guard this second one was an iframe's; a frame's request now injects nothing,
  // section 5, so the second injection is a top-frame one, as after a same-document navigation.)
  {
    const a = await injectFor('https://two.example/c/1', 'top');
    const b = await injectFor('https://one.example/embed', 'top');
    const p = pageRun(a.sent.concat(b.sent));
    const ts = toStringOk(p.ctx);
    check(p.errors.length === 0 && ts.ok, 'two injections into one page: toString still works', { errors: p.errors, ts });
    const out = await vm.runInContext('Promise.all([fetch("https://x/ces/v1/t"), fetch("https://x/ads/1"), fetch("https://x/fine")])', p.ctx);
    check(out[0].prevented && out[1].prevented && !out[2].prevented, 'two injections: all three rules act', out);
  }

  /* ---- 3. one scriptlet that throws stops no other ---- */
  {
    const r = await injectFor('https://mixed.example/', 'top');
    const p = pageRun(r.sent);
    check(p.errors.length === 0, 'a throwing scriptlet does not throw out of the joined script', p.errors);
    check(vm.runInContext('globalThis.flag_after === true', p.ctx), 'the scriptlet after it still ran');
    const out = await vm.runInContext('fetch("https://mixed.example/track/1")', p.ctx);
    check(out && out.prevented, 'and the prevent-fetch after it still acts', out);
  }

  /* ---- 4. a page with one scriptlet: the same, one script ---- */
  {
    const r = await injectFor('https://one.example/', 'top');
    check(r.sent.length === 1, 'one scriptlet: one script', r.sent.length);
    const p = pageRun(r.sent);
    check(p.errors.length === 0 && toStringOk(p.ctx).ok, 'one scriptlet: runs, toString fine', p.errors);
  }

  /* ---- 5. an iframe's request injects nothing: not in the top frame, not in the frame ---- */
  // The adapter (index.js onInjectCosmeticFilters) would run them through event.sender, the
  // webContents, i.e. the TOP page. adblock-hooks.js skips such a request (tests/adblock-subframe-test.js).
  {
    const r = await injectFor('https://frame.example/widget', 'sub');
    check(r.sent.length === 0 && r.framed.length === 0, 'an iframe\'s scriptlets are skipped: none go to the top frame (event.sender) or the frame', { top: r.sent.length, frame: r.framed.length });
  }

  /* ---- 6. the join itself ---- */
  if (typeof H.joinScriptlets === 'function') {
    const plan = H.joinScriptlets(['/* a surrogate */ window.x = 1;'], []);
    check(plan.joined === null && plan.separate.length === 1, 'a script that is not a scriptlet goes in on its own, unchanged', plan);
    check(H.joinScriptlets([], []).joined === null, 'no scripts: nothing to run');
  } else {
    check(false, 'adblock-hooks exports joinScriptlets');
  }
  const st = hooks.stats();
  check(st.inject && st.inject.calls && st.inject.calls.top >= 5 && st.inject.calls.sub === 0 && st.inject.skippedSub === 1,
    'the hook counts top-frame injections, and the one iframe request as skipped (none injected)', st.inject);

  hooks.disable();
  console.log(`adblock-scriptlets-once: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
