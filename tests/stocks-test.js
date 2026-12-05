'use strict';
/*
 * tests/stocks-test.js -- Markets' data sources (stocks.js), under plain node.
 *
 * - Every request stocks.js makes goes through an injected fetch that records it; any request to a
 *   host matching /yahoo/i fails the run, in every scenario. Finnhub is the only service asked.
 * - A free key: /quote answers, /stock/candle is refused (403). History is asked ONCE for the key,
 *   never again (not on the next round, not on refresh, not on select), with exactly one log line
 *   and no per-request "http 403" line; historyPath is 'denied' in the push and in describe(); the
 *   live price and the day's numbers are still pushed. A new key asks again, once.
 * - A paid key: the candle answers and the series reaches the push; historyPath is 'finnhub'.
 * - The sources: no Yahoo host, no faked User-Agent in stocks.js; the new tab page shows the exact
 *   note "No price history on Finnhub's free plan." in the chart area when history is refused.
 * - The key on the wire: every REST request has cache: no-store and the key in X-Finnhub-Token, no URL
 *   carries token= or the key; the socket keeps ?token= (and only a given wsBase moves it).
 * - The cache clean-up: clearData({ dataTypes: [cache], origins: [https://finnhub.io] }) at startup, exactly
 *   once per profile (marked in stocks.json only once it resolved; a failure is said and retried at the next
 *   start; the marker write keeps the rest of stocks.json); never a whole-cache wipe.
 * - Settings carries the Finnhub terms hint word for word; README the reviewed Finnhub line.
 * Last line: "stocks: N passed, M failed".
 */
const fs = require('fs');
const path = require('path');
const stocksMod = require('../stocks.js');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

/** One session of stocks.js with fakes for the network, the socket, the clocks and a page. */
function session(answer) {
  const requests = [];
  const lines = [];
  const pushes = [];
  let t = Date.UTC(2026, 10, 25, 15, 0, 0);          // a Wednesday, 10:00 in New York: the market is open
  const repeats = [];
  const fetchFn = async (url, opts) => {
    const u = new URL(url);
    requests.push({ url: String(url), host: u.hostname, path: u.pathname, headers: (opts && opts.headers) || null, cache: opts ? opts.cache : undefined });
    const r = answer(u);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.json };
  };
  const st = stocksMod.create({
    netFetch: fetchFn,
    openSocket: () => null,                          // no socket: the REST path only
    safeStorage: { isEncryptionAvailable: () => false },
    keyLog: () => {},
    log: (...parts) => lines.push(parts.join(' ')),
    now: () => t,
    setTimer: () => 0, clearTimer: () => {},
    setRepeat: (fn) => { repeats.push(fn); return repeats.length; }, clearRepeat: () => {},
  });
  const page = {
    id: 1, isDestroyed: () => false, once: () => {},
    executeJavaScript: (code) => {
      const m = /^window\.__applyStocks && window\.__applyStocks\(([\s\S]*)\)$/.exec(code);
      if (m) pushes.push(JSON.parse(m[1]));
      return Promise.resolve();
    },
  };
  const settle = () => new Promise((r) => setTimeout(r, 0)).then(() => new Promise((r) => setImmediate(r)));
  async function round() {
    t += 10 * 60 * 1000;                             // past any poll spacing
    for (const fn of repeats.slice()) fn();
    for (let i = 0; i < 20; i++) await settle();
  }
  return { st, page, requests, lines, pushes, round, settle, advance: (ms) => { t += ms; } };
}

const quoteJson = (c) => ({ c, d: 1, dp: 0.5, h: c + 2, l: c - 2, o: c - 1, pc: c - 1, t: 1764082800 });
const isYahoo = (r) => /yahoo/i.test(r.host);
const candles = (rs) => rs.filter((r) => r.path === '/api/v1/stock/candle');

(async () => {
  /* ---- 1. a free key: the candle refusal is kept, said once ---- */
  {
    const s = session((u) => (u.pathname === '/api/v1/stock/candle' ? { status: 403, json: { error: 'You don\'t have access to this resource.' } }
      : u.pathname === '/api/v1/quote' ? { status: 200, json: quoteJson(500) } : { status: 404, json: null }));
    s.st.setKey('freekey0001');
    s.st.subscribe(s.page);
    await s.round();
    const n = stocksMod.DEFAULT_SYMBOLS.length;
    check(s.requests.filter((r) => r.path === '/api/v1/quote').length === n, 'free: one quote per symbol', s.requests.map((r) => r.path));
    check(candles(s.requests).length === 1, 'free: history asked once for the key, not once per symbol', candles(s.requests).length);
    check(s.st.state().historyPath === 'denied', 'free: historyPath is denied', s.st.state().historyPath);
    check(s.st.describe().historyPath === 'denied', 'free: describe() says denied');
    const refusals = s.lines.filter((l) => /candle refused/.test(l));
    check(refusals.length === 1, 'free: exactly one log line for the refusal', s.lines);
    check(!s.lines.some((l) => /http 403/.test(l)), 'free: no per-request "http 403" line', s.lines);
    const last = s.pushes[s.pushes.length - 1] || {};
    check(last.historyPath === 'denied', 'free: the push says historyPath denied', last.historyPath);
    check(Array.isArray(last.rows) && last.rows.length === n && last.rows.every((r) => r.last === 500 && r.prevClose === 499),
      'free: the live price and the day\'s numbers are still pushed', last.rows);
    check(last.series && Array.isArray(last.series.points) && last.series.points.length === 0, 'free: no history series');

    await s.round();
    await s.round();
    check(candles(s.requests).length === 1, 'free: two more rounds ask history no more', candles(s.requests).length);
    s.st.handleGuestLine(s.page, 'newtab:stocks {"action":"refresh"}');
    await s.round();
    s.st.handleGuestLine(s.page, 'newtab:stocks {"action":"select","symbol":"QQQ"}');
    for (let i = 0; i < 10; i++) await s.settle();
    check(candles(s.requests).length === 1, 'free: refresh and select do not ask the refused endpoint again', candles(s.requests).length);
    check(s.lines.filter((l) => /candle refused/.test(l)).length === 1, 'free: still one refusal line after more rounds');

    s.st.setKey('freekey0002');
    await s.round();
    check(candles(s.requests).length === 2, 'free: a new key asks once more (it may be a paid one)', candles(s.requests).length);
    check(s.st.state().historyPath === 'denied', 'free: the new key is refused and kept as denied');
    check(s.requests.length > 0 && !s.requests.some(isYahoo), 'free: no request to any yahoo host', s.requests.filter(isYahoo));
    check(s.requests.every((r) => r.host === 'finnhub.io'), 'free: every request went to finnhub.io', [...new Set(s.requests.map((r) => r.host))]);
    check(s.requests.every((r) => !r.headers || !Object.keys(r.headers).some((k) => /user-agent/i.test(k))), 'free: no User-Agent is set on any request');
    s.st.stop();
  }

  /* ---- 2. a paid key: Finnhub's candles draw the day ---- */
  {
    const t0 = 1764081000;
    const s = session((u) => (u.pathname === '/api/v1/stock/candle' ? { status: 200, json: { s: 'ok', t: [t0, t0 + 60, t0 + 120], c: [10, 11, 12] } }
      : u.pathname === '/api/v1/quote' ? { status: 200, json: quoteJson(12) } : { status: 404, json: null }));
    s.st.setKey('paidkey0001');
    s.st.subscribe(s.page);
    await s.round();
    check(s.st.state().historyPath === 'finnhub', 'paid: historyPath is finnhub', s.st.state().historyPath);
    check(candles(s.requests).length === stocksMod.DEFAULT_SYMBOLS.length, 'paid: history asked once per symbol', candles(s.requests).length);
    const last = s.pushes[s.pushes.length - 1] || {};
    check(last.series && last.series.points.length === 3 && last.series.points[2][1] === 12, 'paid: the series reaches the push', last.series);
    check(!s.requests.some(isYahoo), 'paid: no request to any yahoo host', s.requests.filter(isYahoo));
    s.st.stop();
  }

  /* ---- 3. a candle that fails (5xx, network) is not a refusal and falls back to nothing ---- */
  {
    const s = session((u) => (u.pathname === '/api/v1/stock/candle' ? { status: 502, json: null }
      : u.pathname === '/api/v1/quote' ? { status: 200, json: quoteJson(7) } : { status: 404, json: null }));
    s.st.setKey('somekey0001');
    s.st.subscribe(s.page);
    await s.round();
    await s.round();
    check(s.st.state().historyPath === 'unknown', 'a 502 is not a refusal: historyPath stays unknown', s.st.state().historyPath);
    check(candles(s.requests).length === stocksMod.DEFAULT_SYMBOLS.length, 'a 502: once per symbol per session, no retry loop', candles(s.requests).length);
    check(!s.requests.some(isYahoo), '502: no request to any yahoo host', s.requests.filter(isYahoo));
    s.st.stop();
  }

  /* ---- 5. the key on the wire: a header on REST, never the URL; no-store on every REST call ---- */
  {
    const t0 = 1764081000;
    const s = session((u) => (u.pathname === '/api/v1/stock/candle' ? { status: 200, json: { s: 'ok', t: [t0], c: [10] } }
      : u.pathname === '/api/v1/quote' ? { status: 200, json: quoteJson(10) } : { status: 404, json: null }));
    const KEY = 'wirekey0001';
    s.st.setKey(KEY);
    s.st.subscribe(s.page);
    await s.round();
    s.st.handleGuestLine(s.page, 'newtab:stocks {"action":"refresh"}');
    await s.round();
    s.st.setKey('wirekey0002');
    await s.round();
    const rest = s.requests;
    const quotesN = rest.filter((r) => r.path === '/api/v1/quote').length;
    check(rest.length > 0 && quotesN > 0 && candles(rest).length > 0, 'wire: quotes and candles were asked (the checks below are not vacuous)', { all: rest.length, quotes: quotesN, candles: candles(rest).length });
    check(rest.every((r) => !/token=/i.test(r.url)), 'wire: no REST URL carries token=', rest.filter((r) => /token=/i.test(r.url)).map((r) => r.path));
    check(rest.every((r) => !r.url.includes('wirekey')), 'wire: no REST URL carries the key in any form');
    check(rest.every((r) => r.cache === 'no-store'), 'wire: every REST request has cache: no-store', [...new Set(rest.map((r) => String(r.cache)))]);
    const hdr = (r) => (r.headers && r.headers['X-Finnhub-Token']) || '';
    check(rest.every((r) => hdr(r) === 'wirekey0001' || hdr(r) === 'wirekey0002'), 'wire: every REST request sends the key in X-Finnhub-Token', rest.map(hdr).map((h) => h ? h.slice(0, 4) + '..' : '(none)'));
    const firstNew = rest.findIndex((r) => hdr(r) === 'wirekey0002');
    check(firstNew > 0 && rest.slice(firstNew).every((r) => hdr(r) === 'wirekey0002'), 'wire: after a new key, every request sends the new key');
    check(rest.every((r) => r.headers && Object.keys(r.headers).length === 1), 'wire: the header is the only one stocks.js sets', rest.map((r) => Object.keys(r.headers || {})));
    s.st.stop();

    const init = stocksMod.restInit('k1', 'SIG');
    check(init.cache === 'no-store' && init.headers['X-Finnhub-Token'] === 'k1' && init.signal === 'SIG', 'restInit: no-store, the key header and the signal', init);
  }
  /* The socket keeps ?token= (Finnhub's websocket takes nothing else), and only a given wsBase moves it. */
  {
    const opened = [];
    const mk = (extra) => stocksMod.create(Object.assign({
      netFetch: async () => ({ ok: true, status: 200, json: async () => quoteJson(1) }),
      openSocket: (url) => { opened.push(url); return null; },
      safeStorage: { isEncryptionAvailable: () => false }, keyLog: () => {}, log: () => {},
      setTimer: () => 0, clearTimer: () => {}, setRepeat: () => 1, clearRepeat: () => {},
    }, extra || {}));
    const page = { id: 7, isDestroyed: () => false, once: () => {}, executeJavaScript: () => Promise.resolve() };
    const a = mk();
    a.setKey('sockkey01');
    a.subscribe(page);
    a.stop();
    const b = mk({ wsBase: 'ws://127.0.0.1:9' });
    b.setKey('sockkey02');
    b.subscribe(page);
    b.stop();
    check(opened[0] === 'wss://ws.finnhub.io?token=sockkey01', 'socket: wss://ws.finnhub.io?token=KEY, as before', opened[0] ? opened[0].replace(/token=.*/, 'token=..') : opened);
    check(opened[1] === 'ws://127.0.0.1:9?token=sockkey02', 'socket: a given wsBase (test profiles only, main.js) replaces the host', opened[1] ? opened[1].replace(/token=.*/, 'token=..') : opened);
  }

  /* ---- 6. the one-time cache clean-up: finnhub.io only, once per profile ---- */
  {
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocks-test-'));
    const file = path.join(dir, 'stocks.json');
    const readStore = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } };
    const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
    const calls = [];
    const logs = [];
    let behave = 'ok';
    // An error message that names a URL with a key in it: none of it may reach Settings or quartz.log.
    const LEAKY = 'clear failed for https://finnhub.io/api/v1/quote?symbol=X&token=abc';
    const sess = { defaultSession: { clearData: (opts) => {
      calls.push(JSON.parse(JSON.stringify(opts)));
      return behave === 'ok' ? Promise.resolve() : Promise.reject(new Error(LEAKY));
    } } };
    const app = { getPath: () => dir, whenReady: () => Promise.resolve(), on: () => {} };
    const mk = (extra) => stocksMod.create(Object.assign({
      app, session: sess, netFetch: async () => ({ ok: false, status: 0 }), openSocket: () => null,
      safeStorage: { isEncryptionAvailable: () => false }, keyLog: () => {}, log: () => {}, cacheLog: (l) => logs.push(l),
      setTimer: () => 0, clearTimer: () => {}, setRepeat: () => 1, clearRepeat: () => {},
    }, extra || {}));
    try {
      // An existing v0.1.2 profile: a key, a custom watchlist, the switch off. No marker yet.
      fs.writeFileSync(file, JSON.stringify({ enabled: false, finnhubKey: 'oldkey0001', symbols: ['MSFT', 'AMD'], selected: 'AMD' }));

      // A failing clear: said, not marked, tried again at the next start.
      behave = 'fail';
      const f1 = mk();
      await flush();
      check(calls.length === 1, 'clean-up: runs at startup (after whenReady), once', calls.length);
      check(!(readStore() || {}).finnhubCacheCleanup, 'clean-up: a failed clear is NOT marked done', readStore());
      const d1 = f1.describe().cacheCleanup || {};
      check(d1.state === 'failed' && d1.reason === 'error', 'clean-up: describe() says it failed, with the fixed reason "error" (for Settings)', d1);
      check(d1.note === 'Finnhub’s old answers could not be cleared from the cache (error). Quartz tries again at the next start.', 'clean-up: the Settings note is the reviewed sentence with the fixed reason', d1.note);
      const failLines = logs.slice();
      check(failLines.length === 1 && failLines[0] === 'finnhub cache clean-up failed (error); tried again at the next start', 'clean-up: the failure is one quartz.log line with the fixed reason', failLines);
      const leaks = [d1.note, d1.reason, ...failLines].filter((t) => /token=|abc|https:\/\//.test(String(t)));
      check(leaks.length === 0, 'clean-up: neither the Settings note nor the log line holds token=, abc or https:// (the error named a URL with a key)', leaks);
      f1.stop();

      // The next start: it succeeds and is marked.
      behave = 'ok';
      const s1 = mk();
      await flush();
      check(calls.length === 2, 'clean-up: the next start tries again', calls.length);
      const want = JSON.stringify({ dataTypes: ['cache'], origins: ['https://finnhub.io'] });
      check(calls.every((c) => JSON.stringify(c) === want), 'clean-up: every call is clearData({ dataTypes: [cache], origins: [https://finnhub.io] }) and nothing wider', calls);
      check(calls.every((c) => Array.isArray(c.origins) && c.origins.length === 1 && !('excludeOrigins' in c)), 'clean-up: never a whole-cache wipe (origins always given, one origin)');
      const after = readStore() || {};
      check(after.finnhubCacheCleanup === stocksMod.CACHE_CLEANUP_VERSION, 'clean-up: stocks.json is marked once it resolved', after);
      check(after.enabled === false && JSON.stringify(after.symbols) === '["MSFT","AMD"]' && after.selected === 'AMD' && after.finnhubKey === 'oldkey0001',
        'clean-up: the marker write keeps the switch, the watchlist, the selection and the key', Object.assign({}, after, { finnhubKey: after.finnhubKey ? '(kept)' : '(lost)' }));
      check((s1.describe().cacheCleanup || {}).state === 'done', 'clean-up: describe() says done');
      check(logs.some((l) => /clean-up done \(https:\/\/finnhub\.io only\)/.test(l)), 'clean-up: success is a quartz.log line', logs);
      check(!logs.some((l) => /oldkey/.test(l)), 'clean-up: no log line carries the key');
      check(await s1.cleanCacheOnce() === 'done-before' && calls.length === 2, 'clean-up: asked again in the same session, it does nothing', calls.length);
      s1.setKey('newkey0002');
      check((readStore() || {}).finnhubCacheCleanup === stocksMod.CACHE_CLEANUP_VERSION, 'clean-up: a later save (setKey) keeps the marker', readStore());
      s1.stop();

      // Every later start: never again.
      const s2 = mk();
      await flush();
      const s3 = mk();
      await flush();
      check(calls.length === 2, 'clean-up: two more starts do not clear again (exactly once per profile)', calls.length);
      s2.stop(); s3.stop();

      // A fresh profile (no stocks.json): it runs once and leaves a marked file.
      fs.rmSync(file, { force: true });
      const before = calls.length;
      const n1 = mk();
      await flush();
      const n2 = mk();
      await flush();
      check(calls.length === before + 1 && (readStore() || {}).finnhubCacheCleanup === 1, 'clean-up: a fresh profile clears once, then is marked', { calls: calls.length - before, store: readStore() });
      n1.stop(); n2.stop();

      // Two asks at once in one session share one clear.
      fs.rmSync(file, { force: true });
      const c0 = calls.length;
      const solo = mk({ app: { getPath: () => dir, on: () => {} } });   // no whenReady: only the explicit calls
      const both = await Promise.all([solo.cleanCacheOnce(), solo.cleanCacheOnce()]);
      check(calls.length === c0 + 1 && both[0] === 'cleared' && both[1] === 'cleared', 'clean-up: two concurrent asks make one clearData call', { calls: calls.length - c0, both });
      solo.stop();

      // No session.clearData at all: said, not marked.
      fs.rmSync(file, { force: true });
      logs.length = 0;
      const bare = mk({ session: { defaultSession: {} } });
      await flush();
      check((bare.describe().cacheCleanup || {}).state === 'failed' && !(readStore() || {}).finnhubCacheCleanup, 'clean-up: without session.clearData it says so and is not marked', bare.describe().cacheCleanup);
      check((bare.describe().cacheCleanup || {}).reason === 'not available', 'clean-up: its fixed reason is "not available"', bare.describe().cacheCleanup);
      check(logs.some((l) => l === 'finnhub cache clean-up not run (not available: no session.clearData); tried again at the next start'), 'clean-up: that is a quartz.log line too', logs);
      bare.stop();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /* The reason is one of three fixed words, whatever the error says, and never throws. */
  {
    const R = stocksMod.cleanupReasonOf;
    const timeoutErr = new Error('x'); timeoutErr.name = 'TimeoutError';
    const codeErr = new Error('connect'); codeErr.code = 'ETIMEDOUT';
    const evil = { get name() { throw new Error('boom'); } };
    const cases = [[new Error('https://finnhub.io/api/v1/quote?symbol=X&token=abc'), 'error'], [new Error('operation timed out'), 'timeout'],
      [timeoutErr, 'timeout'], [codeErr, 'timeout'], [undefined, 'error'], ['plain string', 'error'], [evil, 'error']];
    for (const [e, want] of cases) {
      let got, threw = null;
      try { got = R(e); } catch (err) { threw = err; }
      check(!threw && got === want, 'cleanupReasonOf gives ' + want, { got, threw: threw && threw.message });
    }
    check(Object.values(stocksMod.CLEANUP_REASONS).join('|') === 'not available|timeout|error', 'the fixed reasons are not available, timeout, error', stocksMod.CLEANUP_REASONS);
    check(Object.values(stocksMod.CLEANUP_REASONS).every((r) => !/token=|https:\/\//.test(stocksMod.cleanupNote(r))), 'no note built from a fixed reason holds token= or https://');
  }

  /* ---- 4. the sources ---- */
  const src = fs.readFileSync(path.join(ROOT, 'stocks.js'), 'utf8');
  check(!/yahoo/i.test(src), 'stocks.js names no yahoo host or path');
  check(!/user-agent/i.test(src), 'stocks.js sets no User-Agent');
  check(!/https?:\/\/(?!finnhub\.io(?![a-z0-9.-]))[a-z0-9.-]+/i.test(src.replace(/wss:\/\/ws\.finnhub\.io/g, '')), 'stocks.js has no URL but Finnhub\'s');
  check(stocksMod.parseYahooChart === undefined, 'the Yahoo parser is gone from the exports');
  const nt = fs.readFileSync(path.join(ROOT, 'newtab.js'), 'utf8');
  check(nt.includes('"No price history on Finnhub\'s free plan."'), 'newtab.js carries the exact note');
  check(/historyPath === 'denied'/.test(nt), 'newtab.js shows it when historyPath is denied');
  check(/if \(historyRefused\(\)\) \{ big\.geo = null; big\.read\.textContent = NO_HISTORY_PLAN; return; \}/.test(nt), 'the big chart shows the note instead of drawing');
  check(/emptyEl\.hidden = refused \? \(clearChart\(canvasEl\), false\) : drawChart\(/.test(nt), 'the tile chart shows the note instead of drawing');
  check(!/[?&]token=\$\{/.test(src.replace(/`\$\{wsBase\}\?token=\$\{encodeURIComponent\(store\.finnhubKey\)\}`/, '')), 'stocks.js builds token= only into the websocket URL');
  check(/sess\.clearData\(\{ dataTypes: CACHE_CLEANUP_OPTIONS\.dataTypes\.slice\(\), origins: CACHE_CLEANUP_OPTIONS\.origins\.slice\(\) \}\)/.test(src) && (src.match(/\.clearData\(/g) || []).length === 1,
    'stocks.js has one clearData call, always with the finnhub.io origins');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  check(/wsBase: process\.argv\.includes\('--test-profile'\) && process\.env\.QUARTZ_FINNHUB_WS/.test(mainSrc), 'main.js honours QUARTZ_FINNHUB_WS for test profiles only');
  const setSrc = fs.readFileSync(path.join(ROOT, 'settings.js'), 'utf8');
  const TERMS = "Finnhub's free plan is for personal, non-business use. Your key and the data are under Finnhub's terms (finnhub.io).";
  check(setSrc.includes('"' + TERMS + '"'), 'Settings carries the Finnhub terms hint word for word');
  check(/'set-hint set-stocks-terms',\s*\n\s*"Finnhub's free plan/.test(setSrc), 'the terms hint is a set-hint line in the Finnhub key field');
  check(/'set-note set-stocks-cache', String\(stkState\.cacheCleanup\.note\)\)/.test(setSrc) && !/cacheCleanup\.reason/.test(setSrc),
    'Settings shows main\'s note as it is and adds no reason of its own');
  check(!/only this PC|local only/i.test(setSrc), 'settings.js never says "only this PC" or "local only"');
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').replace(/\r\n/g, '\n').replace(/\n\s+/g, ' ');
  check(readme.includes("Finnhub (live stock prices; it gets the ticker symbols and your key (in a request header, and in the live feed's web address), and sees your IP address; Finnhub's terms say it may keep these requests in its logs)"),
    'README\'s privacy list carries the Finnhub line with the reviewed phrases');
  for (const f of ['main.js', 'preload.js', 'settings.js', 'newtab.js', 'newtab.html', 'index.html']) {
    check(!/yahoo/i.test(fs.readFileSync(path.join(ROOT, f), 'utf8')), f + ' names no yahoo host');
  }

  console.log('stocks: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.log('FAIL the harness threw: ' + ((err && err.stack) || err));
  console.log('stocks: ' + pass + ' passed, ' + (fail + 1) + ' failed');
  process.exit(1);
});
