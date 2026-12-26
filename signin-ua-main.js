'use strict';
/*
 * signin-ua-main.js -- main's half of signin-ua-preload.js: registers it, hands it the app's own User-Agent, and
 * says so when Google's sign-in pages can't be given it.
 *
 * clienthints.js decides which requests carry that User-Agent; this makes the page's script agree. If this half
 * can't start, the header is still sent (it is what Google's sign-in reads first), the page's script keeps the
 * Chrome-only string, and the user is told once that sign-in may be refused, and why (settings.js).
 */
const path = require('path');

const PRELOAD_FILE = path.join(__dirname, 'signin-ua-preload.js');

/** opts: { session, ipcMain, isChromeSender, send, log, ownUserAgent } */
function create(opts) {
  let trouble = '';

  function fail(reason) {
    if (trouble) return;   // the first reason is the one worth reading; never one line per page
    trouble = "Google's sign-in pages may refuse Quartz: " + reason + '.';
    try { opts.log('[signin-ua] ' + trouble); } catch (err) { /* the log is not the app */ }
    try { opts.send('signin-ua:trouble', trouble); } catch (err) { /* no window yet: it asks at startup */ }
  }

  /** Before the first window: a session preload only reaches documents made after it is registered. */
  function start() {
    // Answered even when there is nothing to say, because the preload waits for the answer.
    opts.ipcMain.on('signin-ua:read', (event) => { event.returnValue = opts.ownUserAgent || ''; });
    opts.ipcMain.on('signin-ua:failed', (event, reason) => {
      if (!event || opts.isChromeSender(event)) return;
      fail((typeof reason === 'string' && reason.replace(/[^\x20-\x7e]/g, '').slice(0, 80)) || 'the page script could not be set up');
    });
    opts.ipcMain.handle('signin-ua:state', (event) => (opts.isChromeSender(event) ? trouble : ''));
    if (!opts.ownUserAgent) { fail('this build has no User-Agent of its own to send them'); return; }
    const s = opts.session && opts.session.defaultSession;
    if (!s || typeof s.registerPreloadScript !== 'function') { fail('this Electron cannot add a page script'); return; }
    try {
      s.registerPreloadScript({ id: 'quartz-signin-ua', type: 'frame', filePath: PRELOAD_FILE });
    } catch (err) {
      fail('the page script could not be added (' + ((err && err.message) || err) + ')');
    }
  }

  return { start, trouble: () => trouble };
}

module.exports = { create, PRELOAD_FILE };
