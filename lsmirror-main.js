'use strict';
/*
 * lsmirror-main.js - main's half of the settings copy (lsmirror.js says why).
 *
 *   install({ ipcMain, isChromeSender, userData, logLine }) -> { flushSync, state, file }
 *
 * IPC (chrome window only; anything else is ignored or answered with null):
 *   'lsmirror:write' (keys)   a snapshot of the chrome's listed localStorage keys. Checked
 *                             (lsmirror.checkSnapshot), skipped when nothing changed, and
 *                             written to <userData>/storage-mirror.json by sessionfile.js
 *                             (write a .tmp, then rename; a failed write keeps its snapshot
 *                             and tries again).
 *   'lsmirror:read'  (sync)   { copy: { savedAt, keys } | null, usedBefore }. The preload asks
 *                             only when the store came up without its settings. usedBefore
 *                             (session.json exists) tells a wiped profile from a new one.
 *   'lsmirror:restored' (r)   the preload put the copy back: one plain line in quartz.log.
 *
 * Nothing here throws at the app: a copy that cannot be written is logged once (and again
 * when it recovers), and the app carries on exactly as it did without a copy.
 */
const path = require('path');
const nodeFs = require('fs');
const core = require('./lsmirror');
const sessionfile = require('./sessionfile');

const FILE_NAME = 'storage-mirror.json';

function install(opts) {
  const fs = opts.fs || nodeFs;
  const ipcMain = opts.ipcMain;
  const isChromeSender = opts.isChromeSender || (() => false);
  const logLine = typeof opts.logLine === 'function' ? opts.logLine : () => {};
  const file = path.join(opts.userData, FILE_NAME);
  const writer = sessionfile.create({ target: () => file, fs, setTimeout: opts.setTimeout, pauseSync: opts.pauseSync });

  let onDisk;            // keys of the copy last read or written; undefined = not read yet
  let failingSaid = false;
  let refusedSaid = false;
  let droppedSaid = {};
  let writes = 0;
  let skipped = 0;

  function log(line) { try { logLine(line); } catch (e) { /* the log is not the app */ } }

  function readCopy() {
    try {
      const parsed = core.parse(fs.readFileSync(file, 'utf8'));
      return parsed;
    } catch (e) {
      return null; // no copy yet, or unreadable
    }
  }

  /** A profile that has run before has a session.json; a brand-new one has nothing to lose. */
  function usedBefore() {
    try { return fs.existsSync(path.join(opts.userData, 'session.json')); } catch (e) { return false; }
  }

  function prevKeys() {
    if (onDisk === undefined) { const c = readCopy(); onDisk = c ? c.keys : null; }
    return onDisk;
  }

  /** Says once when the copy stops reaching disk, and once when it does again. */
  function watchWrites() {
    const st = writer.state();
    if (st.failures > 0 && !failingSaid) {
      failingSaid = true;
      log('The settings backup copy (' + FILE_NAME + ') could not be saved: ' + st.lastError + '. Retrying; the settings themselves are unaffected.');
    } else if (st.failures === 0 && failingSaid && !st.pending) {
      failingSaid = false;
      log('The settings backup copy (' + FILE_NAME + ') is being saved again.');
    }
  }

  function accept(keys) {
    const check = core.checkSnapshot(keys, prevKeys());
    for (const k of check.dropped) {
      if (droppedSaid[k]) continue;
      droppedSaid[k] = true;
      log('The settings backup copy leaves out "' + k + '": it is larger than the copy keeps (' + Math.round(core.MAX_KEY_CHARS / 1048576) + ' MB a key).');
    }
    if (!check.write) {
      if (check.reason === 'no-settings' && onDisk && !refusedSaid) {
        refusedSaid = true;
        log('Local storage lost its settings while Quartz was running; the settings backup copy was kept as it was and will be put back at the next start.');
      }
      if (check.reason === 'unchanged') skipped++;
      return false;
    }
    onDisk = check.keys;
    writes++;
    writer.write(core.serialize(check.keys));
    // The write is async; look at its outcome a moment later without holding anything up.
    const t = (opts.setTimeout || setTimeout)(watchWrites, 3000);
    if (t && typeof t.unref === 'function') t.unref();
    return true;
  }

  if (ipcMain) {
    ipcMain.on('lsmirror:write', (event, keys) => {
      try { if (isChromeSender(event)) accept(keys); } catch (e) { /* never take down an IPC handler */ }
    });
    ipcMain.on('lsmirror:read', (event) => {
      let out = { copy: null, usedBefore: false };
      try { if (isChromeSender(event)) out = { copy: readCopy(), usedBefore: usedBefore() }; } catch (e) { /* answered below */ }
      event.returnValue = out;
    });
    ipcMain.on('lsmirror:restored', (event, r) => {
      try {
        if (!isChromeSender(event) || !r || typeof r !== 'object') return;
        const n = Array.isArray(r.restored) ? r.restored.length : 0;
        const failed = Array.isArray(r.failed) ? r.failed.filter((k) => core.isKey(k)) : [];
        const when = typeof r.savedAt === 'string' && r.savedAt ? ' (saved ' + r.savedAt.slice(0, 19).replace('T', ' ') + ' UTC)' : '';
        if (r.reason === 'no-copy' && usedBefore()) {
          log('Local storage came back without its settings and there is no backup copy yet; Quartz starts on default settings.');
        } else if (n > 0) {
          log('Local storage came back without its settings (' + (r.reason === 'empty' ? 'empty' : 'missing') + '); restored ' + n + ' saved key' + (n === 1 ? '' : 's') + ' from ' + FILE_NAME + when + '.' +
            (failed.length ? ' Could not put back: ' + failed.join(', ') + '.' : ''));
        }
      } catch (e) { /* the log is not the app */ }
    });
  }

  return {
    file,
    accept,
    readCopy,
    flushSync() { try { return writer.flushSync(); } catch (e) { return false; } },
    state() { return Object.assign({ writes, skipped }, writer.state()); },
  };
}

module.exports = { install, FILE_NAME };
