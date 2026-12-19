'use strict';
// lsmirror-harness.js - the settings backup copy (lsmirror.js + lsmirror-main.js), pure node.
//   node lsmirror-harness.js
// The case that matters: Chromium deletes the chrome's whole localStorage (repeated failed
// commits, e.g. a full disk), and the next start must come back with the user's settings, not
// defaults. Main's half runs for real against a temp folder with a fake ipcMain; the chrome's
// half runs against fake Storage objects.
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('./lsmirror');
const LM = require('./lsmirror-main');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name); } else { fail++; console.log('FAIL ' + name + (detail === undefined ? '' : '  ' + JSON.stringify(detail))); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(20); } return !!fn(); }

/** A Storage-like object (getItem / setItem / removeItem / clear). */
function makeStorage(init, proto) {
  const s = Object.create(proto || StorageProto);
  s._m = new Map(Object.entries(init || {}));
  return s;
}
function StorageCtor() {}
const StorageProto = StorageCtor.prototype;
StorageProto.getItem = function (k) { return this._m.has(k) ? this._m.get(k) : null; };
StorageProto.setItem = function (k, v) { if (this._throw) throw new Error('QuotaExceededError'); this._m.set(String(k), String(v)); };
StorageProto.removeItem = function (k) { this._m.delete(k); };
StorageProto.clear = function () { this._m.clear(); };

/** A fake ipcMain: handlers by channel, and a call() that plays the renderer. */
function fakeIpc() {
  const h = {};
  return {
    on(ch, fn) { h[ch] = fn; },
    call(ch, payload, chrome = true) {
      const event = { sender: chrome ? 'chrome' : 'guest', returnValue: undefined };
      h[ch](event, payload);
      return event.returnValue;
    },
    has(ch) { return typeof h[ch] === 'function'; },
  };
}

const SETTINGS = JSON.stringify({ apps: { pins: ['a', 'b'] }, homeLayout: { cards: ['music'] }, searchEngine: 'ddg' });
const FULL = { settings: SETTINGS, theme: 'dark', themeMode: 'dark', history: '[{"url":"https://example.com"}]', shortcuts: '{"x":1}' };

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsmirror-'));
  try {
    // ---- the key list
    ok('list: settings, theme, history and shortcuts are kept', ['settings', 'theme', 'themeMode', 'history', 'shortcuts', 'sitestyles', 'userstyle'].every((k) => L.KEYS.includes(k)));
    ok('list: session and claudeRecent are not (session.json; cleared each boot)', !L.KEYS.includes('session') && !L.KEYS.includes('claudeRecent'));
    {
      // Every literal key the chrome or a bundled page reads from localStorage is either kept or
      // named as not kept: a new key does not silently go without a copy.
      const known = new Set([...L.KEYS, ...L.NOT_MIRRORED]);
      const unknown = new Set();
      const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.js') && !/harness|e2e|smoketest/.test(f)).map((f) => path.join(__dirname, f));
      try { for (const f of fs.readdirSync(path.join(__dirname, 'watch'))) if (f.endsWith('.js')) files.push(path.join(__dirname, 'watch', f)); } catch (e) { /* no folder */ }
      for (const f of files) {
        const src = fs.readFileSync(f, 'utf8');
        const re = /localStorage\.(?:getItem|setItem|removeItem)\(\s*(['"])([^'"]+)\1/g;
        let m;
        while ((m = re.exec(src))) if (!known.has(m[2])) unknown.add(path.basename(f) + ':' + m[2]);
      }
      ok('list: every literal localStorage key in the chrome is kept or named as not kept', unknown.size === 0, [...unknown]);
      // And every listed key still exists somewhere (a renamed key would be copied for nothing).
      const all = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
      const stale = L.KEYS.filter((k) => !all.includes("'" + k + "'") && !all.includes('"' + k + '"'));
      ok('list: every kept key is still used by some script', stale.length === 0, stale);
    }

    // ---- snapshot / checkSnapshot
    {
      const s = makeStorage(Object.assign({ session: '{"tabs":[]}', claudeRecent: '[]', 'some-site-key': 'x' }, FULL));
      const snap = L.snapshot(s);
      ok('snapshot: the listed keys only', Object.keys(snap).sort().join() === Object.keys(FULL).sort().join(), Object.keys(snap));
      const throwing = { getItem() { throw new Error('denied'); } };
      ok('snapshot: a storage that throws gives an empty snapshot, no throw', Object.keys(L.snapshot(throwing)).length === 0);
    }
    {
      let c = L.checkSnapshot(Object.assign({ evil: 'x', zoom: 5 }, FULL), null);
      ok('check: first copy is written', c.write && c.reason === 'changed');
      ok('check: unlisted keys and non-strings are left out', !('evil' in c.keys) && !('zoom' in c.keys));
      c = L.checkSnapshot(Object.assign({}, FULL), Object.assign({}, FULL));
      ok('check: unchanged is skipped', !c.write && c.reason === 'unchanged');
      c = L.checkSnapshot(Object.assign({}, FULL, { theme: 'light' }), Object.assign({}, FULL));
      ok('check: one changed value is written', c.write);
      c = L.checkSnapshot({ theme: 'light' }, Object.assign({}, FULL));
      ok('check: a store wiped under a running window does not overwrite the copy', !c.write && c.reason === 'no-settings');
      c = L.checkSnapshot({ theme: 'light' }, null);
      ok('check: nothing worth keeping yet (no settings, no copy) writes nothing', !c.write);
      c = L.checkSnapshot(Object.assign({}, FULL, { history: 'x'.repeat(L.MAX_KEY_CHARS + 1) }), null);
      ok('check: an oversize key is dropped and named, the rest kept', c.write && c.dropped.join() === 'history' && c.keys.settings === SETTINGS);
      c = L.checkSnapshot('nope', null);
      ok('check: not an object is refused', !c.write && c.reason === 'not-an-object');
      c = L.checkSnapshot([1, 2], null);
      ok('check: an array is refused', !c.write);
    }

    // ---- serialize / parse
    {
      const p = L.parse(L.serialize(FULL, Date.UTC(2026, 0, 2, 3, 4, 5)));
      ok('parse: round trip', p && p.keys.settings === SETTINGS && p.savedAt === '2026-01-02T03:04:05.000Z');
      ok('parse: junk is null', L.parse('{not json') === null && L.parse('null') === null && L.parse('{"v":2,"keys":{}}') === null);
      const q = L.parse(JSON.stringify({ v: 1, keys: { settings: 'a', session: 'b', theme: 7 } }));
      ok('parse: only listed string keys come back', q && q.keys.settings === 'a' && !('session' in q.keys) && !('theme' in q.keys));
    }

    // ---- needsRestore / restoreInto
    {
      ok('needs: settings present -> no', L.needsRestore(makeStorage({ settings: SETTINGS })).restore === false);
      ok('needs: settings missing -> yes', L.needsRestore(makeStorage({})).reason === 'missing');
      ok('needs: settings empty -> yes', L.needsRestore(makeStorage({ settings: '' })).reason === 'empty' && L.needsRestore(makeStorage({ settings: '{}' })).restore);
      const copy = { savedAt: '2026-01-02T03:04:05.000Z', keys: Object.assign({}, FULL) };

      let asked = 0;
      let s = makeStorage({ settings: '{"apps":{"pins":[]}}', theme: 'light' });
      let r = L.restoreInto(s, () => { asked++; return copy; });
      ok('restore: a normal start never reads the copy', asked === 0 && r.restored.length === 0 && r.reason === 'present');
      ok('restore: a normal start changes nothing', s.getItem('theme') === 'light');

      s = makeStorage({});
      r = L.restoreInto(s, () => copy);
      ok('restore: a wiped store gets every key back', r.restored.length === Object.keys(FULL).length && s.getItem('settings') === SETTINGS && s.getItem('history') === FULL.history, r);
      ok('restore: says when the copy was saved', r.savedAt === copy.savedAt);

      s = makeStorage({ theme: 'light', settings: '' });
      r = L.restoreInto(s, () => copy);
      ok('restore: a key the store already has is left alone; an empty settings is replaced', s.getItem('theme') === 'light' && s.getItem('settings') === SETTINGS && !r.restored.includes('theme'));

      s = makeStorage({});
      r = L.restoreInto(s, () => null);
      ok('restore: no copy -> no-copy, nothing written', r.reason === 'no-copy' && s.getItem('settings') === null);
      r = L.restoreInto(makeStorage({}), () => ({ savedAt: '', keys: { theme: 'dark' } }));
      ok('restore: a copy without settings is not used', r.reason === 'no-copy');
      r = L.restoreInto(makeStorage({}), () => { throw new Error('ipc gone'); });
      ok('restore: a read that throws is no-copy, not a throw', r.reason === 'no-copy');

      s = makeStorage({});
      s._throw = true;
      r = L.restoreInto(s, () => copy);
      ok('restore: a store that refuses writes reports the keys it could not put back', r.failed.length === Object.keys(FULL).length && r.restored.length === 0);
    }

    // ---- main's half, for real against a temp folder
    {
      const logs = [];
      const ipc = fakeIpc();
      const m = LM.install({ ipcMain: ipc, isChromeSender: (e) => e.sender === 'chrome', userData: dir, logLine: (l) => logs.push(l) });
      const file = path.join(dir, LM.FILE_NAME);
      ok('main: registers write, read and restored', ipc.has('lsmirror:write') && ipc.has('lsmirror:read') && ipc.has('lsmirror:restored'));

      let ans = ipc.call('lsmirror:read');
      ok('main: no copy yet, new profile -> { copy: null, usedBefore: false }', ans && ans.copy === null && ans.usedBefore === false, ans);

      ipc.call('lsmirror:write', Object.assign({}, FULL), false);
      await sleep(80);
      ok('main: a guest cannot write the copy', !fs.existsSync(file));

      ipc.call('lsmirror:write', Object.assign({}, FULL));
      ok('main: the chrome writes it (atomically: no .tmp left)', await until(() => fs.existsSync(file) && !fs.existsSync(file + '.tmp'), 2000));
      const onDisk = L.parse(fs.readFileSync(file, 'utf8'));
      ok('main: the copy holds the keys', onDisk && onDisk.keys.settings === SETTINGS && onDisk.keys.history === FULL.history);

      const before = m.state().writes;
      ipc.call('lsmirror:write', Object.assign({}, FULL));
      ok('main: an unchanged snapshot is not written again', m.state().writes === before && m.state().skipped >= 1, m.state());

      ipc.call('lsmirror:write', { theme: 'light' });
      ipc.call('lsmirror:write', { theme: 'dark' });
      await sleep(80);
      ok('main: a wiped store under a running window keeps the copy', L.parse(fs.readFileSync(file, 'utf8')).keys.settings === SETTINGS);
      ok('main: ... and says so once', logs.filter((l) => /lost its settings while Quartz was running/.test(l)).length === 1, logs);

      ans = ipc.call('lsmirror:read', undefined, false);
      ok('main: a guest reads nothing', ans && ans.copy === null);
      fs.writeFileSync(path.join(dir, 'session.json'), '{}');
      ans = ipc.call('lsmirror:read');
      ok('main: the chrome reads the copy back, and a used profile says so', ans && ans.copy && ans.copy.keys.settings === SETTINGS && ans.usedBefore === true);

      // The whole start-up path: the store is wiped, the preload's rule puts the copy back.
      const wiped = makeStorage({});
      const r = L.restoreInto(wiped, () => ipc.call('lsmirror:read').copy);
      ok('start: a wiped store comes back with the settings', wiped.getItem('settings') === SETTINGS && wiped.getItem('shortcuts') === FULL.shortcuts && r.restored.length === Object.keys(FULL).length);
      ipc.call('lsmirror:restored', r);
      const line = logs.find((l) => /restored \d+ saved keys? from storage-mirror\.json/.test(l));
      ok('start: one plain line in the log', !!line && /saved 2\d\d\d-\d\d-\d\d \d\d:\d\d:\d\d UTC/.test(line), logs);
      ipc.call('lsmirror:restored', { restored: [], failed: [], savedAt: '', reason: 'no-copy' });
      ok('start: a used profile with no copy says it starts on defaults', logs.some((l) => /no backup copy yet; Quartz starts on default settings/.test(l)));

      ipc.call('lsmirror:write', Object.assign({}, FULL, { theme: 'light' }));
      ok('main: flushSync on quit writes what is pending', m.flushSync() === true && await until(() => L.parse(fs.readFileSync(file, 'utf8')).keys.theme === 'light', 2000));
    }
    {
      // A disk that refuses every write: no throw, the copy on disk untouched, one line.
      const logs = [];
      const ipc = fakeIpc();
      const sub = path.join(dir, 'full');
      fs.mkdirSync(sub);
      const good = L.serialize(FULL);
      fs.writeFileSync(path.join(sub, LM.FILE_NAME), good);
      const fullDisk = {
        readFileSync: fs.readFileSync, existsSync: fs.existsSync,
        writeFileSync() { const e = new Error('no space'); e.code = 'ENOSPC'; throw e; },
        renameSync() { const e = new Error('no space'); e.code = 'ENOSPC'; throw e; },
        promises: { writeFile: async () => { const e = new Error('no space'); e.code = 'ENOSPC'; throw e; }, rename: async () => {} },
      };
      const timers = [];
      const m = LM.install({
        ipcMain: ipc, isChromeSender: () => true, userData: sub, fs: fullDisk, logLine: (l) => logs.push(l),
        setTimeout: (fn, ms) => { timers.push(fn); return { unref() {} }; }, pauseSync: () => {},
      });
      let threw = false;
      try { ipc.call('lsmirror:write', Object.assign({}, FULL, { theme: 'light' })); } catch (e) { threw = true; }
      await sleep(50);
      ok('full disk: the write does not throw', !threw);
      for (const fn of timers.splice(0)) { try { fn(); } catch (e) { /* retry pump */ } }
      await sleep(50);
      ok('full disk: says once that the copy could not be saved, with the reason', logs.filter((l) => /could not be saved: ENOSPC/.test(l)).length === 1, logs);
      ok('full disk: the previous copy is untouched', fs.readFileSync(path.join(sub, LM.FILE_NAME), 'utf8') === good);
      ok('full disk: flushSync gives up without throwing', m.flushSync() === false);
    }

    // ---- the chrome's hook (install) with a fake window and fake timers
    {
      const sent = [];
      const timers = new Map();
      let nextId = 1;
      function WinStorage() {}
      WinStorage.prototype.getItem = StorageProto.getItem;
      WinStorage.prototype.setItem = StorageProto.setItem;
      WinStorage.prototype.removeItem = StorageProto.removeItem;
      WinStorage.prototype.clear = StorageProto.clear;
      const local = makeStorage(Object.assign({}, FULL), WinStorage.prototype);
      const sessionS = makeStorage({}, WinStorage.prototype);
      const listeners = {};
      const win = {
        Storage: WinStorage, localStorage: local,
        setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; },
        clearTimeout: (id) => { timers.delete(id); },
        addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
      };
      const runTimers = () => { const all = [...timers.values()]; timers.clear(); for (const t of all) t.fn(); };
      const h = L.install(win, (keys) => sent.push(keys));
      ok('hook: installs', !!h);
      runTimers(); // the first snapshot after load
      ok('hook: one snapshot after load', sent.length === 1 && sent[0].settings === SETTINGS);
      local.setItem('theme', 'light');
      local.setItem('theme', 'dark');
      local.setItem('theme', 'light');
      ok('hook: a burst of writes is one pending send (debounced)', timers.size === 1 && [...timers.values()][0].ms === L.DEBOUNCE_MS);
      runTimers();
      ok('hook: ... sent with the newest value', sent.length === 2 && sent[1].theme === 'light');
      local.setItem('some-site-key', 'x');
      sessionS.setItem('theme', 'x');
      ok('hook: unlisted keys and other storages schedule nothing', timers.size === 0);
      ok('hook: the write itself still happened', local.getItem('some-site-key') === 'x' && sessionS.getItem('theme') === 'x');
      local.setItem('theme', 'light'); // same value as sent
      runTimers();
      ok('hook: an unchanged snapshot is not sent', sent.length === 2);
      local.removeItem('history');
      for (const fn of listeners.pagehide || []) fn();
      ok('hook: pagehide sends what is pending at once', sent.length === 3 && !('history' in sent[2]));
      for (const fn of listeners.storage || []) fn({ key: 'shortcuts' });
      ok('hook: a bundled page writing a listed key schedules a send', timers.size === 1);
      const before = WinStorage.prototype.setItem;
      L.install(win, () => {});
      ok('hook: a second install does not wrap twice', WinStorage.prototype.setItem === before);
      ok('hook: no window or no sender -> null', L.install(null, () => {}) === null && L.install(win, null) === null);
    }
  } catch (e) {
    ok('HARNESS ERROR ' + (e && e.stack || e), false);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`lsmirror-test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
