// tools/logo-shots.js -- pictures of the Home logo piece (newtab.html .home-logo) over a dark picture,
// a light picture and the plain fill, in the dark and the light theme: six crops of the window around
// the logo. NOT part of the suite (tools/run-suite.js does not list it): it takes the pictures and
// checks only that they are real and that the logo on screen is the full-colour mark.
//
//   node tools/logo-shots.js [--out=<dir>] [--cdp=9665] [--dark=dark-water] [--light=snow-peak]
//
// Writes <out>/logo-shots/logo-<theme>-<backdrop>.png (default <out>: suite-out in the repo), where
// <backdrop> is the dark picture's id, the light picture's id, or "plain" (Settings.setBackground
// { kind: 'none' }). The pictures are the repo's own (assets/backgrounds/<id>.jpg), never a desktop
// record: LOOK_SYNC_DIR is an empty temp folder.
//
// How: one real Quartz test instance through tests/e2e-kit.js (--test-profile, off-screen and watched,
// its own CDP port 9665), 1536x864 like look-shots.js. Each shot is a whole-viewport capture of the
// chrome page (no clip: a clip reaches the guest, see look-shots.js), cut down to the logo's box plus
// 48 px round it and written as a new PNG. Checks per shot:
//   - the logo is the colour mark: its <img> loaded assets/quartz-logo.svg and no rule swapped it
//     (computed `content` is not a url());
//   - the colour shows: in the Home guest's own capture (the picture is not in it, so only the logo's
//     opaque pixels count) the logo's box holds blue pixels of the mark's crystal (blue over red by 40+);
//   - the Home tab's icon is still the light one-ink mark (app.js HOME_ICON);
//   - the backdrop is the one asked for.
// Ends with the kit's one summary line: "logo-shots: N passed, M failed".
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { run, Cdp, sleep, APP } = require('../tests/e2e-kit');
const { pngDecode, capture } = require('./look-shots');

const argv = process.argv.slice(2);
const opt = (k, d) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const OUT = path.resolve(opt('out', path.join(APP, 'suite-out')));
const SHOTS = path.join(OUT, 'logo-shots');
const PORT = Number(opt('cdp', '9665'));
const DARK = opt('dark', 'dark-water');
const LIGHT = opt('light', 'snow-peak');
const W = 1536, H = 864, PAD = 48;
const THEMES = ['dark', 'light'];

for (const id of [DARK, LIGHT]) {
  if (require.main === module && (!/^[a-z0-9-]+$/.test(id) || !fs.existsSync(path.join(APP, 'assets', 'backgrounds', id + '.jpg')))) {
    console.log('logo-shots: 0 passed, 1 failed  (no picture assets/backgrounds/' + id + '.jpg)');
    process.exit(1);
  }
}

/* ---- PNG out: RGBA, filter 0, one IDAT ----------------------------------------------------------- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(kind, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** A w x h crop at (x, y) of a decoded image, as a PNG. */
function pngCrop(img, x, y, w, h) {
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let j = 0; j < h; j++) {
    raw[j * (w * 4 + 1)] = 0;
    for (let i = 0; i < w; i++) {
      const s = ((y + j) * img.w + (x + i)) * 4, d = j * (w * 4 + 1) + 1 + i * 4;
      raw[d] = img.px[s]; raw[d + 1] = img.px[s + 1]; raw[d + 2] = img.px[s + 2]; raw[d + 3] = img.px[s + 3];
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** Opaque pixels in a box of the guest's own capture whose blue is over their red by 40 or more. */
function bluePixels(img, box) {
  let n = 0;
  for (let y = Math.max(0, box.y); y < Math.min(img.h, box.y + box.h); y++) for (let x = Math.max(0, box.x); x < Math.min(img.w, box.x + box.w); x++) {
    const o = (y * img.w + x) * 4;
    if (img.px[o + 3] >= 250 && img.px[o + 2] - img.px[o] >= 40) n++;
  }
  return n;
}

if (require.main === module) run('logo-shots', async ({ check, launch, say }) => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const lookDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quartz-logo-shots-sync-'));
  say('pictures to ' + SHOTS + '; dark ' + DARK + ', light ' + LIGHT + ', plain; LOOK_SYNC_DIR ' + lookDir);
  const ACTIVE_NT = "(() => { const t = getActiveTab(); return !!t && t.kind === 'page' && isNewTabUrl(t.url); })()";
  try {
    const q = await launch({ cdp: PORT, env: { LOOK_SYNC_DIR: lookDir, QUARTZ_TEST_WINDOW_SIZE: W + 'x' + H, QUARTZ_TEST_WINDOW_EXACT: '1' } });
    const chrome = q.chrome;
    await chrome.waitFor('innerWidth === ' + W + ' && innerHeight === ' + H, 5000).catch(() => null);
    say('window content ' + JSON.stringify(await chrome.ev('[innerWidth, innerHeight, devicePixelRatio]')));
    if (!(await chrome.ev(ACTIVE_NT))) { await chrome.ev('createTab(newTabUrl()), 1'); await chrome.waitFor(ACTIVE_NT, 8000); }
    await chrome.ev('(() => { const keep = getActiveTab(); for (const t of tabs.slice()) if (t !== keep && !isKeptPhoneTab(t)) closeTab(t.id); return tabs.length; })()').catch(() => 0);
    await chrome.ev('document.activeElement && document.activeElement.blur && document.activeElement.blur(), 1').catch(() => 0);

    const backdrops = [
      { name: DARK, set: "{ kind: 'builtin', id: " + JSON.stringify(DARK) + ' }', ok: "s.kind === 'builtin' && s.state === 'ok' && s.source && s.source.id === " + JSON.stringify(DARK) },
      { name: LIGHT, set: "{ kind: 'builtin', id: " + JSON.stringify(LIGHT) + ' }', ok: "s.kind === 'builtin' && s.state === 'ok' && s.source && s.source.id === " + JSON.stringify(LIGHT) },
      { name: 'plain', set: "{ kind: 'none' }", ok: "s.kind === 'none' && s.state === 'ok'" },
    ];
    for (const b of backdrops) {
      await chrome.ev('Settings.setBackground(' + b.set + '), 1');
      const bg = await chrome.waitFor('(() => { const s = Backdrop.state(); return ' + b.ok + ' ? s : null; })()', 20000).catch((e) => ({ error: e.message }));
      check(!bg.error, b.name + ': the backdrop is up', bg.error || (bg.source && (bg.source.fileName || bg.source.type)));
      for (const theme of THEMES) {
        const name = 'logo-' + theme + '-' + b.name;
        await chrome.ev('setThemeMode(' + JSON.stringify(theme) + '), 1');
        await chrome.waitFor("document.documentElement.getAttribute('data-theme') === " + JSON.stringify(theme), 5000);
        let guest = null;
        for (let i = 0; i < 60 && !guest; i++) {
          const ts = (await q.targets()).filter((t) => t.type === 'webview' && /newtab\.html/.test(String(t.url)));
          for (const t of ts) {
            const c = await new Cdp(t.webSocketDebuggerUrl).open();
            const ok = await c.ev("document.visibilityState === 'visible' && document.documentElement.getAttribute('data-theme') === " + JSON.stringify(theme)).catch(() => false);
            if (ok) { guest = c; break; }
            c.close();
          }
          if (!guest) await sleep(200);
        }
        check(!!guest, name + ': the Home guest is on screen in the ' + theme + ' theme');
        if (!guest) continue;
        await sleep(1500);   // the picture's fade-in, the guest's lift-in, the theme's own transitions
        const logo = await guest.ev("(() => { const i = document.querySelector('.home-logo'); if (!i) return null; const r = i.getBoundingClientRect(); const cs = getComputedStyle(i);" +
          " return { src: i.currentSrc || i.src, loaded: i.complete && i.naturalWidth > 0, content: cs.content, filter: cs.filter, hidden: i.hidden || cs.display === 'none' || cs.visibility === 'hidden', x: r.left, y: r.top, w: r.width, h: r.height }; })()").catch((e) => ({ error: e.message }));
        check(!!logo && !logo.error && logo.loaded && /\/assets\/quartz-logo\.svg$/.test(logo.src) && !/url\(/.test(String(logo.content)) && !logo.hidden && logo.w > 0,
          name + ': the Home logo is the full-colour mark, loaded, not swapped', logo);
        const tab = await chrome.ev("(() => { const t = getActiveTab(); return { icon: t && t.iconEl ? t.iconEl.getAttribute('src') : null, home: HOME_ICON }; })()").catch((e) => ({ error: e.message }));
        check(!!tab && !tab.error && /\/assets\/quartz-logo-light\.svg$/.test(String(tab.home)) && tab.icon === tab.home, name + ': the Home tab icon is still the light mark', tab);
        const rect = await chrome.ev('(() => { const r = getActiveTab().viewEl.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()');
        try {
          const g = pngDecode(await capture(guest));
          if (logo && !logo.error) {
            const blue = bluePixels(g, { x: Math.round(logo.x), y: Math.round(logo.y), w: Math.round(logo.w), h: Math.round(logo.h) });
            check(blue >= 40, name + ': the mark\'s colour shows (blue crystal pixels in the logo\'s box, the Home guest alone)', blue + ' blue pixels');
          }
          const win = pngDecode(await capture(chrome));
          const x = Math.max(0, Math.round(rect.x + (logo ? logo.x : 0)) - PAD), y = Math.max(0, Math.round(rect.y + (logo ? logo.y : 0)) - PAD);
          const w = Math.min(win.w - x, Math.round(logo ? logo.w : 56) + 2 * PAD), h = Math.min(win.h - y, Math.round(logo ? logo.h : 56) + 2 * PAD);
          const file = path.join(SHOTS, name + '.png');
          fs.writeFileSync(file, pngCrop(win, x, y, w, h));
          const back = pngDecode(fs.readFileSync(file));
          check(back.w === w && back.h === h, name + ': saved ' + file, back.w + 'x' + back.h + ' at ' + x + ',' + y + ' of the ' + win.w + 'x' + win.h + ' window');
        } catch (e) {
          check(false, name + ': saved', e.message);
        }
        guest.close();
      }
    }
    await q.quit();
  } finally {
    try { fs.rmSync(lookDir, { recursive: true, force: true }); } catch (e) { /* the OS cleans temp */ }
  }
});
