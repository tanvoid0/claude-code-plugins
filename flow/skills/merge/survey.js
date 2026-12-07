#!/usr/bin/env node
// Everything that is not on the base branch yet, in one report — and the only
// code path that deletes anything.
//
//   node survey.js [--base <branch>] [--fetch] [--json]
//       uncommitted files, stashes, worktrees and branches, each with a
//       proposed action. Reads only (--fetch also runs `git fetch --prune`).
//
//   node survey.js tidy [--base <branch>] [--worktree <path>]... [--branch <name>]... [--prune] [--allow-ignored]
//       remove the named worktrees and delete the named branches — each one
//       re-checked first, and refused unless it is safe.
//
// Why a script and not instructions: the safety rules (never a dirty or locked
// worktree, never a branch whose commits are not in base) hold only if they
// are checked every time, against the repo as it is now, not as it was when
// the model last looked. And one call that prints the whole picture costs far
// less than the dozen git commands a model would run to build it.
//
// Node standard library and git. `gh`, when installed and signed in, adds open
// and merged pull requests; without it, everything else still works.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PROBE_ENV = {
  // commit-tree needs an identity; the probe commit is never referenced and git gc drops it.
  GIT_AUTHOR_NAME: 'flow', GIT_AUTHOR_EMAIL: 'flow@invalid', GIT_COMMITTER_NAME: 'flow', GIT_COMMITTER_EMAIL: 'flow@invalid',
};
// `git worktree remove` takes ignored files with it, and git cannot bring them
// back. Only what sits in a folder a build or install fills again may go unasked.
const REBUILDABLE = /(^|\/)(node_modules|dist|build|target|\.venv|venv|__pycache__|\.next|coverage|\.turbo|\.dart_tool|\.pytest_cache|\.mypy_cache)\//;

function run(cwd, args, opts = {}) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8', timeout: opts.timeout || 15000, maxBuffer: opts.maxBuffer || 8 << 20,
      stdio: ['ignore', 'pipe', 'pipe'], env: opts.env ? { ...process.env, ...opts.env } : process.env,
    }).replace(/\s+$/, '');
  } catch (e) {
    if (opts.loud) throw new Error(String(e.stderr || e.message).trim());
    return null;
  }
}
const ok = (cwd, args) => run(cwd, args) !== null;

function norm(p) { return path.resolve(p).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase(); }

// ---- reading the repo -------------------------------------------------------

function baseOf(top, wanted) {
  if (wanted) {
    if (!ok(top, ['rev-parse', '--verify', '--quiet', `refs/heads/${wanted}`])) throw new Error(`no local branch "${wanted}"`);
    return wanted;
  }
  const remote = run(top, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  const name = remote && remote.replace(/^origin\//, '');
  for (const b of [name, 'main', 'master', 'trunk', 'develop'].filter(Boolean)) {
    if (ok(top, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`])) return b;
  }
  // Never HEAD: whatever happens to be checked out would count as the base, and
  // branches merged only into that would be deleted.
  throw new Error('no base branch found (no origin/HEAD, main, master, trunk or develop): pass --base <branch>');
}

function worktrees(top) {
  const out = run(top, ['worktree', 'list', '--porcelain']) || '';
  const list = [];
  let cur = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: line.slice(9), branch: null, head: null, locked: false, prunable: false, detached: false, bare: false }; list.push(cur); }
    else if (!cur) continue;
    else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line === 'detached') cur.detached = true;
    else if (line === 'bare') cur.bare = true;
    else if (line.startsWith('locked')) cur.locked = line.slice(7) || true;
    else if (line.startsWith('prunable')) cur.prunable = true;
  }
  list.forEach((w, i) => { w.main = i === 0; });
  return list;
}

function dirtyOf(dir) {
  const s = run(dir, ['status', '--porcelain', '--untracked-files=normal']);
  if (s === null) return null;
  const lines = s.split('\n').filter(Boolean);
  return {
    staged: lines.filter((l) => /^[MADRC]/.test(l)).length,
    modified: lines.filter((l) => /^.[MD]/.test(l)).length,
    untracked: lines.filter((l) => l.startsWith('??')).length,
    total: lines.length,
  };
}

function preciousIgnored(dir) {
  const s = run(dir, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard'], { maxBuffer: 64 << 20, timeout: 60000 });
  if (s === null) return ['(ignored files could not be listed)'];   // unknown is not empty
  return s.split('\0').filter((f) => f && !REBUILDABLE.test(f));
}

const named = (files, n) => files.slice(0, n).join(', ') + (files.length > n ? ` and ${files.length - n} more` : '');

// Reachable from a local or remote branch? If not, removing the worktree that
// has it checked out loses it.
const onBranch = (top, sha) => !!run(top, ['for-each-ref', '--count=1', '--contains', sha, 'refs/heads', 'refs/remotes']);

// The base to measure against: the local branch, and its remote-tracking
// branch when there is one, since a branch merged by a pull request is in the
// remote's base before it is in the local one.
function baseRefs(top, base) {
  const refs = [base];
  const up = run(top, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${base}@{upstream}`]);
  if (up && up !== base) refs.push(up);
  return refs;
}

// merged:   the tip is an ancestor of base — `git branch -d` would agree.
// squashed: every change is already in base under other commits — a squash
//           merge or a rebase — which `git branch -d` and `--merged` both miss.
//           Checked by squashing the branch onto its merge base and asking
//           `git cherry` whether base already holds an equivalent patch.
function landed(top, ref, bases) {
  for (const b of bases) if (ok(top, ['merge-base', '--is-ancestor', ref, b])) return 'merged';
  for (const b of bases) {
    const cherry = run(top, ['cherry', b, ref]);
    if (cherry && cherry.split('\n').every((l) => l.startsWith('-'))) return 'squashed';
    const mb = run(top, ['merge-base', b, ref]);
    const tree = run(top, ['rev-parse', `${ref}^{tree}`]);
    if (!mb || !tree) continue;
    if (run(top, ['rev-parse', `${mb}^{tree}`]) === tree) continue;  // empty diff: nothing to find
    const probe = run(top, ['commit-tree', tree, '-p', mb, '-m', 'flow squash probe'], { env: PROBE_ENV });
    const c = probe && run(top, ['cherry', b, probe]);
    if (c && c.startsWith('-')) return 'squashed';
  }
  return null;
}

function ghCli(top, args) {
  return execFileSync('gh', args, { cwd: top, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] });
}

// A PR merged into some other branch (a stack, a release line) has not landed in base.
const prLanded = (pr, tip, base) => !!pr && pr.state === 'MERGED' && pr.headRefOid === tip && pr.baseRefName === base.replace(/^origin\//, '');

function pulls(top, gh = ghCli) {
  try {
    const out = gh(top, ['pr', 'list', '--state', 'all', '--limit', '200', '--json', 'number,headRefName,baseRefName,headRefOid,state']);
    const map = new Map();
    for (const p of JSON.parse(out)) {
      const prev = map.get(p.headRefName);
      if (!prev || p.state === 'OPEN' || p.number > prev.number) map.set(p.headRefName, p);
    }
    return map;
  } catch {
    return null;   // no gh, not signed in, no GitHub remote: say nothing about PRs
  }
}

function survey(cwd, opts = {}) {
  const top = run(cwd, ['rev-parse', '--show-toplevel']);
  if (!top) throw new Error('not inside a git repository');
  if (opts.fetch) run(top, ['fetch', '--prune', '--quiet'], { timeout: 60000 });
  const trees = worktrees(top);
  const mainTree = trees.find((w) => w.main) || { path: top };
  const base = baseOf(mainTree.path, opts.base);
  const bases = baseRefs(top, base);
  const prs = opts.gh === false ? null : pulls(top, opts.gh);
  const here = norm(top);

  const r = { top: mainTree.path, here: top, base, bases, gh: !!prs, worktrees: [], branches: [], stashes: [], baseState: {} };

  const up = bases[1];
  if (up) {
    const [behind, ahead] = (run(top, ['rev-list', '--left-right', '--count', `${up}...${base}`]) || '0 0').split(/\s+/).map(Number);
    r.baseState = { upstream: up, ahead, behind };
  }

  const st = run(top, ['stash', 'list', '--format=%gd|%cr|%gs']) || '';
  r.stashes = st.split('\n').filter(Boolean).map((l) => { const [ref, when, ...msg] = l.split('|'); return { ref, when, msg: msg.join('|') }; });

  for (const w of trees) {
    if (w.bare) continue;
    const exists = fs.existsSync(w.path);
    const d = exists ? dirtyOf(w.path) : null;
    r.worktrees.push({
      ...w, exists, current: norm(w.path) === here,
      dirty: d, precious: exists && !w.main ? preciousIgnored(w.path) : [],
    });
  }

  const heads = (run(top, ['for-each-ref', '--format=%(refname:short)|%(upstream:short)|%(upstream:track)|%(committerdate:relative)', 'refs/heads']) || '')
    .split('\n').filter(Boolean);
  for (const line of heads) {
    const [name, upstream, track, when] = line.split('|');
    if (name === base) continue;
    const [behind, ahead] = (run(top, ['rev-list', '--left-right', '--count', `${base}...${name}`]) || '0 0').split(/\s+/).map(Number);
    const unpushed = upstream && !/gone/.test(track) ? Number(run(top, ['rev-list', '--count', `${upstream}..${name}`]) || 0) : null;
    const tree = r.worktrees.find((w) => w.branch === name) || null;
    const pr = prs && prs.get(name);
    const tip = run(top, ['rev-parse', name]);
    let state = ahead === 0 ? 'merged' : landed(top, name, bases) || 'unmerged';
    if (state === 'unmerged' && prLanded(pr, tip, base)) state = 'pr-merged';
    r.branches.push({
      name, ahead, behind, when, state,
      upstream: upstream || null, gone: /gone/.test(track || ''), unpushed,
      worktree: tree ? tree.path : null,
      pr: pr ? { number: pr.number, state: pr.state.toLowerCase() } : null,
    });
  }
  propose(r);
  return r;
}

// A first answer for each item, which the skill turns into one grouped question.
function propose(r) {
  for (const w of r.worktrees) {
    if (w.main) { w.action = w.dirty && w.dirty.total ? 'review' : 'keep'; continue; }
    if (!w.exists || w.prunable) w.action = 'prune';
    else if (w.locked) w.action = 'skip: locked (may be in use)';
    else if (w.current) w.action = 'skip: this session is in it';
    else if (w.dirty && w.dirty.total) w.action = 'ask: uncommitted changes';
    else if (w.precious.length) w.action = 'ask: holds ignored files git cannot restore';
    else w.action = null;   // settled by its branch below
  }
  for (const b of r.branches) {
    const tree = b.worktree && r.worktrees.find((w) => w.path === b.worktree);
    const done = b.state !== 'unmerged';
    if (tree && tree.main) b.action = done ? `switch the main checkout to ${r.base}, then delete` : 'ask: merge, keep or drop';
    else if (tree && tree.action) b.action = done ? `delete after worktree (${tree.action})` : `ask: merge, keep or drop (worktree: ${tree.action})`;
    else if (done) b.action = tree ? 'remove worktree, delete' : 'delete';
    else if (b.pr && b.pr.state === 'open') b.action = `keep: PR #${b.pr.number} open`;
    else b.action = 'ask: merge, keep or drop';
    if (tree && !tree.action) tree.action = done ? 'remove' : 'keep with branch';
  }
  for (const w of r.worktrees) {
    // A detached HEAD may be all that holds its commits, so removing it is the user's call.
    if (w.action === null) w.action = w.detached ? 'ask: detached HEAD' : 'keep';
  }
}

function dirtyText(d) {
  if (!d) return 'missing';
  if (!d.total) return 'clean';
  return [d.staged && `${d.staged} staged`, d.modified && `${d.modified} modified`, d.untracked && `${d.untracked} untracked`].filter(Boolean).join(', ');
}

function rel(r, p) {
  const t = norm(r.top);
  const n = norm(p);
  return n.startsWith(t + '/') ? n.slice(t.length + 1) : p.replace(/\\/g, '/');
}

function format(r) {
  const out = [];
  const bs = r.baseState.upstream
    ? ` (${r.baseState.upstream}: ${r.baseState.ahead} unpushed, ${r.baseState.behind} to pull, as of last fetch)` : ' (no upstream)';
  out.push(`base: ${r.base}${bs}`);
  for (const w of r.worktrees.filter((x) => x.main || x.current)) {
    out.push(`${w.main ? 'main checkout' : 'this worktree'}: ${w.branch || 'detached'} — ${dirtyText(w.dirty)}${w.action === 'review' ? ' → review' : ''}`);
  }
  if (r.stashes.length) {
    out.push(`stashes: ${r.stashes.length}`);
    for (const s of r.stashes.slice(0, 5)) out.push(`  ${s.ref}  ${s.when}  ${s.msg.slice(0, 70)}`);
  }

  const branches = r.branches.slice().sort((a, b) => (a.state === 'unmerged') - (b.state === 'unmerged') || a.name.localeCompare(b.name));
  if (branches.length) {
    out.push('', `branches (vs ${r.base}):`);
    const w = Math.min(40, Math.max(...branches.map((b) => b.name.length)));
    for (const b of branches.slice(0, 60)) {
      const facts = [
        b.state,
        b.ahead || b.behind ? `+${b.ahead}/-${b.behind}` : 'even',
        b.unpushed ? `${b.unpushed} unpushed` : b.upstream && !b.gone ? null : b.gone ? 'remote gone' : 'local only',
        b.pr && `PR #${b.pr.number} ${b.pr.state}`,
        b.worktree && (norm(b.worktree) === norm(r.top) ? 'checked out in the main checkout' : `worktree ${rel(r, b.worktree)}`),
        b.when,
      ].filter(Boolean).join(', ');
      out.push(`  ${b.name.padEnd(w)}  ${facts} → ${b.action}`);
    }
    if (branches.length > 60) out.push(`  …and ${branches.length - 60} more (use --json)`);
  }

  const others = r.worktrees.filter((x) => !x.main && !x.current);
  if (others.length) {
    out.push('', 'worktrees:');
    for (const x of others) {
      const facts = [x.branch || `detached at ${x.head.slice(0, 7)}`, x.exists ? dirtyText(x.dirty) : 'directory missing',
        x.locked && 'locked', x.precious.length && `ignored: ${named(x.precious, 3)}`]
        .filter(Boolean).join(', ');
      out.push(`  ${rel(r, x.path)}  ${facts} → ${x.action}`);
    }
  }
  if (!r.gh) out.push('', 'pull requests: not checked (gh not installed, not signed in, or no GitHub remote)');
  return out.join('\n');
}

// ---- tidying ---------------------------------------------------------------

function tidy(cwd, opts) {
  const top = run(cwd, ['rev-parse', '--show-toplevel']);
  if (!top) throw new Error('not inside a git repository');
  const results = [];
  const here = norm(process.cwd());
  // Before anything is removed: a missing base stops the whole call, not half of it.
  const base = opts.branches.length ? baseOf(top, opts.base) : null;

  for (const want of opts.worktrees) {
    const trees = worktrees(top);
    const w = trees.find((t) => norm(t.path) === norm(path.resolve(cwd, want)));
    const say = (msg) => results.push(`worktree ${want}: ${msg}`);
    if (!w) { say('refused, not a worktree of this repo'); continue; }
    if (w.main) { say('refused, it is the main checkout'); continue; }
    if (w.locked) { say('refused, locked (an agent or another session may be using it)'); continue; }
    if (here === norm(w.path) || here.startsWith(norm(w.path) + '/')) { say('refused, this process is running inside it'); continue; }
    if (w.detached && !onBranch(top, w.head)) { say(`refused, detached at ${w.head.slice(0, 7)}, which is on no branch (git branch <name> ${w.head.slice(0, 7)} keeps it)`); continue; }
    if (fs.existsSync(w.path)) {
      const d = dirtyOf(w.path);
      if (!d || d.total) { say(`refused, ${dirtyText(d)}: commit, stash or discard first`); continue; }
      const p = preciousIgnored(w.path);
      if (p.length && !opts.allowIgnored) { say(`refused, holds ignored files git cannot restore: ${named(p, 20)} (copy them out, or pass --allow-ignored)`); continue; }
    }
    try { run(top, ['worktree', 'remove', w.path], { loud: true }); say('removed'); }   // never --force
    catch (e) { say(`git refused: ${e.message.split('\n')[0]}`); }
  }

  if (opts.prune) {
    const stale = worktrees(top).filter((t) => t.prunable || !fs.existsSync(t.path));
    // prune takes every stale entry at once, so one holding unreferenced commits stops it.
    const lost = stale.find((t) => !t.locked && t.detached && !onBranch(top, t.head));
    if (lost) results.push(`prune: refused, ${lost.path} was detached at ${lost.head.slice(0, 7)}, which is on no branch (git branch <name> ${lost.head.slice(0, 7)} keeps it)`);
    else {
      run(top, ['worktree', 'prune']);
      results.push(`prune: ${stale.length} stale worktree entr${stale.length === 1 ? 'y' : 'ies'} removed`);
    }
  }

  if (opts.branches.length) {
    const trees = worktrees(top);
    const bases = baseRefs(top, base);
    const prs = opts.gh === false ? null : pulls(top, opts.gh);
    for (const name of opts.branches) {
      const say = (msg) => results.push(`branch ${name}: ${msg}`);
      if (!ok(top, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])) { say('refused, no such local branch'); continue; }
      if (name === base) { say('refused, it is the base'); continue; }
      const holder = trees.find((t) => t.branch === name);
      if (holder) { say(`refused, checked out in ${holder.path}`); continue; }
      const tip = run(top, ['rev-parse', name]);
      let how = landed(top, name, bases);
      const pr = prs && prs.get(name);
      if (!how && prLanded(pr, tip, base)) how = `merged as PR #${pr.number}`;
      if (!how) { say(`refused, has commits that are not in ${base}`); continue; }
      // -D only here, after the check above: git's own -d misses squash merges
      // and compares with HEAD rather than the base.
      try { run(top, ['branch', '-D', name], { loud: true }); say(`deleted (${how}; was ${tip.slice(0, 7)})`); }
      catch (e) { say(`git refused: ${e.message.split('\n')[0]}`); }
    }
  }
  return results;
}

// ---- self-check -------------------------------------------------------------

function selftest() {
  const assert = require('assert');
  const os = require('os');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flow-survey-')));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const gitIn = (dir) => (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore', env: { ...process.env, ...PROBE_ENV } });
  const g = gitIn(repo);
  const put = (f, s, dir = repo) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  const commit = (f, s, msg) => { put(f, s); g('add', f); g('commit', '-qm', msg); };
  const find = (r, n) => r.branches.find((b) => b.name === n);

  try {
    g('init', '-q', '-b', 'main');
    g('config', 'commit.gpgsign', 'false');
    commit('.gitignore', '.env\nnode_modules/\ndist/\n*.sqlite\n', 'ignore');
    commit('a.txt', 'a\n', 'one');

    g('checkout', '-qb', 'merged');  commit('m.txt', 'm\n', 'merged work');
    g('checkout', '-q', 'main');     g('merge', '-q', '--no-ff', '-m', 'merge', 'merged');

    g('checkout', '-qb', 'squashed'); commit('s1.txt', '1\n', 's one'); commit('s2.txt', '2\n', 's two');
    g('checkout', '-q', 'main');     g('merge', '-q', '--squash', 'squashed'); g('commit', '-qm', 'squash it');

    g('checkout', '-qb', 'open');     commit('o.txt', 'o\n', 'unmerged work');
    g('checkout', '-q', 'main');
    g('branch', 'even');              // no commits of its own

    const wtClean = path.join(tmp, 'wt-clean');
    const wtDirty = path.join(tmp, 'wt-dirty');
    const wtSecret = path.join(tmp, 'wt-secret');
    const wtLocked = path.join(tmp, 'wt-locked');
    g('worktree', 'add', '-q', '-b', 'wt-done', wtClean);
    g('worktree', 'add', '-q', '-b', 'wt-busy', wtDirty);
    put('x.txt', 'wip\n', wtDirty);
    g('worktree', 'add', '-q', '-b', 'wt-env', wtSecret);
    put('.env', 'TOKEN=x\n', wtSecret);
    g('worktree', 'add', '-q', '-b', 'wt-lock', wtLocked);
    g('worktree', 'lock', wtLocked);
    put('dirty.txt', 'x\n');   // main checkout has an untracked file

    const r = survey(repo, { gh: false });
    assert.strictEqual(r.base, 'main');
    assert.strictEqual(find(r, 'merged').state, 'merged');
    assert.strictEqual(find(r, 'squashed').state, 'squashed', 'a squash merge is detected');
    assert.strictEqual(find(r, 'open').state, 'unmerged');
    assert.strictEqual(find(r, 'even').state, 'merged', 'a branch with no commits of its own is merged');
    assert.strictEqual(find(r, 'merged').action, 'delete');
    assert.ok(/^ask/.test(find(r, 'open').action), 'unmerged work is a question');
    assert.strictEqual(find(r, 'wt-done').action, 'remove worktree, delete');
    const tw = (p) => r.worktrees.find((w) => norm(w.path) === norm(p));
    assert.ok(/uncommitted/.test(tw(wtDirty).action));
    assert.ok(/ignored/.test(tw(wtSecret).action) && tw(wtSecret).precious.includes('.env'), 'a .env in a worktree is flagged');
    assert.ok(/locked/.test(tw(wtLocked).action));
    assert.strictEqual(r.worktrees[0].action, 'review', 'a dirty main checkout is up for review');
    const text = format(r);
    assert.ok(/squashed/.test(text) && /pull requests: not checked/.test(text), text);

    // Tidy refuses everything unsafe, whatever it is asked.
    const res = tidy(repo, {
      worktrees: [wtDirty, wtSecret, wtLocked, repo, wtClean],
      branches: ['open', 'main', 'wt-busy', 'merged', 'squashed', 'wt-done', 'nope'],
      prune: false, gh: false,
    }).join('\n');
    assert.ok(/wt-dirty: refused, 1 untracked/.test(res), res);
    assert.ok(/wt-secret: refused, holds ignored/.test(res), res);
    assert.ok(/wt-locked: refused, locked/.test(res), res);
    assert.ok(/repo: refused, it is the main checkout/.test(res), res);
    assert.ok(/wt-clean: removed/.test(res), res);
    assert.ok(/branch open: refused, has commits/.test(res), res);
    assert.ok(/branch main: refused, it is the base/.test(res), res);
    assert.ok(/branch wt-busy: refused, checked out/.test(res), res);
    assert.ok(/branch merged: deleted \(merged/.test(res), res);
    assert.ok(/branch squashed: deleted \(squashed/.test(res), res);
    assert.ok(/branch wt-done: deleted/.test(res), 'a branch is deletable once its worktree is gone');
    assert.ok(/branch nope: refused, no such/.test(res), res);
    assert.ok(fs.existsSync(wtDirty) && fs.existsSync(path.join(wtSecret, '.env')), 'refused worktrees are untouched');
    assert.ok(ok(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/open']), 'unmerged work survives');

    // --allow-ignored is the only way past the ignored-files guard.
    assert.ok(/wt-secret: removed/.test(tidy(repo, { worktrees: [wtSecret], branches: [], allowIgnored: true, gh: false }).join('')));

    // A worktree whose directory vanished is pruned, not removed.
    g('worktree', 'unlock', wtLocked);
    fs.rmSync(wtLocked, { recursive: true, force: true });
    assert.strictEqual(survey(repo, { gh: false }).worktrees.find((w) => norm(w.path) === norm(wtLocked)).action, 'prune');
    assert.ok(/prune: 1 stale/.test(tidy(repo, { worktrees: [], branches: [], prune: true, gh: false }).join('')));

    const drop = (p, o) => tidy(repo, { worktrees: p ? [p] : [], branches: [], gh: false, ...o }).join('');
    const actionOf = (p) => survey(repo, { gh: false }).worktrees.find((w) => norm(w.path) === norm(p)).action;

    // Any ignored file blocks removal, whatever its name. Installs and builds do not.
    const wtData = path.join(tmp, 'wt-data');
    g('worktree', 'add', '-q', '-b', 'wt-data', wtData);
    put('data.sqlite', 'rows\n', wtData);
    put('web/node_modules/café.js', '\n', wtData);
    put('web/dist/app.js', '\n', wtData);
    assert.ok(/ignored/.test(actionOf(wtData)));
    assert.ok(/wt-data: refused, holds ignored files git cannot restore: data\.sqlite \(/.test(drop(wtData)), 'the blocking file is named');
    fs.rmSync(path.join(wtData, 'data.sqlite'));
    assert.ok(/wt-data: removed/.test(drop(wtData)), 'rebuildable folders do not block, at any depth');

    // A detached worktree may be all that holds its commits.
    const wtLoose = path.join(tmp, 'wt-loose');
    g('worktree', 'add', '-q', '--detach', wtLoose);
    assert.strictEqual(actionOf(wtLoose), 'ask: detached HEAD', 'asked about, even when a branch has its HEAD');
    assert.ok(/wt-loose: removed/.test(drop(wtLoose)), 'and removable then');
    g('worktree', 'add', '-q', '--detach', wtLoose);
    gitIn(wtLoose)('commit', '-qm', 'on no branch', '--allow-empty');
    const loose = run(wtLoose, ['rev-parse', 'HEAD']);
    assert.ok(/wt-loose: refused, detached at .* on no branch/.test(drop(wtLoose, { allowIgnored: true })), 'commits on no branch are not removed');
    fs.rmSync(wtLoose, { recursive: true, force: true });
    assert.ok(/prune: refused/.test(drop(null, { prune: true })), 'nor pruned once the directory is gone');
    assert.ok(/wt-loose: refused, detached/.test(drop(wtLoose)));
    g('branch', 'rescued', loose);
    assert.ok(/prune: 1 stale/.test(drop(null, { prune: true })));

    // A pull request counts only when it was merged into the base.
    let into = 'release';
    const pr = { number: 7, headRefName: 'open', headRefOid: run(repo, ['rev-parse', 'open']), state: 'MERGED' };
    const gh = (_, a) => JSON.stringify([Object.fromEntries(a[a.indexOf('--json') + 1].split(',')   // only what was asked for
      .map((k) => [k, k === 'baseRefName' ? into : pr[k]]))]);
    assert.strictEqual(find(survey(repo, { gh }), 'open').state, 'unmerged', 'merged into another branch is not landed');
    assert.ok(/refused, has commits/.test(tidy(repo, { worktrees: [], branches: ['open'], gh }).join('')));
    into = 'main';
    assert.strictEqual(find(survey(repo, { gh }), 'open').state, 'pr-merged');

    // With no recognisable base, what is checked out is not a stand-in for one.
    const other = path.join(tmp, 'other');
    fs.mkdirSync(other);
    const o = gitIn(other);
    o('init', '-q', '-b', 'work');
    o('config', 'commit.gpgsign', 'false');
    o('commit', '-qm', 'one', '--allow-empty');
    o('checkout', '-qb', 'feature');
    o('commit', '-qm', 'two', '--allow-empty');
    o('checkout', '-q', '--detach');
    const dropFeature = (base) => tidy(other, { worktrees: [], branches: ['feature'], base, gh: false }).join('');
    assert.throws(() => survey(other, { gh: false }), /pass --base/);
    assert.throws(() => dropFeature(null), /pass --base/);
    assert.ok(/refused, has commits that are not in work/.test(dropFeature('work')));

    assert.throws(() => survey(tmp, { gh: false }), /not inside a git repository/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('survey selftest ok');
}

// ---- cli -------------------------------------------------------------------

function args(argv) {
  const o = { worktrees: [], branches: [], base: null, fetch: false, json: false, prune: false, allowIgnored: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') o.base = argv[++i];
    else if (a === '--worktree') o.worktrees.push(argv[++i]);
    else if (a === '--branch') o.branches.push(argv[++i]);
    else if (a === '--fetch') o.fetch = true;
    else if (a === '--json') o.json = true;
    else if (a === '--prune') o.prune = true;
    else if (a === '--allow-ignored') o.allowIgnored = true;
    else if (a === '--no-gh') o.gh = false;
    else if (a !== 'tidy') throw new Error(`unknown argument ${a}`);
  }
  return o;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  try {
    if (argv.includes('--selftest')) selftest();
    else if (argv[0] === 'tidy') {
      const o = args(argv);
      if (!o.worktrees.length && !o.branches.length && !o.prune) throw new Error('tidy needs --worktree, --branch or --prune');
      console.log(tidy(process.cwd(), o).join('\n'));
    } else {
      const o = args(argv);
      const r = survey(process.cwd(), o);
      console.log(o.json ? JSON.stringify(r, null, 1) : format(r));
    }
  } catch (e) {
    if (argv.includes('--selftest')) throw e;
    console.error(`survey: ${e.message}`);
    process.exitCode = 1;
  }
}

module.exports = { survey, tidy, format };
