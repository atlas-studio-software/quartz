// tools/site-sweep-shared.js - what tools/site-sweep.js (Quartz passes) and tools/site-sweep-control.js (stock
// Electron) both use: the in-page PROBE, the verdict on one site, and the file name of a site. Plain node, no deps.
'use strict';

/** The page's own words about the browser and itself, run inside the page. */
const PROBE = `(async () => {
  const d = navigator.userAgentData;
  let hi = null;
  try { hi = d ? await d.getHighEntropyValues(['fullVersionList', 'platformVersion', 'architecture', 'model', 'uaFullVersion']) : null; } catch (e) { hi = { error: String(e && e.message || e) }; }
  const text = (document.body && document.body.innerText || '').replace(/\\s+/g, ' ').trim();
  return {
    href: location.href, title: document.title, ua: navigator.userAgent,
    brands: d ? d.brands.map((b) => b.brand + ' ' + b.version) : null, mobile: d ? d.mobile : null, platform: d ? d.platform : null,
    fullVersionList: hi && hi.fullVersionList ? hi.fullVersionList.map((b) => b.brand + ' ' + b.version) : hi,
    webdriver: navigator.webdriver, chrome: typeof window.chrome, chromeKeys: window.chrome ? Object.keys(window.chrome) : null,
    sw: 'serviceWorker' in navigator, pkc: typeof window.PublicKeyCredential,
    cookieEnabled: navigator.cookieEnabled, plugins: navigator.plugins ? navigator.plugins.length : null,
    langs: navigator.languages, text: text.slice(0, 400), textLen: text.length,
    // what is hidden near the top of the page (an ad blocker's cosmetic CSS shows up here)
    hidden: [...document.querySelectorAll('body > *, body > * > *, body > * > * > *')].slice(0, 300).filter((e) => {
      const s = getComputedStyle(e); return s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0';
    }).slice(0, 12).map((e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).slice(0, 3).join('.') : '') +
      ' [' + getComputedStyle(e).display + '/' + getComputedStyle(e).visibility + '/' + getComputedStyle(e).opacity + ']'),
    elements: document.getElementsByTagName('*').length,
    // how three EME functions print: a native one prints its own name; a function wrapped in a Proxy does not
    native: [() => Navigator.prototype.requestMediaKeySystemAccess, () => window.MediaKeys && MediaKeys.prototype.createSession,
      () => window.MediaKeySession && MediaKeySession.prototype.update].map((f) => { try { const v = f(); return v ? Function.prototype.toString.call(v) : null; } catch (e) { return 'threw'; } }),
    // Cloudflare Turnstile on the page: its widget frames, and the length of each token it handed back (0 = not solved)
    turnstile: { frames: document.querySelectorAll('iframe[src*="challenges.cloudflare.com"]').length,
      tokens: [...document.querySelectorAll('input[name="cf-turnstile-response"]')].map((i) => i.value.length) },
  };
})()`;

const BAD_WORDS = /(just a moment|verify you are human|attention required|access denied|unusual traffic|something went wrong|hit a snag|an error occurred|there is an error|unsupported browser|browser is not supported|update your browser|enable javascript|checking your browser|are you a robot|captcha)/i;

/** A request's address without its query or fragment (a query can carry a token), at most 160 characters. */
function bareUrl(u) {
  try { const x = new URL(u); return (x.protocol === 'data:' || x.protocol === 'blob:' ? x.protocol : x.origin + x.pathname).slice(0, 160); } catch (e) { return String(u).slice(0, 60); }
}

/*
 * --chat (chatgpt.com only): after the page loads, what a signed-out user does first: put a short, impersonal
 * prompt in the composer and send it, then look again 15 s later. `send(method, params)` is a CDP command on the
 * page, `ev(expr)` evaluates in it. Typed through Input.insertText (the browser's own text input path); if the
 * composer still reads empty, through execCommand('insertText'), and the record says which.
 */
const CHAT_TEXT = 'Say hello in one word.';
const COMPOSER = `(() => { const e = document.querySelector('#prompt-textarea, div[contenteditable="true"], textarea'); if (!e) return 'no composer'; e.focus(); return (e.id ? '#' + e.id : e.tagName.toLowerCase()); })()`;
const COMPOSER_TEXT = `(() => { const e = document.querySelector('#prompt-textarea, div[contenteditable="true"], textarea'); return e ? String(e.value !== undefined && e.tagName === 'TEXTAREA' ? e.value : e.innerText).trim() : null; })()`;
async function chat(send, ev, sleep) {
  const out = { composer: null, typedBy: null, seen: null, sent: false };
  try {
    out.composer = await ev(COMPOSER);
    if (/^no /.test(String(out.composer))) return out;
    await send('Input.insertText', { text: CHAT_TEXT });
    await sleep(800);
    out.seen = await ev(COMPOSER_TEXT);
    out.typedBy = 'Input.insertText';
    if (!out.seen) {
      await ev(COMPOSER.replace('return (e.id', "document.execCommand('insertText', false, " + JSON.stringify(CHAT_TEXT) + '); return (e.id'));
      await sleep(800);
      out.seen = await ev(COMPOSER_TEXT);
      out.typedBy = 'execCommand';
    }
    await sleep(1200);
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown', text: '\r' }, key));
    await send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, key));
    out.sent = true;
    await sleep(15000);
  } catch (e) { out.error = String(e && e.message || e).slice(0, 200); }
  return out;
}

/** One verdict per site and pass, from what was recorded. */
function verdict(r) {
  const why = [];
  if (!r.probe) why.push('no probe (' + (r.probeError || r.error || 'page gone') + ')');
  if (r.status == null) why.push('no main-document response');
  else if (r.status >= 400) why.push('status ' + r.status);
  const words = r.probe ? ((r.probe.title || '') + ' ' + (r.probe.text || '')).match(BAD_WORDS) : null;
  if (words) why.push('says "' + words[0] + '"');
  if (r.probe && r.probe.textLen < 20) why.push('almost no text (' + r.probe.textLen + ' chars)');
  // after the chat step: the page it left (ChatGPT's own error screen shows here)
  const after = r.chat && r.chat.probe;
  const afterWords = after ? ((after.title || '') + ' ' + (after.text || '')).match(BAD_WORDS) : null;
  if (afterWords) why.push('after the prompt says "' + afterWords[0] + '"');
  if (r.chat && !r.chat.sent) why.push('the prompt was not sent (' + (r.chat.error || r.chat.composer || 'no composer') + ')');
  return { ok: why.length === 0, why };
}

function siteName(url) {
  const u = new URL(url);
  return u.hostname.replace(/^www\./, '') + (u.pathname.length > 1 ? u.pathname.replace(/\W+/g, '_') : '');
}

module.exports = { PROBE, BAD_WORDS, verdict, siteName, bareUrl, chat, CHAT_TEXT };
