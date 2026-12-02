// tools/site-sweep-control.js - the CONTROL pass of tools/site-sweep.js: stock Electron (this repo's own
// node_modules/electron), nothing of Quartz loaded, one hidden BrowserWindow (show: false; it never appears) with
// the same Chrome-only User-Agent Quartz sends, and a temp profile of its own. Run by site-sweep.js as
//   electron tools/site-sweep-control.js --out=<dir> --wait=<ms> --sites=<url,url,...>
// For each site it records what site-sweep.js records (the main document's status, console errors, failed
// requests, the page's PROBE, a PNG) and writes <out>/results.json. Lines for the log start with "[control]".
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const argv = process.argv.slice(2);
const opt = (k, d) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const OUT = opt('out', path.join(os.tmpdir(), 'site-sweep-control'));
const WAIT = Number(opt('wait', '15000'));
const SITES = opt('sites', '').split(',').filter(Boolean);
const { PROBE, siteName, bareUrl, chat } = require('./site-sweep-shared');
const CHAT = argv.includes('--chat');   // as site-sweep.js --chat: one short prompt on chatgpt.com

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'site-sweep-control-')));
// Chrome's User-Agent: the stock one with this app's and Electron's tokens taken out (as Quartz does).
app.userAgentFallback = String(app.userAgentFallback).replace(/\s(Electron|site-sweep-control)\/\S+/g, '').replace(/\s\S+\/\d+\.\d+\.\d+(?=\sChrome\/)/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** p, or a rejection after ms (a hidden window's capturePage can wait for ever). */
const within = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(what + ' gave no answer in ' + ms + ' ms'); })]);

// One window per site, destroyed after it: without this Electron quits the app when the first one closes.
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  console.log('[control] electron ' + process.versions.electron + ' chrome ' + process.versions.chrome + ' ua ' + app.userAgentFallback);
  const results = [];
  for (const url of SITES) {
    const name = siteName(url);
    const rec = { site: name, url, pass: 'control', errors: [], failed: [], status: null, mainUrl: null, requests: 0 };
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { paintWhenInitiallyHidden: true, backgroundThrottling: false } });
    const wc = win.webContents;
    const docIds = new Set();
    const urls = new Map();
    try {
      // a page first: a fresh hidden window's debugger answers nothing until one has loaded
      await within(wc.loadURL('about:blank'), 10000, 'about:blank');
      wc.debugger.attach('1.3');
      wc.debugger.on('message', (_e, method, p) => {
        if (method === 'Runtime.consoleAPICalled' && (p.type === 'error' || p.type === 'assert')) rec.errors.push('console: ' + (p.args || []).map((a) => a.value !== undefined ? String(a.value) : (a.description || a.type)).join(' ').slice(0, 300));
        else if (method === 'Runtime.exceptionThrown') { const d = p.exceptionDetails || {}; rec.errors.push('exception: ' + String((d.exception && d.exception.description) || d.text).slice(0, 300)); }
        else if (method === 'Log.entryAdded' && p.entry && p.entry.level === 'error') rec.errors.push('log ' + p.entry.source + ': ' + String(p.entry.text).slice(0, 300) + (p.entry.url ? ' <' + String(p.entry.url).slice(0, 160) + '>' : ''));
        else if (method === 'Network.requestWillBeSent') { rec.requests++; if (p.request && p.request.url) urls.set(p.requestId, (p.request.method || '') + ' ' + bareUrl(p.request.url)); if (p.type === 'Document' && p.loaderId === p.requestId) docIds.add(p.requestId); }
        else if (method === 'Network.responseReceived' && p.type === 'Document' && docIds.has(p.requestId)) { rec.status = p.response.status; rec.mainUrl = p.response.url; }
        else if (method === 'Network.responseReceived' && p.response && p.response.status >= 400) (rec.http = rec.http || []).push(p.response.status + ' ' + (urls.get(p.requestId) || bareUrl(p.response.url)));
        else if (method === 'Network.loadingFailed') rec.failed.push((p.type || '?') + ' ' + (p.blockedReason ? 'blocked:' + p.blockedReason : p.corsErrorStatus ? 'cors:' + p.corsErrorStatus.corsError : p.errorText) + (p.canceled ? ' (canceled)' : '') + ' ' + (urls.get(p.requestId) || '?'));
      });
      for (const d of ['Runtime.enable', 'Log.enable', 'Network.enable', 'Page.enable']) await within(wc.debugger.sendCommand(d), 5000, d);
      wc.loadURL(url).catch((e) => { rec.loadError = String(e.message || e).slice(0, 200); });
      await sleep(WAIT);
      try { rec.probe = await within(wc.executeJavaScript(PROBE, true), 10000, 'the probe'); } catch (e) { rec.probeError = String(e.message || e).slice(0, 200); }
      if (rec.probe && rec.probe.textLen < 20) { await sleep(8000); rec.late = true; try { rec.probe = await within(wc.executeJavaScript(PROBE, true), 10000, 'the probe'); } catch (e) { /* keep the first */ } }
      try {
        const shot = await within(wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png' }), 10000, 'captureScreenshot');
        fs.mkdirSync(OUT, { recursive: true });
        fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(shot.data, 'base64'));
        rec.png = name + '.png';
      } catch (e) { rec.pngError = String(e.message || e); }
      if (CHAT && new URL(url).hostname === 'chatgpt.com') {
        const before = { errors: rec.errors.length, failed: rec.failed.length, http: (rec.http || []).length };
        const ev = (e) => within(wc.executeJavaScript(e, true), 10000, 'a page script');
        rec.chat = await chat((m, p) => within(wc.debugger.sendCommand(m, p || {}), 10000, m), ev, sleep);
        rec.chat.before = before;
        try { rec.chat.probe = await ev(PROBE); } catch (e) { rec.chat.probeError = String(e.message || e).slice(0, 200); }
        try {
          const shot = await within(wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png' }), 10000, 'captureScreenshot');
          fs.writeFileSync(path.join(OUT, name + '-chat.png'), Buffer.from(shot.data, 'base64'));
          rec.chat.png = name + '-chat.png';
        } catch (e) { rec.chat.pngError = String(e.message || e); }
        console.log('[control] ' + name + ' chat: composer ' + rec.chat.composer + ', typed by ' + rec.chat.typedBy + ' (reads ' + JSON.stringify(rec.chat.seen) + '), sent ' + rec.chat.sent +
          ', then ' + JSON.stringify(rec.chat.probe && rec.chat.probe.text ? rec.chat.probe.text.slice(0, 160) : rec.chat.probeError || null) + (rec.chat.error ? ' ERROR ' + rec.chat.error : ''));
      }
      for (const l of rec.errors) console.log('[control] ' + name + ' | ' + l.replace(/\n/g, ' '));
      for (const l of rec.failed) console.log('[control] ' + name + ' | failed ' + l);
      for (const l of rec.http || []) console.log('[control] ' + name + ' | http ' + l);
    } catch (e) { rec.error = String(e.message || e).slice(0, 300); }
    try { wc.debugger.detach(); } catch (e) { /* gone */ }
    try { win.destroy(); } catch (e) { /* gone */ }
    results.push(rec);
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));   // so far, in case a later site hangs
    console.log('[control] ' + name + ' status ' + rec.status + ' title ' + JSON.stringify(rec.probe && rec.probe.title));
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  app.quit();
});
