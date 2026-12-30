// What is the owner's and not ours to change: the paths they protected and their stash.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, posix, relative, resolve } from "node:path";
import { configured, filterName, git, isLfs, lines, must, names, quote, Refusal } from "./git";
import { fixBranch, list, treeOf, type State } from "./ledger";

const emptyTree = (repo: string) => must(repo, "hash-object", "-t", "tree", "/dev/null");
export const tracked = (repo: string, ref: string, spec: string) => names(repo, "diff", "--name-only", "--no-renames", "-z", emptyTree(repo), ref, "--", spec);
const folds = (repo: string) => git(repo, "config", "--bool", "core.ignorecase").out === "true";

/** The same pathspec, deaf to case. */
export function icase(spec: string) {
  const long = spec.match(/^:\(([^)]*)\)/);
  if (long) return `:(${long[1]},icase)${spec.slice(long[0].length)}`;
  if (spec.startsWith(":/")) return `:(top,icase)${spec.slice(2)}`;
  return spec.startsWith(":") ? spec : `:(icase)${spec}`;
}
/** The protected pathspecs as git should match them: on a file system that ignores case, so do they. */
export const guarded = (s: State) => (folds(s.repo) ? s.protect.map(icase) : s.protect);

/** A protected path that is, or holds, a symlink protects where the link leads too. */
export function followLinks(repo: string, ref: string, specs: string[]) {
  const links = new Map(names(repo, "ls-tree", "-r", "-z", ref).filter((r) => r.startsWith("120000")).map((r) => r.slice(r.indexOf("\t") + 1)).map((p) => [p, must(repo, "cat-file", "blob", `${ref}:${p}`)]));
  const root = realpathSync(repo);
  const lands = (path: string, hops = 0): string | null => {
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const at = parts.slice(0, i).join("/"), to = links.get(at);
      if (to === undefined) continue;
      const next = isAbsolute(to) ? relative(root, to) : posix.normalize(posix.join(posix.dirname(at), to));
      if (hops > 40 || isAbsolute(next) || next === ".." || next.startsWith("../")) return null; // outside: nothing to land
      return lands(posix.join(next, ...parts.slice(i)), hops + 1);
    }
    return path;
  };
  const out = [...new Set(specs)];
  for (let i = 0; links.size && i < out.length; i++) {
    for (const p of tracked(repo, ref, folds(repo) ? icase(out[i]!) : out[i]!)) {
      const target = links.has(p) ? lands(p) : null;
      if (target && !out.includes(`:(literal)${target}`)) out.push(`:(literal)${target}`);
    }
  }
  return out;
}

// ---- what a change may add ---------------------------------------------------------------------

/** Whether a link, followed through any other links in the same tree, ends up outside it. */
function leaves(links: Map<string, string>, path: string): boolean {
  let hops = 0;
  const walk = (from: string[], to: string): string[] | null => {
    if (isAbsolute(to) || ++hops > 40) return null;
    let at = from;
    for (const part of to.split("/")) {
      if (part === "..") { if (!at.length) return null; at = at.slice(0, -1); continue; }
      if (part === "." || part === "") continue;
      const next = [...at, part], link = links.get(next.join("/"));
      const through = link === undefined ? next : walk(at, link);
      if (!through) return null;
      at = through;
    }
    return at;
  };
  return !walk(path.split("/").slice(0, -1), links.get(path)!);
}

/**
 * Entries a change adds that nobody would expect to land: links out of the tree and repositories inside
 * it. `range` is what `git diff` compares; `ref` is the commit holding the result, or null for the index.
 */
export function surprises(tree: string, range: string[], ref: string | null) {
  const raw = names(tree, "diff", "--raw", "--ignore-submodules=none", "--no-renames", "--no-abbrev", "-z", ...range);
  const added: { path: string; mode: string }[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [, mode = ""] = raw[i]!.split(" "), path = raw[i + 1]!;
    if (mode === "120000" || (mode === "160000" && !raw[i]!.startsWith(":160000"))) added.push({ path, mode });
  }
  if (!added.length) return [];
  const listed = names(tree, ...(ref ? ["ls-tree", "-r", "-z", ref] : ["ls-files", "-s", "-z"])).filter((r) => r.startsWith("120000"));
  const links = new Map(listed.map((r) => { const hash = r.split(/\s/)[ref ? 2 : 1]!; return [r.slice(r.indexOf("\t") + 1), must(tree, "cat-file", "blob", hash)]; }));
  return added.flatMap(({ path, mode }) => {
    if (mode === "160000") return [{ path, link: false, why: "a repository inside the tree" }];
    return leaves(links, path) ? [{ path, link: true, why: "a link that leads outside the tree" }] : [];
  });
}

/** Files left with more conflict markers than they had (7 long, or longer where .gitattributes says so). `from` is a commit; `to` is one too, or null for the index. */
export function marked(tree: string, from: string, to: string | null) {
  const count = (at: string) => git(tree, "cat-file", "blob", at).out.match(/^(<{7,}|>{7,})( |\r?$)/gm)?.length ?? 0;
  return names(tree, "diff", ...(to ? [from, to] : ["--cached", from]), "--name-only", "--no-renames", "-z", "-G", "^(<<<<<<<|>>>>>>>)")
    .filter((f) => count(`${to ?? ""}:${f}`) > count(`${from}:${f}`));
}

// ---- filters -----------------------------------------------------------------------------------

/** Configured filters that the files here are told to go through, and that are not git-lfs. */
export function filtersInUse(repo: string, ref: string) {
  const attributes = names(repo, "ls-tree", "-r", "-z", ref).filter((r) => r.startsWith("100") && /(^|\/)\.gitattributes$/.test(r.slice(r.indexOf("\t") + 1))).map((r) => git(repo, "cat-file", "blob", r.split(/\s/)[2]!).out);
  const info = resolve(repo, must(repo, "rev-parse", "--git-path", "info/attributes"));
  if (existsSync(info)) attributes.push(readFileSync(info, "utf8"));
  const used = new Set(attributes.flatMap((a) => a.split("\n")).filter((l) => !l.trim().startsWith("#")).flatMap((l) => [...l.matchAll(/(?:^|\s)filter=(\S+)/g)].map((m) => m[1]!)));
  return [...new Set(configured(repo).filter(([k, command]) => k.startsWith("filter.") && !isLfs(command)).map(([k]) => filterName(k)).filter((n) => used.has(n)))];
}

// ---- the stash ---------------------------------------------------------------------------------

/** Every worktree shares one stash list, so an agent can drop or pop what is the owner's. */
const entries = (repo: string) => lines(repo, "stash", "list", "--format=%H%x09%gs").map((l) => ({ hash: l.slice(0, l.indexOf("\t")), message: l.slice(l.indexOf("\t") + 1) }));
const keeper = (s: State, hash: string) => `refs/front-run/${s.run}/stash-${hash}`;

export function holdStash(s: State) {
  s.stash = entries(s.repo);
  for (const e of s.stash) must(s.repo, "update-ref", keeper(s, e.hash), e.hash);
}

export type Note = { text: string; command: string };
export function stashNotes(s: State): Note[] {
  const now = entries(s.repo), have = new Set(now.map((e) => e.hash)), had = new Set(s.stash.map((e) => e.hash));
  const gone = s.stash.filter((e) => !have.has(e.hash)).map((e) => ({
    text: `The stash entry "${e.message}" is gone. Unless you did that yourself, this puts it back:`,
    command: `git -C ${quote(s.repo)} stash store -m ${quote(e.message)} ${e.hash}`,
  }));
  const fresh = now.filter((e) => !had.has(e.hash) && /^(WIP on|On) (\(no branch\)|front-run\/)/.test(e.message));
  if (!fresh.length) return gone;
  // Made in a worktree of ours: it sits on a commit one of them was at.
  const ours = new Set<string>([...list(s.units).flatMap(([, u]) => u.from ?? []), ...list(s.findings).flatMap(([, f]) => f.src ?? []), ...lines(s.repo, "rev-list", `${s.base}..${fixBranch(s)}`)]);
  for (const k of Object.keys(s.units)) {
    if (!existsSync(treeOf(s, k))) continue;
    try { ours.add(must(treeOf(s, k), "rev-parse", "HEAD")); } catch (e) { if (!(e instanceof Refusal)) throw e; } // not a tree of ours any more
  }
  return [...gone, ...fresh.filter((e) => ours.has(must(s.repo, "rev-parse", `${e.hash}^1`))).map((e) => ({
    text: `A stash entry made in one of front-run's worktrees is unfinished work: "${e.message}". This shows it:`,
    command: `git -C ${quote(s.repo)} stash show -p ${e.hash}`,
  }))];
}

/** The ref of an entry that is still there is not needed; one that has gone keeps its ref. */
export function releaseStash(s: State) {
  const have = new Set(entries(s.repo).map((e) => e.hash));
  for (const e of s.stash) if (have.has(e.hash)) git(s.repo, "update-ref", "-d", keeper(s, e.hash));
}
