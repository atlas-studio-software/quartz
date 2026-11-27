require('./tools/lowcpu-optional.js');   // first: the CPU cap, when one is configured (tools/lowcpu-optional.js; none on a cloud runner)
// finnhub-cache-e2e.js -- Markets' Finnhub REST answers never reach Chromium's HTTP disk cache, and an
// older build's cached finnhub.io entries are cleared once at startup (stocks.js restInit and
// cleanCacheOnce), on a REAL Quartz test instance. Never the real Finnhub, never the user's profile.
//
//   node finnhub-cache-e2e.js [--cdp 9588]
//
// 1. A counting https server for finnhub.io and for a control host (--host-resolver-rules maps both
//    to 127.0.0.1; a certificate made in memory, trusted by --ignore-certificate-errors-spki-list,
//    NOT --ignore-certificate-errors, under which Chromium caches nothing). Every answer, the REST
//    ones included, goes out with CACHEABLE headers (Cache-Control: public, max-age=86400, ETag), so
//    only the request's own no-store keeps them out of the cache. The websocket is pointed at a
//    closed local port (QUARTZ_FINNHUB_WS, test profiles only), so it never leaves this machine.
// 2. Run 1. stocks.json holds a fixture key and the clean-up marker (as if it had run already). The
//    Home subscribes to Markets; the mock must see /quote and /stock/candle, each with the key in
//    X-Finnhub-Token and no token= in the URL. Then a tab loads a finnhub.io page (the SEED: a
//    stand-in for an older build's cached answer) and a tab loads a page on the control host; both
//    are closed again, so nothing reloads them on the next start. Graceful quit, then every file
//    under the profile's Cache_Data is read: no file may hold a REST path or the key; the seed and
//    the control MUST be there (the proof that finnhub.io answers are cacheable in this profile, so a
//    REST answer that had been stored would show).
// 3. Run 2, the same profile, with the marker removed from stocks.json (a profile from before this
//    build). Startup must clear the cache for finnhub.io and mark stocks.json; after a graceful quit
//    the seed is gone and the control host's page is still cached (finnhub.io only, never the whole
//    cache). Its quartz.log line is checked when the test profile keeps a quartz.log.
// Not launched under 2.5 GB free RAM (SKIP). tests/e2e-kit.js launches it (--test-profile with its
// own --profile-name, off-screen, watched), kills ONLY the process it started and deletes its temp
// profile afterwards. One summary line: "finnhub-cache-e2e: N passed, M failed".
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');
const { run, Cdp, sleep } = require('./tests/e2e-kit');
const { make: makeCert } = require('./tests/selfsigned');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const CDP_PORT = Number(opt('cdp', '9588'));
const HOST = 'finnhub.io';
const CTL_HOST = 'cachectl.quartz-e2e.test';
const KEY = 'fixturekey' + crypto.randomBytes(5).toString('hex');   // a fixture key, this run only
const TAG = 'qfc' + process.pid.toString(36) + Date.now().toString(36);   // this run's paths, nowhere else
const SEED = '/seed/' + TAG + '.html';
const CTL = '/ctl/' + TAG + '.html';
const REST_PATHS = ['/api/v1/quote', '/api/v1/stock/candle'];

/* ---- the counting https server (finnhub.io and the control host) ------------------------------- */
const hits = [];                 // { host, path, query, token }
const LAST_MODIFIED = new Date(Date.now() - 7 * 86400 * 1000).toUTCString();
function cacheable(res, type, body) {
  const buf = Buffer.from(body, 'utf8');
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': buf.length,
    'Cache-Control': 'public, max-age=86400',
    'ETag': '"' + crypto.createHash('sha1').update(body).digest('hex').slice(0, 16) + '"',
    'Last-Modified': LAST_MODIFIED,
  });
  res.end(buf);
}
function handler(req, res) {
  const u = new URL(req.url, 'https://' + (req.headers.host || HOST));
  const host = String(req.headers.host || '').replace(/:\d+$/, '');
  hits.push({ host, path: u.pathname, query: u.search, token: String(req.headers['x-finnhub-token'] || '') });
  const now = Math.floor(Date.now() / 1000);
  if (host === HOST && u.pathname === '/api/v1/quote') {
    return cacheable(res, 'application/json', JSON.stringify({ c: 101.5, d: 1.5, dp: 1.5, h: 102, l: 99, o: 100, pc: 100, t: now }));
  }
  if (host === HOST && u.pathname === '/api/v1/stock/candle') {
    return cacheable(res, 'application/json', JSON.stringify({ s: 'ok', t: [now - 120, now - 60], c: [100, 101] }));
  }
  if (host === HOST && u.pathname === SEED) {
    return cacheable(res, 'text/html; charset=utf-8', '<!doctype html><meta charset="utf-8"><title>seed</title><p>an older cached finnhub.io answer</p>');
  }
  if (host === CTL_HOST && u.pathname === CTL) {
    return cacheable(res, 'text/html; charset=utf-8', '<!doctype html><meta charset="utf-8"><title>control</title><p>control</p>');
  }
  res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end('no');
}
const listen = (srv) => new Promise((r, j) => { srv.once('error', j); srv.listen(0, '127.0.0.1', () => r(srv.address().port)); });

/* ---- the profile's HTTP cache on disk (as imgcache-e2e.js reads it) ---------------------------- */
function findDirs(root, name) {
  const out = [];
  const walk = (d, depth) => {
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of list) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const p = path.join(d, e.name);
      if (e.name === name) out.push(p);
      else if (depth < 6) walk(p, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}
function filesUnder(dir) {
  const out = [];
  const walk = (d) => {
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of list) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) walk(p);
      else if (e.isFile()) out.push(p);
    }
  };
  walk(dir);
  return out;
}
function scanCache(profileDir, needles) {
  let roots = findDirs(profileDir, 'Cache_Data');
  if (!roots.length) roots = findDirs(profileDir, 'Cache');
  const found = new Map(needles.map((n) => [n, []]));
  let files = 0, bytes = 0;
  for (const root of roots) {
    for (const f of filesUnder(root)) {
      let buf;
      try { buf = fs.readFileSync(f); } catch (e) { continue; }
      files++; bytes += buf.length;
      for (const n of needles) if (buf.indexOf(Buffer.from(n, 'latin1')) >= 0) found.get(n).push(path.relative(profileDir, f));
    }
  }
  return { roots: roots.map((r) => path.relative(profileDir, r) || '.'), files, bytes, found };
}

/* ---- the run --------------------------------------------------------------------------------- */
run('finnhub-cache-e2e', async ({ check, launch, say, profileDir }) => {
  const cert = makeCert({ hosts: [HOST, CTL_HOST], days: 2 });
  const srv = https.createServer({ cert: cert.certPem, key: cert.keyPem }, handler);
  const port = await listen(srv);
  const storeFile = path.join(profileDir, 'stocks.json');
  const readStore = () => { try { return JSON.parse(fs.readFileSync(storeFile, 'utf8')); } catch (e) { return null; } };
  const args = [
    '--host-resolver-rules=MAP ' + HOST + ' 127.0.0.1:' + port + ', MAP ' + CTL_HOST + ' 127.0.0.1:' + port,
    '--ignore-certificate-errors-spki-list=' + cert.spkiSha256,
  ];
  const env = { QUARTZ_FINNHUB_WS: 'ws://127.0.0.1:9' };   // a closed port: the socket fails here, never at Finnhub
  try {
    fs.rmSync(profileDir, { recursive: true, force: true });
    fs.mkdirSync(profileDir, { recursive: true });
    // A fixture key in a temp profile, and the marker, so run 1 leaves the seed alone.
    fs.writeFileSync(storeFile, JSON.stringify({ enabled: true, finnhubKey: KEY, symbols: ['SPY', 'QQQ'], selected: 'SPY', finnhubCacheCleanup: 1 }));
    say(HOST + ' and ' + CTL_HOST + ' on :' + port + ' (in-memory cert, SPKI ' + cert.spkiSha256.slice(0, 12) + '...), paths ' + TAG);

    /* ---- run 1 ---------------------------------------------------------------------------- */
    let q = await launch({ cdp: CDP_PORT, env, args });
    let chrome = q.chrome;
    await chrome.waitFor('!!(typeof getActiveTab === "function" && getActiveTab() && typeof createTab === "function")', 20000);

    const ACTIVE_NT = "(() => { const t = getActiveTab(); return !!t && t.kind === 'page' && isNewTabUrl(t.url); })()";
    if (!(await chrome.ev(ACTIVE_NT))) { await chrome.ev('createTab(newTabUrl()), 1'); await chrome.waitFor(ACTIVE_NT, 8000); }
    let home = null;
    for (let i = 0; i < 60 && !home; i++) {
      const ts = (await q.targets()).filter((t) => t.type === 'webview' && /newtab\.html/.test(String(t.url)));
      for (const t of ts) {
        const c = await new Cdp(t.webSocketDebuggerUrl).open();
        const ok = await c.ev("document.visibilityState === 'visible'").catch(() => false);
        if (ok) { home = c; break; }
        c.close();
      }
      if (!home) await sleep(200);
    }
    check(!!home, 'run 1: the Home guest is on screen');
    if (!home) return;
    // The page's own subscribe line, as newtab.js sends it (the Markets card may not be on this Home).
    await home.ev(`console.log('newtab:stocks ' + JSON.stringify({ action: 'subscribe' })), 1`);
    const restHits = () => hits.filter((h) => h.host === HOST && REST_PATHS.includes(h.path));
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      const r = restHits();
      if (r.some((h) => h.path === '/api/v1/quote') && r.some((h) => h.path === '/api/v1/stock/candle')) break;
      await sleep(250);
    }
    const rest = restHits();
    check(rest.some((h) => h.path === '/api/v1/quote') && rest.some((h) => h.path === '/api/v1/stock/candle'),
      'run 1: Markets asked the mapped finnhub.io for /quote and /stock/candle', rest.map((h) => h.path).join(',') || 'no REST request at all');
    check(rest.length > 0 && rest.every((h) => !/token=/i.test(h.query) && !h.query.includes(KEY)), 'run 1: no REST URL carried token= or the key', rest.map((h) => h.query.replace(/token=[^&]*/i, 'token=..')).slice(0, 4));
    check(rest.length > 0 && rest.every((h) => h.token === KEY), 'run 1: every REST request carried the key in X-Finnhub-Token', rest.map((h) => (h.token ? 'set' : 'missing')).join(','));
    await home.ev(`console.log('newtab:stocks ' + JSON.stringify({ action: 'unsubscribe' })), 1`).catch(() => 0);

    // The seed (finnhub.io) and the control (another host), each in its own tab, then closed.
    const visit = async (url) => {
      const id = await chrome.ev('(createTab(' + JSON.stringify(url) + ') || {}).id');
      const t1 = Date.now();
      let ok = false;
      while (Date.now() - t1 < 15000 && !ok) {
        ok = hits.some((h) => url.endsWith(h.path) && url.includes('//' + h.host + '/'));
        if (!ok) await sleep(200);
      }
      await sleep(1500);                                   // let the entry be written
      await chrome.ev('closeTab(' + JSON.stringify(id) + '), 1').catch(() => 0);
      return ok;
    };
    check(await visit('https://' + HOST + SEED), 'run 1: a tab loaded the finnhub.io seed page');
    check(await visit('https://' + CTL_HOST + CTL), 'run 1: a tab loaded the control host\'s page');
    await sleep(1000);
    check(await q.quit(), 'run 1: Quartz quit gracefully (window.close), so the disk cache flushed');
    await sleep(1500);

    const needles = [...REST_PATHS, KEY, SEED, CTL];
    let scan = scanCache(profileDir, needles);
    say('run 1 cache scan: ' + (scan.roots.join(', ') || 'no cache folder') + ': ' + scan.files + ' files, ' + scan.bytes + ' bytes');
    check(scan.roots.length > 0 && scan.files > 0, 'run 1: the profile has an HTTP cache folder with files in it (Cache_Data)', scan.roots.join(', ') || 'no Cache_Data or Cache folder under the test profile');
    for (const p of REST_PATHS) {
      check(scan.files > 0 && scan.found.get(p).length === 0, 'run 1: NO cache file holds ' + p + ' (the REST answers went out with no-store)', scan.found.get(p).slice(0, 3).join(', ') || scan.files + ' files read');
    }
    check(scan.files > 0 && scan.found.get(KEY).length === 0, 'run 1: NO cache file holds the key', scan.found.get(KEY).slice(0, 3).join(', ') || scan.files + ' files read');
    check(scan.found.get(SEED).length > 0, 'CONTROL run 1: the finnhub.io seed page IS cached (finnhub.io answers are cacheable here, and the marker kept the clean-up from running)', scan.found.get(SEED).join(', ') || 'not found in ' + scan.files + ' files');
    check(scan.found.get(CTL).length > 0, 'CONTROL run 1: the control host\'s page IS cached', scan.found.get(CTL).join(', ') || 'not found in ' + scan.files + ' files');

    /* ---- run 2: a profile from before this build (no marker) -------------------------------- */
    const st = readStore() || {};
    check(st.finnhubCacheCleanup === 1, 'run 1: stocks.json still holds the marker it started with', Object.keys(st));
    delete st.finnhubCacheCleanup;
    fs.writeFileSync(storeFile, JSON.stringify(st));
    q = await launch({ cdp: CDP_PORT, env, args });
    chrome = q.chrome;
    await chrome.waitFor('!!(typeof getActiveTab === "function" && getActiveTab())', 20000);
    const t2 = Date.now();
    let marked = false;
    while (Date.now() - t2 < 15000 && !marked) {
      marked = (readStore() || {}).finnhubCacheCleanup === 1;
      if (!marked) await sleep(250);
    }
    check(marked, 'run 2: startup ran the clean-up and marked stocks.json (finnhubCacheCleanup: 1)', readStore() ? Object.keys(readStore()) : 'no stocks.json');
    await sleep(1000);
    check(await q.quit(), 'run 2: Quartz quit gracefully');
    await sleep(1500);
    scan = scanCache(profileDir, needles);
    say('run 2 cache scan: ' + (scan.roots.join(', ') || 'no cache folder') + ': ' + scan.files + ' files, ' + scan.bytes + ' bytes');
    check(scan.files > 0 && scan.found.get(SEED).length === 0, 'run 2: the pre-seeded finnhub.io entry is GONE after start', scan.found.get(SEED).join(', ') || scan.files + ' files read');
    check(scan.found.get(CTL).length > 0, 'run 2: the control host\'s page is STILL cached (finnhub.io only, never the whole cache)', scan.found.get(CTL).join(', ') || 'not found in ' + scan.files + ' files');
    for (const p of REST_PATHS) check(scan.found.get(p).length === 0, 'run 2: still no cache file holds ' + p);

    const logs = findLogs(profileDir);
    const line = logs.map((f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return ''; } }).join('\n').split('\n').find((l) => /finnhub cache clean-up done \(https:\/\/finnhub\.io only\)/.test(l));
    if (logs.length) check(!!line, 'run 2: quartz.log says the clean-up was done', logs.map((f) => path.relative(profileDir, f)).join(', '));
    else say('no quartz.log under the test profile: the log line was not checked');
  } finally {
    try { srv.close(); } catch (e) { /* closed */ }
  }
});

/** Every quartz.log under the test profile (depth 3). */
function findLogs(root) {
  const out = [];
  const walk = (d, depth) => {
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of list) {
      const p = path.join(d, e.name);
      if (e.isFile() && /^quartz.*\.log$/.test(e.name)) out.push(p);
      else if (e.isDirectory() && !e.isSymbolicLink() && depth < 3) walk(p, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}
