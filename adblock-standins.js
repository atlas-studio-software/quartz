'use strict';

/*
 * adblock-standins.js -- the ad blocker's stand-in scripts, served from memory.
 *
 * A `$redirect=` rule swaps a blocked request for a harmless stand-in from the
 * engine's bundled resources (for example googletagmanager_gtm.js: a gtm.js
 * that defines dataLayer, ga and gtag and calls their callbacks, so a page that
 * calls them does not throw or hang). Ghostery's Electron adapter answers such
 * a request with `{ redirectURL: 'data:...' }`, and Chromium refuses a redirect
 * from a web page's request to a data: URL: the request fails, the stand-in
 * never runs, and the page breaks exactly as if the script were simply blocked.
 *
 * So the hook (adblock-hooks.js onBeforeRequest) hands the data: URL here, and
 * the request is redirected instead to `quartz-standin://s/<key>`: a scheme
 * Quartz registers as privileged (standard, secure, fetch, CORS, CSP bypass)
 * before the app is ready, and serves with session.protocol.handle from the
 * map below. What it serves is exactly the body the engine put in the data:
 * URL -- the engine's own bundled resources, nothing fetched, nothing read from
 * disk. A page can ask for a key itself, but it can only ever get back a body
 * the engine already chose to serve; an unknown key is a 404.
 *
 * Why a CSP bypass: a page that allows its analytics host in script-src does
 * not list this scheme, so without it the stand-in would be refused on exactly
 * the pages that most need it. The scheme serves nothing but those fixed bodies.
 *
 * If the scheme could not be registered, rewrite() answers { cancel: true }
 * (the request is blocked, which is what the data: redirect amounted to) and
 * says why once, through the reason the shield shows.
 */

const crypto = require('crypto');

const SCHEME = 'quartz-standin';
const PREFIX = SCHEME + '://s/';
/*
 * Registered with protocol.registerSchemesAsPrivileged before app 'ready' (main.js). Each is
 * needed, and adblock-standin-e2e.js shows it by switching it off in a test profile:
 *   standard        a normal origin and URL parsing, so the privileges below apply at all
 *   secure          an https page loads it without a mixed-content refusal
 *   bypassCSP       a page whose script-src lists only its analytics host still runs the stand-in
 *   supportFetchAPI a fetch() / XHR the engine redirects (noop.json, noop.txt) can load it
 *   corsEnabled     ...across origins (every page is a different origin from the scheme)
 * plus the Access-Control-Allow-Origin: * header on every answer, for the same fetch() / XHR.
 */
const PRIVILEGES = { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, bypassCSP: true };
// Test profiles only (main.js): QUARTZ_TEST_STANDIN_DROP=<names> switches privileges / 'acao' off.
const DROPPABLE = ['bypassCSP', 'supportFetchAPI', 'corsEnabled', 'acao'];
function dropList(raw) {
  return String(raw || '').split(',').map((s) => s.trim()).filter((s) => DROPPABLE.includes(s));
}
function privilegesWithout(drop) {
  const p = Object.assign({}, PRIVILEGES);
  for (const k of drop || []) if (k in p) p[k] = false;
  return p;
}
// The engine has well under a hundred redirect resources; the cap only guards a runaway.
const MAX_ENTRIES = 512;

/** data:<type>;base64,<b64> or data:<type>,<raw> (Ghostery's two shapes) -> { contentType, bytes } | null */
function parseDataUrl(u) {
  if (typeof u !== 'string' || u.slice(0, 5).toLowerCase() !== 'data:') return null;
  const comma = u.indexOf(',');
  if (comma < 0) return null;
  let meta = u.slice(5, comma);
  const body = u.slice(comma + 1);
  let bytes;
  if (/;base64$/i.test(meta)) {
    meta = meta.slice(0, -7);
    bytes = Buffer.from(body, 'base64');
  } else {
    bytes = Buffer.from(body, 'utf8');
  }
  return { contentType: meta || 'text/plain', bytes };
}

/**
 * The store behind the scheme.
 *   rewrite(response) -> the response Electron gets: a data: redirectURL becomes this scheme's URL
 *   serve(url)        -> { status, contentType, bytes } for protocol.handle
 *   setOff(reason)    -> the scheme could not be registered: rewrite() blocks instead, stats() says why
 *
 * Keys are random (16 bytes, per stored body, for the session), never derived from the body: the
 * map is shared by every site, so a key anyone could compute (a hash of the engine's public
 * resource) would let any page ask "has some site already been served stand-in X?" and read the
 * answer from 200 vs 404. Only a page whose request was redirected learns the URL. The same body
 * keeps its key (keyByDataUrl), so the map stays one entry per resource.
 *
 * opts.acao = false leaves the Access-Control-Allow-Origin header off (test profiles only).
 */
function createStandins(opts) {
  const acao = !(opts && opts.acao === false);
  const byKey = new Map();
  const keyByDataUrl = new Map();
  const stats = { rewritten: 0, served: 0, unknown: 0, refused: 0, off: '' };

  function put(dataUrl) {
    let key = keyByDataUrl.get(dataUrl);
    if (!key) {
      if (byKey.size >= MAX_ENTRIES) return '';
      const parsed = parseDataUrl(dataUrl);
      if (!parsed) return '';
      key = crypto.randomBytes(16).toString('hex');
      byKey.set(key, parsed);
      keyByDataUrl.set(dataUrl, key);
    }
    return PREFIX + key;
  }

  function rewrite(response) {
    const r = response && response.redirectURL;
    if (typeof r !== 'string' || r.slice(0, 5).toLowerCase() !== 'data:') return response;
    if (stats.off) { stats.refused++; return { cancel: true }; }
    const url = put(r);
    if (!url) { stats.refused++; return { cancel: true }; }
    stats.rewritten++;
    return Object.assign({}, response, { redirectURL: url });
  }

  function serve(url) {
    const s = String(url || '');
    const key = s.startsWith(PREFIX) ? s.slice(PREFIX.length).replace(/[?#].*$/, '') : '';
    const hit = key && byKey.get(key);
    if (!hit) {
      stats.unknown++;
      return { status: 404, contentType: 'text/plain', bytes: Buffer.from('no such stand-in') };
    }
    stats.served++;
    return { status: 200, contentType: hit.contentType, bytes: hit.bytes };
  }

  /** For protocol.handle: a Fetch Response. */
  function handler(request) {
    const out = serve(request && request.url);
    const headers = {
      'Content-Type': out.contentType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    };
    if (acao) headers['Access-Control-Allow-Origin'] = '*';
    return new Response(out.bytes, { status: out.status, headers });
  }

  function setOff(reason) { stats.off = String(reason || 'not available'); }

  return {
    rewrite, serve, handler, setOff,
    isStandin: (u) => typeof u === 'string' && u.startsWith(SCHEME + ':'),
    stats: () => Object.assign({ entries: byKey.size }, stats),
  };
}

module.exports = { createStandins, parseDataUrl, dropList, privilegesWithout, SCHEME, PREFIX, PRIVILEGES, DROPPABLE, MAX_ENTRIES };
