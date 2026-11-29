// media-island-e2e.js - the Home's Now playing island in a real Quartz test instance, fed by an
// auto-pause host that is not Quartz (the way a running Mantle hosts on the user's machine).
// A stand-in host on the test port (QUARTZ_AUTOPAUSE_PORT; /ping says app "spotify-autopause") is up
// BEFORE Quartz starts, so Quartz's link finds it and becomes its client, and the chrome's media:now
// asks THAT host's /now. Nothing touches Windows' media sessions, Spotify or the real ports 8787-8790.
//   1. Quartz asks the host's /now while a Home is in front.
//   2. A titled track playing: the island shows its title and artist, playing.
//   3. A playing session with no title (source Spotify.exe): the island shows "Spotify", playing.
//   4. A host that takes 2.2 s to answer /now: the island still gets the track (the /now budget).
//   5. A host whose /now fails (HTTP 503): the island says it can't see what's playing, with a reason.
//      (Closing the stand-in instead would let Quartz win the election and host the test port itself.)
// One summary line: "media-island-e2e: N passed, M failed".
'use strict';
const http = require('http');
const { run, Cdp, sleep } = require('./tests/e2e-kit');
const CDP = 9661;

run('media-island-e2e', async ({ check, launch, say }) => {
  let now = { ok: true, source: '', title: '', artist: '', album: '', status: 'none', positionMs: 0, durationMs: 0, canNext: false, canPrev: false, art: null, artHash: '' };
  let delayMs = 0, nowHits = 0, broken = false;
  const watches = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const json = (j) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    const status = () => ({ ok: true, app: 'spotify-autopause', server: 'standin', version: '2', port: srv.address().port, spotifyFound: true, spotifyState: 'playing', heldByUs: false, holds: [] });
    if (u.pathname === '/ping' || u.pathname === '/status' || u.pathname === '/pause' || u.pathname === '/resume') return json(status());
    if (u.pathname === '/watch') { watches.push(res); return undefined; }   // a long poll: held open
    if (u.pathname === '/now' && broken) { res.writeHead(503); return void res.end('{}'); }
    if (u.pathname === '/now') { nowHits++; const body = now; return void setTimeout(() => json(body), delayMs); }
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  say('stand-in host on :' + port);

  const q = await launch({ cdp: CDP, env: { QUARTZ_AUTOPAUSE_PORT: String(port) } });
  const c = q.chrome;
  // the test window is never focused: tell the music/now-playing gate the user is here, then open a Home
  await c.ev('musicForced.focused = true, createTab(), 1');
  await c.waitFor('activeIsNewTab()', 15000);
  await c.ev('syncMediaPolling(), 1');
  let g = null;
  for (let i = 0; i < 100 && !g; i++) {
    const t = (await q.targets()).find((x) => /newtab\.html/.test(String(x.url)) && x.webSocketDebuggerUrl);
    if (t) g = await new Cdp(t.webSocketDebuggerUrl).open(); else await sleep(150);
  }
  check(!!g, 'the Home guest is up');
  if (!g) return;
  const media = () => g.ev('window.__media ? window.__media() : null');
  const until = async (pred, ms) => { const t0 = Date.now(); let m = null; while (Date.now() - t0 < ms) { m = await media().catch(() => null); if (m && pred(m)) return m; await sleep(200); } return m; };

  // 1 + 2: a titled track
  now = Object.assign({}, now, { source: 'Spotify.exe', title: 'Song A', artist: 'Band', status: 'playing', durationMs: 180000, positionMs: 1000, canNext: true, canPrev: true });
  let m = await until((x) => x.title === 'Song A', 12000);
  check(nowHits > 0, 'Quartz asks the other host\'s /now while a Home is in front', nowHits);
  check(m && m.state === 'playing' && m.title === 'Song A' && m.artist === 'Band', 'a titled track: the island shows it, playing', m);

  // 3: no title
  now = Object.assign({}, now, { title: '', artist: '' });
  m = await until((x) => x.title === 'Spotify', 8000);
  check(m && m.state === 'playing' && m.title === 'Spotify', 'a playing session with no title: the island shows Spotify, playing', m);

  // 4: a slow host
  delayMs = 2200;
  now = Object.assign({}, now, { title: 'Song B', artist: 'Band' });
  m = await until((x) => x.title === 'Song B', 15000);
  check(m && m.title === 'Song B', 'a host taking 2.2 s per /now: the island still gets the track', m);
  delayMs = 0;

  // 5: the host's /now fails
  broken = true;
  m = await until((x) => /see what.s playing/.test(x.title), 15000);
  check(m && m.state === 'none' && /see what.s playing/.test(m.title) && m.artist.length > 0, 'a failing host: the island says it can\'t see what\'s playing, with a reason', m);

  g.close();
  await q.quit();
  for (const w of watches) { try { w.destroy(); } catch (e) { /* gone */ } }
  srv.close();
});
