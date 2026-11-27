'use strict';
/*
 * tests/safehost-test.js -- safehost.js under plain node, and main.js's onBeforeSendHeaders catch.
 *
 * - safeHost: a normal URL gives its host (with a port when it has one), and never its path or
 *   query; undefined, '', junk, non-strings and hostless URLs give '?'; it never throws.
 * - main.js: the client-hint hook's catch logs safeHost(details.url), never details.url itself.
 * Last line: "safehost: N passed, M failed".
 */
const fs = require('fs');
const path = require('path');
const { safeHost } = require('../safehost.js');

let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

const cases = [
  ['https://finnhub.io/api/v1/quote?symbol=SPY&token=SECRET', 'finnhub.io'],
  ['https://api.search.brave.com:8443/res/v1/web/search?q=x', 'api.search.brave.com:8443'],
  ['http://127.0.0.1:9586/x', '127.0.0.1:9586'],
  ['wss://ws.finnhub.io?token=SECRET', 'ws.finnhub.io'],
  ['https://user:pass@example.com/p', 'example.com'],
  [undefined, '?'], [null, '?'], ['', '?'], ['not a url', '?'], ['://', '?'],
  ['file:///C:/x/y.html', '?'], ['about:blank', '?'], ['data:text/plain,SECRET', '?'],
  [42, '?'], [{}, '?'], [['https://a.example/'], '?'],
  [{ toString() { throw new Error('boom'); } }, '?'],
];
for (const [input, want] of cases) {
  let got, threw = null;
  try { got = safeHost(input); } catch (err) { threw = err; }
  const label = typeof input === 'string' ? input.replace(/SECRET/g, '..') : Object.prototype.toString.call(input);
  check(!threw, 'safeHost never throws: ' + label, threw && threw.message);
  check(got === want, 'safeHost(' + label + ') is ' + want, got);
}
check(cases.every(([u]) => !String(safeHost(u)).includes('SECRET')), 'no answer ever carries the query string');

const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const line = main.split(/\r?\n/).find((l) => l.includes('client-hint rewrite skipped for')) || '';
check(!!line, 'main.js still has the client-hint catch line');
check(/safeHost\(details && details\.url\)/.test(line), 'the catch line logs safeHost(details.url)', line.trim());
check(!/details && details\.url\) \|\|/.test(line), 'the catch line does not pass details.url straight through', line.trim());
check(/require\('\.\/safehost'\)/.test(main), 'main.js requires safehost.js');

console.log('safehost: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
