'use strict';

/*
 * phonescan.js -- find Wireless debugging's new port by scanning the phone's
 * own address (main process; phone.js decides WHEN, this file decides HOW).
 *
 * Why: Wireless debugging restarts adbd on a new random port whenever the
 * phone changes network, and the `adb tcpip 5555` pin is lost with it. adb's
 * mDNS discovery is the first way to find the new port, but mDNS only works on
 * the same LAN; over Tailscale it always finds nothing. So phone.js falls back
 * to dialling the ports Wireless debugging can land on, at the ONE address the
 * user configured, and lets adb decide whether an open port is adbd.
 *
 * What this file guarantees:
 *   - scanScope(): only the user's own networks are ever scanned: Tailscale's
 *     CGNAT block (RFC 6598: first octet 100, second 64-127), the RFC 1918 LAN blocks, IPv4 link-local, and
 *     loopback (an emulator on this computer). Anything else is refused with a
 *     reason, never scanned.
 *   - probeReach(): a scan only runs when the phone is UP (its configured port
 *     answers "refused" or is open). A phone that answers nothing is off or
 *     offline, and scanning it would only burn minutes.
 *   - createScan(): bounded (a concurrency cap, a rate cap, one dial timeout,
 *     a cap on how many open ports are handed to adb), cancellable (cancel()
 *     destroys every socket in flight; the promise resolves once none is left),
 *     and it reports progress as it goes.
 *   - scanGate(): a scan that found nothing is not repeated on every retry.
 *
 * Nothing here runs adb; phone.js hands in accept(port), which does.
 */

const net = require('net');

/* THE RANGE. AOSP packages/modules/adb daemon/adb_wifi.cpp starts the
   Wireless debugging (TLS) server with `new TlsServer(0)` and TlsServer::Start
   binds network_inaddr_any_server(port_ = 0, ...), then reads the port back
   with socket_get_local_port: the kernel picks it. Linux picks a bind(0) port
   from net.ipv4.ip_local_port_range, 32768-60999 by default (the default
   since Linux 4.x; AOSP's init.rc does not change it), so that is the range.
   PARITY: the kernel's bind(0) picker (net/ipv4/inet_connection_sock.c,
   inet_csk_find_open_port) starts at a random offset with `offset |= 1U`,
   i.e. it "tries to allocate an odd port (and leave even ports for
   connect())", and only falls back to even ports when every odd one is taken.
   The range starts on an even number, so Wireless debugging's port is odd in
   practice (the port seen live on 2026-12-18 was 40321). The scan therefore
   dials every odd port first and the even ones after: the expected time to
   find it halves, and the even pass still covers an OEM kernel that differs. */
const SCAN_LOW = 32768;
const SCAN_HIGH = 60999;

/* THE SPEED, measured 2026-12-18 on Windows 11 against an Android 16 phone
   over Tailscale: a REFUSED port takes 2.3-4.5 s to come back as an error
   (Windows re-sends the SYN after each RST before giving up), while an OPEN
   port answers in one round trip (74 ms on a direct path; 130-570 ms through
   a DERP relay). So the scan does not wait for refusals: a port that has not
   accepted within SCAN_DIAL_MS is treated as closed. 1500 ms is ~2.6x the
   worst relay round trip seen. Closed ports each hold a socket for the full
   timeout, so SCAN_RATE x SCAN_DIAL_MS (900) sockets are in flight at most;
   SCAN_CONCURRENCY sits above that so SCAN_RATE is the one cap that binds.
   Measured full sweeps of the 28,232 ports (odd first): 300/s took 103 s at
   ~11% of one core; 600/s took 52 s at ~19% of one core, and both found the
   same open port (the odd pass alone is half that). 600/s means ~1,800 SYNs a
   second with Windows' retries, under 1 Mbit/s even through a relay. */
const SCAN_DIAL_MS = 1500;
const SCAN_CONCURRENCY = 1024;
const SCAN_RATE = 600;            // new dials per second, at most (in 100 ms windows)
/* Open ports handed to adb at most per scan. A phone has few listeners on its
   Tailscale address (Tailscale's own peer API is one); each costs an adb
   connect of up to 15 s. */
const SCAN_MAX_TRIES = 6;
/* A scan that found nothing is not repeated for this long, unless the user
   presses Connect/Retry or the phone drops off the network and comes back
   (scanGate). The retries in between only dial the configured port. */
const SCAN_BACKOFF_MS = 30 * 60 * 1000;
/* probeReach: one dial of the configured port. A refusal takes 2.3-4.5 s over
   a relay (measured), so this waits long enough to hear it, and dials twice
   before calling the phone silent (one SYN lost on a relay is not "off"). */
const REACH_DIAL_MS = 6000;
const REACH_TRIES = 2;

function parseIPv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(host || '').trim());
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.some((n) => n > 255) ? null : o;
}

/**
 * Is `host` an address on the user's own network? -> { ok, kind, reason }.
 * kind: 'tailscale' | 'lan' | 'link-local' | 'loopback' when ok.
 */
function scanScope(host) {
  const h = String(host || '').trim();
  if (!h) return { ok: false, kind: '', reason: 'there is no phone address to scan' };
  const o = parseIPv4(h);
  if (!o) {
    return {
      ok: false, kind: '',
      reason: h + ' is not an IPv4 address, and only a Tailscale (100.64-100.127.x.x) or home-network IP is ever scanned'
    };
  }
  if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return { ok: true, kind: 'tailscale', reason: '' };
  if (o[0] === 10) return { ok: true, kind: 'lan', reason: '' };
  if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return { ok: true, kind: 'lan', reason: '' };
  if (o[0] === 192 && o[1] === 168) return { ok: true, kind: 'lan', reason: '' };
  if (o[0] === 169 && o[1] === 254) return { ok: true, kind: 'link-local', reason: '' };
  if (o[0] === 127) return { ok: true, kind: 'loopback', reason: '' };
  return {
    ok: false, kind: '',
    reason: h + ' is not on your own network (Tailscale 100.64-100.127.x.x or a home LAN), so it is never scanned'
  };
}

/** Every port in [low, high] except `skip`: the odd ones first, then the even ones. */
function scanOrder(low, high, skip) {
  const lo = Number.isInteger(low) ? low : SCAN_LOW;
  const hi = Number.isInteger(high) ? high : SCAN_HIGH;
  const not = new Set((skip || []).map(Number));
  const out = [];
  for (let p = lo; p <= hi; p += 1) if (p % 2 === 1 && !not.has(p)) out.push(p);
  for (let p = lo; p <= hi; p += 1) if (p % 2 === 0 && !not.has(p)) out.push(p);
  return out;
}

/**
 * One TCP dial. -> { kind: 'open'|'refused'|'silent'|'error'|'cancelled', code, ms }.
 * `live` (a Set) holds the socket while it is in flight so a cancel can destroy it;
 * the promise always settles (on 'close' too), so nothing is left dangling.
 */
function dialPort(host, port, ms, live) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = new net.Socket();
    let done = false;
    const finish = (kind, code) => {
      if (done) return;
      done = true;
      if (live) live.delete(socket);
      try { socket.destroy(); } catch { /* already gone */ }
      resolve({ kind, code: code || '', ms: Date.now() - started });
    };
    if (live) live.add(socket);
    socket.setTimeout(ms, () => finish('silent', 'ETIMEDOUT'));
    socket.once('connect', () => finish('open'));
    socket.once('error', (err) => {
      const code = (err && err.code) || '';
      finish(code === 'ECONNREFUSED' ? 'refused' : 'error', code || String((err && err.message) || err));
    });
    socket.once('close', () => finish('cancelled'));
    try { socket.connect(port, host); } catch (err) { finish('error', (err && err.code) || String((err && err.message) || err)); }
  });
}

/**
 * Is the phone up at all? Dial its configured port: 'refused' or 'open' means
 * up (adbd moved, but the phone answers), 'silent'/'error' means off or
 * offline. -> { up, kind, reason }.
 */
async function probeReach(host, port, o) {
  const opt = o || {};
  const dial = opt.dial || ((p) => dialPort(host, p, opt.dialMs || REACH_DIAL_MS));
  const tries = opt.tries || REACH_TRIES;
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    last = await dial(port);
    if (last.kind === 'refused') return { up: true, kind: 'refused', reason: host + ':' + port + ' refused the connection' };
    if (last.kind === 'open') return { up: true, kind: 'open', reason: host + ':' + port + ' accepted a TCP connection' };
  }
  const why = last && last.kind === 'silent'
    ? 'no answer within ' + Math.round((opt.dialMs || REACH_DIAL_MS) / 1000) + ' s, ' + tries + ' tries'
    : ((last && last.code) || 'no answer');
  return { up: false, kind: (last && last.kind) || 'silent', reason: why };
}

/**
 * May a scan run now? memo = the last fruitless scan { host, at, sawDown } or
 * null. A user's Connect/Retry always may; so may a different host, a phone
 * that was seen OFF the network since (it came back: likely a new network),
 * or a memo older than backoffMs. -> { ok, reason, until }.
 */
function scanGate(memo, o) {
  const opt = o || {};
  const now = opt.now || Date.now();
  const backoff = opt.backoffMs || SCAN_BACKOFF_MS;
  if (opt.user) return { ok: true, reason: 'you pressed Connect', until: 0 };
  if (!memo || memo.host !== opt.host) return { ok: true, reason: '', until: 0 };
  if (memo.sawDown) return { ok: true, reason: 'the phone dropped off the network and came back since the last scan', until: 0 };
  const until = memo.at + backoff;
  if (now >= until) return { ok: true, reason: '', until: 0 };
  return { ok: false, reason: 'the last scan found nothing', until };
}

/**
 * Dial `ports` on `host` and hand each OPEN one to accept(port), one at a
 * time, until it answers { ok: true }.
 *   o.dial(port, live) -> Promise<{ kind }>   (default: dialPort with o.dialMs)
 *   o.accept(port)     -> Promise<{ ok, outcome, reason }>
 *   o.onProgress({ scanned, total, open, ms })
 *   o.concurrency, o.rate, o.dialMs, o.maxTries
 * -> { promise, cancel(why), live() }. The promise resolves to
 *   { port|null, why: 'found'|'swept'|'tries'|'cancelled', scanned, total, ms,
 *     open: [port...], tried: [{ port, ok, outcome, reason }...], cancelReason }
 * and only once every socket it opened is closed.
 */
function createScan(host, ports, o) {
  const opt = o || {};
  const conc = Math.max(1, opt.concurrency || SCAN_CONCURRENCY);
  const perWindow = Math.max(1, Math.round((opt.rate || SCAN_RATE) / 10));
  const dialMs = opt.dialMs || SCAN_DIAL_MS;
  const maxTries = opt.maxTries || SCAN_MAX_TRIES;
  const liveSockets = new Set();
  const dial = opt.dial || ((p) => dialPort(host, p, dialMs, liveSockets));
  const started = Date.now();
  const sleepers = new Set();
  let at = 0;
  let scanned = 0;
  let why = '';
  let cancelReason = '';
  let found = null;
  const open = [];
  const tried = [];
  let acceptChain = Promise.resolve();
  let winStart = started;
  let winCount = 0;

  function sleep(ms) {
    return new Promise((resolve) => {
      const t = setTimeout(() => { sleepers.delete(entry); resolve(); }, ms);
      const entry = { t, resolve };
      sleepers.add(entry);
    });
  }

  async function slot() {
    for (;;) {
      if (why) return false;
      const t = Date.now();
      if (t - winStart >= 100) { winStart = t; winCount = 0; }
      if (winCount < perWindow) { winCount += 1; return true; }
      await sleep(Math.max(1, winStart + 100 - t));
    }
  }

  function progress() {
    if (!opt.onProgress) return;
    try { opt.onProgress({ scanned, total: ports.length, open: open.slice(), ms: Date.now() - started }); } catch { /* display only */ }
  }

  async function worker() {
    while (!why && at < ports.length) {
      if (!(await slot())) return;
      if (why || at >= ports.length) return;
      const port = ports[at];
      at += 1;
      let r;
      try { r = await dial(port, liveSockets); } catch { r = { kind: 'error' }; }
      if (r && r.kind === 'cancelled') return;
      scanned += 1;
      progress();
      if (!r || r.kind !== 'open' || why) continue;
      open.push(port);
      /* One accept() at a time: each is an adb connect, and adb is serial. */
      const turn = acceptChain.then(async () => {
        if (why) return;
        if (tried.length >= maxTries) { why = 'tries'; stopAll(); return; }
        let res;
        try { res = await opt.accept(port); } catch (err) { res = { ok: false, outcome: 'failed', reason: String((err && err.message) || err) }; }
        res = res || { ok: false, outcome: 'failed', reason: 'no answer' };
        tried.push({ port, ok: !!res.ok, outcome: res.outcome || (res.ok ? 'device' : 'failed'), reason: res.reason || '' });
        if (res.ok && !why) { found = port; why = 'found'; stopAll(); }
      });
      acceptChain = turn.catch(() => {});
      await turn;
    }
  }

  function stopAll() {
    for (const s of liveSockets) { try { s.destroy(); } catch { /* gone */ } }
    for (const e of sleepers) { clearTimeout(e.t); e.resolve(); }
    sleepers.clear();
  }

  const workers = [];
  for (let i = 0; i < conc; i += 1) workers.push(worker());
  const promise = Promise.all(workers).then(() => acceptChain).then(() => {
    if (!why) why = at >= ports.length ? 'swept' : 'cancelled';
    stopAll();   // a found port ends the scan: close whatever is still dialling
    return {
      port: found, why, scanned, total: ports.length, ms: Date.now() - started,
      open: open.slice(), tried: tried.slice(), cancelReason
    };
  });
  /* 'found' and 'tries' end the scan early too: stop the other workers' dials. */
  promise.catch(() => {});

  return {
    promise,
    cancel(reason) {
      if (!why) { why = 'cancelled'; cancelReason = String(reason || 'cancelled'); }
      stopAll();
    },
    live: () => liveSockets.size
  };
}

module.exports = {
  SCAN_LOW, SCAN_HIGH, SCAN_DIAL_MS, SCAN_CONCURRENCY, SCAN_RATE, SCAN_MAX_TRIES,
  SCAN_BACKOFF_MS, REACH_DIAL_MS, REACH_TRIES,
  parseIPv4, scanScope, scanOrder, dialPort, probeReach, scanGate, createScan
};
