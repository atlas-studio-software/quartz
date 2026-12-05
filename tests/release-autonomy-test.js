'use strict';
/*
 * release-autonomy-test.js -- where the release tools look for the studio's autonomy mode
 * (tools/release-lib.js autonomyFor). The public code names no folder of its own: the folder comes
 * from the caller's option, QUARTZ_GATE_AUTONOMY_DIR, or `git config quartz.autonomyDir` ("none" =
 * no autonomy mode). Nothing set is not OFF: release-gate --send and release-rollback --send refuse.
 * Pure node: a fake runner answers git, temp folders hold mode.json. Nothing leaves the machine.
 *
 *   node tests/release-autonomy-test.js        -> "release-autonomy-test: N passed, M failed"
 *   RELEASE_TOOLS_DIR=<folder with release-lib.js, release-gate.js, release-rollback.js> runs it
 *   against other sources (the fail-first run).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TOOLS = process.env.RELEASE_TOOLS_DIR ? path.resolve(process.env.RELEASE_TOOLS_DIR) : path.join(__dirname, '..', 'tools');
delete process.env.QUARTZ_GATE_AUTONOMY_DIR;

let pass = 0, fail = 0;
function check(cond, label, detail) {
  if (cond) { pass++; console.log('PASS ' + label); }
  else { fail++; console.log('FAIL ' + label + (detail === undefined ? '' : '  ' + JSON.stringify(detail).slice(0, 400))); }
}
function src(name) { return fs.readFileSync(path.join(TOOLS, name), 'utf8').replace(/\r\n/g, '\n'); }

/** A runner that answers only `git config --get quartz.autonomyDir` and records every call. */
function fakeSh(answer) {
  const calls = [];
  const sh = async (cmd, args, o) => {
    calls.push([cmd].concat(args || []).join(' '));
    if (cmd === 'git' && (args || []).join(' ') === 'config --get quartz.autonomyDir') {
      return answer == null ? { code: 1, stdout: '', stderr: '' } : { code: 0, stdout: answer + '\n', stderr: '' };
    }
    return { code: 99, stdout: '', stderr: 'the fake runner was not told about: ' + cmd + ' ' + (args || []).join(' ') };
  };
  sh.calls = calls;
  return sh;
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'quartz-release-autonomy-test-'));
function modeDir(name, mode) {
  const d = path.join(TMP, name);
  fs.mkdirSync(d, { recursive: true });
  const policy = Buffer.from('{"v":1}\n');
  fs.writeFileSync(path.join(d, 'policy.json'), policy);
  fs.writeFileSync(path.join(d, 'mode.json'), JSON.stringify(Object.assign({ on: true, length: { kind: 'open' }, policySha: crypto.createHash('sha256').update(policy).digest('hex') }, mode)));
  return d;
}
const ON = modeDir('on', {});
const PAUSED = modeDir('paused', { paused: 'test' });
const EMPTY = path.join(TMP, 'empty');
fs.mkdirSync(EMPTY, { recursive: true });

(async () => {
  // 1. The public source names no private folder and no home-relative default.
  const lib = src('release-lib.js');
  check(!/homedir\(\)/.test(lib), 'release-lib.js builds no default folder from the home directory');

  let L;
  try { L = require(path.join(TOOLS, 'release-lib.js')); } catch (e) { L = {}; }
  check(!('AUTONOMY_DIR' in L), 'release-lib exports no default autonomy folder');
  check(typeof L.autonomyFor === 'function', 'release-lib exports autonomyFor');
  if (typeof L.autonomyFor !== 'function') { finish(); return; }

  // 2. Nothing set: UNSET, with the one line that fixes it; git config was asked in the given folder.
  {
    const sh = fakeSh(null);
    const a = await L.autonomyFor(undefined, sh, TMP, Date.now());
    check(a.state === 'UNSET', 'nothing set: state UNSET, not OFF', a);
    check(/git config quartz\.autonomyDir/.test(a.why) && /none/.test(a.why), 'nothing set: the reason says how to set it, and "none"', a.why);
    check(sh.calls.length === 1 && sh.calls[0] === 'git config --get quartz.autonomyDir', 'nothing set: asks git config once', sh.calls);
  }
  // 3. git config "none": OFF.
  {
    const a = await L.autonomyFor(undefined, fakeSh('none'), TMP, Date.now());
    check(a.state === 'OFF' && a.dir === '', 'git config none: OFF', a);
  }
  // 4. git config names a folder: its mode is read (ON, PAUSED; an empty folder is OFF).
  {
    const a = await L.autonomyFor(undefined, fakeSh(ON), TMP, Date.now());
    check(a.state === 'ON' && a.dir === ON && a.from === 'git config quartz.autonomyDir', 'git config folder with mode ON: ON', a);
    const b = await L.autonomyFor(undefined, fakeSh(PAUSED), TMP, Date.now());
    check(b.state === 'PAUSED', 'git config folder with mode PAUSED: PAUSED', b);
    const c = await L.autonomyFor(undefined, fakeSh(EMPTY), TMP, Date.now());
    check(c.state === 'OFF', 'git config folder with no mode.json: OFF', c);
  }
  // 5. The environment wins over git config, and git is then not asked.
  {
    process.env.QUARTZ_GATE_AUTONOMY_DIR = ON;
    const sh = fakeSh(EMPTY);
    const a = await L.autonomyFor(undefined, sh, TMP, Date.now());
    check(a.state === 'ON' && a.from === 'QUARTZ_GATE_AUTONOMY_DIR' && sh.calls.length === 0, 'QUARTZ_GATE_AUTONOMY_DIR wins, git not asked', { a, calls: sh.calls });
    // 6. The option wins over both.
    const b = await L.autonomyFor(PAUSED, fakeSh(EMPTY), TMP, Date.now());
    check(b.state === 'PAUSED' && b.from === 'option', 'the option wins over the environment', b);
    delete process.env.QUARTZ_GATE_AUTONOMY_DIR;
  }

  // 7. release-rollback --send with nothing set refuses before anything else runs.
  {
    let R = null;
    try { R = require(path.join(TOOLS, 'release-rollback.js')); } catch (e) { R = null; }
    const sh = fakeSh(null);
    const lines = [];
    let r = null;
    try {
      r = await R.rollback({ cwd: TMP, bad: 'v0.1.2', send: true, sh, say: (l) => lines.push(l), sleep: async () => {}, fetch: async () => { throw new Error('the feed must not be read'); }, now: () => Date.now() });
    } catch (e) { r = { result: 'threw', why: e.message }; }
    check(r && r.result === 'refused' && /quartz\.autonomyDir/.test(r.why || ''), 'rollback --send, nothing set: refused, saying how to set it', r);
    check(sh.calls.length === 1, 'rollback --send, nothing set: nothing ran but the git config read', sh.calls);
  }

  // 8. release-gate --send uses the same answer and refuses on UNSET (source check; the gate's full
  //    path is driven by tests/release-gate-test.js with QUARTZ_GATE_AUTONOMY_DIR set).
  {
    const g = src('release-gate.js');
    const send = g.slice(g.indexOf('async function send('));
    check(/L\.autonomyFor\(/.test(send) && /state === 'UNSET'\) return refuse\(/.test(send), 'release-gate --send refuses when nothing says where the mode lives');
    const on = send.indexOf("state === 'UNSET'"), first = send.indexOf("sh('gh'");
    check(on > 0 && first > on, 'release-gate --send checks the mode before any gh call');
  }

  finish();
})();

function finish() {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* temp */ }
  console.log('release-autonomy-test: ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
}
