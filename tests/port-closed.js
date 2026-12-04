// tests/port-closed.js - judge "the port closed after quit" for an e2e (cdp-e2e.js, boot A).
// read() returns the local addresses listening on the port (cdp-e2e.js listenAddrs); an empty list means closed.
// Resolves { closed, detail }: the judgement and the text a FAIL line prints.
'use strict';

async function portClosedAfterQuit(read) {
  const closed = read().length === 0;
  return { closed, detail: read().join('; ') };
}

module.exports = { portClosedAfterQuit };
