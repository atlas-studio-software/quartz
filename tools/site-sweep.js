// tools/site-sweep.js - does each real website load in Quartz? A NETWORK sweep, never part of the suite: it opens
// public sites on the internet, so it runs only on a CI runner (cloudtest), never on the user's machine.
// Three passes over SITES, each with a fresh throwaway test profile:
//   on      - a Quartz test instance (--test-profile), the ad blocker as shipped (on);
//   off     - the same, the ad blocker switched off (api.adblock.setEnabled(false));
//   control - stock Electron of the same version, a plain off-screen BrowserWindow with Chrome's User-Agent
//             (tools/site-sweep-control.js), nothing of Quartz loaded: what the framework alone does.
// Per site and pass: the main document's status, the final URL and title, console errors and exceptions, failed
// requests (with Chromium's reason), what the page says about the browser (navigator.userAgent, userAgentData
// brands and full versions, webdriver, window.chrome, service workers, PublicKeyCredential), the first words on
// the page, and a PNG of the page. Everything goes to <out>/site-sweep/<pass>/ (results.json + <site>.png).
//   node tools/site-sweep.js [--out=suite-out] [--passes=on,off,control] [--only=chatgpt.com,...] [--wait=15000] [--repeat=N]
// Ends with "site-sweep: N passed, M failed": a pass/site counts as passed when its page loaded (status < 400)
// and shows no error or challenge words; the per-site lines say why not. A bot check aimed at the runner's IP
// shows as a challenge in all three passes, the control included.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { run, Cdp, sleep, APP } = require('../tests/e2e-kit');

const argv = process.argv.slice(2);
const opt = (k, d) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const OUT = path.join(path.resolve(opt('out', path.join(APP, 'suite-out'))), 'site-sweep');
const WAIT = Number(opt('wait', '15000'));
const PASSES = opt('passes', 'on,off,control').split(',');
// --repeat=N (1-30): N rounds of all the passes, each pass a fresh profile (a fresh process for control), the
// passes taking turns so a change on the runner's side lands on all of them alike; out/<pass>-<round>/, and one
// "repeat <pass> <site>: ok/N loaded" line per pass and site at the end.
const REPEAT = Math.max(1, Math.min(30, Math.floor(Number(opt('repeat', '1'))) || 1));
const PORT = 9685;
const SITES = [
  'https://chatgpt.com/', 'https://claude.ai/', 'https://gemini.google.com/', 'https://www.google.com/',
  'https://www.youtube.com/', 'https://x.com/', 'https://www.reddit.com/', 'https://github.com/',
  'https://discord.com/app', 'https://open.spotify.com/', 'https://www.netflix.com/', 'https://www.amazon.com/',
  'https://outlook.live.com/', 'https://docs.google.com/', 'https://www.bing.com/', 'https://www.twitch.tv/',
  'https://www.instagram.com/', 'https://www.linkedin.com/', 'https://nowsecure.nl/', 'https://webauthn.io/',
  // sign-in pages (ChatGPT's own, Google's) and a public Cloudflare Turnstile demo whose token the probe reads
  'https://auth.openai.com/log-in', 'https://accounts.google.com/', 'https://2captcha.com/demo/cloudflare-turnstile',
];
const only = opt('only', '');
const LIST = only ? SITES.filter((u) => only.split(',').some((h) => u.includes(h))) : SITES;
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'electron.exe');

const { PROBE, verdict, siteName, bareUrl, chat } = require('./site-sweep-shared');
// --chat: on chatgpt.com, send one short impersonal prompt after the load and look again (site-sweep-shared chat)
const CHAT = argv.includes('--chat');
const isChat = (url) => CHAT && new URL(url).hostname === 'chatgpt.com';

/** Record one guest page's events on a CDP connection: console errors, exceptions, failed requests, the main response. */
function recorder(cdp) {
  const r = { errors: [], failed: [], status: null, mainUrl: null, requests: 0 };
  const docIds = new Set();
  const urls = new Map();   // requestId -> the request's address without its query (failed lines name it)
  cdp.ws.on('message', (raw) => {
    let m; try { m = JSON.parse(String(raw)); } catch (e) { return; }
    if (!m.method) return;
    const p = m.params || {};
    if (m.method === 'Runtime.consoleAPICalled' && (p.type === 'error' || p.type === 'assert')) {
      r.errors.push('console: ' + (p.args || []).map((a) => a.value !== undefined ? String(a.value) : (a.description || a.type)).join(' ').slice(0, 300));
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails || {};
      r.errors.push('exception: ' + String((d.exception && d.exception.description) || d.text).slice(0, 300));
    } else if (m.method === 'Log.entryAdded' && p.entry && p.entry.level === 'error') {
      r.errors.push('log ' + p.entry.source + ': ' + String(p.entry.text).slice(0, 300) + (p.entry.url ? ' <' + String(p.entry.url).slice(0, 160) + '>' : ''));
    } else if (m.method === 'Network.requestWillBeSent') {
      r.requests++;
      if (p.request && p.request.url) urls.set(p.requestId, (p.request.method || '') + ' ' + bareUrl(p.request.url));
      if (p.type === 'Document' && (!p.frameId || p.loaderId === p.requestId)) docIds.add(p.requestId);
    } else if (m.method === 'Network.responseReceived' && p.type === 'Document' && docIds.has(p.requestId)) {
      r.status = p.response.status; r.mainUrl = p.response.url;
    } else if (m.method === 'Network.responseReceived' && p.response && p.response.status >= 400) {
      (r.http = r.http || []).push(p.response.status + ' ' + (urls.get(p.requestId) || bareUrl(p.response.url)));
    } else if (m.method === 'Network.loadingFailed') {
      r.failed.push((p.type || '?') + ' ' + (p.blockedReason ? 'blocked:' + p.blockedReason : p.corsErrorStatus ? 'cors:' + p.corsErrorStatus.corsError : p.errorText) + (p.canceled ? ' (canceled)' : '') + ' ' + (urls.get(p.requestId) || '?'));
    }
  });
  return r;
}


async function quartzPass(pass, launch, check, say, dirName, profileDir) {
  const dir = path.join(OUT, dirName || pass);
  fs.mkdirSync(dir, { recursive: true });
  // Every pass starts on an EMPTY profile. The harness has one profile for the whole run, and the off pass's
  // setEnabled(false) is saved in it: without this, every later on and nodrm pass ran with the blocker off.
  for (let i = 0; i < 10 && profileDir && fs.existsSync(profileDir); i++) {
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (e) { await sleep(400); }
  }
  check(!profileDir || !fs.existsSync(profileDir), pass + ': starts on a fresh profile', profileDir);
  // nodrm: the ad blocker on, and no DRM page watcher (drm-main.js, QUARTZ_TEST_NO_DRM_WATCH, test runs only)
  const q = await launch({ cdp: PORT, env: pass === 'nodrm' ? { QUARTZ_TEST_NO_DRM_WATCH: '1' } : {} });
  const c = q.chrome;
  if (pass === 'off') {
    await c.ev('window.api.adblock.setEnabled(false), 1');
    await sleep(1500);
  }
  // A fresh profile downloads the lists first: an on or nodrm pass waits (up to 60 s) until the blocker is ready.
  let ab = await c.ev('window.api.adblock.state()').catch((e) => ({ error: e.message }));
  for (let i = 0; i < 60 && pass !== 'off' && !(ab && ab.ready); i++) {
    await sleep(1000);
    ab = await c.ev('window.api.adblock.state()').catch((e) => ({ error: e.message }));
  }
  say(pass + ': ad blocker ' + JSON.stringify(ab));
  check(pass === 'off' ? ab && ab.enabled === false : ab && ab.enabled === true && ab.ready === true, pass + ': the ad blocker is ' + (pass === 'off' ? 'off' : 'on and ready'), ab);
  const results = [];
  const visit = async (url, tag) => {
    const name = siteName(url);
    const rec = { site: name, url, pass: tag };
    let g = null;
    try {
      const id = await c.ev("(() => { const t = createTab('about:blank'); return (t && t.id) || getActiveTab().id; })()");
      await sleep(800);
      for (let i = 0; i < 40 && !g; i++) {
        const ts = (await q.targets()).filter((t) => t.type === 'webview' && t.url === 'about:blank');
        if (ts.length) { g = await new Cdp(ts[ts.length - 1].webSocketDebuggerUrl).open(); }
        else await sleep(200);
      }
      if (!g) throw new Error('the new tab\'s page never showed up');
      g.callMs = 20000;
      const r = recorder(g);
      for (const d of ['Runtime.enable', 'Log.enable', 'Network.enable', 'Page.enable']) await g.send(d);
      await g.send('Page.navigate', { url });
      await sleep(WAIT);
      Object.assign(rec, r);
      try { rec.probe = await g.ev(PROBE); } catch (e) { rec.probeError = e.message.slice(0, 200); }
      // a single-page app can still be drawing: one more look before a blank page counts
      if (rec.probe && rec.probe.textLen < 20) { await sleep(8000); rec.late = true; try { rec.probe = await g.ev(PROBE); } catch (e) { /* keep the first */ } }
      const png = name + (tag === pass ? '' : '-' + tag) + '.png';
      try { await g.shot(path.join(dir, png)); rec.png = png; } catch (e) { rec.pngError = e.message; }
      if (isChat(url)) {
        const before = { errors: r.errors.length, failed: r.failed.length, http: (r.http || []).length };
        const send = async (method, params) => { const m = await g.send(method, params); if (m && m.error) throw new Error(method + ': ' + m.error.message); return m.result; };
        rec.chat = await chat(send, (e) => g.ev(e), sleep);
        rec.chat.before = before;
        try { rec.chat.probe = await g.ev(PROBE); } catch (e) { rec.chat.probeError = e.message.slice(0, 200); }
        const png2 = png.replace(/\.png$/, '-chat.png');
        try { await g.shot(path.join(dir, png2)); rec.chat.png = png2; } catch (e) { rec.chat.pngError = e.message; }
        say(tag + ' ' + name + ' chat: composer ' + rec.chat.composer + ', typed by ' + rec.chat.typedBy + ' (reads ' + JSON.stringify(rec.chat.seen) + '), sent ' + rec.chat.sent +
          ', then ' + JSON.stringify(rec.chat.probe && rec.chat.probe.text ? rec.chat.probe.text.slice(0, 160) : rec.chat.probeError || null) + (rec.chat.error ? ' ERROR ' + rec.chat.error : ''));
      }
      for (const l of r.errors) say(tag + ' ' + name + ' | ' + l);
      for (const l of r.failed) say(tag + ' ' + name + ' | failed ' + l);
      for (const l of r.http || []) say(tag + ' ' + name + ' | http ' + l);
      g.close();
      await c.ev('closeTab(' + id + '), 1').catch(() => 0);
    } catch (e) {
      rec.error = e.message.slice(0, 300);
      if (g) g.close();
    }
    const v = verdict(rec);
    rec.ok = v.ok; rec.why = v.why;
    results.push(rec);
    say(tag + ' ' + name + ': ' + (v.ok ? 'ok' : 'NOT OK (' + v.why.join('; ') + ')') + ' status ' + rec.status + ' title ' + JSON.stringify(rec.probe && rec.probe.title) +
      ' errors ' + (rec.errors ? rec.errors.length : '?') + ' failed ' + (rec.failed ? rec.failed.length : '?') + (rec.error ? ' ERROR ' + rec.error : '') +
      (rec.probe && rec.probe.hidden && rec.probe.hidden.length ? ' hidden ' + JSON.stringify(rec.probe.hidden.slice(0, 4)) : ''));
    if (tag === pass) check(v.ok, pass + ' ' + name + ' loads', v.why.join('; '));
    await sleep(500);
    return rec;
  };
  for (const url of LIST) await visit(url, pass);
  // The ad blocker on: every site that did not load is tried again in the SAME session with only that site on the
  // ad blocker's allowlist (its two exception rules, main.js allowRulesFor), so a difference is the blocker's alone.
  // Not when repeating: a repeat counts first visits only, and the retry would double its time.
  if (pass === 'on' && REPEAT === 1) {
    for (const rec of results.filter((r) => r.pass === 'on' && !r.ok)) {
      const host = new URL(rec.url).hostname.replace(/^www\./, '');
      await c.ev('window.api.adblock.allowHost(' + JSON.stringify(host) + ', true), 1');
      await sleep(800);
      const again = await visit(rec.url, 'on-allowed');
      say('on ' + rec.site + ' with the site allowlisted: ' + (again.ok ? 'ok' : 'still NOT OK'));
      await c.ev('window.api.adblock.allowHost(' + JSON.stringify(host) + ', false), 1');
      await sleep(500);
    }
  }
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(results, null, 1));
  await q.quit();
  return results;
}

function controlPass(check, say, dirName) {
  const dir = path.join(OUT, dirName || 'control');
  fs.mkdirSync(dir, { recursive: true });
  return new Promise((resolve) => {
    const child = spawn(ELECTRON, [path.join(APP, 'tools', 'site-sweep-control.js'), '--out=' + dir, '--wait=' + WAIT, '--sites=' + LIST.join(','), ...(CHAT ? ['--chat'] : [])], { cwd: path.join(APP, 'tools'), stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; });
    child.stderr.on('data', (d) => { buf += d; });
    const t = setTimeout(() => { try { child.kill(); } catch (e) { /* gone */ } }, (WAIT + 30000) * LIST.length + 60000);
    child.on('exit', (code) => {
      clearTimeout(t);
      for (const l of buf.split('\n')) if (/^\[control\]/.test(l)) say(l.slice(10).trim());
      let results = [];
      try { results = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8')); } catch (e) { check(false, 'control: results.json', e.message + ' exit ' + code + ' ' + buf.slice(-400)); }
      for (const rec of results) {
        const v = verdict(rec);
        rec.ok = v.ok; rec.why = v.why;
        say('control ' + rec.site + ': ' + (v.ok ? 'ok' : 'NOT OK (' + v.why.join('; ') + ')') + ' status ' + rec.status + ' title ' + JSON.stringify(rec.probe && rec.probe.title) +
          ' errors ' + (rec.errors ? rec.errors.length : '?') + ' failed ' + (rec.failed ? rec.failed.length : '?'));
        check(v.ok, 'control ' + rec.site + ' loads', v.why.join('; '));
      }
      fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(results, null, 1));
      resolve(results);
    });
  });
}

/** --passes=rules: the ad blocker's own rules for each site's host (tools/site-sweep-adblock.js, Electron as node). */
function rulesPass(check, say) {
  return new Promise((resolve) => {
    const hosts = LIST.map((u) => new URL(u).hostname);
    const child = spawn(ELECTRON, [path.join(APP, 'tools', 'site-sweep-adblock.js'), ...hosts], { cwd: APP, stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }) });
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; });
    child.stderr.on('data', (d) => { buf += d; });
    const t = setTimeout(() => { try { child.kill(); } catch (e) { /* gone */ } }, 180000);
    child.on('exit', () => {
      clearTimeout(t);
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(path.join(OUT, 'adblock-rules.txt'), buf);
      for (const l of buf.split('\n')) if (/^\[adblock\] [^ ]+: \d+ scriptlet|^\[adblock\] (done|failed)/.test(l)) say(l.trim());
      check(/\[adblock\] done/.test(buf), 'rules: the engine answered for every host', buf.slice(-300));
      resolve();
    });
  });
}

module.exports = { recorder, SITES };
if (require.main === module) {
  run('site-sweep', async ({ check, launch, say, profileDir }) => {
    fs.mkdirSync(OUT, { recursive: true });
    const tally = {};   // pass -> site -> { ok, n }
    for (let round = 1; round <= REPEAT; round++) {
      for (const pass of PASSES) {
        const dir = REPEAT > 1 ? pass + '-' + round : pass;
        let recs = [];
        if (pass === 'control') recs = await controlPass(check, say, dir);
        else if (pass === 'rules') await rulesPass(check, say);
        else recs = await quartzPass(pass, launch, check, say, dir, profileDir);
        for (const r of recs || []) {
          if (r.pass && r.pass !== pass) continue;
          const t = ((tally[pass] = tally[pass] || {})[r.site] = tally[pass][r.site] || { ok: 0, n: 0 });
          t.n++; if (r.ok) t.ok++;
        }
      }
    }
    if (REPEAT > 1) for (const pass of Object.keys(tally)) for (const site of Object.keys(tally[pass])) say('repeat ' + pass + ' ' + site + ': ' + tally[pass][site].ok + '/' + tally[pass][site].n + ' loaded');
  });
}
