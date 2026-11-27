'use strict';

/*
 * safehost.js -- the host of a URL, for a log line.
 *
 * A request URL can carry a secret in its query string (an API key, a session token), so a log
 * line names the host and never the whole URL. safeHost(u) returns `new URL(u).host`, or '?' for
 * anything that is not a URL with a host (undefined, junk, an object whose toString throws). It
 * never throws: it is called from inside catch blocks, where a second exception would lose the
 * first and could stall the request it was reporting on. Pure node, no Electron
 * (tests/safehost-test.js).
 */

function safeHost(u) {
  try {
    if (typeof u !== 'string' || !u) return '?';
    const host = new URL(u).host;
    return host || '?';
  } catch (err) {
    return '?';
  }
}

module.exports = { safeHost };
