#!/usr/bin/env node
// Learns how this project builds, tests and runs, and notices when that goes out
// of date.
//
// It puts nothing into context itself. /learn turns the facts printed here into
// .claude/rules/project.md, which Claude Code loads on its own.
//
// Usage:
//   node profile.js            what the repo declares and what has run here
//   node profile.js stamp      record the sources the rules file was written from
//   node profile.js hook       hook entry: log shell outcomes, flag stale rules
//   node profile.js selftest

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { detect, scan, repoRoot, packageManager, WORKSPACE_DIRS, SKIP_DIRS } = require('./ops.js');

const WIN = process.platform === 'win32';
const RULES = '.claude/rules/project.md';
// Under home for the same reason governor's state is: a predictable path in a
// shared temp directory is predictable for everyone on the machine.
const STATE_DIR = path.join(os.homedir(), '.claude', 'hands-state');

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const json = (f) => { try { return JSON.parse(read(f)); } catch { return null; } };
const entriesOf = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 10);

// ----------------------------------------------------------------- sources

const MANIFESTS = [
  'package.json', 'Makefile', 'justfile', 'Taskfile.yml', 'pyproject.toml', 'requirements.txt',
  'Cargo.toml', 'go.mod', 'pubspec.yaml', 'build.gradle', 'build.gradle.kts', 'pom.xml',
  'composer.json', 'Gemfile', 'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yaml',
];
const LOCKS = ['bun.lock', 'bun.lockb', 'pnpm-lock.yaml', 'yarn.lock', 'package-lock.json', 'uv.lock', 'poetry.lock'];
const CI_FILES = ['.gitlab-ci.yml', 'azure-pipelines.yml'];

// The root, its folders, and one level into the usual workspace folders. Deeper
// than that finds fixtures and vendored examples.
function projectDirs(root) {
  const subdirs = (rel) => entriesOf(path.join(root, rel))
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name))
    .map((e) => (rel ? `${rel}/${e.name}` : e.name));
  return ['', ...subdirs(''), ...WORKSPACE_DIRS.flatMap(subdirs)];
}

function sources(root) {
  const out = [];
  const add = (rel) => { if (fs.existsSync(path.join(root, rel))) out.push(rel); };
  // One listing per folder, so a wide repo needs no cap on how many are read.
  const wanted = new Set([...MANIFESTS, ...LOCKS]);
  for (const d of projectDirs(root)) {
    for (const e of entriesOf(path.join(root, d))) {
      if (wanted.has(e.name)) out.push(d ? `${d}/${e.name}` : e.name);
    }
  }
  for (const e of entriesOf(path.join(root, '.github', 'workflows'))) {
    if (/\.ya?ml$/.test(e.name)) add(`.github/workflows/${e.name}`);
  }
  CI_FILES.forEach(add);
  return out.sort();
}

// ------------------------------------------------------------------- stamp
// The stamp lives in the rules file itself, so it travels with the repo: another
// clone or worktree can tell the file is out of date without any local state.

// Only what could change how the project is built or run. A lockfile counts by
// existing, package.json by its scripts and major versions, and a release bump
// is not drift -- a note that fires on every dependency update gets ignored.
function essence(root, rel) {
  const name = path.basename(rel);
  if (LOCKS.includes(name)) return '';
  const src = (read(path.join(root, rel)) || '').replace(/\r\n/g, '\n');
  if (name === 'package.json') {
    let p;
    try { p = JSON.parse(src); } catch { return src; }
    const deps = Object.entries({ ...p.dependencies, ...p.devDependencies })
      .map(([k, v]) => `${k}@${(String(v).match(/\d+/) || [''])[0]}`).sort();
    return JSON.stringify([p.scripts, p.packageManager, p.engines, p.workspaces, deps]);
  }
  if (/^(Cargo\.toml|pyproject\.toml|pubspec\.yaml)$/.test(name)) return src.replace(/^version\s*[:=].*$/gm, '');
  return src;
}

const fingerprint = (root) => Object.fromEntries(sources(root).map((s) => [s, sha(essence(root, s))]));

const STAMP = /<!-- hands:stamp (\{.*?\}) -->/;

// Sources that changed, appeared or vanished since the file was stamped. No
// rules file, or one nobody stamped, is not drift.
function drift(root) {
  const m = (read(path.join(root, RULES)) || '').match(STAMP);
  if (!m) return [];
  let then;
  try { then = JSON.parse(m[1]); } catch { return []; }
  const now = fingerprint(root);
  return [...new Set([...Object.keys(then), ...Object.keys(now)])].filter((k) => then[k] !== now[k]);
}

function stamp(root) {
  const file = path.join(root, RULES);
  const body = read(file);
  if (body === null) return false;
  const kept = body.replace(new RegExp(STAMP.source, 'g'), '').trimEnd();
  fs.writeFileSync(file, `${kept}\n\n<!-- hands:stamp ${JSON.stringify(fingerprint(root))} -->\n`);
  return true;
}

function staleNote(changed) {
  const names = changed.slice(0, 3).join(', ') + (changed.length > 3 ? ` and ${changed.length - 3} more` : '');
  return `hands: ${names} changed since ${RULES} was written, so check its commands before ` +
    `relying on them. /hands:learn refreshes it.`;
}

// ------------------------------------------------------------- command log
// What a repo declares is a claim. A command that exited 0 here is a fact.

// Only build tools. This is the noise filter and the privacy filter at once:
// curl, git and database clients never reach the log.
const TOOLS = new Set(('npm pnpm yarn bun npx bunx node deno python python3 py pip uv poetry pytest cargo go ' +
  'flutter dart gradle gradlew mvn mvnw make just task docker dotnet rake bundle composer php mix swift ' +
  'xcodebuild cmake ctest ninja tsc eslint vitest jest playwright vite next tauri adb claude').split(' '));
const SHELLS = new Set(['bash', 'sh', 'pwsh', 'powershell']);
const INTERPRETERS = new Set(['node', 'deno', 'bun', 'python', 'python3', 'py', 'php', ...SHELLS]);
// Subcommands that look something up, or handle credentials.
const NOT_A_STEP = /^(ps|logs|images|inspect|ls|list|view|info|outdated|why|show|config|status|search|login|logout|token|auth|secret)$/i;
const SAFE_VALUE = /^(\d{1,5}|true|false|dev|development|test|prod|production|debug|info)$/i;

function redact(s) {
  return s
    // To the last `@`: a password may itself hold `@` or `/`.
    .replace(/\b([a-z][\w+.-]*:\/\/)\S*@/gi, '$1…@')
    // The flag has to end in the word, so `--passWithNoTests` is left alone.
    .replace(/(--?[\w.-]*(?:pass|password|passwd|passphrase|pwd|pw|token|secret|key|auth|credentials?)(?:=|\s+(?!-)))("[^"]*"|'[^']*'|\S+)/gi, '$1…')
    .replace(/\b([\w-]*(?:token|secret|key|auth|authorization|password|cookie):\s+)[^"'…]+/gi, '$1…')
    // `pass` only where no letter follows: DB_PASS and PASSPHRASE, not passWithNoTests.
    .replace(/\b(\w*(?:token|secret|passw(?:or)?d|pass(?:phrase)?(?![a-z])|pwd|key|auth|dsn)\w*=)("[^"]*"|'[^']*'|[^\s…]+)/gi, '$1…')
    .replace(/((?:^|\s)(?:-e|--env|--build-arg)[= ]\w+=)("[^"]*"|'[^']*'|\S+)/g, '$1…')
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]+/gi, '$1 …')
    .replace(/\b(?:sk-|ghp_|gho_|github_pat_|xox[abp]-|AKIA|AIza|eyJ)[\w.-]{8,}/g, '…')
    .replace(/\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{32,}\b/gi, '…')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi, '…');
}

// One command as typed, reduced to the part worth remembering, or null.
function normalise(text) {
  if (text.length > 500) return null;    // before any regex runs over it
  let s = text.replace(/(\s+(?:\d?>&\d|&>\s*[^\s"']+|\d?>>?\s*[^\s"'>&]+|<\s*[^\s"']+))+$/, '').trim();
  const env = [];
  for (let m; (m = s.match(/^([A-Za-z_]\w*)=("[^"]*"|'[^']*'|\S*)\s+/)); s = s.slice(m[0].length)) {
    env.push(`${m[1]}=${SAFE_VALUE.test(m[2]) ? m[2] : '…'}`);
  }
  s = s.replace(/^(?:(?:time|env)\s+|timeout\s+\d+[smh]?\s+)+/, '');
  const words = s.match(/"[^"]*"|'[^']*'|\S+/g);
  if (!words) return null;

  const first = words[0].replace(/["']/g, '').replace(/\\/g, '/');
  const exe = path.posix.basename(first).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
  const sub = (words[1] || '').toLowerCase();
  const script = /\.(sh|ps1|cmd|bat)$/i.test(first);
  const runsScript = SHELLS.has(exe) && words.slice(1).some((w) => /\.(sh|ps1)["']?$/i.test(w));
  if (!script && !runsScript && (SHELLS.has(exe) || !TOOLS.has(exe))) return null;
  if (INTERPRETERS.has(exe) && /^(-e|-c|-p|-command|--eval|--print|eval|-)$/.test(sub)) return null;
  if (INTERPRETERS.has(exe) && words.length === 1) return null;
  if (words.length === 2 && /^(--version|-v|--help|-h|version|help)$/.test(sub)) return null;
  if (NOT_A_STEP.test(sub)) return null;
  if (exe === 'claude' && sub !== 'plugin') return null;
  // One-off scripts, and the plugins' own helpers, are not this project's steps.
  if (/scratchpad|[\\/](tmp|temp)[\\/]|\.claude[\\/]plugins/i.test(s)) return null;

  const out = redact([...env, ...words].join(' '));
  return out.length > 200 ? null : out;
}

// Split on top-level shell operators, leaving quoted ones alone. null for what
// is not worth guessing about: open quotes, subshells, script blocks.
function split(cmd) {
  const parts = [];
  let cur = '';
  let quote = null;
  const cut = (op) => { parts.push({ text: cur, op }); cur = ''; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    const two = cmd.slice(i, i + 2);
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === '#' && (i === 0 || /[\s;&|]/.test(cmd[i - 1]))) {
      // A comment: nothing up to the newline ran.
      while (i + 1 < cmd.length && cmd[i + 1] !== '\n') i++;
    } else if (c === '(' || c === '{' || two === '<#') {
      return null;
    } else if (two === '&&' || two === '||') {
      cut(two);
      i++;
    } else if (c === '\n' && !cur.trim() && ['&&', '||', '|'].includes(parts[parts.length - 1]?.op)) {
      // The line ended on an operator, so the statement carries on.
    } else if (c === '|' || c === ';' || c === '\n') {
      cut(c);
    } else if (c === '&' && cmd[i - 1] !== '>' && cmd[i + 1] !== '>') {
      // At the start of a statement `&` is PowerShell's call operator.
      if (cur.trim()) cut('&');
    } else {
      cur += c;
    }
  }
  cut('');
  return quote ? null : parts;
}

const CHDIR = /^(?:cd|chdir|sl|pushd|Push-Location|Set-Location)(?:\s+(?:--\s+|-(?:Literal)?Path\s+)?["']?(.+?)["']?)?$/i;
const CHDIR_BACK = /^(?:popd|Pop-Location)\b/i;

const isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };

// Where a command's leading `cd`s led. The payload's cwd is the folder before
// the command or, when the shell kept the move, the folder after it. So a
// relative target is believed only when exactly one of those readings fits.
function landing(cwd, targets) {
  let base = null;          // an absolute target settles it
  let rel = '';
  for (let t of targets) {
    if (!t) return null;    // bare `cd`, `popd`
    t = t.replace(/^~(?=$|[\/])/, os.homedir());
    if (WIN) t = t.replace(/^\/([a-z])(\/|$)/i, '$1:/');
    if (path.isAbsolute(t)) { base = t; rel = ''; } else rel = path.join(rel, t);
  }
  if (base) {
    const dir = path.resolve(base, rel);
    return isDir(dir) ? dir : null;
  }
  rel = path.normalize(rel || '.').replace(/[\/]+$/, '');
  if (rel === '.') return cwd;
  if (rel.split(path.sep).includes('..')) return null;
  const ahead = path.resolve(cwd, rel);
  const arrived = path.resolve(cwd).toLowerCase().endsWith(path.sep + rel.toLowerCase());
  if (arrived === isDir(ahead)) return null;
  return arrived ? cwd : ahead;
}

// Which commands this exit status actually speaks for. It is the last
// statement's: piped, `||`-ed or backgrounded, it says nothing about the command
// in front, and a non-zero exit names no culprit once there are two candidates.
function outcomes(command, cwd, ok) {
  if (command.length > 4000 || /<<|\$\(/.test(command)) return [];
  const parts = split(command.replace(/[\`]\r?\n/g, ' '));
  if (!parts) return [];
  const statements = [[]];
  for (const p of parts) {
    statements[statements.length - 1].push(p);
    if (p.op === ';' || p.op === '\n') statements.push([]);
  }
  while (statements.length && statements[statements.length - 1].every((p) => !p.text.trim())) statements.pop();

  const moves = [];
  const found = [];
  let candidates = 0;
  for (const [i, statement] of statements.entries()) {
    const speaks = i === statements.length - 1 && !statement.some((p) => ['|', '||', '&'].includes(p.op));
    for (const p of statement) {
      const text = p.text.trim();
      if (!text) continue;
      const cd = text.match(CHDIR);
      if (cd || CHDIR_BACK.test(text)) {
        // A move after something has run means two folders, and cwd names one.
        if (candidates) return [];
        moves.push(cd ? cd[1] : null);
        continue;
      }
      candidates++;
      const c = speaks ? normalise(text) : null;
      if (c) found.push(c);
    }
  }
  const dir = found.length && (ok || candidates === 1) ? landing(cwd, moves) : null;
  return dir ? found.map((c) => ({ ok, dir, c })) : [];
}

function fromEvent(ev) {
  const input = ev.tool_input || {};
  if (!['Bash', 'PowerShell'].includes(ev.tool_name) || typeof input.command !== 'string') return [];
  // A backgrounded command reports success before it has done anything.
  if (input.run_in_background) return [];
  const ok = ev.hook_event_name === 'PostToolUse';
  const res = ev.tool_response || {};
  if (ok && (res.interrupted || res.backgroundTaskId)) return [];
  // Only a command that ran and exited non-zero: not a stop or a refusal.
  if (!ok && (ev.is_interrupt || !/^Exit code \d+/.test(String(ev.error || '')))) return [];
  return outcomes(input.command, ev.cwd || process.cwd(), ok);
}

// A worktree is the same project, so it shares what has been learned.
function mainRoot(root) {
  const m = (read(path.join(root, '.git')) || '').match(/^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m);
  return m ? path.resolve(root, m[1]) : root;
}

function logPath(root, stateDir = STATE_DIR) {
  const main = mainRoot(root);
  const name = path.basename(main).replace(/[^\w.-]/g, '_').slice(0, 40);
  return path.join(stateDir, `${name}-${sha(WIN ? main.toLowerCase() : main)}.jsonl`);
}

const MAX_LOG = 256 << 10;

function record(ev, stateDir = STATE_DIR, now = Date.now()) {
  for (const o of fromEvent(ev)) {
    const root = repoRoot(o.dir);
    const file = logPath(root, stateDir);
    const d = path.relative(root, o.dir).split(path.sep).join('/');
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, JSON.stringify({ t: now, s: ev.session_id, ok: o.ok, d, c: o.c }) + '\n', { mode: 0o600 });
    if (fs.statSync(file).size > MAX_LOG) {
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').slice(-800).join('\n'));
    }
  }
}

function history(root, stateDir = STATE_DIR) {
  const out = [];
  for (const line of (read(logPath(root, stateDir)) || '').split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e && typeof e.c === 'string' && typeof e.ok === 'boolean') out.push(e);
  }
  return out;
}

// ----------------------------------------------------------------- lessons

const VERBS = /(?<![a-z])(install|build|test|lint|typecheck|check|start|dev|serve|migrate|generate|format)(?![a-z])/gi;
const verbsOf = (c) => (c.match(VERBS) || []).map((v) => v.toLowerCase());
const tokensOf = (c) => new Set(c.toLowerCase().split(/\s+/).map((t) => t.replace(/^-+/, '')));

// Two ways of asking for the same thing: `npm test` and `pnpm test`, or
// `--selftest` and `selftest`. Never a test and a build.
function variants(a, b) {
  const [va, vb] = [verbsOf(a), verbsOf(b)];
  if (va.length && vb.length) return va.some((v) => vb.includes(v));
  const [x, y] = [tokensOf(a), tokensOf(b)];
  const shared = [...x].filter((t) => y.has(t)).length;
  return shared / (x.size + y.size - shared) > 0.5;
}

function summarise(log) {
  const key = (e) => `${e.d}\0${e.c}`;
  const by = new Map();
  for (const e of log) {
    const row = by.get(key(e)) || { c: e.c, d: e.d, passes: 0, fails: 0 };
    if (e.ok) row.passes++; else row.fails++;
    row.ok = e.ok;
    by.delete(key(e));       // re-insert, so the map ends up oldest-run first
    by.set(key(e), row);
  }
  const rows = [...by.values()].reverse();

  const lessons = new Map();
  log.forEach((e, i) => {
    // Passed later as typed: the code was broken, not the command.
    if (e.ok || by.get(key(e)).ok) return;
    const next = log.slice(i + 1, i + 15)
      .find((n) => n.ok && n.s === e.s && key(n) !== key(e) && variants(e.c, n.c));
    if (next) lessons.set(key(e), { failed: e, passed: next });
  });
  return { passed: rows.filter((r) => r.ok), failing: rows.filter((r) => !r.ok), lessons: [...lessons.values()] };
}

// ------------------------------------------------------------------- facts

function ciRuns(src) {
  const lines = src.split(/\r?\n/);
  const out = [];
  lines.forEach((line, i) => {
    const m = line.match(/^\s*(?:-\s+)?run:\s*(.*)$/);
    if (!m) return;
    const rest = m[1].trim();
    if (!/^[|>][-+]?$/.test(rest)) { if (rest) out.push(rest); return; }
    const indent = line.indexOf('run:');
    for (let j = i + 1; j < lines.length && (!lines[j].trim() || lines[j].search(/\S/) > indent); j++) {
      if (lines[j].trim()) out.push(lines[j].trim());
    }
  });
  return out;
}

const clip = (s, n = 90) => (s.length > n ? `${s.slice(0, n)}…` : s);
const code = (s) => `\`${clip(redact(s.slice(0, 500)))}\``;

function declared(root) {
  const out = [];
  const plain = [];
  for (const rel of sources(root)) {
    const name = path.basename(rel);
    const file = path.join(root, rel);
    if (name === 'package.json') {
      const scripts = Object.entries((json(file) || {}).scripts || {}).slice(0, 25);
      const dir = path.dirname(file);
      const pm = LOCKS.some((l) => fs.existsSync(path.join(dir, l))) ? packageManager(dir) : packageManager(root);
      out.push(`- ${rel} (${pm}): ${scripts.map(([k, v]) => `${k}=${code(String(v))}`).join(', ') || 'no scripts'}`);
    } else if (name === 'Makefile' || name === 'justfile') {
      const targets = [...(read(file) || '').matchAll(/^([A-Za-z0-9][\w.-]*)(?:\s+[^:=\n]*)?:(?!=)/gm)].map((m) => m[1]);
      out.push(`- ${rel}: ${[...new Set(targets)].slice(0, 25).join(', ') || 'no targets'}`);
    } else if (rel.startsWith('.github/')) {
      out.push(`- ${rel}: ${ciRuns(read(file) || '').slice(0, 12).map(code).join(', ') || 'no run steps'}`);
    } else {
      plain.push(rel);
    }
  }
  if (plain.length) out.push(`- also present: ${plain.join(', ')}`);
  return out;
}

function startCommands(root) {
  const launch = (json(path.join(root, '.claude', 'launch.json')) || {}).configurations;
  if (Array.isArray(launch) && launch.length) {
    return launch.map((c) => `- ${c.name}: ${code([c.runtimeExecutable, ...(c.runtimeArgs || [])].join(' '))}` +
      `${c.port ? ` on port ${c.port}` : ''} (.claude/launch.json)`);
  }
  const own = detect(root);
  return (own ? [{ ...own, name: own.stack }] : scan(root))
    .map((a) => `- ${a.name}: ${code(a.command)}${a.port ? ` on port ${a.port}` : ''} (detected)`);
}

function facts(root, stateDir = STATE_DIR) {
  const exists = fs.existsSync(path.join(root, RULES));
  const changed = drift(root);
  const { passed, failing, lessons } = summarise(history(root, stateDir));
  const at = (r) => (r.d ? ` in ${r.d}` : '');
  const section = (title, lines) => [`\n## ${title}`, ...(lines.length ? lines : ['- nothing'])];
  return [
    `root: ${root}`,
    `rules file: ${RULES} ${!exists ? 'is missing' : changed.length ? `is stale (${changed.join(', ')})` : 'is current'}`,
    ...section('Start', startCommands(root)),
    ...section('Declared by the repo', declared(root)),
    ...section('Passed here', passed.slice(0, 30).map((r) => `- \`${r.c}\`${at(r)} (${r.passes}x)`)),
    ...section('Last run failed', failing.slice(0, 10).map((r) => `- \`${r.c}\`${at(r)} (${r.fails}x)`)),
    ...section('Failed, then a variant passed', lessons.slice(-10)
      .map((l) => `- \`${l.failed.c}\`${at(l.failed)} -> \`${l.passed.c}\`${at(l.passed)}`)),
  ].join('\n');
}

// ------------------------------------------------------------------- entry

// Runs after every shell command, so it never throws and stays silent unless it
// has a stale rules file to report.
function hook() {
  if (process.env.HANDS_LEARN_OFF === '1') return;
  const ev = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (ev.hook_event_name !== 'SessionStart') return record(ev);
  const changed = drift(repoRoot(ev.cwd || process.cwd()));
  if (changed.length) process.stdout.write(staleNote(changed));
}

// ---------------------------------------------------------------- selftest

function selftest() {
  const assert = require('assert');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hands-profile-'));
  const write = (rel, body) => {
    const f = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
  };
  const root = path.join(tmp, 'repo');
  const pkg = (scripts, react) => JSON.stringify({ version: '1.0.0', scripts, dependencies: { react } });
  write('repo/.git/HEAD', '');
  write('repo/package.json', pkg({ test: 'vitest run' }, '^18.2.0'));
  write('repo/pnpm-lock.yaml', '');
  write('repo/apps/web/package.json', '{}');
  write('repo/server/Cargo.toml', '[package]\nversion = "0.1.0"\n');

  // No rules file, or an unstamped one, is never stale.
  assert.deepStrictEqual(drift(root), []);
  assert.strictEqual(stamp(root), false, 'stamp does not create the file');
  write(`repo/${RULES}`, '- test: `pnpm test`\n');
  assert.deepStrictEqual(drift(root), []);

  assert.strictEqual(stamp(root), true);
  stamp(root);
  assert.strictEqual(read(path.join(root, RULES)).match(/hands:stamp/g).length, 1, 'one stamp, however often');
  assert.ok(read(path.join(root, RULES)).startsWith('- test: `pnpm test`\n'), 'the text is untouched');
  assert.deepStrictEqual(drift(root), []);

  // A release bump, a minor dependency bump and CRLF are not drift.
  write('repo/package.json', pkg({ test: 'vitest run' }, '^18.3.1').replace('1.0.0', '1.0.1'));
  write('repo/server/Cargo.toml', '[package]\r\nversion = "0.2.0"\r\n');
  assert.deepStrictEqual(drift(root), []);
  // A major bump, a changed script and a new CI file are.
  write('repo/package.json', pkg({ test: 'vitest run' }, '^19.0.0'));
  assert.deepStrictEqual(drift(root), ['package.json']);
  stamp(root);
  write('repo/package.json', pkg({ test: 'jest' }, '^19.0.0'));
  write('repo/.github/workflows/ci.yml', 'steps:\n  - run: pnpm i\n  - name: t\n    run: |\n      pnpm lint\n\n      pnpm test\n  - uses: x\n');
  assert.deepStrictEqual(drift(root).sort(), ['.github/workflows/ci.yml', 'package.json']);
  assert.ok(/package\.json.*hands:learn/.test(staleNote(drift(root))));
  assert.deepStrictEqual(ciRuns(read(path.join(root, '.github/workflows/ci.yml'))), ['pnpm i', 'pnpm lint', 'pnpm test']);

  // What an exit status speaks for.
  const cmds = (c, ok = true) => outcomes(c, root, ok).map((o) => o.c);
  assert.deepStrictEqual(cmds('pnpm test'), ['pnpm test']);
  assert.deepStrictEqual(cmds('pnpm test 2>&1'), ['pnpm test']);
  assert.deepStrictEqual(cmds('pnpm build > out.log 2>&1'), ['pnpm build']);
  assert.deepStrictEqual(cmds('pnpm test | head -5'), [], 'a pipe reports the last command, not the test');
  assert.deepStrictEqual(cmds('pnpm test || true'), []);
  assert.deepStrictEqual(cmds('pnpm test ||\n pnpm build'), [], 'the build may never have run');
  assert.deepStrictEqual(cmds('pnpm test |\n head -5'), []);
  assert.deepStrictEqual(cmds('pnpm i &&\n pnpm build'), ['pnpm i', 'pnpm build']);
  assert.deepStrictEqual(cmds('pnpm dev &'), []);
  assert.deepStrictEqual(cmds('pnpm test; echo $?'), []);
  assert.deepStrictEqual(cmds('ls | head; pnpm test'), ['pnpm test']);
  assert.deepStrictEqual(cmds('pnpm i && pnpm build'), ['pnpm i', 'pnpm build']);
  assert.deepStrictEqual(cmds('pnpm i && pnpm build', false), [], 'which one failed is unknown');
  assert.deepStrictEqual(cmds('pnpm build', false), ['pnpm build']);
  assert.deepStrictEqual(cmds('pytest -k "a; b | c"'), ['pytest -k "a; b | c"'], 'quoted operators stay put');
  assert.deepStrictEqual(cmds('cat <<EOF\npnpm test\nEOF'), []);
  assert.deepStrictEqual(cmds('& "C:/tools/flutter.bat" test'), ['"C:/tools/flutter.bat" test']);
  assert.deepStrictEqual(cmds('./scripts/build.sh'), ['./scripts/build.sh']);
  assert.deepStrictEqual(cmds('bash scripts/build.sh'), ['bash scripts/build.sh']);
  assert.deepStrictEqual(cmds('node hands/ops.js selftest'), ['node hands/ops.js selftest']);
  for (const c of ['true # ; npm test', 'true ;# && npm test', '# npm test', '<# ; npm test #>']) {
    assert.deepStrictEqual(cmds(c), [], `a commented-out command did not run: ${c}`);
  }
  assert.deepStrictEqual(cmds("pnpm i # it's fine\npnpm test # again"), ['pnpm test'], 'a comment ends at the newline');
  assert.deepStrictEqual(cmds('pytest -k "a #b" x#y'), ['pytest -k "a #b" x#y'], 'quoted or mid-word # is no comment');

  // cd moves the record to where the command really ran.
  const moved = outcomes('cd apps/web && pnpm test', root, false);
  assert.strictEqual(moved[0].dir, path.join(root, 'apps', 'web'));
  assert.deepStrictEqual(cmds('cd nowhere && pnpm test'), [], 'an unknown folder is not guessed');

  // The payload's cwd is already the new folder when the shell kept the move.
  const web = path.join(root, 'apps', 'web');
  assert.strictEqual(outcomes('cd apps/web && pnpm test', web, true)[0].dir, web);
  assert.strictEqual(outcomes('cd ./apps/web/ && pnpm test', root, true)[0].dir, web);
  assert.strictEqual(outcomes(`cd "${web}" && pnpm test`, root, true)[0].dir, web, 'absolute is never ambiguous');
  assert.strictEqual(outcomes('Push-Location apps; sl web; pnpm test', root, true)[0].dir, web);
  for (const c of ['cd .. && pnpm test', 'cd && pnpm test', 'popd && pnpm test', '(cd apps && pnpm test)',
    'if ($x) { pnpm test }', 'pushd apps && pnpm build && popd && pnpm test', 'pnpm i && cd apps && pnpm test']) {
    assert.deepStrictEqual(cmds(c), [], c);
  }
  assert.deepStrictEqual(cmds(`pnpm test ${'a-'.repeat(30000)}`), [], 'long input is refused, not scanned');

  // Looking around is not a step.
  for (const c of ['ls -la', 'git status', 'curl -H x http://a', 'node --version', 'node -e "1"', 'python -c "1"',
    'docker ps', 'npm login', 'claude -p hello', 'bash -c "npm test"', 'node C:/Users/a/AppData/Local/Temp/x.js',
    'node ~/.claude/plugins/cache/t/hands/1/ops.js detect']) {
    assert.deepStrictEqual(cmds(c), [], c);
  }

  // Secrets never reach the log.
  const secret = 'hunter2hunter2';
  for (const c of [`API_KEY=${secret} pnpm test`, `pnpm publish --token ${secret}`, `pnpm publish --password=${secret}`,
    `make deploy AUTH_TOKEN=${secret}`, `docker run -e DB_URL=${secret} img`, `pip install -i https://u:${secret}@host/s x`,
    `node seed.js ${secret}@example.com`, 'npm run x -- sk-abcdefghijklmnop',
    `npm run d -- --pass ${secret}`, `node seed.js --passphrase ${secret}`, `cargo run -- --key ${secret}`,
    `npm run x -- --pw=${secret}`, `npm test -- --header "X-Api-Key: ${secret}"`,
    `node m.js --url postgres://admin:pa/${secret}@db/x`, `node m.js postgres://u:p@${secret}@h/x`,
    `mvn deploy -Dgpg.passphrase=${secret}`, `make deploy DB_PASS=${secret}`, `npm run seed SMTP_PASS=${secret}`,
    `node x.js --db.password ${secret}`,
'npm run x -- a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6']) {
    const [out] = cmds(c);
    assert.ok(out && out.includes('…'), `redacted: ${c} -> ${out}`);
    assert.ok(!out.includes(secret) && !/sk-abc|a1b2c3d4/.test(out), `no secret left: ${out}`);
  }
  assert.deepStrictEqual(cmds('CI=true pnpm test'), ['CI=true pnpm test'], 'a harmless value is the lesson');
  assert.deepStrictEqual(cmds('npm i left-pad@1.3.0'), ['npm i left-pad@1.3.0'], 'a version is not an email');
  for (const c of ['jest --passWithNoTests src', 'jest --passWithNoTests=true', 'cargo test -p core',
    'npm run x -- --no-auth --watch', 'npm run auth:test']) {
    assert.deepStrictEqual(cmds(c), [c], 'left as typed');
  }

  // Hook payloads, as captured from a real session.
  const ev = (command, event = 'PostToolUse', extra = {}) => ({
    hook_event_name: event, session_id: 's1', cwd: root, tool_name: 'Bash', tool_input: { command },
    ...(event === 'PostToolUse' ? { tool_response: { interrupted: false } } : { error: 'Exit code 1\nboom' }), ...extra,
  });
  assert.strictEqual(fromEvent(ev('pnpm test')).length, 1);
  assert.strictEqual(fromEvent(ev('pnpm test', 'PostToolUseFailure')).length, 1);
  assert.strictEqual(fromEvent(ev('pnpm test', 'PostToolUseFailure', { error: 'denied' })).length, 0);
  assert.strictEqual(fromEvent(ev('pnpm test', 'PostToolUseFailure', { is_interrupt: true })).length, 0);
  assert.strictEqual(fromEvent(ev('pnpm test', 'PostToolUse', { tool_response: { interrupted: true } })).length, 0);
  assert.strictEqual(fromEvent(ev('pnpm dev', 'PostToolUse', { tool_input: { command: 'pnpm dev', run_in_background: true } })).length, 0);

  // Log, then the lessons read back out of it.
  const state = path.join(tmp, 'state');
  const run = (c, ok) => record(ev(c, ok ? 'PostToolUse' : 'PostToolUseFailure'), state);
  run('npm test', false);
  run('pnpm test', true);
  run('node ops.js --selftest', false);
  run('node ops.js selftest', true);
  run('pnpm --filter web lint', false);
  run('pnpm --filter web build', true);
  run('pnpm typecheck', false);
  run('pnpm typecheck', true);
  const s = summarise(history(root, state));
  assert.deepStrictEqual(s.lessons.map((l) => `${l.failed.c} > ${l.passed.c}`),
    ['npm test > pnpm test', 'node ops.js --selftest > node ops.js selftest']);
  assert.strictEqual(s.passed[0].c, 'pnpm typecheck', 'newest first');
  assert.ok(s.failing.some((r) => r.c === 'pnpm --filter web lint'));

  const text = facts(root, state);
  for (const want of [/is stale/, /test=`jest`/, /`pnpm lint`/, /`npm test` -> `pnpm test`/, /server\/Cargo\.toml/]) {
    assert.ok(want.test(text), `facts include ${want}`);
  }

  // The log is capped, and a worktree writes to its repo's log.
  fs.appendFileSync(logPath(root, state), 'x\n'.repeat(MAX_LOG));
  run('pnpm test', true);
  assert.ok(fs.statSync(logPath(root, state)).size < MAX_LOG);
  write('tree/.git', `gitdir: ${path.join(root, '.git', 'worktrees', 'tree')}\n`);
  assert.strictEqual(logPath(path.join(tmp, 'tree'), state), logPath(root, state));

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('profile selftest ok');
}

if (require.main === module) {
  const [cmd] = process.argv.slice(2);
  if (cmd === 'hook') {
    try { hook(); } catch { /* a lost record is better than a noisy tool call */ }
  } else if (cmd === 'selftest') {
    selftest();
  } else if (cmd === 'stamp') {
    const ok = stamp(repoRoot(process.cwd()));
    console.log(ok ? `stamped ${RULES}` : `no ${RULES} to stamp`);
    process.exit(ok ? 0 : 1);
  } else if (!cmd || cmd === 'facts') {
    console.log(facts(repoRoot(process.cwd())));
  } else {
    console.log('usage: profile.js [facts] | stamp | hook | selftest');
    process.exit(1);
  }
}
