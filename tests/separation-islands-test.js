// tests/separation-islands-test.js - every island gets the separation values, in both themes
// (run: node tests/separation-islands-test.js).
// frost.js's DOM half runs in a stand-in page (tests/frost-page.js) that loads the real scripts in the real
// order (looksync/wash.browser.js, brightcheck.js, frost.js): the chrome, which blurs its own picture, and
// the Home guest, which takes the chrome's copies through window.__applyFrost. Over a picture with dark,
// mid and pale areas, every island must carry --film, --sep and --sep-rgb equal to what brightcheck.js
// filmFor (look-sync's panelLift with { separate: true }) says for the 40 samples behind it.
// Recompute: the values are worked out only when the brightness check is (a frame queued by a resize, a
// scroll, a theme flip, the check's switch, Frost.refresh after the picture, the Dim or a plate moved),
// never per frame at rest, and an unchanged answer writes nothing.
// One summary line: "separation-islands: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const { makePage, CHROME_ISLANDS, HOME_ISLANDS, HOME_WATCHED, mixedPicture } = require('./frost-page');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const F = require(path.join(ROOT, 'frost.js'));

const VIEW = { width: 1024, height: 512 };
const GEO = { ox: 0, oy: 0, cw: VIEW.width, ch: VIEW.height };
const PUSH = { rev: 1, iw: VIEW.width, ih: VIEW.height, light: 'data:image/jpeg;base64,QUFBQQ==', soft: 'data:image/jpeg;base64,QUFBQQ==',
  dim: 0.2, check: true, washRgb: '9 10 11' };

/** What an island must carry: filmFor on the samples behind it, as frost.js reads them. */
function expected(page, lumSize, n, dim, theme) {
  const r = n.getBoundingClientRect();
  const a = F.liftFromPixels(page.lum(lumSize.w, lumSize.h), GEO, { x: r.left, y: r.top, w: n.offsetWidth, h: n.offsetHeight }, dim, true, theme);
  return { film: a.alpha.toFixed(2), sep: a.sep.toFixed(2), rgb: a.sepRgb.join(' '), raw: a };
}

async function open(chrome, theme) {
  const page = makePage({ chrome, theme, dim: 0.2, picture: mixedPicture, view: VIEW, panels: chrome ? CHROME_ISLANDS : HOME_ISLANDS });
  if (!chrome) {
    HOME_WATCHED.forEach((s) => page.Frost.watch(s));
    const r = page.ctx.__applyFrost(PUSH);
    check(r && r.ok === true, 'the Home guest takes the chrome\'s copies', r);
  }
  await page.settle();
  page.flush();
  return page;
}

function verify(page, chrome, theme, label) {
  // the chrome reads its 512 px copies; the guest reads the pushed copies at their own size
  const lumSize = chrome ? { w: 512, h: 256 } : { w: VIEW.width, h: VIEW.height };
  let seps = 0, films = 0;
  for (const n of page.panels) {
    const got = page.sep(n), want = expected(page, lumSize, n, 0.2, theme);
    if (want.raw.sep > 0) seps++;
    if (want.raw.alpha > 0) films++;
    check(got.film === want.film && got.sep === want.sep && got.rgb === want.rgb,
      label + ': ' + n.name + ' gets film ' + want.film + ', sep ' + want.sep + ' of ' + want.rgb, { got, want: { film: want.film, sep: want.sep, rgb: want.rgb, separate: want.raw.separate } });
  }
  const st = page.Frost.state();
  check(st.state === 'ok' && st.panels === page.panels.length && st.seps === seps && st.films === films,
    label + ': Frost.state() counts ' + page.panels.length + ' islands, ' + films + ' with film, ' + seps + ' with a separation layer', st);
  return seps;
}

(async () => {
  /* ---- every island, both pages, both themes ---- */
  for (const chrome of [true, false]) {
    for (const theme of ['dark', 'light']) {
      const label = (chrome ? 'chrome' : 'Home guest') + ', ' + theme;
      const page = await open(chrome, theme);
      check(page.Frost && page.BrightCheck && page.BrightCheck.separates === true, label + ': brightcheck.js in the page separates');
      const seps = verify(page, chrome, theme, label);
      check(seps > 0, label + ': the picture is one where some island needs a separation layer (the test is not trivial)', seps);
    }
  }

  /* ---- recompute only with the check ---- */
  {
    const page = await open(true, 'dark');
    check(page.pendingFrames() === 0, 'at rest: no frame queued');
    const calls = page.rafCalls();
    await page.settle();
    check(page.rafCalls() === calls && page.flush() === 0, 'at rest: nothing asks for a frame (never per frame at rest)', page.rafCalls() - calls);
    // an unchanged answer writes nothing
    let writes = 0;
    for (const n of page.panels) { const sp = n.style.setProperty; n.style.setProperty = function (k, v) { if (/^--(sep|sep-rgb|film)$/.test(k)) writes++; return sp.call(this, k, v); }; }
    page.fireWindow('resize');
    check(page.pendingFrames() === 1, 'a resize queues one frame');
    page.flush();
    check(writes === 0, 'the same picture, the same answer: --film, --sep and --sep-rgb are not written again', writes);
    // each trigger queues one frame, and the frame recomputes
    page.fireWindow('scroll'); check(page.pendingFrames() === 1, 'a scroll queues one frame'); page.flush();
    page.Frost.refresh(); check(page.pendingFrames() === 1, 'Frost.refresh (a plate moved, islands.js) queues one frame'); page.flush();
    page.docEl.style.setProperty('--chrome-glass-a', '0.5');
    page.fireDoc('backdropchange');
    check(page.pendingFrames() === 1, 'the Dim changing (backdrop.js backdropchange) queues one frame');
    page.flush();
    {
      const n = page.panels.find((p) => p.name === 'tabs plate'), want = expected(page, { w: 512, h: 256 }, n, 0.5, 'dark'), got = page.sep(n);
      check(got.film === want.film && got.sep === want.sep, 'after the Dim moved to .50: the tabs plate is worked out at .50', { got, want: [want.film, want.sep] });
    }
    page.docEl.style.setProperty('--chrome-glass-a', '0.2');
    page.fireDoc('backdropchange'); page.flush();
    page.docEl.setAttribute('data-theme', 'light');
    check(page.pendingFrames() === 1, 'a theme flip queues one frame');
    page.flush();
    verify(page, true, 'light', 'after a flip to light');
    page.docEl.removeAttribute('data-theme');
    page.flush();
    verify(page, true, 'dark', 'after a flip back to dark');
    // a new picture: the copies are blurred again and the islands follow
    page.photo.style.backgroundImage = 'url("another.jpg")';
    page.fireDoc('backdropchange');
    await page.settle(); page.flush();
    check(page.pendingFrames() === 0 && page.Frost.state().state === 'ok', 'a new picture: re-blurred, re-placed, then at rest again');
  }

  /* ---- the source: the layer is written in place() only, next to the film ---- */
  {
    const fjs = read('frost.js');
    const code = fjs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const at = (s) => code.indexOf(s);
    const place = at('function place()'), queue = at('function queue()');
    // --film and --sep go through setShade (the shade fade, tests/shade-fade-test.js); --sep-rgb is written as is
    const writesSep = code.split("setShade(f, '--sep', ").length - 1, writesRgb = code.split("f.style.setProperty('--sep-rgb', ").length - 1;
    const i = at("setShade(f, '--sep', "), j = at("f.style.setProperty('--sep-rgb', "), k = at("setShade(f, '--film', ");
    check(writesSep === 1 && writesRgb === 1 && place > 0 && [i, j, k].every((x) => x > place && x < queue),
      "frost.js writes --sep and --sep-rgb once each, in place() beside --film", { writesSep, writesRgb });
    check(!/setInterval|setTimeout\(\s*place|requestAnimationFrame\(\s*function\s+tick/.test(code), 'frost.js has no timer or animation loop for the islands');
    check(/var lift = !checkOn \? null/.test(code) && /BC\.filmFor\(samplesFromPixels\(lum, geo, rect\) \|\| \[\], dim, checkOn, theme\)/.test(code),
      'the values come from brightcheck.js filmFor (the one adapter), with the check off giving none');
    const bc = read('brightcheck.js').replace(/\/\*[\s\S]*?\*\//g, '');
    check(/LS\.panelLift\(look, t, samples, \{ separate: true \}\)/.test(bc), 'brightcheck.js asks panelLift with { separate: true }');
  }

  /* ---- the pages wire it: both load the three scripts, the Home islands are watched ---- */
  {
    const njs = read('newtab.js');
    for (const s of HOME_WATCHED) check(njs.indexOf("window.Frost.watch('" + s + "');") >= 0, "newtab.js has frost.js place '" + s + "' (it gets the layer)");
    const ijs = read('islands.js');
    for (const id of ['workspace-pill', 'newtab', 'tabsearch-btn']) check(ijs.indexOf("document.getElementById('" + id + "')") >= 0, 'islands.js makes #' + id + ' an island');
    check(ijs.indexOf("p.className = 'isl-plate frost island';") >= 0 && ijs.indexOf("omnibox.classList.add('frost', 'island')") >= 0, 'islands.js: the plates and the address bar are islands');
  }

  console.log('separation-islands: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL the test threw: ' + (e && e.stack || e)); console.log('separation-islands: ' + pass + ' passed, ' + (fail + 1) + ' failed'); process.exit(1); });
