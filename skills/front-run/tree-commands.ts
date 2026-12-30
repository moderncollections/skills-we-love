// What an agent does to the commits in its own tree. These stand in for raw git: everything here goes
// through gitAs, so no hook, merge driver or filter from the repo's config runs outside the box.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { guarded, marked, surprises } from "./owner";
import { clean, dirty, detach, fixBranch, git, lines, must, names, now, precious, quote, refuse, spare, THROWAWAY, treeOf, unfinishedGit, unrecorded, unstage, writes, type State, type Unit } from "./ledger";

export type Flags = { job?: string; rev?: string; command: string[]; all: Record<string, string[]> };
export const one = (f: Flags, k: string) => f.all[k]?.[0];
export const many = (f: Flags, k: string) => f.all[k] ?? [];

export const SCRIPT = join(import.meta.dir, "front-run.ts");
/** One of the program's own commands, as printed for an agent to run. */
export const typed = (s: State, verb: string, k: string, more = "") => `bun ${quote(SCRIPT)} ${verb} ${k}${more ? ` ${more}` : ""} --repo ${quote(s.repo)}`;

export function unit(s: State, f: Flags) {
  const k = f.job ?? refuse("which job? e.g. U1");
  const u = s.units[k] ?? refuse(`no job ${k}`);
  if (u.state === "lost" || u.state === "failed") refuse(`${k} was taken back; stop here.${existsSync(treeOf(s, k)) ? ` What you committed stays in ${quote(treeOf(s, k))}.` : ""}`);
  return [k, u] as const;
}

/** The tree of a job that is out and whose work is kept, off whatever branch it was put on. */
function working(s: State, f: Flags, todo: string) {
  const [k, u] = unit(s, f);
  if (u.state !== "out") refuse(`${k} is ${u.state}; there is nothing to do`);
  if (!writes(u)) refuse(`${k} is a ${u.kind} job; nothing it changes is kept, so there is nothing to ${todo}`);
  const tree = treeOf(s, k);
  if (!existsSync(tree) || !u.from) refuse(`${k} has no worktree yet; run work ${k} first`);
  u.at = now();
  detach(tree); // never onto a branch of the owner's
  return { k, u, tree };
}

/** The newest commit under HEAD that is not this job's unrecorded work. */
function recorded(s: State, u: Unit, tree: string) {
  const loose = new Set(unrecorded(s, u, tree));
  return lines(tree, "rev-list", "--first-parent", "HEAD").find((c) => !loose.has(c)) ?? u.from!;
}

export function commit(s: State, f: Flags): string {
  const { k, u, tree } = working(s, f, "commit");
  const message = one(f, "m") ?? refuse('say what changed: -m "<message>"'), amend = !!f.all["amend"], squash = !!f.all["squash"];
  const half = unfinishedGit(tree), rebasing = half.includes("rebase");
  const gitPath = (p: string) => resolve(tree, must(tree, "rev-parse", "--git-path", p));
  const discard = typed(s, "discard", k);
  if (half.length && amend) refuse(`a ${half[0]} is half done; commit without --amend, which finishes it`);
  if (rebasing && squash) refuse("a rebase is half done; commit without --squash, which finishes it");
  // git notes the commit it stopped at. Without that it was killed, and the tree may hold part of one.
  if (existsSync(gitPath("rebase-merge")) && !existsSync(gitPath("rebase-merge/stopped-sha"))) refuse(`the rebase was cut off, so what is in the tree may be only part of a commit; call it off and start again: ${discard}`);
  if (amend && squash) refuse("say --amend or --squash, not both");
  if (squash && half.length) refuse(`a ${half[0]} is half done; finish it, or call it off: ${discard}`);
  // Finishing a rebase of a branch would move that branch.
  if (rebasing && existsSync(gitPath("rebase-merge/head-name")) && readFileSync(gitPath("rebase-merge/head-name"), "utf8").trim() !== "detached HEAD") refuse(`this rebase would move a branch; call it off and start again: ${discard}`);
  if (amend && !unrecorded(s, u, tree).includes(must(tree, "rev-parse", "HEAD"))) refuse("--amend: the last commit here is not an unrecorded one of yours");
  const against = amend ? "HEAD^" : squash ? recorded(s, u, tree) : "HEAD";
  must(tree, "add", "-A");
  const left: string[] = [];
  const odd = surprises(tree, ["--cached", against], null).filter((o) => {
    if (!o.link || !THROWAWAY.test(o.path)) return true;
    unstage(tree, against, o.path);
    left.push(o.path);
    return false;
  });
  const barred = s.protect.length ? names(tree, "diff", "--cached", "--name-only", "--no-renames", "-z", against, "--", ...guarded(s)) : [];
  const no = [...(barred.length ? [`protected: ${barred.join(", ")}`] : []), ...odd.map((o) => `${o.path} (${o.why})`)];
  if (no.length) {
    if (!half.length) must(tree, "reset", "-q"); // a reset would forget the operation it finishes
    refuse(`${no.join(", ")}. Leave it out, or record "cannot".`);
  }
  const said = left.length ? `\nLeft out: ${left.join(", ")} (a link out of the tree to something that can be rebuilt).` : "";
  const torn = half.length ? marked(tree, "HEAD", null) : [];
  if (torn.length) refuse(`conflict markers are still in: ${torn.join(", ")}. Edit them out and run this again.`);
  if (rebasing) return finishRebase(s, u, tree, message, gitPath, discard) + said;
  if (!amend && git(tree, "diff", "--cached", "--quiet", against).ok && half.includes("cherry-pick")) {
    must(tree, "cherry-pick", "--skip");
    return `nothing of that commit is left to bring over${said}`;
  }
  if (!amend && git(tree, "diff", "--cached", "--quiet", against).ok) refuse(`there is nothing to commit${said}`);
  if (squash) must(tree, "reset", "-q", "--soft", against);
  must(tree, "commit", "-q", "--no-verify", ...(amend ? ["--amend"] : []), "-m", message);
  u.at = now();
  return `committed ${must(tree, "rev-parse", "HEAD")}${said}`;
}

/** Carries a stopped rebase on with what is in the tree, under the program's own quiet settings. */
function finishRebase(s: State, u: Unit, tree: string, message: string, gitPath: (p: string) => string, discard: string) {
  if (existsSync(gitPath("rebase-merge"))) writeFileSync(gitPath("rebase-merge/message"), `${message}\n`);
  const empty = git(tree, "diff", "--cached", "--quiet").ok;
  const went = git(tree, "rebase", empty ? "--skip" : "--continue");
  if (unfinishedGit(tree).includes("rebase")) {
    const stuck = names(tree, "diff", "--name-only", "--diff-filter=U", "-z");
    refuse(stuck.length ? `the next commit${stoppedAt(tree)} conflicts in: ${stuck.join(", ")}. Edit them and run this again.` : `the rebase could not go on (${clean(went.err || went.out)}). Call it off: ${discard}`);
  }
  const all = unrecorded(s, u, tree).length > 1 ? `. Your commits are now, oldest first:${waiting(s, u, tree)}` : "";
  if (empty) return `rebase finished; nothing of that commit is left, so record "cannot"${all}`;
  return `committed ${must(tree, "rev-parse", "HEAD")}${all}`;
}

/** The job's commits no record has taken, oldest first, as an agent can read them. */
const waiting = (s: State, u: Unit, tree: string) => unrecorded(s, u, tree).reverse().map((c) => `\n${c} ${clean(git(tree, "log", "-1", "--format=%s", c).out, 80)}`).join("");

/** Ignored files that can't be rebuilt, where one of these commits holds a file: git would write over them without a word. */
function under(tree: string, files: string[], ...commits: string[]) {
  if (!files.length) return [];
  const back = commits.flatMap((c) => names(tree, "ls-tree", "-r", "--name-only", "-z", c)).map((x) => x.toLowerCase()), backs = new Set(back);
  return files.filter((x) => { const at = x.toLowerCase(); return at.split("/").some((_, i, parts) => backs.has(parts.slice(0, i + 1).join("/"))) || back.some((b) => b.startsWith(`${at}/`)); });
}

/** The subject of the commit a rebase stopped at. */
const stoppedAt = (tree: string) => { const r = git(tree, "log", "-1", "--format=%s", "REBASE_HEAD"); return r.ok ? ` ("${clean(r.out, 80)}")` : ""; };

const conflicts = (tree: string) => names(tree, "diff", "--name-only", "--diff-filter=U", "-z").join(", ");

/**
 * Brings a commit (HEAD unless named) to where it can be recorded, in the job's own tree. One of the
 * tree's own goes on top of the fixes branch with all the others not recorded yet. One from elsewhere
 * goes on top of what the tree holds: a build starts from the base and never gets the fixes.
 */
export function rebase(s: State, f: Flags): string {
  const { k, u, tree } = working(s, f, "rebase");
  if (unfinishedGit(tree).length || dirty(tree)) refuse(`the tree has changes or a half-done git operation. Commit them (${typed(s, "commit", k, '-m "<message>"')}), or throw them away: ${typed(s, "discard", k)}`);
  const sha = must(tree, "rev-parse", "--verify", "--end-of-options", `${f.rev ?? "HEAD"}^{commit}`), short = sha.slice(0, 9);
  if (lines(tree, "rev-list", "--parents", "-n", "1", sha)[0]!.split(" ").length !== 2) refuse(`${short} is not a commit with one parent`);
  if (git(tree, "merge-base", "--is-ancestor", sha, fixBranch(s)).ok) refuse(`${short} is on the fixes branch already`);
  const then = `Edit those files, then run ${typed(s, "commit", k, '-m "<message>"')}, which finishes it.`;
  const head = must(tree, "rev-parse", "HEAD");
  const lost = under(tree, precious(tree), sha, ...(u.kind === "build" ? [] : [fixBranch(s)]));
  if (lost.length) refuse(`nothing was changed: this would write over ignored file(s) ${lost.slice(0, 20).join(", ")}. Move or delete them, then run this again.`);
  if (!git(tree, "merge-base", "--is-ancestor", sha, head).ok) {
    const went = git(tree, "cherry-pick", sha), stuck = conflicts(tree);
    if (stuck) return `stopped on a conflict in: ${stuck}. ${then}`;
    if (unfinishedGit(tree).includes("cherry-pick") && git(tree, "diff", "--quiet", "HEAD").ok) { must(tree, "cherry-pick", "--skip"); return `nothing of ${short} is left to bring over; it is here already`; }
    if (!went.ok) refuse(`git cherry-pick failed: ${clean(went.err || went.out)}`);
    return `brought over. Your commits are now, oldest first:${waiting(s, u, tree)}`;
  }
  if (u.kind === "build") refuse(`${short} is in this tree already, and a build stays on the commit it started from`);
  const loose = unrecorded(s, u, tree).reverse();
  if (!loose.includes(sha)) refuse(`${short} is recorded already`);
  // All of them move together: one left behind would be out of the tree with nothing to say so.
  const range = lines(tree, "rev-list", "--parents", head, "--not", `${loose[0]}^`).map((l) => l.split(" "));
  const all = range.every((c) => c.length === 2 && loose.includes(c[0]!));
  let kept = "";
  if (!all && loose.length > 1) {
    // Recorded ones lie between them, so they can't all move; nothing else would lead to the rest.
    const name = `front-run/${s.run}/left-${k}-${head.slice(0, 9)}`;
    must(s.repo, "branch", "-f", name, head);
    kept = ` Only ${short} was moved. The others are kept on ${name}; bring each one that isn't recorded over with this command.`;
  }
  const went = git(tree, "rebase", "--onto", fixBranch(s), ...(all ? [`${loose[0]}^`] : [`${sha}^`, sha]));
  if (unfinishedGit(tree).includes("rebase")) return `stopped on a conflict in: ${conflicts(tree)}, at your commit${stoppedAt(tree)}. ${then}${kept}`;
  if (!went.ok) refuse(`git rebase failed: ${clean(went.err || went.out)}`);
  if (must(tree, "rev-parse", "HEAD") === must(tree, "rev-parse", fixBranch(s))) return `nothing of that commit is left on top of the fixes branch; record "cannot".${kept}`;
  return `rebased, oldest first:${waiting(s, u, tree)}\nCheck each, then record it under its new id.${kept}`;
}

/**
 * Takes a job's tree back to what has been recorded. Commits and files that go are named, with a
 * commit id for each, so any of it can be brought back. Ignored files that can't be rebuilt stay.
 */
export function discard(s: State, f: Flags): string {
  const { k, u, tree } = working(s, f, "discard");
  const spared = precious(tree), half = unfinishedGit(tree);
  // Putting a tracked file back where an ignored one now is would destroy the ignored one; calling a
  // half-done operation off goes back to where it began.
  const orig = resolve(tree, must(tree, "rev-parse", "--git-path", "rebase-merge/orig-head"));
  const first = half.length ? under(tree, spared, "HEAD", ...(existsSync(orig) ? [readFileSync(orig, "utf8").trim()] : [])) : [];
  if (first.length) refuse(`nothing was changed: going back would write over ignored file(s) ${first.slice(0, 20).join(", ")}. Move or delete them, then run this again.`);
  // On branches until this is over, so that a kill in the middle leaves them where finish lists them.
  const held: string[] = [];
  const hold = (sha: string) => { held.push(`front-run/${s.run}/left-${k}-discarded-${sha.slice(0, 9)}`); must(s.repo, "branch", "-f", held.at(-1)!, sha); };
  // Saved before anything is called off: a conflict half resolved is work too.
  const files = names(tree, "status", "--porcelain", "-z", "--untracked-files=all").filter((row) => !spare(tree, row)).map((row) => row.slice(3));
  let saved = "";
  if (files.length && git(tree, "add", "-A").ok) {
    const made = git(tree, "commit-tree", must(tree, "write-tree"), "-p", "HEAD", "-m", `discarded from ${k}`);
    if (made.ok) hold(saved = made.out);
  }
  let before = "";
  for (const verb of half) if (!git(tree, verb, "--abort").ok) {
    // Quitting forgets where the rebase began, and nothing else leads to the commits it was moving.
    if (verb === "rebase" && existsSync(orig)) {
      const sha = readFileSync(orig, "utf8").trim();
      must(s.repo, "branch", "-f", before = `front-run/${s.run}/left-${k}-before-rebase-${sha.slice(0, 9)}`, sha);
    }
    git(tree, verb, "--quit");
  }
  detach(tree);
  const gone = unrecorded(s, u, tree), base = recorded(s, u, tree);
  if (gone.length) hold(must(tree, "rev-parse", "HEAD"));
  const lost = under(tree, spared, base);
  if (lost.length) refuse(`this stopped: going back would write over ignored file(s) ${lost.slice(0, 20).join(", ")}. Move or delete them, then run this again.${saved ? ` What was not committed is in commit ${saved}.` : ""}`);
  must(tree, "reset", "-q", "--hard", base);
  must(tree, "clean", "-q", "-f", "-f", "-d"); // twice: a repository inside the tree too
  if (held.length) must(s.repo, "branch", "-q", "-D", ...new Set(held));
  return [
    `${k}: the tree is back at ${base.slice(0, 9)}.`,
    ...(gone.length ? [`Threw away commit(s): ${gone.join(" ")}`] : []),
    ...(before ? [`git could not call the rebase off; the commits it was moving are kept on ${before}`] : []),
    ...(files.length ? [`Threw away changes to: ${files.join(", ")}${saved ? ` (all of it is in commit ${saved}${files.some((x) => x.endsWith("/")) ? ", except what was in a repository of its own" : ""})` : " (git could not save a copy)"}`] : []),
    ...(gone.length || saved ? [`To bring one back: ${typed(s, "rebase", k, "<id>")}`] : []),
    ...(spared.length ? [`Left alone, ignored files that can't be rebuilt: ${spared.slice(0, 20).join(", ")}`] : []),
  ].join("\n");
}

