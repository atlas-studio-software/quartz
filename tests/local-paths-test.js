// tests/local-paths-test.js - the public repository names no real user's folder (CLAUDE.md, "Public
// repository": no personal names, local paths or machine details). Every text file in the tree is read;
// a Windows profile path (C:\Users\<name>, C:/Users/<name>, or the dot-separated form an AppID can arrive
// in, c:.users.<name>) may only carry a placeholder for <name>: you, u, someone, user, username, public,
// default, x, runner (CI), an elision (...), an <angle> name or an %ENV% / $env variable.
// CRLF-safe. One summary line: "local-paths: N passed, M failed".
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = process.env.LOCALPATHS_ROOT ? path.resolve(process.env.LOCALPATHS_ROOT) : path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.cloudtest', '.cloudtest-job', 'suite-out', 'dist', 'out']);
const TEXT = /\.(js|cjs|mjs|json|css|html|md|ps1|psm1|cmd|bat|sh|yml|yaml|txt|nsh|svg)$/i;
// runner: the CI machine's own account (GitHub's runners), not a person
const PLACEHOLDERS = new Set(['you', 'u', 'someone', 'user', 'username', 'public', 'default', 'x', 'runner', 'runneradmin']);
// C: then any of \ / . (escaped backslashes included), "users", ONE separator (\, an escaped \\, / or .),
// then the name; so an elision (Users\...\) is not a name
const PROFILE = /\bc:[\\/.]+users(?:\\\\|\\|\/|\.)([A-Za-z0-9_-]+)/gi;

let pass = 0, fail = 0;
function check(cond, name, got) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : '')); }
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), out); }
    else if (TEXT.test(e.name)) out.push(path.join(dir, e.name));
  }
  return out;
}

// the scan's own rule on known lines, so a change to it can't quietly pass everything
{
  const names = (s) => [...s.matchAll(PROFILE)].map((m) => m[1]);
  check(JSON.stringify(names("'c:.users.someone...app.exe'")) === '["someone"]', 'the dot-separated AppID form is read');
  check(JSON.stringify(names('"C:\\\\Users\\\\you"')) === '["you"]', 'an escaped backslash path is read');
  check(JSON.stringify(names('file:///C:/Users/realname/x.html')) === '["realname"]', 'a file URL is read');
  check(names("'C:\\Users\\...\\Spotify.exe'").length === 0 && names('%USERPROFILE%').length === 0, 'an elision and an env variable are not names');
}

const files = walk(ROOT, []);
check(files.length > 100, 'the scan reads the tree', files.length);
const hits = [];
for (const f of files) {
  if (path.basename(f) === 'local-paths-test.js') continue;   // its own examples above
  const lines = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').split('\n');
  lines.forEach((ln, i) => {
    for (const m of ln.matchAll(PROFILE)) {
      if (!PLACEHOLDERS.has(m[1].toLowerCase())) hits.push(path.relative(ROOT, f).replace(/\\/g, '/') + ':' + (i + 1) + ' ' + m[0]);
    }
  });
}
check(hits.length === 0, 'no file names a real user folder (placeholders only)', hits);

console.log('local-paths: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
