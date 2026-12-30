// Every git call the program makes. A job's or the run's worktree is never asked where its repository
// is: agents and repo code can write there, and its .git file decides whose configuration git runs.
import { lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export class Refusal extends Error {}
export const refuse = (why: string): never => { throw new Refusal(why); };
export const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** git as printed for someone to run: advice from here must not set off the repo's hooks either. */
export const TYPED = "git -c core.hooksPath=/dev/null";

/** Nobody's hooks, signing, monitor or background gc runs inside the program's own git calls, a rebase moves no branch, and no conflict is settled from memory (rerere). Work inside a submodule is not looked at; which commit it points to is. */
export const QUIET = ["core.hooksPath=/dev/null", "commit.gpgsign=false", "core.fsmonitor=false", "gc.auto=0", "log.showSignature=false", "diff.ignoreSubmodules=dirty", "rebase.updateRefs=false", "rebase.backend=merge", "rerere.enabled=false"].flatMap((c) => ["-c", c]);

/**
 * Merge drivers and filters are programs in git config, run outside any box when git merges, checks out
 * or adds. Drivers are made to fail (a conflict, never a wrong merge); filters other than git-lfs and
 * the ones the owner allowed are switched off.
 */
const known = new Map<string, [string, string][]>();
let allowed: string[] = [];
export const forget = () => { known.clear(); allowed = []; };
export const allowFilters = (names: string[]) => { allowed = names; };
/** git commands that run no filter or merge driver (write-tree can: it re-reads files that changed), so the config needn't be read for them. */
const INERT = new Set(["rev-parse", "rev-list", "update-ref", "for-each-ref", "cat-file", "ls-tree", "log", "branch", "version", "hash-object", "symbolic-ref", "merge-base", "commit-tree", "config"]);
export function configured(cwd: string, own: string[] = []): [string, string][] {
  const r = Bun.spawnSync(["git", ...own, "-C", cwd, "config", "-z", "--get-regexp", "^(merge\\..*\\.driver|filter\\..*\\.(clean|smudge|process))$"], { stdout: "pipe", stderr: "pipe" });
  return r.stdout.toString().split("\0").filter(Boolean).map((x) => [x.slice(0, x.indexOf("\n")), x.slice(x.indexOf("\n") + 1)]);
}
export const filterName = (key: string) => key.slice("filter.".length, key.lastIndexOf("."));
export const isLfs = (command: string) => !command.trim() || command.trim().startsWith("git-lfs ");
function disarmed(cwd: string, own: string[]) {
  // Asked once for each tree: git config can differ by worktree, folder and the branch checked out.
  const key = own[0] ?? cwd;
  if (!known.has(key)) known.set(key, configured(cwd, own));
  return known.get(key)!.flatMap(([k, command]) => {
    if (k.startsWith("merge.")) return [`--config-env=${k}=FRONT_RUN_FAILS`];
    const name = filterName(k);
    return allowed.includes(name) || isLfs(command) ? [] : [`--config-env=${k}=FRONT_RUN_NOTHING`, `--config-env=filter.${name}.required=FRONT_RUN_NO`];
  });
}

const OURS = /^front-run-\d{8}-\d{4}(-\d+)?-(fixes|U\d+)$/;
let common = "";
export const useRepo = (gitCommonDir: string) => { common = gitCommonDir; };

/** The repository's own record of a worktree, found from its side. */
export function adminOf(tree: string): string | null {
  const real = (p: string) => { try { return realpathSync(p); } catch { return null; } };
  const want = real(tree), all = join(common, "worktrees");
  let dirs: string[] = [];
  try { dirs = readdirSync(all); } catch {}
  for (const name of dirs) {
    let to = "";
    try { to = readFileSync(join(all, name, "gitdir"), "utf8").trim(); } catch { continue; }
    if (want && real(dirname(resolve(all, name, to))) === want) return realpathSync(join(all, name));
  }
  return null;
}

/** What points git at one of our trees, after putting its .git file back to what it has to be. */
export function trusted(tree: string): string[] {
  const admin = adminOf(tree) ?? refuse(`${quote(tree)} is not a worktree of this repo (nothing in ${join(common, "worktrees")} names it), so it was left alone`);
  const dot = join(tree, ".git"), want = `gitdir: ${admin}\n`, found = lstatSync(dot, { throwIfNoEntry: false });
  if (found && !found.isFile()) refuse(`${quote(dot)} should be a plain file and isn't; remove it and run this again`);
  if (!found || readFileSync(dot, "utf8") !== want) writeFileSync(dot, want);
  return [`--git-dir=${admin}`, `--work-tree=${tree}`];
}

export function gitAs(cwd: string, env: Record<string, string>, ...args: string[]) {
  const own = OURS.test(basename(cwd)) ? trusted(cwd) : [];
  // A diff's text is never made by a program from the config, and .gitmodules can't hide a moved submodule.
  const [verb = "", ...rest] = args, asked = ["diff", "log", "show"].includes(verb) ? [verb, "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", ...rest] : args;
  const r = Bun.spawnSync(["git", ...QUIET, ...(INERT.has(verb) ? [] : disarmed(cwd, own)), ...own, "-C", cwd, ...asked], { stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", FRONT_RUN_FAILS: "git merge-file -q -L ours -L base -L theirs %A %O %B; false", FRONT_RUN_NOTHING: "", FRONT_RUN_NO: "false", ...env } });
  return { ok: r.exitCode === 0, code: r.exitCode, out: r.stdout.toString().trimEnd(), err: r.stderr.toString().trim() };
}
export const git = (cwd: string, ...args: string[]) => gitAs(cwd, {}, ...args);
export const must = (cwd: string, ...args: string[]) => { const r = git(cwd, ...args); return r.ok ? r.out : refuse(`git ${args.join(" ")}: ${r.err}`); };
export const lines = (cwd: string, ...args: string[]) => must(cwd, ...args).split("\n").filter(Boolean);
export const names = (cwd: string, ...args: string[]) => must(cwd, ...args).split("\0").map((x) => x.replace(/^\n+/, "")).filter(Boolean);
