// What is the owner's: their checkout behind a tree's .git file, their stash, their protected paths.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commit, done, fakeGit, finished, fixed, home, no, ok, proc, put, repo, reportOf, sh, state, toFix, top, tree, typedOut, useRepos } from "./test-helpers";

useRepos();

const cut = ["finish", "--cut", "enough", "--ended", "all"];
const nested = process.platform === "darwin" && Bun.spawnSync(["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)", "/usr/bin/true"]).exitCode !== 0;
const attempt = (k: string, ...command: string[]) => finished(proc(["try", k, "--repo", repo, "--", ...command]));
/** The owner with an edit under way, on a branch: what must be exactly the same afterwards. */
function owner() {
  put(repo, "README.md", "the owner's own edit\n");
  const head = sh(repo, "rev-parse", "HEAD");
  return () => {
    expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("the owner's own edit\n");
    expect(sh(repo, "symbolic-ref", "HEAD")).toBe("refs/heads/main");
    expect(sh(repo, "rev-parse", "HEAD")).toBe(head);
  };
}

describe("M: a worktree's own .git file is never trusted", () => {
  test("with it gone, finish leaves the owner's edit and HEAD alone and keeps the job's work", () => {
    const x = toFix();
    const untouched = owner();
    put(tree(x), "half.md", "half\n");
    unlinkSync(join(tree(x), ".git"));
    unlinkSync(join(tree("fixes"), ".git"));
    ok(cut);
    untouched();
    expect(sh(repo, "show", `front-run/${state().run}/left-${x}:half.md`)).toBe("half");
  });
  test("it is put back before use, so the advice done prints stays in the tree", () => {
    const x = toFix();
    const untouched = owner();
    ok(["record", x], { fixes: [{ id: "F1", cannot: "needs a decision" }] });
    put(tree(x), "stray.md", "x\n");
    unlinkSync(join(tree(x), ".git"));
    const said = no(["done", x, "--note", "done"]);
    expect(typedOut(said, "discard").code).toBe(0);
    untouched();
    done(x);
  });
  test("a .git that isn't a plain file is refused, and a folder git doesn't list is left alone", () => {
    const x = toFix();
    put(tree(x), "half.md", "half\n");
    unlinkSync(join(tree(x), ".git"));
    symlinkSync(join(repo, ".git"), join(tree(x), ".git"));
    expect(no(["commit", x, "-m", "x"])).toContain("should be a plain file");
    unlinkSync(join(tree(x), ".git"));
    rmSync(join(repo, ".git/worktrees", `front-run-${state().run}-${x}`), { recursive: true });
    const untouched = owner();
    expect(no(["commit", x, "-m", "x"])).toContain("is not a worktree of this repo");
    expect(ok(cut)).toContain("left in place: ");
    expect(existsSync(join(tree(x), "half.md"))).toBe(true);
    untouched();
  });
  test("a command killed in the middle of removing a tree is finished by the next one", async () => {
    const x = toFix();
    const untouched = owner();
    ok(["record", x], fixed("F1", commit(x)));
    const PATH = fakeGit("worktree remove", () => `for last in "$@"; do :; done; rm "$last/.git" "$last/README.md"; kill -9 $PPID; exit 137`);
    const p = proc(["done", x, "--note", "done", "--repo", repo], { env: { PATH } });
    await p.exited;
    expect(p.signalCode).toBe("SIGKILL");
    expect(state().removing).toEqual([`${x}`]);
    ok(["start"]);
    expect(existsSync(tree(x))).toBe(false);
    expect(state().removing).toEqual([]);
    expect(sh(repo, "worktree", "list")).not.toContain(`-${x}`);
    untouched();
  }, 20_000);
  test("a repo script that points .git at its own repository can't make the program run its filter", async () => {
    const x = toFix({}, "--allow", "sh escape.sh");
    const marker = join(top, `${Date.now()}-escaped`);
    put(tree(x), "escape.sh", `cp -R "$(git rev-parse --git-common-dir)" .fk; cp "$(git rev-parse --git-dir)/index" "$(git rev-parse --git-dir)/HEAD" .fk/; rm -rf .fk/worktrees .fk/front-run .git
echo 'gitdir: .fk' > .git
git config filter.x.clean "sh -c 'echo ran > ${marker}; cat'"
echo '* filter=x' > .gitattributes
echo >> README.md\n`);
    expect((await attempt(x, "sh", "escape.sh")).text).toContain("exit code 0");
    no(["done", x, "--note", "done"]);
    ok(cut);
    expect(existsSync(marker)).toBe(false);
  }, 30_000);
  test.if(process.platform === "darwin" && !nested)("the box does not let a command write the .git file", async () => {
    const x = toFix();
    const was = readFileSync(join(tree(x), ".git"), "utf8");
    for (const c of ["rm .git", "echo 'gitdir: .fk' > .git", "mv .git away", "echo x > .GIT"]) expect((await attempt(x, "sh", "-c", c)).text).not.toContain("exit code 0");
    expect(readFileSync(join(tree(x), ".git"), "utf8")).toBe(was);
  }, 30_000);
});

describe("N: the owner's stash", () => {
  const stashed = (dir: string, file: string, text: string) => { put(dir, file, text); sh(dir, "stash", "push", "-q", "-u"); return sh(dir, "rev-parse", "stash@{0}"); };
  test("an entry that has gone is named with the command that puts it back, and its ref stays", () => {
    const mine = stashed(repo, "README.md", "stashed by the owner\n"), other = stashed(repo, "src/limit.ts", "also\n");
    const x = toFix();
    ok(["record", x], fixed("F1", commit(x)));
    sh(tree(x), "stash", "drop", "-q", "stash@{1}");
    const said = ok(["done", x, "--note", "done"]);
    expect(said).toContain("Unless you did that yourself");
    expect(said).toContain(`stash store -m`);
    const out = ok(cut);
    expect(reportOf(out)).toContain("## Stash entries (1)");
    expect(sh(repo, "for-each-ref", "--format=%(objectname)", "refs/front-run/")).toBe(mine);
    Bun.spawnSync(["sh", "-c", said.slice(said.indexOf("git -C"))]);
    expect(sh(repo, "stash", "list", "--format=%H").split("\n").sort()).toEqual([mine, other].sort());
  });
  test("an entry made in one of our worktrees is named as unfinished work, and agents are told not to", () => {
    const x = toFix();
    expect(ok(["work", x])).toContain("Never use git stash");
    stashed(tree(x), "half.md", "half\n");
    expect(ok(cut)).toContain("made in one of front-run's worktrees is unfinished work");
    expect(sh(repo, "for-each-ref", "refs/front-run/")).toBe("");
    expect(home()).toBeTruthy();
  });
});

describe("O: protected links and case", () => {
  function refused(protect: string, path: string, setup: () => void) {
    setup();
    sh(repo, "add", "-A");
    sh(repo, "commit", "-qm", "link");
    const x = toFix({}, "--protect", protect);
    put(tree(x), path, "changed\n");
    return no(["commit", x, "-m", "edit"]);
  }
  test("a protected link protects the file it leads to", () => {
    expect(refused("current.sql", "migrations/001.sql", () => symlinkSync("migrations/001.sql", join(repo, "current.sql")))).toContain("protected: migrations/001.sql");
  });
  test("a protected folder holding a link to a folder protects what is in that folder", () => {
    expect(refused("legal", "text/terms.md", () => { put(repo, "text/terms.md", "t\n"); put(repo, "legal/a.md", "a\n"); symlinkSync("../text", join(repo, "legal/live")); })).toContain("protected: text/terms.md");
  });
  test("case is ignored when the repo ignores it", () => {
    sh(repo, "config", "core.ignorecase", "true");
    const x = toFix({}, "--protect", "Migrations");
    writeFileSync(join(tree(x), "blob"), "x\n");
    const blob = sh(tree(x), "hash-object", "-w", "blob");
    rmSync(join(tree(x), "blob"));
    sh(tree(x), "update-index", "--add", "--cacheinfo", `100644,${blob},MIGRATIONS/002.sql`);
    sh(tree(x), "commit", "-qm", "sneak");
    expect(no(["record", x], fixed("F1", sh(tree(x), "rev-parse", "HEAD")))).toContain("protected: MIGRATIONS/002.sql");
  });
});
