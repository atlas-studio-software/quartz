'use strict';
/*
 * tests/phonescan-test.js -- finding Wireless debugging's new port by scanning the phone's own
 * address (phonescan.js), and phone.js's use of it. Pure node: the "phone" is a few TCP listeners on
 * 127.0.0.1 in a small port range, adb is a stub (_test.setAdbRunner) that never spawns anything,
 * and adbPath points at a file that does not exist, so stop() cannot reach a real adb server.
 *
 *   node tests/phonescan-test.js
 *
 * Covers: which addresses may be scanned, the odd-first order, found / not found / cancel (no socket
 * left open) / too many wrong ports, the up-or-down check, the back-off, and phone.js end to end
 * (found and re-pinned, an unauthorized port reported, nothing found, the back-off and Connect,
 * the phone seen down and back, an address that is never scanned, Disconnect and Retry cancelling).
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const scan = require('../phonescan.js');
const phone = require('../phone.js');

let pass = 0, fail = 0;
function check(ok, what) { if (ok) pass++; else { fail++; console.log('FAIL ' + what); } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function listen(port) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer((s) => s.on('error', () => {}));
    srv.once('error', reject);
    srv.listen(port || 0, '127.0.0.1', () => resolve(srv));
  });
}
const closeSrv = (srv) => new Promise((r) => srv.close(() => r()));

/* A window of ports on 127.0.0.1 with nothing listening, near a free port the OS hands out.
 * The window is clamped into PORT_FLOOR..PORT_CEIL whatever port the OS gives: Windows hands out
 * 49152-65535, and near the top a window built only from `base` would be empty (low > high) and
 * pass as "quiet", so every scan below would dial 0 ports. windowFor() throws rather than return
 * an empty or out-of-range window. QUARTZ_PHONESCAN_TEST_BASE forces the base port (tests the
 * high-port path without waiting for the allocator to get there). */
const PORT_FLOOR = 1025, PORT_CEIL = 65000;
function windowFor(base, width, attempt) {
  if (!(Number.isInteger(width) && width > 0)) throw new Error('quietWindow: bad width ' + width);
  const first = Math.max(PORT_FLOOR + 1, Math.min(base - (base % 2) - width, PORT_CEIL - 2 * width));
  const step = (attempt || 0) * (2 * width + 2);            // a retry moves to a fresh window: down, or up near the floor
  let low = first - step >= PORT_FLOOR + 1 ? first - step : first + step;
  low -= low % 2;                                          // even low, so the window has both parities
  const high = low + 2 * width;
  if (!(low >= PORT_FLOOR && high <= PORT_CEIL && high - low === 2 * width)) {
    throw new Error('quietWindow: empty or out-of-range window ' + low + '-' + high + ' from base port ' + base);
  }
  return { low, high };
}
async function quietWindow(width) {
  const forced = Number(process.env.QUARTZ_PHONESCAN_TEST_BASE) || 0;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    let base = forced;
    if (!base) {
      const probe = await listen(0);
      base = probe.address().port;
      await closeSrv(probe);
    }
    const { low, high } = windowFor(base, width, attempt);
    const ports = [];
    for (let p = low; p <= high; p += 1) ports.push(p);
    const r = await scan.createScan('127.0.0.1', ports, { rate: 100000, concurrency: 200, dialMs: 1000, accept: async () => ({ ok: false }) }).promise;
    if (r.scanned !== ports.length) throw new Error('quietWindow: dialled ' + r.scanned + ' of ' + ports.length + ' ports in ' + low + '-' + high);
    if (!r.open.length) return { low, high, base };
  }
  throw new Error('no quiet port window on 127.0.0.1');
}

(async () => {
  /* ---- 1. scanScope: only the user's own networks ---- */
  {
    const ts = (b, c) => '100.' + b + '.' + c + '.7';   // built at runtime: no literal Tailscale address here
    const ip = (...o) => o.join('.');                    // nor a literal LAN one (the repo's private-data hook)
    check(scan.scanScope(ts(64, 0)).ok && scan.scanScope(ts(64, 0)).kind === 'tailscale', 'scope: the first CGNAT /10 address is Tailscale');
    check(scan.scanScope(ts(127, 255)).ok, 'scope: the last CGNAT /10 address is allowed');
    check(!scan.scanScope(ts(63, 1)).ok, 'scope: just below the CGNAT /10 is refused');
    check(!scan.scanScope(ts(128, 1)).ok, 'scope: just above the CGNAT /10 is refused');
    check(scan.scanScope(ip(192, 168, 1, 20)).kind === 'lan', 'scope: 192.168/16 is LAN');
    check(scan.scanScope(ip(10, 0, 0, 5)).ok && scan.scanScope(ip(172, 16, 0, 1)).ok && scan.scanScope(ip(172, 31, 255, 1)).ok, 'scope: 10/8 and 172.16/12 are LAN');
    check(!scan.scanScope(ip(172, 32, 0, 1)).ok, 'scope: 172.32 is not RFC1918');
    check(scan.scanScope('169.254.3.4').kind === 'link-local', 'scope: 169.254/16 is link-local (hotspot)');
    check(scan.scanScope('127.0.0.1').ok, 'scope: loopback is allowed');
    const pub = scan.scanScope('8.8.8.8');
    check(!pub.ok && /never scanned/.test(pub.reason), 'scope: a public address is refused, with the reason');
    const name = scan.scanScope('phone.example');
    check(!name.ok && /not an IPv4 address/.test(name.reason), 'scope: a host name is refused, with the reason');
    check(!scan.scanScope(ip(192, 168, 1, 300)).ok && !scan.scanScope('').ok, 'scope: malformed or empty is refused');
  }

  /* ---- 2. scanOrder: odd first, the skip list honoured ---- */
  {
    const o = scan.scanOrder(10, 19, [13, 16]);
    check(JSON.stringify(o) === JSON.stringify([11, 15, 17, 19, 10, 12, 14, 18]), 'order: odd ports first, skips left out (' + o.join(',') + ')');
    const full = scan.scanOrder();
    check(full.length === scan.SCAN_HIGH - scan.SCAN_LOW + 1 && full[0] === 32769 && full[full.length - 1] === 60998, 'order: the default range is 32768-60999, odd first');
  }

  /* ---- 3. createScan against real sockets ---- */
  /* The window helper itself: never empty, never past PORT_CEIL, whatever base port the OS gives. */
  for (const b of [1024, 1025, 30000, 49152, 64959, 64960, 65000, 65001, 65200, 65400, 65530, 65535]) {
    const w = windowFor(b, 40, 0), w2 = windowFor(b, 40, 3);
    check(w.high - w.low === 80 && w.low % 2 === 0 && w.low >= PORT_FLOOR && w.high <= PORT_CEIL
      && w2.high - w2.low === 80 && w2.low >= PORT_FLOOR && w2.high <= PORT_CEIL && (w2.high < w.low || w2.low > w.high), 'window: base ' + b + ' gives ' + w.low + '-' + w.high + ' (retry 3: ' + w2.low + '-' + w2.high + ')');
  }
  let threw = false;
  try { windowFor(65400, 40000, 0); } catch (e) { threw = /empty or out-of-range/.test(e.message); }
  check(threw, 'window: a window that cannot fit throws instead of passing as quiet');
  const win = await quietWindow(40);
  check(win.high - win.low === 80, 'window: the quiet window has 81 ports (' + win.low + '-' + win.high + ' from base ' + win.base + ')');
  const range = scan.scanOrder(win.low, win.high, []);
  {
    const target = win.low + 7;   // odd
    const srv = await listen(target);
    const seen = [];
    const job = scan.createScan('127.0.0.1', range, {
      rate: 100000, concurrency: 16, dialMs: 1000,
      accept: async (p) => { seen.push(p); return { ok: p === target, outcome: 'device' }; },
      onProgress: () => {}
    });
    const r = await job.promise;
    check(r.why === 'found' && r.port === target, 'scan: finds the open port (' + r.why + ' ' + r.port + ')');
    check(seen.length === 1 && seen[0] === target, 'scan: accept() was asked about the open port only');
    check(job.live() === 0, 'scan: no socket left open after found');
    await closeSrv(srv);
  }
  {
    const job = scan.createScan('127.0.0.1', range, { rate: 100000, concurrency: 16, dialMs: 1000, accept: async () => ({ ok: true }) });
    const r = await job.promise;
    check(r.why === 'swept' && r.port === null && r.scanned === range.length && r.open.length === 0, 'scan: nothing open = swept, every port dialled once (' + r.scanned + '/' + range.length + ')');
    check(job.live() === 0, 'scan: no socket left open after a sweep');
  }
  {
    /* A refusal that takes seconds (Windows over the network) is played by a dial that hangs. */
    let started = 0;
    const dial = (p, live) => new Promise((resolve) => {
      started += 1;
      const s = { destroy() { live.delete(s); resolve({ kind: 'cancelled' }); } };
      live.add(s);
    });
    const job = scan.createScan('127.0.0.1', range, { rate: 100000, concurrency: 8, dial, accept: async () => ({ ok: true }) });
    await wait(50);
    job.cancel('test cancel');
    const t0 = Date.now();
    const r = await job.promise;
    check(r.why === 'cancelled' && r.cancelReason === 'test cancel', 'scan: cancel ends it as cancelled, with the reason');
    check(Date.now() - t0 < 500 && started === 8, 'scan: cancel settles at once, and no dial started after it (' + started + ' started)');
    check(job.live() === 0, 'scan: every hanging dial was destroyed by cancel');
  }
  {
    /* Cancel a real, rate-limited scan mid-way: every real socket is destroyed. */
    const job = scan.createScan('127.0.0.1', range, { rate: 20, concurrency: 4, dialMs: 1000, accept: async () => ({ ok: true }) });
    await wait(250);
    job.cancel('stop');
    const r = await job.promise;
    check(r.why === 'cancelled' && r.scanned < range.length, 'scan: a rate-limited scan cancels part way (' + r.scanned + ' of ' + range.length + ')');
    check(job.live() === 0, 'scan: no real socket left after cancel');
  }
  {
    const opened = [];
    for (let i = 1; i <= 9; i += 2) opened.push(await listen(win.low + i));
    const job = scan.createScan('127.0.0.1', range, { rate: 100000, concurrency: 16, dialMs: 1000, maxTries: 3, accept: async () => ({ ok: false, outcome: 'offline', reason: 'not adb' }) });
    const r = await job.promise;
    check(r.why === 'tries' && r.tried.length === 3 && r.tried.every((t) => t.outcome === 'offline'), 'scan: stops after maxTries wrong ports, each one reported (' + r.why + ', ' + r.tried.length + ')');
    check(job.live() === 0, 'scan: no socket left after tries');
    for (const s of opened) await closeSrv(s);
  }
  {
    /* The rate cap holds: 30 ports at 100/s take about 0.3 s, not ~0. */
    const t0 = Date.now();
    await scan.createScan('127.0.0.1', range.slice(0, 30), { rate: 100, concurrency: 64, dialMs: 1000, accept: async () => ({ ok: false }) }).promise;
    const ms = Date.now() - t0;
    check(ms >= 180, 'scan: the rate cap holds (30 ports at 100/s took ' + ms + ' ms)');
  }

  /* ---- 4. probeReach and scanGate ---- */
  {
    const seq = (kinds) => { let i = 0; return async () => ({ kind: kinds[Math.min(i++, kinds.length - 1)], code: 'X' }); };
    check((await scan.probeReach('h', 1, { dial: seq(['refused']) })).up, 'reach: refused = up');
    check((await scan.probeReach('h', 1, { dial: seq(['silent', 'open']) })).up, 'reach: silent then open = up');
    const down = await scan.probeReach('h', 1, { dial: seq(['silent']), dialMs: 6000, tries: 2 });
    check(!down.up && /no answer within 6 s, 2 tries/.test(down.reason), 'reach: silent twice = down, with the reason (' + down.reason + ')');
    const real = await scan.probeReach('127.0.0.1', win.low + 3, { dialMs: 6000, tries: 1 });   // Windows takes ~2 s to report a refusal, even on loopback
    check(real.up && real.kind === 'refused', 'reach: a real closed port on 127.0.0.1 is refused = up');
  }
  {
    const now = 1000000;
    check(scan.scanGate(null, { host: 'h', now }).ok, 'gate: no memo = scan');
    const memo = { host: 'h', at: now - 1000, sawDown: false };
    const held = scan.scanGate(memo, { host: 'h', now, backoffMs: 60000 });
    check(!held.ok && held.until === now - 1000 + 60000, 'gate: a fresh fruitless scan holds automatic retries back');
    check(scan.scanGate(memo, { host: 'h', now, backoffMs: 60000, user: true }).ok, 'gate: Connect/Retry always scans');
    check(scan.scanGate(memo, { host: 'other', now, backoffMs: 60000 }).ok, 'gate: another host scans');
    check(scan.scanGate(memo, { host: 'h', now: now + 60000, backoffMs: 60000 }).ok, 'gate: the back-off expires');
    check(scan.scanGate({ host: 'h', at: now, sawDown: true }, { host: 'h', now, backoffMs: 60000 }).ok, 'gate: seen down and back = scan again');
    check(scan.SCAN_BACKOFF_MS === 30 * 60 * 1000, 'gate: the default back-off is 30 min');
  }

  /* ---- 5. phone.js end to end, with a stub adb ---- */
  const dirs = [];
  async function bootPhone(host, port) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quartz-phonescan-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'phone.json'), JSON.stringify({
      settings: { enabled: true, host, port, autoConnect: false }, paired: true, tcpipPinned: true
    }));
    const inst = phone.create({ app: { getPath: () => dir }, ipcMain: { handle() {} }, isChromeSender: () => true });
    const t = inst._test;
    t.setAdbPath(path.join(dir, 'no-such-adb.exe'));   // stop() can never reach a real adb server
    t.state.tools.state = 'ready';
    return { inst, t };
  }
  /* The stub adb. `phonePort` = the port that is Wireless debugging; `auth` = ports adb lists as unauthorized. */
  function stubAdb(o) {
    const calls = [];
    const listed = new Map();
    const fn = (args) => {
      calls.push(args.join(' '));
      const [cmd, a1] = args;
      if (cmd === 'mdns') return { ok: true, out: 'List of discovered mdns services\n' };
      if (cmd === 'devices') return { ok: true, out: 'List of devices attached\n' + [...listed].map(([s, w]) => s + '\t' + w).join('\n') + '\n' };
      if (cmd === 'disconnect') { listed.delete(a1); return { ok: true, out: 'disconnected ' + a1 }; }
      if (cmd === 'connect') {
        const p = Number(String(a1).split(':').pop());
        if (o.silent && p === o.configured) return { ok: false, out: 'cannot connect to ' + a1 + ': A connection attempt failed because the connected party did not properly respond (10060)' };
        if (p === o.phonePort || p === 5555) { listed.set(a1, 'device'); return { ok: true, out: 'connected to ' + a1 }; }
        if (o.auth && o.auth.includes(p)) { listed.set(a1, 'unauthorized'); return { ok: true, out: 'connected to ' + a1 }; }
        return { ok: false, out: 'cannot connect to ' + a1 + ': No connection could be made because the target machine actively refused it. (10061)' };
      }
      if (cmd === '-s' && args[2] === 'tcpip') return { ok: true, out: 'restarting in TCP mode port: 5555' };
      return { ok: true, out: '' };
    };
    return { fn, calls };
  }
  const small = { low: win.low, high: win.high, dialMs: 1000, rate: 100000, concurrency: 16, backoffMs: 60000 };
  const configured = win.low + 2;   // even, closed: "refused", the moved-port case
  const allCalls = [];

  {
    /* Found: an unauthorized port and the phone's real one; the phone is taken and 5555 re-pinned. */
    const authPort = win.low + 5, phonePort = win.low + 13;
    const s1 = await listen(authPort), s2 = await listen(phonePort);
    const { inst, t } = await bootPhone('127.0.0.1', configured);
    const adb = stubAdb({ phonePort, auth: [authPort], configured });
    t.setAdbRunner(adb.fn);
    t.setScanOptions(small);
    const reasons = [];
    const timer = setInterval(() => reasons.push(t.state.device.reason), 5);
    const r = await t.connect({ host: '127.0.0.1', port: configured });
    clearInterval(timer);
    allCalls.push(...adb.calls);
    check(r.ok, 'phone: connect recovers by scanning (' + r.reason + ')');
    check(t.state.device.serial === '127.0.0.1:5555' && t.state.device.port === 5555 && t.state.device.tcpipPinned === true, 'phone: re-pinned and back on 5555 at the configured host');
    check(/by scanning/.test(r.reason) && /the scan took/.test(r.reason), 'phone: the outcome says it was found by scanning, and how long it took');
    check(new RegExp('port ' + authPort + ' unauthorized').test(r.reason), 'phone: the unauthorized port is named in the outcome, not hidden');
    check(adb.calls.includes('connect 127.0.0.1:' + phonePort) && adb.calls.includes('-s 127.0.0.1:' + phonePort + ' tcpip 5555'), 'phone: adb connect on the found port, then tcpip 5555 on it');
    check(adb.calls.includes('disconnect 127.0.0.1:' + authPort), 'phone: the unauthorized entry is dropped again');
    check(reasons.some((x) => /looking for Wireless debugging.s new port on 127\.0\.0\.1.*\d+ of \d+ ports/.test(x)), 'phone: progress shows in device.reason while scanning');
    check(t.scanMemo() === null && !t.scanRunning(), 'phone: no memo and no scan left after a find');
    await inst.stop();
    await closeSrv(s1); await closeSrv(s2);
  }
  {
    /* Not found, then the back-off, then Connect scans at once. */
    const { inst, t } = await bootPhone('127.0.0.1', configured);
    const adb = stubAdb({ phonePort: -1, configured });
    t.setAdbRunner(adb.fn);
    t.setScanOptions(small);
    const r = await t.connect({ host: '127.0.0.1', port: configured });
    check(!r.ok && /none open/.test(r.reason) && /most likely OFF/.test(r.reason), 'phone: nothing found says the scan found none and Wireless debugging is most likely off (' + r.reason.slice(0, 120) + '…)');
    check(/press Connect/.test(r.reason), 'phone: nothing found still offers entering the port by hand');
    check(t.state.device.state === 'unreachable', 'phone: nothing found leaves the phone unreachable');
    const memo = t.scanMemo();
    check(memo && memo.host === '127.0.0.1' && !memo.sawDown, 'phone: a fruitless scan is remembered');

    const before = adb.calls.length;
    const t0 = Date.now();
    const r2 = await t.connect({ host: '127.0.0.1', port: configured });
    check(!r2.ok && /no new scan until/.test(r2.reason) && /press Connect/.test(r2.reason), 'phone: an automatic retry inside the back-off does not scan, and says until when');
    check(Date.now() - t0 < 900, 'phone: the held-back retry is quick (' + (Date.now() - t0) + ' ms)');

    const r3 = await t.command('connect', { host: '127.0.0.1', port: configured });
    check(r3 && !r3.ok && /scanned \d+ ports/.test(t.state.device.reason), 'phone: Connect/Retry scans again at once despite the back-off');
    check(adb.calls.slice(before).filter((c) => c === 'mdns services').length === 2, 'phone: mDNS is still asked first every time');
    allCalls.push(...adb.calls);
    await inst.stop();
  }
  {
    /* The phone seen down (silent) is never scanned, and marks the memo, so its return scans at once. */
    const { inst, t } = await bootPhone('127.0.0.1', configured);
    const adb = stubAdb({ phonePort: -1, configured, silent: true });
    t.setAdbRunner(adb.fn);
    let dials = 0;
    t.setScanOptions(Object.assign({}, small, { reach: { dial: async () => { dials += 1; return { kind: 'silent', code: 'ETIMEDOUT' }; }, dialMs: 6000, tries: 2 } }));
    const r = await t.connect({ host: '127.0.0.1', port: configured });
    check(!r.ok && /did not answer at all/.test(r.reason) && /not looking for a new port/.test(r.reason), 'phone: a silent phone is not scanned, and the reason says so (' + r.reason.slice(0, 100) + '…)');
    check(dials === 2, 'phone: the up-or-down check dialled twice (' + dials + ')');
    check(t.scanMemo() === null, 'phone: no memo from a phone that was down');

    // Now: a fruitless scan, then down, then back: the automatic retry scans again.
    const adb2 = stubAdb({ phonePort: -1, configured });
    t.setAdbRunner(adb2.fn);
    await t.connect({ host: '127.0.0.1', port: configured });
    check(t.scanMemo() && !t.scanMemo().sawDown, 'phone: memo after a fruitless scan');
    t.setAdbRunner(adb.fn);   // silent again
    await t.connect({ host: '127.0.0.1', port: configured });
    check(t.scanMemo() && t.scanMemo().sawDown, 'phone: seen down after the scan marks the memo');
    t.setAdbRunner(adb2.fn);  // back, refusing
    const r4 = await t.connect({ host: '127.0.0.1', port: configured });
    check(/scanned \d+ ports/.test(r4.reason), 'phone: back after being down = scans again without Connect');
    allCalls.push(...adb.calls, ...adb2.calls);
    await inst.stop();
  }
  {
    /* An address outside the user's own networks: never scanned, and the reason says why. */
    const { inst, t } = await bootPhone('203.0.113.9', 5555);
    const adb = stubAdb({ phonePort: -1, configured: 5555 });
    t.setAdbRunner(adb.fn);
    let dials = 0;
    t.setScanOptions(Object.assign({}, small, { reach: { dial: async () => { dials += 1; return { kind: 'refused' }; } } }));
    const r = await t.connect({ host: '203.0.113.9', port: 40001 });
    check(!r.ok && /not scanning for it/.test(r.reason) && /never scanned/.test(r.reason), 'phone: a public address is not scanned, and says why (' + r.reason.slice(-110) + ')');
    check(/press Connect/.test(r.reason), 'phone: the out-of-scope reason still offers the manual port');
    check(dials === 0 && !t.scanRunning(), 'phone: nothing was dialled for an out-of-scope address');
    allCalls.push(...adb.calls);
    await inst.stop();
  }
  {
    /* Disconnect mid-scan cancels it cleanly; Retry mid-scan replaces it. */
    const { inst, t } = await bootPhone('127.0.0.1', configured);
    const adb = stubAdb({ phonePort: -1, configured });
    t.setAdbRunner(adb.fn);
    t.setScanOptions(Object.assign({}, small, { rate: 20, concurrency: 4 }));
    const p = t.connect({ host: '127.0.0.1', port: configured });
    for (let i = 0; i < 100 && !t.scanRunning(); i += 1) await wait(10);
    check(t.scanRunning(), 'phone: the slow scan is running');
    await wait(200);
    await t.command('disconnect');
    const r = await p;
    check(r.cancelled && !r.ok, 'phone: Disconnect cancels the scan, and connect() returns cancelled');
    check(!t.scanRunning() && t.state.device.reason === 'disconnected', 'phone: after Disconnect the state is Disconnect\'s, not the scan\'s (' + t.state.device.reason + ')');
    check(t.scanMemo() === null, 'phone: a cancelled scan leaves no back-off memo');

    const p1 = t.connect({ host: '127.0.0.1', port: configured });
    for (let i = 0; i < 100 && !t.scanRunning(); i += 1) await wait(10);
    t.setScanOptions(small);
    const r2 = await t.command('connect', { host: '127.0.0.1', port: configured });
    const r1 = await p1;
    check(r1.cancelled, 'phone: Retry during a scan cancels the old scan');
    check(!r2.ok && /scanned \d+ ports/.test(r2.reason || t.state.device.reason), 'phone: the Retry runs its own full scan');
    allCalls.push(...adb.calls);
    await inst.stop();
  }

  /* Whatever happened above: the stub never saw a command that would touch a real adb server or 5555's pin. */
  check(!allCalls.some((c) => /kill-server/.test(c)), 'safety: no adb kill-server');
  check(!allCalls.some((c) => /^disconnect .*:5555$/.test(c)), 'safety: never disconnected a :5555 serial');
  check(allCalls.filter((c) => / tcpip /.test(c)).every((c) => !/:5555 tcpip/.test(c)), 'safety: tcpip only ever sent to a found port');

  for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* temp */ } }
  console.log('phonescan: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.log('FAIL crashed: ' + (err && err.stack || err));
  console.log('phonescan: ' + pass + ' passed, ' + (fail + 1) + ' failed');
  process.exit(1);
});
