// tests/signin-probe-test.js - the sign-in probe (tools/signin-probe/probe.js) without a browser or a site. Plain node.
//   - what it reads off a page, and what each mix of answers means: the verdict that says "the cause is not
//     proven" and the one that says "the fix is not enough" are as reachable as the good one;
//   - a try that did not send the User-Agent its side is there to send voids the verdict;
//   - the User-Agent really sent, out of a net log, also one cut short;
//   - it refuses a folder that is not a linked worktree, and a "before" that is not the unfixed commit;
//   - whole runs against a pretend Quartz (a local CDP server with a few-element page): one window at a time, at
//     most two Google tries a side and one elsewhere, made-up addresses only, a CAPTCHA ends that site, a window
//     on the desktop or the time limit ends the run, only the started PID and its own helpers are ended, and the
//     throwaway profile goes.
// What this can NOT show: what the real sites answer, or that the real pages' boxes are where it looks.
//   node tests/signin-probe-test.js     -> "signin-probe: N passed, M failed"
'use strict';
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');

const ROOT = path.join(__dirname, '..');
const P = require(path.join(ROOT, 'tools', 'signin-probe', 'probe.js'));
const WS = require('ws');
let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 900) : '')); }
}

const OWN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Quartz/0.1.2 Chrome/152.0.0.0 Electron/44.9.3 Safari/537.36';
const PLAIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
const TEXT = {
  refused: 'Couldn\u2019t sign you in\nThis browser or app may not be secure. Learn more\nTry using a different browser.',
  passed: 'Sign in\nCouldn\u2019t find your Google Account',
  form: 'Sign in\nUse your Google Account\nEmail or phone',
};

/* ---- reading a page ---- */
{
  const st = (o) => Object.assign({ host: 'accounts.google.com', path: '/v3/signin/identifier', text: TEXT.form, captcha: false, email: true, password: false }, o);
  const g = (o) => P.classify('google', st(o), TEXT.form);
  check(g({}) === null, 'the email page itself is no answer');
  check(g({ text: TEXT.refused }) === 'refused', 'the refusal text is a refusal');
  check(g({ text: '', path: '/v3/signin/rejected' }) === 'refused', "Google's rejected address is a refusal, whatever the language");
  check(g({ text: TEXT.passed }) === 'passed', 'no such account is past the email step');
  check(g({ text: 'Couldn\u2019t find this account' }) === 'passed', "the lite flow's wording is past the email step");
  check(g({ email: false, password: true }) === 'passed', 'a password box is past the email step');
  check(g({ password: true }) === null, 'a password box beside the email box is not');
  check(g({ captcha: true }) === 'captcha', 'a CAPTCHA is a CAPTCHA');
  check(g({ captcha: true, text: TEXT.refused }) === 'refused', 'a refusal with a CAPTCHA left on the page is a refusal');
  const t = (text, before, more) => P.classify('twitch', Object.assign({ text, captcha: false }, more), before);
  check(t('Log in\nYour browser is not currently supported. Please use a recommended browser or learn more here.', 'Log in') === 'refused', 'Twitch: not supported is a refusal');
  check(t('Your browser is not currently supported.', null) === 'refused', 'Twitch: also when it says so before anything is sent');
  check(t('Your browser is supported', '') === null, 'a browser that IS supported is no refusal');
  check(t('Log in\nThis username does not exist.', 'Log in') === 'passed', 'Twitch: an unknown name means the browser was taken');
  check(t('Log in\nIncorrect username or password.', 'Log in\nIncorrect username or password.') === null, 'words that were there before the form was sent do not count');
  check(t('invalid', null) === null, 'and before anything is sent only a refusal counts');
  check(t('Log in', 'Log in', { captcha: true }) === 'captcha', 'Twitch: a CAPTCHA');
}

/* ---- what the answers mean ---- */
{
  const r = (site, side, n, outcome, more) => Object.assign({ site, side, n, outcome, webdriver: false, pageUa: side === 'after' ? OWN : PLAIN, sentUa: side === 'after' ? OWN : PLAIN }, more);
  const v = (b, a, more) => P.verdict('google', [...b.map((o, i) => r('google', 'before', i + 1, o)), ...a.map((o, i) => r('google', 'after', i + 1, o, more))]);
  const code = (b, a) => v(b, a).code;
  const R = 'refused', S = 'passed', C = 'captcha';
  check(code([R, R], [S, S]) === 'SUPPORTED', 'refused before and past it after supports the fix');
  check(/thin/.test(v([R], [S]).line) && !/thin/.test(v([R, R], [S, S]).line), 'one try a side says it is thin');
  check(code([S, S], [S, S]) === 'BEFORE NOT REFUSED' && /NOT proven/.test(v([S, S], [S, S]).line), 'not refused before: the cause is not proven');
  check(code([S, C], []) === 'BEFORE NOT REFUSED', 'also with a CAPTCHA after it');
  check(code([R, R], [R, R]) === 'AFTER STILL REFUSED' && /not enough/.test(v([R, R], [R, R]).line), 'still refused after: the fix is not enough');
  check(code([R, S], [S, S]) === 'MIXED' && code([R, R], [R, S]) === 'MIXED', 'tries that disagree prove nothing');
  check(code([C], []) === 'NO ANSWER' && code([R], ['error']) === 'NO ANSWER' && code([], []) === 'NO ANSWER', 'a CAPTCHA, an error or no try is no answer');
  check(v([R, R], [S, S], { pageUa: PLAIN }).code === 'INVALID', 'a fixed copy whose page read plain Chrome voids the run');
  check(v([R, R], [S, S], { sentUa: PLAIN }).code === 'INVALID', 'so does one whose request said plain Chrome');
  check(v([R, R], [S, S], { sentUa: '' }).code === 'SUPPORTED', 'a header the log did not show does not');
  check(v([R, R], [S, S], { webdriver: true }).code === 'INVALID', 'navigator.webdriver voids it: the page saw a driven browser');
  const w = (b, a) => P.verdict('twitch', [r('twitch', 'before', 1, b), r('twitch', 'after', 1, a)]).code;
  check(w(R, R) === 'REFUSED' && w(S, S) === 'NOT REFUSED' && w(R, S) === 'MIXED' && w(C, 'unclear') === 'NO ANSWER', 'Twitch and Modrinth: refused, not refused, mixed, no answer');
}

/* ---- the User-Agent really sent ---- */
const event = (host, dest, ua) => JSON.stringify({ params: { headers: [':method: GET', ':authority: ' + host, ':path: /a/b?secret=1', 'referer: https://accounts.google.com/v3/signin/identifier?x=1', 'sec-ch-ua: "Chromium";v="152"', 'user-agent: ' + ua, 'sec-fetch-dest: ' + dest] }, phase: 0, source: { id: 7, type: 9 }, time: '1', type: 200 });
{
  const head = '{"constants":{"logEventTypes":{"A":1}},\n"events": [\n';
  const a = event('accounts.google.com', 'document', OWN), b = event('accounts.google.com', 'iframe', PLAIN), c = event('www.gstatic.com', 'script', PLAIN);
  const hosts = ['accounts.google.com'];
  const all = P.readNetLog(head + a + ',\n' + c + ',\n' + b + '],\n"polledData": {}}\n', hosts);
  check(all.length === 2 && all[0].ua === OWN && all[0].dest === 'document' && all[1].ua === PLAIN && /Chromium/.test(all[0].hints), 'a finished log gives the site requests, the last one too', all);
  check(all[0].path === '/a/b' && all[0].from === 'https://accounts.google.com/v3/signin/identifier', 'which page asked for what is kept, without the queries', all[0]);
  check(P.readNetLog(head + a + ',\n' + b + ']}', hosts).length === 2, 'whichever way it closes');
  check(P.readNetLog(head + a + ',\n' + b.slice(0, 90), hosts).length === 1, 'a log cut short gives what is whole');
  check(P.readNetLog('', hosts).length === 0 && P.readNetLog('{"headers" nonsense', hosts).length === 0, 'an empty or broken one gives nothing');
  const h1 = JSON.stringify({ params: { headers: ['Host: accounts.google.com', 'User-Agent: ' + OWN], line: 'GET / HTTP/1.1\r\n' } });
  check(P.readNetLog(h1, hosts).length === 1 && P.readNetLog(h1, hosts)[0].path === '/', 'an HTTP/1.1 request is read too');
}

/* ---- ports and arguments ---- */
check([9219, 9222, 9341, 9345, 9349, 80].every((p) => !P.portAllowed(p)) && P.portAllowed(9750) && P.portAllowed(9340), "never one of Quartz's own ports");
{
  const a = P.parseArgs(['--before=b', '--after=a']);
  check(a.tries === 2 && a.sites.join() === 'google,twitch,modrinth' && path.isAbsolute(a.before), 'two folders are enough', a);
  check(['--tries=3', '--sites=example', '--force'].every((x) => P.parseArgs(['--before=b', '--after=a', x]).error) && P.parseArgs(['--before=b']).error, 'a third try, another site or an unknown switch is refused');
}

/* ---- a pretend Quartz ---- */
/** The few selectors the probe uses: #id, tag, [attr="v"], tag[attr="v"]; a :not() is dropped. */
function matches(e, q) {
  const m = /^(?:#([\w-]+)|(\w+)?(?:\[([\w-]+)="([^"]*)"\])?)$/.exec(q.trim().replace(/:not\(\[[^\]]*\]\)/g, ''));
  if (!m) throw new Error('selector the stand-in does not know: ' + q);
  if (m[1]) return e.id === m[1];
  return (!m[2] || e.tag === m[2]) && (!m[3] || String(e[m[3]] || '') === m[4]);
}
class Page {
  constructor(site, answer, ua, typed) {
    this.site = site; this.answer = answer; this.ua = ua; this.typed = typed; this.focus = null;
    this.url = new URL(P.PLAN[site].url);
    const box = (id, type, i) => ({ tag: 'input', id, type, value: '', y: 100 + i * 60 });
    this.els = site === 'google' ? [box('identifierId', 'email', 0), { tag: 'img', id: 'captchaimg', hidden: true, y: 300 }]
      : site === 'twitch' ? (answer === 'blank' ? [] : [box('login-username', 'text', 0), ...(answer === 'no password box' ? [] : [box('password-input', 'password', 1)])]) : [box('email', 'text', 0), box('password', 'password', 1)];
    // Cloudflare's box is in a closed shadow root: the page's own queries (els) never find it, only DOM.getDocument does.
    this.shadow = site === 'modrinth' && answer !== 'unseen' ? { src: 'https://challenges.cloudflare.com/x', hidden: false } : null;
    if (site === 'modrinth') { this.els.push({ tag: 'input', name: 'cf-turnstile-response', value: answer === 'captcha' || answer === 'unseen' ? '' : 'token', y: 500, hidden: true }); }
    this.text = answer === 'blank' ? '' : TEXT.form;
    if (answer === 'on arrival') this.text = TEXT.refused;
  }
  submit() {
    if (this.answer === 'silent') return;
    if (this.site === 'google') {
      if (this.answer === 'captcha') { this.els[1].hidden = false; return; }
      if (this.answer === 'late') { this.text = TEXT.passed; setTimeout(() => { this.text = TEXT.refused; }, 6); return; }
      this.text = TEXT[this.answer]; if (this.answer === 'refused') { this.url.pathname = '/v3/signin/rejected'; this.url.search = '?flowName=GlifWebSignIn'; this.els = []; }
    } else this.text += '\n' + (this.answer === 'refused' ? 'Your browser is not currently supported.' : 'This username does not exist.');
  }
  context() {
    const el = (e) => Object.assign(e, { getBoundingClientRect: () => (e.hidden ? { x: 0, y: 0, width: 0, height: 0 } : { x: 10, y: e.y, width: 200, height: 40 }), scrollIntoView() {}, closest: () => null });
    const all = (q) => this.els.filter((e) => q.split(',').some((x) => matches(e, x))).map(el);
    return vm.createContext({ location: { host: this.url.host, pathname: this.url.pathname, search: this.url.search }, URL, URLSearchParams, getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
      navigator: { userAgent: this.ua, webdriver: false, userAgentData: { brands: [{ brand: 'Chromium', version: '152' }] } }, document: { body: { innerText: this.text }, querySelectorAll: all, querySelector: (q) => all(q)[0] || null } });
  }
  dom(method) {
    if (method === 'DOM.getBoxModel') return this.shadow.hidden ? null : { model: { width: 300, height: 65 } };
    const frame = this.shadow && { nodeName: 'IFRAME', backendNodeId: 9, attributes: ['id', 'cf', 'src', this.shadow.src] };
    return { root: { nodeName: '#document', children: [{ nodeName: 'DIV', attributes: ['class', 'box'], shadowRoots: frame ? [{ nodeName: '#document-fragment', shadowRootType: 'closed', children: [frame] }] : [] }] } };
  }
  input(method, p) {
    if (method === 'Input.dispatchMouseEvent' && p.type === 'mousePressed') this.focus = this.els.find((e) => !e.hidden && p.y >= e.y && p.y <= e.y + 40) || null;
    if (method === 'Input.dispatchKeyEvent' && p.type === 'keyDown') { if (p.key === 'Enter') { this.typed.push(this.els[0].value); this.submit(); } else if (this.focus && 'value' in this.focus) this.focus.value += p.text; }
  }
}

/**
 * plan(site, side, n) -> what the page answers. Returns the machine main() runs on and what it saw.
 * quirks: { deaf: ignores window.close(), onScreen: its window shows, helper: leaves a process behind }.
 */
function pretend(plan, quirks) {
  const q = quirks || {};
  const saw = { open: 0, most: 0, spawns: [], killed: [], opened: [], typed: [], keys: 0, watchers: 0, stopped: 0 };
  const helpers = new Map();
  let pid = 5000;
  const m = {
    WS, freeGb: () => (q.freeGb === undefined ? 12 : q.freeGb), sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms / 100, 150))),
    git: (dir, args) => (args[0] === 'rev-parse' ? (/before$/.test(dir) ? '46e022e0000' : 'abcdef00000') : args[0] === 'diff' ? 'clienthints.js\nmain.js\ntests/x.js' : ''),
    startWatcher() { saw.watchers++; const w = { onScreen: [], ready: Promise.resolve(), watch() { if (q.onScreen) w.onScreen.push('ONSCREEN 1 0,0,800,600'); }, stop() { saw.stopped++; }, verdict: () => ({ ok: !w.onScreen.length, line: 'pretend watcher' }) }; return w; },
    pidsNamed: (name) => [...helpers].filter(([, n]) => n === name).map(([p]) => p),
    kill(p) { saw.killed.push(p); if (helpers.delete(p)) return; if (m.end[p]) m.end[p](); },
    end: {},
    spawn(exe, args, options) {
      const child = new EventEmitter(); child.pid = pid += 4;
      const arg = (k) => args.find((a) => a.startsWith('--' + k + '=')).slice(k.length + 3);
      const side = /before$/.test(args[0]) ? 'before' : 'after';
      const n = Number(/signinprobe-(?:before|after)(\d)/.exec(arg('profile-name'))[1]);
      saw.spawns.push({ exe, args, options, side, n }); saw.open++; saw.most = Math.max(saw.most, saw.open);
      if (q.helper) helpers.set(child.pid + 1, arg('profile-name'));
      const pages = []; const ua = side === 'after' ? OWN : PLAIN; const port = Number(arg('remote-debugging-port'));
      const server = http.createServer((req, res) => res.end(JSON.stringify([{ id: 'c', type: 'page', url: 'file:///x/index.html', webSocketDebuggerUrl: 'ws://127.0.0.1:' + port + '/c' },
        ...pages.map((p, i) => ({ id: 'g' + i, type: 'webview', url: p.url.href, webSocketDebuggerUrl: 'ws://127.0.0.1:' + port + '/g' + i }))])));
      const wss = new WS.Server({ server });
      const end = () => { if (!m.end[child.pid]) return; delete m.end[child.pid]; saw.open--; fs.writeFileSync(arg('log-net-log'), pages.map((p) => event(p.url.host, 'document', q.wrongUa ? PLAIN : ua)).join(',\n')); wss.clients.forEach((c) => c.terminate()); server.close(); child.emit('exit', 0); };
      m.end[child.pid] = end;
      const chrome = vm.createContext({ tabs: [1], restoring: false, setTimeout, window: { close() { if (!q.deaf) end(); } },
        createTab(url) { const site = Object.keys(P.PLAN).find((s) => P.PLAN[s].url === url); saw.opened.push(site + ' ' + side + n); pages.push(new Page(site, plan(site, side, n), ua, saw.typed)); } });
      wss.on('connection', (ws, req) => ws.on('message', (raw) => {
        const c = JSON.parse(String(raw)); const page = req.url === '/c' ? null : pages[Number(req.url.slice(2))];
        let result = {}, error;
        try {
          if (c.method === 'Runtime.evaluate') result = { result: { value: vm.runInContext(c.params.expression, page ? page.context() : chrome) } };
          else if (c.method === 'Page.captureScreenshot') result = { data: Buffer.from('png').toString('base64') };
          else if (page && /^DOM\./.test(c.method)) { result = page.dom(c.method); if (!result) error = { message: 'Could not compute box model.' }; }
          else if (page) { if (c.method === 'Input.dispatchKeyEvent') saw.keys++; page.input(c.method, c.params); }
        } catch (e) { result = { exceptionDetails: { text: String(e.stack || e) } }; }
        ws.send(JSON.stringify(error ? { id: c.id, error } : { id: c.id, result: JSON.parse(JSON.stringify(result)) }));
      }));
      server.listen(port, '127.0.0.1');
      return child;
    },
  };
  return { m, saw };
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'signin-probe-test-'));
function folders(name, spoil) {
  const base = path.join(work, name);
  for (const side of ['before', 'after']) {
    const d = path.join(base, side); fs.mkdirSync(path.join(d, 'node_modules', 'electron', 'dist'), { recursive: true }); fs.mkdirSync(path.join(d, 'node_modules', 'ws'));
    fs.writeFileSync(path.join(d, 'main.js'), ''); fs.writeFileSync(path.join(d, '.git'), 'gitdir: x'); fs.writeFileSync(path.join(d, 'node_modules', 'electron', 'dist', 'Quartz.exe'), ''); fs.writeFileSync(path.join(d, 'node_modules', 'electron', 'dist', 'version'), '44.9.3');
    if (side === 'after') fs.writeFileSync(path.join(d, 'signin-ua-main.js'), '');
  }
  if (spoil) spoil(base);
  return { before: path.join(base, 'before'), after: path.join(base, 'after'), out: path.join(base, 'out'), sites: ['google', 'twitch', 'modrinth'], tries: 2, check: false };
}
async function go(name, plan, quirks, more) {
  const { m, saw } = pretend(plan, quirks); const lines = [];
  const opts = Object.assign(folders(name, more && more.spoil), more && more.opts);
  const code = await P.main(opts, m, (l) => lines.push(l));
  return { code, saw, lines, last: lines[lines.length - 1], text: lines.join('\n'), opts };
}
const leftProfiles = () => fs.readdirSync(os.tmpdir()).filter((f) => /^browser-test-profile-signinprobe-(before|after)\d-qz/.test(f));

(async () => {
  const had = new Set(leftProfiles());
  process.env.ELECTRON_RUN_AS_NODE = '1';
  const good = (site, side) => (site === 'google' ? (side === 'before' ? 'refused' : 'passed') : 'passed');
  {
    const r = await go('good', good);
    check(r.code === 0 && /^signin-probe: finished, 8 tries in \d+ s, google=SUPPORTED, twitch=NOT REFUSED, modrinth=NOT REFUSED$/.test(r.last), 'a whole run: supported', r.lines);
    check(r.saw.opened.join() === 'google before1,twitch before1,modrinth before1,google after1,twitch after1,modrinth after1,google after2,google before2', 'two Google tries a side, one elsewhere, before-after-after-before', r.saw.opened);
    check(r.saw.most === 1 && r.saw.spawns.length === 4, 'one window at a time', [r.saw.most, r.saw.spawns.length]);
    const s = r.saw.spawns[0];
    check(s.exe === path.join(r.opts.before, 'node_modules', 'electron', 'dist', 'Quartz.exe') && s.args[0] === r.opts.before && s.options.cwd === r.opts.before, 'started the way the real one is: Quartz.exe and its folder', s.args);
    check(['--test-profile', '--offscreen', '--show-inactive', '--measure-visible', '--mute-audio'].every((a) => r.saw.spawns.every((x) => x.args.includes(a))), 'off-screen, never focused, muted, on a test profile');
    check(r.saw.spawns.every((x) => P.portAllowed(Number(/=(\d+)/.exec(x.args.find((a) => /^--remote-debugging-port/.test(a)))[1]))) && new Set(r.saw.spawns.map((x) => x.args.find((a) => /^--profile-name/.test(a)))).size === 4, 'its own port, and a new profile every time');
    check(r.saw.spawns.every((x) => !Object.keys(x.options.env).some((k) => /^(ELECTRON_|QUARTZ_)/i.test(k))), "the shell's ELECTRON_ settings do not reach it");
    check(r.saw.typed.length === 8 && r.saw.typed.every((t) => /^qz[a-z0-9]{16}(@gmail\.com|@example\.com)?$/.test(t)) && new Set(r.saw.typed).size === 8, 'made-up names only, a new one each time', r.saw.typed);
    check(r.saw.killed.length === 0 && r.saw.watchers === 4 && r.saw.stopped === 4, 'every window closed by itself, every watcher stopped', r.saw.killed);
    const line = r.lines.find((l) => /^RESULT google before try 1/.test(l)) || '';
    check(/REFUSED/.test(line) && /may not be secure/.test(line) && /accounts\.google\.com\/v3\/signin\/rejected \[GlifWebSignIn\]/.test(line) && line.includes('plain Chrome <' + PLAIN + '>') && /google-before-1\.png/.test(line), "a result line has the page's words, where it ended, the User-Agent sent and the screenshot", line);
    check(r.lines.filter((l) => /^RESULT /.test(l)).length === 8 && fs.existsSync(path.join(r.opts.out, 'google-after-2.png')) && fs.existsSync(path.join(r.opts.out, 'results.json')), 'one line and one screenshot a try');
  }
  {
    const r = await go('notrefused', () => 'passed', null, { opts: { sites: ['google'] } });
    check(/google=BEFORE NOT REFUSED$/.test(r.last) && /cause is NOT proven/.test(r.text), 'it can come out as "before was not refused"', r.last);
    const s = await go('still', (site) => (site === 'google' ? 'refused' : 'passed'), null, { opts: { sites: ['google'] } });
    check(/google=AFTER STILL REFUSED$/.test(s.last), 'and as "after is still refused"', s.last);
    const t = await go('late', () => 'late', null, { opts: { sites: ['google'], tries: 1 } });
    check(/google=AFTER STILL REFUSED$/.test(t.last), 'a refusal that comes a moment after another answer is the answer', t.last);
    const a = await go('arrival', () => 'on arrival', null, { opts: { sites: ['google'], tries: 1 } });
    check(/google=AFTER STILL REFUSED$/.test(a.last) && a.saw.typed.length === 0, 'a page that refuses on arrival is read before anything is typed', a.last);
  }
  {
    const r = await go('captcha', (site) => (site === 'google' ? 'captcha' : 'passed'));
    check(r.saw.opened.filter((x) => /^google/.test(x)).length === 1 && /google=NO ANSWER/.test(r.last) && /Stopped trying after a CAPTCHA: google/.test(r.text), 'a CAPTCHA ends that site on both sides', r.saw.opened);
    const t = await go('modcaptcha', (site) => (site === 'modrinth' ? 'captcha' : 'passed'), null, { opts: { sites: ['modrinth'], tries: 1 } });
    check(t.saw.typed.length === 0 && t.saw.keys === 0 && t.saw.opened.length === 1 && /its CAPTCHA wants a person, so nothing was typed or sent/.test(t.text), "Modrinth's CAPTCHA, in a closed shadow root, is seen and left alone, and not one key is pressed", t.lines);
    const u = await go('modunseen', () => 'unseen', null, { opts: { sites: ['modrinth'], tries: 1 } });
    check(u.saw.keys === 0 && /neither seen nor cleared in 25 s, so nothing was typed or sent/.test(u.text), 'one it never sees is no leave to type either', u.lines);
  }
  {
    const r = await go('nopassword', () => 'no password box', null, { opts: { sites: ['twitch'], tries: 1 } });
    const line = r.lines.find((l) => /^RESULT twitch/.test(l)) || '';
    check(/ERROR \(no box to type in \(#password-input\), so the form was not sent\)/.test(line) && /page says: "Sign in/.test(line) && /the page shows: \d+ characters of text, boxes: <text #login-username>, frames: none/.test(line) && fs.existsSync(path.join(r.opts.out, 'twitch-before-1.png')) && r.saw.typed.length === 0, 'a missing box: the page text, the boxes that are there and a screenshot are reported', line);
    const b = await go('blank', () => 'blank', null, { opts: { sites: ['twitch'], tries: 1 } });
    check(/page says: nothing, it has no text \| the page shows: a blank page/.test(b.text) && fs.existsSync(path.join(b.opts.out, 'twitch-after-1.png')), 'a blank page is called blank', b.lines);
  }
  {
    const r = await go('deaf', good, { deaf: true, helper: true }, { opts: { sites: ['google'], tries: 1 } });
    const own = new Set(r.saw.killed);
    check(own.size === 4 && r.saw.open === 0 && /google=SUPPORTED/.test(r.last), 'one that will not close is ended by its PID, with the helper it left', r.saw.killed);
    const w = await go('shown', good, { onScreen: true });
    check(w.code === 2 && w.saw.spawns.length === 1 && w.saw.open === 0 && /STOPPED EARLY \(a test window touched the visible desktop/.test(w.last), 'a window on the desktop ends the run at once', w.last);
    const l = await go('limit', () => 'silent', null, { opts: { limitMs: 900 } });
    check(l.code === 2 && l.saw.open === 0 && l.saw.stopped === l.saw.watchers && /STOPPED EARLY \(the \d+ minute limit/.test(l.last), 'the time limit ends the run and what it started', l.last);
    const m = await go('ram', good, { freeGb: 1.5 });
    check(m.code === 2 && m.saw.spawns.length === 0 && /1\.5 GB of memory is free/.test(m.last), 'too little memory starts nothing, and says so', m.last);
    const u = await go('wrongua', good, { wrongUa: true }, { opts: { sites: ['google'], tries: 1 } });
    check(/google=INVALID$/.test(u.last) && /the request carried a User-Agent that is plain Chrome/.test(u.text), 'a fixed copy that sent plain Chrome is called invalid', u.last);
  }
  {
    const bad = async (name, spoil, re, more) => { const r = await go(name, good, null, { spoil, opts: more }); check(r.code === 3 && r.saw.spawns.length === 0 && re.test(r.text) && /NOT RUN/.test(r.last), 'refused: ' + name, r.lines); };
    await bad('a main clone', (b) => { fs.unlinkSync(path.join(b, 'after', '.git')); fs.mkdirSync(path.join(b, 'after', '.git')); }, /not a linked worktree/);
    await bad('no Quartz.exe', (b) => fs.unlinkSync(path.join(b, 'before', 'node_modules', 'electron', 'dist', 'Quartz.exe')), /Run npm ci/);
    await bad('an after without the fix', (b) => fs.unlinkSync(path.join(b, 'after', 'signin-ua-main.js')), /the fix is not in it/);
    await bad('two Electron versions', (b) => fs.writeFileSync(path.join(b, 'after', 'node_modules', 'electron', 'dist', 'version'), '45.0.0'), /different Electron versions/);
    const r = await go('swapped', good, null, { spoil: (b) => { fs.renameSync(path.join(b, 'before'), path.join(b, 'x')); fs.renameSync(path.join(b, 'after'), path.join(b, 'before')); fs.renameSync(path.join(b, 'x'), path.join(b, 'after')); } });
    check(r.code === 3 && /the fix is not in it/.test(r.text), 'refused: the two folders the wrong way round', r.lines);
    const c = await go('check', good, null, { opts: { check: true } });
    check(c.code === 0 && c.saw.spawns.length === 0 && /the app files that differ: clienthints\.js, main\.js$/m.test(c.text) && /nothing was started/.test(c.last), '--check starts nothing and names the files that differ', c.lines);
  }
  check(leftProfiles().every((f) => had.has(f)), 'no throwaway profile is left behind', leftProfiles().filter((f) => !had.has(f)));
})().catch((e) => check(false, 'the harness ran to its end', e && e.stack || String(e))).then(() => {
  fs.rmSync(work, { recursive: true, force: true });
  console.log('signin-probe: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
});
