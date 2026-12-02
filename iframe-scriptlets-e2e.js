require('./tools/lowcpu-optional.js');   // first: one capped browser at a time
// iframe-scriptlets-e2e.js -- where the ad blocker's host-scoped scriptlets and hiding CSS run when a
// page has iframes, in a REAL hidden Quartz test instance (--test-profile --profile-name=zl-iframe).
//
//   node iframe-scriptlets-e2e.js [--cdp=9469] [--profile=zl-iframe]
//
// Two hosts are mapped onto one local server (--host-resolver-rules on the test instance's command
// line): top.quartz-iframe-test.example serves the page, frame.quartz-iframe-test.example a
// cross-origin iframe; the page also has a same-origin iframe. The seeded engine holds, for EACH
// host, one scriptlet (quartz-mark: pushes "<rule>@<hostname>" onto window.__qmarks) and one hiding
// rule (.ad-in-top / .ad-in-frame). Every document reports its marks and which of the two elements
// it hides, and the hook counters say how many injection requests came from a top frame vs a sub frame.
//
// Ghostery's adapter runs whatever a frame's request yields on event.sender, i.e. the TOP frame, so
// if an iframe ever asks, the frame host's scriptlet and CSS land in the top page. The checks pin
// that this never happens: the top page gets its own host's rules and never the frame host's.
// The numbers (who asked, what ran where) are printed on "[e2e] measure" lines.
//
// Kills only the processes it started (command line carries --profile-name=zl-iframe), never /T.
// One summary line: "iframe-scriptlets-e2e: N passed, M failed".
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { serve, Cdp, sleep, APP } = require('./tests/e2e-kit');
const { OFFSCREEN_ARGS, startWatcher } = require('./testwatch');
const W = require('./adblock-build-worker');

const PROFILE = (process.argv.find((a) => a.startsWith('--profile=')) || '--profile=zl-iframe').slice(10);
const PROFILE_DIR = path.join(os.tmpdir(), 'browser-test-profile-' + PROFILE);
const CDP = Number((process.argv.find((a) => a.startsWith('--cdp=')) || '--cdp=9469').slice(6));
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

const TOP = 'top.quartz-iframe-test.example';
const FRAME = 'frame.quartz-iframe-test.example';
const MARK = 'function quartzMark(rule) { try { (window.__qmarks = window.__qmarks || []).push(rule + "@" + location.hostname); } catch (e) { /* page closed */ } }';
const RESOURCES = JSON.stringify({ redirects: [], scriptlets: [
  { name: 'quartz-mark.js', aliases: ['quartz-mark'], body: MARK, dependencies: [], executionWorld: 'MAIN', requiresTrust: false },
] });
const LIST = [
  TOP + '##+js(quartz-mark, top-rule)',
  FRAME + '##+js(quartz-mark, frame-rule)',
  TOP + '##.ad-in-top',
  FRAME + '##.ad-in-frame',
].join('\n') + '\n';

// Every document: both elements, then (after the injections had time) its marks and what it hides.
function doc(tag, inner) {
  return '<!doctype html><title>' + tag + '</title><div class="ad-in-top">t</div><div class="ad-in-frame">f</div>' + (inner || '')
    + '<script>setTimeout(function () { var r = { tag: ' + JSON.stringify(tag) + ', host: location.hostname, marks: window.__qmarks || [],'
    + ' hidesTop: getComputedStyle(document.querySelector(".ad-in-top")).display === "none",'
    + ' hidesFrame: getComputedStyle(document.querySelector(".ad-in-frame")).display === "none" };'
    + ' new Image().src = "/report?d=" + encodeURIComponent(JSON.stringify(r)); }, 2500);</script>';
}

(async () => {
  let child = null, chrome = null, watcher = null, server = null;
  try {
    const reports = {};
    let port = 0;
    server = await serve((req, res, p) => {
      if (p.startsWith('/lists/')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(p.endsWith('.json') ? RESOURCES : (p.endsWith('/easylist/easylist.txt') ? LIST : '! empty\n'));
        return true;
      }
      const host = String(req.headers.host || '').split(':')[0];
      const send = (html) => { res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }); res.end(html); return true; };
      if (p === '/page.html' && host === TOP) {
        return send(doc('top', '<iframe src="http://' + FRAME + '/frame.html"></iframe><iframe src="/same.html"></iframe>'));
      }
      if (p === '/frame.html' && host === FRAME) return send(doc('cross-frame'));
      if (p === '/same.html' && host === TOP) return send(doc('same-frame'));
      if (p === '/report') {
        try { const d = JSON.parse(new URL(req.url, 'http://x').searchParams.get('d')); reports[d.tag] = d; } catch (e) { /* the check says nothing arrived */ }
        res.writeHead(204); res.end();
        return true;
      }
      return false;
    });
    port = server.port;
    say('server 127.0.0.1:' + port + ' as ' + TOP + ' and ' + FRAME);

    try { fs.rmSync(PROFILE_DIR, { recursive: true, force: true }); } catch (e) { /* first run */ }
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    fs.writeFileSync(path.join(PROFILE_DIR, 'watch.json'), '{}');
    const seed = await W.buildEngine({ fetchImpl: async (u) => ({ ok: true, status: 200, headers: { get: () => 'text/plain' },
      text: async () => (u.endsWith('.json') ? RESOURCES : (u.endsWith('/easylist/easylist.txt') ? LIST : '! empty\n')) }) });
    fs.writeFileSync(path.join(PROFILE_DIR, 'adblock-engine.bin'), Buffer.from(seed.bytes));
    say('seeded ' + seed.filters + ' filters');

    watcher = startWatcher((l) => say(l));
    await watcher.ready;
    const env = Object.assign({}, process.env, { QUARTZ_ADBLOCK_LIST_BASE: 'http://127.0.0.1:' + port + '/lists/', QUARTZ_ADBLOCK_REFRESH_DELAY: '600000' });
    const args = ['--host-resolver-rules=MAP ' + TOP + ' 127.0.0.1:' + port + ', MAP ' + FRAME + ' 127.0.0.1:' + port];
    child = spawn(ELECTRON, ['.', '--remote-debugging-port=' + CDP, '--test-profile', '--profile-name=' + PROFILE, ...args, ...OFFSCREEN_ARGS],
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
    check(!!s0 && s0.ready === true, 'the seeded engine loads and blocking is on', s0 && s0.lists);

    const before = (await chrome.ev('window.api.adblock.state()')).hooks.inject;
    await chrome.ev(`(() => { createTab(${JSON.stringify('http://' + TOP + '/page.html')}); return 1; })()`);
    for (let i = 0; i < 80 && !(reports.top && reports['cross-frame'] && reports['same-frame']); i++) await sleep(150);
    const after = (await chrome.ev('window.api.adblock.state()')).hooks.inject;
    const d = (k, w) => ((after[k] && after[k][w]) || 0) - ((before[k] && before[k][w]) || 0);
    const asked = { top: d('calls', 'top'), sub: d('calls', 'sub'), scriptsTop: d('scripts', 'top'), scriptsSub: d('scripts', 'sub') };
    say('measure: injection requests for this page: from the top frame ' + asked.top + ' (' + asked.scriptsTop + ' scripts), from sub frames '
      + asked.sub + ' (' + asked.scriptsSub + ' scripts); joined ' + after.joined + ', failed ' + after.failed);
    for (const t of ['top', 'cross-frame', 'same-frame']) {
      const r = reports[t];
      say('measure: ' + t + (r ? ' (' + r.host + '): scriptlets that ran here ' + JSON.stringify(r.marks) + '; hides .ad-in-top ' + r.hidesTop + ', .ad-in-frame ' + r.hidesFrame : ': no report'));
      check(!!r, t + ': the document reported back', r);
    }

    const top = reports.top;
    if (top) {
      check(top.marks.includes('top-rule@' + TOP), 'the top page runs its own host\'s scriptlet (the blocker works here)', top.marks);
      check(top.hidesTop === true, 'the top page hides its own host\'s element', top);
      check(!top.marks.some((m) => m.startsWith('frame-rule')), 'the frame host\'s scriptlet never runs in the top page', top.marks);
      check(top.hidesFrame === false, 'the frame host\'s hiding CSS never lands in the top page', top);
      check(top.marks.filter((m) => m === 'top-rule@' + TOP).length === 1, 'the top host\'s scriptlet runs in the top page once (the same-origin frame adds no second run there)', top.marks);
    }
    check(asked.top >= 1, 'the top frame asked the ad blocker for its rules', asked);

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
    console.log(`iframe-scriptlets-e2e: ${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
