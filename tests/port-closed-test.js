// tests/port-closed-test.js - cdp-e2e's "A: port closed after quit" judgement (tests/port-closed.js), pure node.
// A quitting copy can still hold the port for a moment after its last process exits. The check waits up to
// 2 s for the port to close, judges ONE read (never a second read for its text), and a FAIL line prints the
// addresses it judged on. Driven by a stub read() and a fake clock: no Electron, no netstat, no real wait.
// One summary line: "port-closed: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
async function check(name, fn) {
  let ok = false, got;
  try { const r = await fn(); ok = r === true || (r && r.ok === true); got = r && r.got; } catch (e) { got = 'threw: ' + ((e && e.message) || e); }
  if (ok) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}

const BUSY = ['127.0.0.1 pid 2436'];
/** A read() that returns `seq[i]` on its i-th call (the last one from then on), a fake clock and sleep. */
function rig(seq) {
  let reads = 0, t = 0;
  const read = () => { const v = seq[Math.min(reads, seq.length - 1)]; reads++; return v.slice(); };
  const sleep = async (ms) => { t += ms; };
  return { read, opts: { sleep, now: () => t, ms: 2000, step: 100 }, reads: () => reads, time: () => t };
}

(async () => {
  let PC = null, loadErr = '';
  try { PC = require(path.join(ROOT, 'tests', 'port-closed.js')); } catch (e) { loadErr = (e && e.code) || String(e); }
  await check('tests/port-closed.js loads and exports portClosedAfterQuit', () => ({ ok: !!PC && typeof PC.portClosedAfterQuit === 'function', got: loadErr }));
  const judge = (r) => PC.portClosedAfterQuit(r.read, r.opts);

  // Closed at the first read: closed, one read, no wait.
  {
    const r = rig([[]]); const q = await judge(r);
    await check('closed at once: judged closed on ONE read, with no wait', () => ({ ok: q.closed === true && r.reads() === 1 && r.time() === 0, got: { q, reads: r.reads(), t: r.time() } }));
  }
  // The race seen in cloud run 20261204-132711-0757c3: listening on the first read, gone by the second.
  {
    const r = rig([BUSY, []]); const q = await judge(r);
    await check('a listener gone by the next read: judged closed (the quit only needed a moment)', () => ({ ok: q.closed === true, got: q }));
    await check('...and the result says when it closed (never empty text)', () => ({ ok: /^closed 100 ms after quit$/.test(String(q.detail)), got: q.detail }));
  }
  // Closes 1.5 s after the quit: still inside the wait.
  {
    const r = rig([BUSY, BUSY, BUSY, BUSY, BUSY, BUSY, BUSY, BUSY, BUSY, BUSY, BUSY, BUSY, BUSY, BUSY, BUSY, []]);
    const q = await judge(r);
    await check('closes 1.5 s after the quit: judged closed after waiting 1500 ms', () => ({ ok: q.closed === true && r.time() === 1500, got: { q, t: r.time() } }));
  }
  // Never closes: waits the full 2 s, then fails with the addresses of the read it judged on.
  {
    const seq = []; for (let i = 0; i < 40; i++) seq.push(['127.0.0.1 pid ' + (5000 + i)]);
    const r = rig(seq); const q = await judge(r);
    const last = seq[Math.min(r.reads(), seq.length) - 1][0];
    await check('never closes: judged NOT closed after waiting the full 2 s (not one step longer)', () => ({ ok: q.closed === false && r.time() >= 2000 && r.time() <= 2100, got: { closed: q.closed, t: r.time() } }));
    await check('...and its text names the addresses of the read it judged on (the last one)', () => ({ ok: String(q.detail).indexOf(last) !== -1 && /still listening/.test(String(q.detail)), got: { detail: q.detail, last } }));
  }
  // The wait is an option.
  {
    const r = rig([BUSY]); r.opts.ms = 500; const q = await judge(r);
    await check('the wait is the ms option: gives up after 500 ms', () => ({ ok: q.closed === false && r.time() >= 500 && r.time() <= 600, got: { closed: q.closed, t: r.time() } }));
  }
  // Wired: cdp-e2e.js judges boot A's quit through it, and prints its text.
  {
    let src = '';
    try { src = fs.readFileSync(path.join(ROOT, 'cdp-e2e.js'), 'utf8').replace(/\r\n/g, '\n'); } catch { /* none */ }
    const wired = /require\('\.\/tests\/port-closed'\)/.test(src) &&
      /const aQuit = await portClosedAfterQuit\(\(\) => listenAddrs\(PORT\)\);\n\s*check\(aQuit\.closed, 'A: port closed after quit', aQuit\.detail\);/.test(src);
    await check('cdp-e2e.js judges "A: port closed after quit" through port-closed.js and prints its text', () => wired);
  }

  console.log(`port-closed: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
