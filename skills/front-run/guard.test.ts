// What is never lost or bypassed: ignored files, start commits, links, commits and the suite.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { REAL, branch, commit, done, fakeGit, fixed, hunted, jobs, next, no, ok, proc, put, repo, reportOf, sh, state, toFix, tree, useRepos } from "./test-helpers";

useRepos();

const cut = ["finish", "--cut", "enough", "--ended", "all"];
function ignoring(rules = ".env\nsecrets/\nnode_modules/\n*.log\ndist\n") {
  put(repo, ".gitignore", rules);
  sh(repo, "add", "-A");
  sh(repo, "commit", "-qm", "ignore");
}

describe("C: ignored files are work too", () => {
  test("done is refused and names them; throwaway ones don't count", () => {
    ignoring();
    const x = toFix();
    ok(["record", x], fixed("F1", commit(x)));
    for (const p of ["node_modules/a/i.js", "run.log", "dist", "secrets/token"]) put(tree(x), p, "x");
    put(tree(x), ".env", "KEY=1\n");
    const said = no(["done", x, "--note", "done"]);
    expect(said).toContain("would be lost: .env, secrets/token.");
    rmSync(join(tree(x), ".env"));
    rmSync(join(tree(x), "secrets"), { recursive: true });
    done(x);
    expect(existsSync(tree(x))).toBe(false);
  });
  test("a taken-back tree is kept, and finish leaves it in place, named, without committing them", () => {
    ignoring();
    const x = toFix();
    put(tree(x), ".env", "KEY=1\n");
    put(tree(x), "half.md", "half\n");
    next("--ended", "all");
    const out = ok(cut);
    const left = `front-run/${state().run}/left-${x}`;
    expect(readFileSync(join(tree(x), ".env"), "utf8")).toBe("KEY=1\n");
    expect(sh(repo, "ls-tree", "-r", "--name-only", left).split("\n")).toContain("half.md");
    expect(sh(repo, "ls-tree", "-r", "--name-only", left).split("\n")).not.toContain(".env");
    expect(reportOf(out)).toContain("or ignored files (never committed)");
    expect(reportOf(out)).toContain(`front-run-${state().run}-${x}\` .env`);
  });
  test("a clean tree with only ignored secrets is not removed when its job is taken back", () => {
    ignoring();
    const x = toFix();
    put(tree(x), ".env", "KEY=1\n");
    next("--ended", "all");
    expect(existsSync(join(tree(x), ".env"))).toBe(true);
  });
});

describe("D: the start commit is saved before the tree is made", () => {
  for (const [when, script] of [["before", () => `kill -9 $PPID; exit 1`], ["after", (git: string) => `'${git}' "$@"; kill -9 $PPID; exit 0`]] as const) {
    test(`a command killed just ${when} worktree add leaves a job that still works`, async () => {
      hunted();
      const c = next().check!;
      ok(["record", c], REAL("F1"));
      done(c);
      const x = next().fix!;
      const p = proc(["work", x, "--repo", repo], { env: { PATH: fakeGit("worktree add", script) } });
      await p.exited;
      expect(p.signalCode).toBe("SIGKILL");
      expect(state().units[x].from).toBe(sh(repo, "rev-parse", branch()));
      ok(["work", x]);
      expect(ok(["record", x], fixed("F1", commit(x)))).toContain("landed");
    }, 20_000);
  }
});

describe("E: no symlink in the worktrees path", () => {
  for (const at of [".claude", ".claude/worktrees"]) {
    test(`${at} as a link that stays inside the repo is refused`, () => {
      mkdirSync(join(repo, "elsewhere"));
      if (at.includes("/")) mkdirSync(join(repo, ".claude"));
      symlinkSync(join(repo, "elsewhere"), join(repo, at));
      expect(no(["start"])).toContain("is a symlink. Set FRONT_RUN_WORKTREES");
      expect(readdirSync(join(repo, "elsewhere"))).toEqual([]);
    });
  }
});

describe("F: fr commit", () => {
  test("commits without the repo's hooks or signing, amends only your own, and prints the commit", () => {
    const x = toFix();
    const mark = join(repo, "hook-ran");
    for (const h of ["pre-commit", "post-commit"]) {
      put(repo, `.git/hooks/${h}`, `#!/bin/sh\ntouch '${mark}'\nexit 1\n`);
      chmodSync(join(repo, ".git/hooks", h), 0o755);
    }
    sh(repo, "config", "commit.gpgsign", "true");
    sh(repo, "config", "gpg.program", "/usr/bin/false");
    expect(no(["commit", x, "-m", "nothing"])).toContain("nothing to commit");
    expect(no(["commit", x, "--amend", "-m", "base"])).toContain("not an unrecorded one of yours");
    put(tree(x), "README.md", "sixty\n");
    ok(["commit", x, "-m", "docs: sixty"]);
    put(tree(x), "extra.md", "e\n");
    const sha = ok(["commit", x, "--amend", "-m", "docs: sixty, and more"]).split(" ")[1]!;
    expect(existsSync(mark)).toBe(false);
    expect(sh(tree(x), "rev-list", "--count", "main..HEAD")).toBe("1");
    expect(ok(["record", x], fixed("F1", sha))).toContain("landed");
    expect(ok(["work", x])).toMatch(/commit U\d+ --repo .* -m "<message>"/);
  });
  test("refuses protected paths at once, and jobs that keep nothing", () => {
    const x = toFix({}, "--protect", "migrations");
    put(tree(x), "migrations/001.sql", "x\n");
    expect(no(["commit", x, "-m", "edit"])).toContain("protected: migrations/001.sql");
    expect(sh(tree(x), "rev-list", "--count", "main..HEAD")).toBe("0");
    ok(cut);
    ok(["start", "--lanes", "claims"]);
    expect(no(["commit", next().hunt!, "-m", "no"])).toContain("nothing it changes is kept");
  });
});

describe("a protected submodule stays on its commit", () => {
  const one = "1".repeat(40), two = "2".repeat(40);
  for (const spec of ["vendor", "vendor/lib"]) test(`--protect ${spec}, even where .gitmodules says to ignore it`, () => {
    put(repo, "vendor/README.md", "x\n");
    put(repo, ".gitmodules", '[submodule "lib"]\n\tpath = vendor/lib\n\turl = ./lib\n\tignore = all\n');
    sh(repo, "add", "-A");
    sh(repo, "update-index", "--add", "--cacheinfo", `160000,${one},vendor/lib`);
    sh(repo, "commit", "-qm", "lib");
    const x = toFix({}, "--protect", spec);
    put(tree(x), "README.md", "# App\n\nThe limit is 60 requests a minute.\n");
    sh(tree(x), "update-index", "--cacheinfo", `160000,${two},vendor/lib`);
    expect(no(["commit", x, "-m", "bump"])).toContain("protected: vendor/lib");
    sh(tree(x), "add", "README.md");
    sh(tree(x), "update-index", "--cacheinfo", `160000,${two},vendor/lib`);
    sh(tree(x), "commit", "-qm", "bump by hand");
    expect(no(["record", x], fixed("F1", sh(tree(x), "rev-parse", "HEAD")))).toContain("vendor/lib");
  });
});

describe("H: the suite ran on the branch", () => {
  test("a failed suite keeps the run open, so a fix can still be taken out", () => {
    ok(["start", "--lanes", "claims"]);
    const k = next().hunt!;
    done(k);
    for (let out = ""; !(out = ok(["next"])).includes("DRY");) for (const j of jobs(out).hunt!.split(" ")) done(j);
    ok(["suite", "--failed", "--note", "bun test: 1 fail"]);
    expect(no(["finish"])).toContain("the full suite failed on the fixes branch");
    ok(["suite", "--passed", "--note", "bun test: 4 pass"]);
    ok(["finish"]);
  });
  test("untracked files in the fixes worktree are refused; ignored ones are not", () => {
    ignoring("*.log\n");
    ok(["start", "--lanes", "claims"]);
    put(tree("fixes"), "new.test.ts", "x\n");
    expect(no(["suite", "--passed", "--note", "bun test: 4 pass"])).toContain("new.test.ts");
    renameSync(join(tree("fixes"), "new.test.ts"), join(tree("fixes"), "out.log"));
    ok(["suite", "--passed", "--note", "bun test: 4 pass"]);
  });
});
