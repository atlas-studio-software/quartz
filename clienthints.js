'use strict';

/*
 * clienthints.js -- what every outgoing request says about the browser, kept equal to what the page reads.
 *
 * A page can ask who the browser is in two places: the request headers (User-Agent, Sec-CH-UA and the other
 * client hints) and JavaScript (navigator.userAgent, navigator.userAgentData.brands and its high-entropy
 * fullVersionList). Bot checks (Cloudflare's Turnstile among them) compare the two, and a browser whose headers
 * and script disagree is the textbook automated client.
 *
 * Quartz used to rewrite Sec-CH-UA to a hand-made Chrome list ("Chromium", "Google Chrome", "Not_A Brand") and to
 * drop Sec-CH-UA-Full-Version-List, while navigator.userAgentData kept Chromium's own list -- different brands, a
 * different made-up brand, and a hint answered in script but missing on the wire. Nothing changes
 * navigator.userAgentData, so the headers now carry the same brands it does: a header is changed only where it
 * names Electron (that brand entry is taken out; any other header naming Electron is dropped, and a User-Agent
 * naming Electron is replaced with the app's Chrome-only one, as before). Everything else goes out exactly as
 * Chromium wrote it.
 *
 * Pure (no Electron): main.js calls rewrite() from its one onBeforeSendHeaders hook; tests/clienthints-test.js.
 */

const BRAND_LISTS = new Set(['sec-ch-ua', 'sec-ch-ua-full-version-list']);

/** A structured-field brand list ("A";v="1", "B";v="2") without the entries that name Electron. */
function dropElectronBrands(value) {
  const entries = String(value).split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((x) => x.trim()).filter(Boolean);
  const kept = entries.filter((e) => !/^"[^"]*Electron[^"]*"/i.test(e));
  return kept.join(', ');
}

/**
 * The headers to send: `headers` (an object as Electron's onBeforeSendHeaders hands it) changed only where a value
 * names Electron. `userAgent` is the app's Chrome-only User-Agent (main.js chromeOnlyUserAgent). Returns the
 * same object, edited in place.
 */
function rewrite(headers, userAgent) {
  const h = headers || {};
  for (const key of Object.keys(h)) {
    const lower = key.toLowerCase();
    const value = Array.isArray(h[key]) ? h[key].join(' ') : String(h[key] == null ? '' : h[key]);
    if (!/Electron/i.test(value)) continue;
    if (BRAND_LISTS.has(lower)) {
      const kept = dropElectronBrands(value);
      if (kept) h[key] = kept; else delete h[key];
    } else if (lower === 'user-agent') {
      // Corrected rather than dropped: a request with no User-Agent at all is more suspicious, not less.
      h[key] = userAgent;
    } else {
      delete h[key];
    }
  }
  return h;
}

module.exports = { rewrite, dropElectronBrands };
