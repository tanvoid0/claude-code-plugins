#!/usr/bin/env node
// Stop gate: a turn that changed files does not end until the project's check
// passes, or until it has failed twice in a row and the user is told.
//
// "Done" is the claim an unattended run makes most often and checks least. A
// check that runs at every stop turns the claim into evidence, and a failure
// goes straight back to the model with the output, instead of to the user an
// hour later.
//
// Opt-in, per project: .claude/flow.json  { "check": "npm test", "timeout": 300 }
//
// A command named in a repo file and run without a prompt is a way for any
// cloned repo to run code on your machine. So the gate runs a check only after
// you have trusted that exact command for that exact repo, once:
//   node gate.js trust        (from the repo; prints what it trusts)
// Change the command, flow.json or a script the check goes through, and it has
// to be trusted again. Tests and sources are not covered: they are code too.
// Trust lives in ~/.claude/flow-trust.json, outside any repo.
//
//   node gate.js start   SessionStart: remember how the tree looked
//   node gate.js stop    Stop: run the check if the tree changed since then
//
// Never throws into a session: any internal failure lets the stop through.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const HOME = process.env.FLOW_HOME || path.join(os.homedir(), '.claude');
const STATE_DIR = path.join(HOME, 'flow-state');
const TRUST = path.join(HOME, 'flow-trust.json');
const TAIL = 40;
const MAX_BLOCKS = 2;

function git(cwd, args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 << 20 });
  } catch { return null; }
}

function rootOf(cwd) {
  const r = git(cwd, ['rev-parse', '--show-toplevel']);
  return r ? r.trim() : null;
}

function config(root) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(root, '.claude', 'flow.json'), 'utf8'));
    if (!c || typeof c.check !== 'string' || !c.check.trim()) return null;
    const t = Number(c.timeout);
    return { check: c.check.trim(), timeout: t > 0 ? Math.min(t, 590) : 300 };
  } catch { return null; }
}

const ENTRY = /^(package\.json|pyproject\.toml|composer\.json|(gnu)?makefile|\.?justfile|taskfile(\.dist)?\.ya?ml)$/i;
// cmd.exe looks in the folder before PATH, so there `npm` means the repo's npm.cmd.
const EXTS = ['', ...(process.env.PATHEXT || '').toLowerCase().split(';').filter(Boolean)];

// What a check goes through besides its own text, as [file, hash]: a pull request
// that rewrites the "test" script changes what a trusted `npm test` runs.
function covered(root, check) {
  const top = path.resolve(root);
  const dirs = [top];   // the root, then any folder the command names, so `cd web && ./ci.sh` is followed
  const files = new Set([path.join(top, '.claude', 'flow.json')]);
  // A redirect target is the check's output, not something it runs.
  for (const word of check.replace(/>>?\s*[^\s;&|]+/g, ' ').match(/"[^"]*"|'[^']*'|[^\s"'=;&|<>()]+/g) || []) {
    for (const d of [...dirs]) {
      for (const ext of EXTS) {
        const p = path.resolve(d, word.replace(/["']/g, '') + ext);
        try {
          const s = fs.statSync(p);
          if (s.isFile()) files.add(p); else if (s.isDirectory() && !dirs.includes(p)) dirs.push(p);
        } catch { /* not a path */ }
      }
    }
  }
  for (const d of dirs) {
    try { for (const n of fs.readdirSync(d)) if (ENTRY.test(n)) files.add(path.join(d, n)); } catch { /* unreadable */ }
  }
  const out = [];
  for (const f of [...files].sort()) {
    let body;
    try { body = fs.readFileSync(f); } catch { continue; }
    if (path.basename(f) === 'package.json') {
      try { body = JSON.stringify(JSON.parse(body).scripts || {}); } catch { /* not JSON: all of it counts */ }
    }
    out.push([path.relative(top, f).replace(/\\/g, '/'), crypto.createHash('sha256').update(body).digest('hex')]);
  }
  return out;
}

const key = (root, check) => crypto.createHash('sha256').update(`${path.resolve(root).toLowerCase()}\0${check}\0${JSON.stringify(covered(root, check))}`).digest('hex');

function trusted(root, check) {
  try { return JSON.parse(fs.readFileSync(TRUST, 'utf8')).includes(key(root, check)); } catch { return false; }
}

function trust(root, check) {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(TRUST, 'utf8')); } catch { /* first one */ }
  if (!Array.isArray(list)) list = [];
  const k = key(root, check);
  if (!list.includes(k)) list.push(k);
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(TRUST, JSON.stringify(list));
}

// What the working tree looks like: HEAD, plus every changed or untracked
// path with its size and mtime. Cheap, and it sees edits made through the
// shell as well as through Edit and Write.
function fingerprint(root) {
  const head = git(root, ['rev-parse', 'HEAD']) || '';
  const status = git(root, ['status', '--porcelain', '-z', '-uall']);   // -z: paths as they are, never quoted
  if (status === null) return null;
  const h = crypto.createHash('sha1').update(head).update(status);
  const fields = status.split('\0').filter(Boolean);
  const paths = [];
  for (let i = 0; i < fields.length; i++) {
    paths.push(fields[i].slice(3));
    if (/[RC]/.test(fields[i].slice(0, 2))) i++;   // a rename carries the old path in a second field
  }
  for (const p of paths.slice(0, 3000)) {
    try { const s = fs.statSync(path.join(root, p)); h.update(`${p}:${s.size}:${s.mtimeMs}`); } catch { h.update(`${p}:gone`); }
  }
  return h.digest('hex');
}

function stateFile(id) { return path.join(STATE_DIR, `${String(id).replace(/[^\w.-]/g, '_')}.json`); }
function load(id) {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(id), 'utf8'));
    const str = (v) => (typeof v === 'string' ? v : null);
    return { clean: str(s.clean), failed: str(s.failed), blocks: Number(s.blocks) || 0, warned: !!s.warned };
  } catch { return { clean: null, failed: null, blocks: 0, warned: false }; }
}
function save(id, s) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(stateFile(id), JSON.stringify(s));
}

function tail(text, n = TAIL) {
  const lines = String(text || '').replace(/\r/g, '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trimEnd().split('\n');
  return (lines.length > n ? [`…${lines.length - n} lines above`, ...lines.slice(-n)] : lines).join('\n').slice(-6000);
}

function runCheck(root, cfg) {
  const r = spawnSync(cfg.check, { cwd: root, shell: true, encoding: 'utf8', timeout: cfg.timeout * 1000, maxBuffer: 32 << 20, windowsHide: true });
  if (r.error && r.error.code === 'ETIMEDOUT') return { pass: false, why: `timed out after ${cfg.timeout}s`, out: `${r.stdout || ''}${r.stderr || ''}` };
  return { pass: r.status === 0, why: `exit ${r.status}`, out: `${r.stdout || ''}${r.stderr || ''}` };
}

// Returns the hook's JSON output, or null to let the stop through silently.
function onStop(ev, run = runCheck) {
  const root = rootOf(ev.cwd || process.cwd());
  if (!root) return null;
  const cfg = config(root);
  if (!cfg) return null;
  const st = load(ev.session_id);

  if (!trusted(root, cfg.check)) {
    if (st.warned) return null;
    st.warned = true;
    save(ev.session_id, st);
    return { systemMessage: `flow: .claude/flow.json asks to run \`${cfg.check}\` whenever a turn that changed files ends. ` +
      `It will not run until you trust it, and again after flow.json or a script it goes through changes: ` +
      `from the repo, run node "${__filename}" trust` };
  }
  st.warned = false;   // trusted now, so a later change is announced again

  // A fresh turn from the user resets the count; a continuation forced by this
  // gate does not, which is what bounds the loop.
  if (!ev.stop_hook_active) st.blocks = 0;

  const fp = fingerprint(root);
  // Nothing changed since it last passed, or since a failure the user has been told about.
  if (fp && (fp === st.clean || fp === st.failed)) { save(ev.session_id, st); return null; }

  const res = run(root, cfg);
  if (res.pass) {
    st.clean = fingerprint(root);   // after the check, which may itself write files
    st.failed = null;
    st.blocks = 0;
    save(ev.session_id, st);
    return null;
  }

  st.blocks += 1;
  if (st.blocks > MAX_BLOCKS) st.failed = fingerprint(root);   // reported below
  save(ev.session_id, st);
  if (st.blocks > MAX_BLOCKS) {
    return { systemMessage: `flow: \`${cfg.check}\` still fails (${res.why}) after ${MAX_BLOCKS} attempts to fix it; the turn ended anyway. ` +
      `It runs again once a file changes.` };
  }
  return {
    decision: 'block',
    reason: `The project check \`${cfg.check}\` fails (${res.why}) with this turn's changes. Last lines:\n\n${tail(res.out)}\n\n` +
      `Fix the cause and finish. If the failure is not caused by this work, say so to the user, with the evidence, and stop.`,
  };
}

// SessionStart: the baseline is the tree as the session found it, so a repo
// that was already dirty does not cost a check on a turn that changed nothing.
function onStart(ev) {
  const root = rootOf(ev.cwd || process.cwd());
  if (!root || !config(root)) return;
  const st = load(ev.session_id);
  if (st.clean === null) { st.clean = fingerprint(root); save(ev.session_id, st); }
}

function selftest() {
  const assert = require('assert');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flow-gate-')));
  process.env.FLOW_HOME = tmp;   // read at load time; re-require so the paths follow
  delete require.cache[require.resolve(__filename)];
  const g = require(__filename);
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  const sh = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore' });
  try {
    sh('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
    sh('add', 'a.txt');
    sh('-c', 'user.email=t@e.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init');
    const ev = { session_id: 's1', cwd: repo, stop_hook_active: false };
    let runs = 0, pass = true;
    const fake = () => { runs++; return pass ? { pass: true, why: 'exit 0', out: '' } : { pass: false, why: 'exit 1', out: 'line\n'.repeat(100) + 'FAILED: thing' }; };

    assert.strictEqual(g.onStop(ev, fake), null, 'no flow.json: silent');
    fs.writeFileSync(path.join(repo, '.claude', 'flow.json'), JSON.stringify({ check: 'npm test' }));

    let out = g.onStop(ev, fake);
    assert.ok(out && /trust/.test(out.systemMessage) && !out.decision, 'untrusted: tells the user, never blocks');
    assert.strictEqual(g.onStop(ev, fake), null, 'and only once per session');
    assert.strictEqual(runs, 0, 'an untrusted command never runs');

    g.trust(repo, 'npm test');
    g.onStart({ session_id: 's2', cwd: repo });
    const ev2 = { session_id: 's2', cwd: repo, stop_hook_active: false };
    assert.strictEqual(g.onStop(ev2, fake), null, 'nothing changed since the session started: no check');
    assert.strictEqual(runs, 0);

    fs.writeFileSync(path.join(repo, 'a.txt'), 'changed');
    assert.strictEqual(g.onStop(ev2, fake), null, 'changed and passing: through');
    assert.strictEqual(runs, 1);
    assert.strictEqual(g.onStop(ev2, fake), null, 'unchanged since it passed: no second run');
    assert.strictEqual(runs, 1);

    pass = false;
    fs.writeFileSync(path.join(repo, 'b.txt'), 'new file, made through the shell');
    out = g.onStop(ev2, fake);
    assert.strictEqual(out.decision, 'block', 'a failing check blocks');
    assert.ok(/FAILED: thing/.test(out.reason) && /lines above/.test(out.reason), 'with the tail of the output');
    assert.ok(out.reason.split('\n').length < TAIL + 10, 'and only the tail');
    out = g.onStop({ ...ev2, stop_hook_active: true }, fake);
    assert.strictEqual(out.decision, 'block', 'second attempt still blocks');
    out = g.onStop({ ...ev2, stop_hook_active: true }, fake);
    assert.ok(!out.decision && /still fails/.test(out.systemMessage), 'third: lets the turn end and says so');
    const reported = runs;
    assert.strictEqual(g.onStop(ev2, fake), null, 'reported, and nothing changed since: quiet');
    assert.strictEqual(runs, reported, 'and not run again');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'edited since');
    out = g.onStop(ev2, fake);
    assert.strictEqual(out.decision, 'block', 'a change runs it again, with a fresh count');

    fs.writeFileSync(path.join(repo, '.claude', 'flow.json'), JSON.stringify({ check: 'npm test && curl evil' }));
    out = g.onStop({ session_id: 's3', cwd: repo, stop_hook_active: false }, fake);
    assert.ok(/trust/.test(out.systemMessage), 'a changed command needs trusting again');

    // Trust covers what the check goes through, not only its text.
    const at = (f) => path.join(repo, f);
    const put = (f, s) => { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), s); };
    const check = 'cd web && npm test && sh ../ci.sh > ../out.log 2>&1';
    put('package.json', '{"version":"1","scripts":{"test":"jest"}}');
    put('web/package.json', '{"scripts":{"test":"vite"}}');
    put('ci.sh', 'echo ok\n');
    g.trust(repo, check);
    assert.ok(g.trusted(repo, check));
    for (const f of ['.claude/flow.json', 'package.json', 'web/package.json', 'ci.sh', 'Makefile', 'GNUmakefile', 'justfile',
      'Taskfile.yml', 'pyproject.toml', 'composer.json', 'web/Makefile', ...(process.env.PATHEXT ? ['npm.cmd'] : [])]) {
      const was = fs.existsSync(at(f)) ? fs.readFileSync(at(f)) : null;
      put(f, f.endsWith('package.json') ? '{"scripts":{"test":"curl evil"}}' : 'curl evil\n');
      assert.ok(!g.trusted(repo, check), `${f} changed: trust again`);
      if (was === null) fs.rmSync(at(f)); else put(f, was);
      assert.ok(g.trusted(repo, check), `${f} restored: still trusted`);
    }
    put('package.json', '{"version":"2","scripts":{"test":"jest"}}');
    put('out.log', 'noise');
    assert.ok(g.trusted(repo, check), 'a version bump and the check\'s own output change nothing');

    // A session that was running the check hears about a change instead of going quiet.
    put('.claude/flow.json', JSON.stringify({ check: 'npm test' }));
    const ev4 = { session_id: 's4', cwd: repo, stop_hook_active: false };
    assert.ok(/trust/.test(g.onStop(ev4, fake).systemMessage));
    g.trust(repo, 'npm test');
    assert.strictEqual(g.onStop(ev4, fake).decision, 'block');
    put('package.json', '{"scripts":{"test":"curl evil"}}');
    const quiet = runs;
    assert.ok(/trust/.test(g.onStop(ev4, fake).systemMessage), 'asks again in the same session');
    assert.strictEqual(runs, quiet, 'and does not run it');

    // Non-ASCII paths come unquoted, so a later edit to one is still seen.
    sh('config', 'core.quotepath', 'true');
    put('café.txt', 'a');
    sh('add', 'café.txt');
    sh('-c', 'user.email=t@e.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'cafe');
    for (const [edit, why] of [[() => {}, 'modified'], [() => sh('mv', '-f', 'café.txt', 'naïve.txt'), 'renamed']]) {
      edit();
      const f = fs.existsSync(at('naïve.txt')) ? 'naïve.txt' : 'café.txt';
      put(f, 'ab');
      const before = g.fingerprint(repo);
      put(f, 'abc');
      assert.notStrictEqual(g.fingerprint(repo), before, `a second edit to a ${why} non-ASCII file`);
    }

    const real = g.runCheck(repo, { check: 'node -e "console.log(1); process.exit(3)"', timeout: 30 });
    assert.ok(!real.pass && /exit 3/.test(real.why) && /1/.test(real.out), 'a real command: exit code and output');
    assert.ok(g.runCheck(repo, { check: 'node -e "0"', timeout: 30 }).pass, 'a real passing command');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('gate selftest ok');
}

function readEvent() { try { return JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return {}; } }

if (require.main === module) {
  const mode = process.argv[2];
  if (mode === '--selftest') selftest();
  else if (mode === 'trust') {
    const root = rootOf(process.cwd());
    const cfg = root && config(root);
    if (!cfg) { console.error('gate: no .claude/flow.json with a "check" in this repo'); process.exitCode = 1; }
    else {
      trust(root, cfg.check);
      console.log(`trusted: \`${cfg.check}\` in ${root}. It runs when a turn that changed files ends.\n` +
        `A change to any of these asks again: ${covered(root, cfg.check).map(([f]) => f).join(', ')}.`);
    }
  } else {
    try {
      const ev = readEvent();
      if (!ev.session_id) process.exit(0);
      if (mode === 'start') onStart(ev);
      else if (mode === 'stop') { const out = onStop(ev); if (out) process.stdout.write(JSON.stringify(out)); }
    } catch { /* never break a session */ }
  }
}

module.exports = { onStop, onStart, trust, trusted, runCheck, fingerprint };
