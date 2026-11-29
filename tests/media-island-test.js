// tests/media-island-test.js - the Home's Now playing island never says "Nothing playing" while it
// cannot see, or while something plays.
// Pure node: music.js (the chrome's half: what a /now answer becomes) is required as is; newtab.js's
// Now playing section (from `const mediaModule` to the instrument strip) runs in a vm on stand-in elements.
//   1. A failed read ({ ok: false, reason }, main.js bridgeCall's own words or the host's) carries its
//      reason to the page, and a new reason is a change worth a push.
//   2. The island then says "Can't see what's playing" and gives the reason on its second line.
//   3. A playing (or paused) session with no title is still shown: its app's name is the first line,
//      the transport is on. Only a session that names neither a title nor an app is "Nothing playing".
//   4. Nothing that worked before changed: a titled session, a real "nothing", and the transport.
// CRLF-safe. One summary line: "media-island: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.MEDIA_ROOT ? path.resolve(process.env.MEDIA_ROOT) : path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(cond, name, got) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}

// ---- 1. music.js: the reason rides the payload ---------------------------------------------------------
const M = require(path.join(ROOT, 'music.js'));
{
  const down = M.mediaPush({ ok: false, reason: 'The Spotify bridge is not running' }, {}, false);
  check(down.payload.ok === false && down.payload.reason === 'The Spotify bridge is not running', 'a failed read carries its reason to the page', down.payload);
  const late = M.mediaPush({ ok: false, reason: 'The bridge did not answer in time' }, { hash: down.hash }, false);
  check(late.changed === true, 'a different reason is a change (the page is told)', late.changed);
  const bare = M.mediaPush({ ok: false }, {}, false);
  check(bare.payload.reason === 'no answer', 'a failure with no words still has some', bare.payload.reason);
  const fine = M.mediaPush({ ok: true, title: 'Song', status: 'playing' }, {}, false);
  check(fine.payload.reason === '' && fine.payload.title === 'Song', 'a good answer carries no reason');
}

// ---- the page's Now playing section on stand-in elements -------------------------------------------------
function page() {
  const src = fs.readFileSync(path.join(ROOT, 'newtab.js'), 'utf8').replace(/\r\n/g, '\n');
  const a = src.indexOf("const mediaModule = document.getElementById('mod-media');");
  const b = src.indexOf('/* The instrument strip');
  if (a < 0 || b < a) throw new Error('newtab.js: the Now playing section was not found');
  const body = src.slice(a, src.lastIndexOf('/* ----', b));
  const els = {};
  const el = (id) => els[id] || (els[id] = {
    id, textContent: '', hidden: true, disabled: false, attrs: {}, style: {},
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; }, addEventListener() {},
  });
  const ctx = {
    window: {}, document: { getElementById: el, hidden: false }, performance: { now: () => 1000 },
    setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {}, console, Image: function () {},
    homePieceVisible: () => true,
    setText(e, t) { if (e && e.textContent !== t) e.textContent = t; },
  };
  vm.createContext(ctx);
  vm.runInContext(body, ctx, { filename: 'newtab.js (Now playing)' });
  return { apply: (d) => ctx.window.__applyMedia(d), els };
}

// ---- 2. a failed read says so, and why ---------------------------------------------------------------
{
  const p = page();
  const m = p.apply(M.mediaPush({ ok: false, reason: 'The Spotify bridge is not running' }, {}, true).payload);
  check(m.state === 'none' && /see what.s playing/.test(m.title), 'cannot see: the island says it cannot see what is playing', { state: m.state, title: m.title });
  check(m.artist === 'The Spotify bridge is not running', 'cannot see: and gives the reason on its second line', m.artist);
  const t = p.apply(M.mediaPush({ ok: false, reason: 'The bridge did not answer in time' }, {}, true).payload);
  check(t.artist === 'The bridge did not answer in time', 'cannot see: a timeout says so too', t.artist);
}

// ---- 3. a playing session with no title --------------------------------------------------------------------
{
  const p = page();
  const m = p.apply({ ok: true, source: 'Spotify.exe', title: '', artist: '', status: 'playing', durationMs: 0 });
  check(m.state === 'playing' && m.title === 'Spotify', 'no title, Spotify.exe playing: shown as playing, the first line says Spotify', { state: m.state, title: m.title });
  check(m.controls.toggle === true, 'no title, playing: the transport is there (pause works)', m.controls);
  const store = p.apply({ ok: true, source: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify', title: '', status: 'paused' });
  check(store.state === 'paused' && store.title === 'Spotify', 'no title, the Store build paused: shown as paused, named Spotify', { state: store.state, title: store.title });
  const vlc = p.apply({ ok: true, source: 'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe', title: '', status: 'playing' });
  check(vlc.title === 'vlc', 'no title, a path AUMID: the exe\'s name', vlc.title);
  const anon = p.apply({ ok: true, source: '308046B0AF4A39CB', title: '', status: 'playing' });
  check(anon.state === 'none' && anon.title === 'Nothing playing', 'no title and no app a person would know (a hash id): still nothing', { state: anon.state, title: anon.title });
}

// ---- 4. what worked before is unchanged -------------------------------------------------------------------
{
  const p = page();
  const m = p.apply({ ok: true, source: 'Spotify.exe', title: 'Song', artist: 'Band', status: 'playing', durationMs: 200000, positionMs: 1000, canNext: true });
  check(m.state === 'playing' && m.title === 'Song' && m.artist === 'Band' && m.controls.next === true, 'a titled session: title, artist and transport as before', m);
  const none = p.apply({ ok: true, source: '', title: '', status: 'none' });
  check(none.state === 'none' && none.title === 'Nothing playing' && none.artist === '', 'a real nothing (the host answered, no session): "Nothing playing", no second line', { title: none.title, artist: none.artist });
  const stopped = p.apply({ ok: true, source: 'Spotify.exe', title: 'Song', status: 'stopped' });
  check(stopped.state === 'none' && stopped.title === 'Nothing playing', 'a stopped session is nothing, as before', stopped.title);
}

console.log('media-island: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
