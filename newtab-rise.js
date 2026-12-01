/* ============================================================
   newtab-rise.js — does this Home rise? Read before the first paint.

   LOOK.md section 10: "First load only: pieces rise 10 with opacity,
   520, staggered 45. Never replayed when moved." A Home cannot tell the
   window's first Home from a later one by itself, so the chrome says so
   in that one Home's address: app.js homeRiseSrc() puts ?rise=1 on the
   first new-tab guest a window builds, and on no other. This runs in
   <head>, before the stylesheet, so a rising page never paints its
   pieces at rest first: <html data-rise> while they rise (newtab.css),
   never with reduced motion. newtab.js numbers the pieces and takes the
   attribute away once the last one has landed.

   The flag is then taken OUT of the address (as files.js does with
   ?path=): a reload, or a crashed guest rebuilt on the same address,
   never rises again. If the address cannot be replaced, the chrome still
   drops any rise= it is handed back when it builds a guest.
   ============================================================ */

(function () {
  'use strict';

  /**
   * Pure: does a page with this query rise? Only the chrome's exact,
   * single rise=1, and never when the user asks for reduced motion.
   */
  function riseFor(search, reduced) {
    if (reduced) return false;
    if (typeof search !== 'string') return false;
    var params;
    try {
      params = new URLSearchParams(search);
    } catch (err) {
      return false;
    }
    var all = params.getAll('rise');
    return all.length === 1 && all[0] === '1';
  }

  /** Pure: the address without rise=, or null when it has none (nothing to replace). */
  function withoutRise(href) {
    var url;
    try {
      url = new URL(href);
    } catch (err) {
      return null;
    }
    if (!url.searchParams.has('rise')) return null;
    url.searchParams.delete('rise');
    return url.href;
  }

  /* Plain node (tests/home-rise-test.js) loads this file for its rules
     alone: no document, so nothing else runs. */
  if (typeof document === 'undefined') {
    if (typeof module === 'object' && module && module.exports) {
      module.exports = { riseFor: riseFor, withoutRise: withoutRise };
    }
    return;
  }

  var reduced = false;
  try {
    reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (err) {
    reduced = false;
  }

  var rise = riseFor(window.location.search, reduced);
  var clean = withoutRise(window.location.href);
  if (clean) {
    try {
      window.history.replaceState(window.history.state, '', clean);
    } catch (err) {
      /* The address keeps it: a reload of this guest would rise again. The
         chrome drops it from any address it builds a guest on. */
      console.warn('[rise] the address still carries rise=1 (a reload of this page would rise again): ' + (err && err.message || err));
    }
  }
  if (rise) document.documentElement.setAttribute('data-rise', '');
})();
