require('./tools/lowcpu-optional.js');   // first: the CPU cap, when one is configured (tools/lowcpu-optional.js; none on a cloud runner)
// imgcache-e2e.js -- the results page's pictures from Brave's image proxy never reach Chromium's HTTP
// disk cache (imgcache.js, composed into main.js's one onBeforeSendHeaders), on a REAL Quartz test
// instance. Never the real Brave API or image proxy, never the user's profile.
//
//   node imgcache-e2e.js [--cdp 9586]
//
// 1. A mock Brave API (http, via QUARTZ_BRAVE_API, honoured for test profiles only) whose Images
//    answer points at unique https://imgs.search.brave.com/img/<run>-t<i>.svg thumbnails, and a
//    counting https server for that host (--host-resolver-rules maps it to 127.0.0.1). Its pictures
//    go out with CACHEABLE headers (Cache-Control: public, max-age=86400, ETag, Last-Modified), so
//    without the guard Chromium would store them. Every request is counted per path, with its
//    If-Range header.
// 2. TLS: a certificate made in memory for that host (tests/selfsigned.js) and
//    --ignore-certificate-errors-spki-list with its key's hash. NOT --ignore-certificate-errors:
//    Chromium never caches a response that had a certificate error, even one the flag let through,
//    so the control below could not pass with it. Under the SPKI list the response is a clean one.
// 3. An Images search in tab A; every thumbnail decodes. Tab A is closed (an https control tab keeps
//    the window up) so no file:// renderer is left, and the same search runs again in a new tab B,
//    in a new renderer (no file:// page is left to keep the old one alive): the renderer's own
//    memory cache has nothing to answer with, only the HTTP cache could. Every thumbnail must be asked for AGAIN (count 2), each time
//    with If-Range: "0".
// 4. CONTROL, the proof this test would fail if caching came back: a plain https page on the same
//    mapped host (not search.html, so the guard leaves it alone) loads one picture with the same
//    headers, in tab C; C is closed and the page loads again in a new tab D. The picture must come
//    from the cache the second time (count stays 1, no If-Range). So the detector and Chromium's
//    disk cache are live in this very profile.
// 5. Quit gracefully (window.close), so the cache backend flushes, then read every file under the
//    profile's Cache_Data folder(s) (Electron's default session: <userData>/Cache/Cache_Data):
//    no file may hold any results-page picture's path; at least one must hold the control's. No
//    cache folder at all is a FAIL with that reason, never a pass.
// Not launched under 2.5 GB free RAM (SKIP). tests/e2e-kit.js launches it (--test-profile with its
// own --profile-name, off-screen, watched), kills ONLY the process it started and deletes its temp
// profile after the scan. One summary line: "imgcache-e2e: N passed, M failed".
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { run, Cdp, sleep } = require('./tests/e2e-kit');
const F = require('./tests/brave-fixtures');
const { make: makeCert } = require('./tests/selfsigned');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const CDP_PORT = Number(opt('cdp', '9586'));
const HOST = 'imgs.search.brave.com';
const ORIGIN = 'https://' + HOST;
const GOOD = 'good-key-e2e-1c4e';
const Q = 'quartz crystal';
const N = 6;                                                   // few enough that every lazy tile is on screen
const TAG = 'qic' + process.pid.toString(36) + Date.now().toString(36);   // this run's paths, nowhere else
const THUMBS = Array.from({ length: N }, (_, i) => '/img/' + TAG + '-t' + i + '.svg');
const CTL_PAGE = '/ctl/' + TAG + '-page.html';
const CTL_PIC = '/ctl/' + TAG + '-pic.svg';

/* ---- the counting image server (https, for the mapped host) ------------------------------- */
const hits = new Map();          // path -> [{ ifRange, range, inm }]
const hitsOf = (p) => hits.get(p) || [];
function svg(p) {
  let h = 0; for (const c of p) h = (h * 31 + c.charCodeAt(0)) % 360;
  return '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300"><rect width="480" height="300" fill="hsl(' + h + ' 30% 40%)"/>'
    + '<circle cx="240" cy="150" r="80" fill="hsl(' + ((h + 180) % 360) + ' 30% 70%)"/></svg>';
}
const LAST_MODIFIED = new Date(Date.now() - 7 * 86400 * 1000).toUTCString();
function cacheablePicture(res, p) {
  const body = Buffer.from(svg(p), 'utf8');
  res.writeHead(200, {
    'Content-Type': 'image/svg+xml',
    'Content-Length': body.length,
    'Cache-Control': 'public, max-age=86400',
    'ETag': '"' + crypto.createHash('sha1').update(p).digest('hex').slice(0, 16) + '"',
    'Last-Modified': LAST_MODIFIED,
  });
  res.end(body);
}
function imageHandler(req, res) {
  const p = String(req.url || '').split('?')[0];
  if (!hits.has(p)) hits.set(p, []);
  hits.get(p).push({ ifRange: req.headers['if-range'] || null, range: req.headers.range || null, inm: req.headers['if-none-match'] || null });
  if (p === CTL_PAGE) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><meta charset="utf-8"><title>imgcache control</title><p>control</p><img id="ctl" alt="" src="' + CTL_PIC + '">');
    return;
  }
  if (/^\/(img|fav|ctl)\//.test(p) && /\.(svg|png|jpg)$/.test(p)) return cacheablePicture(res, p);
  res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end('no');
}

/* ---- the mock Brave API (http) -------------------------------------------------------------- */
const apiLog = [];
function imagesAnswer(q) {
  const a = F.images(q, N);
  let i = 0;
  for (const r of a.results) {
    const src = r.thumbnail && r.thumbnail.src;
    if (typeof src === 'string' && /^https:\/\/imgs\.search\.brave\.com\/img\/thumb\d+\.jpg$/.test(src)) r.thumbnail.src = ORIGIN + THUMBS[i++];
  }
  return a;
}
function apiHandler(req, res) {
  const u = new URL(req.url, 'http://x');
  const key = String(req.headers['x-subscription-token'] || '');
  apiLog.push({ path: u.pathname, q: u.searchParams.get('q') || '' });
  // no-store: the answer names every thumbnail, and must not be what a scan finds
  const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  if (!key.startsWith('good-')) return send(422, F.ERRORS.badKey());
  const q = u.searchParams.get('q') || '';
  if (u.pathname === '/res/v1/images/search') return send(200, imagesAnswer(q));
  if (u.pathname === '/res/v1/web/search') return send(200, F.web(q, 3));
  if (u.pathname === '/res/v1/news/search') return send(200, F.news(q));
  if (u.pathname === '/res/v1/videos/search') return send(200, F.videos(q));
  return send(404, F.error(404, 'NOT_FOUND', 'No such endpoint'));
}
const listen = (srv) => new Promise((r, j) => { srv.once('error', j); srv.listen(0, '127.0.0.1', () => r(srv.address().port)); });

/* ---- the profile's HTTP cache on disk -------------------------------------------------------- */
/** Every directory under root named `name` (no symlinks followed). */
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
/** { roots, files, bytes, found: Map(needle -> [file]) }: every file's bytes searched for each needle. */
function scanCache(profileDir, needles) {
  let roots = findDirs(profileDir, 'Cache_Data');                 // Chromium >= 93: <...>/Cache/Cache_Data
  if (!roots.length) roots = findDirs(profileDir, 'Cache');       // an older layout: the entries in Cache itself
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
run('imgcache-e2e', async ({ check, launch, say, profileDir }) => {
  const cert = makeCert({ hosts: [HOST], days: 2 });
  const imgSrv = https.createServer({ cert: cert.certPem, key: cert.keyPem }, imageHandler);
  const api = http.createServer(apiHandler);
  const imgPort = await listen(imgSrv);
  const apiPort = await listen(api);
  try {
    fs.rmSync(profileDir, { recursive: true, force: true });
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, 'brave-search.json'), JSON.stringify({ key: GOOD }));   // a fixture key in a temp profile
    say('images ' + ORIGIN + ' on :' + imgPort + ' (in-memory cert, SPKI ' + cert.spkiSha256.slice(0, 12) + '...), mock api :' + apiPort + ', paths ' + TAG);
    const q = await launch({
      cdp: CDP_PORT,
      env: { QUARTZ_BRAVE_API: 'http://127.0.0.1:' + apiPort + '/res/v1' },
      args: ['--host-resolver-rules=MAP ' + HOST + ' 127.0.0.1:' + imgPort, '--ignore-certificate-errors-spki-list=' + cert.spkiSha256],
    });
    const chrome = q.chrome;
    await chrome.waitFor('!!(window.Settings && window.api && window.api.braveSearch && typeof getActiveTab === "function" && getActiveTab())', 20000);
    await chrome.ev("Settings.set({ searchEngine: 'brave-api' }), 1");

    const guest = async (re, notIds) => {
      const t0 = Date.now();
      while (Date.now() - t0 < 15000) {
        try {
          const t = (await q.targets()).find((x) => x.type === 'webview' && re.test(String(x.url)) && !(notIds || []).includes(x.id));
          if (t) { const c = await new Cdp(t.webSocketDebuggerUrl).open(); c.targetId = t.id; return c; }
        } catch (e) { /* not listed yet */ }
        await sleep(120);
      }
      throw new Error('no webview target matching ' + re);
    };
    const omnibox = async (text) => {
      await chrome.ev(`(() => { const o = document.getElementById('omnibox'); o.focus(); o.value = ${JSON.stringify(text)};
        o.dispatchEvent(new Event('input', { bubbles: true }));
        o.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
      await chrome.ev('document.getElementById("omnibox").blur(), window.History && window.History.close && window.History.close(), 1').catch(() => 0);
    };
    const SEARCH_RE = /\/search\.html\?/;
    // The Images page with every tile's picture decoded: the paths it shows, else null (waited for).
    const DECODED = `(() => { const s = window.__searchState && window.__searchState();
      if (!s || s.kind !== 'images' || s.phase !== 'ok') return null;
      const im = [...document.querySelectorAll('#sr-results img')];
      return im.length >= ${N} && im.every((i) => i.complete && i.naturalWidth > 0) ? im.map((i) => new URL(i.currentSrc || i.src).pathname).sort() : null; })()`;
    /** In the active tab: search Q, then the Images tab; resolves to { page, paths }. */
    const imagesSearch = async (notIds) => {
      await omnibox(Q);
      const page = await guest(SEARCH_RE, notIds);
      await page.waitFor("(() => { const s = window.__searchState && window.__searchState(); return s && s.phase === 'ok' && !!document.querySelector('.sr-tab[data-kind=images]'); })()", 15000);
      await page.ev("document.querySelector('.sr-tab[data-kind=images]').click(), 1");
      const paths = await page.waitFor(DECODED, 20000).catch((e) => { say('images never all decoded: ' + e.message); return null; });
      return { page, paths };
    };
    const activeId = () => chrome.ev('getActiveTab().id');
    const closeTab = async (id) => { await chrome.ev('closeTab(' + JSON.stringify(id) + '), 1'); };
    const CTL_DECODED = "(() => { const i = document.getElementById('ctl'); return !!i && i.complete && i.naturalWidth > 0; })()";
    const openControl = async (notIds) => {
      const id = await chrome.ev('(createTab(' + JSON.stringify(ORIGIN + CTL_PAGE) + ') || {}).id');
      const c = await guest(new RegExp(CTL_PAGE.replace(/[.\/]/g, '\\$&')), notIds);
      const ok = await c.waitFor(CTL_DECODED, 15000).catch((e) => { say('control picture never decoded: ' + e.message); return false; });
      return { c, ok, id };
    };
    const expected = THUMBS.slice().sort();

    // ---- load 1: tab A, the Images results; control load 1: tab C ------------------------------
    const tabA = await activeId();
    const one = await imagesSearch([]);
    check(JSON.stringify(one.paths) === JSON.stringify(expected), 'load 1: the Images page shows all ' + N + ' thumbnails, every one decoded (naturalWidth > 0), from ' + ORIGIN, JSON.stringify(one.paths));
    const counts1 = THUMBS.map((p) => hitsOf(p).length);
    check(counts1.every((n) => n === 1), 'load 1: the mock was asked for each thumbnail once', counts1.join(','));
    const ctl1 = await openControl([]);
    check(ctl1.ok && hitsOf(CTL_PIC).length === 1, 'control load 1: a plain https page on the same host (not search.html) shows its picture, asked for once', 'decoded ' + ctl1.ok + ', count ' + hitsOf(CTL_PIC).length);
    // No file:// page left (tab C keeps the window): the next search gets a renderer of its own.
    one.page.close();
    await closeTab(tabA);
    await sleep(2500);

    // ---- load 2: a new tab B, the same Images results -----------------------------------------
    await chrome.ev('createTab(), 1');
    const two = await imagesSearch([one.page.targetId]);
    check(JSON.stringify(two.paths) === JSON.stringify(expected), 'load 2: a new tab, the same Images results, every thumbnail decoded again', JSON.stringify(two.paths));
    const counts2 = THUMBS.map((p) => hitsOf(p).length);
    check(counts2.every((n) => n === 2), 'load 2: EVERY thumbnail was asked for again (count 2): no HTTP cache hit for a results-page picture', THUMBS.map((p, i) => p.split('/').pop() + '=' + counts2[i]).join(' '));
    const thumbReqs = THUMBS.flatMap((p) => hitsOf(p));
    check(thumbReqs.length > 0 && thumbReqs.every((h) => h.ifRange === '"0"' && !h.range), 'every thumbnail request carried If-Range: "0" and no Range (the guard, as the server saw it)', JSON.stringify(thumbReqs.slice(0, 3)));
    const searchPaths = [...hits.keys()].filter((p) => /^\/(img|fav)\//.test(p));
    say('results-page pictures asked for: ' + searchPaths.length + ' paths (' + searchPaths.filter((p) => p.startsWith('/fav/')).length + ' favicons)');

    // ---- control load 2: tab C closed, a new tab D --------------------------------------------
    ctl1.c.close();
    await closeTab(ctl1.id);
    await sleep(2500);
    const ctl2 = await openControl([ctl1.c.targetId]);
    const ctlHits = hitsOf(CTL_PIC);
    check(ctl2.ok && ctlHits.length === 1, 'CONTROL: the same picture on a plain page, in a new tab, came from the HTTP cache (count stays 1): the cache is live in this profile, so a cache hit for a thumbnail would show',
      'decoded ' + ctl2.ok + ', count ' + ctlHits.length + (ctlHits.length > 1 ? ' (asked again: this profile is not caching it, so the thumbnail counts above prove nothing; a certificate error status is one cause)' : ''));
    check(ctlHits.length >= 1 && ctlHits.every((h) => !h.ifRange), 'CONTROL: the plain page\'s request carried no If-Range (the guard is for search.html only)', JSON.stringify(ctlHits));
    ctl2.c.close();
    two.page.close();

    // ---- quit gracefully, then read the cache on disk ----------------------------------------
    const quit = await q.quit();
    check(quit, 'Quartz quit gracefully (window.close), so the disk cache flushed');
    await sleep(1500);
    const needles = [...searchPaths, CTL_PIC];
    const scan = scanCache(profileDir, needles);
    say('cache scan: ' + (scan.roots.join(', ') || 'no cache folder') + ': ' + scan.files + ' files, ' + scan.bytes + ' bytes');
    check(scan.roots.length > 0 && scan.files > 0, 'the profile has an HTTP cache folder with files in it (Cache_Data)',
      scan.roots.length ? scan.roots.join(', ') + ' holds ' + scan.files + ' files' : 'no Cache_Data or Cache folder anywhere under the test profile: nothing to scan');
    const onDisk = searchPaths.filter((p) => scan.found.get(p).length);
    check(scan.files > 0 && searchPaths.length >= N && onDisk.length === 0, 'NO cache file holds any results-page picture\'s path (' + searchPaths.length + ' paths)',
      onDisk.length ? onDisk.slice(0, 4).map((p) => p + ' in ' + scan.found.get(p).slice(0, 2).join(' & ')).join('; ') : scan.files + ' files read');
    check(scan.found.get(CTL_PIC).length > 0, 'CONTROL: a cache file holds the control picture\'s path (a stored entry shows up in this scan)',
      scan.found.get(CTL_PIC).slice(0, 3).join(', ') || 'not found in ' + scan.files + ' files');
  } finally {
    try { imgSrv.close(); } catch (e) { /* closed */ }
    try { api.close(); } catch (e) { /* closed */ }
  }
});
