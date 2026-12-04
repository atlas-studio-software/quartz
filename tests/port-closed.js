// tests/port-closed.js - judge "the port closed after quit" for an e2e (cdp-e2e.js, boot A).
// read() returns the local addresses listening on the port (cdp-e2e.js listenAddrs); an empty list means closed.
// A quitting copy can hold its port for a moment after it exits, so this reads again every `step` ms for up
// to `ms` (2 s) and judges the LAST read only: the text it returns names exactly what it judged on, never a
// second read taken after the judgement. Resolves { closed, addrs, waitedMs, reads, detail }.
'use strict';

async function portClosedAfterQuit(read, opts) {
  const o = opts || {};
  const ms = Number.isFinite(o.ms) ? o.ms : 2000;
  const step = Number.isFinite(o.step) ? o.step : 100;
  const sleep = o.sleep || ((t) => new Promise((r) => setTimeout(r, t)));
  const now = o.now || Date.now;
  const t0 = now();
  let addrs = read(), reads = 1;
  while (addrs.length && now() - t0 < ms) { await sleep(step); addrs = read(); reads++; }
  const waitedMs = now() - t0;
  const closed = addrs.length === 0;
  const detail = closed
    ? 'closed' + (waitedMs ? ' ' + waitedMs + ' ms after quit' : '')
    : 'still listening ' + waitedMs + ' ms after quit: ' + addrs.join('; ');
  return { closed, addrs, waitedMs, reads, detail };
}

module.exports = { portClosedAfterQuit };
