#!/usr/bin/env node
'use strict';
/*
 * probe.js -- does a sign-in page refuse Quartz, and does the sign-in fix change that?
 *
 *   node tools/signin-probe/probe.js --before=<worktree at 46e022e> --after=<worktree with the fix>
 *        [--out=<folder>] [--sites=google,twitch,modrinth] [--tries=2] [--check]
 *
 * It starts the two worktrees' own copies the way the real one is started
 * (node_modules\electron\dist\Quartz.exe "<folder>"), one at a time, each with a new throwaway profile,
 * opens the site's sign-in page in a tab, types a made-up address and reads what the page says.
 * --check looks at the two folders and starts nothing. RUN.md has the exact commands.
 *
 * WHAT EACH RESULT MEANS (Google; verdict() below is the code of this list)
 *   before REFUSED, after PASSED      The cause and the fix are supported: only the User-Agent differs
 *                                     between the two folders.
 *   before NOT refused                The cause is NOT proven. The refusal the user saw came from
 *                                     something this run does not reproduce (the account, the network,
 *                                     the profile, the time), and a passing "after" says nothing.
 *   before REFUSED, after REFUSED     The fix is not enough. Something else gives the browser away. It can
 *                                     also be the debugging port this probe drives the page through, so
 *                                     try the fixed copy once by hand before giving up on the fix.
 *   the tries of one side disagree    Not proven either way: Google is not answering the same each time.
 *   CAPTCHA, unclear or an error      No answer. The probe never solves or works round a CAPTCHA.
 *   INVALID                           A side did not send the User-Agent it is there to send, so its
 *                                     answer is about something else.
 * PASSED means Google got past the email step: "Couldn't find your Google Account", or a password box.
 * It does not show a finished sign-in, which needs a real account, and it does not cover the
 * "Sign in with Google" popup other sites open.
 *
 * Twitch and Modrinth get one try a side. The fix does not touch them, so they are there to show whether
 * they refuse Quartz at all, in the page's own words. Modrinth's form has a Cloudflare CAPTCHA: nothing is
 * typed unless it has cleared by itself. A try that ends in an error or an unclear page still reports the
 * page's text, the boxes and frames on it, whether it was blank, and a screenshot.
 *
 * WHAT IT LEAVES ALONE. The user's profile, the running Quartz, and the ports Quartz uses. A folder that
 * is not a linked worktree is refused, because the running copy lives in the main clone. The window is
 * made off-screen, never focused and muted, and a watcher (testwatch.js) stops the run if it ever
 * touches the visible desktop. It ends only the process it started and that process's own helpers
 * (matched by the throwaway profile's random name), by PID. Hard time limit: HARD_LIMIT_MS.
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const BASE = '46e022e';
const HARD_LIMIT_MS = 15 * 60 * 1000;
const MIN_FREE_GB = 3;
const GOOGLE_HOSTS = ['accounts.google.com', 'accounts.youtube.com'];
const SITES = ['google', 'twitch', 'modrinth'];
/** Ports Quartz or its tests own: never opened, whether or not something listens on them. */
const portAllowed = (p) => p > 1024 && p < 65536 && p !== 9219 && p !== 9222 && !(p >= 9341 && p <= 9349);

/* ---- reading a page: pure, so tests/signin-probe-test.js covers every branch ------------------ */
const oneLine = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n || 260);
/** The lines a page shows now that it did not show before the form was sent. */
function newLines(before, after) {
  const old = new Set(String(before || '').split('\n').map((l) => l.trim()).filter(Boolean));
  return String(after || '').split('\n').map((l) => l.trim()).filter((l) => l && !old.has(l)).join(' / ');
}
const uaKind = (ua) => (!ua ? 'none' : /\b(Quartz|Electron)\//.test(ua) ? 'own' : 'chrome-only');
const UA_WORDS = { none: 'not seen', own: 'names Quartz and Electron', 'chrome-only': 'plain Chrome' };

const NOT_SUPPORTED = /browser (is not|isn.t|is no longer|not)( currently)? supported|unsupported browser|not supported (in|on|by) (your|this) browser|(use|try) (a|another|one of) .{0,30}(recommended|supported|different) browser/i;
const WRONG_LOGIN = /incorrect|does not exist|doesn.t exist|not found|couldn.t find|invalid|no account|wrong (password|username|email)|credentials|(don.t|doesn.t|do not|does not) match/i;

/**
 * What a sign-in page answered: 'refused' | 'passed' | 'captcha' | null (nothing it knows yet). s: PAGE_STATE.
 * sentText: the page's text just before the form was sent, or null while nothing has been sent.
 */
function classify(site, s, sentText) {
  if (site === 'google') {
    if (/may not be secure|couldn.t sign you in/i.test(s.text) || /\/signin\/rejected/.test(s.path)) return 'refused';
    if (s.captcha || /not a robot|type the text you/i.test(s.text)) return 'captcha';
    if (/couldn.t find (your|this|that) (google )?account/i.test(s.text) || (s.password && !s.email)) return 'passed';
    return null;
  }
  const fresh = sentText === null ? s.text : newLines(sentText, s.text);
  if (NOT_SUPPORTED.test(fresh)) return 'refused';
  if (sentText !== null && WRONG_LOGIN.test(fresh)) return 'passed';
  if (s.captcha && site === 'twitch') return 'captcha';
  return null;
}

/**
 * Did this try send what its side is there to send? '' or the reason it did not. Google only.
 * A header the net log did not show is said in the result line and does not void the try by itself.
 */
function sideProblem(r) {
  if (r.site !== 'google') return '';
  const want = r.side === 'after' ? 'own' : 'chrome-only';
  if (r.webdriver) return 'navigator.webdriver was true, which a normal Quartz never shows';
  if (r.pageUa && uaKind(r.pageUa) !== want) return 'the page read a User-Agent that ' + (uaKind(r.pageUa) === 'own' ? 'names Quartz' : 'is plain Chrome');
  if (r.sentUa && uaKind(r.sentUa) !== want) return 'the request carried a User-Agent that ' + (uaKind(r.sentUa) === 'own' ? 'names Quartz' : 'is plain Chrome');
  return '';
}

/** { code, line } for one site from its tries: [{ site, side, outcome, ... }]. */
function verdict(site, all) {
  const rs = all.filter((r) => r.site === site);
  const of = (side) => rs.filter((r) => r.side === side);
  const b = of('before'), a = of('after');
  const tally = (l) => (l.length ? l.map((r) => r.outcome).join(', ') : 'not run');
  const counts = ' (before: ' + tally(b) + '; after: ' + tally(a) + ')';
  const every = (l, o) => l.length > 0 && l.every((r) => r.outcome === o);
  const bad = rs.map((r) => (sideProblem(r) ? r.side + ' try ' + r.n + ': ' + sideProblem(r) : '')).filter(Boolean);
  if (bad.length) return { code: 'INVALID', line: 'INVALID: ' + bad.join('; ') + '. These answers are about something else' + counts };
  const answered = (l) => l.length > 0 && l.every((r) => r.outcome === 'refused' || r.outcome === 'passed');
  if (site !== 'google') {
    if (!answered(b) && !answered(a)) return { code: 'NO ANSWER', line: 'NO ANSWER: the page did not say whether it takes this browser' + counts };
    const both = [...b, ...a];
    if (both.some((r) => r.outcome === 'refused') && both.some((r) => r.outcome === 'passed')) return { code: 'MIXED', line: 'MIXED: one copy was refused and the other was not, on one try each, so nothing is proven' + counts };
    if (both.some((r) => r.outcome === 'refused')) return { code: 'REFUSED', line: 'REFUSED: this site turns Quartz away, and the Google fix is not meant to change that' + counts };
    return { code: 'NOT REFUSED', line: 'NOT REFUSED: the page took the browser and only turned down the made-up name' + counts };
  }
  if (b.some((r) => r.outcome === 'passed') && b.some((r) => r.outcome === 'refused')) return { code: 'MIXED', line: 'MIXED: the unfixed copy was refused once and let through once, so nothing is proven either way' + counts };
  if (b.some((r) => r.outcome === 'passed')) return { code: 'BEFORE NOT REFUSED', line: 'BEFORE WAS NOT REFUSED: the cause is NOT proven, and a passing "after" says nothing' + counts };
  if (!answered(b) || !answered(a)) return { code: 'NO ANSWER', line: 'NO ANSWER: a try ended on a CAPTCHA, an error or a page this probe does not know' + counts };
  if (every(a, 'refused')) return { code: 'AFTER STILL REFUSED', line: 'AFTER IS STILL REFUSED: the fix is not enough. Try the fixed copy once by hand, without this probe' + counts };
  if (!every(a, 'passed')) return { code: 'MIXED', line: 'MIXED: the fixed copy was refused once and let through once, so the fix is not reliable' + counts };
  const few = b.length < 2 || a.length < 2 ? ' One try on a side is thin evidence.' : '';
  return { code: 'SUPPORTED', line: 'SUPPORTED: refused without the fix, past the email step with it. Only the User-Agent differs.' + few + counts };
}

/** An address without its query or fragment. */
const bare = (u) => String(u || '').replace(/[?#].*$/, '').slice(0, 160);
/**
 * The User-Agent and client hints really sent, from Chromium's own net log. One event a line; the last
 * line may be cut short, so a line that does not parse is skipped. Kept: host, path, kind, those headers and the
 * page that asked (Referer), both addresses without their query.
 */
function readNetLog(text, hosts) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    if (!raw.includes('"headers"')) continue;
    const line = raw.trim().replace(/,$/, '');
    let e = null;
    for (const t of [line, line.replace(/\]\}?$/, '')]) { try { e = JSON.parse(t); break; } catch (err) { /* the log's closing bracket, or a line cut short */ } }
    const list = e && e.params && e.params.headers;
    if (!Array.isArray(list)) continue;
    const h = {};
    for (const x of list) { const m = /^(:?[^:]+):\s*(.*)$/.exec(String(x)); if (m) h[m[1].toLowerCase()] = m[2]; }
    const host = String(h[':authority'] || h.host || '').toLowerCase().replace(/:443$/, '');
    if (!hosts.includes(host) || h['user-agent'] === undefined) continue;
    out.push({ host, path: bare(h[':path'] || (/^\S+ (\S+) HTTP\//.exec(String(e.params.line || '')) || [])[1]), dest: h['sec-fetch-dest'] || '', from: bare(h.referer), ua: h['user-agent'], hints: h['sec-ch-ua'] || '' });
  }
  return out;
}

/* ---- in the page ------------------------------------------------------------------------------- */
const CAPTCHA_FRAME = /captcha|arkoselabs|funcaptcha|challenges\.cloudflare/i;
/** One look at the page. Reads only; a CAPTCHA is only noticed, never touched. */
const PAGE_STATE = `(() => {
  const seen = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); if (r.width < 20 || r.height < 10) return false; const s = getComputedStyle(e); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05; };
  const any = (q) => [...document.querySelectorAll(q)].some(seen);
  const frames = [...document.querySelectorAll('iframe')].filter((f) => seen(f) && !f.closest('.grecaptcha-badge')).map((f) => String(f.src));
  return {
    host: location.host, path: location.pathname, flow: new URLSearchParams(location.search).get('flowName') || '',
    text: document.body ? document.body.innerText : '',
    captcha: any('#captchaimg') || frames.some((s) => ${CAPTCHA_FRAME}.test(s)),
    email: any('#identifierId, input[name="identifier"], input[type="email"]'),
    password: any('input[type="password"]:not([name="hiddenPassword"]):not([aria-hidden="true"])'),   // Google's email page keeps a hidden one
    webdriver: navigator.webdriver === true, ua: navigator.userAgent,
    brands: navigator.userAgentData ? navigator.userAgentData.brands.map((b) => b.brand + ' ' + b.version).join(', ') : '',
  };
})()`;
/** What is on a page that gave no answer: its title, its boxes (never what is in them), its frames, and whether it is blank. */
const PAGE_SEEN = `(() => {
  const seen = (e) => { const r = e.getBoundingClientRect(); if (r.width < 4 || r.height < 4) return false; const s = getComputedStyle(e); return s.visibility !== 'hidden' && s.display !== 'none'; };
  const on = (q) => [...document.querySelectorAll(q)].filter(seen);
  const boxes = on('input, textarea').slice(0, 8).map((e) => '<' + [e.type || 'text', e.id && '#' + e.id, e.name && 'name=' + e.name].filter(Boolean).join(' ') + '>');
  const frames = on('iframe').slice(0, 5).map((e) => { try { return new URL(e.src).host || 'no address'; } catch (x) { return 'no address'; } });
  const text = document.body ? document.body.innerText.trim() : '';
  return { title: String(document.title || ''), boxes, frames, text: text.length, blank: !text && !boxes.length && !frames.length && !on('button, img, svg, canvas, video').length };
})()`;
/** Marks the first visible match of a selector list and gives its middle, or null. */
const findBox = (selectors) => `(() => {
  for (const q of ${JSON.stringify(selectors)}) for (const e of document.querySelectorAll(q)) {
    const r = e.getBoundingClientRect(); if (r.width < 20 || r.height < 10) continue;
    e.scrollIntoView({ block: 'center' }); const p = e.getBoundingClientRect();
    return { q, x: p.x + p.width / 2, y: p.y + p.height / 2 };
  }
  return null;
})()`;

/* ---- driving it -------------------------------------------------------------------------------- */
const rnd = (a, b) => a + Math.random() * (b - a);
const madeUp = () => 'qz' + Array.from({ length: 16 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[Math.floor(rnd(0, 31))]).join('');

class Stop extends Error {}   // ends the whole run, with its reason

class Cdp {
  constructor(WS, url) { this.WS = WS; this.url = url; this.id = 0; this.wait = new Map(); }
  open() {
    return new Promise((res, rej) => {
      this.ws = new this.WS(this.url, { perMessageDeflate: false });
      this.ws.on('open', () => res(this));
      this.ws.on('error', rej);
      this.ws.on('message', (raw) => { const m = JSON.parse(String(raw)); const f = this.wait.get(m.id); if (f) { this.wait.delete(m.id); f(m); } });
      this.ws.on('close', () => { for (const f of this.wait.values()) f({ error: { message: 'connection closed' } }); this.wait.clear(); });
    });
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      if (this.ws.readyState !== 1) { rej(new Error(method + ': connection closed')); return; }
      const t = setTimeout(() => { this.wait.delete(id); rej(new Error(method + ': no answer in 15 s')); }, 15000);
      this.wait.set(id, (m) => { clearTimeout(t); if (m.error) rej(new Error(method + ': ' + m.error.message)); else res(m.result); });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async ev(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(String((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) { /* gone */ } }
}

/** What the run needs from the machine; tests/signin-probe-test.js hands in a pretend one. */
function realMachine(after) {
  return {
    WS: null,   // the after worktree's own ws, set once its folder has been checked
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    freeGb: () => os.freemem() / 1073741824,
    startWatcher: (log) => require(path.join(after, 'testwatch.js')).startWatcher(log),
    spawn: (exe, args, options) => spawn(exe, args, options),
    git: (dir, args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim(),
    /** PIDs whose command line carries this run's random profile name. The name goes in by environment, so the query never finds itself. */
    pidsNamed(name) {
      const q = 'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:PROBE_NAME) } | ForEach-Object { $_.ProcessId }';
      const o = execFileSync('powershell', ['-NoProfile', '-Command', q], { encoding: 'utf8', windowsHide: true, env: Object.assign({}, process.env, { PROBE_NAME: name }) });
      return o.split(/\s+/).filter(Boolean).map(Number);
    },
    kill: (pid) => process.kill(pid),
  };
}

function freePort() {
  return new Promise((resolve, reject) => {
    let p = 9750 + Math.floor(Math.random() * 200);
    const next = () => {
      if (++p > 10050) { reject(new Stop('no free port between 9750 and 10050')); return; }
      if (!portAllowed(p)) { next(); return; }
      const s = net.createServer();
      s.once('error', next);
      s.listen(p, '127.0.0.1', () => s.close(() => resolve(p)));
    };
    next();
  });
}

/** Both folders, before anything starts: { ok, lines, problems }. */
function checkFolders(before, after, m) {
  const lines = [], problems = [];
  for (const [side, dir] of [['before', before], ['after', after]]) {
    const bad = (t) => problems.push(side + ' (' + dir + '): ' + t);
    if (!dir || !fs.existsSync(path.join(dir, 'main.js'))) { bad('no Quartz here'); continue; }
    let dotGit = null; try { dotGit = fs.statSync(path.join(dir, '.git')); } catch (e) { /* none */ }
    if (!dotGit || !dotGit.isFile()) bad('not a linked worktree, so it may be the copy the user runs. Make one with git worktree add');
    if (!fs.existsSync(path.join(dir, 'node_modules', 'electron', 'dist', 'Quartz.exe'))) bad('no node_modules\\electron\\dist\\Quartz.exe. Run npm ci in it');
    if (!fs.existsSync(path.join(dir, 'node_modules', 'ws'))) bad('no node_modules\\ws. Run npm ci in it');
    let head = '', dirty = '';
    try { head = m.git(dir, ['rev-parse', 'HEAD']); dirty = m.git(dir, ['status', '--porcelain', '--untracked-files=no']); } catch (e) { bad('git could not read it: ' + oneLine(e.message)); }
    if (dirty) bad('has edited files, so it is not the commit it says');
    const fixed = fs.existsSync(path.join(dir, 'signin-ua-main.js'));
    if (side === 'before' && head && !head.startsWith(BASE)) bad('is at ' + head.slice(0, 7) + ', and "before" must be ' + BASE);
    if (side === 'after' && !fixed) bad('has no signin-ua-main.js, so the fix is not in it');
    let electron = 'unknown'; try { electron = fs.readFileSync(path.join(dir, 'node_modules', 'electron', 'dist', 'version'), 'utf8').trim(); } catch (e) { /* said as unknown */ }
    lines.push(side + ': ' + head.slice(0, 7) + ', Electron ' + electron + ', ' + (fixed ? 'with' : 'without') + ' the fix');
  }
  if (after && !problems.length) {
    try { lines.push('the app files that differ: ' + m.git(after, ['diff', '--name-only', BASE, 'HEAD']).split('\n').filter((l) => /\.(js|html|css|json)$/.test(l) && !/^(tests|tools|docs)\//.test(l)).join(', ')); } catch (e) { problems.push('git could not compare the two: ' + oneLine(e.message)); }
  }
  const versions = new Set(lines.map((l) => (/, Electron (\S+), with/.exec(l) || [])[1]).filter(Boolean));
  if (versions.size > 1) problems.push('the two folders have different Electron versions, so more than the fix differs');
  if (before && after && path.resolve(before).toLowerCase() === path.resolve(after).toLowerCase()) problems.push('before and after are the same folder');
  return { ok: problems.length === 0, lines, problems };
}

/** One off-screen Quartz on its own profile. */
async function launch(ctx, side, n) {
  const { m, log } = ctx;
  if (!(m.freeGb() >= MIN_FREE_GB)) throw new Stop(m.freeGb().toFixed(1) + ' GB of memory is free, and a launch needs ' + MIN_FREE_GB + ' GB');
  const dir = ctx[side];
  const port = await freePort();
  const name = 'signinprobe-' + side + n + '-' + madeUp();
  const profile = path.join(os.tmpdir(), 'browser-test-profile-' + name);
  fs.mkdirSync(profile, { recursive: true });
  const netLog = path.join(profile, 'probe-net-log.json');
  const watcher = m.startWatcher(() => {});
  const run = { side, n, port, name, profile, netLog, watcher, child: null, gone: false, chrome: null, guests: [] };
  ctx.live = run;
  await watcher.ready;
  const env = Object.assign({}, process.env);
  for (const k of Object.keys(env)) if (/^(ELECTRON_|QUARTZ_)/i.test(k)) delete env[k];   // ELECTRON_RUN_AS_NODE would start it as plain Node
  run.child = m.spawn(path.join(dir, 'node_modules', 'electron', 'dist', 'Quartz.exe'), [dir, '--remote-debugging-port=' + port,
    '--test-profile', '--profile-name=' + name, '--offscreen', '--show-inactive', '--measure-visible', '--mute-audio', '--log-net-log=' + netLog], { cwd: dir, env, stdio: 'ignore' });
  run.exit = new Promise((r) => { run.child.on('exit', () => { run.gone = true; r(); }); run.child.on('error', (e) => { run.gone = true; run.startError = e.message; r(); }); });
  if (run.child.pid) watcher.watch(run.child.pid);
  log('started ' + side + ' (pid ' + run.child.pid + ', port ' + port + ')');
  run.targets = async () => (await fetch('http://127.0.0.1:' + port + '/json', { signal: AbortSignal.timeout(4000) })).json();
  let target = null;
  for (let i = 0; i < 160 && !target && !run.gone; i++) {
    try { target = (await run.targets()).find((t) => t.type === 'page' && /index\.html/.test(String(t.url))); } catch (e) { /* not up yet */ }
    if (!target) await m.sleep(250);
  }
  if (!target) throw new Error('its window never came up' + (run.startError ? ': ' + run.startError : run.gone ? ' (it exited)' : ''));
  run.chrome = await new Cdp(m.WS, target.webSocketDebuggerUrl).open();
  await run.chrome.send('Emulation.setFocusEmulationEnabled', { enabled: true });   // the window itself is never focused
  await until(ctx, run, () => run.chrome.ev('typeof createTab === "function" && Array.isArray(tabs) && tabs.length > 0 && !restoring'), 30000, 'its first tab');
  await m.sleep(3000);
  return run;
}

/** Polls look() until it gives something; null after ms, or an error naming what when one is given. */
async function until(ctx, run, look, ms, what) {
  const rounds = Math.ceil(ms / 500);
  let last = '';
  for (let i = 0; i < rounds; i++) {
    if (ctx.stopped) throw new Stop(ctx.stopped);
    if (run.watcher.onScreen.length) throw new Stop('a test window touched the visible desktop: ' + run.watcher.onScreen[0]);
    if (run.gone) throw new Error('Quartz exited');
    try { const v = await look(); if (v) return v; } catch (e) { if (e instanceof Stop) throw e; last = e.message; /* a page between two documents */ }
    await ctx.m.sleep(500);
  }
  if (what) throw new Error('waited ' + ms / 1000 + ' s for ' + what + (last ? ' (' + oneLine(last, 120) + ')' : ''));
  return null;
}

async function openTab(ctx, run, url) {
  const had = new Set((await run.targets()).map((t) => t.id));
  await run.chrome.ev('createTab(' + JSON.stringify(url) + '), 1');
  const t = await until(ctx, run, async () => (await run.targets()).find((x) => x.type === 'webview' && !had.has(x.id) && /^https:/.test(String(x.url))), 20000, 'the tab');
  const g = await new Cdp(ctx.m.WS, t.webSocketDebuggerUrl).open();
  run.guests.push(g);
  await g.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  return g;
}

async function press(ctx, g, p) {
  const at = (type, more) => g.send('Input.dispatchMouseEvent', Object.assign({ type, x: p.x, y: p.y }, more));
  await at('mouseMoved'); await ctx.m.sleep(80);
  await at('mousePressed', { button: 'left', buttons: 1, clickCount: 1 }); await ctx.m.sleep(70);
  await at('mouseReleased', { button: 'left', buttons: 0, clickCount: 1 });
}
/** Clicks a box and types into it; an Error when the text did not land there. */
async function fill(ctx, g, selectors, text) {
  const box = await g.ev(findBox(selectors));
  if (!box) throw new Error('no box to type in (' + selectors[0] + ')');
  await press(ctx, g, box); await ctx.m.sleep(300);
  for (const c of text) {
    const k = { key: c, text: c, unmodifiedText: c };
    await g.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, k)); await ctx.m.sleep(rnd(20, 60));
    await g.send('Input.dispatchKeyEvent', { type: 'keyUp', key: c }); await ctx.m.sleep(rnd(40, 120));
  }
  const landed = await g.ev('(() => { const e = document.querySelector(' + JSON.stringify(box.q) + '); return e ? e.value : ""; })()');
  if (landed !== text) throw new Error('the typed text did not land in the box');
}
async function enter(g) {
  const k = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await g.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown', text: '\r', unmodifiedText: '\r' }, k));
  await g.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, k));
}

const PLAN = {
  google: { url: 'https://accounts.google.com/?hl=en', user: ['#identifierId', 'input[name="identifier"]', 'input[type="email"]'] },
  twitch: { url: 'https://www.twitch.tv/login', user: ['#login-username', 'input[autocomplete="username"]'], pass: ['#password-input', 'input[type="password"]'] },
  modrinth: { url: 'https://modrinth.com/auth/sign-in', user: ['#email', 'input[autocomplete="username"]', 'input[type="email"]'], pass: ['#password', 'input[type="password"]'] },
};
/**
 * Is a CAPTCHA box on show that PAGE_STATE can't see? Cloudflare puts its box in a closed shadow root, which no script in
 * the page can look into; DevTools' own view of the document goes through it. Reads only.
 */
async function hiddenCaptcha(g) {
  const { root } = await g.send('DOM.getDocument', { depth: -1, pierce: true });
  const todo = [root];
  while (todo.length) {
    const n = todo.pop();
    const at = {}; for (let i = 0; i + 1 < (n.attributes || []).length; i += 2) at[n.attributes[i]] = n.attributes[i + 1];
    if (/\bgrecaptcha-badge\b/.test(at.class || '')) continue;
    if (n.nodeName === 'IFRAME' && CAPTCHA_FRAME.test(at.src || '')) {
      try { const { model } = await g.send('DOM.getBoxModel', { backendNodeId: n.backendNodeId }); if (model.width >= 20 && model.height >= 10) return true; } catch (e) { /* not laid out, so not on show */ }
    }
    todo.push(...(n.children || []), ...(n.shadowRoots || []), ...(n.contentDocument ? [n.contentDocument] : []));
  }
  return false;
}
/** Modrinth's sign-in form carries a CAPTCHA that can clear by itself. True once it has: nothing here ever clicks it. */
const CAPTCHA_CLEARED = `[...document.querySelectorAll('[name="h-captcha-response"], [name="cf-turnstile-response"], [name="g-recaptcha-response"]')].some((e) => String(e.value).length > 0)`;

/** One try at one site: fills r.outcome, r.words and the rest. */
async function attempt(ctx, run, r) {
  const plan = PLAN[r.site];
  const g = await openTab(ctx, run, plan.url);
  const look = async () => { const v = await g.ev(PAGE_STATE); if (!v.captcha && r.site !== 'google') v.captcha = await hiddenCaptcha(g); return v; };
  let s = null, sent = null;   // sent: the page's text just before the form went out
  const settle = async (outcome, note) => {
    await ctx.m.sleep(1200);
    try { s = await look(); } catch (e) { /* keep the last look */ }
    // The answer is what the page ends on: a refusal that arrives a moment later wins.
    const late = outcome !== 'refused' && s && classify(r.site, s, sent) === 'refused';
    r.outcome = late ? 'refused' : outcome; r.note = late ? 'the refusal came after another answer' + (outcome === 'error' ? ': ' + note : '') : note || '';
    if (s) {
      const fresh = r.site === 'google' ? '' : newLines(sent, s.text);
      Object.assign(r, { words: oneLine(fresh || s.text), final: s.host + s.path, flow: s.flow, pageUa: s.ua, brands: s.brands, webdriver: s.webdriver });
    }
    if (r.outcome === 'error' || r.outcome === 'unclear') {
      try {
        const p = await g.ev(PAGE_SEEN);
        r.saw = p.blank ? 'a blank page' : (p.text ? p.text + ' characters of text' : 'no text, but not a blank page') + ', boxes: ' + (p.boxes.join(' ') || 'none') + ', frames: ' + (p.frames.join(' ') || 'none');
        if (p.title) r.saw += ', title "' + oneLine(p.title, 80) + '"';
      } catch (e) { r.saw = 'could not be read (' + oneLine(e.message, 80) + ')'; }
    }
    try {
      const shot = await g.send('Page.captureScreenshot', { format: 'png' });
      r.shot = path.join(ctx.out, r.site + '-' + r.side + '-' + r.n + '.png');
      fs.writeFileSync(r.shot, Buffer.from(shot.data, 'base64'));
    } catch (e) { r.shot = 'none (' + oneLine(e.message, 80) + ')'; }
  };
  try { await steps(); } catch (e) {
    if (e instanceof Stop || ctx.stopped || run.gone) throw e;
    await settle('error', oneLine(e.message, 160) + (sent === null ? ', so the form was not sent' : ''));
  }

  async function steps() {
    const ready = await until(ctx, run, async () => { s = await look(); return classify(r.site, s, null) || (await g.ev(findBox(plan.user)) ? 'form' : null); }, 30000);
    if (ready !== 'form') { await settle(ready || 'unclear', ready ? 'answered before anything was typed' : 'no sign-in form in 30 s'); return; }
    await ctx.m.sleep(rnd(2500, 4000));
    if (r.site === 'modrinth') {
      // Only a CAPTCHA that has cleared by itself lets it go on. Not seeing one is no leave to type: it was once missed that way.
      let box = false;
      const cleared = await until(ctx, run, async () => { s = await look(); box = box || s.captcha; return g.ev(CAPTCHA_CLEARED); }, 25000);
      if (!cleared) { await settle('captcha', box ? 'the form is there, but its CAPTCHA wants a person, so nothing was typed or sent' : 'the form is there, but its CAPTCHA was neither seen nor cleared in 25 s, so nothing was typed or sent'); return; }
    }
    await fill(ctx, g, plan.user, madeUp() + (r.site === 'twitch' ? '' : r.site === 'google' ? '@gmail.com' : '@example.com'));
    if (plan.pass) await fill(ctx, g, plan.pass, madeUp() + 'X9');
    s = await look(); sent = s.text;
    await ctx.m.sleep(rnd(500, 900));
    await enter(g);
    const answer = await until(ctx, run, async () => { s = await look(); return classify(r.site, s, sent); }, 35000);
    await settle(answer || 'unclear', answer ? '' : 'the page said nothing this probe knows in 35 s');
  }
}

/** Ends what launch() started: asks the window to close, then by PID. Never by name, never a tree. */
async function finish(ctx, run) {
  const { m, log } = ctx;
  let text = '';
  for (const g of run.guests) g.close();
  if (run.chrome && !run.gone) { try { await run.chrome.ev('setTimeout(() => window.close(), 50), 1'); } catch (e) { /* already closing */ } }
  if (run.chrome) run.chrome.close();
  if (run.child && !run.gone) await Promise.race([run.exit, m.sleep(run.chrome ? 15000 : 1000)]);
  if (run.child && run.child.pid && !run.gone) { try { m.kill(run.child.pid); } catch (e) { /* gone */ } await Promise.race([run.exit, m.sleep(5000)]); }
  let left = [];
  if (run.child && run.child.pid) {
    await m.sleep(2000);
    for (let i = 0; i < 3; i++) {
      try { left = m.pidsNamed(run.name); } catch (e) { log('could not list processes: ' + oneLine(e.message, 120)); break; }
      if (!left.length) break;
      for (const pid of left) { try { m.kill(pid); } catch (e) { /* gone */ } }
      await m.sleep(1000);
    }
    if (left.length) { try { left = m.pidsNamed(run.name); } catch (e) { /* the last list stands */ } }
    const v = run.watcher.verdict();
    log((v.ok ? 'window check ok, ' : 'WINDOW CHECK FAILED, ') + v.line);
  }
  run.watcher.stop();
  try { text = fs.readFileSync(run.netLog, 'utf8'); } catch (e) { /* the result line says the header was not seen */ }
  let kept = true;
  for (let i = 0; i < 8 && kept; i++) { try { fs.rmSync(run.profile, { recursive: true, force: true }); kept = fs.existsSync(run.profile); } catch (e) { /* still closing */ } if (kept) await m.sleep(500); }
  log('ended ' + run.side + ': processes left ' + left.length + (left.length ? ' (' + left.join(', ') + ')' : '') + ', throwaway profile ' + (kept ? 'NOT deleted: ' + run.profile : 'deleted'));
  if (ctx.live === run) ctx.live = null;
  return text;
}

function addSent(r, netText) {
  const host = r.site === 'google' ? GOOGLE_HOSTS : r.site === 'twitch' ? ['www.twitch.tv'] : ['modrinth.com'];
  const all = readNetLog(netText, host);
  const doc = all.find((x) => x.dest === 'document');
  r.sentUa = doc ? doc.ua : '';
  r.sentHints = doc ? doc.hints : '';
  // Every kind of request to the site's host(s), each named once: "document: own, empty: own, iframe: chrome-only".
  // For results.json: which page asked for what. A frame inside the sign-in page and a worker send plain Chrome on purpose
  // (clienthints.js); a request the sign-in page's own top frame made must not.
  r.requests = all.map((x) => ({ to: x.host + x.path, dest: x.dest || 'other', from: x.from || 'not said', ua: uaKind(x.ua) }));
  r.sentAll = [...new Set(all.map((x) => (x.dest || 'other') + ': ' + uaKind(x.ua)))].sort().join(', ');
}
function resultLine(r) {
  return ['RESULT ' + r.site + ' ' + r.side + ' try ' + r.n, String(r.outcome).toUpperCase() + (r.note ? ' (' + r.note + ')' : ''), r.words === undefined ? 'page text: not read' : r.words ? 'page says: "' + r.words + '"' : 'page says: nothing, it has no text', ...(r.saw ? ['the page shows: ' + r.saw] : []),
    'ended on: ' + (r.final || 'unknown') + (r.flow ? ' [' + r.flow + ']' : ''), 'UA sent: ' + UA_WORDS[uaKind(r.sentUa)] + (r.sentUa ? ' <' + r.sentUa + '>' : ''),
    'all requests there: ' + (r.sentAll || 'not seen'), 'UA the page reads: ' + UA_WORDS[uaKind(r.pageUa)], 'hints: ' + (r.sentHints || 'not seen'), 'webdriver: ' + (r.webdriver === undefined ? 'not seen' : r.webdriver), 'screenshot: ' + (r.shot || 'none')].join(' | ');
}

/** The whole run. opts: { before, after, out, sites, tries, check }. Resolves to the exit code. */
async function main(opts, machine, say) {
  const print = say || ((l) => console.log(l));
  const m = machine || realMachine(opts.after);
  const t0 = Date.now();
  const ctx = { before: opts.before, after: opts.after, out: opts.out, m, log: (l) => print('  ' + l), live: null, stopped: '' };
  const results = [];
  const f = checkFolders(opts.before, opts.after, m);
  f.lines.forEach((l) => print(l));
  if (!f.ok) { f.problems.forEach((p) => print('PROBLEM ' + p)); print('signin-probe: NOT RUN, nothing was started'); return 3; }
  if (opts.check) { print('signin-probe: the folders are ready, nothing was started'); return 0; }
  if (!m.WS) m.WS = require(path.join(opts.after, 'node_modules', 'ws'));
  fs.mkdirSync(opts.out, { recursive: true });

  // Before, after, after, before: a site that gets stricter with every try does not favour one side.
  const all = opts.sites;
  const again = all.filter((s) => s === 'google');
  const rounds = [['before', 1, all], ['after', 1, all]];
  if (opts.tries > 1 && again.length) rounds.push(['after', 2, again], ['before', 2, again]);
  const captcha = new Set();
  let stop = '';
  const stopNow = (why) => { ctx.stopped = ctx.stopped || why; };
  const limit = setTimeout(() => stopNow('the ' + Math.round((opts.limitMs || HARD_LIMIT_MS) / 60000) + ' minute limit was reached'), opts.limitMs || HARD_LIMIT_MS);
  const onSignal = () => stopNow('it was interrupted');
  process.on('SIGINT', onSignal); process.on('SIGTERM', onSignal);
  // Last resort, when a step ignores the limit: end the one process this run has open, and go.
  const abort = setTimeout(() => {
    const r = ctx.live;
    if (r && r.child && r.child.pid && !r.gone) { try { m.kill(r.child.pid); } catch (e) { /* gone */ } }
    if (r) { try { r.watcher.stop(); } catch (e) { /* gone */ } }
    print('signin-probe: ABORTED, a step hung past the time limit' + (r ? '. Its profile is still at ' + r.profile : '')); process.exit(4);
  }, (opts.limitMs || HARD_LIMIT_MS) + 90000);

  for (const [side, n, sites] of rounds) {
    const todo = sites.filter((s) => !captcha.has(s));
    if (stop || !todo.length) continue;
    const mine = [];
    let run = null;
    try {
      run = await launch(ctx, side, n);
      for (const site of todo) {
        const r = { site, side, n, outcome: 'error' };
        mine.push(r); results.push(r);
        try { await attempt(ctx, run, r); } catch (e) { r.outcome = 'error'; r.note = oneLine(e.message, 200); if (e instanceof Stop || ctx.stopped) throw e; }
        if (r.outcome === 'captcha') captcha.add(site);   // no more tries there, on either side
        await m.sleep(rnd(2000, 4000));
      }
    } catch (e) {
      if (e instanceof Stop) stop = e.message;
      else { print('PROBLEM ' + side + ' try ' + n + ': ' + oneLine(e.message, 200)); if (!mine.length) for (const site of todo) { const r = { site, side, n, outcome: 'error', note: oneLine(e.message, 200) }; mine.push(r); results.push(r); } }
    }
    const text = ctx.live ? await finish(ctx, ctx.live) : '';
    for (const r of mine) { addSent(r, text); print(resultLine(r)); }
    if (!stop && ctx.stopped) stop = ctx.stopped;
    if (!stop) await m.sleep(8000);
  }
  clearTimeout(limit); clearTimeout(abort);
  process.removeListener('SIGINT', onSignal); process.removeListener('SIGTERM', onSignal);

  print('');
  for (const site of opts.sites) print('VERDICT ' + site + ': ' + verdict(site, results).line);
  if (captcha.size) print('Stopped trying after a CAPTCHA: ' + [...captcha].join(', '));
  try { fs.writeFileSync(path.join(opts.out, 'results.json'), JSON.stringify(results, null, 1)); } catch (e) { print('results.json was not written: ' + e.message); }
  const secs = Math.round((Date.now() - t0) / 1000);
  print('signin-probe: ' + (stop ? 'STOPPED EARLY (' + stop + ')' : 'finished') + ', ' + results.length + ' tries in ' + secs + ' s, ' + opts.sites.map((s) => s + '=' + verdict(s, results).code).join(', '));
  return stop ? 2 : 0;
}

/** Command line -> opts, or { error }. */
function parseArgs(argv) {
  const get = (k) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : ''; };
  const known = /^--(before|after|out|sites|tries)=|^--check$/;
  const odd = argv.filter((a) => !known.test(a));
  if (odd.length) return { error: 'unknown argument ' + odd[0] };
  if (!get('before') || !get('after')) return { error: 'both --before=<folder> and --after=<folder> are needed' };
  const sites = get('sites') ? get('sites').split(',') : SITES.slice();
  if (sites.some((s) => !SITES.includes(s))) return { error: 'sites are ' + SITES.join(', ') };
  const tries = get('tries') ? Number(get('tries')) : 2;
  if (tries !== 1 && tries !== 2) return { error: 'tries is 1 or 2' };
  return { before: path.resolve(get('before')), after: path.resolve(get('after')), out: path.resolve(get('out') || 'signin-probe-out'), sites, tries, check: argv.includes('--check') };
}

module.exports = { classify, verdict, sideProblem, readNetLog, newLines, uaKind, portAllowed, parseArgs, checkFolders, resultLine, main, PAGE_STATE, PLAN, HARD_LIMIT_MS };

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.error) { console.log('signin-probe: NOT RUN, ' + opts.error); process.exit(3); }
  if (process.platform !== 'win32') { console.log('signin-probe: NOT RUN, it needs Windows'); process.exit(3); }
  main(opts).then((c) => process.exit(c), (e) => { console.log('signin-probe: FAILED, ' + (e && e.stack || e)); process.exit(1); });
}
