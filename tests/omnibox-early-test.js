// tests/omnibox-early-test.js - an omnibox Enter typed before the tab strip exists.
//
// app.js init() defines everything (Settings, Keywords, getActiveTab) at once, but builds the
// strip only when loadSession() resolves: main's session read, up to SESSION_READ_TIMEOUT. An
// Enter in that window found no active tab and navigateActiveTab() returned without a word
// (the CI flake in bravesearch-e2e: the omnibox search right after startup never navigated).
// This runs the REAL navigateActiveTab from app.js in a vm with a stub tab model and pins that
// the Enter now waits for the strip (stripWaiting) and lands once it is up.
// One summary line: "omnibox-early: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8').replace(/\r\n/g, '\n');

/** The source of one top-level function, by brace matching from its header. */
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

const nav = fnSource('navigateActiveTab');
check(!!nav, 'app.js has navigateActiveTab');

/** A sandbox with a tab model of our own; navigateActiveTab is the real one. */
function sandbox() {
  const ctx = {
    activeTab: null, created: [], loaded: [],
    stripReady: false, stripWaiting: [],
    getActiveTab() { return ctx.activeTab; },
    toNavigationUrl(t) { const s = String(t || '').trim(); return s ? 'file:///app/search.html?q=' + encodeURIComponent(s) : null; },
    isPhoneUrl() { return false; }, findPhoneTab() { return null; }, focusPhoneTab() {},
    isClaudeTab() { return false; }, isNativeTab() { return false; }, isKeptPhoneTab() { return false; },
    createTab(url) { ctx.created.push(url); },
    isViewUsable(tab) { return !!tab && tab.usable; },
    encodeURIComponent,
  };
  vm.createContext(ctx);
  vm.runInContext(nav + '\nthis.navigateActiveTab = navigateActiveTab;', ctx);
  // stripReady / stripWaiting are app.js's own `let`s; the sandbox's globals stand in for them.
  return ctx;
}

{
  const c = sandbox();
  c.navigateActiveTab('quartz crystal');
  check(c.stripWaiting.length === 1 && c.created.length === 0, 'before the strip: the Enter waits in stripWaiting, nothing navigates yet', { waiting: c.stripWaiting.length });
  // openStrip() runs, the restored (or Home) tab is in front, releaseStripWaiting() runs the queue
  const tab = { url: 'file:///app/newtab.html', usable: true, viewEl: { loadURL(u) { c.loaded.push(u); return Promise.resolve(); }, setAttribute() {} } };
  c.activeTab = tab;
  c.stripReady = true;
  const queued = c.stripWaiting.splice(0);
  queued.forEach((run) => run());
  check(tab.url === 'file:///app/search.html?q=quartz%20crystal' && c.loaded[0] === tab.url, 'once the strip is up: the tab in front navigates to the search', { url: tab.url, loaded: c.loaded });
  check(c.created.length === 0, 'no extra tab is made');
}
{
  const c = sandbox();
  c.stripReady = true;
  c.navigateActiveTab('lunar eclipse');
  check(c.created.length === 1 && /lunar%20eclipse/.test(c.created[0]) && c.stripWaiting.length === 0, 'strip up but empty: the search gets a tab of its own, never dropped', c.created);
}
{
  const c = sandbox();
  c.stripReady = true;
  c.navigateActiveTab('   ');
  check(c.created.length === 0 && c.stripWaiting.length === 0, 'an empty Enter does nothing (as before)');
}
{
  // both search e2es wait before they type: search-page-e2e for the first tab, bravesearch-e2e for the
  // strip itself (stripReady, which flips once init() has wired the bar and built the strip)
  const waits = { 'bravesearch-e2e.js': 'stripReady === true', 'search-page-e2e.js': '!!getActiveTab()' };
  for (const [f, wait] of Object.entries(waits)) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    check(src.indexOf(wait) > 0, f + ': waits (' + wait + ') before it types in the omnibox');
  }
}

console.log('omnibox-early: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
