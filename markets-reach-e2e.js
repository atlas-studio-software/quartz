require('./tools/lowcpu-optional.js');   // first: one capped browser at a time (2026-09-17)
// markets-reach-e2e.js -- a long watchlist on the Home's Markets card at L stays reachable, end to end,
// in a REAL hidden Quartz test instance (tests/e2e-kit.js: --test-profile, off-screen, watched from
// before launch), its window content exactly 1536x864. No key and no network: every host name but
// this machine resolves to nothing.
//
//   node markets-reach-e2e.js [--cdp 9597] [--symbols 12]
//
// L is never capped: it is the head, the chart box, one 32 px line per watchlist symbol and the foot,
// 204 + 32 x n (MARKETS.md). With twelve symbols that is 588 px in the right column, under whatever
// else is there, so the Home must let the user reach all of it: the page scrolls (or the card fits),
// and nothing clips the card or pushes it off the page where no scroll can reach.
//
// How: the size goes through the real path (Settings.setMarketsSize('l') in the chrome); the quotes are
// a fixed payload handed to the Home guest's window.__applyStocks, the very function main's own push
// calls (stocks.js pushTo), in the shape stocks.js snapshot() builds. Then, in the normal view and in
// Customize mode, every part that must stay usable is brought on screen the way a user would, with
// real mouse-wheel input on the Home (CDP Input.dispatchMouseEvent), and must then be:
//   - inside the Home's viewport, whole;
//   - the top-most thing at its centre (elementFromPoint), so nothing covers it;
//   - inside the document (its top not above the page's start, its foot not past the scroll height),
//     and inside every clipping ancestor (overflow hidden / clip) it has.
// Normal view: the card's head, its last line, the + and the foot ("As of ..."). Customize mode: the
// card's edit-box x and each of the S / M / L buttons. (Other pieces overlapping in Customize mode
// are out of scope here; homelayout-harness.js owns the layout rules.)
//
// Kills ONLY the process it started and deletes its temp profile. One summary line:
// "markets-reach-e2e: N passed, M failed".
'use strict';
const { run, Cdp, sleep } = require('./tests/e2e-kit');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const PORT = Number(opt('cdp', '9597'));
const W = 1536, H = 864;
const NO_NET = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'];

/* ---- the fixture: a twelve-symbol watchlist, plausible, fixed and obviously not live ----------- */
const ALL = [
  ['SPY', 594.32, 591.14], ['QQQ', 512.87, 508.85], ['NVDA', 141.95, 143.22], ['TSLA', 352.56, 344.15],
  ['AAPL', 234.12, 234.65], ['MSFT', 418.22, 415.06], ['AMZN', 207.61, 205.18], ['GOOGL', 168.44, 169.02],
  ['META', 571.33, 566.9], ['AMD', 138.15, 136.48], ['NFLX', 902.4, 897.12], ['INTC', 24.11, 24.36],
];
const N = Math.max(1, Math.min(ALL.length, Number(opt('symbols', '12')) || 12));
const QUOTES = ALL.slice(0, N);
const L_H = 204 + 32 * N;   // MARKETS.md: 16 - 4 + 28 + 12 + 92 + 8 + n x 32 + 8 + 28 + 16

function applyFixtureExpr() {
  return '(() => { const Q = ' + JSON.stringify(QUOTES) + ', now = Date.now();' +
    ' const path = (prev, last, n, k) => { const out = []; for (let i = 0; i < n; i++) { const f = i / (n - 1);' +
    '   out.push(+(prev + (last - prev) * f + Math.sin(f * Math.PI * (3 + k)) * Math.abs(last - prev) * 0.35 + Math.sin(f * 37 + k) * prev * 0.0008).toFixed(2)); } out[n - 1] = last; return out; };' +
    ' const rows = Q.map(([symbol, last, prev], k) => ({ symbol, last, change: +(last - prev).toFixed(2), changePct: +((last - prev) / prev * 100).toFixed(2), prevClose: prev, t: now - 4000, spark: path(prev, last, 40, k) }));' +
    ' const day = path(Q[0][2], Q[0][1], 240, 0);' +
    ' const payload = { enabled: true, hasKey: true, keyState: "", market: "open", socket: "live", offline: false, historyPath: "finnhub", lastTickAt: now - 4000, selected: Q[0][0], rows,' +
    '   series: { symbol: Q[0][0], prevClose: Q[0][2], points: day.map((c, i) => [now - (day.length - 1 - i) * 60000, c]) } };' +
    ' if (typeof window.__applyStocks !== "function") return "no __applyStocks"; window.__applyStocks(payload); return "applied"; })()';
}

/**
 * Where one element is, in the Home guest: its rect, whether it is whole in the viewport and the
 * top-most thing at its centre, whether it sits inside the document and inside every ancestor that
 * clips, and the scroller that would bring it on screen. `find` is a guest expression for the element.
 */
function probeExpr(find) {
  return '(() => { const el = ' + find + '; if (!el || !el.getClientRects().length) return null;' +
    ' const r = el.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;' +
    ' const cx = r.left + r.width / 2, cy = r.top + r.height / 2;' +
    ' const top = cx >= 0 && cy >= 0 && cx < vw && cy < vh ? document.elementFromPoint(cx, cy) : null;' +
    ' const se = document.scrollingElement || document.documentElement;' +
    ' const clips = [];' +
    ' for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {' +
    '   const cs = getComputedStyle(p); if (!/hidden|clip/.test(cs.overflowY + cs.overflowX)) continue;' +
    '   const q = p.getBoundingClientRect(); const inside = r.top >= q.top - 0.5 && r.bottom <= q.bottom + 0.5 && r.left >= q.left - 0.5 && r.right <= q.right + 0.5;' +
    '   if (!inside) clips.push((p.id ? "#" + p.id : p.tagName.toLowerCase() + "." + String(p.className).split(" ")[0]) + " " + cs.overflowX + "/" + cs.overflowY); }' +
    ' const hs = getComputedStyle(document.documentElement), bs = getComputedStyle(document.body);' +
    ' const vpY = hs.overflowY !== "visible" ? hs.overflowY : bs.overflowY;' +
    ' return { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, vw, vh,' +
    '   inView: r.top >= -0.5 && r.left >= -0.5 && r.bottom <= vh + 0.5 && r.right <= vw + 0.5,' +
    '   hit: !!top && (top === el || el.contains(top)), at: top ? (top.id ? "#" + top.id : top.tagName.toLowerCase() + "." + String(top.className).split(" ")[0]) : null,' +
    '   docTop: Math.round((r.top + se.scrollTop) * 10) / 10, docBottom: Math.round((r.bottom + se.scrollTop) * 10) / 10, scrollH: se.scrollHeight, scrollTop: se.scrollTop, viewportOverflowY: vpY, clips }; })()';
}

run('markets-reach-e2e', async ({ check, launch, say }) => {
  // The window content exactly W x H (tools/look-shots.js: relaunched once, grown by the difference,
  // if Windows clamped it).
  let q = null, inner = null, ask = [W, H];
  for (let attempt = 0; attempt < 2; attempt++) {
    q = await launch({ cdp: PORT, args: NO_NET, env: { QUARTZ_TEST_WINDOW_SIZE: ask[0] + 'x' + ask[1], QUARTZ_TEST_WINDOW_EXACT: '1' } });
    await q.chrome.waitFor('innerWidth === ' + W + ' && innerHeight === ' + H, 5000).catch(() => null);
    inner = await q.chrome.ev('[innerWidth, innerHeight]');
    if (inner[0] === W && inner[1] === H) break;
    if (attempt === 0) {
      say('asked ' + ask.join('x') + ', the content is ' + inner.join('x') + ': relaunching grown by the difference');
      ask = [ask[0] + (W - inner[0]), ask[1] + (H - inner[1])];
      await q.quit();
    }
  }
  const chrome = q.chrome;
  check(inner[0] === W && inner[1] === H, 'the window content is ' + W + 'x' + H, inner.join('x'));

  // The Home alone in front.
  const ACTIVE_NT = "(() => { const t = getActiveTab(); return !!t && t.kind === 'page' && isNewTabUrl(t.url); })()";
  if (!(await chrome.ev(ACTIVE_NT))) { await chrome.ev('createTab(newTabUrl()), 1'); await chrome.waitFor(ACTIVE_NT, 8000); }
  await chrome.ev('(() => { const keep = getActiveTab(); for (const t of tabs.slice()) if (t !== keep && !isKeptPhoneTab(t)) closeTab(t.id); return tabs.length; })()').catch(() => 0);

  let guest = null;
  for (let i = 0; i < 60 && !guest; i++) {
    const ts = (await q.targets()).filter((t) => t.type === 'webview' && /newtab\.html/.test(String(t.url)));
    for (const t of ts) {
      const c = await new Cdp(t.webSocketDebuggerUrl).open();
      const ok = await c.ev("document.visibilityState === 'visible' && !!document.getElementById('mod-stocks') && typeof window.__applyStocks === 'function'").catch(() => false);
      if (ok) { guest = c; break; }
      c.close();
    }
    if (!guest) await sleep(200);
  }
  check(!!guest, 'the Home guest is on screen');
  if (!guest) return;
  guest.callMs = 15000;
  const gv = await guest.ev('[document.documentElement.clientWidth, document.documentElement.clientHeight]');
  say('the Home guest\'s viewport is ' + gv.join('x'));

  // L through the real path, then twelve symbols on the card.
  await chrome.ev("Settings.setMarketsSize('l')");
  const sized = await guest.waitFor("(() => { const s = window.__marketsSize && window.__marketsSize(); const r = document.getElementById('mod-stocks'); return s && s.confirmed === 'l' && !s.waiting && r && r.getAttribute('data-size') === 'l' ? s : null; })()", 8000).catch((e) => ({ error: e.message }));
  check(!sized.error, 'Settings.setMarketsSize(l) reached the Home: the card is L', sized.error || sized);
  const applied = await guest.ev(applyFixtureExpr()).catch((e) => e.message);
  const shown = await guest.waitFor("(() => { const r = document.getElementById('mod-stocks'); if (!r || r.hidden || r.getAttribute('data-state') !== 'live') return null; const lis = Array.from(r.querySelectorAll('#stk-rows > li')).filter((li) => li.getClientRects().length); return lis.length === " + N + " && lis[" + (N - 1) + "].querySelector('.stk-last').textContent !== '--' ? lis.length : null; })()", 6000).catch((e) => ({ error: e.message }));
  check(applied === 'applied' && shown === N, 'the card shows all ' + N + ' symbols (data-state live)', applied + ' ' + JSON.stringify(shown));
  await sleep(900);   // past the card's paint floor (PAINT_MS 500)

  /** Real wheel input on the Home at (x, y), then wait for the scroll to settle. */
  async function wheel(x, y, dy) {
    const before = await guest.ev('(document.scrollingElement || document.documentElement).scrollTop');
    await guest.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy });
    let last = before, still = 0;
    for (let i = 0; i < 40 && still < 3; i++) {
      await sleep(60);
      const now = await guest.ev('(document.scrollingElement || document.documentElement).scrollTop');
      still = now === last ? still + 1 : 0; last = now;
    }
    return { before, after: last };
  }
  /** Bring `find` on screen with the wheel (the way a user would), then judge it. */
  async function reach(find, label) {
    let p = await guest.ev(probeExpr(find)).catch((e) => ({ error: e.message }));
    const wheels = [];
    for (let i = 0; i < 8 && p && !p.error && !p.inView; i++) {
      const dy = p.y < 0 ? p.y - 24 : (p.y + p.h) - p.vh + 24;
      // Over the element's column, at a height inside the viewport (the Home itself takes the wheel).
      const wx = Math.min(Math.max(p.x + p.w / 2, 4), p.vw - 4), wy = Math.round(p.vh / 2);
      const w = await wheel(wx, wy, Math.round(dy));
      wheels.push(Math.round(dy) + ':' + w.before + '->' + w.after);
      p = await guest.ev(probeExpr(find)).catch((e) => ({ error: e.message }));
      if (w.after === w.before) break;   // the wheel moved nothing: no scroll brings it closer
    }
    say(label + ': ' + JSON.stringify(p) + (wheels.length ? ' wheel ' + wheels.join(' ') : ''));
    if (!p || p.error) { check(false, label + ': found on the Home', p && p.error); return null; }
    check(p.docTop >= -0.5 && p.docBottom <= p.scrollH + 0.5, label + ': inside the page (not above its start, not past its scroll height)', { docTop: p.docTop, docBottom: p.docBottom, scrollH: p.scrollH });
    check(p.clips.length === 0, label + ': no ancestor clips it', p.clips);
    check(p.inView, label + ': on screen, whole' + (wheels.length ? ', after scrolling with the wheel' : ''), { y: p.y, h: p.h, vh: p.vh, x: p.x, w: p.w, vw: p.vw, wheel: wheels });
    check(p.hit, label + ': nothing covers it (it is the top-most thing at its centre)', p.at);
    return p;
  }
  const home = (expr) => '(() => { window.scrollTo(0, 0); return ' + expr + '; })()';

  // ---- the normal view -------------------------------------------------------------------------
  await guest.ev(home('1'));
  const card = await guest.ev(probeExpr("document.getElementById('mod-stocks')"));
  say('normal view, the card at rest: ' + JSON.stringify(card));
  check(!!card && Math.abs(card.h - L_H) <= 1, 'normal view: the card is ' + L_H + ' tall (204 + 32 x ' + N + ', uncapped)', card && card.h);
  check(!!card && card.docTop >= -0.5 && card.docBottom <= card.scrollH + 0.5, 'normal view: the whole card is inside the page', card && { docTop: card.docTop, docBottom: card.docBottom, scrollH: card.scrollH, vh: card.vh });
  check(!!card && (card.docBottom <= card.vh + 0.5 || /auto|scroll/.test(card.viewportOverflowY)), 'normal view: the card fits the window, or the Home scrolls (viewport overflow-y ' + (card && card.viewportOverflowY) + ')', card && { docBottom: card.docBottom, vh: card.vh });
  await reach("document.querySelector('#mod-stocks .stk-head')", 'normal view: the card\'s head');
  await reach("Array.from(document.querySelectorAll('#stk-rows > li')).filter((li) => li.getClientRects().length).pop()", 'normal view: the last line (' + QUOTES[N - 1][0] + ')');
  await reach("document.getElementById('stk-add')", 'normal view: the +');
  await reach("document.getElementById('stk-as-of')", 'normal view: the foot\'s "As of"');

  // ---- Customize mode --------------------------------------------------------------------------
  await guest.ev(home("document.getElementById('home-edit-btn').click(), 1"));
  const ed = await guest.waitFor("(() => { const h = document.querySelector('.home'); const b = document.querySelector('.home-box[data-for=\"markets\"]'); return h && h.classList.contains('is-editing') && b && !b.hidden && b.querySelector('.home-box-size') && b.querySelector('.home-box-x') ? true : null; })()", 6000).catch((e) => ({ error: e.message }));
  check(ed === true, 'customize: the pencil opened Customize mode, with the Markets card\'s edit box', ed);
  await sleep(1200);   // the free page settles, the boxes follow
  const note = await guest.ev("(() => { const n = document.getElementById('home-note'); return { folded: typeof homeFolded !== 'undefined' ? homeFolded : null, note: n && !n.hidden ? n.textContent.trim() : '' }; })()").catch((e) => ({ error: e.message }));
  say('customize: ' + JSON.stringify(note));
  const ccard = await guest.ev(probeExpr("document.getElementById('mod-stocks')"));
  say('customize, the card: ' + JSON.stringify(ccard));
  check(!!ccard && Math.abs(ccard.h - L_H) <= 1, 'customize: the card is still ' + L_H + ' tall', ccard && ccard.h);
  check(!!ccard && ccard.docTop >= -0.5 && ccard.docBottom <= ccard.scrollH + 0.5, 'customize: the whole card is inside the page', ccard && { docTop: ccard.docTop, docBottom: ccard.docBottom, scrollH: ccard.scrollH, vh: ccard.vh });
  const BOX = "document.querySelector('.home-box[data-for=\"markets\"]')";
  await reach(BOX + ".querySelector('.home-box-x')", 'customize: the edit box\'s x');
  for (const s of ['s', 'm', 'l']) {
    await reach("Array.from(" + BOX + ".querySelectorAll('.home-box-size button')).find((b) => b.getAttribute('data-size') === '" + s + "' || b.textContent.trim().toLowerCase() === '" + s + "')", 'customize: the S / M / L control\'s ' + s.toUpperCase());
  }
  await guest.ev("document.getElementById('home-edit-btn').click(), 1").catch(() => 0);
  guest.close();
  await q.quit();
});

