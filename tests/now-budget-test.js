// tests/now-budget-test.js - the Home's Now playing poll waits long enough for a host to answer /now.
// A host (Quartz's own, autopause.js -> autopause-compat.js) reads Windows' media sessions afresh for
// each /now and may spend up to its refresh budget on it (autopause.js `refresh: () => refreshWithin(N)`,
// the SMTC helper's own 2500 ms). main.js's media:now must wait longer than that, or the card says
// nothing is playing while the host is about to say what is.
// Pure node:
//   1. The budgets read off the sources: media:now's > the host's refresh budget + 250 ms of round trip;
//      /control and /config keep the short 1500 ms one.
//   2. main.js's own bridgeJson (sliced out and run in a vm, real node http on 127.0.0.1) against a
//      stand-in host that answers /now after 2000 ms: with media:now's budget it gets the answer.
// CRLF-safe. One summary line: "now-budget: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');

const ROOT = process.env.NOW_ROOT ? path.resolve(process.env.NOW_ROOT) : path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
let pass = 0, fail = 0;
function check(cond, name, got) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}

const main = strip(read('main.js'));
const ap = strip(read('autopause.js'));
const constOf = (name) => { const m = main.match(new RegExp('const ' + name + ' = (\\d+);')); return m ? Number(m[1]) : null; };

// ---- 1. the budgets ------------------------------------------------------------------------------------
const hostMs = Number((ap.match(/refresh: \(\) => refreshWithin\((\d+)\)/) || [])[1]);
check(hostMs > 0, 'autopause.js: the host refreshes the sessions for a /now within a budget', hostMs);
const handler = (main.match(/ipcMain\.handle\('media:now'[\s\S]*?\n\}\);/) || [''])[0];
const call = handler.match(/bridgeCall\('GET', nowRoute\(artHash\), null(?:, (\w+))?\)/);
const nowName = call ? (call[1] || 'MEDIA_TIMEOUT_MS') : null;
const nowMs = nowName ? constOf(nowName) : null;
check(nowMs != null && nowMs >= hostMs + 250, "media:now waits longer than the host's session read (+250 ms round trip)", { nowName, nowMs, hostMs });
check(constOf('MEDIA_TIMEOUT_MS') === 1500 && /bridgeCall\('POST', '\/control', \{ cmd: clean \}\);/.test(main),
  '/control keeps the short 1500 ms budget', constOf('MEDIA_TIMEOUT_MS'));

// ---- 2. main.js's bridgeJson against a host that takes 2 s -------------------------------------------------
(async () => {
  const src = read('main.js');
  const a = src.indexOf('function bridgeJson(');
  const b = src.indexOf('\n}\n', a);
  const ctx = { http, Buffer, JSON, String, Promise };
  vm.createContext(ctx);
  vm.runInContext(src.slice(a, b + 2) + '\nthis.bridgeJson = bridgeJson;', ctx, { filename: 'main.js bridgeJson' });
  const srv = http.createServer((req, res) => {
    setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, title: 'Song', status: 'playing' })); }, 2000);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const got = await ctx.bridgeJson(port, 'GET', '/now?art=0', null, nowMs || 1500);
  check(got && got.ok === true && got.json && got.json.title === 'Song', 'a host answering /now in 2 s: the card gets the answer', got);
  srv.close();
  console.log('now-budget: ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.log('FAIL harness threw: ' + e.message); console.log('now-budget: ' + pass + ' passed, ' + (fail + 1) + ' failed'); process.exitCode = 1; });
