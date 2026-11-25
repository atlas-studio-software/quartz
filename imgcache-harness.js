// imgcache-harness.js -- pure-node test for imgcache.js (run: node imgcache-harness.js): which
// requests skip the HTTP disk cache (Brave's image proxy, from the results page), the header that
// does it, and that main.js calls it inside the one onBeforeSendHeaders listener it already has.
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

console.log(`imgcache: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
