// tests/tab-motion-pin-test.js - the tab row's animations stay EXACTLY as they were (the user's rule: "don't
// remove it, just fix the problem"). The tab highlight fixes (follow a drag, the clip, the scroll track) may
// add layers around the highlight but never touch the motion itself. Pinned, byte for byte, as they were
// at the commit before those fixes:
//   - the highlight's 320 ms slide and its easing (.tab-ind, .tab-ul, the .instant snap class, the
//     reduced-motion fallback, --isl-ease-lift and the tokens under it);
//   - the FLIP (islands.js indMove) and the underline under the words (underlineX, its 16 px);
//   - the tab body's lift-in and sink (the isl-* keyframes, the #views animation rules, app.js's
//     SINK_MS, .isl-leaving and data-swap) and their tokens;
//   - the chips' own drag motion (.tab.dragging, .tab.drag-shift) and the new chip's arrival (.is-born).
// CRLF-safe (sources are read with \r\n as \n). One summary line: "tab-motion-pin: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');

/** The pinned pieces of a tree; read(file) -> its text with LF line ends. */
function pieces(read) {
  const isl = read('islands.css'), tok = read('tokens.css'), chrome = read('chrome.css');
  const js = read('islands.js'), app = read('app.js');
  const rule = (css, sel) => { const i = css.indexOf('\n' + sel + ' {'); return i < 0 ? null : css.slice(i + 1, css.indexOf('}', i) + 1); };
  const line = (text, re) => { const m = text.match(re); return m ? m[0] : null; };
  const decl = (css, name) => { const i = css.indexOf('  ' + name + ':'); return i < 0 ? null : css.slice(i, css.indexOf(';', i) + 1); };
  const fn = (src, name) => { const i = src.indexOf('  function ' + name + '('); return i < 0 ? null : src.slice(i, src.indexOf('\n  }\n', i) + 4); };
  const between = (text, a, b) => { const i = text.indexOf(a), j = text.indexOf(b, i); return i < 0 || j < 0 ? null : text.slice(i, j); };
  return {
    'islands.css .tab-ind': rule(isl, '.tab-ind'),
    'islands.css .tab-ul': rule(isl, '.tab-ul'),
    'islands.css .instant': line(isl, /\.tab-ind\.instant, \.tab-ul\.instant \{[^}]*\}/),
    'islands.css reduced motion': line(isl, /@media \(prefers-reduced-motion: reduce\) \{\n  \.tab-ind, \.tab-ul \{ transition: none; \}/),
    'islands.css --isl-ease-lift': decl(isl, '--isl-ease-lift'),
    'islands.css lift-in and sink': between(isl, '@keyframes isl-lift-move', '\n@media (prefers-reduced-motion'),
    'tokens.css --m-ease-lift': decl(tok, '--m-ease-lift'),
    'tokens.css --m-ease-look': decl(tok, '--m-ease-look'),
    'tokens.css --m-lift-fade': decl(tok, '--m-lift-fade'),
    'tokens.css --m-lift-fade-delay': decl(tok, '--m-lift-fade-delay'),
    'tokens.css --m-lift-move': decl(tok, '--m-lift-move'),
    'tokens.css --m-lift-move-delay': decl(tok, '--m-lift-move-delay'),
    'tokens.css --m-sink-fade': decl(tok, '--m-sink-fade'),
    'tokens.css --m-sink-move': decl(tok, '--m-sink-move'),
    'tokens.css --m-dur-xs': decl(tok, '--m-dur-xs'),
    'tokens.css --m-spring': decl(tok, '--m-spring'),
    'tokens.css --dur-slow': decl(tok, '--dur-slow'),
    'tokens.css --ease': decl(tok, '--ease'),
    'chrome.css .tab.dragging': rule(chrome, '.tab.dragging'),
    'chrome.css .tab.drag-shift': line(chrome, /\.tab\.drag-shift \{[^}]*\}/),
    'chrome.css .is-born': between(chrome, '@keyframes q-tab-born-move', '\n\n'),
    'islands.js indMove': fn(js, 'indMove'),
    'islands.js underlineX': fn(js, 'underlineX'),
    'islands.js UL_W': line(js, /var UL_W = 16;/),
    'islands.js the slide is committed then run': line(js, /    void ind\.offsetWidth;[^\n]*\n    ind\.classList\.remove\('instant'\);\n    ul\.classList\.remove\('instant'\);\n    ind\.style\.transform = mv\.end;\n    ul\.style\.transform = ulEnd;/),
    'app.js SINK_MS': line(app, /const SINK_MS = .*/),
    'app.js data-swap': line(app, /viewsEl\.dataset\.swap = home \? 'lift' : 'fade';/),
    'app.js isl-leaving': line(app, /tab\.viewEl\.classList\.add\('isl-leaving'\);\n\s*sinking = \{ tab, el: tab\.viewEl, timer: setTimeout\(finishSink, SINK_MS\) \};/),
  };
}

const EXPECTED = require('./tab-motion-pin.json');

if (require.main === module) {
  const ROOT = process.env.TABIND_ROOT ? path.resolve(process.env.TABIND_ROOT) : path.join(__dirname, '..');
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  let pass = 0, fail = 0;
  const got = pieces(read);
  for (const k of Object.keys(EXPECTED)) {
    const ok = EXPECTED[k] != null && got[k] === EXPECTED[k];
    if (ok) { pass++; console.log('PASS ' + k + ' unchanged'); }
    else { fail++; console.log('FAIL ' + k + ' changed  got: ' + JSON.stringify(got[k]) + '  pinned: ' + JSON.stringify(EXPECTED[k])); }
  }
  const missing = Object.keys(got).filter((k) => !(k in EXPECTED));
  if (missing.length) { fail++; console.log('FAIL pieces with no pin: ' + JSON.stringify(missing)); } else pass++;
  console.log('tab-motion-pin: ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
}

module.exports = { pieces };
