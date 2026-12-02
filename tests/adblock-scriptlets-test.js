// tests/adblock-scriptlets-test.js - which pages get the ad blocker's scriptlets (main.js SCRIPTLET_FREE_HOSTS,
// scriptletsAllowedOn, dropScriptletsOnBrokenHosts). Plain node: the block is read out of main.js and run in a vm.
//   - chatgpt.com gets none: the list's two prevent-fetch scriptlets for it, each injected on its own, made the
//     page's Function.prototype.toString overflow the stack (ChatGPT's own "hit a snag" page);
//   - a site on the user's allowlist gets none: the allowlist's exception rules (main.js allowRulesFor) stop the
//     network rules and the hiding CSS, but the library still hands out a hostname's scriptlets past them (shown
//     here with a real engine), so "ad blocker off for this site" has to drop them itself;
//   - every other site keeps its scriptlets, and the hosts already listed stay listed.
//   node tests/adblock-scriptlets-test.js     -> "adblock-scriptlets: N passed, M failed"
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

/** main.js from `start` up to (not including) `end`, or '' with a FAIL saying which anchor is missing. */
function slice(src, start, end) {
  const a = src.indexOf(start);
  const b = a < 0 ? -1 : src.indexOf(end, a);
  check(a >= 0 && b > a, 'main.js has the block from ' + JSON.stringify(start) + ' to ' + JSON.stringify(end));
  return a >= 0 && b > a ? src.slice(a, b) : '';
}

const SRC = fs.readFileSync(process.env.ADBLOCK_SCRIPTLETS_SRC || path.join(ROOT, 'main.js'), 'utf8');
const BLOCK = slice(SRC, 'const SCRIPTLET_FREE_HOSTS', '\nfunction adblockState');
const HOST_OF_URL = slice(SRC, 'function hostOfUrl(url) {', '\nfunction countBlocked');
const ALLOW_RULES = slice(SRC, 'function allowRulesFor(host) {', '\n/** Push');

/** A fresh copy of the block with `allow` as the user's allowlist. */
function load(allow) {
  const ctx = { adblockPrefs: { allow: allow.slice() }, URL };
  vm.createContext(ctx);
  vm.runInContext(HOST_OF_URL + '\n' + ALLOW_RULES + '\n' + BLOCK
    + '\nthis.out = { scriptletsAllowedOn, dropScriptletsOnBrokenHosts, allowRulesFor, SCRIPTLET_FREE_HOSTS };', ctx);
  return ctx.out;
}

let Q = null;
try { Q = load([]); } catch (e) { check(false, 'the block runs', e.message); }

if (Q) {
  // ---- the hosts -------------------------------------------------------------------------------------------
  check(Q.scriptletsAllowedOn('https://chatgpt.com/c/x') === false, 'chatgpt.com gets no scriptlets', Q.SCRIPTLET_FREE_HOSTS);
  check(Q.scriptletsAllowedOn('https://www.chatgpt.com/') === false, 'www.chatgpt.com gets none either');
  check(Q.scriptletsAllowedOn('https://ab.chatgpt.com/v1/rgstr') === false, 'a chatgpt.com subdomain gets none');
  check(Q.scriptletsAllowedOn('https://notchatgpt.com/') === true, 'a host that only ends in the same letters keeps them');
  for (const h of ['youtube.com', 'x.com', 'twitter.com', 'disneyplus.com']) {
    check(Q.scriptletsAllowedOn('https://' + h + '/') === false, h + ' stays scriptlet-free');
  }
  check(Q.scriptletsAllowedOn('https://example.org/') === true, 'an ordinary site keeps its scriptlets');
  check(Q.scriptletsAllowedOn('not a url') === true, 'an address that does not parse is left to the engine');

  // ---- the allowlist ---------------------------------------------------------------------------------------
  const A = load(['example.org']);
  check(A.scriptletsAllowedOn('https://example.org/page') === false, 'an allowlisted site gets no scriptlets');
  check(A.scriptletsAllowedOn('https://www.example.org/') === false, 'its www. address gets none');
  check(A.scriptletsAllowedOn('https://shop.example.org/') === false, 'its subdomain gets none (as the $domain= rule)');
  check(A.scriptletsAllowedOn('https://notexample.org/') === true, 'a different host ending in the same letters keeps them');
  check(A.scriptletsAllowedOn('https://example.com/') === true, 'a site not on the allowlist keeps them');

  // ---- a real engine ---------------------------------------------------------------------------------------
  let G = null;
  try { G = require('@ghostery/adblocker'); } catch (e) { check(false, '@ghostery/adblocker loads', e.message); }
  if (G) {
    const RESOURCES = JSON.stringify({ redirects: [], scriptlets: [
      { name: 'quartz-test.js', aliases: ['quartz-test'], body: 'function quartzTest() { window.__quartzTest = 1; }', dependencies: [], executionWorld: 'MAIN', requiresTrust: false },
    ] });
    /** An engine with one scriptlet rule for each host, the allowlist's rules for `allow`, wrapped as main.js does. */
    const engineFor = (allow, wrap) => {
      const lines = ['example.org##+js(quartz-test)', 'chatgpt.com##+js(quartz-test)', 'example.com##+js(quartz-test)'];
      for (const h of allow) lines.push(...load(allow).allowRulesFor(h));
      const e = G.FiltersEngine.parse(lines.join('\n'), { loadCosmeticFilters: true, loadNetworkFilters: true });
      e.updateResources(RESOURCES, 'quartz-test');
      if (wrap) load(allow).dropScriptletsOnBrokenHosts(e);
      return e;
    };
    const scripts = (e, url) => {
      const u = new URL(url);
      return (e.getCosmeticsFilters({ url, hostname: u.hostname, domain: u.hostname.split('.').slice(-2).join('.') }).scripts || []).length;
    };
    const bare = engineFor(['example.org'], false);
    check(scripts(bare, 'https://example.com/') === 1, 'the engine hands out a site scriptlet (the test rule works)', scripts(bare, 'https://example.com/'));
    check(scripts(bare, 'https://example.org/') === 1, 'unwrapped, the engine still hands out an ALLOWLISTED site\'s scriptlet (why Quartz drops it)', scripts(bare, 'https://example.org/'));
    const wrapped = engineFor(['example.org'], true);
    check(scripts(wrapped, 'https://example.org/') === 0, 'wrapped: an allowlisted site gets 0 scripts', scripts(wrapped, 'https://example.org/'));
    check(scripts(wrapped, 'https://chatgpt.com/') === 0, 'wrapped: chatgpt.com gets 0 scripts', scripts(wrapped, 'https://chatgpt.com/'));
    check(scripts(wrapped, 'https://example.com/') === 1, 'wrapped: a site not allowlisted keeps its 1 script', scripts(wrapped, 'https://example.com/'));
    const css = wrapped.getCosmeticsFilters({ url: 'https://chatgpt.com/', hostname: 'chatgpt.com', domain: 'chatgpt.com' });
    check(css && typeof css.styles === 'string', 'wrapped: the engine still answers with its CSS for chatgpt.com (only the scripts go)', css && typeof css.styles);
  }
}

console.log('adblock-scriptlets: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
