// frost-monitor-e2e.js - the Home islands over a Desktop picture lined up to the MONITOR, in a real off-screen
// Quartz test instance (tests/e2e-kit: --test-profile, its own CDP port 9673, a temp look-sync dir with the
// built-in snow-peak still as the desktop picture, dark, glass blur 0 / Dim .20, the exact-size window
// 1913 x 1047). The chrome is told a window place (LookSync.place + a 'lookplace' event) instead of the
// off-screen test window's own, so the lined picture sits where the case says:
//   A. inside a bigger monitor (2560 x 1440), the window's content at 100,80: the picture covers the window;
//   B. the window spans past the monitor's right and bottom edges (monitor 1920 x 1080, content at 400,200):
//      the chrome itself shows bare ground right of x 1520 and below y 880 (window px);
//   C. A's place, but the chrome's Frost.payload is wrapped so the box the Home gets is WRONG ([0,-100,900,1047]
//      in the Home's px, the reproduced strip, now lined): the islands must still heal (Frost.state() says why,
//      no black strip), and their healed copy must line up with the chrome's lined picture (the control).
// For each case two window captures at the same screen points: the islands as painted, and the chrome alone
// (the islands hidden for one frame). Per island: it must lay no copy where the chrome shows bare ground
// (the copy's rect against the monitor's, CSS: an island over bare ground paints the brightness check's film
// and separation layers, which the pixels cannot tell from a copy), and must show the picture where the
// chrome shows it (pixels, a 24 x 8 grid, points within 16 px of the monitor's edge left out; both sides'
// bare shares are logged). One control island inside the picture: both sides show the picture and its copy
// lines up with the chrome's lined box (CSS: the box the chrome's own, unwrapped Frost.payload gives).
// A and B must not heal; C must. Frost.state() is logged.
//   node frost-monitor-e2e.js [--out=suite-out]     -> "frost-monitor-e2e: N passed, M failed"
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, Cdp, sleep, APP } = require('./tests/e2e-kit');
const { pngDecode, lum, capture } = require('./tools/look-shots');

const argv = process.argv.slice(2);
const opt = (k, d) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const OUT = path.join(path.resolve(opt('out', path.join(APP, 'suite-out'))), 'frost-monitor');
const PORT = 9673;
const W = 1913, H = 1047;
const STILL_SRC = path.join(APP, 'assets', 'backgrounds', 'snow-peak.jpg');
const BARE_LUM = 24;          // the dark ground (with the wash and a film over it) stays below this
const MISMATCH = 0.1;         // at most this share of an island's points may disagree with the chrome
const EDGE = 16;              // points this close to the monitor's edge are left out (the blur's soft edge)
const WRONG = { left: 0, top: -100, width: 900, height: 1047 };   // the reproduced strip's box, in the Home's px
const CASES = [
  { name: 'a-inside-monitor', place: { display: { x: 0, y: 0, width: 2560, height: 1440 }, content: { x: 100, y: 80, width: W, height: H } } },
  { name: 'b-past-monitor-edge', place: { display: { x: 0, y: 0, width: 1920, height: 1080 }, content: { x: 400, y: 200, width: W, height: H } } },
  { name: 'c-inside-monitor-wrong-box', wrong: WRONG, place: { display: { x: 0, y: 0, width: 2560, height: 1440 }, content: { x: 100, y: 80, width: W, height: H } } },
];

function makeLookDir(dir) {
  fs.mkdirSync(path.join(dir, 'stills'), { recursive: true });
  const still = path.join(dir, 'stills', 'wall-1.jpg');
  fs.copyFileSync(STILL_SRC, still);
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'look.json'), JSON.stringify({
    schema: 1, rev: 3, writer: { app: 'mantle', instance: 'frost-monitor-e2e-' + process.pid, pid: process.pid, at },
    look: {
      theme: { v: 'dark', rev: 1, by: 'mantle' },
      accent: { v: { hue: null }, rev: 1, by: 'mantle' },
      glass: { v: { dark: { blurPx: 0, dim: 0.2, panel: 0 }, light: { blurPx: 0, dim: 0.2, panel: 0 }, render: 'picture' }, rev: 1, by: 'mantle' },
    },
    desktop: { ok: true, reason: null, id: 'builtin:snow-peak', type: 'builtin', title: 'builtin:snow-peak', file: STILL_SRC, still, stillSize: null, rev: 3, by: 'mantle' },
  }, null, 2));
}

run('frost-monitor-e2e', async ({ check, launch, say }) => {
  fs.mkdirSync(OUT, { recursive: true });
  const lookDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quartz-frost-monitor-'));
  try {
    makeLookDir(lookDir);
    const q = await launch({ cdp: PORT, env: { LOOK_SYNC_DIR: lookDir, QUARTZ_TEST_WINDOW_SIZE: W + 'x' + H, QUARTZ_TEST_WINDOW_EXACT: '1' } });
    const c = q.chrome;
    await c.waitFor('innerWidth === ' + W + ' && innerHeight === ' + H, 5000).catch(() => null);
    const win = await c.ev('[innerWidth, innerHeight, devicePixelRatio]');
    check(win[0] === W && win[1] === H, 'the window is exactly ' + W + ' x ' + H, win);
    await c.ev("setThemeMode('dark'), 1");
    await c.ev("Settings.set({ newtabBackground: { kind: 'desktop' } }), 1");
    const desk = await c.waitFor("Backdrop.state().kind === 'desktop' && Backdrop.state().state === 'ok' && document.querySelector('.bg-photo').hasAttribute('data-ready') ? 1 : null", 20000).catch((e) => e.message);
    check(desk === 1, 'the Desktop picture (the look-sync still) is shown', desk);
    if (!(await c.ev('activeIsNewTab()'))) { await c.ev('createTab(newTabUrl()), 1'); await c.waitFor('activeIsNewTab()', 8000); }

    const guestOf = async () => {
      for (let i = 0; i < 50; i++) {
        const ts = (await q.targets()).filter((t) => t.type === 'webview' && /newtab\.html/.test(String(t.url)));
        for (const t of ts) {
          const g = await new Cdp(t.webSocketDebuggerUrl).open();
          if (await g.ev("document.visibilityState === 'visible'").catch(() => false)) return g;
          g.close();
        }
        await sleep(200);
      }
      return null;
    };

    for (const kase of CASES) {
      const P = kase.place, label = kase.name;
      // C: every picture box the chrome gives the Home on screen is WRONG, in that Home's own px; A and B: the chrome's own
      const B = kase.wrong;
      const wrapped = await c.ev("(() => { if (!window.Frost || typeof Frost.payload !== 'function') return 'no Frost.payload';" +
        ' if (!window.__monTestPayload) window.__monTestPayload = Frost.payload;' +
        (B ? ' Frost.payload = function () { const p = window.__monTestPayload.apply(this, arguments); if (!p) return p;' +
          ' const t = getActiveTab(); const vr = t && t.viewEl ? t.viewEl.getBoundingClientRect() : { left: 0, top: 0 };' +
          ' return Object.assign({}, p, { picture: { left: vr.left + ' + B.left + ', top: vr.top + ' + B.top + ', width: ' + B.width + ', height: ' + B.height + ' } }); };'
          : ' Frost.payload = window.__monTestPayload;') +
        " return 'ok'; })()");
      check(wrapped === 'ok', label + (B ? ': the chrome gives the Home the wrong box' : ': the chrome gives the Home its own box'), wrapped);
      // the window's place, as the chrome hears it from Look Sync
      // The off-screen test window's own place (Look Sync's real 'lookplace' events) must not land after the told one:
      // while a place is told, a capture listener stops every other 'lookplace' before backdrop.js hears it.
      const told = await c.ev('(() => { const P = ' + JSON.stringify(P) + '; if (!window.LookSync) return "no LookSync"; try { LookSync.place = () => P; } catch (e) { return "LookSync.place is read-only"; }' +
        ' window.__monTestPlace = JSON.stringify(P);' +
        " if (!window.__monTestGate) { window.__monTestGate = true; document.addEventListener('lookplace', (e) => { if (window.__monTestPlace && JSON.stringify(e.detail) !== window.__monTestPlace) e.stopImmediatePropagation(); }, true); }" +
        " document.dispatchEvent(new CustomEvent('lookplace', { detail: P })); return 'ok'; })()");
      check(told === 'ok', label + ': the chrome is told the window place', told);
      const dx = P.display.x - P.content.x, dy = P.display.y - P.content.y;   // the monitor's top-left in window px
      const mon = { l: dx, t: dy, r: dx + P.display.width, b: dy + P.display.height };
      const lined = await c.waitFor("(() => { const e = document.querySelector('.bg-photo'); const s = Backdrop.toprowSource(); const pl = s && s.place;" +
        ' return e && e.hasAttribute(\'data-lined\') && e.hasAttribute(\'data-ready\') && Backdrop.state().state === \'ok\' && pl && pl.content.x === ' + P.content.x + ' && pl.content.y === ' + P.content.y +
        ' && pl.display.width === ' + P.display.width + ' && s.layout && s.layout.monW === ' + P.display.width + ' ? 1 : null; })()', 20000).catch((e) => e.message);
      check(lined === 1, label + ': the chrome lines the picture up with the told monitor', lined);
      await sleep(1500);   // the move ends (MOVE_END_MS), the push lands, place() runs, the shade fades settle

      // box = what the Home is given (wrapped in C); real = the chrome's own lined box, from the unwrapped payload
      const box = await c.ev("(() => { const vr = getActiveTab().viewEl.getBoundingClientRect(); const rel = (p) => p && p.picture ? [p.picture.left - vr.left, p.picture.top - vr.top, p.picture.width, p.picture.height].map((v) => Math.round(v * 10) / 10) : null;" +
        ' const p = Frost.payload(), q = (window.__monTestPayload || Frost.payload)(); return p && p.picture && q && q.picture ? { box: rel(p), real: rel(q), vr: [vr.left, vr.top, vr.width, vr.height], iw: q.iw, ih: q.ih } : null; })()');
      say(label + ': monitor in window px ' + JSON.stringify(mon) + ', the picture box given to the Home and the chrome\'s own ' + JSON.stringify(box));
      check(!!box && Math.abs(box.real[0] - (mon.l - box.vr[0])) <= 1 && Math.abs(box.real[1] - (mon.t - box.vr[1])) <= 1 && Math.abs(box.real[2] - P.display.width) <= 1,
        label + ': the chrome\'s own picture box is the told monitor, in the Home\'s px', box && { real: box.real, want: [mon.l - box.vr[0], mon.t - box.vr[1], P.display.width, P.display.height] });
      const g = await guestOf();
      if (!g || !box) { check(false, label + ': the Home guest is on screen and the chrome has a picture box', { guest: !!g, box }); continue; }
      const got = await g.waitFor('(() => { const gr = Frost.ground(); return gr && gr.ready && gr.box && Math.abs(gr.box.left - (' + box.box[0] + ')) < 1 && Math.abs(gr.box.top - (' + box.box[1] + ')) < 1 && Math.abs(gr.box.width - ' + box.box[2] + ') < 1 ? [gr.box.left, gr.box.top, gr.box.width, gr.box.height] : null; })()', 15000).catch((e) => e.message);
      check(Array.isArray(got), label + (B ? ': the Home holds the wrong box (the wrap took)' : ': the Home holds the chrome\'s lined box'), got);
      await sleep(600);
      const vr = box.vr;
      const isl = await g.ev('(() => { const geo = Frost.coverGeometry({ left: ' + box.real[0] + ', top: ' + box.real[1] + ', width: ' + box.real[2] + ', height: ' + box.real[3] + ' }, ' + box.iw + ', ' + box.ih + '); const out = [];' +
        " for (const f of document.querySelectorAll('.frost')) { if (!f.offsetWidth && !f.offsetHeight) continue; const r = f.getBoundingClientRect();" +
        " out.push({ name: f.id || String(f.className).split(' ').slice(0, 2).join('.'), clock: f.classList.contains('module-clock'), l: r.left, t: r.top, r: r.right, b: r.bottom," +
        " fx: parseFloat(f.style.getPropertyValue('--fx')), fy: parseFloat(f.style.getPropertyValue('--fy')), fw: parseFloat(getComputedStyle(f).getPropertyValue('--fw')), fh: parseFloat(getComputedStyle(f).getPropertyValue('--fh'))," +
        " wantFx: geo ? geo.ox - r.left : NaN, wantFy: geo ? geo.oy - r.top : NaN }); } return out; })()");
      const st = await g.ev('Frost.state()');
      say(label + ': state ' + JSON.stringify(st));
      if (B) check(!!st && typeof st.heal === 'string' && /uncovered/.test(st.heal), label + ': the islands heal the wrong box (Frost.state() says why)', st && st.heal);
      else check(!!st && !st.heal, label + ': no heal: the chrome\'s own lined box is kept', st && st.heal);

      // two captures at the same screen points: the islands as painted, then the chrome alone
      let imgI = null, imgC = null;
      try {
        const a = await capture(c);
        fs.writeFileSync(path.join(OUT, label + '-islands.png'), a);
        imgI = pngDecode(a);
        // the islands hidden through the CSSOM (the page's CSP refuses an injected <style>), for one capture
        const hid = await g.ev("(() => { let n = 0; for (const f of document.querySelectorAll('.frost')) { f.style.setProperty('visibility', 'hidden', 'important'); n++; }" +
          " return [n, [...document.querySelectorAll('.frost')].filter((f) => getComputedStyle(f).visibility !== 'hidden').length]; })()");
        check(hid[0] > 0 && hid[1] === 0, label + ': the islands are hidden for the chrome-only capture', hid);
        await sleep(400);
        const b = await capture(c);
        fs.writeFileSync(path.join(OUT, label + '-chrome.png'), b);
        imgC = pngDecode(b);
        await g.ev("(() => { for (const f of document.querySelectorAll('.frost')) f.style.removeProperty('visibility'); return 1; })()");
      } catch (e) { check(false, label + ': the two window captures', e.message); }
      if (!imgI || !imgC) { g.close(); continue; }
      const k = imgI.w / W;
      const bare = (img, x, y) => lum(img, Math.min(img.w - 1, Math.floor(x * k)), Math.min(img.h - 1, Math.floor(y * k))) <= BARE_LUM;
      const nearEdge = (x, y) => (Math.abs(x - mon.l) < EDGE || Math.abs(x - mon.r) < EDGE) && y > mon.t - EDGE && y < mon.b + EDGE
        || (Math.abs(y - mon.t) < EDGE || Math.abs(y - mon.b) < EDGE) && x > mon.l - EDGE && x < mon.r + EDGE;
      const compare = (x0, x1, y0, y1) => {
        let n = 0, chromeBare = 0, islandBare = 0, paintedOverBare = 0, bareUnderPicture = 0;
        for (let i = 0; i < 24; i++) for (let j = 0; j < 8; j++) {
          const x = vr[0] + x0 + ((i + 0.5) / 24) * (x1 - x0), y = vr[1] + y0 + ((j + 0.5) / 8) * (y1 - y0);
          if (x < 0 || y < 0 || x >= W || y >= H || nearEdge(x, y)) continue;
          const cb = bare(imgC, x, y), ib = bare(imgI, x, y);
          n++; if (cb) chromeBare++; if (ib) islandBare++;
          if (cb && !ib) paintedOverBare++;
          if (!cb && ib) bareUnderPicture++;
        }
        const s = (v) => (n ? v / n : 0);
        return { n, chromeBare: s(chromeBare), islandBare: s(islandBare), paintedOverBare: s(paintedOverBare), bareUnderPicture: s(bareUnderPicture) };
      };
      const painted = isl.filter((x) => !x.clock && x.r - x.l > 30 && x.b - x.t > 20);
      const rows = painted.map((x) => Object.assign({ x }, compare(x.l + 6, x.r - 6, x.t + 6, x.b - 6)));
      const fmt = (m) => 'n ' + m.n + ', chrome bare ' + m.chromeBare.toFixed(2) + ', island bare ' + m.islandBare.toFixed(2) + ', picture over bare ' + m.paintedOverBare.toFixed(2) + ', bare under picture ' + m.bareUnderPicture.toFixed(2);
      for (const m of rows) say(label + ': ' + m.x.name + ' [' + [m.x.l, m.x.t, m.x.r, m.x.b].map(Math.round) + '] ' + fmt(m));

      // the case can show what it is about
      if (mon.l <= 0 && mon.t <= 0 && mon.r >= W && mon.b >= H) check(rows.length > 0 && rows.every((m) => m.chromeBare <= 0.1), label + ': the chrome shows the picture behind every island (the window lies inside the monitor)', rows.map((m) => m.x.name + ' ' + m.chromeBare.toFixed(2)));
      else check(rows.some((m) => m.chromeBare >= 0.5), label + ': the chrome shows bare ground behind some island (past the monitor\'s edge)', rows.map((m) => m.x.name + ' ' + m.chromeBare.toFixed(2)));

      // Where the chrome shows bare ground (outside the monitor) an island must not lay its copy. Measured on the
      // CSS (the copy's rect against the monitor's, in the Home's px): the pixels cannot tell a copy from the
      // brightness check's film and separation layers, which an island over bare ground paints all the same.
      const monG = { l: mon.l - vr[0] - EDGE, t: mon.t - vr[1] - EDGE, r: mon.r - vr[0] + EDGE, b: mon.b - vr[1] + EDGE };
      const area = (l, t, r, b) => Math.max(0, r - l) * Math.max(0, b - t);
      const copyOutside = (x) => {
        const cl = Math.max(x.l, x.l + x.fx), ct = Math.max(x.t, x.t + x.fy), cr = Math.min(x.r, x.l + x.fx + x.fw), cb = Math.min(x.b, x.t + x.fy + x.fh);
        const all = area(cl, ct, cr, cb);
        const inside = area(Math.max(cl, monG.l), Math.max(ct, monG.t), Math.min(cr, monG.r), Math.min(cb, monG.b));
        return area(x.l, x.t, x.r, x.b) ? (all - inside) / area(x.l, x.t, x.r, x.b) : 0;
      };
      for (const m of rows) {
        const out = copyOutside(m.x);
        check(out <= MISMATCH, label + ': ' + m.x.name + ' lays no copy where the chrome shows bare ground (CSS)', 'copy outside the picture ' + out.toFixed(2) + ' of the island; pixels: ' + fmt(m));
        check(m.bareUnderPicture <= MISMATCH, label + ': ' + m.x.name + ' shows the picture where the chrome shows it (pixels)', fmt(m));
      }
      // the control: an island inside the picture, both sides picture, its copy lined up with the chrome's box
      const ctl = rows.find((m) => m.x.l + vr[0] > mon.l + EDGE && m.x.r + vr[0] < mon.r - EDGE && m.x.t + vr[1] > mon.t + EDGE && m.x.b + vr[1] < mon.b - EDGE);
      if (!ctl) check(false, label + ': a control island lies inside the picture');
      else {
        check(ctl.chromeBare <= 0.1 && ctl.islandBare <= 0.1, label + ': control ' + ctl.x.name + ': the chrome and the island both show the picture', fmt(ctl));
        const dfx = Math.abs(ctl.x.fx - ctl.x.wantFx), dfy = Math.abs(ctl.x.fy - ctl.x.wantFy);
        check(dfx <= 1 && dfy <= 1, label + ': control ' + ctl.x.name + ': its copy lines up with the chrome\'s lined picture (--fx/--fy)',
          { fx: ctl.x.fx, wantFx: Math.round(ctl.x.wantFx * 10) / 10, fy: ctl.x.fy, wantFy: Math.round(ctl.x.wantFy * 10) / 10 });
      }
      g.close();
    }
    await q.quit();
  } finally {
    try { fs.rmSync(lookDir, { recursive: true, force: true }); } catch (e) { /* temp */ }
  }
});
