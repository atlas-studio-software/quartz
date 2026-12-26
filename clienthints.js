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
 * GOOGLE'S SIGN-IN IS THE ONE EXCEPTION. A User-Agent that says plain Chrome is a claim Google's sign-in page checks
 * against the rest of the browser, and an Electron browser fails that check: after the email step it answers
 * "Couldn't sign you in. This browser or app may not be secure." So a page open on Google's sign-in hosts, and
 * nothing else, sends those hosts the app's OWN User-Agent, which names both the app and Electron (presentAsSelf()).
 * That claims less, not more, and Chromium's hints go out exactly as written. The page's script reads the same
 * string (signin-ua-preload.js), but only in a tab's or popup's top frame, so only top-frame requests get it
 * (isSignInPage()): a Google frame inside another page keeps the Chrome-only string in both places.
 *
 * Pure (no Electron): main.js calls apply() from its one onBeforeSendHeaders hook; tests/clienthints-test.js.
 */

const BRAND_LISTS = new Set(['sec-ch-ua', 'sec-ch-ua-full-version-list']);

/** The hosts that run Google's sign-in page. Exact names: never a suffix match a look-alike host could meet. */
const GOOGLE_SIGN_IN_HOSTS = new Set(['accounts.google.com', 'accounts.youtube.com']);

/** Is this request going to Google's sign-in, over https? Runs on every request, so the cheap test comes first. */
function isGoogleSignIn(url) {
  const s = String(url || '');
  if (!s.startsWith('https://accounts.')) return false;
  try { return GOOGLE_SIGN_IN_HOSTS.has(new URL(s).hostname); } catch (err) { return false; }
}

/**
 * Is this request made by a page open on Google's sign-in, to Google's sign-in? `details` is what Electron's
 * onBeforeSendHeaders hands over. True for opening the page (or a redirect landing on it) and for what the page's
 * own top frame then asks those hosts for; false for a frame inside a page, a worker, or a frame already gone.
 */
function isSignInPage(details) {
  if (!details || !isGoogleSignIn(details.url)) return false;
  if (details.resourceType === 'mainFrame') return true;
  try {
    const frame = details.frame;
    return !!frame && !frame.parent && isGoogleSignIn(frame.url);
  } catch (err) { return false; }
}

/** Put the app's own User-Agent on a request that carries one; every other header is left as Chromium wrote it. */
function presentAsSelf(headers, ownUserAgent) {
  const h = headers || {};
  for (const key of Object.keys(h)) if (key.toLowerCase() === 'user-agent') h[key] = ownUserAgent;
  return h;
}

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

/**
 * The one entry point: what this request (Electron's `details`) says about the browser. `ids.own` is the app's unedited User-Agent and
 * `ids.chromeOnly` the one every other site gets. With no usable `own` the Chrome-only one is sent everywhere
 * (main.js logs that at startup).
 */
function apply(details, headers, ids) {
  if (ids.own && isSignInPage(details)) return presentAsSelf(headers, ids.own);
  return rewrite(headers, ids.chromeOnly);
}

module.exports = { apply, rewrite, dropElectronBrands, isGoogleSignIn, isSignInPage, presentAsSelf, GOOGLE_SIGN_IN_HOSTS };
