// tests/clienthints-test.js - the client hints on the wire say what navigator.userAgentData says (clienthints.js,
// main.js installClientHintFix). Plain node.
//   - Chromium's own Sec-CH-UA and Sec-CH-UA-Full-Version-List go out unchanged (the site sweep read the page's
//     brands as "Not?A_Brand" 24 and "Chromium" 152, which nothing in Quartz changes);
//   - a brand entry naming Electron is taken out of both lists, and nothing else;
//   - a User-Agent naming Electron becomes the app's Chrome-only one; any other header naming Electron is dropped;
//   - Google's sign-in hosts, and only those, get the app's own User-Agent (naming the app and Electron): Google
//     refuses a browser that says Chrome and is not ("This browser or app may not be secure");
//   - main.js sends every request through apply() and no longer writes a brand list of its own. The hook itself is
//     taken out of main.js and run against a fake session, so a wrong wiring fails here too.
//   node tests/clienthints-test.js     -> "clienthints: N passed, M failed"
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

let CH = null;
try { CH = require(path.join(ROOT, 'clienthints.js')); } catch (e) { check(false, 'clienthints.js loads', e.message); }

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.167 Safari/537.36';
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

const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
check(/const ClientHints = require\('\.\/clienthints'\);/.test(main), 'main.js loads clienthints.js');

/* What a request to url really carries: main.js's own hook, run with a fake session and the two User-Agents. */
const OWN = UA.replace(' Chrome/', ' Quartz/0.1.3 Chrome/').replace(' Safari', ' Electron/44.9.3 Safari');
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
const sent = (url) => { let out = null; if (listener) listener({ url, requestHeaders: { 'User-Agent': UA, 'sec-ch-ua': CHROMIUM, Accept: '*/*' } }, (r) => { out = r.requestHeaders; }); return out || {}; };

for (const url of ['https://accounts.google.com/', 'https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fmail.google.com', 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x', 'https://accounts.youtube.com/accounts/SetSID']) {
  const h = sent(url);
  check(h['User-Agent'] === OWN, 'Google sign-in gets the app\'s own User-Agent: ' + url.slice(0, 48), h['User-Agent']);
  check(h['sec-ch-ua'] === CHROMIUM && h.Accept === '*/*', '... and nothing else changes: ' + url.slice(0, 48), h);
}
for (const url of ['https://www.google.com/', 'https://mail.google.com/', 'https://www.youtube.com/', 'https://x.com/i/flow/login', 'https://www.twitch.tv/login', 'http://accounts.google.com/',
  'https://accounts.google.com.evil.example/', 'https://accounts.google.community/', 'https://accounts.example/?u=https://accounts.google.com/', 'https://accounts.google.com@evil.example/', 'not a url', '']) {
  check(sent(url)['User-Agent'] === UA, 'any other address keeps the Chrome-only User-Agent: ' + (url || '(empty)'), sent(url)['User-Agent']);
}
if (CH && CH.apply) {
  check(CH.apply('https://accounts.google.com/', { 'User-Agent': UA }, { own: '', chromeOnly: UA })['User-Agent'] === UA, 'with no own User-Agent to send, Google gets the Chrome-only one, never an empty one');
  check(!('User-Agent' in CH.apply('https://accounts.google.com/', { Accept: '*/*' }, { own: OWN, chromeOnly: UA })), 'a request that carries no User-Agent is not given one');
}
const ownAt = main.indexOf('const OWN_USER_AGENT = ');
check(ownAt > 0 && ownAt < main.indexOf('\napp.userAgentFallback = chromeOnlyUserAgent();'), 'main.js reads its own User-Agent before the Chrome-only one replaces it');
check(!/"Google Chrome";v="/.test(main), 'main.js writes no brand list of its own');
check(!/delete requestHeaders\[key\];\n\s+continue;/.test(main), 'main.js no longer deletes Sec-CH-UA-Full-Version-List outright');

console.log('clienthints: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
