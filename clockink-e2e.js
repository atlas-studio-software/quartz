// clockink-e2e.js - the Home clock's ink from the picture, in a real Quartz test instance over the repo's own
// built-in pictures only (assets/backgrounds; never the desktop's picture, never a real profile: the kit's
// --test-profile, LOOK_SYNC_DIR an empty temp folder).
//   1. Over a dark picture (Dark water) the block takes the light ink; over Peaks in cloud, the dark ink
//      (the clock-ink spec, section 6: light 1.98 / dark 6.13 there at 1536 x 864).
//   2. Every decision read the ground (both scores), the side is the better one or kept by the 0.5:1
//      margin, and time, AM/PM and date are painted that one ink, at full strength.
//   3. The scrim's box never reaches an island.
//   4. A theme flip decides nothing (the count stays) and keeps the ink.
//   5. A Dim drag (LookSync.previewGlass) decides nothing while it is held, and decides on its release.
//   6. The Brightness check off: light ink, no scrim, whatever the picture.
// One summary line: "clockink-e2e: N passed, M failed".
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, Cdp, sleep } = require('./tests/e2e-kit');
const CDP = 9663;
const INK = { light: 'rgb(238, 246, 247)', dark: 'rgb(15, 30, 33)' };

run('clockink-e2e', async ({ check, launch, say }) => {
  const lookDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quartz-clockink-sync-'));
  try {
    const q = await launch({ cdp: CDP, env: { LOOK_SYNC_DIR: lookDir } });
    const c = q.chrome;
    await c.ev("(() => { const t = getActiveTab(); if (!t || !isNewTabUrl(t.url)) createTab(newTabUrl()); return 1; })()");
    await c.waitFor('activeIsNewTab()', 15000);
    let g = null;
    for (let i = 0; i < 100 && !g; i++) {
      const ts = (await q.targets()).filter((x) => /newtab\.html/.test(String(x.url)) && x.webSocketDebuggerUrl);
      for (const t of ts) {
        const k = await new Cdp(t.webSocketDebuggerUrl).open();
        if (await k.ev("document.visibilityState === 'visible'").catch(() => false)) { g = k; break; }
        k.close();
      }
      if (!g) await sleep(150);
    }
    check(!!g, 'the Home guest is up');
    if (!g) return;
    const ink = () => g.ev('window.__clockInk ? window.__clockInk() : null');
    const until = async (pred, ms) => { const t0 = Date.now(); let m = null; while (Date.now() - t0 < ms) { m = await ink().catch(() => null); if (m && pred(m)) return m; await sleep(150); } return m; };
    const painted = () => g.ev("(() => { const col = (id) => getComputedStyle(document.getElementById(id)).color; const s = document.querySelector('#mod-clock .clock-scrim'); return { time: col('clock-time'), period: col('clock-period'), date: col('clock-date'), periodText: document.getElementById('clock-period').textContent, ink: document.getElementById('mod-clock').getAttribute('data-ink'), scrim: document.getElementById('mod-clock').style.getPropertyValue('--clock-scrim'), scrimHidden: !!(s && s.hidden) }; })()");
    const scrimHits = () => g.ev("(() => { const m = document.getElementById('mod-clock').getBoundingClientRect(); const s = document.querySelector('#mod-clock .clock-scrim'); const v = (n) => parseFloat(s.style.getPropertyValue(n)) || 0;" +
      " const box = { l: m.left + v('--scrim-x'), t: m.top + v('--scrim-y'), r: m.left + v('--scrim-x') + v('--scrim-w'), b: m.top + v('--scrim-y') + v('--scrim-h') };" +
      " const hits = []; for (const el of document.querySelectorAll('.frost')) { if (!el.offsetWidth && !el.offsetHeight) continue; const r = el.getBoundingClientRect(); if (r.right > box.l + 0.5 && r.left < box.r - 0.5 && r.bottom > box.t + 0.5 && r.top < box.b - 0.5) hits.push((el.id || el.className) + '@' + Math.round(r.left) + ',' + Math.round(r.top)); }" +
      " return { box: [box.l, box.t, box.r - box.l, box.b - box.t].map(Math.round), hits }; })()");
    const picture = async (id) => {
      const before = (await ink().catch(() => null)) || { count: 0 };
      await c.ev("Settings.setBackground({ kind: 'builtin', id: " + JSON.stringify(id) + " }), 1");
      const bg = await c.waitFor("(() => { const s = Backdrop.state(); return s.kind === 'builtin' && s.state === 'ok' && s.source && s.source.id === " + JSON.stringify(id) + " ? 1 : null; })()", 20000).catch((e) => ({ error: e.message }));
      check(!bg.error, id + ': the built-in picture is up', bg.error);
      const m = await until((x) => x.count > before.count && x.decision && x.decision.scores && x.decision.scores.light != null && x.decision.why.indexOf('picture') >= 0, 15000);
      await sleep(700);   // the fade (280 ms) has landed
      return m;
    };
    const sideOk = (m) => m && m.decision && (m.decision.side === (m.decision.scores.dark > m.decision.scores.light ? 'dark' : 'light') || /kept/.test(m.decision.reason));

    // 1 + 2 + 3
    const shots = [['dark-water', 'light'], ['cloud-peaks', 'dark'], ['misty-woods', null], ['sand-ripples', null]];
    for (const [id, want] of shots) {
      const m = await picture(id);
      const p = await painted().catch((e) => ({ error: e.message }));
      say(id + ': ' + JSON.stringify(m && m.decision));
      check(!!(m && m.decision && m.decision.check === 'on'), id + ': a decision read the picture under the clock (both scores)', m && m.decision);
      if (want) check(m && m.side === want, id + ': the block takes the ' + want + ' ink', m && { side: m.side, scores: m.decision && m.decision.scores });
      check(sideOk(m), id + ': the side is the better one, or kept by the 0.5:1 margin', m && m.decision);
      const want2 = m && INK[m.side];
      check(p && p.time === want2 && p.date === want2 && (!p.periodText || p.period === want2) && (m.side === 'dark') === (p.ink === 'dark'),
        id + ': time, AM/PM and date are painted the one ' + (m && m.side) + ' ink at full strength', p);
      check(p && Math.abs(parseFloat(p.scrim || '0') - m.scrim * 1) < 0.001 && (m.decision.scrim > 0 ? !p.scrimHidden : true), id + ': the scrim on screen is the decision\'s (' + (m && m.decision && m.decision.scrim) + ')', p);
      const hits = await scrimHits().catch((e) => ({ error: e.message }));
      check(hits && !hits.error && hits.hits.length === 0, id + ': the scrim\'s box never reaches an island', hits);
    }

    // 4: a theme flip decides nothing
    let m0 = await ink();
    await c.ev("setThemeMode('light'), 1");
    await c.waitFor("document.documentElement.getAttribute('data-theme') === 'light'", 5000).catch(() => null);
    await sleep(1200);
    let m1 = await ink();
    check(m1 && m0 && m1.count === m0.count && m1.side === m0.side, 'a theme flip decides nothing and keeps the ink', { before: m0 && [m0.count, m0.side], after: m1 && [m1.count, m1.side] });
    await c.ev("setThemeMode('dark'), 1");
    await c.waitFor("document.documentElement.getAttribute('data-theme') === 'dark'", 5000).catch(() => null);
    await sleep(800);

    // 5: a Dim drag is held, then released
    const hasPreview = await c.ev("!!(window.LookSync && typeof LookSync.previewGlass === 'function')").catch(() => false);
    if (!hasPreview) check(false, 'a Dim drag: LookSync.previewGlass is there to drive it', 'missing');
    else {
      m0 = await ink();
      await c.ev("LookSync.previewGlass('dark', { dim: 0.8 }), 1");
      await sleep(400);
      await c.ev("LookSync.previewGlass('dark', { dim: 0.6 }), 1");
      await sleep(1200);
      m1 = await ink();
      check(m1 && m1.count === m0.count, 'a Dim drag decides nothing while it is held', { before: m0 && m0.count, during: m1 && m1.count });
      await c.ev("LookSync.previewGlass('dark', null), 1");
      const m2 = await until((x) => x.count > m0.count, 5000);
      check(m2 && m2.count > m0.count, 'the Dim drag\'s release decides', { before: m0 && m0.count, after: m2 && m2.count, why: m2 && m2.decision && m2.decision.why });
    }

    // 6: the Brightness check off, over the pale picture
    await picture('cloud-peaks');
    m0 = await ink();
    await c.ev("(() => { const g = JSON.parse(JSON.stringify(Settings.get('glass') || {})); g.dark = Object.assign({}, g.dark, { dimAuto: false }); g.light = Object.assign({}, g.light, { dimAuto: false }); Settings.set({ glass: g }); return 1; })()");
    const off = await until((x) => x.count > (m0 ? m0.count : 0) && x.decision && x.decision.check === 'off', 8000);
    await sleep(700);
    const p = await painted().catch((e) => ({ error: e.message }));
    check(off && off.side === 'light' && off.decision.scrim === 0 && p && p.time === INK.light && p.date === INK.light && p.ink === null,
      'the Brightness check off: light ink and no scrim over Peaks in cloud', { decision: off && off.decision, painted: p });
    g.close();
  } finally {
    try { fs.rmSync(lookDir, { recursive: true, force: true }); } catch (e) { /* the OS cleans temp */ }
  }
});
