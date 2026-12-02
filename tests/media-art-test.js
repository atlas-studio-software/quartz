// tests/media-art-test.js - the chrome's /now reader (music.js mediaPush) and art that comes with no artHash.
// The Spotify auto-pause contract says a host MUST send a non-empty artHash with art; a reader SHOULD still
// cope when one does not. Before this fix, art with an empty artHash was dropped when nothing was held yet
// (the guest never got a picture) and re-sent on every poll once a hashed picture had been held.
// Pure node: music.js is required as is and driven the way app.js does (prev = { hash, artHash, art } of the
// last push). MEDIA_ROOT=<dir> runs the same checks on another copy (the fail-first run).
// One summary line: "media-art: N passed, M failed".
'use strict';
const path = require('path');

const ROOT = process.env.MEDIA_ROOT ? path.resolve(process.env.MEDIA_ROOT) : path.join(__dirname, '..');
const M = require(path.join(ROOT, 'music.js'));
let pass = 0, fail = 0;
function check(cond, name, got) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 300) : '')); }
}

// The /now shape a host sends (autopause-compat.js nowJson): base64 art, its mime, its hash.
const ART_A = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk';
const ART_B = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8';
const now = (art, artHash, title) => ({ ok: true, source: 'Spotify.exe', title: title || 'Song', artist: 'Band', album: 'LP',
  status: 'playing', positionMs: 1000, durationMs: 200000, canNext: true, canPrev: true, canPlayPause: true, held: false,
  art: art, artMime: art ? 'image/png' : '', artHash: artHash });
const keep = (r) => ({ hash: r.hash, artHash: r.artHash, art: r.art });   // app.js mediaSeen

// ---- 1. art with no hash, nothing held yet: the picture reaches the page ----
{
  const r = M.mediaPush(now(ART_A, ''), {}, false);
  check(r.payload.art === ART_A, 'unhashed art, nothing held: the art is pushed to the page', r.payload.art);
  check(r.art === ART_A, 'unhashed art, nothing held: the chrome holds it', r.art);
}

// ---- 2. the same unhashed art on the next poll: not new, not re-sent ----
{
  const first = M.mediaPush(now(ART_A, ''), {}, false);
  const second = M.mediaPush(now(ART_A, ''), keep(first), false);
  check(second.payload.art === null, 'the same unhashed art again: not re-sent', second.payload.art === null ? null : 'resent');
  check(second.art === ART_A, 'the same unhashed art again: still held', second.art === ART_A);
  check(second.changed === false, 'the same unhashed answer again: no change, no push', second.changed);
}

// ---- 3. a hashed picture held, then the host sends the same bytes with no hash: not new ----
{
  const hashed = M.mediaPush(now(ART_A, 'h1'), {}, false);
  const again = M.mediaPush(now(ART_A, ''), keep(hashed), false);
  check(again.payload.art === null, 'held hashed art, the same bytes arrive unhashed: not treated as new art', again.payload.art === null ? null : 'resent');
  const third = M.mediaPush(now(ART_A, ''), keep(again), false);
  check(third.payload.art === null, 'and on the poll after: still not re-sent', third.payload.art === null ? null : 'resent');
}

// ---- 4. unhashed art that really changed: new ----
{
  const first = M.mediaPush(now(ART_A, ''), {}, false);
  const next = M.mediaPush(now(ART_B, '', 'Next song'), keep(first), false);
  check(next.payload.art === ART_B && next.art === ART_B, 'unhashed art with new bytes: pushed and held', { sent: next.payload.art === ART_B, held: next.art === ART_B });
}

// ---- 5. a fresh guest gets the held picture even when unchanged ----
{
  const first = M.mediaPush(now(ART_A, ''), {}, false);
  const fresh = M.mediaPush(now(ART_A, ''), keep(first), true);
  check(fresh.payload.art === ART_A, 'a guest that just loaded gets the held unhashed art', fresh.payload.art === ART_A);
}

// ---- 6. the hashed path is as before ----
{
  const a = M.mediaPush(now(ART_A, 'h1'), {}, false);
  check(a.payload.art === ART_A && a.artHash === 'h1', 'hashed art, nothing held: pushed, hash kept', { art: a.payload.art === ART_A, h: a.artHash });
  // The host leaves art out when the reader already has that hash (art: null, same artHash).
  const b = M.mediaPush(now(null, 'h1'), keep(a), false);
  check(b.payload.art === null && b.art === ART_A && b.artHash === 'h1', 'same hash, art left out by the host: nothing sent, picture kept', { sent: b.payload.art, held: b.art === ART_A, h: b.artHash });
  const c = M.mediaPush(now(ART_B, 'h2'), keep(b), false);
  check(c.payload.art === ART_B && c.artHash === 'h2', 'a new hash with new art: pushed', { art: c.payload.art === ART_B, h: c.artHash });
  const d = M.mediaPush(now(ART_A, 'h2'), keep(c), false);
  check(d.payload.art === null, 'a hashed host is trusted: same hash means same picture', d.payload.art === null ? null : 'resent');
}

// ---- 7. no art at all: nothing sent, nothing invented ----
{
  const r = M.mediaPush(now(null, ''), {}, false);
  check(r.payload.art === null && r.art === '', 'no art and no hash: nothing sent, nothing held', { sent: r.payload.art, held: r.art });
}

console.log(`media-art: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
