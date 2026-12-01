// frost-heal-e2e.js - the Home islands heal a wrong picture box, in a real off-screen Quartz test instance
// (tests/e2e-kit: --test-profile, its own CDP port 9669, LOOK_SYNC_DIR an empty temp folder, the built-in
// stone picture, dark, the exact-size window 1913 x 1047).
// The chrome's Frost.payload is wrapped so every picture box it gives a Home is [0, -100, 900, 1047]: the
// stale box behind the black strip (the copy then ends well inside the page). Two cases:
//   a. a fresh Home tab opened after the wrap;
//   b. that Home slept behind a page tab, then woken and shown.
// For each: the guest holds the wrong box (the wrap took), some island reaches past where the wrong box's
// copy ends (the case can show the bug), every island's copy (--fx/--fy/--fw/--fh) covers its own rect,
// the pixels in each island past the wrong copy's edge are not the bare dark ground (a window capture),
// Frost.state() says why, and quartz.log has the heal line.
//   node frost-heal-e2e.js [--out=suite-out]     -> "frost-heal-e2e: N passed, M failed"
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, Cdp, sleep, APP } = require('./tests/e2e-kit');
const { pngDecode, lum, capture } = require('./tools/look-shots');

const argv = process.argv.slice(2);
const opt = (k, d) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const OUT = path.join(path.resolve(opt('out', path.join(APP, 'suite-out'))), 'frost-heal');
const PORT = 9669;
const W = 1913, H = 1047;
const BG = 'stone';
const WRONG = { left: 0, top: -100, width: 900, height: 1047 };
const BARE_LUM = 24;          // the dark ground with the wash and a film over it stays below this
const BARE_SHARE = 0.3;       // more than this share of a band at BARE_LUM or under = a bare strip
const LOG_RE = /Home islands: the picture box the window gave the Home \(left 0, top -100, 900 x 1047\) left part of the \d+(\.\d)? x \d+(\.\d)? page uncovered/;

run('frost-heal-e2e', async ({ check, launch, say, profileDir }) => {
  fs.mkdirSync(OUT, { recursive: true });
  const lookDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quartz-frost-heal-'));
  try {
    const q = await launch({ cdp: PORT, env: { LOOK_SYNC_DIR: lookDir, QUARTZ_TEST_WINDOW_SIZE: W + 'x' + H, QUARTZ_TEST_WINDOW_EXACT: '1' } });
    const c = q.chrome;
    await c.waitFor('innerWidth === ' + W + ' && innerHeight === ' + H, 5000).catch(() => null);
    const win = await c.ev('[innerWidth, innerHeight, devicePixelRatio]');
    say('window ' + JSON.stringify(win));
    check(win[0] === W && win[1] === H, 'the window is exactly ' + W + ' x ' + H, win);
    await c.ev("setThemeMode('dark'), 1");
    await c.ev("Settings.setBackground({ kind: 'builtin', id: '" + BG + "' }), 1");
    await c.waitFor("(() => { const s = Backdrop.state(); return s.kind === 'builtin' && s.state === 'ok' ? 1 : null; })()", 20000).catch(() => null);
    // The copies from the FULL picture (frost.js pictureNow: .bg-clear-img once the Home's sharp layer is up), not the first
    // ones from the small .bg-photo bitmap: that one is rendered at the window's first size, which Windows clamps to a small
    // runner's screen before the exact size lands, so its aspect (and the wrong copy's edge below) would vary run to run.
    // And from THIS picture: the launch's own picture (the runner's desktop) also lands on the sharp layer, so 'full picture'
    // alone could still be its copies while the built-in one is being blurred (seen once: 1638 x 1023, then 2560 x 1707).
    // Wait until the copies are the built-in picture's own size, read by decoding its file here.
    const bgSize = await c.ev("(async () => { const s = Backdrop.state(); const u = s && s.source && s.source.url; if (!u) return null; const im = new Image(); im.src = u; await im.decode(); return [im.naturalWidth, im.naturalHeight]; })()").catch(() => null);
    say('the built-in picture is ' + JSON.stringify(bgSize));
    check(Array.isArray(bgSize) && bgSize[0] > 0, 'the built-in picture decodes in the chrome', bgSize);
    const ready = await c.waitFor("(() => { const p = window.Frost && Frost.payload ? Frost.payload() : null; return p && p.iw > 0 && Frost.state().source === 'full picture' && " +
      JSON.stringify(bgSize || [0, 0]) + ".join() === [p.iw, p.ih].join() ? [p.iw, p.ih] : null; })()", 20000).catch(() => null);
    check(Array.isArray(ready), 'the chrome has blurred copies of the full picture', ready);
    const [iw, ih] = Array.isArray(ready) ? ready : [0, 0];

    // A page tab in front, so the launch's own Home is hidden (never given the wrong box).
    await c.ev("createTab('about:blank'), 1");
    await sleep(800);
    // The wrap: every picture box the chrome gives the Home on screen is WRONG, in that Home's own px.
    const wrapped = await c.ev("(() => { if (!window.Frost || typeof Frost.payload !== 'function') return 'no Frost.payload';" +
      " if (!window.__healTestPayload) window.__healTestPayload = Frost.payload;" +
      " Frost.payload = function () { const p = window.__healTestPayload.apply(this, arguments); if (!p) return p;" +
      "   const t = getActiveTab(); const vr = t && t.viewEl ? t.viewEl.getBoundingClientRect() : { left: 0, top: 0 };" +
      "   return Object.assign({}, p, { picture: { left: vr.left + " + WRONG.left + ", top: vr.top + " + WRONG.top + ", width: " + WRONG.width + ", height: " + WRONG.height + " } }); };" +
      " return 'ok'; })()");
    check(wrapped === 'ok', 'the chrome gives every Home the wrong box', wrapped);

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
    const healLines = () => {
      try { return fs.readFileSync(path.join(profileDir, 'quartz.log'), 'utf8').split('\n').filter((l) => LOG_RE.test(l)); } catch (e) { return []; }
    };

    const measure = async (label, wantLines) => {
      const g = await guestOf();
      if (!g) { check(false, label + ': the Home guest is on screen'); return; }
      const got = await g.waitFor("(() => { const gr = window.Frost && Frost.ground ? Frost.ground() : null; return gr && gr.ready && gr.box ? [gr.box.left, gr.box.top, gr.box.width, gr.box.height] : null; })()", 15000).catch(() => null);
      check(JSON.stringify(got) === JSON.stringify([WRONG.left, WRONG.top, WRONG.width, WRONG.height]), label + ': the Home holds the wrong box (the wrap took)', got);
      await sleep(1500);   // place() runs on a frame; the shade fades settle
      const vr = await c.ev("(() => { const r = getActiveTab().viewEl.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()");
      const bad = await g.ev('(() => { const b = Frost.coverGeometry(' + JSON.stringify(WRONG) + ', ' + iw + ', ' + ih + '); return b ? b.ox + b.cw : null; })()');
      const isl = await g.ev("(() => { const out = []; for (const f of document.querySelectorAll('.frost')) { if (!f.offsetWidth && !f.offsetHeight) continue; const r = f.getBoundingClientRect();" +
        " const fx = parseFloat(f.style.getPropertyValue('--fx')), fy = parseFloat(f.style.getPropertyValue('--fy')); const cs = getComputedStyle(f); const fw = parseFloat(cs.getPropertyValue('--fw')), fh = parseFloat(cs.getPropertyValue('--fh'));" +
        " out.push({ name: f.id || String(f.className).split(' ').slice(0, 2).join('.'), clock: f.classList.contains('module-clock'), l: r.left, t: r.top, r: r.right, b: r.bottom, fx, fy, fw, fh }); } return out; })()");
      const st = await g.ev('Frost.state()');
      say(label + ': view ' + JSON.stringify(vr) + ' wrong copy ends at x ' + Math.round(bad) + ', ' + isl.length + ' islands, state ' + JSON.stringify(st));
      const past = isl.filter((x) => x.r > bad + 20);
      check(past.length > 0, label + ': some island reaches past the wrong copy\'s edge (x ' + Math.round(bad) + ')', isl.map((x) => x.name + ' ' + Math.round(x.l) + '-' + Math.round(x.r)));
      // the coverage this test is about, said outright: the chrome still sends the full picture's copies, and the four
      // islands right of the wrong copy's edge all reach past it (so each gets its pixel check below)
      const now = await c.ev('(() => { const p = window.__healTestPayload ? window.__healTestPayload() : null; return p ? [p.iw, p.ih] : null; })()');
      check(JSON.stringify(now) === JSON.stringify([iw, ih]), label + ': the chrome still sends the full picture\'s copies (' + iw + ' x ' + ih + ')', now);
      const PAST_NAMES = ['search', 'stats', 'mod-session', 'mod-stocks'];
      const missing = PAST_NAMES.filter((n) => !past.some((x) => x.name === n && !x.clock && x.r - x.l > 30 && x.b - x.t > 20));
      check(missing.length === 0, label + ': search, stats, mod-session and mod-stocks all reach past the wrong copy\'s edge (x ' + Math.round(bad) + ')', { missing, islands: isl.map((x) => x.name + ' ' + Math.round(x.l) + '-' + Math.round(x.r)) });

      // the CSS: every island's copy covers its own rect
      for (const x of isl) {
        const ok = [x.fx, x.fy, x.fw, x.fh].every(isFinite) && x.l + x.fx <= x.l + 1 && x.t + x.fy <= x.t + 1 && x.l + x.fx + x.fw >= x.r - 1 && x.t + x.fy + x.fh >= x.b - 1;
        check(ok, label + ': the copy covers ' + x.name, { rect: [x.l, x.t, x.r, x.b].map(Math.round), copy: [x.l + x.fx, x.t + x.fy, x.l + x.fx + x.fw, x.t + x.fy + x.fh].map(Math.round) });
      }

      // the pixels: a window capture; per island, the band past the wrong copy's edge is not bare ground
      let img = null;
      try {
        const buf = await capture(c);
        fs.writeFileSync(path.join(OUT, label + '.png'), buf);
        img = pngDecode(buf);
      } catch (e) { check(false, label + ': a window capture', e.message); }
      if (img) {
        const k = img.w / W;
        const share = (x0, x1, y0, y1) => {
          let n = 0, dark = 0;
          for (let i = 0; i < 24; i++) for (let j = 0; j < 8; j++) {
            const x = Math.floor((vr[0] + x0 + ((i + 0.5) / 24) * (x1 - x0)) * k), y = Math.floor((vr[1] + y0 + ((j + 0.5) / 8) * (y1 - y0)) * k);
            if (x < 0 || y < 0 || x >= img.w || y >= img.h) continue;
            n++; if (lum(img, x, y) <= BARE_LUM) dark++;
          }
          return n ? dark / n : 1;
        };
        const painted = isl.filter((x) => !x.clock && x.r - x.l > 30 && x.b - x.t > 20);
        const before = painted.filter((x) => x.r < bad - 20);
        if (before.length) {
          const s = share(before[0].l + 6, before[0].r - 6, before[0].t + 6, before[0].b - 6);
          check(s <= BARE_SHARE, label + ': control: an island inside the wrong copy (' + before[0].name + ') shows the picture, so dark here means bare', s.toFixed(2));
        } else say(label + ': no island lies wholly inside the wrong copy, so no pixel control');
        for (const x of painted.filter((y) => y.r > bad + 20)) {
          const s = share(Math.max(x.l, bad) + 6, x.r - 6, x.t + 6, x.b - 6);
          check(s <= BARE_SHARE, label + ': pixels: ' + x.name + ' shows the picture past x ' + Math.round(bad) + ' (no black strip)', 'bare share ' + s.toFixed(2));
        }
      }

      check(!!st && typeof st.heal === 'string' && /uncovered/.test(st.heal), label + ': Frost.state() says why it healed', st && st.heal);
      let lines = healLines();
      for (let i = 0; i < 15 && lines.length < wantLines; i++) { await sleep(200); lines = healLines(); }
      check(lines.length >= wantLines, label + ': quartz.log has the heal line (' + wantLines + ' so far: one per Home page)', lines.length + ' lines' + (lines.length ? ': ' + lines[lines.length - 1].slice(-200) : ''));
      check(lines.every((l) => !/https?:|file:|[A-Za-z]:\\|stone/.test(l)), label + ': the heal line carries no URL, path or picture name', lines);
      g.close();
    };

    // a. a fresh Home
    await c.ev('createTab(newTabUrl()), 1');
    await c.waitFor('activeIsNewTab()', 8000).catch(() => null);
    const homeId = await c.ev('getActiveTab().id');
    await measure('a-fresh', 1);

    // b. that Home slept behind a page tab, then woken and shown
    await c.ev("createTab('about:blank'), 1");
    await sleep(1200);
    const slept = await c.ev("sleepTab(tabs.find((x) => x.id === " + homeId + "), 'test')").catch((e) => 'error ' + e.message);
    say('sleep the Home: ' + JSON.stringify(slept));
    check(slept === true, 'b: the Home went to sleep', slept);
    await sleep(1200);
    await c.ev('activateTab(' + homeId + '), 1');
    await c.waitFor("(() => { const t = tabs.find((x) => x.id === " + homeId + "); return t && !t.asleep ? 1 : null; })()", 10000).catch(() => null);
    await measure('b-woken', 2);

    await c.ev('if (window.__healTestPayload) Frost.payload = window.__healTestPayload; 1').catch(() => 0);
    await q.quit();
  } finally {
    try { fs.rmSync(lookDir, { recursive: true, force: true }); } catch (e) { /* temp */ }
  }
});
