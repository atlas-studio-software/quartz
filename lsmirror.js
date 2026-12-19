'use strict';
/*
 * lsmirror.js - a durable copy of the chrome's own localStorage keys, and the
 * rule that puts them back after Chromium wipes its storage.
 *
 * WHY. Every setting the chrome keeps (localStorage['settings']: the Home
 * layout, the Apps tray, saved chips, idle music, the Claude switches, ...),
 * plus the theme, the key bindings, site styles, the address-bar history and a
 * few more live in ONE LevelDB under <userData>/Local Storage. Chromium's
 * LocalStorageImpl counts failed commits (a full disk makes every commit fail)
 * and, past a small threshold, DELETES that database and starts an empty one
 * (DeleteAndRecreateDatabase, reason kCommitErrorThresholdExceeded). Nothing is
 * kept and nothing is said: the next start simply runs on defaults. A full disk
 * did exactly that to a real profile.
 *
 * So the chrome sends a copy of the keys below to main (debounced, only when a
 * value changed), main writes it atomically to <userData>/storage-mirror.json
 * (lsmirror-main.js), and at the next start the preload, which runs before any
 * page script, puts the copy back when the store came up without its settings.
 *
 * One file, two homes, like brightcheck.js: required by main and the preload
 * (module.exports), and loaded by index.html as a plain script (window.LsMirror)
 * whose install() hooks the chrome's writes.
 *
 * NOT MIRRORED: 'session' (session.json is its own durable copy), 'claudeRecent'
 * (cleared on every boot), and every website's keys (only the chrome's own
 * file:// keys are read here, and only the ones listed).
 */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory();
  if (node) { module.exports = api; return; }
  root.LsMirror = api;
  /* The chrome window (index.html) has the bridge; start the copy there. */
  if (root.api && root.api.lsMirror && typeof root.api.lsMirror.write === 'function') api.install(root, root.api.lsMirror.write);
})(typeof window !== 'undefined' ? window : this, function () {
  /* The chrome's own keys worth keeping. A key added to the chrome later is
     not mirrored until it is listed here; lsmirror-harness.js names any
     localStorage key constant it finds in the chrome's scripts that is in
     neither this list nor NOT_MIRRORED. */
  var KEYS = [
    'settings',                    // settings.js: the whole Settings object
    'palette',                     // settings.js mirror for theme-boot.js
    'theme', 'themeMode',          // app.js / theme-boot.js
    'shortcuts',                   // shortcuts.js: the user's key bindings
    'userstyle',                   // userstyle.js
    'sitestyles',                  // sitestyles.js
    'history',                     // history.js: the address bar's history (the "visited" chips)
    'zoom',                        // app.js: per-site zoom
    'sidepane.width',              // app.js
    'workspacePresetsSeeded', 'workspacePresetsSeededKeys', // app.js
    'reader',                      // reader-page.js
    'files.sort', 'files.last',    // files.js / history.js
    'notes-pane.strip-full',       // notes-pane.js
    'quartz.home.clockInk',        // newtab.js
    'newtab.procs.sort', 'newtab.procs.open', 'procsExpandedKeys', // newtab.js
    'lumen.playbar', 'lumen.tilePreview.muted', 'lumen.tilePreview.cc', 'lumen.recentSearches',
    'phoneDecoder'                 // phone-page.js
  ];
  var NOT_MIRRORED = ['session', 'claudeRecent'];

  var FORMAT = 1;
  var MAX_KEY_CHARS = 2 * 1024 * 1024;   // one key; the history list is the big one
  var MAX_TOTAL_CHARS = 8 * 1024 * 1024; // the whole copy
  var DEBOUNCE_MS = 2000;
  var FIRST_SNAPSHOT_MS = 4000;          // after load: a profile with no copy gets one

  var KEY_SET = {};
  for (var i = 0; i < KEYS.length; i++) KEY_SET[KEYS[i]] = true;

  function isKey(k) { return typeof k === 'string' && KEY_SET[k] === true; }

  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  /** The listed keys present in `storage` (anything with getItem). Never throws. */
  function snapshot(storage) {
    var keys = {};
    for (var i = 0; i < KEYS.length; i++) {
      var v = null;
      try { v = storage.getItem(KEYS[i]); } catch (e) { v = null; }
      if (typeof v === 'string') keys[KEYS[i]] = v;
    }
    return keys;
  }

  /**
   * Main's check on what the chrome sent, against the copy on disk.
   *   keys: the snapshot; prev: the keys of the copy on disk (or null).
   * Returns { write, keys, dropped: [names], reason }:
   *   - only listed keys with string values pass; an oversize key is dropped
   *     (and named, so the caller can say so);
   *   - unchanged from prev -> write false ('unchanged');
   *   - prev has settings and this one has none -> write false: a store that
   *     was just wiped under a running window must not overwrite the copy
   *     that is the only thing left ('no-settings').
   */
  function checkSnapshot(keys, prev) {
    var out = {};
    var dropped = [];
    var total = 0;
    if (!keys || typeof keys !== 'object' || Array.isArray(keys)) {
      return { write: false, keys: out, dropped: dropped, reason: 'not-an-object' };
    }
    for (var i = 0; i < KEYS.length; i++) {
      var k = KEYS[i];
      if (!own(keys, k) || typeof keys[k] !== 'string') continue;
      if (keys[k].length > MAX_KEY_CHARS || total + keys[k].length > MAX_TOTAL_CHARS) { dropped.push(k); continue; }
      out[k] = keys[k];
      total += keys[k].length;
    }
    var p = prev && typeof prev === 'object' ? prev : null;
    if (p && typeof p.settings === 'string' && !own(out, 'settings')) {
      return { write: false, keys: out, dropped: dropped, reason: 'no-settings' };
    }
    if (!own(out, 'settings') && !p) {
      /* Nothing to keep yet: a first start before settings.js wrote anything. */
      return { write: false, keys: out, dropped: dropped, reason: 'no-settings' };
    }
    if (p && sameKeys(p, out)) return { write: false, keys: out, dropped: dropped, reason: 'unchanged' };
    return { write: true, keys: out, dropped: dropped, reason: 'changed' };
  }

  function sameKeys(a, b) {
    var ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (var i = 0; i < ka.length; i++) if (!own(b, ka[i]) || a[ka[i]] !== b[ka[i]]) return false;
    return true;
  }

  /** The copy file's text for `keys`. */
  function serialize(keys, now) {
    return JSON.stringify({ v: FORMAT, savedAt: new Date(now == null ? Date.now() : now).toISOString(), keys: keys });
  }

  /** The copy file's text -> { savedAt, keys } or null when unusable. Never throws. */
  function parse(text) {
    var o;
    try { o = JSON.parse(text); } catch (e) { return null; }
    if (!o || typeof o !== 'object' || o.v !== FORMAT || !o.keys || typeof o.keys !== 'object' || Array.isArray(o.keys)) return null;
    var keys = {};
    for (var k in o.keys) if (own(o.keys, k) && isKey(k) && typeof o.keys[k] === 'string') keys[k] = o.keys[k];
    return { savedAt: typeof o.savedAt === 'string' ? o.savedAt : '', keys: keys };
  }

  /**
   * Whether this start needs the copy back. The store counts as wiped when it
   * has no 'settings' at all: every Quartz writes that key on its first load
   * (the background migration), and "Reset all" writes it too, so a missing
   * key is never the user's own choice. Returns { restore, reason }.
   */
  function needsRestore(storage) {
    var v;
    try { v = storage.getItem('settings'); } catch (e) { return { restore: false, reason: 'storage-blocked' }; }
    if (typeof v === 'string' && v !== '' && v !== '{}') return { restore: false, reason: 'present' };
    return { restore: true, reason: v == null ? 'missing' : 'empty' };
  }

  /**
   * Puts the copy back into `storage` when needsRestore says so. readCopy()
   * returns the parsed copy ({ savedAt, keys }) or null; it is only called
   * when the store looks wiped, so a normal start costs one getItem.
   * A key the store already holds is left alone, except an empty settings.
   * Returns { restored: [names], savedAt, reason, failed: [names] }.
   */
  function restoreInto(storage, readCopy) {
    var need = needsRestore(storage);
    if (!need.restore) return { restored: [], savedAt: '', reason: need.reason, failed: [] };
    var copy = null;
    try { copy = readCopy(); } catch (e) { copy = null; }
    if (!copy || !copy.keys || typeof copy.keys.settings !== 'string') {
      return { restored: [], savedAt: '', reason: 'no-copy', failed: [] };
    }
    var restored = [], failed = [];
    for (var i = 0; i < KEYS.length; i++) {
      var k = KEYS[i];
      if (!own(copy.keys, k)) continue;
      var cur = null;
      try { cur = storage.getItem(k); } catch (e) { cur = null; }
      if (cur !== null && k !== 'settings') continue;
      try { storage.setItem(k, copy.keys[k]); restored.push(k); } catch (e) { failed.push(k); }
    }
    return { restored: restored, savedAt: copy.savedAt || '', reason: need.reason, failed: failed };
  }

  /**
   * Browser side: hook the chrome's localStorage writes and send a snapshot
   * after DEBOUNCE_MS of quiet (and once FIRST_SNAPSHOT_MS after load, and on
   * pagehide). send(keys) is window.api.lsMirror.write. Only the chrome window
   * calls this; it returns a handle for tests.
   */
  function install(win, send) {
    if (!win || typeof send !== 'function') return null;
    var storage;
    try { storage = win.localStorage; } catch (e) { return null; }
    if (!storage) return null;
    var timer = 0;
    var lastSent = '';
    function flush() {
      if (timer) { win.clearTimeout(timer); timer = 0; }
      var keys = snapshot(storage);
      var text = JSON.stringify(keys);
      if (text === lastSent) return false;
      lastSent = text;
      try { send(keys); } catch (e) { /* main says why when it cannot keep the copy */ }
      return true;
    }
    function schedule() {
      if (timer) win.clearTimeout(timer);
      timer = win.setTimeout(flush, DEBOUNCE_MS);
    }
    var proto = win.Storage && win.Storage.prototype;
    if (proto && !proto.__lsMirrorHooked) {
      ['setItem', 'removeItem', 'clear'].forEach(function (name) {
        var orig = proto[name];
        if (typeof orig !== 'function') return;
        proto[name] = function (key) {
          var r = orig.apply(this, arguments);
          try { if (this === storage && (name === 'clear' || isKey(key))) schedule(); } catch (e) { /* never in the way of a write */ }
          return r;
        };
      });
      try { Object.defineProperty(proto, '__lsMirrorHooked', { value: true }); } catch (e) { /* only guards a double hook */ }
    }
    /* A bundled page (same file:// origin) writing a listed key. */
    try { win.addEventListener('storage', function (ev) { if (!ev || ev.key === null || isKey(ev.key)) schedule(); }); } catch (e) { /* no events */ }
    try { win.addEventListener('pagehide', function () { flush(); }); } catch (e) { /* no events */ }
    win.setTimeout(flush, FIRST_SNAPSHOT_MS);
    return { flush: flush, schedule: schedule };
  }

  return {
    KEYS: KEYS.slice(),
    NOT_MIRRORED: NOT_MIRRORED.slice(),
    FORMAT: FORMAT,
    MAX_KEY_CHARS: MAX_KEY_CHARS,
    MAX_TOTAL_CHARS: MAX_TOTAL_CHARS,
    DEBOUNCE_MS: DEBOUNCE_MS,
    isKey: isKey,
    snapshot: snapshot,
    checkSnapshot: checkSnapshot,
    serialize: serialize,
    parse: parse,
    needsRestore: needsRestore,
    restoreInto: restoreInto,
    install: install
  };
});
