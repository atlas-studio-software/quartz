// tools/site-sweep-adblock.js - which ad-blocker rules apply to a site, from the same engine Quartz builds (main.js
// initAdblock: ElectronBlocker.fromPrebuiltAdsAndTracking). Network only (it downloads the prebuilt lists), so it runs
// on a CI runner with the site sweep, never on the user's machine. Prints, per host, the cosmetic rules the engine
// returns for that host alone (no generic base stylesheet): the hide selectors and the scriptlets, one line each,
// prefixed "[adblock] ". Run with Electron as node:
//   ELECTRON_RUN_AS_NODE=1 electron tools/site-sweep-adblock.js chatgpt.com claude.ai
'use strict';
const { ElectronBlocker } = require('@ghostery/adblocker-electron');

(async () => {
  const hosts = process.argv.slice(2);
  const engine = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch);
  for (const host of hosts) {
    const url = 'https://' + host + '/';
    const r = engine.getCosmeticsFilters({
      url, hostname: host, domain: host,
      getBaseRules: false, getInjectionRules: true, getExtendedRules: true, getRulesFromHostname: true, getRulesFromDOM: false,
    });
    const styles = String(r.styles || '');
    console.log('[adblock] ' + host + ': ' + (r.scripts || []).length + ' scriptlet(s), styles ' + styles.length + ' chars, extended ' + (r.extended || []).length);
    // a scriptlet is the library's function text and, at its end, the call with the rule's arguments
    for (const s of (r.scripts || [])) { const t = String(s).replace(/\s+/g, ' '); console.log('[adblock] ' + host + ' scriptlet: ' + t.slice(0, 80) + ' ... ' + t.slice(-500)); }
    for (const rule of styles.split('}').map((x) => x.trim()).filter(Boolean).slice(0, 40)) console.log('[adblock] ' + host + ' style: ' + rule.replace(/\s+/g, ' ').slice(0, 300) + '}');
    for (const e of (r.extended || []).slice(0, 20)) console.log('[adblock] ' + host + ' extended: ' + JSON.stringify(e).slice(0, 300));
  }
  console.log('[adblock] done');
})().catch((e) => { console.log('[adblock] failed: ' + (e && e.message || e)); process.exit(1); });
