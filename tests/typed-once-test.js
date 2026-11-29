// tests/typed-once-test.js - an address typed while the tab's guest is still being made loads
// EXACTLY ONCE, and is never lost.
//
// navigateActiveTab sets the <webview>'s src when the guest is not dom-ready yet. Two things can
// happen to that src change:
//   dropped:  the guest was still being created and comes up on the src it was built with; the typed
//             address must then be loaded at the first dom-ready (587e3f4), or it is lost;
//   accepted: the navigation to the typed address starts (did-start-navigation, main frame), and is
//             merely slow, so the OLD document can still reach dom-ready first while the guest's
//             committed address is the one it was built with. Loading it again there would request
//             the typed address twice (enough to spend a one-time link: the reason for 6730054).
// This runs the REAL navigateActiveTab, sameAddress and takePendingNav from app.js (plus the
// did-start-navigation note, notePendingNavStart, where app.js has it) in a vm, over a model of the
// guest, and counts the requests for the typed address in each order of events.
// One summary line: "typed-once: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) { pass++; console.log('PASS ' + what); }
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
function fnSource(name) {
  const at = app.indexOf('\nfunction ' + name + '(');
  if (at < 0) return null;
  let i = app.indexOf('{', at), depth = 0;
  for (; i < app.length; i++) {
    const c = app[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return app.slice(at + 1, i + 1); }
  }
  return null;
}
const SRC = ['navigateActiveTab', 'sameAddress', 'takePendingNav'].map((n) => [n, fnSource(n)]);
for (const [n, s] of SRC) check(!!s, 'app.js has ' + n);
const noteSrc = fnSource('notePendingNavStart');   // the fix's did-start-navigation note (absent before it)

const HOME = 'file:///app/newtab.html?theme=dark';
const typedUrl = (t) => 'https://example.test/' + t;

/** One tab whose guest is being made, built with HOME. `fate` says what the guest does with a src change. */
function world() {
  const reqs = [];              // every request the guest makes for a page: { url, by }
  const ctx = {
    window: { location: { href: 'file:///app/index.html' } }, URL,
    stripReady: true, stripWaiting: [], created: [],
    activeTab: null,
    getActiveTab() { return ctx.activeTab; },
    toNavigationUrl(t) { const s = String(t || '').trim(); return s ? typedUrl(s) : null; },
    isPhoneUrl() { return false; }, findPhoneTab() { return null; }, focusPhoneTab() {},
    isClaudeTab() { return false; }, isNativeTab() { return false; }, isKeptPhoneTab() { return false; },
    createTab(u) { ctx.created.push(u); },
    isViewUsable(tab) { return !!tab && !!tab.ready; },
    readCurrentUrl(tab) { return tab.viewEl.committed; },
  };
  vm.createContext(ctx);
  vm.runInContext(SRC.map((x) => x[1]).join('\n') + '\n' + (noteSrc || '') +
    '\nthis.navigateActiveTab = navigateActiveTab; this.takePendingNav = takePendingNav;' +
    (noteSrc ? ' this.notePendingNavStart = notePendingNavStart;' : ''), ctx);
  const tab = {
    id: 1, url: HOME, ready: false,
    viewEl: {
      src: HOME, committed: '', fate: 'drop',
      getAttribute(k) { return k === 'src' ? this.src : null; },
      setAttribute(k, v) {
        if (k !== 'src') return;
        this.src = v;
        if (this.fate === 'accept') { reqs.push({ url: v, by: 'src' }); ev.startNav(v, true); }
      },
      loadURL(u) { reqs.push({ url: u, by: 'loadURL' }); ev.startNav(u, true); return Promise.resolve(); },
    },
  };
  ctx.activeTab = tab;
  // what wireViewEvents does with the guest's events
  const ev = {
    startNav(url, main) { if (ctx.notePendingNavStart) ctx.notePendingNavStart(tab, { url, isMainFrame: main }); },
    domReady(onUrl) { tab.viewEl.committed = onUrl; tab.ready = true; ctx.takePendingNav(tab); },
  };
  return { ctx, tab, reqs, ev, typedReqs: (u) => reqs.filter((r) => r.url === u).length };
}

// 1. dropped: the guest comes up on HOME; the typed address is loaded once, at its dom-ready
{
  const w = world(); w.tab.viewEl.fate = 'drop';
  w.ctx.navigateActiveTab('a');
  w.ev.startNav(HOME, true);           // the guest's own first load
  w.ev.domReady(HOME);
  check(w.typedReqs(typedUrl('a')) === 1, 'dropped src change: the typed address is loaded exactly once (never lost)', w.reqs);
}
// 2. accepted but slow: the typed navigation has started; the OLD document reaches dom-ready first
{
  const w = world(); w.tab.viewEl.fate = 'accept';
  w.ctx.navigateActiveTab('b');
  w.ev.domReady(HOME);                 // HOME's document, still the committed one
  check(w.typedReqs(typedUrl('b')) === 1, 'accepted but slow src change: the typed address is requested exactly once (no second load at the old document\'s dom-ready)', w.reqs);
  w.ev.domReady(typedUrl('b'));        // the typed page arrives
  check(w.typedReqs(typedUrl('b')) === 1, '...and still once after the typed page\'s own dom-ready', w.reqs);
}
// 3. accepted, then a redirect: dom-ready on the redirect target, nothing more (6730054)
{
  const w = world(); w.tab.viewEl.fate = 'accept';
  w.ctx.navigateActiveTab('c');
  w.ev.domReady('https://login.example.test/after-redirect');
  check(w.typedReqs(typedUrl('c')) === 1, 'redirect: the typed address is requested once and the redirect target is left alone', w.reqs);
}
// 4. accepted, dom-ready on the typed page itself
{
  const w = world(); w.tab.viewEl.fate = 'accept';
  w.ctx.navigateActiveTab('d');
  w.ev.domReady(typedUrl('d'));
  check(w.typedReqs(typedUrl('d')) === 1, 'accepted and fast: requested once', w.reqs);
}
// 5. the guest is ready: loadURL once, nothing left waiting
{
  const w = world(); w.tab.ready = true; w.tab.viewEl.committed = HOME;
  w.ctx.navigateActiveTab('e');
  check(w.typedReqs(typedUrl('e')) === 1 && !w.tab.pendingNavUrl, 'a ready guest: loadURL once, nothing waits', w.reqs);
}
// 6. two addresses typed before dom-ready: only the last counts, once, in both fates
for (const fate of ['drop', 'accept']) {
  const w = world(); w.tab.viewEl.fate = fate;
  w.ctx.navigateActiveTab('f1');
  w.ctx.navigateActiveTab('f2');
  w.ev.domReady(HOME);
  check(w.typedReqs(typedUrl('f2')) === 1, fate + ', two addresses typed: the last one is loaded once', w.reqs);
}
// 7. a sub-frame navigation to the same address does not count as the typed one starting
{
  const w = world(); w.tab.viewEl.fate = 'drop';
  w.ctx.navigateActiveTab('g');
  w.ev.startNav(typedUrl('g'), false);   // an iframe of the built page, say
  w.ev.domReady(HOME);
  check(w.typedReqs(typedUrl('g')) === 1, 'a sub-frame navigation is not the typed one: the dropped address is still loaded once', w.reqs);
}
// 8. the note is wired: app.js listens for did-start-navigation on every guest
{
  const wired = /viewEl\.addEventListener\('did-start-navigation',[^\n]*\n?[^\n]*notePendingNavStart\(tab, /.test(app) ||
    /viewEl\.addEventListener\('did-start-navigation', \(event\) => \{[\s\S]{0,200}?notePendingNavStart\(tab, event\)/.test(app);
  check(wired, 'app.js wires did-start-navigation to notePendingNavStart in wireViewEvents');
}

console.log('typed-once: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
