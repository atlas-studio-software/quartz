'use strict';

/*
 * devtools-tab.js -- F12 / Ctrl+Shift+I pressed while the CHROME has focus (the omnibox, the tab
 * strip, an empty part of the window) opens the developer tools of the tab the user is looking at.
 *
 * A key pressed inside a page never reaches the chrome: main.js's guest before-input-event toggles
 * that guest's devtools itself. Before this file, the same key with the chrome focused did nothing at
 * all (app.js let F12 through untouched and nothing else listened), so F12 seemed to work only
 * sometimes. The chrome now asks main for the active tab's devtools by its webContents id.
 *
 * Only ever a <webview> guest hosted by the window that asked: never the chrome's own renderer (its
 * devtools are not a user feature), never another window's tab, never a stale id left behind by a
 * closed tab. Every refusal has a plain reason the chrome shows as a toast.
 */

const NO_PAGE = 'This tab has no page to inspect.';

/**
 * toggleTabDevTools({ wcId, sender, fromId }) -> { ok: true, open } | { ok: false, error }
 *   wcId     the active tab's <webview> webContents id (webview.getWebContentsId())
 *   sender   the webContents that asked (the chrome's renderer, event.sender)
 *   fromId   Electron's webContents.fromId (injected so the harness needs no Electron)
 */
function toggleTabDevTools(o) {
  const { wcId, sender, fromId } = o || {};
  if (!Number.isInteger(wcId)) return { ok: false, error: NO_PAGE };
  let contents = null;
  try { contents = fromId(wcId); } catch { contents = null; }
  try {
    if (!contents || contents.isDestroyed() || contents.getType() !== 'webview') return { ok: false, error: NO_PAGE };
    // Only a guest of the window that asked.
    const host = contents.hostWebContents;
    if (!host || !sender || host.id !== sender.id) return { ok: false, error: NO_PAGE };
    contents.toggleDevTools();
    let open = null;
    try { open = contents.isDevToolsOpened(); } catch { open = null; }
    return { ok: true, open };
  } catch {
    return { ok: false, error: 'The developer tools could not be opened for this tab.' };
  }
}

module.exports = { toggleTabDevTools, NO_PAGE };
