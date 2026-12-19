// lsmirror-e2e.js -- the settings backup copy across a wiped localStorage, end to end.
//
//   node lsmirror-e2e.js
//
// Three boots of a REAL Quartz test instance on ONE temp profile (tests/e2e-kit.js):
//   boot 1  a setting is changed through Settings, plus a key a bundled page owns; within a few
//           seconds storage-mirror.json holds both, with no .tmp left. The window is closed.
//   (wipe)  the profile's "Local Storage" folder is deleted: what Chromium's own recovery does
//           after repeated failed commits (DeleteAndRecreateDatabase), e.g. on a full disk.
//   boot 2  the setting and the key are back before any page script read them, the toast says the
//           settings were restored, and quartz.log has the one line.
//   (wipe)  the folder AND the copy are deleted.
//   boot 3  defaults, and the toast says so (a used profile with no copy is never silent).
// One summary line: "lsmirror-e2e: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const { run, sleep } = require('./tests/e2e-kit');

// E2E_CDP lets a parallel lane run this on a port of its own.
const CDP = Number(process.env.E2E_CDP) || 9488;
const MARK_DIR = 'C:/lsmirror-e2e-marker';
const MARK_SORT = 'lsmirror-e2e-sort';

run('lsmirror-e2e', async ({ check, launch, say, profileDir }) => {
  const MIRROR = path.join(profileDir, 'storage-mirror.json');
  const LS_DIR = path.join(profileDir, 'Local Storage');
  const LOG = path.join(profileDir, 'quartz.log');
  const readMirror = () => { try { return JSON.parse(fs.readFileSync(MIRROR, 'utf8')); } catch (e) { return null; } };
  async function waitMirror(pred, ms) {
    const t0 = Date.now(); let m = null;
    while (Date.now() - t0 < ms) { m = readMirror(); if (m && pred(m)) return m; await sleep(200); }
    return m;
  }
  function wipe(what) {
    for (let i = 0; i < 10; i++) {
      try { fs.rmSync(LS_DIR, { recursive: true, force: true }); break; } catch (e) { if (i === 9) throw e; }
    }
    check(!fs.existsSync(LS_DIR), 'wipe (' + what + '): the profile\'s Local Storage folder is gone');
  }
  const TOAST = "(() => { const t = document.getElementById('settings-toast'); return t && !t.hidden ? (t.textContent || '') : ''; })()";
  async function waitToast(re, ms) {
    const t0 = Date.now(); let last = '';
    while (Date.now() - t0 < ms) {
      const t = await q.chrome.ev(TOAST).catch(() => '');
      if (t) last = t;
      if (re.test(t)) return t;
      await sleep(150);
    }
    return last;
  }

  // ---- boot 1 -------------------------------------------------------------------------------
  let q = await launch({ cdp: CDP });
  let c = q.chrome;
  await c.waitFor('!!(window.Settings && window.api && window.api.lsMirror)', 15000);
  const r1 = await c.ev('window.api.lsMirror.restored()');
  check(r1 === null || (r1.reason === 'no-copy' && r1.usedBefore === false && r1.restored.length === 0), 'boot 1: a fresh profile restores nothing and is not told about it', r1);
  check(!(await c.ev(TOAST).catch(() => '')).includes('backup copy'), 'boot 1: no backup-copy toast on a fresh profile');
  const dirSet = await c.ev(`(Settings.set({ claudeDir: ${JSON.stringify(MARK_DIR)} }), Settings.get('claudeDir'))`);
  check(dirSet === MARK_DIR, 'boot 1: the marker setting is set through Settings', dirSet);
  await c.ev(`(localStorage.setItem('files.sort', ${JSON.stringify(MARK_SORT)}), 1)`);
  let m = await waitMirror((x) => x.keys && typeof x.keys.settings === 'string' && x.keys.settings.includes(MARK_DIR) && x.keys['files.sort'] === MARK_SORT, 12000);
  check(m && m.v === 1 && m.keys.settings.includes(MARK_DIR), 'boot 1: storage-mirror.json holds the changed settings', m && Object.keys(m.keys || {}));
  check(m && m.keys['files.sort'] === MARK_SORT, 'boot 1: ... and the bundled page\'s key');
  check(m && !('session' in m.keys), 'boot 1: ... but not the session (session.json keeps that)');
  check(!fs.existsSync(MIRROR + '.tmp'), 'boot 1: no half-written .tmp left behind');
  check(await q.quit(), 'boot 1: closing the window quit Quartz');
  check(fs.existsSync(LS_DIR), 'boot 1: the profile has a Local Storage folder to wipe');

  // ---- wipe, boot 2 ---------------------------------------------------------------------------
  wipe('settings gone');
  q = await launch({ cdp: CDP });
  c = q.chrome;
  await c.waitFor('!!(window.Settings && window.api && window.api.lsMirror)', 15000);
  const r = await c.ev('window.api.lsMirror.restored()');
  check(r && r.reason === 'missing' && Array.isArray(r.restored) && r.restored.includes('settings') && r.restored.includes('files.sort'), 'boot 2: the preload found the store wiped and put the copy back', r);
  check(await c.ev("Settings.get('claudeDir')") === MARK_DIR, 'boot 2: the setting is the user\'s, not the default');
  check(await c.ev("localStorage.getItem('files.sort')") === MARK_SORT, 'boot 2: the bundled page\'s key is back too');
  const t2 = await waitToast(/storage was reset; your settings were restored from the backup copy/, 10000);
  check(/storage was reset; your settings were restored from the backup copy/.test(t2), 'boot 2: the toast says the settings were restored', t2);
  let log = '';
  for (let i = 0; i < 20 && !/restored \d+ saved keys? from storage-mirror\.json/.test(log); i++) { await sleep(200); try { log = fs.readFileSync(LOG, 'utf8'); } catch (e) { log = ''; } }
  const line = (log.split(/\r?\n/).find((l) => /restored \d+ saved keys? from storage-mirror\.json/.test(l)) || '');
  check(!!line, 'boot 2: quartz.log has the one line', line || log.slice(-400));
  check(await q.quit(), 'boot 2: closing the window quit Quartz');

  // ---- wipe both, boot 3 ----------------------------------------------------------------------
  wipe('settings and copy gone');
  try { fs.rmSync(MIRROR, { force: true }); } catch (e) { say('could not delete the copy: ' + e.message); }
  check(!fs.existsSync(MIRROR), 'wipe: the copy is gone too');
  q = await launch({ cdp: CDP });
  c = q.chrome;
  await c.waitFor('!!(window.Settings && window.api && window.api.lsMirror)', 15000);
  const r3 = await c.ev('window.api.lsMirror.restored()');
  check(r3 && r3.reason === 'no-copy' && r3.usedBefore === true, 'boot 3: no copy on a used profile is reported', r3);
  check(await c.ev("Settings.get('claudeDir')") !== MARK_DIR, 'boot 3: the setting is back to its default');
  const t3 = await waitToast(/no backup copy of your settings/, 10000);
  check(/no backup copy of your settings/.test(t3), 'boot 3: the toast says it is on default settings', t3);
  const m3 = await waitMirror((x) => x.keys && typeof x.keys.settings === 'string', 12000);
  check(!!m3, 'boot 3: a fresh copy is written again', m3 && Object.keys(m3.keys || {}));
  check(await q.quit(), 'boot 3: closing the window quit Quartz');
});
