require('./tools/lowcpu-optional.js');   // first: one capped browser at a time
// adblock-standin-e2e.js -- a $redirect stand-in really runs in a page, in a REAL hidden Quartz test
// instance (--test-profile --profile-name=zl-standin, off-screen, never focused).
//
//   node adblock-standin-e2e.js [--cdp=9468] [--profile=zl-standin]
//
// The profile is seeded with a tiny engine whose resources hold two test stand-ins (gtm.js and
// analytics.js shapes: they define dataLayer / gtag / ga and call the page's callbacks) and two
// $redirect rules for /gtm.js and /analytics.js. A local page loads both and then calls ga(),
// gtag() and dataLayer.push(). It reports what happened on a beacon to the local server.
//
// Before the fix, Ghostery's adapter redirected to a data: URL, Chromium refused it, the script's
// onerror fired, no stand-in ran and the page's calls threw. Now (adblock-standins.js) the request
// goes to the quartz-standin: scheme and the same body is served from memory. A second page sends
// a strict script-src CSP that does not list the scheme: the stand-in must still run there.
//
// Kills only the processes it started (command line carries --profile-name=zl-standin), never /T.
// One summary line: "adblock-standin-e2e: N passed, M failed".
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { serve, Cdp, sleep, APP } = require('./tests/e2e-kit');
const { OFFSCREEN_ARGS, startWatcher } = require('./testwatch');
const W = require('./adblock-build-worker');

const PROFILE = (process.argv.find((a) => a.startsWith('--profile=')) || '--profile=zl-standin').slice(10);
const PROFILE_DIR = path.join(os.tmpdir(), 'browser-test-profile-' + PROFILE);
const CDP = Number((process.argv.find((a) => a.startsWith('--cdp=')) || '--cdp=9468').slice(6));
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'electron.exe');

let pass = 0, fail = 0;
function check(cond, label, detail) {
  if (cond) pass++; else fail++;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (detail !== undefined ? '  ' + String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 400) : ''));
}
const say = (l) => console.log('[e2e] ' + l);

function killOurs() {
  let out = '';
  try {
    out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -like '*--profile-name=" + PROFILE + "*' } | ForEach-Object { $_.ProcessId }"],
    { encoding: 'utf8' });
  } catch (e) { out = ''; }
  const pids = out.split(/\s+/).map(Number).filter((n) => n > 0);
  for (const pid of pids) { try { process.kill(pid); } catch (e) { /* gone */ } }
  return pids;
}

const GTM_BODY = '(function(){var w=window;w.__standin=(w.__standin||[]).concat("gtm");'
  + 'w.dataLayer=w.dataLayer||[];w.dataLayer.push=function(o){if(o&&typeof o.eventCallback==="function")o.eventCallback();return 1;};'
  + 'w.google_tag_manager={};w.gtag=w.gtag||function(){};})();';
const GA_BODY = '(function(){var w=window;w.__standin=(w.__standin||[]).concat("ga");'
  + 'var ga=function(){var a=arguments[arguments.length-1];if(a&&typeof a.hitCallback==="function")a.hitCallback();};'
  + 'ga.create=function(){return{get:function(){},set:function(){},send:function(){}}};ga.getAll=function(){return[]};'
  + 'ga.loaded=true;w.ga=ga;w.GoogleAnalyticsObject="ga";})();';
const RESOURCES = JSON.stringify({
  redirects: [
    { name: 'googletagmanager_gtm.js', aliases: [], body: GTM_BODY, contentType: 'application/javascript' },
    { name: 'google-analytics_analytics.js', aliases: ['analytics.js'], body: GA_BODY, contentType: 'application/javascript' },
  ],
  scriptlets: [],
});
const LIST = '/gtm.js$script,redirect=googletagmanager_gtm.js\n/analytics.js$script,redirect=google-analytics_analytics.js\n';

// The page: both scripts, then the calls a real page makes; the outcome goes out on a beacon.
function pageHtml(tag) {
  return '<!doctype html><title>' + tag + '</title>'
    + '<script>window.__r = { tag: ' + JSON.stringify(tag) + ', scripts: {} }; function rep(k, v) { window.__r.scripts[k] = v; }</script>'
    + '<script src="/gtm.js?id=GTM-TEST" onload="rep(\'gtm\', \'load\')" onerror="rep(\'gtm\', \'error\')"></script>'
    + '<script src="/analytics.js" onload="rep(\'ga\', \'load\')" onerror="rep(\'ga\', \'error\')"></script>'
    + '<script>var done = {};'
    + 'try { ga("create", "UA-1-1", "auto"); ga("send", "pageview", { hitCallback: function () { done.hit = 1; } });'
    + ' gtag("event", "x"); dataLayer.push({ event: "y", eventCallback: function () { done.cb = 1; } }); window.__r.calls = "ok"; }'
    + ' catch (e) { window.__r.calls = "threw: " + e.message; }'
    + 'window.__r.done = done; window.__r.standin = window.__standin || [];'
    + 'new Image().src = "/report?d=" + encodeURIComponent(JSON.stringify(window.__r));</script>'
    + '<p>' + tag + '</p>';
}

(async () => {
  let child = null, chrome = null, watcher = null, server = null;
  try {
    const reports = {};
    server = await serve((req, res, p) => {
      if (p.startsWith('/lists/')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(p.endsWith('.json') ? RESOURCES : (p.endsWith('/easylist/easylist.txt') ? LIST : '! empty\n'));
        return true;
      }
      if (p === '/page.html') {
        res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
        res.end(pageHtml('plain'));
        return true;
      }
      if (p === '/csp.html') {
        res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store',
          'Content-Security-Policy': "script-src 'self' 'unsafe-inline'" });
        res.end(pageHtml('csp'));
        return true;
      }
      if (p === '/report') {
        try {
          const d = JSON.parse(new URL(req.url, 'http://x').searchParams.get('d'));
          reports[d.tag] = d;
        } catch (e) { /* malformed: the check below says nothing arrived */ }
        res.writeHead(204); res.end();
        return true;
      }
      if (p === '/gtm.js' || p === '/analytics.js') {
        // Only reached if the redirect did not happen: a script that sets a different marker.
        res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
        res.end('window.__standin = (window.__standin || []).concat("REAL ' + p + '");');
        return true;
      }
      return false;
    });
    const BASE = 'http://127.0.0.1:' + server.port;
    say('server ' + BASE);

    /* ---- seed the profile with the test engine (fresh: no refresh during the run) ---- */
    try { fs.rmSync(PROFILE_DIR, { recursive: true, force: true }); } catch (e) { /* first run */ }
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    fs.writeFileSync(path.join(PROFILE_DIR, 'watch.json'), '{}');
    const seed = await W.buildEngine({ fetchImpl: async (u) => ({ ok: true, status: 200, headers: { get: () => 'text/plain' },
      text: async () => (u.endsWith('.json') ? RESOURCES : (u.endsWith('/easylist/easylist.txt') ? LIST : '! empty\n')) }) });
    fs.writeFileSync(path.join(PROFILE_DIR, 'adblock-engine.bin'), Buffer.from(seed.bytes));
    say('seeded ' + seed.filters + ' filters, ' + seed.bytes.length + ' bytes');

    /* ---- launch ---- */
    watcher = startWatcher((l) => say(l));
    await watcher.ready;
    const env = Object.assign({}, process.env, {
      QUARTZ_ADBLOCK_LIST_BASE: BASE + '/lists/',
      QUARTZ_ADBLOCK_REFRESH_DELAY: '600000',
    });
    child = spawn(ELECTRON, ['.', '--remote-debugging-port=' + CDP, '--test-profile', '--profile-name=' + PROFILE, ...OFFSCREEN_ARGS],
      { cwd: APP, stdio: 'ignore', env });
    let gone = false;
    const exitP = new Promise((r) => child.on('exit', () => { gone = true; r(); }));
    watcher.watch(child.pid);
    say('quartz pid ' + child.pid + ' on :' + CDP);
    let ct = null;
    for (let i = 0; i < 200 && !ct && !gone; i++) {
      try { ct = (await (await fetch('http://127.0.0.1:' + CDP + '/json')).json()).find((x) => x.type === 'page' && /index\.html/.test(String(x.url))); } catch (e) { /* not up */ }
      if (!ct) await sleep(150);
    }
    if (!ct) throw new Error('the chrome page never came up' + (gone ? ' (the process exited)' : ''));
    chrome = await new Cdp(ct.webSocketDebuggerUrl).open();
    await chrome.waitFor('typeof createTab === "function" && Array.isArray(tabs) && tabs.length > 0 && !restoring && !!window.Shield', 30000);
    const s0 = await chrome.waitFor('window.api.adblock.state().then((s) => s.ready && s.enabled ? s : null)', 20000);
    check(!!s0 && s0.ready === true, 'the seeded engine loads and blocking is on', s0 && s0.lists);

    /* ---- the two pages ---- */
    for (const [tag, file] of [['plain', '/page.html'], ['csp', '/csp.html']]) {
      await chrome.ev(`(() => { createTab(${JSON.stringify(BASE + file)}); return 1; })()`);
      for (let i = 0; i < 80 && !reports[tag]; i++) await sleep(150);
      const r = reports[tag];
      const where = tag === 'csp' ? ' (strict script-src CSP)' : '';
      check(!!r, 'the page reported back' + where, r);
      if (!r) continue;
      check(r.scripts.gtm === 'load' && r.scripts.ga === 'load', 'both redirected scripts load, no onerror' + where, r.scripts);
      check(JSON.stringify(r.standin) === '["gtm","ga"]', 'the stand-ins ran (their markers, not the real scripts\')' + where, r.standin);
      check(r.calls === 'ok', 'the page\'s ga() / gtag() / dataLayer.push() do not throw' + where, r.calls);
      check(r.done && r.done.hit === 1 && r.done.cb === 1, 'the page\'s hitCallback and eventCallback run' + where, r.done);
    }
    check(server.hits('/gtm.js') === 0 && server.hits('/analytics.js') === 0, 'the blocked scripts never reached the network',
      { gtm: server.hits('/gtm.js'), ga: server.hits('/analytics.js') });

    /* ---- the counters and the shield ---- */
    const st = await chrome.ev('window.api.adblock.state()');
    const si = st && st.hooks && st.hooks.standins;
    check(!!si && si.rewritten >= 4 && si.served >= 4 && !si.off && si.refused === 0, 'the hook stats count the stand-ins swapped and served', si);
    await chrome.ev('window.Shield.open(), 1');
    const tip = await chrome.waitFor('(() => { const el = document.querySelector("#shield-panel .sh-status"); return el && /stand-in/.test(el.title) ? el.title : null; })()', 5000).catch(() => null);
    check(!!tip && /blocked scripts were swapped for a harmless stand-in/.test(tip), 'the shield\'s hook line says stand-ins were swapped in', tip);

    /* ---- quit ---- */
    await chrome.ev('setTimeout(() => window.close(), 50), 1').catch(() => 0);
    chrome.close(); chrome = null;
    await Promise.race([exitP, sleep(20000)]);
    check(gone, 'Quartz quit cleanly');
    const v = watcher.verdict(); check(v.ok, v.line); watcher.stop(); watcher = null;
  } catch (e) {
    check(false, 'HARNESS ERROR ' + ((e && e.stack) || e));
  } finally {
    if (chrome) try { chrome.close(); } catch (e) { /* closed */ }
    const killed = killOurs();
    if (killed.length) say('killed leftover pids ' + killed.join(','));
    if (watcher) { const v = watcher.verdict(); check(v.ok, v.line); watcher.stop(); }
    if (server) server.close();
    await sleep(1200);
    for (let i = 0; i < 10; i++) { try { fs.rmSync(PROFILE_DIR, { recursive: true, force: true }); break; } catch (e) { await sleep(400); } }
    console.log(`adblock-standin-e2e: ${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
