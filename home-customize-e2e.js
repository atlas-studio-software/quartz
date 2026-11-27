// home-customize-e2e.js -- Customize mode keeps the Home exactly as it is outside it, and a piece
// dragged to the page's edges lands on the page, on a REAL Quartz test instance (tests/e2e-kit.js:
// --test-profile, off-screen, watched).
//
//   node home-customize-e2e.js
//
// Passes: 1366x768 in the dark theme and in the light one (with the drags), 1536x864 dark (no drags).
//
// Each pass, on a Home nobody has customised: every piece drawn outside Customize is measured, then
// the pencil opens Customize mode and the same pieces are measured again. In Customize:
//   - every piece shown outside it is still shown, at the same place (within 2 px);
//   - no two pieces' rects overlap;
//   - every piece shown has its own edit box (the name tag and the x drawn on top of it), and every
//     box's tag and x are inside the page's viewport;
//   - the "Add to Home" tray offers none of the pieces that are on the page, and covers none of
//     them: no piece's rect, name tag or x overlaps the tray's rect.
// Done gives the same Home back.
//
// The drags (1366x768, both themes): a small card (Clock) and a wide piece (Search) are each dragged
// with real input (CDP Input.dispatchMouseEvent on the Home guest: the press, the moves and the
// release go through the page's own pointer handlers) to the 4 edges and the 4 corners, 8 px past the
// edge, and once with the pointer let go beyond the viewport. The Home is reset between drops (the
// chrome's Settings.resetHomeLayout). After each drop:
//   - the drag really lifted that piece (its box was the one being carried);
//   - the piece is fully on the page and keeps the margins (homelayout.js MARGIN 12 at the sides and
//     the foot, MARGIN_TOP 18 at the top; 1 px for rounding);
//   - no two pieces overlap;
//   - every box's tag and x are inside the viewport, and the dropped piece's x and tag are the
//     topmost thing at their centres (document.elementFromPoint), so they can be pressed;
//   - a drop the page refused leaves the piece where it was, and says so;
//   - the tray counts as taken: no piece's rect, name tag or x overlaps the tray's rect, and the
//     topmost thing at the dropped piece's centre is that piece (or its box), never the tray. Search
//     dropped in the bottom-left corner (the tray's own) lands clear of the tray or is refused.
// Then one more corner drop with no reset, and Done: the piece keeps the place it was dropped at.
// Then a saved layout with a piece under the tray (Settings.setHomeLayout from the chrome: Markets
// in the bottom-left corner, Session moved up out of the bottom-right one): Customize opens with the
// tray in the bottom-right corner, clear of every piece, and every piece where it was outside it.
//
// Pictures, off by default: HOME_CUSTOMIZE_SHOTS=<dir> (relative to the repo) also writes, at
// 1366x768, home-customize-<theme>-1366x768-{outside,customize,search-bottom-left,corner-drag,
// saved-under-tray}.png there (a passing note such as "No room there" cleared first): the whole
// window, over the built-in picture assets/backgrounds/cloud-peaks.jpg, captured the way
// tools/look-shots.js does it (whole viewport, no clip, the Home guest's pixels matched in it).
// LOOK_SYNC_DIR is then an empty temp folder, so no desktop record from another app.
//
// Summary line:  home-customize-e2e: N passed, M failed
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, Cdp, sleep, APP } = require('./tests/e2e-kit');

const SHOTS = process.env.HOME_CUSTOMIZE_SHOTS ? path.resolve(APP, process.env.HOME_CUSTOMIZE_SHOTS) : null;
const SHOT_BG = 'cloud-peaks';
const shotKit = SHOTS ? require('./tools/look-shots') : null;
const lookDir = SHOTS ? fs.mkdtempSync(path.join(os.tmpdir(), 'quartz-home-customize-sync-')) : null;

const PASSES = [
  { W: 1366, H: 768, themes: ['dark', 'light'], drags: true },
  { W: 1536, H: 864, themes: ['dark'], drags: false },
];
const DRAG_PIECES = ['clock', 'search'];
const MARGIN = 12, MARGIN_TOP = 18;   // homelayout.js
const PAST = 8;                        // how far past the page's edge a drop asks for
/* A saved layout with a piece under the tray's usual corner: Markets in the bottom-left (60 px up
   from the foot, so it is clear of the Done button's corner but under the tray above it), and
   Session at the top right, so the bottom-right corner is free. homelayout.js has the format. */
const UNDER_TRAY = { v: 2, hidden: [], place: [
  { id: 'session', h: 'r', x: 12, v: 't', y: 24 },
  { id: 'markets', h: 'l', x: 12, v: 'b', y: 60 },
] };

/** Every Home piece drawn on the page (not on the shelf), with its rect, in the Home guest. */
const PIECES = "(() => { const out = {}; for (const el of document.querySelectorAll('.home [data-piece]')) {" +
  " if (el.closest('#home-shelf')) continue; const cs = getComputedStyle(el);" +
  " if (!el.getClientRects().length || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;" +
  " const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;" +
  " out[el.getAttribute('data-piece')] = { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }; } return out; })()";

/** The pieces, every edit box's tag and x (with whether each is the topmost thing at its centre), the viewport, the note. */
const PROBE = "(() => { const R = (n) => { const r = n.getBoundingClientRect(); return { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }; };" +
  " const what = (e) => { if (!e) return 'nothing'; const ob = e.closest('.home-box'); if (ob) return 'the ' + ob.getAttribute('data-for') + ' box'; const o = e.closest('[id]'); return e.tagName.toLowerCase() + (o ? ' in #' + o.id : ''); };" +
  " const hit = (n) => { const r = n.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return (!!e && (e === n || n.contains(e))) || what(e); };" +
  " const body = (b) => { const r = b.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!e && e.closest('.home-box') === b; };" +
  " const boxes = {}; for (const b of document.querySelectorAll('.home-box')) { if (b.hidden || !b.getClientRects().length) continue;" +
  "   const t = b.querySelector('.home-box-tag'), x = b.querySelector('.home-box-x'); boxes[b.getAttribute('data-for')] = { box: R(b), tag: R(t), x: R(x), tagHit: hit(t), xHit: hit(x), bodyHit: body(b) }; }" +
  " const n = document.getElementById('home-note'), h = window.__home ? window.__home() : {};" +
  " const tr = document.getElementById('home-tray'), tray = tr && !tr.hidden && tr.getClientRects().length ? R(tr) : null;" +
  " return { vw: innerWidth, vh: innerHeight, cw: document.documentElement.clientWidth, ch: document.documentElement.clientHeight, pieces: " + PIECES + "," +
  "   boxes, tray, note: n && !n.hidden ? n.textContent : '', free: !!h.free, folded: !!h.folded, waiting: h.waiting || 0, dragging: !!document.querySelector('.home-box.is-dragging') }; })()";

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

/** Is rect r inside 0..vw x 0..vh (half a pixel of rounding)? */
const inView = (r, vw, vh) => !!r && r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= vw + 0.5 && r.y + r.h <= vh + 0.5;
/** Does rect r keep the page's margins (1 px of rounding)? */
const inMargins = (r, cw, ch) => !!r && r.x >= MARGIN - 1 && r.y >= MARGIN_TOP - 1 && r.x + r.w <= cw - MARGIN + 1 && r.y + r.h <= ch - MARGIN + 1;

/** Do rects a and b share more than half a pixel each way? */
const meets = (a, b) => !!a && !!b && Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 &&
  Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;

/** Every piece rect, name tag and x (of piece `only`, or of all) that overlaps the open tray's rect. */
function underTray(p, only) {
  if (!p.tray) return [];
  const out = [];
  for (const id of Object.keys(p.pieces)) if ((!only || id === only) && meets(p.pieces[id], p.tray)) out.push(id + ' ' + JSON.stringify(p.pieces[id]));
  for (const id of Object.keys(p.boxes)) {
    if (only && id !== only) continue;
    if (meets(p.boxes[id].tag, p.tray)) out.push(id + ' tag ' + JSON.stringify(p.boxes[id].tag));
    if (meets(p.boxes[id].x, p.tray)) out.push(id + ' x ' + JSON.stringify(p.boxes[id].x));
  }
  return out;
}

/** The boxes whose tag or x is not inside the viewport. */
function boxesOut(p) {
  return Object.keys(p.boxes).filter((id) => !inView(p.boxes[id].tag, p.vw, p.vh) || !inView(p.boxes[id].x, p.vw, p.vh))
    .map((id) => id + ' tag ' + JSON.stringify(p.boxes[id].tag) + ' x ' + JSON.stringify(p.boxes[id].x));
}

run('home-customize-e2e', async ({ check, launch, say }) => {
  const ACTIVE_NT = "(() => { const t = getActiveTab(); return !!t && t.kind === 'page' && isNewTabUrl(t.url); })()";

  /** A Quartz whose window content is exactly W x H (as tools/look-shots.js: relaunched once, grown by the difference, if Windows clamped it). */
  async function openAt(W, H) {
    let q = null, inner = null, ask = [W, H];
    for (let attempt = 0; attempt < 2; attempt++) {
      const env = { QUARTZ_TEST_WINDOW_SIZE: ask[0] + 'x' + ask[1], QUARTZ_TEST_WINDOW_EXACT: '1' };
      if (lookDir) env.LOOK_SYNC_DIR = lookDir;
      q = await launch({ cdp: 9467, env });
      await q.chrome.waitFor('innerWidth === ' + W + ' && innerHeight === ' + H, 5000).catch(() => null);
      inner = await q.chrome.ev('[innerWidth, innerHeight]');
      if (inner[0] === W && inner[1] === H) break;
      if (attempt === 0) { ask = [ask[0] + (W - inner[0]), ask[1] + (H - inner[1])]; await q.quit(); }
    }
    check(inner[0] === W && inner[1] === H, W + 'x' + H + ': the window content is ' + W + 'x' + H, inner);
    // One new tab in front, nothing else.
    const chrome = q.chrome;
    if (!(await chrome.ev(ACTIVE_NT))) { await chrome.ev('createTab(newTabUrl()), 1'); await chrome.waitFor(ACTIVE_NT, 8000); }
    await chrome.ev('(() => { const keep = getActiveTab(); for (const t of tabs.slice()) if (t !== keep && !isKeptPhoneTab(t)) closeTab(t.id); return tabs.length; })()').catch(() => 0);
    if (SHOTS) {
      await chrome.ev("Settings.setBackground({ kind: 'builtin', id: " + JSON.stringify(SHOT_BG) + " }), 1");
      const bg = await chrome.waitFor("(() => { const s = Backdrop.state(); return s.kind === 'builtin' && s.state === 'ok' && s.source && s.source.id === " + JSON.stringify(SHOT_BG) + " ? s : null; })()", 20000).catch((e) => ({ error: e.message }));
      check(!bg.error, W + 'x' + H + ': pictures: the wallpaper is the built-in ' + SHOT_BG, bg.error || (bg.source && bg.source.fileName));
      await chrome.ev('document.activeElement && document.activeElement.blur && document.activeElement.blur(), 1').catch(() => 0);
    }
    return q;
  }

  /** The whole window to <SHOTS>/<name>.png, the Home guest's opaque pixels matched in it (tools/look-shots.js). */
  async function shoot(chrome, guest, name, W, H) {
    if (!SHOTS || W !== 1366) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    const { pngDecode, regionDiff, spread, capture } = shotKit;
    const file = path.join(SHOTS, name + '.png');
    try {
      await guest.waitFor("(() => { const s = window.Frost && window.Frost.state(); return s && s.state === 'ok' ? s : null; })()", 15000).catch(() => null);
      await chrome.waitFor("(() => { const t = document.getElementById('settings-toast'); return !t || t.hidden; })()", 8000).catch(() => say(name + ': a toast is still up'));
      // A passing note ("No room there", "Move cancelled") is cleared; a standing one (the fold) stays.
      await guest.ev("typeof homeSay === 'function' && homeSay('', null), 1").catch(() => 0);
      await sleep(400);
      const rect = await chrome.ev('(() => { const r = getActiveTab().viewEl.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()');
      const g = pngDecode(await capture(guest));
      let winBuf = null, m = null;
      for (let tries = 0; tries < 4; tries++) {
        if (tries) await sleep(500);
        winBuf = await capture(chrome);
        m = regionDiff(pngDecode(winBuf), g, rect);
        if (m.diff <= 6) break;
      }
      fs.writeFileSync(file, winBuf);
      const img = pngDecode(winBuf);
      check(m.n >= 200 && m.diff <= 6, name + ': the window picture holds the Home guest\'s pixels', 'mean diff ' + m.diff.toFixed(1) + ' over ' + m.n + ' opaque guest pixels');
      const sp = spread(img);
      check(sp.sd >= 6 && img.w === W && img.h === H, name + ': saved ' + file + ' (' + img.w + 'x' + img.h + ', the wallpaper shows)', 'luminance mean ' + sp.mean.toFixed(1) + ', spread ' + sp.sd.toFixed(1));
    } catch (e) {
      check(false, name + ': saved ' + file, e.message);
    }
  }

  /** The Home guest on screen, in `theme`. */
  async function homeGuest(q, theme) {
    for (let i = 0; i < 60; i++) {
      const ts = (await q.targets()).filter((t) => t.type === 'webview' && /newtab\.html/.test(String(t.url)));
      for (const t of ts) {
        const c = await new Cdp(t.webSocketDebuggerUrl).open();
        const ok = await c.ev("document.visibilityState === 'visible' && !!document.getElementById('home-edit-btn') && document.documentElement.getAttribute('data-theme') === " + JSON.stringify(theme)).catch(() => false);
        if (ok) return c;
        c.close();
      }
      await sleep(200);
    }
    return null;
  }

  /** The same pieces at the same places twice in a row, `gap` ms apart. */
  async function settle(guest, gap, tries) {
    for (let i = 0; i < (tries || 20); i++) {
      const a = await guest.ev(PIECES);
      await sleep(gap);
      const b = await guest.ev(PIECES);
      if (JSON.stringify(a) === JSON.stringify(b)) return b;
    }
    return null;
  }

  async function setEditing(guest, on) {
    const is = await guest.ev("document.querySelector('.home').classList.contains('is-editing')");
    if (is !== on) await guest.ev("document.getElementById('home-edit-btn').click(), 1");
    return guest.waitFor("document.querySelector('.home').classList.contains('is-editing') === " + on + " || null", 6000).catch((e) => ({ error: e.message }));
  }

  /** The chrome's reset, and the page back at `base` (every piece within 2 px). */
  async function resetTo(chrome, guest, base) {
    await chrome.ev('Settings.resetHomeLayout(), 1');
    const t0 = Date.now();
    let now = null;
    while (Date.now() - t0 < 6000) {
      now = await guest.ev(PIECES);
      if (base && movedFrom(base, now).length === 0 && Object.keys(now).length === Object.keys(base).length) return { ok: true, now };
      await sleep(150);
    }
    return { ok: false, now };
  }

  /** Real pointer input on the Home guest: press at `from`, move in steps to `to`, release there. */
  async function mouse(c, type, x, y, down) {
    const m = await c.send('Input.dispatchMouseEvent', { type, x, y, button: (type === 'mouseMoved' && !down) ? 'none' : 'left',
      buttons: down ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'mouse' });
    if (m.error) throw new Error('Input.dispatchMouseEvent ' + type + ' at ' + x + ',' + y + ': ' + m.error.message);
  }
  async function drag(c, from, to) {
    await mouse(c, 'mouseMoved', from.x, from.y, false);
    await mouse(c, 'mousePressed', from.x, from.y, true);
    const N = 12;
    for (let i = 1; i <= N; i++) {
      await mouse(c, 'mouseMoved', Math.round(from.x + (to.x - from.x) * i / N), Math.round(from.y + (to.y - from.y) * i / N), true);
      await sleep(16);
    }
    await sleep(80);
    const carried = await c.ev("(() => { const b = document.querySelector('.home-box.is-dragging'); return b ? b.getAttribute('data-for') : null; })()").catch(() => null);
    await mouse(c, 'mouseReleased', to.x, to.y, false);
    await mouse(c, 'mouseMoved', 2, 2, false);   // the pointer parked off every box, so no hover state is measured
    return carried;
  }

  /** After a drop: the answer is in, the glide is over, the page has settled. */
  async function afterDrop(guest) {
    await guest.waitFor('(window.__home && window.__home().waiting === 0) || null', 4000).catch(() => null);
    await sleep(400);   // HOME_GLIDE_MS 120 and the re-lay after it
    await settle(guest, 250, 12);
    return guest.ev(PROBE);
  }

  /**
   * One drop of `id` with the pointer at `to` (in the guest's CSS px), the press at its box's centre.
   * Returns the probe after it.
   */
  async function dropTest(chrome, guest, L, id, name, wantAt, pointerTo) {
    const p0 = await guest.ev(PROBE);
    const box = p0.boxes[id];
    if (!box) { check(false, L + ' ' + id + ' -> ' + name + ': the piece has an edit box to press', Object.keys(p0.boxes)); return null; }
    const start = p0.pieces[id];
    const from = { x: Math.round(box.box.x + box.box.w / 2), y: Math.round(box.box.y + box.box.h / 2) };
    const under = await guest.ev('(() => { const e = document.elementFromPoint(' + from.x + ', ' + from.y + '); const b = e && e.closest(".home-box"); return b ? b.getAttribute("data-for") : (e ? e.tagName + "." + e.className : null); })()');
    let to = pointerTo;
    if (!to) to = { x: Math.round(from.x + wantAt.x - start.x), y: Math.round(from.y + wantAt.y - start.y) };
    const L2 = L + ' ' + id + ' -> ' + name;
    check(under === id, L2 + ': the press lands on its own edit box', { at: from, under });
    const carried = await drag(guest, from, to);
    check(carried === id, L2 + ': the real pointer drag carries the piece', { carried, from, to });
    const p = await afterDrop(guest);
    const r = p.pieces[id];
    const landed = !!r && (Math.abs(r.x - start.x) > 2 || Math.abs(r.y - start.y) > 2);
    say(L2 + ': pointer ' + JSON.stringify(from) + ' -> ' + JSON.stringify(to) + '; piece ' + JSON.stringify(start) + ' -> ' + JSON.stringify(r) +
      (landed ? ' (landed)' : ' (did not move)') + (p.note ? '; note "' + p.note + '"' : '') +
      (r ? '; to the edges l ' + r.x + ' t ' + r.y + ' r ' + Math.round((p.cw - r.x - r.w) * 10) / 10 + ' b ' + Math.round((p.ch - r.y - r.h) * 10) / 10 : ''));
    check(!p.dragging && p.waiting === 0, L2 + ': the drag is over and the chrome answered', { dragging: p.dragging, waiting: p.waiting });
    check(!!r && inMargins(r, p.cw, p.ch), L2 + ': the piece is fully on the page and keeps the margins (' + MARGIN + ' px sides and foot, ' + MARGIN_TOP + ' px top)', { r, page: [p.cw, p.ch] });
    const ov = overlaps(p.pieces);
    check(ov.length === 0, L2 + ': no two pieces overlap', ov);
    const out = boxesOut(p);
    check(out.length === 0, L2 + ': every edit box\'s tag and x are inside the viewport', out);
    const b = p.boxes[id];
    check(!!b && b.xHit === true, L2 + ': the piece\'s x is the topmost thing at its centre (it can be pressed)', b && { x: b.x, on: b.xHit });
    check(!!b && (b.tagHit === true || b.bodyHit), L2 + ': the piece can be grabbed again (its name tag or its box is the topmost thing at its centre)', b && { tag: b.tag, on: b.tagHit, body: b.bodyHit });
    if (b && b.tagHit !== true) say(L2 + ': its name tag is under ' + b.tagHit + ' (its box takes the pointer: ' + b.bodyHit + ')');
    const noX = Object.keys(p.boxes).filter((k) => p.boxes[k].xHit !== true || !(p.boxes[k].tagHit === true || p.boxes[k].bodyHit));
    check(noX.length === 0, L2 + ': every box\'s x can be pressed and every piece can be grabbed', noX.map((k) => k + ' ' + JSON.stringify(p.boxes[k])));
    check(!!p.tray, L2 + ': the "Add to Home" tray is open', p.tray);
    const covering = underTray(p);
    check(covering.length === 0, L2 + ': no piece\'s rect, name tag or x overlaps the tray', { tray: p.tray, covering });
    if (r) {
      const cx = Math.round(r.x + r.w / 2), cy = Math.round(r.y + r.h / 2);
      const top = await guest.ev("(() => { const e = document.elementFromPoint(" + cx + ", " + cy + "); if (!e) return 'nothing';" +
        " if (e.closest('#home-tray')) return 'the tray'; const b = e.closest('.home-box'); if (b) return b.getAttribute('data-for') === " + JSON.stringify(id) + " || 'the ' + b.getAttribute('data-for') + ' box';" +
        " const pc = e.closest('[data-piece]'); if (pc) return pc.getAttribute('data-piece') === " + JSON.stringify(id) + " || 'the ' + pc.getAttribute('data-piece') + ' piece';" +
        " const o = e.closest('[id]'); return e.tagName.toLowerCase() + (o ? ' in #' + o.id : ''); })()").catch((e) => 'threw ' + e.message);
      check(top === true, L2 + ': the topmost thing at the piece\'s centre is the piece or its box, not the tray', { at: [cx, cy], top });
    }
    // Where the drop asked for, pulled inside the margins: a drop that asked to move it and did not says why.
    const ask = { x: start.x + (to.x - from.x), y: start.y + (to.y - from.y) };
    const asked = { x: Math.min(Math.max(ask.x, MARGIN), p.cw - MARGIN - start.w), y: Math.min(Math.max(ask.y, MARGIN_TOP), p.ch - MARGIN - start.h) };
    const wanted = Math.abs(asked.x - start.x) > 2 || Math.abs(asked.y - start.y) > 2;
    if (!landed && wanted) check(/No room/.test(p.note), L2 + ': a drop that did not move the piece says why', { asked, note: p.note });
    else if (landed) {
      const stored = await chrome.ev("Settings.get('homeLayout')").catch((e) => 'threw ' + e.message);
      check(stored != null, L2 + ': the chrome stored the new place', stored);
    }
    return { p, landed, start };
  }

  for (const pass of PASSES) {
    const { W, H } = pass;
    const q = await openAt(W, H);
    const chrome = q.chrome;
    for (const theme of pass.themes) {
      const L = W + 'x' + H + ' ' + theme;
      await chrome.ev('setThemeMode(' + JSON.stringify(theme) + '), 1');
      const th = await chrome.waitFor("document.documentElement.getAttribute('data-theme') === " + JSON.stringify(theme) + ' || null', 5000).catch((e) => ({ error: e.message }));
      check(th === true, L + ': the chrome is in the ' + theme + ' theme', th);
      const guest = await homeGuest(q, theme);
      check(!!guest, L + ': the Home guest is on screen in the ' + theme + ' theme');
      if (!guest) continue;
      await setEditing(guest, false);
      await chrome.ev('Settings.resetHomeLayout(), 1');
      const stored = await chrome.ev("Settings.get('homeLayout')").catch((e) => 'threw ' + e.message);
      check(stored == null, L + ': the Home is not customised (homeLayout is the default, null)', stored);

      // Settled: the same pieces at the same places twice in a row, a second apart (the session tile
      // shows after its first readout, Markets after its first push).
      await sleep(2500);
      const before = await settle(guest, 1000, 20);
      check(!!before, L + ': the Home settles outside Customize', before);
      if (!before) { guest.close(); continue; }
      say(L + ': outside Customize: ' + JSON.stringify(before));
      check(Object.keys(before).length >= 4, L + ': the Home shows its pieces outside Customize', Object.keys(before));
      check(overlaps(before).length === 0, L + ': outside Customize no two pieces overlap', overlaps(before));
      await shoot(chrome, guest, 'home-customize-' + theme + '-' + W + 'x' + H + '-outside', W, H);

      const on = await setEditing(guest, true);
      check(on === true, L + ': the pencil opens Customize mode', on);
      await sleep(1200);   // the free page is laid out, the boxes follow it
      const p = await guest.ev(PROBE);
      const inside = p.pieces;
      const boxes = Object.keys(p.boxes);
      const tray = await guest.ev("(() => { const by = {}; for (const p of window.HomeLayout.PIECES) by['+ ' + p.label] = p.id; return Array.from(document.querySelectorAll('#home-tray-list .home-tray-add')).map((b) => by[b.textContent] || b.textContent); })()");
      say(L + ': in Customize: ' + JSON.stringify(inside) + '; edit boxes ' + JSON.stringify(boxes) + '; tray ' + JSON.stringify(tray) + '; free ' + p.free + ', folded ' + p.folded + (p.note ? ', note "' + p.note + '"' : ''));

      const missing = Object.keys(before).filter((id) => !inside[id]);
      check(missing.length === 0, L + ': Customize: every piece shown outside it is shown in it', missing);
      const extra = Object.keys(inside).filter((id) => !before[id]);
      check(extra.length === 0, L + ': Customize: no piece shows in it that is not shown outside it', extra);
      const ov = overlaps(inside);
      check(ov.length === 0, L + ': Customize: no two pieces overlap', ov);
      const moved = movedFrom(before, inside);
      check(moved.length === 0, L + ': Customize: every piece keeps its place and width (within 2 px)', moved);
      const noBox = Object.keys(before).filter((id) => boxes.indexOf(id) < 0);
      check(noBox.length === 0, L + ': Customize: every piece shown has its edit box (name tag and x)', noBox);
      const out = boxesOut(p);
      check(out.length === 0, L + ': Customize: every edit box\'s tag and x are inside the viewport (' + p.vw + 'x' + p.vh + ')', out);
      const unpressable = Object.keys(p.boxes).filter((k) => p.boxes[k].xHit !== true || p.boxes[k].tagHit !== true);
      check(unpressable.length === 0, L + ': Customize: every edit box\'s tag and x are the topmost thing at their centres (they can be pressed)', unpressable.map((k) => k + ' ' + JSON.stringify(p.boxes[k])));
      const offered = tray.filter((id) => before[id]);
      check(offered.length === 0, L + ': Customize: the "Add to Home" tray offers no piece that is already on the page', offered);
      check(!!p.tray, L + ': Customize: the "Add to Home" tray is open', p.tray);
      const covered = underTray(p);
      check(covered.length === 0, L + ': Customize: no piece\'s rect, name tag or x overlaps the tray', { tray: p.tray, covered });

      await shoot(chrome, guest, 'home-customize-' + theme + '-' + W + 'x' + H + '-customize', W, H);
      // The pictures took a moment: the boxes are where they were.
      if (SHOTS) { const p2 = await guest.ev(PROBE); check(movedFrom(inside, p2.pieces).length === 0, L + ': pictures: nothing moved while the Customize picture was taken', movedFrom(inside, p2.pieces)); }

      const off = await setEditing(guest, false);
      await sleep(800);
      const after = await guest.ev(PIECES);
      check(off === true && movedFrom(before, after).length === 0 && Object.keys(after).length === Object.keys(before).length,
        L + ': Done gives the same Home back', movedFrom(before, after));

      if (pass.drags) {
        const on2 = await setEditing(guest, true);
        check(on2 === true, L + ': Customize opens again for the drags', on2);
        await sleep(1200);
        const cw = p.cw, ch = p.ch;
        for (const id of DRAG_PIECES) {
          const s = inside[id];
          if (!s) { check(false, L + ' ' + id + ': the piece is on the page to drag', Object.keys(inside)); continue; }
          const L0 = -PAST, T0 = -PAST, R0 = cw - s.w + PAST, B0 = ch - s.h + PAST;
          const targets = [
            ['left edge', { x: L0, y: s.y }], ['right edge', { x: R0, y: s.y }],
            ['top edge', { x: s.x, y: T0 }], ['bottom edge', { x: s.x, y: B0 }],
            ['top-left corner', { x: L0, y: T0 }], ['top-right corner', { x: R0, y: T0 }],
            ['bottom-left corner', { x: L0, y: B0 }], ['bottom-right corner', { x: R0, y: B0 }],
          ];
          let landedN = 0;
          for (const [name, at] of targets) {
            const r = await dropTest(chrome, guest, L, id, name, at, null);
            if (r && r.landed) landedN++;
            if (id === 'search' && name === 'bottom-left corner' && r) {
              // The tray's own corner: Search lands clear of it (nudged within REACH) or is refused and goes back.
              const refused = !r.landed && /No room/.test(r.p.note) && movedFrom({ search: r.start }, r.p.pieces).length === 0;
              const clear = r.landed && !!r.p.tray && underTray(r.p, 'search').length === 0;
              say(L + ' search -> bottom-left corner: ' + (r.landed ? 'landed at ' + JSON.stringify(r.p.pieces.search) : 'refused') + ', tray ' + JSON.stringify(r.p.tray));
              check(clear || refused, L + ' search -> bottom-left corner: Search lands clear of the tray, or is refused and goes back',
                { landed: r.landed, search: r.p.pieces.search, tray: r.p.tray, under: underTray(r.p, 'search'), note: r.p.note });
              await shoot(chrome, guest, 'home-customize-' + theme + '-' + W + 'x' + H + '-search-bottom-left', W, H);
            }
            const back = await resetTo(chrome, guest, inside);
            if (!back.ok) check(false, L + ' ' + id + ' -> ' + name + ': the reset puts the Home back', movedFrom(inside, back.now || {}));
          }
          // Let go beyond the viewport: the pointer 40 px past the page's right edge.
          const bx = await guest.ev(PROBE);
          const bb = bx.boxes[id];
          if (bb) {
            const r = await dropTest(chrome, guest, L, id, 'let go beyond the viewport', null, { x: p.vw + 40, y: Math.round(bb.box.y + bb.box.h / 2) });
            if (r && r.landed) landedN++;
          }
          const back = await resetTo(chrome, guest, inside);
          if (!back.ok) check(false, L + ' ' + id + ': the reset puts the Home back', movedFrom(inside, back.now || {}));
          say(L + ' ' + id + ': ' + landedN + ' of 9 drops moved it');
          check(landedN >= 1, L + ' ' + id + ': at least one drop toward the edges moves the piece', landedN);
        }

        // One more corner drop, no reset, then Done: the piece keeps the place it was dropped at.
        const id = DRAG_PIECES[0], s = inside[id];
        const r = await dropTest(chrome, guest, L, id, 'top-right corner (kept)', { x: cw - s.w + PAST, y: -PAST }, null);
        if (r) {
          const dropped = r.p.pieces;
          check(r.landed, L + ' ' + id + ': the kept corner drop moved the piece', { from: r.start, to: dropped[id] });
          await shoot(chrome, guest, 'home-customize-' + theme + '-' + W + 'x' + H + '-corner-drag', W, H);
          const off2 = await setEditing(guest, false);
          await sleep(800);
          const done = await settle(guest, 300, 10) || await guest.ev(PIECES);
          say(L + ': after Done: ' + JSON.stringify(done));
          const mv = movedFrom(dropped, done);
          check(off2 === true && mv.length === 0 && !!done[id], L + ' ' + id + ': Done keeps the place it was dropped at (every piece within 2 px)', mv);
          check(overlaps(done).length === 0, L + ': after Done no two pieces overlap', overlaps(done));
        }

        // A saved layout with a piece under the tray's usual corner: the tray opens in the other one.
        await setEditing(guest, false);
        await chrome.ev('Settings.setHomeLayout(' + JSON.stringify(UNDER_TRAY) + '), 1');
        const LU = L + ' saved layout with Markets under the tray';
        const ut = await guest.waitFor("(() => { const h = window.__home && window.__home(); const m = h && h.rects && h.rects.markets;" +
          " return h && h.free && !h.editing && h.page && m && m[0] <= 14 && m[1] + m[3] >= h.page.height - 62 ? m : null; })()", 8000).catch((e) => ({ error: e.message }));
        check(Array.isArray(ut), LU + ': outside Customize, Markets is drawn in the bottom-left corner', ut);
        const uBefore = await settle(guest, 300, 20);
        say(LU + ': outside Customize: ' + JSON.stringify(uBefore));
        const on3 = await setEditing(guest, true);
        check(on3 === true, LU + ': the pencil opens Customize mode', on3);
        await sleep(1200);
        const pu = await guest.ev(PROBE);
        say(LU + ': in Customize: tray ' + JSON.stringify(pu.tray) + '; pieces ' + JSON.stringify(pu.pieces) + (pu.note ? '; note "' + pu.note + '"' : ''));
        check(!!pu.tray && pu.tray.x > pu.cw / 2 && pu.tray.y + pu.tray.h >= pu.ch - MARGIN - 40,
          LU + ': Customize: the tray is in the bottom-right corner', { tray: pu.tray, page: [pu.cw, pu.ch] });
        const uCovered = underTray(pu);
        check(!!pu.tray && uCovered.length === 0, LU + ': Customize: no piece\'s rect, name tag or x overlaps the tray', { tray: pu.tray, uCovered });
        const uMoved = uBefore ? movedFrom(uBefore, pu.pieces) : ['did not settle'];
        check(uMoved.length === 0, LU + ': Customize: every piece keeps its place (within 2 px)', uMoved);
        check(overlaps(pu.pieces).length === 0, LU + ': Customize: no two pieces overlap', overlaps(pu.pieces));
        await shoot(chrome, guest, 'home-customize-' + theme + '-' + W + 'x' + H + '-saved-under-tray', W, H);
        await setEditing(guest, false);
        await chrome.ev('Settings.resetHomeLayout(), 1');
        await sleep(600);
      } else {
        await setEditing(guest, false);
      }
      guest.close();
    }
    await q.quit();
  }
  if (lookDir) { try { fs.rmSync(lookDir, { recursive: true, force: true }); } catch (e) { /* the OS cleans temp */ } }
});
