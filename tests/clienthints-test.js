// tests/clienthints-test.js - the client hints on the wire say what navigator.userAgentData says (clienthints.js,
// main.js installClientHintFix), and Google's sign-in pages get one story too. Plain node.
//   - Chromium's own Sec-CH-UA and Sec-CH-UA-Full-Version-List go out unchanged (the site sweep read the page's
//     brands as "Not?A_Brand" 24 and "Chromium" 152, which nothing in Quartz changes);
//   - a brand entry naming Electron is taken out of both lists, and nothing else;
//   - a User-Agent naming Electron becomes the app's Chrome-only one; any other header naming Electron is dropped;
//   - a page open on Google's sign-in hosts, and only that, gets the app's own User-Agent (naming the app and
//     Electron): Google refuses a browser that says Chrome and is not ("This browser or app may not be secure");
//   - that page's navigator.userAgent and appVersion say the same as its header (signin-ua-preload.js, run here in
//     a fake page), and no other page's do; when that can't be set up the user is told (signin-ua-main.js);
//   - main.js sends every request through apply() and no longer writes a brand list of its own. The hook itself is
//     taken out of main.js and run against a fake session, so a wrong wiring fails here too.
// What this can NOT show: whether Google accepts the browser. Only a real sign-in page answers that
// (tools/signin-probe).
//   node tests/clienthints-test.js     -> "clienthints: N passed, M failed"
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

let CH = null;
try { CH = require(path.join(ROOT, 'clienthints.js')); } catch (e) { check(false, 'clienthints.js loads', e.message); }

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.167 Safari/537.36';
const OWN = UA.replace(' Chrome/', ' Quartz/0.1.3 Chrome/').replace(' Safari', ' Electron/44.9.3 Safari');
const CHROMIUM = '"Not?A_Brand";v="24", "Chromium";v="152"';
const CHROMIUM_FULL = '"Not?A_Brand";v="24.0.0.0", "Chromium";v="152.0.7977.167"';

if (CH) {
  const h = CH.rewrite({ 'User-Agent': UA, 'sec-ch-ua': CHROMIUM, 'sec-ch-ua-full-version-list': CHROMIUM_FULL, 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"Windows"', Accept: '*/*' }, UA);
  check(h['sec-ch-ua'] === CHROMIUM, 'Sec-CH-UA goes out as Chromium wrote it (the brands the page reads)', h['sec-ch-ua']);
  check(h['sec-ch-ua-full-version-list'] === CHROMIUM_FULL, 'Sec-CH-UA-Full-Version-List is kept (the page can read it, so the wire carries it too)', h['sec-ch-ua-full-version-list']);
  check(h['User-Agent'] === UA && h['sec-ch-ua-mobile'] === '?0' && h['sec-ch-ua-platform'] === '"Windows"' && h.Accept === '*/*', 'every other header is untouched', h);

  const e = CH.rewrite({ 'sec-ch-ua': '"Chromium";v="152", "Electron";v="44", "Not?A_Brand";v="24"', 'Sec-CH-UA-Full-Version-List': '"Chromium";v="152.0.7977.167", "Electron";v="44.9.3", "Not?A_Brand";v="24.0.0.0"',
    'user-agent': UA.replace(' Safari', ' Electron/44.9.3 Safari'), 'X-Debug': 'Electron 44' }, UA);
  check(e['sec-ch-ua'] === '"Chromium";v="152", "Not?A_Brand";v="24"', 'an Electron brand is taken out of Sec-CH-UA, the rest kept in order', e['sec-ch-ua']);
  check(e['Sec-CH-UA-Full-Version-List'] === '"Chromium";v="152.0.7977.167", "Not?A_Brand";v="24.0.0.0"', '... and out of the full version list', e['Sec-CH-UA-Full-Version-List']);
  check(e['user-agent'] === UA, 'a User-Agent naming Electron becomes the Chrome-only one', e['user-agent']);
  check(!('X-Debug' in e), 'any other header naming Electron is dropped', e);
  const only = CH.rewrite({ 'sec-ch-ua': '"Electron";v="44"' }, UA);
  check(!('sec-ch-ua' in only), 'a list with nothing but Electron is dropped, not sent empty', only);
  check(CH.dropElectronBrands('"A, B";v="1", "Electron";v="2"') === '"A, B";v="1"', 'a comma inside a quoted brand does not split it');
}

const read = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'); } catch (e) { return ''; } };
const main = read('main.js');
check(/const ClientHints = require\('\.\/clienthints'\);/.test(main), 'main.js loads clienthints.js');

/* ---- the request header: main.js's own hook, run with a fake session and the two User-Agents ---- */
const at = main.indexOf('function installClientHintFix(sess) {');
const hookSrc = at < 0 ? '' : main.slice(at, main.indexOf('\n}\n', at) + 2);
let listener = null;
try {
  // eslint-disable-next-line no-new-func
  new Function('ClientHints', 'WatchPreview', 'ImgCache', 'isBundledPageUrl', 'safeHost', 'app', 'OWN_USER_AGENT', 'sess',
    'let clientHintsFixed = false;\n' + hookSrc + '\ninstallClientHintFix(sess);')(
    CH, null, { noStoreHeaders: (d, h) => h }, () => false, () => 'host', { userAgentFallback: UA }, OWN,
    { webRequest: { onBeforeSendHeaders: (f, cb) => { listener = cb; } } });
} catch (e) { check(false, 'the hook in main.js runs', e.message); }
/** The headers a request really leaves with. `more`: resourceType, frame, and the User-Agent it arrives with. */
function sent(url, more) {
  const o = Object.assign({ resourceType: 'mainFrame', ua: UA }, more);
  let out = null;
  const details = { url, resourceType: o.resourceType, requestHeaders: { 'User-Agent': o.ua, 'sec-ch-ua': CHROMIUM, Accept: '*/*' } };
  if ('frame' in o) Object.defineProperty(details, 'frame', { get() { if (o.frame === 'gone') throw new Error('Render frame was disposed'); return o.frame; } });
  if (listener) listener(details, (r) => { out = r.requestHeaders; });
  return out || {};
}
const SIGN_IN = 'https://accounts.google.com/v3/signin/identifier';
const PAGES = ['https://accounts.google.com/', SIGN_IN + '?continue=https%3A%2F%2Fmail.google.com', 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x', 'https://accounts.youtube.com/accounts/SetSID'];
const OTHERS = ['https://www.google.com/', 'https://mail.google.com/', 'https://www.youtube.com/', 'https://x.com/i/flow/login', 'https://www.twitch.tv/login', 'http://accounts.google.com/',
  'https://accounts.google.com.evil.example/', 'https://accounts.google.community/', 'https://accounts.example/?u=https://accounts.google.com/', 'https://accounts.google.com@evil.example/', 'https://my.accounts.google.com/'];

for (const url of PAGES) {
  const h = sent(url);
  check(h['User-Agent'] === OWN, 'opening Google sign-in sends the app\'s own User-Agent: ' + url.slice(0, 48), h['User-Agent']);
  check(h['sec-ch-ua'] === CHROMIUM && h.Accept === '*/*', '... and nothing else changes: ' + url.slice(0, 48), h);
}
for (const url of [...OTHERS, 'not a url', '']) {
  check(sent(url)['User-Agent'] === UA, 'any other address keeps the Chrome-only User-Agent: ' + (url || '(empty)'), sent(url)['User-Agent']);
}
const topPage = (url) => ({ url, parent: null });
const API = 'https://accounts.google.com/v3/signin/_/AccountsSignInUi/data/batchexecute';
check(sent(API, { resourceType: 'xhr', frame: topPage(SIGN_IN) })['User-Agent'] === OWN, 'what the sign-in page itself asks Google sign-in for carries the same User-Agent');
check(sent('https://www.gstatic.com/x.js', { resourceType: 'script', frame: topPage(SIGN_IN) })['User-Agent'] === UA, 'what it asks any other host for does not');
check(sent(API, { resourceType: 'xhr', frame: topPage('https://shop.example/') })['User-Agent'] === UA, 'another site calling Google sign-in sends the Chrome-only one, as its script reads');
check(sent('https://accounts.google.com/gsi/iframe', { resourceType: 'subFrame', frame: { url: '', parent: topPage('https://shop.example/') } })['User-Agent'] === UA, 'a Google frame inside another site sends the Chrome-only one, as its script reads');
check(sent(API, { resourceType: 'xhr', frame: { url: SIGN_IN, parent: topPage('https://shop.example/') } })['User-Agent'] === UA, '... and so does what that frame asks for');
check(sent(API, { resourceType: 'xhr', frame: null })['User-Agent'] === UA, 'a request with no frame (a worker) sends the Chrome-only one');
check(sent(API, { resourceType: 'xhr', frame: 'gone' })['User-Agent'] === UA, 'a frame already gone sends the Chrome-only one and stalls nothing');
check(sent('https://mail.google.com/', { ua: OWN })['User-Agent'] === UA, 'a redirect from sign-in to another site goes back to the Chrome-only one');
if (CH && CH.apply) {
  const d = { url: 'https://accounts.google.com/', resourceType: 'mainFrame' };
  check(CH.apply(d, { 'User-Agent': UA }, { own: '', chromeOnly: UA })['User-Agent'] === UA, 'with no own User-Agent to send, Google gets the Chrome-only one, never an empty one');
  check(!('User-Agent' in CH.apply(d, { Accept: '*/*' }, { own: OWN, chromeOnly: UA })), 'a request that carries no User-Agent is not given one');
}

/* ---- the page's script: signin-ua-preload.js, run in a fake page opened at `url` ------------------- */
const preloadSrc = read('signin-ua-preload.js');
check(!!preloadSrc, 'signin-ua-preload.js exists');
/** What a page at `url` reads after the preload ran. opts: sub (a frame inside a page), answer, noWorld, locked. */
function page(url, opts) {
  const o = Object.assign({ answer: OWN }, opts);
  const log = { asked: 0, told: [] };
  const world = vm.createContext({});   // the page's own world: its own Navigator, as in a browser
  vm.runInContext('class Navigator {}; globalThis.Navigator = Navigator; globalThis.navigator = new Navigator();'
    + 'for (const [k, v] of Object.entries(' + JSON.stringify({ userAgent: UA, appVersion: UA.slice(8), platform: 'Win32' }) + '))'
    + ' Object.defineProperty(Navigator.prototype, k, { get() { return v; }, set: undefined, enumerable: true, configurable: ' + !o.locked + ' });', world);
  const contextBridge = o.noWorld ? {} : { executeInMainWorld: ({ func, args }) => vm.runInContext('(' + func + ')', world)(...args) };
  const win = {}; win.top = o.sub ? {} : win;
  let u = null; try { u = new URL(url); } catch (e) { u = { protocol: 'about:', hostname: '' }; }
  try {
    vm.runInNewContext(preloadSrc, {
      window: win, location: { protocol: u.protocol, hostname: u.hostname },
      require: () => ({ contextBridge, ipcRenderer: { sendSync: (c) => { log.asked++; return c === 'signin-ua:read' ? o.answer : null; }, send: (c, r) => log.told.push([c, r]) } }),
    });
  } catch (e) { log.threw = e.message; }
  const look = (code) => vm.runInContext(code, world);
  return Object.assign(log, { ua: look('navigator.userAgent'), appVersion: look('navigator.appVersion'), platform: look('navigator.platform'),
    desc: look("(() => { const d = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgent'); return [typeof d.get, d.enumerable, d.configurable, Object.keys(navigator).length].join(); })()") });
}
if (preloadSrc) {
  for (const url of PAGES) {
    const p = page(url);
    check(p.ua === sent(url)['User-Agent'] && p.ua === OWN, 'navigator.userAgent equals the User-Agent header: ' + url.slice(0, 48), p.ua);
    check(p.appVersion === OWN.slice('Mozilla/'.length) && p.platform === 'Win32', '... appVersion matches it and nothing else changes', p);
  }
  for (const url of [...OTHERS, 'about:blank']) {
    const p = page(url);
    check(p.ua === UA && p.ua === (sent(url)['User-Agent'] || UA) && p.asked === 0 && !p.told.length, 'any other page reads the Chrome-only string and main is never asked: ' + url, p);
  }
  const inner = page('https://accounts.google.com/gsi/iframe', { sub: true });
  check(inner.ua === UA && inner.asked === 0, 'a Google frame inside another page keeps the Chrome-only string, as its header does', inner);
  check(page(SIGN_IN).desc === 'function,true,true,0', 'it stays an ordinary getter on Navigator.prototype', page(SIGN_IN).desc);
  check(!page(SIGN_IN).told.length, 'nothing is reported when it works');
  for (const [what, o] of [['no User-Agent from main', { answer: '' }], ['no way into the page script', { noWorld: true }], ['a locked property', { locked: true }]]) {
    const p = page(SIGN_IN, o);
    check(p.ua === UA && !p.threw && p.told.length === 1 && p.told[0][0] === 'signin-ua:failed' && !!p.told[0][1], 'reported to main, with a reason: ' + what, p);
  }
  const hosts = (preloadSrc.match(/const HOSTS = \[([^\]]*)\]/) || [])[1] || '';
  check(CH && CH.GOOGLE_SIGN_IN_HOSTS && JSON.stringify([...CH.GOOGLE_SIGN_IN_HOSTS]) === '[' + hosts.replace(/'/g, '"').replace(/, /g, ',') + ']', 'the preload and clienthints.js name the same hosts', hosts);
}

/* ---- main's half: signin-ua-main.js --------------------------------------------------------------- */
let SM = null;
try { SM = require(path.join(ROOT, 'signin-ua-main.js')); } catch (e) { check(false, 'signin-ua-main.js loads', e.message); }
if (SM) {
  const make = (over) => {
    const t = { on: {}, reg: [], sent: [], lines: [] };
    t.m = SM.create(Object.assign({
      session: { defaultSession: { registerPreloadScript: (o) => { t.reg.push(o); return 'id'; } } },
      ipcMain: { on: (c, f) => { t.on[c] = f; }, handle: (c, f) => { t.on[c] = f; } },
      isChromeSender: (e) => e.sender === 'chrome', send: (c, p) => t.sent.push([c, p]), log: (l) => t.lines.push(l), ownUserAgent: OWN,
    }, over));
    t.m.start();
    t.read = () => { const e = { sender: 'guest', returnValue: undefined }; t.on['signin-ua:read'](e); return e.returnValue; };
    return t;
  };
  let t = make();
  check(t.reg.length === 1 && t.reg[0].type === 'frame' && path.basename(t.reg[0].filePath) === 'signin-ua-preload.js' && fs.existsSync(t.reg[0].filePath), 'the page script is registered as a frame preload', t.reg);
  check(t.read() === OWN && t.m.trouble() === '' && !t.sent.length, 'the preload is answered with the app\'s own User-Agent, and there is no trouble to tell');
  t.on['signin-ua:failed']({ sender: 'guest' }, 'a locked property');
  t.on['signin-ua:failed']({ sender: 'guest' }, 'again');
  check(t.sent.length === 1 && t.sent[0][0] === 'signin-ua:trouble' && /may refuse Quartz: a locked property\./.test(t.sent[0][1]) && t.lines.length === 1, 'a page that could not be set up is told to the user once, with the reason, and logged', t.sent);
  check(t.on['signin-ua:state']({ sender: 'chrome' }) === t.sent[0][1] && t.on['signin-ua:state']({ sender: 'guest' }) === '', 'the window can ask for it, a page cannot');
  t = make({ ownUserAgent: '' });
  check(t.read() === '' && /may refuse/.test(t.m.trouble()) && !t.reg.length, 'with no User-Agent of its own the preload still gets an answer and the user is told', t.m.trouble());
  t = make({ session: { defaultSession: {} } });
  check(/cannot add a page script/.test(t.m.trouble()), 'an Electron with no session preloads is told', t.m.trouble());
  t = make({ session: { defaultSession: { registerPreloadScript: () => { throw new Error('nope'); } } } });
  check(/nope/.test(t.m.trouble()), 'a registration that fails is told, with its reason', t.m.trouble());
}

/* ---- main.js and the chrome wire it up -------------------------------------------------------------- */
const ownAt = main.indexOf('const OWN_USER_AGENT = ');
check(ownAt > 0 && ownAt < main.indexOf('\napp.userAgentFallback = chromeOnlyUserAgent();'), 'main.js reads its own User-Agent before the Chrome-only one replaces it');
check(/require\('\.\/signin-ua-main'\)\.create\(\{[\s\S]{0,500}?ownUserAgent: OWN_USER_AGENT,/.test(main) && main.indexOf('\n  signinUa.start();') > 0 && main.indexOf('\n  signinUa.start();') < main.indexOf('\n  createWindow('), 'main.js gives it to the sign-in page script, and starts that before the window');
check(/signInUa: \{\n\s+trouble: /.test(read('preload.js')) && /\n\s+tellSignInTrouble\(\);/.test(read('settings.js')), 'the window asks for sign-in trouble at startup and shows it');
check(!/"Google Chrome";v="/.test(main), 'main.js writes no brand list of its own');
check(!/delete requestHeaders\[key\];\n\s+continue;/.test(main), 'main.js no longer deletes Sec-CH-UA-Full-Version-List outright');

console.log('clienthints: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
