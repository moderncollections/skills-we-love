// The commands that stand in for raw git, the owner's ignore file, pacing around resets, and a folder
// move that survives a kill.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pace } from "./front-run";
import { commit, done, edit, fakeGit, finished, fixed, nestedRepo, next, no, ok, proc, put, repo, sh, soon, state, toFix, top, tree, typedOut, useRepos } from "./test-helpers";

useRepos();

describe("AB: nothing printed for an agent can start a program from git config", () => {
  test("through a conflict, a squash and a discard, the merge driver and filter never run", () => {
    const marker = join(top, `ran-${Date.now()}`), printed: string[] = [];
    put(repo, ".gitattributes", "*.ts merge=mine filter=late\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-qm", "attrs");
    sh(repo, "config", "merge.mine.driver", `touch '${marker}'; true`);
    const x = toFix();
    put(tree(x), "src/limit.ts", "export const LIMIT = 1;\n");
    const sha = ok(["commit", x, "-m", "one"]).match(/committed (\w+)/)![1]!;
    put(tree("fixes"), "src/limit.ts", "export const LIMIT = 2;\n");
    sh(tree("fixes"), "-c", "core.hooksPath=/dev/null", "commit", "-qam", "by hand");
    // Set only now, so none of the git this test runs itself can be what sets it off.
    for (const k of ["clean", "smudge"]) sh(repo, "config", `filter.late.${k}`, `touch '${marker}'; cat`);
    const follow = (said: string, verb: string, message?: string, id?: string) => { printed.push(said); const r = typedOut(said, verb, message, id); printed.push(r.text); return r; };

    expect(follow(no(["record", x], fixed("F1", sha)), "rebase").text).toContain("stopped on a conflict in: src/limit.ts");
    expect(no(["commit", x, "-m", "m"])).toContain("conflict markers are still in: src/limit.ts");
    put(tree(x), "src/limit.ts", "export const LIMIT = 3;\n");
    ok(["commit", x, "-m", "docs: three"]);
    put(tree(x), "src/more.ts", "more\n");
    const two = ok(["commit", x, "-m", "more"]).match(/committed (\w+)/)![1]!;
    expect(follow(no(["record", x], fixed("F1", two)), "commit", "both at once").text).toContain("committed");
    ok(["record", x], { fixes: [{ id: "F1", cannot: "only the messages are being followed here" }] });
    expect(sh(tree(x), "log", "--format=%s", "-2")).toBe("both at once\nby hand");
    put(tree(x), "src/stray.ts", "stray\n");
    expect(follow(no(["done", x, "--note", "done"]), "discard").text).toContain("src/stray.ts");
    done(x);
    expect(existsSync(marker)).toBe(false);
    for (const said of printed) expect(said).not.toMatch(/(^|[`;&|] *|: )git (-c \S+ )*(-C \S+ )?(rebase|reset|checkout|merge|cherry-pick|revert|clean|add|stash) /m);
  }, 60_000);

  test("done prints discard, which keeps ignored secrets, names what went and can bring it back", () => {
    put(repo, ".gitignore", "*.env\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-qm", "ignore");
    const x = toFix();
    ok(["record", x], { fixes: [{ id: "F1", cannot: "needs a decision" }] });
    const base = sh(tree(x), "rev-parse", "HEAD");
    const sha = commit(x, "kept.txt", "kept\n");
    put(tree(x), "loose.txt", "loose\n");
    put(tree(x), "local.env", "secret\n");
    nestedRepo(join(tree(x), "clone"));
    const said = typedOut(no(["done", x, "--note", "done"]), "discard").text;
    expect(said).toContain(`Threw away commit(s): ${sha}`);
    expect(said).toContain("loose.txt");
    expect(said).toContain("except what was in a repository of its own");
    expect(said).toContain("Left alone, ignored files that can't be rebuilt: local.env");
    expect(sh(tree(x), "rev-parse", "HEAD")).toBe(base);
    expect([existsSync(join(tree(x), "local.env")), existsSync(join(tree(x), "loose.txt")), existsSync(join(tree(x), "clone"))]).toEqual([true, false, false]);
    expect(sh(tree(x), "show", `${said.match(/all of it is in commit (\w+)/)![1]!}:loose.txt`)).toBe("loose");
    expect(typedOut(said, "rebase", "m", sha).code).toBe(0);
    expect(readFileSync(join(tree(x), "kept.txt"), "utf8")).toBe("kept\n");
  }, 60_000);

  test("rebasing an earlier commit brings the later ones along, through a conflict", () => {
    const x = toFix();
    const a = commit(x, "src/limit.ts", "export const LIMIT = 1;\n", "first"), b = commit(x, "src/more.ts", "more\n", "second");
    put(tree("fixes"), "src/limit.ts", "export const LIMIT = 2;\n");
    sh(tree("fixes"), "-c", "core.hooksPath=/dev/null", "commit", "-qam", "by hand");
    expect(typedOut(no(["record", x], fixed("F1", a)), "rebase").text).toContain("stopped on a conflict");
    put(tree(x), "src/limit.ts", "export const LIMIT = 3;\n");
    const said = ok(["commit", x, "-m", "first"]);
    const ids = [...said.matchAll(/^(\w{40}) (.*)$/gm)].map((m) => [m[1]!, m[2]!]);
    expect(ids.map(([, m]) => m)).toEqual(["first", "second"]);
    expect(ids.map(([c]) => c)).not.toContain(b);
    expect(sh(tree(x), "show", "HEAD:src/more.ts")).toBe("more");
    expect(ok(["record", x], fixed("F1", ids[0]![0]!))).toContain("landed");
  }, 60_000);

  /** A commit on nothing of ours, as a dead agent's would be. */
  const elsewhere = (path: string, text: string) => {
    sh(repo, "checkout", "-q", "--detach", "main");
    put(repo, path, text);
    sh(repo, "add", path);
    sh(repo, "commit", "-qm", `other ${path}`);
    const sha = sh(repo, "rev-parse", "HEAD");
    sh(repo, "checkout", "-q", "main");
    return sha;
  };
  test("commits brought over go on top of what the tree holds, through a conflict", () => {
    const x = toFix();
    const mine = commit(x, "mine.txt", "mine\n", "mine"), other = elsewhere("other.txt", "other\n");
    expect(ok(["rebase", x, other])).toContain("brought over");
    expect(ok(["rebase", x, other])).toContain("here already");
    expect(sh(tree(x), "rev-parse", "HEAD~1")).toBe(mine);
    expect(ok(["rebase", x, elsewhere("mine.txt", "theirs\n")])).toContain("stopped on a conflict in: mine.txt");
    expect(no(["commit", x, "-m", "m"])).toContain("conflict markers");
    put(tree(x), "mine.txt", "both\n");
    ok(["commit", x, "-m", "both"]);
    expect(sh(tree(x), "log", "--format=%s", "-4").split("\n").slice(0, 3)).toEqual(["both", "other other.txt", "mine"]);
    expect(sh(tree(x), "status")).not.toContain("cherry-pick");
  }, 60_000);

  test("a build never gets the fixes branch, and keeps every commit brought over", () => {
    const x = toFix();
    ok(["record", x], fixed("F1", commit(x)));
    edit((s) => { s.units[x].kind = "build"; s.units[x].from = s.base; s.findings.F1.unit = "U0"; });
    sh(tree(x), "reset", "-q", "--hard", state().base);
    const one = elsewhere("one.txt", "1\n"), two = elsewhere("two.txt", "2\n");
    ok(["rebase", x, one]);
    ok(["rebase", x, two]);
    expect(sh(tree(x), "log", "--format=%s", `${state().base}..HEAD`)).toBe("other two.txt\nother one.txt");
    expect(no(["rebase", x])).toContain("a build stays on the commit it started from");
  }, 60_000);

  test("rebasing the newest commit brings the earlier ones along", () => {
    const x = toFix();
    commit(x, "one.txt", "1\n", "one");
    commit(x, "two.txt", "2\n", "two");
    put(tree("fixes"), "z.txt", "z\n");
    sh(tree("fixes"), "add", "-A");
    sh(tree("fixes"), "-c", "core.hooksPath=/dev/null", "commit", "-qm", "by hand");
    ok(["rebase", x]);
    expect(sh(tree(x), "log", "--format=%s", "-3")).toBe("two\none\nby hand");
  }, 60_000);

  test("with a recorded commit between them, one moves and the rest are kept on a branch", () => {
    const x = toFix(), first = commit(x, "one.txt", "1\n", "one"), mid = commit(x, "two.txt", "2\n", "two"), last = commit(x, "three.txt", "3\n", "three");
    edit((s) => { s.findings.F1.src = mid; });
    const said = ok(["rebase", x, last]);
    expect(sh(repo, "rev-parse", said.match(/kept on (front-run\/\S+);/)![1]!)).toBe(last);
    expect(sh(tree(x), "log", "--format=%s", "-1")).toBe("three");
    ok(["rebase", x, first]);
    expect(sh(tree(x), "log", "--format=%s", "-2")).toBe("one\nthree");
  }, 60_000);

  test("a rebase that was killed can't be finished as if it had stopped", () => {
    const x = toFix(), a = commit(x, "src/limit.ts", "export const LIMIT = 1;\n", "a");
    put(tree("fixes"), "src/limit.ts", "export const LIMIT = 2;\n");
    sh(tree("fixes"), "-c", "core.hooksPath=/dev/null", "commit", "-qam", "by hand");
    expect(ok(["rebase", x, a])).toContain('at your commit ("a")');
    put(tree(x), "src/limit.ts", "export const LIMIT = 3;\n");
    rmSync(join(sh(tree(x), "rev-parse", "--absolute-git-dir"), "rebase-merge/stopped-sha"));
    expect(no(["commit", x, "-m", "a"])).toContain("the rebase was cut off");
    ok(["discard", x]);
  }, 60_000);

  test("conflict markers never land, and taking old ones out does", () => {
    const x = toFix();
    const bad = commit(x, "README.md", "<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n", "torn");
    expect(no(["record", x], fixed("F1", bad))).toContain("holds conflict markers: README.md");
    commit(x, "on-top.txt", "x\n", "on top");
    expect(no(["record", x], fixed("F1", bad))).toContain("It is not your last commit, so start over");
    sh(tree(x), "reset", "-q", "--hard", "HEAD~2");
    const long = commit(x, "README.md", `${"<".repeat(32)} HEAD\na\n`, "long");
    expect(no(["record", x], fixed("F1", long))).toContain("holds conflict markers: README.md");
    put(tree("fixes"), "README.md", "<<<<<<< HEAD\nold\n");
    sh(tree("fixes"), "-c", "core.hooksPath=/dev/null", "commit", "-qam", "by hand");
    ok(["discard", x]);
    ok(["rebase", x, sh(tree("fixes"), "commit-tree", `${bad}^{tree}`, "-p", `${bad}^`, "-m", "again")]);
    put(tree(x), "README.md", "fine\n");
    ok(["commit", x, "--amend", "-m", "fine"]);
    expect(ok(["rebase", x])).toContain("stopped on a conflict in: README.md");
    put(tree(x), "README.md", "fine\n");
    ok(["commit", x, "-m", "fine"]);
    expect(ok(["record", x], fixed("F1", sh(tree(x), "rev-parse", "HEAD")))).toContain("landed");
  }, 60_000);

  test("in the middle of bringing a commit over: no --amend, and a refusal keeps the operation", () => {
    const x = toFix({}, "--protect", "migrations");
    commit(x, "mine.txt", "mine\n", "mine");
    ok(["rebase", x, elsewhere("mine.txt", "theirs\n")]);
    expect(no(["commit", x, "--amend", "-m", "m"])).toContain("a cherry-pick is half done");
    put(tree(x), "mine.txt", "both\n");
    put(tree(x), "migrations/001.sql", "x\n");
    expect(no(["commit", x, "-m", "m"])).toContain("protected: migrations/001.sql");
    expect(sh(tree(x), "status")).toContain("cherry-picking");
    sh(tree(x), "checkout", "HEAD", "--", "migrations/001.sql");
    ok(["commit", x, "-m", "both"]);
    expect(sh(tree(x), "log", "--format=%s", "-2")).toBe("both\nmine");
  }, 60_000);

  test("a job's tree put on a branch of the owner's never moves it", () => {
    const x = toFix();
    sh(tree(x), "checkout", "-q", "-b", "topic");
    const at = sh(repo, "rev-parse", "topic");
    put(tree(x), "a.txt", "a\n");
    ok(["commit", x, "-m", "a"]);
    ok(["discard", x]);
    expect(sh(repo, "rev-parse", "topic")).toBe(at);
  }, 60_000);

  test("rebase refuses a tree with changes, and --squash starts after what is recorded", () => {
    const x = toFix();
    const a = commit(x);
    ok(["record", x], fixed("F1", a));
    commit(x, "b.txt", "b\n", "b");
    put(tree(x), "c.txt", "c\n");
    expect(no(["rebase", x])).toContain("the tree has changes");
    ok(["commit", x, "--squash", "-m", "b and c"]);
    expect(sh(tree(x), "rev-parse", "HEAD~1")).toBe(a);
  }, 60_000);

  test("discard in the middle of a conflict saves the half-made resolution first", () => {
    const x = toFix();
    commit(x, "mine.txt", "mine\n", "mine");
    ok(["rebase", x, elsewhere("mine.txt", "theirs\n")]);
    put(tree(x), "mine.txt", "my careful resolution\n");
    const said = ok(["discard", x]);
    expect(sh(repo, "show", `${said.match(/all of it is in commit (\w+)/)![1]!}:mine.txt`)).toBe("my careful resolution");
    expect(said).toContain("Threw away commit(s)");
  }, 60_000);

  test("a rebase moves no branch of the owner's, and settles no conflict from memory", () => {
    for (const c of ["rebase.updateRefs", "rerere.enabled", "rerere.autoUpdate"]) sh(repo, "config", c, "true");
    const x = toFix(), mine = commit(x, "mine.txt", "mine\n", "mine");
    sh(repo, "branch", "topic", mine);
    put(tree("fixes"), "z.txt", "z\n");
    sh(tree("fixes"), "add", "-A");
    sh(tree("fixes"), "-c", "core.hooksPath=/dev/null", "commit", "-qm", "by hand");
    expect(ok(["rebase", x])).toContain("rebased");
    expect(sh(repo, "rev-parse", "topic")).toBe(mine);
    const theirs = elsewhere("mine.txt", "theirs\n");
    // The owner settled this very conflict once, in our favour: nothing would be left of theirs.
    sh(repo, "checkout", "-q", "--detach", mine);
    Bun.spawnSync(["git", "-C", repo, "cherry-pick", theirs]);
    put(repo, "mine.txt", "mine\n");
    sh(repo, "add", "mine.txt");
    sh(repo, "rerere");
    sh(repo, "reset", "-q", "--hard");
    sh(repo, "checkout", "-q", "main");
    expect(ok(["rebase", x, theirs])).toContain("stopped on a conflict in: mine.txt");
  }, 60_000);

  test("neither rebase nor calling one off writes over an ignored file", () => {
    put(repo, ".gitignore", "scratch.json\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-qm", "ignore");
    const x = toFix(), a = commit(x, "src/limit.ts", "export const LIMIT = 1;\n", "a");
    put(tree(x), ".gitignore", "\n");
    commit(x, "scratch.json", "tracked\n", "b");
    put(tree("fixes"), "src/limit.ts", "export const LIMIT = 2;\n");
    sh(tree("fixes"), "-c", "core.hooksPath=/dev/null", "commit", "-qam", "by hand");
    expect(ok(["rebase", x, a])).toContain("stopped on a conflict");
    put(tree(x), "scratch.json", "secret\n");
    expect(no(["discard", x])).toContain("nothing was changed: going back would write over ignored file(s) scratch.json");
    expect(readFileSync(join(tree(x), "scratch.json"), "utf8")).toBe("secret\n");
    expect(sh(tree(x), "status")).toContain("rebase in progress");
    rmSync(join(tree(x), "scratch.json"));
    ok(["discard", x]);
    put(tree(x), "scratch.json", "secret\n");
    sh(repo, "checkout", "-q", "--detach");
    put(repo, "scratch.json", "theirs\n");
    sh(repo, "add", "-f", "scratch.json");
    sh(repo, "commit", "-qm", "theirs");
    const theirs = sh(repo, "rev-parse", "HEAD");
    sh(repo, "checkout", "-q", "main");
    expect(no(["rebase", x, theirs])).toContain("nothing was changed: this would write over ignored file(s) scratch.json");
    expect(readFileSync(join(tree(x), "scratch.json"), "utf8")).toBe("secret\n");
  }, 60_000);

  test("a discard killed after it cleaned the tree leaves what it threw away on branches", async () => {
    const x = toFix(), mine = commit(x, "mine.txt", "mine\n", "mine");
    put(tree(x), "draft.ts", "draft\n");
    const p = proc(["discard", x, "--repo", repo], { env: { PATH: fakeGit("clean", (real) => `'${real}' "$@"; kill -9 $PPID`) } });
    await finished(p);
    expect(existsSync(join(tree(x), "draft.ts"))).toBe(false);
    const kept = sh(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/front-run/").split("\n").filter((b) => b.includes("discarded"));
    expect(kept.length).toBe(2);
    expect(kept.some((b) => sh(repo, "rev-parse", b) === mine)).toBe(true);
    expect(kept.some((b) => sh(repo, "ls-tree", "--name-only", b).includes("draft.ts"))).toBe(true);
    commit(x, "again.txt", "again\n", "again");
    ok(["discard", x]);
    expect(sh(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/front-run/").split("\n").filter((b) => b.includes("discarded"))).toEqual(kept);
  }, 60_000);

  test("a rebase git can't call off leaves the commits it was moving on a branch", async () => {
    const x = toFix();
    commit(x, "src/limit.ts", "export const LIMIT = 1;\n", "a");
    const last = commit(x, "b.txt", "b\n", "b");
    put(tree("fixes"), "src/limit.ts", "export const LIMIT = 2;\n");
    sh(tree("fixes"), "-c", "core.hooksPath=/dev/null", "commit", "-qam", "by hand");
    expect(ok(["rebase", x])).toContain("stopped on a conflict");
    const r = await finished(proc(["discard", x, "--repo", repo], { env: { PATH: fakeGit("--abort", () => "exit 128") } }));
    expect(r.code).toBe(0);
    expect(sh(repo, "rev-parse", r.text.match(/are kept on (\S+)/)![1]!)).toBe(last);
    expect(sh(tree(x), "status")).not.toContain("rebase in progress");
  }, 60_000);

  test("discard never puts a tracked file back over an ignored one", () => {
    const x = toFix();
    sh(tree(x), "mv", "src/limit.ts", "src/limit.example.ts");
    put(tree(x), ".gitignore", "src/limit.ts\n");
    ok(["commit", x, "-m", "rename"]);
    put(tree(x), "src/limit.ts", "secret\n");
    expect(no(["discard", x])).toContain("would write over ignored file(s) src/limit.ts");
    expect(readFileSync(join(tree(x), "src/limit.ts"), "utf8")).toBe("secret\n");
    rmSync(join(tree(x), "src/limit.ts"));
    ok(["discard", x]);
    expect(readFileSync(join(tree(x), "src/limit.ts"), "utf8")).toContain("60");
  }, 60_000);

  test("a merge driver configured for one branch only never runs either", () => {
    const marker = join(top, `branch-${Date.now()}`);
    put(repo, ".gitattributes", "*.ts merge=mine\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-qm", "attrs");
    put(repo, ".git/main.conf", `[merge "mine"]\n\tdriver = touch '${marker}'; true\n`);
    sh(repo, "config", "includeIf.onbranch:main.path", "main.conf");
    const x = toFix();
    const sha = commit(x, "src/limit.ts", "export const LIMIT = 1;\n", "one");
    put(tree("fixes"), "src/limit.ts", "export const LIMIT = 2;\n");
    sh(tree("fixes"), "-c", "core.hooksPath=/dev/null", "commit", "-qam", "by hand");
    expect(no(["record", x], fixed("F1", sha))).toContain("does not apply");
    expect(existsSync(marker)).toBe(false);
  }, 60_000);

  test("discard calls off a half-done operation, leaves a branch where it was, and never takes the fixes tree", () => {
    const x = toFix();
    sh(repo, "branch", "theirs");
    sh(tree(x), "checkout", "-q", "theirs");
    commit(x, "a.txt", "1\n");
    commit(x, "a.txt", "2\n");
    Bun.spawnSync(["git", "-c", "commit.gpgsign=false", "-C", tree(x), "rebase", "-f", "--exec", "false", "HEAD~1"]);
    const branch = sh(repo, "rev-parse", "theirs");
    ok(["discard", x]);
    expect(sh(repo, "rev-parse", "theirs")).toBe(branch);
    expect(sh(tree(x), "status")).not.toContain("rebas");
    expect(sh(tree(x), "rev-parse", "HEAD")).toBe(state().units[x].from);
    expect(no(["discard", "fixes"])).toContain("no job fixes");
  }, 60_000);
});

describe("AC: the owner's removal of their own ignore file stays", () => {
  test("a tracked .claude/worktrees/.gitignore that is missing is not written again", () => {
    const file = join(repo, ".claude/worktrees/.gitignore");
    put(repo, ".claude/worktrees/.gitignore", "*\n");
    sh(repo, "add", "-f", ".claude/worktrees/.gitignore");
    sh(repo, "commit", "-qm", "theirs");
    rmSync(file);
    expect(no(["start"])).toContain("FRONT_RUN_WORKTREES");
    expect(existsSync(file)).toBe(false);
    sh(repo, "rm", "-q", "--cached", ".claude/worktrees/.gitignore");
    expect(no(["start"])).toContain("FRONT_RUN_WORKTREES");
    expect(existsSync(file)).toBe(false);
  });
});

describe("AD: the even share is kept in long windows only, and judged again after a reset", () => {
  const at = "2027-01-04T12:00:00Z";
  const later = (h: number) => new Date(Date.parse(at) + h * 3_600_000).toISOString();
  const weekly = (used: number, left: number) => ({ name: "weekly", used, resetsAt: later(left), hours: 168 });
  const five = (used: number, left: number) => ({ name: "5-hour", used, resetsAt: later(left), hours: 5 });
  const table = [
    ["weekly 3h left, 5-hour just begun", [weekly(60, 3), five(2, 4.6)], true, 24],
    ["weekly 12h left, 5-hour just begun", [weekly(60, 12), five(2, 4.6)], true, null],
    ["weekly 20h left, 5-hour untouched", [weekly(60, 20), five(0, 5)], true, null],
    ["weekly 4% used 10h in, 5-hour half gone", [weekly(4, 158), five(50, 2.5)], false, null],
  ] as const;
  for (const [name, windows, go, jobs] of table) {
    test(name, () => {
      const p = pace([...windows], { at, extra: false });
      expect(p.go).toBe(go);
      if (jobs !== null) expect(p.jobs).toBe(jobs);
    });
  }
  const read = (w: [number, number], f: [number, number]) => ok(["pace", "--window", `weekly,${w[0]},${soon(w[1])},168`, "--window", `5-hour,${f[0]},${soon(f[1])},5`, "--extra-usage", "off"]);
  test("a weekly reset mid-run brings the reserve back", () => {
    ok(["start", "--lanes", "claims"]);
    read([60, 3], [2, 4.6]);
    expect(read([1, 167], [3, 4.5])).toContain("too early to know your usual use");
    expect(state().early.weekly).toBe(true);
  });
  test("a heavy start keeps the 5-hour window for its owner until they say to use everything", () => {
    const windows = [weekly(60, 3), five(1, 4.9)], usual = { weekly: 0.4, "5-hour": 33 };
    const held = pace(windows, { at, extra: false, usual });
    expect(held.text).toContain("STOP: 5-hour has nothing spare. What is kept back is for the owner's own use");
    expect(pace(windows, { at, extra: false, usual, all: true }).go).toBe(true);
    // A longer window than the raced one needs naming too.
    expect(pace([weekly(60, 100), five(10, 3)], { at, extra: false, all: true }).text).toContain("add --all --race weekly.");
    expect(pace([weekly(60, 100), five(10, 3)], { at, extra: false, all: true, race: "weekly" })).toMatchObject({ go: true, jobs: 24, agents: 24 });
    // Early in the week its even share stays, too.
    expect(pace([weekly(4, 158), five(10, 1)], { at, extra: false, all: true }).go).toBe(false);
    // Racing the 5-hour window never frees the weekly one.
    expect(pace([weekly(90, 100), five(10, 2)], { at, extra: false, all: true, race: "5-hour" }).go).toBe(false);
  });
  test("jobs that died without spending don't make the next ones look cheap", () => {
    ok(["start"]);
    const five = () => ok(["pace", "--window", `5-hour,60,${soon(0.7)},5`, "--extra-usage", "on"]);
    const first = five().match(/GO: \d+/)![0];
    ok(["next", "--n", "48"]);
    ok(["next", "--ended", "all", "--n", "1"]);
    expect(five()).toContain(first);
  });
  test("a 5-hour reset mid-run, while weekly is raced, still goes", () => {
    ok(["start", "--lanes", "claims"]);
    read([60, 3], [2, 4.6]);
    expect(read([62, 2.9], [1, 5])).toContain("GO:");
  });
});

describe("AE: a folder move survives a kill", () => {
  test("killed after the tree is added and before the files move, the next command finishes it", async () => {
    ok(["start", "--lanes", "claims"]);
    const k = next().hunt!;
    put(tree(k), "tools/scratch.sh", "echo\n");
    const PATH = fakeGit("worktree add", (real) => `'${real}' "$@"; kill -9 $PPID; exit 137`);
    const p = proc(["work", k, "--repo", repo], { env: { PATH } });
    await p.exited;
    expect(p.signalCode).toBe("SIGKILL");
    const aside = state().moves[0].aside;
    expect(existsSync(join(aside, "tools/scratch.sh"))).toBe(true);
    ok(["work", k]);
    expect(state().moves).toEqual([]);
    expect(existsSync(aside)).toBe(false);
    expect(readFileSync(join(tree(k), "tools/scratch.sh"), "utf8")).toBe("echo\n");
    done(k);
  }, 30_000);
});
