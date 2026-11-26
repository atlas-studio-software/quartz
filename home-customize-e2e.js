// home-customize-e2e.js -- Customize mode keeps the Home exactly as it is outside it, on a REAL Quartz
// test instance (tests/e2e-kit.js: --test-profile, off-screen, watched), at 1536x864.
//
//   node home-customize-e2e.js
//
// A Home nobody has customised: every piece drawn outside Customize is measured, then the pencil
// opens Customize mode and the same pieces are measured again. In Customize:
//   - every piece shown outside it is still shown, at the same place (within 2 px);
//   - no two pieces' rects overlap;
//   - every piece shown has its own edit box (the name tag and the x drawn on top of it);
//   - the "Add to Home" tray offers none of the pieces that are on the page.
// Done gives the same Home back.
//
// Summary line:  home-customize-e2e: N passed, M failed
'use strict';
const { run, Cdp, sleep } = require('./tests/e2e-kit');

const W = 1536, H = 864;

/** Every Home piece drawn on the page (not on the shelf), with its rect, in the Home guest. */
const PIECES = "(() => { const out = {}; for (const el of document.querySelectorAll('.home [data-piece]')) {" +
  " if (el.closest('#home-shelf')) continue; const cs = getComputedStyle(el);" +
  " if (!el.getClientRects().length || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;" +
  " const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;" +
  " out[el.getAttribute('data-piece')] = { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }; } return out; })()";

/** Every pair of pieces whose rects share more than half a pixel each way. */
function overlaps(P) {
  const ids = Object.keys(P), out = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = P[ids[i]], b = P[ids[j]];
      const ow = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oh = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ow > 0.5 && oh > 0.5) out.push(ids[i] + ' / ' + ids[j]);
    }
  }
  return out;
}

/** The pieces of `a` that are not within 2 px of where they are in `b`. */
function movedFrom(a, b) {
  return Object.keys(a).filter((id) => b[id] && (Math.abs(a[id].x - b[id].x) > 2 || Math.abs(a[id].y - b[id].y) > 2 ||
    Math.abs(a[id].w - b[id].w) > 2)).map((id) => id + ' ' + JSON.stringify(a[id]) + ' -> ' + JSON.stringify(b[id]));
}

run('home-customize-e2e', async ({ check, launch, say }) => {
  // The window, exactly W x H (as tools/look-shots.js: relaunched once, grown by the difference, if Windows clamped it).
  let q = null, inner = null, ask = [W, H];
  for (let attempt = 0; attempt < 2; attempt++) {
    q = await launch({ cdp: 9467, env: { QUARTZ_TEST_WINDOW_SIZE: ask[0] + 'x' + ask[1], QUARTZ_TEST_WINDOW_EXACT: '1' } });
    await q.chrome.waitFor('innerWidth === ' + W + ' && innerHeight === ' + H, 5000).catch(() => null);
    inner = await q.chrome.ev('[innerWidth, innerHeight]');
    if (inner[0] === W && inner[1] === H) break;
    if (attempt === 0) { ask = [ask[0] + (W - inner[0]), ask[1] + (H - inner[1])]; await q.quit(); }
  }
  const chrome = q.chrome;
  check(inner[0] === W && inner[1] === H, 'the window content is ' + W + 'x' + H, inner);

  // One new tab in front, nothing else.
  const ACTIVE_NT = "(() => { const t = getActiveTab(); return !!t && t.kind === 'page' && isNewTabUrl(t.url); })()";
  if (!(await chrome.ev(ACTIVE_NT))) { await chrome.ev('createTab(newTabUrl()), 1'); await chrome.waitFor(ACTIVE_NT, 8000); }
  await chrome.ev('(() => { const keep = getActiveTab(); for (const t of tabs.slice()) if (t !== keep && !isKeptPhoneTab(t)) closeTab(t.id); return tabs.length; })()').catch(() => 0);
  const stored = await chrome.ev("Settings.get('homeLayout')").catch((e) => 'threw ' + e.message);
  check(stored == null, 'the Home has never been customised (homeLayout is the default, null)', stored);

  let guest = null;
  for (let i = 0; i < 60 && !guest; i++) {
    const ts = (await q.targets()).filter((t) => t.type === 'webview' && /newtab\.html/.test(String(t.url)));
    for (const t of ts) {
      const c = await new Cdp(t.webSocketDebuggerUrl).open();
      if (await c.ev("document.visibilityState === 'visible' && !!document.getElementById('home-edit-btn')").catch(() => false)) { guest = c; break; }
      c.close();
    }
    if (!guest) await sleep(200);
  }
  check(!!guest, 'the Home guest is on screen');
  if (!guest) return;

  // Settled: the same pieces at the same places twice in a row, a second apart (the session tile
  // shows after its first readout, Markets after its first push).
  await sleep(2500);
  let before = null;
  for (let i = 0; i < 20; i++) {
    const a = await guest.ev(PIECES);
    await sleep(1000);
    const b = await guest.ev(PIECES);
    if (JSON.stringify(a) === JSON.stringify(b)) { before = b; break; }
  }
  check(!!before, 'the Home settles outside Customize', before);
  if (!before) return;
  say('outside Customize: ' + JSON.stringify(before));
  check(Object.keys(before).length >= 4, 'the Home shows its pieces outside Customize', Object.keys(before));
  check(overlaps(before).length === 0, 'outside Customize no two pieces overlap', overlaps(before));

  await guest.ev("document.getElementById('home-edit-btn').click(), 1");
  const on = await guest.waitFor("document.querySelector('.home').classList.contains('is-editing') || null", 6000).catch((e) => ({ error: e.message }));
  check(on === true, 'the pencil opens Customize mode', on);
  await sleep(1200);   // the free page is laid out, the boxes follow it
  const inside = await guest.ev(PIECES);
  const boxes = await guest.ev("Array.from(document.querySelectorAll('.home-box')).filter((b) => !b.hidden && b.getClientRects().length).map((b) => b.getAttribute('data-for'))");
  const tray = await guest.ev("(() => { const by = {}; for (const p of window.HomeLayout.PIECES) by['+ ' + p.label] = p.id; return Array.from(document.querySelectorAll('#home-tray-list .home-tray-add')).map((b) => by[b.textContent] || b.textContent); })()");
  say('in Customize: ' + JSON.stringify(inside) + '; edit boxes ' + JSON.stringify(boxes) + '; tray ' + JSON.stringify(tray));

  const missing = Object.keys(before).filter((id) => !inside[id]);
  check(missing.length === 0, 'Customize: every piece shown outside it is shown in it', missing);
  const extra = Object.keys(inside).filter((id) => !before[id]);
  check(extra.length === 0, 'Customize: no piece shows in it that is not shown outside it', extra);
  const ov = overlaps(inside);
  check(ov.length === 0, 'Customize: no two pieces overlap', ov);
  const moved = movedFrom(before, inside);
  check(moved.length === 0, 'Customize: every piece keeps its place and width (within 2 px)', moved);
  const noBox = Object.keys(before).filter((id) => boxes.indexOf(id) < 0);
  check(noBox.length === 0, 'Customize: every piece shown has its edit box (name tag and x)', noBox);
  const offered = tray.filter((id) => before[id]);
  check(offered.length === 0, 'Customize: the "Add to Home" tray offers no piece that is already on the page', offered);

  await guest.ev("document.getElementById('home-edit-btn').click(), 1");
  const off = await guest.waitFor("!document.querySelector('.home').classList.contains('is-editing') || null", 6000).catch((e) => ({ error: e.message }));
  await sleep(800);
  const after = await guest.ev(PIECES);
  check(off === true && movedFrom(before, after).length === 0 && Object.keys(after).length === Object.keys(before).length,
    'Done gives the same Home back', movedFrom(before, after));
  guest.close();
  await q.quit();
});
