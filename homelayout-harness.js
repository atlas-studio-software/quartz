// homelayout-harness.js - pure-node test for homelayout.js's default Home (run: node homelayout-harness.js).
// The default Home is every piece on (the approved design's, and what the page draws from its markup);
// a Home someone customised keeps exactly what they chose; free placement (v2) is unchanged, and a
// piece at the default arrangement's 12px gutter is never nudged by it (Customize keeps it in place). One summary line: "homelayout: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');
const HL = require('./homelayout');

let pass = 0, fail = 0;
function check(ok, what, detail) {
  if (ok) pass++;
  else { fail++; console.log('FAIL ' + what + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

const ids = HL.PIECES.map((p) => p.id);
const d = HL.defaults();
const shown = ids.filter((id) => d.hidden.indexOf(id) < 0);
check(shown.join() === ids.join() && d.hidden.length === 0, 'default Home: every piece on (the page draws them all from its markup)', d.hidden);
check(d.v === 2 && Array.isArray(d.place) && d.place.length === 0, 'the default is still free placement v2, nothing moved');
check(HL.PIECES.find((p) => p.id === 'clock').column === 'left' && HL.PIECES.find((p) => p.id === 'markets').column === 'right'
  && HL.PIECES.find((p) => p.id === 'search').column === 'centre', 'Clock left, Search centre, Markets right');
check(ids.length === 10, 'all ten pieces still exist (Customize can show any of them)');

check(JSON.stringify(HL.sanitize(null)) === JSON.stringify(d), 'nothing stored = the default Home');
check(HL.isDefault(null) && HL.toStored(HL.defaults()) === null, 'the default is stored as null, as before');
const all = HL.sanitize({ v: 2, hidden: [], place: [] });
check(all.hidden.length === 0 && HL.isDefault(all) && HL.toStored(all) === null, 'a stored Home with nothing hidden and nothing moved is the default (stored as null)', all);
const four = HL.sanitize({ v: 2, hidden: ['media', 'saved', 'links', 'stats', 'apps', 'session'], place: [] });
check(four.hidden.length === 6 && !HL.isDefault(four) && HL.toStored(four) !== null, 'a Home with pieces switched off is kept as a choice', four);
const mine = HL.sanitize({ v: 2, hidden: ['markets'], place: [{ id: 'clock', h: 'l', x: 40, v: 't', y: 30 }] });
check(mine.hidden.join() === 'markets' && mine.place.length === 1 && mine.place[0].id === 'clock', 'a customised Home: exactly its hidden list and places', mine);
check(HL.sanitize('junk').hidden.join() === d.hidden.join() && HL.sanitize([1, 2]).hidden.join() === d.hidden.join(), 'junk stored = the default Home');
const reset = HL.apply(mine, { op: 'reset' });
check(reset.ok && HL.isDefault(reset.layout), 'Reset brings the new default back');

// The default arrangement at 1536x764 (the page under the chrome): the rails sit at the Home's 12px
// gutter (24px from the top), and arrange() must take every piece exactly where the flow put it.
const page = { width: 1536, height: 764 };
const flow = [
  { id: 'clock', width: 296, height: 121, want: { left: 12, top: 24 } },
  { id: 'media', width: 296, height: 80, want: { left: 12, top: 161 } },
  { id: 'session', width: 296, height: 211, want: { left: 1228, top: 161 } },
  { id: 'markets', width: 296, height: 364, want: { left: 1228, top: 388 } },
  { id: 'apps', width: 640, height: 116, want: { left: 448, top: 494 } },
];
const laid = HL.arrange(flow, page, { reach: HL.REACH });
check(laid.ok && laid.nudged.length === 0, 'the default arrangement at the 12px gutter is not nudged (Customize keeps every piece in place)', laid.nudged);
check(HL.MARGIN === 12 && HL.MARGIN_TOP >= 17, 'the margins: 12px at the sides and foot (the gutter), room for the name tag at the top', [HL.MARGIN, HL.MARGIN_TOP]);
const top = HL.clampRect({ left: 400, top: 0, width: 100, height: 50 }, page);
check(top.top === HL.MARGIN_TOP && top.left === 400, 'a piece dragged to the top keeps its tag on the page', top);

const css = fs.readFileSync(path.join(__dirname, 'newtab.css'), 'utf8');
check(/@media \(max-width: 1023px\) \{\s*body \{ --home-fold: 1; \}/.test(css), 'the Home folds to one column only below 1024px');
check(!/@media \(max-width: 1295px\) \{\s*body \{ --home-fold: 1; \}/.test(css), 'not at 1295px any more (three columns down to 1024)');
check(/\.home-box-x \{\s*right: 0;/.test(css), 'the edit box\'s x sits inside the box\'s corner (never past the window\'s edge)');
check(/^\.links:empty \{ display: none; \}/m.test(css) && !/is-editing\) \.links:empty/.test(css), 'an empty chips row takes no room in Customize either (no 16px shift of the column)');

console.log('homelayout: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
