// imgcache-harness.js -- pure-node test for imgcache.js (run: node imgcache-harness.js): which
// requests skip the HTTP disk cache (Brave's image proxy, from the results page), the header that
// does it, that main.js calls it inside the one onBeforeSendHeaders listener it already has, that the
// live half (imgcache-e2e.js) is there with its control and its disk scan, and tests/selfsigned.js.
// No Electron. One summary line: "imgcache: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const C = require('./imgcache');

let pass = 0, fail = 0;
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++; else { fail++; console.log('FAIL ' + name + '\n  got  ' + g + '\n  want ' + w); }
}
function ok(name, cond, detail) {
  if (cond) pass++; else { fail++; console.log('FAIL ' + name + (detail ? '  ' + detail : '')); }
}

const APP = 'file:///app/quartz/';
const bundled = (u) => typeof u === 'string' && u.toLowerCase().startsWith(APP);
const PAGE = APP + 'search.html?q=quartz&kind=images&theme=dark';
const wc = (url) => ({ getURL: () => url });
const req = (url, over) => Object.assign({ url, method: 'GET', resourceType: 'image', webContents: wc(PAGE) }, over || {});
const H = () => ({ Accept: 'image/avif,image/webp,*/*', 'User-Agent': 'Mozilla/5.0' });
const THUMB = 'https://imgs.search.brave.com/abc/rs:fit:500:0:0/g:ce/aHR0cHM6Ly9leGFtcGxl.jpg';

/* ---- the URL filter ---------------------------------------------------------------------- */
ok('proxy url: https on the proxy host', C.isProxyUrl(THUMB));
ok('proxy url: http is not', !C.isProxyUrl('http://imgs.search.brave.com/a.jpg'));
ok('proxy url: another port is not', !C.isProxyUrl('https://imgs.search.brave.com:444/a.jpg'));
ok('proxy url: a look-alike host is not', !C.isProxyUrl('https://imgs.search.brave.com.evil.example/a.jpg'));
ok('proxy url: a sub-domain is not', !C.isProxyUrl('https://x.imgs.search.brave.com/a.jpg'));
ok('proxy url: Brave\'s API host is not', !C.isProxyUrl('https://api.search.brave.com/res/v1/web/search?q=x'));
ok('proxy url: search.brave.com is not', !C.isProxyUrl('https://search.brave.com/images?q=x'));
ok('proxy url: credentials are not', !C.isProxyUrl('https://u:p@imgs.search.brave.com/a.jpg'));
ok('proxy url: non-strings are not', !C.isProxyUrl(null) && !C.isProxyUrl(42) && !C.isProxyUrl(''));

ok('search page: the bundled search.html', C.isSearchPageUrl(PAGE, bundled));
ok('search page: with a #hash', C.isSearchPageUrl(APP + 'search.html#x', bundled));
ok('search page: another bundled page is not', !C.isSearchPageUrl(APP + 'newtab.html', bundled));
ok('search page: a search.html outside the app is not', !C.isSearchPageUrl('file:///tmp/search.html', bundled));
ok('search page: a web page called search.html is not', !C.isSearchPageUrl('https://example.com/search.html', () => true));
ok('search page: Brave\'s own site is not', !C.isSearchPageUrl('https://search.brave.com/search?q=x', bundled));

eq('page of: webContents URL first', C.pageOf({ webContents: wc(PAGE), frame: { top: { url: 'https://x.example/' } } }), PAGE);
eq('page of: frame top URL when no webContents', C.pageOf({ frame: { top: { url: PAGE }, url: 'https://x.example/' } }), PAGE);
eq('page of: frame URL last', C.pageOf({ frame: { url: PAGE } }), PAGE);
eq('page of: nothing known', C.pageOf({}), '');
eq('page of: a throwing getURL is unknown, not a crash', C.pageOf({ webContents: { getURL: () => { throw new Error('destroyed'); } } }), '');

/* ---- scope ------------------------------------------------------------------------------- */
ok('applies: a results-page thumbnail', C.applies(req(THUMB), bundled));
ok('applies: a results-page favicon from the proxy', C.applies(req('https://imgs.search.brave.com/fav/x.png'), bundled));
ok('applies: page unknown -> still no disk cache for the proxy', C.applies(req(THUMB, { webContents: undefined }), bundled));
ok('scope: the proxy from any other page is left alone', !C.applies(req(THUMB, { webContents: wc('https://search.brave.com/images?q=x') }), bundled));
ok('scope: another bundled page is left alone', !C.applies(req(THUMB, { webContents: wc(APP + 'newtab.html') }), bundled));
ok('scope: another host from the results page is left alone', !C.applies(req('https://example.com/a.jpg'), bundled));
ok('scope: the API host is left alone', !C.applies(req('https://api.search.brave.com/res/v1/images/search?q=x'), bundled));
ok('scope: POST is left alone', !C.applies(req(THUMB, { method: 'POST' }), bundled));
ok('scope: no details', !C.applies(null, bundled) && !C.applies({}, bundled));

/* ---- the header rewrite ------------------------------------------------------------------ */
{
  const before = H();
  const out = C.noStoreHeaders(req(THUMB), before, bundled);
  eq('rewrite: If-Range added, the rest kept', out, Object.assign(H(), { 'If-Range': '"0"' }));
  ok('rewrite: a copy, the input untouched', out !== before && !('If-Range' in before));
  eq('rewrite: the header is If-Range (Chromium kPassThroughHeaders -> LOAD_DISABLE_CACHE)', [C.BYPASS_HEADER, C.BYPASS_VALUE], ['If-Range', '"0"']);
  ok('rewrite: never adds the Brave key or any credential', !Object.keys(out).some((k) => /subscription|authorization|cookie/i.test(k)));
}
{
  const other = H();
  ok('rewrite: another host -> the same object back', C.noStoreHeaders(req('https://example.com/a.jpg'), other, bundled) === other);
  const otherPage = H();
  ok('rewrite: the proxy from another page -> the same object back', C.noStoreHeaders(req(THUMB, { webContents: wc('https://search.brave.com/') }), otherPage, bundled) === otherPage);
  const ranged = Object.assign(H(), { range: 'bytes=0-99' });
  ok('rewrite: a Range request is left alone (If-Range would change its meaning)', C.noStoreHeaders(req(THUMB), ranged, bundled) === ranged);
  const has = Object.assign(H(), { 'if-range': '"abc"' });
  ok('rewrite: an If-Range already there is kept as sent', C.noStoreHeaders(req(THUMB), has, bundled) === has);
  ok('rewrite: no headers object -> passed back', C.noStoreHeaders(req(THUMB), undefined, bundled) === undefined);
  const odd = H();
  ok('rewrite: never throws (hostile details)', C.noStoreHeaders({ get url() { throw new Error('x'); } }, odd, bundled) === odd);
}

/* ---- wiring: main.js composes it into the one listener it already has -------------------- */
{
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const sendHeaders = (main.match(/onBeforeSendHeaders\(/g) || []).length;
  eq('main: still exactly one onBeforeSendHeaders registration', sendHeaders, 1);
  const fixAt = main.indexOf('function installClientHintFix(');
  const fixEnd = main.indexOf('\nfunction ', fixAt + 10);
  const fix = main.slice(fixAt, fixEnd);
  ok('main: the client-hint listener calls ImgCache.noStoreHeaders and sends its result', /ImgCache\.noStoreHeaders\(details, requestHeaders, isBundledPageUrl\)/.test(fix) && /callback\(\{ requestHeaders: sendHeaders \}\)/.test(fix));
  ok('main: requires ./imgcache', /require\('\.\/imgcache'\)/.test(main));
  ok('main: registers no onHeadersReceived of its own (the ad blocker owns it)', !/webRequest\.onHeadersReceived\(/.test(main));
  const hooks = fs.readFileSync(path.join(__dirname, 'adblock-hooks.js'), 'utf8');
  ok('adblock-hooks: its response hook is still for pages and frames only', /onHeadersReceived\(\{ urls: \['<all_urls>'\], types: FRAME_TYPES \}/.test(hooks));
}

/* ---- the live half: imgcache-e2e.js is there, has its control and its disk scan, and runs ------ */
{
  const file = path.join(__dirname, 'imgcache-e2e.js');
  const e2e = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  ok('e2e: imgcache-e2e.js exists', !!e2e);
  ok('e2e: its own profile and debugging port (tests/e2e-kit run/launch), not 9222', /require\('\.\/tests\/e2e-kit'\)/.test(e2e) && /run\('imgcache-e2e'/.test(e2e) && /opt\('cdp', '(\d+)'\)/.test(e2e) && !/'9222'/.test(e2e));
  ok('e2e: the mapped host answers https with an in-memory cert trusted by SPKI (not --ignore-certificate-errors)',
    /--host-resolver-rules=MAP ' \+ HOST/.test(e2e) && /--ignore-certificate-errors-spki-list=' \+ cert\.spkiSha256/.test(e2e) && !/'--ignore-certificate-errors'/.test(e2e) && /require\('\.\/tests\/selfsigned'\)/.test(e2e));
  ok('e2e: the pictures go out cacheable (public, max-age, ETag, Last-Modified)', /'Cache-Control': 'public, max-age=86400'/.test(e2e) && /'ETag'/.test(e2e) && /'Last-Modified'/.test(e2e));
  ok('e2e: load 2 must ask for every thumbnail again (count 2)', /counts2\.every\(\(n\) => n === 2\)/.test(e2e));
  ok('e2e: the CONTROL step (a plain page on the same host, count stays 1)', /CONTROL: the same picture on a plain page/.test(e2e) && /ctlHits\.length === 1/.test(e2e) && /openControl\(/.test(e2e));
  ok('e2e: a graceful quit before the scan', /await q\.quit\(\)/.test(e2e) && e2e.indexOf('await q.quit()') < e2e.indexOf('= scanCache(profileDir'));
  ok('e2e: the Cache scan (Cache_Data, every file read; none holds a thumbnail, one holds the control; no folder is a FAIL)',
    /findDirs\(profileDir, 'Cache_Data'\)/.test(e2e) && /fs\.readFileSync\(f\)/.test(e2e) && /onDisk\.length === 0/.test(e2e) && /scan\.found\.get\(CTL_PIC\)\.length > 0/.test(e2e) && /scan\.roots\.length > 0 && scan\.files > 0/.test(e2e));
  ok('e2e: its summary line', /run\('imgcache-e2e'/.test(e2e));
  const suite = fs.readFileSync(path.join(__dirname, 'tools', 'run-suite.js'), 'utf8');
  ok('e2e: in the run-suite manifest as an e2e', /\{ name: 'imgcache-e2e', file: 'imgcache-e2e\.js', e2e: true \}/.test(suite));
}

/* ---- tests/selfsigned.js: the e2e's certificate, made in memory ------------------------------ */
(async () => {
  const crypto = require('crypto');
  const https = require('https');
  const S = require('./tests/selfsigned');
  const c = S.make({ hosts: ['imgs.search.brave.com', 'second.example'], days: 2 });
  let x = null;
  try { x = new crypto.X509Certificate(c.certPem); } catch (e) { ok('cert: node parses it', false, e.message); }
  if (x) {
    ok('cert: node parses it, self-signed (subject = issuer)', x.subject === 'CN=imgs.search.brave.com' && x.issuer === x.subject);
    ok('cert: its signature verifies with its own key', x.verify(x.publicKey));
    eq('cert: subjectAltName names every host', x.subjectAltName, 'DNS:imgs.search.brave.com, DNS:second.example');
    ok('cert: valid now, for about the days asked', new Date(x.validFrom) <= new Date() && new Date(x.validTo) > new Date() && new Date(x.validTo) - new Date() < 3 * 86400 * 1000);
    eq('cert: spkiSha256 is base64 sha256 of its SubjectPublicKeyInfo', c.spkiSha256, crypto.createHash('sha256').update(x.publicKey.export({ type: 'spki', format: 'der' })).digest('base64'));
  }
  ok('cert: two makes, two keys', S.make({ hosts: ['a.example'] }).spkiSha256 !== c.spkiSha256);
  ok('cert: the private key is never written into the repo as text', !/PRIVATE KEY-----/.test(fs.readFileSync(path.join(__dirname, 'tests', 'selfsigned.js'), 'utf8')));
  // A real handshake that trusts ONLY this certificate, for the name the e2e maps.
  const srv = https.createServer({ cert: c.certPem, key: c.keyPem }, (req, res) => { res.writeHead(200); res.end('ok'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const got = await new Promise((resolve) => {
    const rq = https.get({ host: '127.0.0.1', port: srv.address().port, path: '/', servername: 'imgs.search.brave.com', ca: c.certPem, headers: { Host: 'imgs.search.brave.com' }, agent: false }, (res) => {
      const authorized = !!(res.socket && res.socket.authorized);
      let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b, authorized }));
    });
    rq.on('error', (e) => resolve({ error: e.message }));
    rq.setTimeout(5000, () => { rq.destroy(new Error('timed out')); });
  });
  srv.close();
  ok('cert: a TLS client trusting only it accepts it for imgs.search.brave.com', got.status === 200 && got.body === 'ok' && got.authorized, JSON.stringify(got));

  console.log(`imgcache: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.log('FAIL harness error ' + (e && e.stack || e));
  console.log(`imgcache: ${pass} passed, ${fail + 1} failed`);
  process.exit(1);
});
