'use strict';

/*
 * imgcache.js -- keeps the results page's pictures out of the HTTP disk cache.
 *
 * Quartz's own results page (search.html) loads every thumbnail and favicon from Brave's image
 * proxy, imgs.search.brave.com (bravesearch.js imageHref). Those pictures are held in memory
 * only: the renderer's own in-memory image cache while the page is open, never Chromium's HTTP
 * cache on disk (the profile's Cache folder).
 *
 * WHY A REQUEST HEADER, NOT A RESPONSE HEADER. The obvious move, rewriting the response to
 * `Cache-Control: no-store` in webRequest.onHeadersReceived, does not reach the disk cache: that
 * hook sees the response above Chromium's HTTP cache, after HttpCache::Transaction has already
 * decided to store it (and started writing it) from the headers it got off the wire. Request
 * headers are different: onBeforeSendHeaders changes them before the cache transaction starts,
 * and the cache reads them when it does. Chromium's cache bypasses itself entirely -- no read,
 * no write (LOAD_DISABLE_CACHE) --
 * for a request that carries If-Range (net/http/http_cache_util.cc kPassThroughHeaders). A server
 * MUST ignore If-Range on a request without a Range header (RFC 9110 section 13.1.5), so Brave's
 * proxy answers exactly as before. A request that does carry a Range is left alone (an image
 * request never does; If-Range would change what a range request means).
 *
 * The other reason: Electron allows ONE listener per webRequest event per session. On the
 * default session (where every <webview>, the results page included, lives) onHeadersReceived
 * belongs to the ad blocker (adblock-hooks.js), filtered to page and frame responses on purpose
 * so images never cost a main-process call. onBeforeSendHeaders belongs to main.js's
 * client-hint fix, which already runs for every request; it calls noStoreHeaders() inside its
 * own callback, the same way it calls Watch's embedReferer(). Nothing here registers a listener.
 *
 * SCOPE. Only https://imgs.search.brave.com/ (that exact host, default port), and only when the
 * request comes from Quartz's own search.html. A request whose page cannot be told is treated as
 * the results page's (no caching of Brave's proxy is the safe side); Brave's own website on any
 * other page caches as it always did.
 *
 * Pure: no Electron, tested in imgcache-harness.js.
 */

const PROXY_HOST = 'imgs.search.brave.com';
const PROXY_PREFIX = 'https://' + PROXY_HOST + '/';
const PAGE_FILE = 'search.html';
/** The header that makes Chromium's HTTP cache step aside, and its (never-matching) value. */
const BYPASS_HEADER = 'If-Range';
const BYPASS_VALUE = '"0"';

/** True for Brave's image proxy over https on its default port; false for anything else. */
function isProxyUrl(url) {
  if (typeof url !== 'string' || url.indexOf(PROXY_PREFIX) !== 0) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.host === PROXY_HOST && !u.username && !u.password;
  } catch { return false; }
}

/** True for Quartz's own results page: a bundled file:// page named search.html. */
function isSearchPageUrl(url, isBundledPage) {
  if (typeof url !== 'string' || !url) return false;
  if (typeof isBundledPage === 'function' && !isBundledPage(url)) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'file:') return false;
    const name = decodeURIComponent(u.pathname.split('/').pop() || '').toLowerCase();
    return name === PAGE_FILE;
  } catch { return false; }
}

/** The page a request comes from: its webContents' URL, else its frame's top URL, else ''. */
function pageOf(details) {
  try {
    const wc = details.webContents;
    if (wc && typeof wc.getURL === 'function') {
      const u = String(wc.getURL() || '');
      if (u) return u;
    }
    const f = details.frame;
    if (f && typeof f === 'object') {
      if (f.top && typeof f.top.url === 'string' && f.top.url) return f.top.url;
      if (typeof f.url === 'string' && f.url) return f.url;
    }
  } catch { /* a frame that went away mid-request */ }
  return '';
}

/** True when this request is one of the results page's pictures from Brave's proxy. */
function applies(details, isBundledPage) {
  if (!details || typeof details !== 'object' || !isProxyUrl(details.url)) return false;
  const method = String(details.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  const page = pageOf(details);
  return !page || isSearchPageUrl(page, isBundledPage);
}

function hasHeader(headers, name) {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === lower);
}

/**
 * Request headers for onBeforeSendHeaders. For a results-page picture from Brave's proxy: a copy
 * with If-Range added, so Chromium neither reads nor writes its disk cache for it. For anything
 * else, or a request with a Range header: the same object, untouched. Never throws.
 */
function noStoreHeaders(details, requestHeaders, isBundledPage) {
  try {
    const headers = requestHeaders && typeof requestHeaders === 'object' ? requestHeaders : null;
    if (!headers || !applies(details, isBundledPage)) return requestHeaders;
    if (hasHeader(headers, 'Range') || hasHeader(headers, BYPASS_HEADER)) return requestHeaders;
    const out = Object.assign({}, headers);
    out[BYPASS_HEADER] = BYPASS_VALUE;
    return out;
  } catch { return requestHeaders; }
}

module.exports = { PROXY_HOST, BYPASS_HEADER, BYPASS_VALUE, isProxyUrl, isSearchPageUrl, pageOf, applies, noStoreHeaders };
