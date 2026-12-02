require('./tools/lowcpu-optional.js');   // first: one capped browser at a time
// adblock-standin-e2e.js -- a $redirect stand-in really runs in a page, in a REAL hidden Quartz test
// instance (--test-profile --profile-name=zl-standin, off-screen, never focused).
//
//   node adblock-standin-e2e.js [--cdp=9468] [--profile=zl-standin] [--only=full,no-bypassCSP,...]
//
// The profile is seeded with a tiny engine whose resources hold test stand-ins (gtm.js and
// analytics.js shapes that define dataLayer / gtag / ga and call the page's callbacks, a noop.json
// and a noop.txt) and $redirect rules for /gtm.js, /analytics.js, /data.json and /data.txt. Local
// pages load them and report what happened on a beacon to the local server.
//
// Before the fix, Ghostery's adapter redirected to a data: URL, Chromium refused it, the script's
// onerror fired, no stand-in ran and the page's calls threw. Now (adblock-standins.js) the request
// goes to the quartz-standin: scheme and the same body is served from memory.
//
// Phases, one Quartz launch each:
//   full             every privilege on: plain page, strict-CSP page, an https page (a mapped host on
//                    a local TLS server; https -> quartz-standin: must be followed), fetch() + XHR
//                    redirects all work; and a page on another site asking for the stand-in URL it could compute
//                    from the public resource body (the old sha256 key) gets no 200
//   no-bypassCSP / no-corsEnabled   QUARTZ_TEST_STANDIN_DROP=<privilege> (test profiles only): the case that needs
//                    it must fail and the plain page must still work -- which is why it is there
//
// Kills only the processes it started (command line carries --profile-name=zl-standin), never /T.
// One summary line: "adblock-standin-e2e: N passed, M failed".
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { spawn, execFileSync } = require('child_process');
const { serve, Cdp, sleep, APP } = require('./tests/e2e-kit');
const { make: makeCert } = require('./tests/selfsigned');
const { OFFSCREEN_ARGS, startWatcher } = require('./testwatch');
const W = require('./adblock-build-worker');

const PROFILE = (process.argv.find((a) => a.startsWith('--profile=')) || '--profile=zl-standin').slice(10);
const PROFILE_DIR = path.join(os.tmpdir(), 'browser-test-profile-' + PROFILE);
const CDP = Number((process.argv.find((a) => a.startsWith('--cdp=')) || '--cdp=9468').slice(6));
const ONLY = ((process.argv.find((a) => a.startsWith('--only=')) || '').slice(7)).split(',').filter(Boolean);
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
    { name: 'quartz-noop.json', aliases: [], body: '{"standin":true}', contentType: 'application/json' },
    { name: 'quartz-noop.txt', aliases: [], body: 'standin-text', contentType: 'text/plain' },
  ],
  scriptlets: [],
});
const LIST = [
  '/gtm.js$script,redirect=googletagmanager_gtm.js',
  '/analytics.js$script,redirect=google-analytics_analytics.js',
  '/data.json$xhr,redirect=quartz-noop.json',
  '/data.txt$xhr,redirect=quartz-noop.txt',
].join('\n') + '\n';
// The key the first version derived from the body (sha256 of the data: URL, 32 hex): any page could compute it.
const OLD_KEY_URL = 'quartz-standin://s/' + crypto.createHash('sha256')
  .update('data:application/javascript;base64,' + Buffer.from(GTM_BODY).toString('base64')).digest('hex').slice(0, 32);

const report = 'function send() { new Image().src = "/report?d=" + encodeURIComponent(JSON.stringify(window.__r)); }';
function pageHtml(tag) {
  return '<!doctype html><title>' + tag + '</title>'
    + '<script>window.__r = { tag: ' + JSON.stringify(tag) + ', scripts: {} }; function rep(k, v) { window.__r.scripts[k] = v; }' + report + '</script>'
    + '<script src="/gtm.js?id=GTM-TEST" onload="rep(\'gtm\', \'load\')" onerror="rep(\'gtm\', \'error\')"></script>'
    + '<script src="/analytics.js" onload="rep(\'ga\', \'load\')" onerror="rep(\'ga\', \'error\')"></script>'
    + '<script>var done = {};'
    + 'try { ga("create", "UA-1-1", "auto"); ga("send", "pageview", { hitCallback: function () { done.hit = 1; } });'
    + ' gtag("event", "x"); dataLayer.push({ event: "y", eventCallback: function () { done.cb = 1; } }); window.__r.calls = "ok"; }'
    + ' catch (e) { window.__r.calls = "threw: " + e.message; }'
    + 'window.__r.done = done; window.__r.standin = window.__standin || []; send();</script>'
    + '<p>' + tag + '</p>';
}
// fetch() and XHR whose targets the engine redirects to noop stand-ins.
const FETCH_HTML = '<!doctype html><title>fetch</title><script>window.__r = { tag: "fetch" };' + report
  + 'fetch("/data.json").then(function (r) { return r.json(); }).then(function (j) { window.__r.fetch = j; }, function (e) { window.__r.fetch = "error: " + e.message; })'
  + '.then(function () { var x = new XMLHttpRequest(); x.open("GET", "/data.txt"); x.onload = function () { window.__r.xhr = x.status + " " + x.responseText; send(); };'
  + ' x.onerror = function () { window.__r.xhr = "error"; send(); }; x.send(); });</script><p>fetch</p>';
// Another site (localhost, not 127.0.0.1) asks for the URL it could compute from the public body.
const PROBE_HTML = '<!doctype html><title>probe</title><script>window.__r = { tag: "probe" };' + report
  + 'var U = ' + JSON.stringify(OLD_KEY_URL) + ';'
  + 'fetch(U).then(function (r) { window.__r.fetch = r.status; }, function (e) { window.__r.fetch = "error"; }).then(function () {'
  + ' var s = document.createElement("script"); s.src = U; s.onload = function () { window.__r.script = "load"; send(); };'
  + ' s.onerror = function () { window.__r.script = "error"; send(); }; document.head.appendChild(s); });</script><p>probe</p>';

const ok = (r) => !!r && r.scripts && r.scripts.gtm === 'load' && r.scripts.ga === 'load' && r.calls === 'ok'
  && JSON.stringify(r.standin) === '["gtm","ga"]' && r.done && r.done.hit === 1 && r.done.cb === 1;
const fetchOk = (r) => !!r && r.fetch && r.fetch.standin === true && r.xhr === '200 standin-text';

const PHASES = [
  { name: 'full', drop: '' },
  // supportFetchAPI and an Access-Control-Allow-Origin header were tried the same way and made no
  // difference (the redirected fetch() / XHR loaded without them), so the scheme has neither.
  { name: 'no-bypassCSP', drop: 'bypassCSP' },
  { name: 'no-corsEnabled', drop: 'corsEnabled' },
].filter((p) => !ONLY.length || ONLY.includes(p.name));

let server = null;
let tlsServer = null;
const reports = {};
// The https page: a real-looking host mapped onto the local TLS server (--host-resolver-rules), its
// throwaway in-memory certificate trusted by this test instance only, by key hash on its own command
// line (--ignore-certificate-errors-spki-list, see tests/selfsigned.js). No app code is involved.
const TLS_HOST = 'news.quartz-standin-test.example';
const cert = makeCert({ hosts: [TLS_HOST], days: 1 });
let tlsArgs = [];

async function phase(ph, BASE, PROBE_BASE, HTTPS_BASE) {
  let child = null, chrome = null, watcher = null;
  const tag = (t) => ph.name + ':' + t;
  try {
    for (const k of Object.keys(reports)) delete reports[k];
    try { fs.rmSync(PROFILE_DIR, { recursive: true, force: true }); } catch (e) { /* first run */ }
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    fs.writeFileSync(path.join(PROFILE_DIR, 'watch.json'), '{}');
    const seed = await W.buildEngine({ fetchImpl: async (u) => ({ ok: true, status: 200, headers: { get: () => 'text/plain' },
      text: async () => (u.endsWith('.json') ? RESOURCES : (u.endsWith('/easylist/easylist.txt') ? LIST : '! empty\n')) }) });
    fs.writeFileSync(path.join(PROFILE_DIR, 'adblock-engine.bin'), Buffer.from(seed.bytes));
    say(ph.name + ': seeded ' + seed.filters + ' filters; QUARTZ_TEST_STANDIN_DROP=' + (ph.drop || '(none)'));

    watcher = startWatcher((l) => say(l));
    await watcher.ready;
    const env = Object.assign({}, process.env, {
      QUARTZ_ADBLOCK_LIST_BASE: BASE + '/lists/',
      QUARTZ_ADBLOCK_REFRESH_DELAY: '600000',
      QUARTZ_TEST_STANDIN_DROP: ph.drop,
    });
    child = spawn(ELECTRON, ['.', '--remote-debugging-port=' + CDP, '--test-profile', '--profile-name=' + PROFILE, ...tlsArgs, ...OFFSCREEN_ARGS],
      { cwd: APP, stdio: 'ignore', env });
    let gone = false;
    const exitP = new Promise((r) => child.on('exit', () => { gone = true; r(); }));
    watcher.watch(child.pid);
    let ct = null;
    for (let i = 0; i < 200 && !ct && !gone; i++) {
      try { ct = (await (await fetch('http://127.0.0.1:' + CDP + '/json')).json()).find((x) => x.type === 'page' && /index\.html/.test(String(x.url))); } catch (e) { /* not up */ }
      if (!ct) await sleep(150);
    }
    if (!ct) throw new Error('the chrome page never came up' + (gone ? ' (the process exited)' : ''));
    chrome = await new Cdp(ct.webSocketDebuggerUrl).open();
    await chrome.waitFor('typeof createTab === "function" && Array.isArray(tabs) && tabs.length > 0 && !restoring && !!window.Shield', 30000);
    const s0 = await chrome.waitFor('window.api.adblock.state().then((s) => s.ready && s.enabled ? s : null)', 20000);
    check(!!s0 && s0.ready === true, tag('the seeded engine loads and blocking is on'), s0 && s0.lists);

    async function open(url, key) {
      await chrome.ev(`(() => { createTab(${JSON.stringify(url)}); return 1; })()`);
      for (let i = 0; i < 80 && !reports[key]; i++) await sleep(150);
      return reports[key] || null;
    }
    const plain = await open(BASE + '/page.html', 'plain');
    const csp = await open(BASE + '/csp.html', 'csp');
    const fx = await open(BASE + '/fetch.html', 'fetch');
    say(ph.name + ': plain ' + JSON.stringify(plain) + ' | csp ' + JSON.stringify(csp) + ' | fetch ' + JSON.stringify(fx));

    if (ph.name === 'full') {
      check(ok(plain), tag('plain page: both stand-ins load and run, the page\'s calls and callbacks work'), plain);
      // An https page: Chromium must follow https -> quartz-standin: for a page script.
      const sec = await open(HTTPS_BASE + '/secure.html', 'https');
      say(ph.name + ': https ' + JSON.stringify(sec));
      check(!!sec, tag('the https page itself loaded and reported back (certificate trusted by this test instance)'), sec);
      check(ok(sec), tag('https page: Chromium follows the https -> quartz-standin: redirect, both stand-ins run, calls and callbacks work'), sec);
      check(tlsServer.hits('/gtm.js') === 0 && tlsServer.hits('/analytics.js') === 0, tag('the https page\'s blocked scripts never reached its server'), { gtm: tlsServer.hits('/gtm.js'), ga: tlsServer.hits('/analytics.js') });
      check(ok(csp), tag('strict script-src CSP page: the same'), csp);
      check(fetchOk(fx), tag('fetch() and XHR redirected to noop stand-ins get them (200, the stand-in body)'), fx);
      check(server.hits('/gtm.js') === 0 && server.hits('/analytics.js') === 0 && server.hits('/data.json') === 0 && server.hits('/data.txt') === 0,
        tag('the blocked requests never reached the network'));
      const probe = await open(PROBE_BASE + '/probe.html', 'probe');
      check(!!probe, tag('the other site\'s probe page reported back'), probe);
      check(!!probe && probe.fetch !== 200 && probe.script === 'error', tag('another site asking for the stand-in URL computed from the public body gets no 200 and no script'), probe);
      const st = await chrome.ev('window.api.adblock.state()');
      const si = st && st.hooks && st.hooks.standins;
      check(!!si && si.rewritten >= 6 && si.served >= 6 && !si.off && si.refused === 0, tag('the hook stats count the stand-ins swapped and served'), si);
      await chrome.ev('window.Shield.open(), 1');
      const tip = await chrome.waitFor('(() => { const el = document.querySelector("#shield-panel .sh-status"); return el && /stand-in/.test(el.title) ? el.title : null; })()', 5000).catch(() => null);
      check(!!tip && /blocked scripts were swapped for a harmless stand-in/.test(tip), tag('the shield\'s hook line says stand-ins were swapped in'), tip);
    } else {
      check(ok(plain), tag('the plain page still works with ' + ph.drop + ' off'), plain);
      if (ph.drop === 'bypassCSP') {
        check(!!csp && !ok(csp) && csp.scripts.gtm === 'error' && csp.scripts.ga === 'error', tag('without bypassCSP the strict-CSP page refuses the stand-ins (onerror) -- why it is on'), csp);
      } else {
        check(!!fx && !fetchOk(fx), tag('without ' + ph.drop + ' the fetch() / XHR stand-ins fail -- why it is on'), fx);
      }
    }

    await chrome.ev('setTimeout(() => window.close(), 50), 1').catch(() => 0);
    chrome.close(); chrome = null;
    await Promise.race([exitP, sleep(20000)]);
    check(gone, tag('Quartz quit cleanly'));
    const v = watcher.verdict(); check(v.ok, tag(v.line)); watcher.stop(); watcher = null;
  } catch (e) {
    check(false, tag('HARNESS ERROR ' + ((e && e.stack) || e)));
  } finally {
    if (chrome) try { chrome.close(); } catch (e) { /* closed */ }
    const killed = killOurs();
    if (killed.length) say('killed leftover pids ' + killed.join(','));
    if (watcher) { const v = watcher.verdict(); check(v.ok, tag(v.line)); watcher.stop(); }
    await sleep(1200);
    for (let i = 0; i < 10; i++) { try { fs.rmSync(PROFILE_DIR, { recursive: true, force: true }); break; } catch (e) { await sleep(400); } }
  }
}

(async () => {
  try {
    const handler = (req, res, p) => {
      if (p.startsWith('/lists/')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(p.endsWith('.json') ? RESOURCES : (p.endsWith('/easylist/easylist.txt') ? LIST : '! empty\n'));
        return true;
      }
      const page = { '/page.html': pageHtml('plain'), '/csp.html': pageHtml('csp'), '/fetch.html': FETCH_HTML, '/probe.html': PROBE_HTML, '/secure.html': pageHtml('https') }[p];
      if (page) {
        const h = { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' };
        if (p === '/csp.html') h['Content-Security-Policy'] = "script-src 'self' 'unsafe-inline'";
        res.writeHead(200, h); res.end(page);
        return true;
      }
      if (p === '/report') {
        try { const d = JSON.parse(new URL(req.url, 'http://x').searchParams.get('d')); reports[d.tag] = d; } catch (e) { /* the check says nothing arrived */ }
        res.writeHead(204); res.end();
        return true;
      }
      if (p === '/gtm.js' || p === '/analytics.js') {
        // Only reached if the redirect did not happen: a script that sets a different marker.
        res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
        res.end('window.__standin = (window.__standin || []).concat("REAL ' + p + '");');
        return true;
      }
      if (p === '/data.json' || p === '/data.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end('REAL');
        return true;
      }
      return false;
    };
    server = await serve(handler);
    const BASE = 'http://127.0.0.1:' + server.port;
    const PROBE_BASE = 'http://localhost:' + server.port;
    // The same pages over TLS, counting its own hits.
    const tlsHits = new Map();
    const tls = https.createServer({ cert: cert.certPem, key: cert.keyPem }, (req, res) => {
      const p = String(req.url || '').split('?')[0];
      tlsHits.set(p, (tlsHits.get(p) || 0) + 1);
      try { if (handler(req, res, p)) return; } catch (e) { /* 404 below */ }
      if (!res.headersSent) { res.writeHead(404); res.end('no'); }
    });
    await new Promise((r) => tls.listen(0, '127.0.0.1', r));
    tlsServer = { hits: (p) => tlsHits.get(p) || 0, close: () => tls.close() };
    const HTTPS_BASE = 'https://' + TLS_HOST;
    tlsArgs = ['--host-resolver-rules=MAP ' + TLS_HOST + ':443 127.0.0.1:' + tls.address().port,
      '--ignore-certificate-errors-spki-list=' + cert.spkiSha256];
    say('server ' + BASE + ' (other site ' + PROBE_BASE + '; https ' + HTTPS_BASE + ' -> 127.0.0.1:' + tls.address().port + '); old computed key URL ' + OLD_KEY_URL);
    for (const ph of PHASES) await phase(ph, BASE, PROBE_BASE, HTTPS_BASE);
  } catch (e) {
    check(false, 'HARNESS ERROR ' + ((e && e.stack) || e));
  } finally {
    if (server) server.close();
    if (tlsServer) tlsServer.close();
    console.log(`adblock-standin-e2e: ${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
