// tests/devtools-tab-test.js - F12 / Ctrl+Shift+I with the CHROME focused opens the active tab's devtools.
// Before: app.js let F12 through untouched and nothing else listened, so the key did nothing unless the
// page itself had focus (main.js's guest before-input-event).
//   1. devtools-tab.js toggleTabDevTools on stand-in webContents: only a <webview> guest of the asking
//      window, never the chrome, another window's tab or a stale id; every refusal has a plain reason.
//   2. The wiring: main registers 'devtools:tab', preload exposes api.devtools.tab, and app.js's keydown
//      sends F12 and Ctrl+Shift+I there (and swallows them) instead of ignoring F12.
//   3. app.js openTabDevTools, run in a vm on stand-ins: the active tab's webContents id goes to main; a
//      tab with no page, or a refusal, is said in a toast.
// QUARTZ_ROOT=<dir> runs the same checks on another copy (the fail-first run). CRLF-safe.
// One summary line: "devtools-tab: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.QUARTZ_ROOT ? path.resolve(process.env.QUARTZ_ROOT) : path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(cond, name, got) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}
const read = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'); } catch (e) { return ''; } };

// ---- 1. the main-side module ----
let D = null;
try { D = require(path.join(ROOT, 'devtools-tab.js')); } catch (e) { D = null; }
check(!!D && typeof D.toggleTabDevTools === 'function', 'devtools-tab.js exports toggleTabDevTools');
if (D) {
  const chrome = { id: 1 };
  const other = { id: 2 };
  function guest(o) {
    const g = Object.assign({ id: 10, type: 'webview', host: chrome, destroyed: false, toggles: 0, open: false }, o);
    return {
      g,
      isDestroyed: () => g.destroyed,
      getType: () => g.type,
      get hostWebContents() { return g.host; },
      toggleDevTools: () => { if (g.throwOnToggle) throw new Error('boom'); g.toggles++; g.open = !g.open; },
      isDevToolsOpened: () => g.open,
    };
  }
  const T = (wc, wcId, sender) => D.toggleTabDevTools({ wcId, sender: sender === undefined ? chrome : sender, fromId: (id) => (wc && id === wc.g.id ? wc : null) });
  const ok = guest();
  const r1 = T(ok, 10);
  check(r1.ok === true && r1.open === true && ok.g.toggles === 1, 'the active tab\'s guest: devtools toggled once and open', r1);
  const r2 = T(ok, 10);
  check(r2.ok === true && r2.open === false && ok.g.toggles === 2, 'pressed again: closed (a toggle, like the key inside the page)', r2);
  const NO = D.NO_PAGE;
  check(typeof NO === 'string' && NO.length > 0, 'the refusal has words', NO);
  check(T(ok, null).error === NO && ok.g.toggles === 2, 'no id: refused with a reason, nothing toggled');
  check(T(ok, 99).error === NO, 'a stale id (closed tab): refused');
  const dead = guest({ destroyed: true });
  check(T(dead, 10).error === NO && dead.g.toggles === 0, 'a destroyed guest: refused');
  const win = guest({ type: 'window' });
  check(T(win, 10).error === NO && win.g.toggles === 0, 'the chrome\'s own renderer (type window): refused');
  const foreign = guest({ host: other });
  check(T(foreign, 10).error === NO && foreign.g.toggles === 0, 'another window\'s tab: refused');
  check(T(ok, 10, null).error === NO, 'no sender: refused');
  const thrower = { g: { id: 10 }, isDestroyed: () => false, getType: () => 'webview', hostWebContents: chrome, toggleDevTools: () => { throw new Error('x'); }, isDevToolsOpened: () => false };
  const r3 = T(thrower, 10);
  check(r3.ok === false && /could not be opened/.test(r3.error), 'a toggle that throws: a plain reason, no throw', r3);
  let r4;
  try { r4 = D.toggleTabDevTools({ wcId: 10, sender: chrome, fromId: () => { throw new Error('gone'); } }); } catch (e) { r4 = 'THREW'; }
  check(r4 && r4.error === NO, 'fromId that throws: refused, no throw', r4);
}

// ---- 2. the wiring ----
const main = read('main.js'), preload = read('preload.js'), app = read('app.js');
check(/ipcMain\.handle\('devtools:tab',[\s\S]{0,200}toggleTabDevTools\(/.test(main), 'main.js answers devtools:tab with toggleTabDevTools');
check(/require\('\.\/devtools-tab'\)/.test(main), 'main.js requires devtools-tab.js');
check(/devtools:\s*\{\s*tab:\s*\(wcId\)\s*=>\s*ipcRenderer\.invoke\('devtools:tab',\s*\{\s*wcId\s*\}\)/.test(preload), 'preload exposes api.devtools.tab(wcId)');
check(!/if \(key === 'F12'\) return;/.test(app), 'app.js no longer lets F12 through untouched');
const kd = app.indexOf("window.addEventListener('keydown', (event) => {");
const branch = kd >= 0 ? app.slice(kd, kd + 1500) : '';
check(/if \(key === 'F12' \|\| \(event\.ctrlKey && event\.shiftKey && key\.toLowerCase\(\) === 'i'\)\) \{\s*event\.preventDefault\(\);\s*openTabDevTools\(\);\s*return;/.test(branch),
  'the chrome keydown sends F12 and Ctrl+Shift+I to openTabDevTools and swallows them');
// The guest side is unchanged: the same two keys there are still the guest's own.
check(/if \(key === 'F12' \|\| \(input\.control && input\.shift && key\.toLowerCase\(\) === 'i'\)\) \{\s*event\.preventDefault\(\);\s*contents\.toggleDevTools\(\);/.test(main),
  'main.js guest before-input-event still toggles the page\'s own devtools');

// ---- 3. openTabDevTools in a vm ----
function extract(src, head) {
  const a = src.indexOf(head);
  if (a < 0) return '';
  let i = src.indexOf('{', a), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(a, i + 1); }
  }
  return '';
}
const fnSrc = extract(app, 'function openTabDevTools(');
check(!!fnSrc, 'app.js has openTabDevTools');
async function runCase(tab, api) {
  const toasts = [], calls = [];
  const ctx = {
    window: { Toast: { show: (m) => toasts.push(m) }, api: api === undefined ? { devtools: { tab: (id) => { calls.push(id); return Promise.resolve({ ok: true, open: true }); } } } : api },
    getActiveTab: () => tab,
  };
  vm.createContext(ctx);
  vm.runInContext(fnSrc + '\nthis.__run = openTabDevTools;', ctx);
  ctx.__run();
  await new Promise((r) => setTimeout(r, 0));
  return { toasts, calls };
}
(async () => {
  if (fnSrc) {
    const a = await runCase({ viewEl: { getWebContentsId: () => 42 } });
    check(a.calls.length === 1 && a.calls[0] === 42 && a.toasts.length === 0, 'a page tab: its webContents id goes to main, no toast', a);
    const b = await runCase({ viewEl: null });
    check(b.toasts[0] === 'This tab has no page to inspect.', 'a tab with no page: the toast says so', b.toasts);
    const c = await runCase(null);
    check(c.toasts[0] === 'This tab has no page to inspect.', 'no active tab: the toast says so', c.toasts);
    const d = await runCase({ viewEl: { getWebContentsId: () => { throw new Error('not attached'); } } });
    check(d.toasts[0] === 'This tab has no page to inspect.', 'a guest not attached yet: the toast says so', d.toasts);
    const e = await runCase({ viewEl: { getWebContentsId: () => 7 } }, { devtools: { tab: () => Promise.resolve({ ok: false, error: 'This tab has no page to inspect.' }) } });
    check(e.toasts[0] === 'This tab has no page to inspect.', 'main refuses: its reason is the toast', e.toasts);
    const f = await runCase({ viewEl: { getWebContentsId: () => 7 } }, { devtools: { tab: () => Promise.reject(new Error('ipc')) } });
    check(/could not be opened/.test(f.toasts[0] || ''), 'the call fails: a plain toast', f.toasts);
    const g = await runCase({ viewEl: { getWebContentsId: () => 7 } }, {});
    check(/not available/.test(g.toasts[0] || ''), 'no api.devtools: said, not silent', g.toasts);
  }
  console.log(`devtools-tab: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
