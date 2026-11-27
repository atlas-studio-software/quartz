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
    requests.push({ host: u.hostname, path: u.pathname, headers: (opts && opts.headers) || null });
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

  /* ---- 4. the sources ---- */
  const src = fs.readFileSync(path.join(ROOT, 'stocks.js'), 'utf8');
  check(!/yahoo/i.test(src), 'stocks.js names no yahoo host or path');
  check(!/user-agent/i.test(src), 'stocks.js sets no User-Agent');
  check(!/https?:\/\/(?!finnhub\.io\/)[a-z0-9.-]+/i.test(src.replace(/wss:\/\/ws\.finnhub\.io/g, '')), 'stocks.js has no URL but Finnhub\'s');
  check(stocksMod.parseYahooChart === undefined, 'the Yahoo parser is gone from the exports');
  const nt = fs.readFileSync(path.join(ROOT, 'newtab.js'), 'utf8');
  check(nt.includes('"No price history on Finnhub\'s free plan."'), 'newtab.js carries the exact note');
  check(/historyPath === 'denied'/.test(nt), 'newtab.js shows it when historyPath is denied');
  check(/if \(historyRefused\(\)\) \{ big\.geo = null; big\.read\.textContent = NO_HISTORY_PLAN; return; \}/.test(nt), 'the big chart shows the note instead of drawing');
  check(/emptyEl\.hidden = refused \? \(clearChart\(canvasEl\), false\) : drawChart\(/.test(nt), 'the tile chart shows the note instead of drawing');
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
