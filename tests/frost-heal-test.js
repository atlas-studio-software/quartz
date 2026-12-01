// tests/frost-heal-test.js - the Home islands heal a picture box that leaves part of the page bare
// (frost.js healed, in place()), in plain node over the frost-page.js stand-in:
//   - a box whose copy covers the page is kept as told (the chrome's real box, and a lined-up box bigger
//     than the page); no box = cover on the page, as before;
//   - a stale box ([0,-100,900,1047] on a 1913 x 947 Home) makes the islands take the page's own cover,
//     Frost.state() says why, and the page writes ONE newtab:frost-heal line, numbers only;
//   - the line's rate limit: one per distinct box and page size, at most one per minute;
//   - the chrome never heals; the clock's samples (samplesAt) still read the box as told;
//   - lined up with the monitor (the chrome sends paint, the monitor's box): only the page inside it must be
//     covered (past the edge the chrome shows bare ground: no heal), and a wrong box heals to the picture
//     where the chrome lays it; paint null = the whole page, as before;
//   - app.js checks the line (numbers only) and log.js writes it in words, at most 20 per run.
//   node tests/frost-heal-test.js     -> "frost-heal: N passed, M failed"
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { makePage, HOME_ISLANDS } = require('./frost-page');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const F = require(path.join(ROOT, 'frost.js'));

const VIEW = { width: 1913, height: 947 };          // the Home under a 100 px chrome in a 1913 x 1047 window
const GOOD = { left: 0, top: -100, width: 1913, height: 1047 };
const STALE = { left: 0, top: -100, width: 900, height: 1047 };
const PANELS = HOME_ISLANDS.concat([{ name: 'a card on the right', cls: ['module', 'frost'], rect: { left: 1500, top: 300, width: 360, height: 200 } }]);
const COPIES = { rev: 1, iw: VIEW.width, ih: VIEW.height, light: 'data:image/jpeg;base64,QUFBQQ==', soft: 'data:image/jpeg;base64,QUFBQQ==',
  dim: 0.2, check: true, washRgb: '9 10 11' };
const grey = () => [120, 120, 120];

async function open(chrome, box) {
  const said = [];
  const page = makePage({ chrome, theme: 'dark', dim: 0.2, picture: grey, view: VIEW, panels: PANELS,
    console: { log(s) { said.push(String(s)); }, warn() {}, error() {} } });
  let t = 1000000;
  page.ctx.Date = { now: () => t };
  page.tick = (ms) => { t += ms; };
  page.said = said;
  page.heals = () => said.filter((s) => s.indexOf('newtab:frost-heal ') === 0);
  if (!chrome) {
    const r = page.ctx.__applyFrost(Object.assign({}, COPIES, { box }));
    check(r && r.ok === true, 'the Home takes the copies', r);
  }
  await page.settle();
  page.flush();
  return page;
}
const right = (page) => page.panels.find((n) => n.name === 'a card on the right');
/** Where the copy ends, in page px, for a panel: its left + --fx + --fw. */
function copyRight(page, n) {
  return n.getBoundingClientRect().left + parseFloat(n.style.getPropertyValue('--fx')) + parseFloat(page.docEl.style.getPropertyValue('--fw'));
}
const coverOf = (box) => F.coverGeometry(box, VIEW.width, VIEW.height);
const push = async (page, box) => { page.ctx.__applyFrost({ dim: 0.2, check: true, washRgb: '9 10 11', box }); await page.settle(); page.flush(); };

(async () => {
  // ---- 1. a box that covers the page is kept as told ----
  {
    const page = await open(false, GOOD);
    const g = coverOf(GOOD), n = right(page);
    check(n.style.getPropertyValue('--fx') === (g.ox - 1500).toFixed(1) + 'px' && n.style.getPropertyValue('--fy') === (g.oy - 300).toFixed(1) + 'px',
      'the chrome\'s real box: the copy sits where the box says', [n.style.getPropertyValue('--fx'), n.style.getPropertyValue('--fy')]);
    check(page.Frost.state().heal === '' && page.Frost.state().heals === 0, 'the real box: no heal (and Frost.state() reports the heal)', page.Frost.state());
    check(page.heals().length === 0, 'the real box: no heal line', page.said);
    const LINED = { left: -240, top: -310, width: 2600, height: 1500 };
    await push(page, LINED);
    const l = coverOf(LINED);
    check(n.style.getPropertyValue('--fx') === (l.ox - 1500).toFixed(1) + 'px' && page.Frost.state().heal === '', 'a lined-up box bigger than the page is kept as told', [n.style.getPropertyValue('--fx'), page.Frost.state().heal]);
    await push(page, null);
    check(n.style.getPropertyValue('--fx') === (-1500).toFixed(1) + 'px' && page.Frost.state().heal === '', 'no box: cover on the page, no heal', n.style.getPropertyValue('--fx'));
    check(page.heals().length === 0, 'still no heal line', page.heals());
  }

  // ---- 2. a stale box heals to the page's own cover, says why, one line ----
  {
    const page = await open(false, STALE);
    const bad = coverOf(STALE);
    check(bad.ox + bad.cw < VIEW.width - 1, 'the stale box\'s copy would end inside the page (the bug)', bad);
    for (const n of page.panels.filter((x) => x._classes.has('frost'))) {
      const r = n.getBoundingClientRect();
      const cr = copyRight(page, n);
      check(cr >= r.left + r.width - 1, 'healed: the copy reaches the right edge of ' + n.name, { right: r.left + r.width, copyRight: cr });
      check(n.style.getPropertyValue('--fx') === (0 - r.left).toFixed(1) + 'px' && n.style.getPropertyValue('--fy') === (0 - r.top).toFixed(1) + 'px',
        'healed: ' + n.name + ' takes the page\'s own cover', [n.style.getPropertyValue('--fx'), n.style.getPropertyValue('--fy')]);
    }
    const s = page.Frost.state();
    check(/leaves part of this page uncovered/.test(s.heal) && s.heals >= 1, 'Frost.state() says why', s);
    const lines = page.heals();
    check(lines.length === 1, 'ONE heal line', lines);
    let msg = null; try { msg = JSON.parse(lines[0].slice('newtab:frost-heal '.length)); } catch (e) { msg = null; }
    check(msg && JSON.stringify(msg.box) === '[0,-100,900,1047]' && JSON.stringify(msg.view) === '[1913,947]' && Array.isArray(msg.copy) && msg.copy.length === 4,
      'the line: the box, the page size and the copy, numbers only', msg);
    check(msg && Object.keys(msg).sort().join(',') === 'box,copy,view' && [].concat(msg.box, msg.view, msg.copy).every((v) => typeof v === 'number'), 'the line carries nothing else', msg);

    // ---- 3. the rate limit ----
    page.Frost.refresh(); page.flush(); page.fireWindow('resize'); page.flush();
    check(page.heals().length === 1, 'the same box placed again: no second line', page.heals().length);
    await push(page, { left: 0, top: -100, width: 880, height: 1047 });
    check(page.heals().length === 1, 'another bad box within a minute: no line (one per minute)', page.heals().length);
    check(/uncovered/.test(page.Frost.state().heal), 'it is healed all the same', page.Frost.state());
    page.tick(61000); page.Frost.refresh(); page.flush();
    check(page.heals().length === 2, 'that box after a minute: its line', page.heals().length);
    page.tick(61000); await push(page, STALE);
    check(page.heals().length === 2, 'the first box again, after a minute: no new line (once per distinct box)', page.heals().length);
    await push(page, GOOD);
    check(page.Frost.state().heal === '' && copyRight(page, right(page)) >= 1860 - 1, 'a good box again: the heal is off, the copy as told', page.Frost.state());
    // the clock's samples read the box as told (no clock change)
    await push(page, STALE);
    const pts = page.Frost.samplesAt({ x: 1500, y: 300, w: 360, h: 200 });
    check(!!pts && pts.samples.length === 40, 'samplesAt still answers under a stale box (the clock reads the box as told)', pts && pts.samples.length);
  }

  // ---- 4. the chrome never heals ----
  {
    const page = await open(true);
    page.Frost.refresh(); await page.settle(); page.flush();
    check(page.Frost.state().heal === '' && page.Frost.state().heals === 0 && page.heals().length === 0, 'the chrome: no heal, no line', page.Frost.state());
  }

  // ---- 6. lined up with the monitor: the chrome says where it lays the picture (paint) ----
  {
    // the Home at 0,100 in a 1913 x 1047 window whose content sits at 400,200 on a 1920 x 1080 monitor:
    // the monitor's box in the Home's px, the picture lined up to it; the chrome shows bare ground past x 1520, y 780
    const PAST = { left: -400, top: -300, width: 1920, height: 1080 };
    const INSIDE = { left: -100, top: -180, width: 2560, height: 1440 };   // a bigger monitor: it covers the page
    const pushP = async (page, box, paint) => { page.ctx.__applyFrost({ dim: 0.2, check: true, washRgb: '9 10 11', box, paint }); await page.settle(); page.flush(); };
    const page = await open(false, GOOD);
    await pushP(page, PAST, PAST);
    const n = right(page), p = coverOf(PAST);
    check(page.Frost.state().heal === '' && page.heals().length === 0, 'lined, past the monitor\'s edge: the chrome\'s own box is kept, no heal (the bare ground the chrome shows stays bare)', page.Frost.state());
    check(n.style.getPropertyValue('--fx') === (p.ox - 1500).toFixed(1) + 'px' && n.style.getPropertyValue('--fy') === (p.oy - 300).toFixed(1) + 'px',
      'lined, past the edge: the copy sits where the box says', [n.style.getPropertyValue('--fx'), n.style.getPropertyValue('--fy')]);

    await pushP(page, STALE, INSIDE);
    const s = page.Frost.state(), i = coverOf(INSIDE);
    check(/leaves part of this page uncovered where the window shows its picture lined up/.test(s.heal), 'lined, a wrong box: it heals, and says why', s.heal);
    for (const x of page.panels.filter((y) => y._classes.has('frost'))) {
      const r = x.getBoundingClientRect();
      check(x.style.getPropertyValue('--fx') === (i.ox - r.left).toFixed(1) + 'px' && x.style.getPropertyValue('--fy') === (i.oy - r.top).toFixed(1) + 'px',
        'lined, healed: ' + x.name + ' takes the picture where the chrome lays it (the monitor\'s box)', [x.style.getPropertyValue('--fx'), x.style.getPropertyValue('--fy')]);
    }
    check(page.heals().length === 1, 'lined, healed: its one line', page.heals());

    // its copy (cover, 2115 px wide) ends at x 1357, short of the monitor's edge at 1520
    await pushP(page, { left: 0, top: -100, width: 600, height: 1047 }, PAST);
    check(/lined up/.test(page.Frost.state().heal), 'lined past the edge, a box that leaves the monitor\'s part of the page bare: it heals', page.Frost.state().heal);
    await pushP(page, STALE, { left: 2000, top: 0, width: 400, height: 400 });
    check(page.Frost.state().heal === '', 'the page lies wholly past the monitor\'s edge: nothing to cover, no heal', page.Frost.state().heal);
    await pushP(page, STALE, null);
    check(/leaves part of this page uncovered, so the panels show the picture covering the page/.test(page.Frost.state().heal) && n.style.getPropertyValue('--fx') === (-1500).toFixed(1) + 'px',
      'not lined (paint null) again: the whole page must be covered, the page\'s own cover', [page.Frost.state().heal, n.style.getPropertyValue('--fx')]);
    await pushP(page, PAST, { left: 'x', top: 0, width: 10, height: 10 });
    check(/covering the page/.test(page.Frost.state().heal), 'a paint that is not a box counts as none (the whole page)', page.Frost.state().heal);

    const app = read('app.js'), bd = read('backdrop.js');
    check(/const lb = window\.Backdrop && typeof window\.Backdrop\.linedBox === 'function' \? window\.Backdrop\.linedBox\(\) : null;/.test(app)
      && /const small = \{ dim: p\.dim, check: p\.check, washRgb: p\.washRgb, box, paint, /.test(app), 'app.js sends paint (the lined box) with the box');
    check(/linedBox: function \(\) \{\n\s+if \(!shown \|\| !shown\.lined \|\| !placeNow \|\| !shown\.layout\) return null;\n\s+var o = monitorOffset\(placeNow\);/.test(bd), 'backdrop.js: the lined box comes from the window\'s place, null when not lined');
  }

  // ---- 5. app.js: the line is checked (numbers only) and goes to the log ----
  {
    const app = read('app.js');
    const a = app.indexOf("const FROST_HEAL_PREFIX = 'newtab:frost-heal ';"), b = app.indexOf('function handleFrostHealLine(');
    check(a > 0 && b > a, 'app.js has the prefix and the parser');
    const ctx = {};
    vm.createContext(ctx);
    if (a > 0 && b > a) vm.runInContext(app.slice(a, b) + '\nthis.parse = parseFrostHealLine;', ctx);
    else ctx.parse = () => null;             // no parser: every parse check below fails on its own
    const ok = ctx.parse('newtab:frost-heal {"box":[0,-100,900,1047],"view":[1913,947],"copy":[-480.5,-100,1380.5,947]}');
    check(ok && JSON.stringify(ok) === '{"box":[0,-100,900,1047],"view":[1913,947],"copy":[-480.5,-100,1380.5,947]}', 'a good line parses to numbers', ok);
    check(ctx.parse('newtab:frost-heal {"box":[0,-100,900,"x"],"view":[1913,947],"copy":[0,0,1,1]}') === null, 'a string in the box: refused');
    check(ctx.parse('newtab:frost-heal {"box":[0,-100,900,1047],"view":[1913],"copy":[0,0,1,1]}') === null, 'a short view: refused');
    check(ctx.parse('newtab:frost-heal {"box":[0,-100,900,1047],"view":[1913,947],"copy":[0,0,1,1],"url":"https://x.example/"}') !== null
      && JSON.stringify(ctx.parse('newtab:frost-heal {"box":[0,-100,900,1047],"view":[1913,947],"copy":[0,0,1,1],"url":"https://x.example/"}')).indexOf('example') < 0,
      'extra fields are dropped, never passed on');
    check(ctx.parse('newtab:frost-heal not json') === null && ctx.parse('newtab:clock-ink {}') === null, 'other text: refused');
    check(/viewEl\.addEventListener\('console-message', \(event\) => \{\n\s+handleFrostHealLine\(tab, viewEl, event && event\.message\);/.test(app), 'every Home guest\'s console lines reach the parser');
    check(/logEvent\('frost-heal', m\)/.test(app) && /if \(!tab \|\| tab\.viewEl !== viewEl \|\| !isNewTabUrl\(tab\.url\)\) return false;\n  const m = parseFrostHealLine/.test(app), 'only a Home tab\'s own line is logged');
  }

  // ---- 6. log.js: the words, at most 20 per run ----
  {
    const L = require(path.join(ROOT, 'log.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quartz-frost-heal-'));
    try {
      const file = path.join(dir, 'q.log');
      const log = L.createQuartzLog({ file, clock: () => 1700000000000, appDir: 'C:\\app', home: 'C:\\Users\\you', user: 'you', say: () => {} });
      log.start({ version: '0.1.0', electron: '44', chrome: '140', os: '10', pid: 1 });
      const lines = () => fs.readFileSync(file, 'utf8').split('\n').filter((l) => /Home islands:/.test(l));
      check(typeof log.frostHeal === 'function', 'log.js has frostHeal');
      if (typeof log.frostHeal !== 'function') log.frostHeal = () => false;   // the checks below fail on their own
      check(log.frostHeal({ box: [0, -100, 900, 1047], view: [1913, 947], copy: [-480.5, -100, 1380.5, 947] }) !== false, 'log.js writes the line');
      const want = 'Home islands: the picture box the window gave the Home (left 0, top -100, 900 x 1047) left part of the 1913 x 947 page uncovered (the blurred copy spans -480.5,-100 to 1380.5,947), so the islands show the picture covering the page instead';
      check(lines().length === 1 && String(lines()[0]).endsWith(want), 'the words', lines()[0]);
      check(log.frostHeal({ box: [0, 0, 'a', 1], view: [1, 1], copy: [0, 0, 1, 1] }) === false && lines().length === 1, 'not numbers: nothing written');
      for (let i = 0; i < 30; i++) log.frostHeal({ box: [0, -100, 900 - i, 1047], view: [1913, 947], copy: [0, 0, 1, 1] });
      check(lines().length === 20, 'at most 20 lines a run', lines().length);
      check(/\(Further lines like this one this run are not written\.\)$/.test(lines()[19]), 'the 20th says the rest are not written', lines()[19]);
      check(/kind === 'frost-heal'\) log\.frostHeal\(\{ box: p\.box, view: p\.view, copy: p\.copy \}\)/.test(read('log.js')), 'the chrome\'s log:event reaches it');
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* temp */ } }
  }

  console.log('frost-heal: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); console.log('frost-heal: ' + pass + ' passed, ' + (fail + 1) + ' failed'); process.exit(1); });
