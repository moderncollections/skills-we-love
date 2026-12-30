// The ledger's state, the git it runs, its lock and its worktrees. See front-run.ts.
import { Database } from "bun:sqlite";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { adminOf, git, gitAs, lines, must, names, quote, refuse, Refusal, trusted, TYPED, useRepo } from "./git";
export * from "./git";

export const LEASE_HOURS = 3, MAX_TRIES = 3;
export const HUNTS = ["claims", "conflicts", "ideas", "siblings", "toothless", "silent", "dead"] as const;
export type Hunt = (typeof HUNTS)[number];
/** What each hunt may record. */
export const RECORDS: Record<Hunt, string[]> = {
  claims: ["stale", "unproven"], conflicts: ["conflict"], ideas: ["idea"], siblings: ["sibling"], toothless: ["toothless"], silent: ["silent"], dead: ["dead"],
};
export type Kind = "hunt" | "check" | "fix" | "build" | "review";
export type Stage = Exclude<Kind, "hunt">;
export type Job = { items: string[]; source?: string; tries?: number };
export type Unit = Job & { kind: Kind; hunt?: Hunt; pass?: number; wave: number; state: "out" | "done" | "lost" | "failed"; at: string; startedAt: string; endedAt?: string; tries: number; from?: string; tree?: boolean; note?: string; unread?: string[] };
export type Move = { name: string; aside: string; stuck?: string };
export type Evidence = { did: string; saw: string };
export type Ask = { question: string; pick: string };
export type Check = { unit: string; verdict: string; evidence: Evidence[]; change?: string; owner?: Ask };
export type Finding = {
  lane: string; at: string; quote?: string; text: string; why: string; about: string[]; stakes: 1 | 2 | 3; by: string; pass: number;
  state: "new" | "holds" | "real" | "unclear" | "duplicate" | "build" | "park" | "drop" | "owner" | "landed" | "built" | "kept" | "reverted" | "rejected";
  checks: Check[]; change?: string; of?: string; owner?: Ask; summary?: string; tries?: Partial<Record<Stage, number>>;
  /** src is the agent's own commit, commit what it became; unit is the job that last recorded a fix. */
  src?: string; commit?: string; branch?: string; unit?: string; raisedLate?: boolean; review?: Evidence & { unit: string; keep: boolean }; reviewedAt?: number; takenOutAt?: number; takenOut?: string;
};
export type Reading = { at: string; used: number; resetsAt: string };
export type State = {
  version: 5; run: string; repo: string; base: string; startedAt: string; open: boolean; hunts: Hunt[]; only: string[]; protect: string[]; skipped: string[]; allow: string[][]; outerBox: boolean; wave: number; seq: number;
  n: Record<string, number>; queue: Record<string, Job[]>; pass: Record<string, number>; dry: string[]; gaveUp: string[];
  units: Record<string, Unit>; findings: Record<string, Finding>; tooBig: string[]; badNames: string[]; filters: string[]; pace: Record<string, { first: Reading; last: Reading }>; usual: Record<string, number>; early?: Record<string, boolean>;
  go?: { at: string; until: string; jobs: number }; pending?: { from: string; to: string }; suite?: { commit: string; passed: boolean; note: string }; ignore?: string; made: string[]; cut?: string; removing: string[]; moves: Move[]; stash: { hash: string; message: string }[];
};

export const now = () => new Date().toISOString();
export const list = <T>(v: Record<string, T>) => Object.entries(v);
export const id = (s: State, letter: string) => `${letter}${(s.n[letter] = (s.n[letter] ?? 0) + 1)}`;
export const flat = (t: string) => t.replace(/\s+/g, " ").trim();
/** Whatever an agent says ends up in briefs and the report, so it is one line and can't open a section. */
export const clean = (t: unknown, max = 600) => flat(String(t).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/<!--/g, "<! --")).slice(0, max).trim();
export const CONTROL = /[\x00-\x1f\x7f\u2028\u2029]/;

// ---- state -------------------------------------------------------------------------------------

const homes = new Map<string, string>();
export function homeOf(repo: string) {
  if (!homes.has(repo)) homes.set(repo, join(resolve(repo, must(repo, "rev-parse", "--git-common-dir")), "front-run"));
  useRepo(dirname(homes.get(repo)!));
  return homes.get(repo)!;
}
export const runDir = (s: State) => join(homeOf(s.repo), s.run);
export const treesDir = (s: State) => resolve(process.env.FRONT_RUN_WORKTREES ?? join(s.repo, ".claude/worktrees"));
export const treeOf = (s: State, name: string) => join(treesDir(s), `front-run-${s.run}-${name}`);
export const fixBranch = (s: State) => `front-run/${s.run}/fixes`;
export const writes = (u: Unit) => u.kind === "fix" || u.kind === "build";

/** The repo a path inside one of our trees belongs to, told by the path, not by anything in the tree. */
export const outOfTrees = (path: string) => resolve(path).replace(/\/\.claude\/worktrees\/front-run-[^/]+(\/.*)?$/, "");

/** The main checkout, wherever in the repo (or in which worktree) an agent happens to stand. */
export function repoRoot(from: string) {
  const path = outOfTrees(from);
  const r = git(path, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (!r.ok) refuse(`${path} is not in a git repo; run this inside it or pass --repo <path>`);
  return basename(r.out) === ".git" ? dirname(r.out) : must(path, "rev-parse", "--show-toplevel");
}

export function load(repo: string): State | null {
  const cur = join(homeOf(repo), "current");
  if (!existsSync(cur)) return null;
  const at = join(homeOf(repo), readFileSync(cur, "utf8").trim(), "state.json");
  if (!existsSync(at)) return null;
  try {
    const s = JSON.parse(readFileSync(at, "utf8"));
    if (s?.version === 5) return s;
  } catch {}
  return refuse(`${at} can't be read. Move it aside (the run's branches stay), then run start again.`);
}

/** Written beside itself and renamed, so a reader never sees half a file. */
export function put(path: string, text: string) {
  try {
    writeFileSync(`${path}.${process.pid}`, text, { mode: 0o600 });
    renameSync(`${path}.${process.pid}`, path);
  } catch (e: any) { refuse(`can't write in ${dirname(path)} (${e?.code})`); }
}
export const save = (s: State) => put(join(runDir(s), "state.json"), JSON.stringify(s));

/** SQLite's own file lock: waiters queue, and the system frees it the moment its holder dies. */
export function locked<T>(repo: string, work: () => T): T {
  const home = homeOf(repo);
  let db: Database | undefined;
  try {
    mkdirSync(home, { recursive: true });
    db = new Database(join(home, "lock.db"));
    db.exec(`PRAGMA busy_timeout=${Number(process.env.FRONT_RUN_LOCK_MS ?? 600_000)}`);
    db.exec("BEGIN IMMEDIATE");
  } catch (e: any) {
    db?.close();
    refuse(/BUSY|locked/i.test(`${e?.code} ${e?.message}`) ? "the ledger is busy; run the same command again" : `can't write in ${home} (${e?.code ?? e?.message})`);
  }
  try { return work(); } finally { db!.exec("ROLLBACK"); db!.close(); }
}

/** Moves the fixes branch only if it is still where it was, so doing it twice changes nothing. */
function swap(s: State, from: string, to: string) {
  const ref = `refs/heads/${fixBranch(s)}`, r = git(s.repo, "update-ref", ref, to, from);
  return { ok: r.ok || must(s.repo, "rev-parse", ref) === to, err: r.err };
}

/** Brings the fixes worktree up to the branch. A git child of a dead command may hold its index a moment. */
function refresh(tree: string) {
  for (let tries = 0; ; tries++) {
    const r = git(tree, "reset", "-q", "--hard");
    if (r.ok) return;
    if (tries >= 10 || !/index\.lock/.test(r.err)) refuse(`could not update ${quote(tree)}: ${clean(r.err)}`);
    Bun.sleepSync(200);
  }
}

/**
 * Every command first finishes what a dead one noted: a removal, or a branch move. `ending` is finish,
 * which goes on past a fixes tree it can't use and leaves it where it is.
 */
export function settle(s: State, ending = false) {
  for (const name of s.removing) {
    const path = treeOf(s, name), admin = adminOf(path);
    rmSync(path, { recursive: true, force: true });
    if (admin) rmSync(admin, { recursive: true, force: true });
  }
  if (s.removing.length) { s.removing = []; save(s); }
  noLinks(s);
  const tree = treeOf(s, "fixes");
  if (!existsSync(tree) && !ending) { ignoreTrees(s); must(s.repo, "worktree", "add", "-q", "-f", tree, fixBranch(s)); }
  // A reset moves whatever branch is checked out here, so it has to be ours.
  let ours = false;
  try { ours = existsSync(tree) && git(tree, "symbolic-ref", "-q", "HEAD").out === `refs/heads/${fixBranch(s)}`; } catch (e) { if (!ending || !(e instanceof Refusal)) throw e; }
  if (!ours && !ending) refuse(`${quote(tree)} is not on ${fixBranch(s)}. Switch it back (${TYPED} -C ${quote(tree)} checkout ${fixBranch(s)}) and run this again.`);
  finishMoves(s);
  if (!s.pending) return;
  const { from, to } = s.pending, at = must(s.repo, "rev-parse", `refs/heads/${fixBranch(s)}`);
  if (at === from) { const r = swap(s, from, to); if (!r.ok) refuse(`could not move ${fixBranch(s)} to ${to.slice(0, 9)}: ${clean(r.err)}`); }
  else if (!git(s.repo, "merge-base", "--is-ancestor", to, at).ok) refuse(`${fixBranch(s)} is at ${at.slice(0, 9)}, but the ledger was moving it from ${from.slice(0, 9)} to ${to.slice(0, 9)}. Put it at one of those, keeping where it is now (${TYPED} -C ${quote(s.repo)} branch -f front-run/${s.run}/left-moved-${at.slice(0, 9)} ${at} && ${TYPED} -C ${quote(s.repo)} update-ref refs/heads/${fixBranch(s)} ${to}), and run this again.`);
  if (ours) {
    // Files matching neither end may be somebody's edits: keep a copy before the reset.
    const matches = (c: string) => git(tree, "diff", "--quiet", c).ok && git(tree, "diff", "--cached", "--quiet", c).ok;
    if (!matches(from) && !matches(to)) {
      const copy = git(tree, "stash", "create");
      if (copy.ok && copy.out) must(s.repo, "branch", "-f", `front-run/${s.run}/left-recovered-${copy.out.slice(0, 9)}`, copy.out);
    }
    refresh(tree);
  }
  delete s.pending;
  save(s);
}

/**
 * One commit on the fixes branch: a fix copied onto it, or one taken back out. It is built without a
 * worktree, noted with the finding's new state in one write, then swapped in, so the ledger is right
 * wherever this dies. `record` changes the finding and is told the new commit.
 */
export function change(s: State, sha: string, out: boolean, record: (commit: string | null) => string): { said: string } | "conflict" {
  const tree = treeOf(s, "fixes"), ref = `refs/heads/${fixBranch(s)}`;
  if (must(tree, "status", "--porcelain", "--untracked-files=no")) refuse(`${quote(tree)} has uncommitted changes, so someone is working in it; commit or undo them, then record again`);
  const head = must(s.repo, "rev-parse", ref), full = must(s.repo, "rev-parse", `${sha}^{commit}`);
  const merged = git(s.repo, "merge-tree", "--write-tree", `--merge-base=${full}${out ? "" : "^"}`, head, `${full}${out ? "^" : ""}`);
  if (merged.code === 1) return "conflict";
  if (!merged.ok) refuse(`git merge-tree failed: ${clean(merged.err || merged.out)}`);
  const next = merged.out.split("\n")[0]!;
  if (next === must(s.repo, "rev-parse", `${head}^{tree}`)) {
    if (!out) refuse(`${full.slice(0, 9)} changes nothing that isn't on the branch already`);
    return { said: record(null) }; // nothing left of it to take out
  }
  const [name, email, date, subject] = must(s.repo, "log", "-1", "--format=%an%x00%ae%x00%aI%x00%s", full).split("\0");
  const message = out ? `Revert "${subject}"\n\nThis reverts commit ${full}.` : must(s.repo, "log", "-1", "--format=%B", full);
  const made = gitAs(s.repo, { GIT_AUTHOR_NAME: name!, GIT_AUTHOR_EMAIL: email!, GIT_AUTHOR_DATE: date! }, "commit-tree", next, "-p", head, "-m", message || "fix");
  if (!made.ok) refuse(`git commit-tree failed: ${clean(made.err)}`);
  // The reset below would silently replace a file nobody has committed.
  const added = names(s.repo, "diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", head, made.out);
  const tracked = new Set(names(tree, "ls-files", "-z"));
  const inWay = added.flatMap((p) => p.split("/").map((_, i, all) => all.slice(0, i + 1).join("/"))).find((p) => {
    const found = lstatSync(join(tree, p), { throwIfNoEntry: false });
    return !!found && !tracked.has(p) && (!found.isDirectory() || added.includes(p));
  });
  if (inWay) refuse(`${quote(join(tree, inWay))} is in the way and isn't committed; move it, then record again`);
  const before = structuredClone({ findings: s.findings, seq: s.seq });
  const said = record(made.out.slice(0, 9));
  s.pending = { from: head, to: made.out };
  save(s);
  const moved = swap(s, head, made.out);
  if (!moved.ok) {
    Object.assign(s, before); // whole objects, so nothing record added stays behind
    delete s.pending;
    save(s);
    refuse(`could not move ${fixBranch(s)}: ${clean(moved.err)}`);
  }
  refresh(tree);
  delete s.pending;
  save(s);
  return { said };
}

// ---- where the worktrees go --------------------------------------------------------------------

/** A link there would put worktrees, and everything done to them, somewhere nobody chose. */
export function noLinks(s: State) {
  if (process.env.FRONT_RUN_WORKTREES) return;
  for (const p of [join(s.repo, ".claude"), join(s.repo, ".claude/worktrees")]) if (lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) refuse(`${p} is a symlink. Set FRONT_RUN_WORKTREES to a folder for the worktrees.`);
}

/** Keeps the worktrees out of `git status` with a .gitignore of our own, not by editing anyone's. */
export function ignoreTrees(s: State) {
  noLinks(s);
  const dir = treesDir(s), ours = !process.env.FRONT_RUN_WORKTREES;
  const missing: string[] = [];
  let at = dir;
  while (!lstatSync(at, { throwIfNoEntry: false })) { missing.push(at); at = dirname(at); }
  mkdirSync(dir, { recursive: true });
  s.made = [...new Set([...s.made, ...missing])];
  if (!ours) return;
  const file = join(dir, ".gitignore"), kept = ".claude/worktrees/.gitignore";
  // Writing it anew would undo the owner's removal of a file of theirs.
  if (!existsSync(file) && (git(s.repo, "ls-files", "--error-unmatch", "--", kept).ok || git(s.repo, "cat-file", "-e", `HEAD:${kept}`).ok)) refuse(`${kept} is a file of this repo and it is missing here; restore it, or set FRONT_RUN_WORKTREES to a folder for the worktrees`);
  if (git(s.repo, "check-ignore", "-q", ".claude/worktrees/x").ok) return;
  try { writeFileSync(file, "*\n", { flag: "wx" }); s.ignore = file; } catch (e: any) { if (e?.code !== "EEXIST") throw e; }
}

export function unignore(s: State) {
  if (s.ignore && existsSync(s.ignore) && readFileSync(s.ignore, "utf8") === "*\n") rmSync(s.ignore);
  for (const d of [...s.made].sort((a, b) => b.length - a.length)) try { rmdirSync(d); } catch {}
}

export function makeTree(s: State, k: string) {
  const u = s.units[k]!, path = treeOf(s, k);
  finishMoves(s);
  if (existsSync(path) && adminOf(path)) return path;
  ignoreTrees(s);
  // A build starts from the base; its reviewer reads the built commit; everyone else reads the fixes.
  const built = u.kind === "review" ? s.findings[u.items[0]!]! : undefined;
  u.from ??= must(s.repo, "rev-parse", `${u.kind === "build" ? s.base : built?.state === "built" ? built.commit! : fixBranch(s)}^{commit}`);
  save(s); // first, so a command killed here leaves a job that still works
  if (!existsSync(path)) { addTree(s, k); return path; }
  // A plain folder sits where the tree goes: its files move into the new tree.
  if (!lstatSync(path).isDirectory()) refuse(`${quote(path)} is where this job's worktree goes, and it is not a folder; move it`);
  const move: Move = { name: k, aside: `${path}.before-${Date.now()}` };
  s.moves.push(move);
  save(s); // before the rename, so the folder is never lost track of
  renameSync(path, move.aside);
  finishMoves(s);
  return path;
}
export const makeScratch = makeTree;
const addTree = (s: State, k: string) => must(s.repo, "worktree", "add", "-q", "-f", "--detach", treeOf(s, k), s.units[k]!.from!);

/** Tree there, files moved in, note cleared. One that can't be stays where it is, noted, for the report. */
export function finishMoves(s: State) {
  for (const m of s.moves.filter((x) => !x.stuck)) {
    const done = () => { s.moves = s.moves.filter((x) => x !== m); };
    const path = treeOf(s, m.name);
    if (!existsSync(m.aside)) { done(); continue; } // the rename never happened
    try {
      if (!(existsSync(path) && adminOf(path))) addTree(s, m.name);
      const clash: string[] = [], moves: string[] = [];
      const walk = (rel: string) => {
        for (const name of readdirSync(join(m.aside, rel))) {
          const p = join(rel, name), there = lstatSync(join(path, p), { throwIfNoEntry: false });
          if (!there) moves.push(p);
          else if (there.isDirectory() && lstatSync(join(m.aside, p)).isDirectory()) walk(p);
          else clash.push(p);
        }
      };
      walk("");
      if (clash.length) { m.stuck = `these would overwrite the repo's files: ${clash.slice(0, 10).join(", ")}`; continue; }
      for (const p of moves) renameSync(join(m.aside, p), join(path, p));
      rmSync(m.aside, { recursive: true, force: true }); // only empty folders are left in it
      done();
    } catch (e) { m.stuck = e instanceof Error ? clean(e.message) : "it failed"; }
  }
  save(s);
}

/** Commits in a job's worktree that no record has taken, oldest last. */
export function unrecorded(s: State, u: Unit, tree: string) {
  const fs = list(s.findings).map(([, f]) => f);
  const have = new Set(fs.map((f) => f.src));
  const builds = fs.filter((f) => f.branch && f.commit).map((f) => f.commit!);
  return lines(tree, "rev-list", "HEAD", "--not", u.from!, fixBranch(s), ...builds).filter((c) => !have.has(c));
}
/** Leaves whatever branch a tree was put on, mid-merge too, so no reset or rebase there can move it. */
export function detach(tree: string) {
  if (git(tree, "symbolic-ref", "-q", "HEAD").ok) must(tree, "update-ref", "--no-deref", "HEAD", must(tree, "rev-parse", "HEAD"));
}

/** Half-done git operations in a tree, by the command that calls each off. */
export function unfinishedGit(tree: string) {
  const at = (p: string) => existsSync(resolve(tree, must(tree, "rev-parse", "--git-path", p)));
  return ([["rebase", "rebase-merge"], ["rebase", "rebase-apply"], ["merge", "MERGE_HEAD"], ["cherry-pick", "CHERRY_PICK_HEAD"], ["revert", "REVERT_HEAD"]] as const).filter(([, p]) => at(p)).map(([verb]) => verb);
}
const status = (tree: string) => names(tree, "status", "--porcelain", "-z", "--untracked-files=all");
/** An untracked link named like something rebuildable (a linked node_modules) is not work. */
export const spare = (tree: string, row: string) => row.startsWith("?? ") && THROWAWAY.test(row.slice(3)) && !!lstatSync(join(tree, row.slice(3)), { throwIfNoEntry: false })?.isSymbolicLink();
export const dirty = (tree: string) => status(tree).some((row) => !spare(tree, row)) || !!unfinishedGit(tree).length;
export const unstage = (tree: string, against: string, path: string) => must(tree, "reset", "-q", against, "--", `:(literal)${path}`);
export const THROWAWAY = /(^|\/)(node_modules|dist|build|target|out|\.next|\.turbo|\.cache|coverage|\.venv|venv|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.DS_Store)(\/|$)|\.(pyc|tsbuildinfo|log)$/;
/** Ignored files that can't be rebuilt. git won't list or commit them, and removing the tree would lose them. */
export function precious(tree: string): string[] {
  const ignored = (...more: string[]) => names(tree, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", ...more);
  const keep = (p: string) => !THROWAWAY.test(p) && !lstatSync(join(tree, p), { throwIfNoEntry: false })?.isSymbolicLink();
  return ignored("--directory").filter(keep).flatMap((p) => (p.endsWith("/") ? ignored("--", p).filter(keep) : [p]));
}
/** Only for a tree with nothing left to lose. Noted first, so one half removed is finished, not read. */
export function remove(s: State, name: string, force = false) {
  const path = treeOf(s, name);
  trusted(path);
  s.removing.push(name);
  save(s);
  const r = git(s.repo, "worktree", "remove", ...(force ? ["--force"] : []), path);
  s.removing = s.removing.filter((x) => x !== name);
  return r;
}

/** A job's tree goes when it is over, unless it holds something nobody recorded. */
export function dropTree(s: State, k: string) {
  const u = s.units[k]!, path = treeOf(s, k);
  if (!existsSync(path)) return;
  // A tree git can't read, or one that isn't ours, is kept: nobody can say there is nothing in it.
  try { if (!writes(u)) remove(s, k, true); else if (!dirty(path) && !unrecorded(s, u, path).length && !precious(path).length) remove(s, k, true); } catch (e) { if (!(e instanceof Refusal)) throw e; }
}

/** At the end, what is left in a tree becomes a commit on a branch. A tree that can't be saved stays. */
export function keepLeftover(s: State, k: string): string | null {
  const u = s.units[k]!, path = treeOf(s, k);
  if (!existsSync(path)) return null;
  try {
    if (!writes(u)) return remove(s, k, true).ok ? null : path;
    // Off whatever branch the agent left it on, so nothing is committed to one of the owner's.
    if (!git(path, "checkout", "-q", "--detach").ok) return path;
    const left = `front-run/${s.run}/left-${k}`;
    const orig = resolve(path, must(path, "rev-parse", "--git-path", "rebase-merge/orig-head"));
    if (existsSync(orig)) git(s.repo, "branch", "-f", `${left}-before-rebase`, readFileSync(orig, "utf8").trim());
    if (dirty(path)) {
      // A repository inside the tree would be committed as an empty pointer and then deleted.
      if (status(path).some((l) => l.endsWith("/"))) return path;
      if (!git(path, "add", "-A").ok) return path;
      if (git(path, "diff", "--cached", "--quiet").ok === false && !git(path, "commit", "-q", "--no-verify", "-m", `unfinished work from ${k}`).ok) return path;
    }
    if (unrecorded(s, u, path).length && !git(s.repo, "branch", "-f", left, must(path, "rev-parse", "HEAD")).ok) return path;
    if (precious(path).length) return path; // never committed: they may be secrets
    return remove(s, k, true).ok ? null : path;
  } catch (e) { if (!(e instanceof Refusal)) throw e; return path; }
}

/**
 * The same for the fixes tree, without moving anything: hand changes become a commit on a branch of
 * their own, so running finish again after a kill makes the same branch.
 */
export function keepFixes(s: State): string | null {
  const tree = treeOf(s, "fixes");
  if (!existsSync(tree)) return null;
  try {
    const head = must(tree, "rev-parse", "HEAD");
    if (!git(s.repo, "merge-base", "--is-ancestor", head, fixBranch(s)).ok) must(s.repo, "branch", "-f", `front-run/${s.run}/left-fixes-commits`, head);
    const changed = status(tree);
    if (changed.some((l) => l.endsWith("/"))) return tree; // a repository inside it
    if (changed.length) {
      must(tree, "add", "-A");
      const commit = must(tree, "commit-tree", must(tree, "write-tree"), "-p", head, "-m", "unfinished work from the fixes tree");
      must(s.repo, "branch", "-f", `front-run/${s.run}/left-fixes`, commit);
    }
    if (precious(tree).length) return tree; // never committed: they may be secrets
    return remove(s, "fixes", true).ok ? null : tree;
  } catch (e) { if (!(e instanceof Refusal)) throw e; return tree; }
}

export const live = (s: State) => list(s.units).filter(([, u]) => u.state === "out");
export const busy = (s: State) => new Set(live(s).filter(([, u]) => u.kind !== "hunt").flatMap(([, u]) => u.items));
export const fileOf = (f: Finding) => f.at.replace(/:\d+(-\d+)?$/, "");
/** Nothing has been done to it yet, so another look can still change what happens. */
export const untouched = (f: Finding) => !f.commit && ["new", "real", "holds", "unclear", "build", "park", "drop"].includes(f.state);
/** A question for the owner raised by the one check it has had, with no fix tried yet. */
const asked = (f: Finding) => f.state === "owner" && !f.commit && !f.unit;
export const needsSecond = (f: Finding) => f.stakes === 3 && f.checks.length === 1 && f.state !== "new" && (untouched(f) || asked(f) || f.state === "duplicate");
export const needsCheck = (f: Finding) => f.state === "new" || needsSecond(f);
export function raise(s: State, k: string, stakes: Finding["stakes"]) {
  const kept = s.findings[k]!;
  if (stakes <= kept.stakes) return;
  // Somebody is already changing it on one check; say so rather than move the bar under them.
  if (live(s).some(([, u]) => writes(u) && u.items.includes(k))) kept.raisedLate ||= stakes === 3;
  else if (untouched(kept)) kept.stakes = stakes;
}
export const stageOf = (f: Finding): Stage | null => (needsCheck(f) ? "check" : f.state === "real" ? "fix" : f.state === "build" ? "build" : (f.state === "landed" && !f.takenOut) || f.state === "built" ? "review" : null);
export const spent = (f: Finding, stage: Stage) => (f.tries?.[stage] ?? 0) >= MAX_TRIES;
export const gaveUp = (f: Finding) => { const stage = stageOf(f); return !!stage && spent(f, stage); };

/** The findings of a job that still have no result from it. */
export function unfinished(s: State, k: string, u: Unit) {
  const wants = { check: (f: Finding) => !f.checks.some((c) => c.unit === k), fix: (f: Finding) => f.state === "real", build: (f: Finding) => f.state === "build", review: (f: Finding) => (f.state === "landed" && !f.takenOut) || f.state === "built", hunt: () => false }[u.kind];
  return u.items.filter((i) => s.findings[i] && wants(s.findings[i]!));
}
