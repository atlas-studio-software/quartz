'use strict';
/*
 * signin-ua-preload.js -- on Google's sign-in pages, navigator.userAgent says what the User-Agent header says.
 *
 * Quartz tells every site it is plain Chrome, and Google's sign-in refuses a browser that says so and is not. On
 * the hosts below the request header therefore carries the app's own User-Agent, naming Quartz and Electron
 * (clienthints.js). This file gives the page's script the same string, in navigator.userAgent and
 * navigator.appVersion, so the two never disagree. navigator.userAgentData is left alone: it already says what the
 * Sec-CH-UA headers say ("Chromium").
 *
 * It claims LESS than the Chrome-only string does, and it is not disguised: the two properties become ordinary
 * getters. Nothing else on the page is read or changed.
 *
 * Registered by signin-ua-main.js as a SESSION preload (type 'frame'), like drm-preload.js. It runs in the isolated
 * world and in a tab's or popup's TOP frame only (main.js pins nodeIntegrationInSubFrames off), so a Google frame
 * inside another page keeps the Chrome-only string in its script; clienthints.js sends that frame's requests with
 * the Chrome-only header too. Workers also keep the Chrome-only string.
 *
 * A sandboxed preload can't load clienthints.js, so HOSTS is a copy of its GOOGLE_SIGN_IN_HOSTS;
 * tests/clienthints-test.js keeps the two the same.
 */
const { ipcRenderer, contextBridge } = require('electron');

const HOSTS = ['accounts.google.com', 'accounts.youtube.com'];

function onSignInPage() {
  try { return window === window.top && location.protocol === 'https:' && HOSTS.includes(location.hostname); } catch (err) { return false; }
}

/* Runs in the page's own world, before any page script: self-contained, no names from this file. */
function presentAsSelf(ua) {
  try {
    const proto = Navigator.prototype;
    const values = { userAgent: ua, appVersion: ua.replace(/^Mozilla\//, '') };
    const names = Object.keys(values);
    const was = names.map((name) => Object.getOwnPropertyDescriptor(proto, name));
    if (was.some((d) => !d || typeof d.get !== 'function' || !d.configurable)) return 'navigator.userAgent cannot be changed here';
    names.forEach((name, i) => {
      Object.defineProperty(proto, name, { get() { return values[name]; }, set: was[i].set, enumerable: was[i].enumerable, configurable: true });
    });
    return navigator.userAgent === ua ? 'ok' : 'the page still reads another User-Agent';
  } catch (err) {
    return 'the page script could not be set up';
  }
}

if (onSignInPage()) {
  let result = '';
  try {
    // Sync on purpose: the answer has to be there before the page's first script. Two hosts, one small string.
    const ua = ipcRenderer.sendSync('signin-ua:read');
    if (typeof ua !== 'string' || !ua) result = 'no User-Agent to show the page';
    else if (typeof contextBridge.executeInMainWorld !== 'function') result = 'this Electron cannot reach the page script';
    else result = String(contextBridge.executeInMainWorld({ func: presentAsSelf, args: [ua] }));
  } catch (err) {
    result = 'the page script could not be reached';
  }
  if (result !== 'ok') {
    try { ipcRenderer.send('signin-ua:failed', result.slice(0, 80)); } catch (err) { /* the page is going away */ }
  }
}
