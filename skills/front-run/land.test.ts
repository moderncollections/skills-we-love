// Landing on the fixes branch, and finishing: what must survive a command or an agent that dies.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { branch, commit, done, edit, fakeGit, finished, fixed, next, no, ok, proc, put, repo, sh, state, toFix, tree, useRepos } from "./test-helpers";

useRepos();

const tip = () => sh(repo, "rev-parse", branch());
const count = () => Number(sh(repo, "rev-list", "--count", `main..${branch()}`));
const clean = () => sh(tree("fixes"), "status", "--short");
/** Runs a command with a git that kills it at `word` and then goes on to do the step anyway. */
async function orphaned(args: string[], input: unknown, word: string) {
  const PATH = fakeGit(word, (git) => `kill -9 $PPID; sleep 1; '${git}' "$@"; exit 0`);
  const p = proc([...args, "--repo", repo], { input: JSON.stringify(input), env: { PATH } });
  await p.exited;
  expect(p.signalCode).toBe("SIGKILL");
}
const reject = { reviews: [{ id: "F1", keep: false, did: "ran it", saw: "wrong" }] };

describe("A: landing is a compare-and-swap", () => {
  for (const step of ["merge-tree", "commit-tree", "update-ref", "reset"]) {
    test(`a git child that outlives its killed command at ${step} can't change what the retry settled`, async () => {
      const x = toFix();
      const body = fixed("F1", commit(x));
      await orphaned(["record", x], body, step);
      expect(ok(["record", x], body)).toMatch(/landed/);
      const settled = tip();
      await Bun.sleep(1500); // the orphan does its step now
      expect(tip()).toBe(settled);
      expect(count()).toBe(1);
      expect(clean()).toBe("");
      expect(state().findings.F1).toMatchObject({ state: "landed", commit: settled.slice(0, 9) });
      expect(state().pending).toBeUndefined();
    }, 30_000);
  }
  test("a take-out killed mid-swap is finished by the next command", async () => {
    const x = toFix();
    ok(["record", x], fixed("F1", commit(x)));
    done(x);
    const r = next().review!;
    await orphaned(["record", r], reject, "update-ref");
    expect(state().findings.F1.state).toBe("reverted");
    ok(["record", r], reject);
    await Bun.sleep(1500);
    expect(count()).toBe(2);
    expect(sh(repo, "show", `${branch()}:README.md`)).toContain("100 requests");
    expect(clean()).toBe("");
  }, 30_000);
  test("the copy keeps the author, date and message, and a take-out names the commit", () => {
    const x = toFix();
    put(tree(x), "README.md", "changed\n");
    sh(tree(x), "commit", "-qam", "docs: sixty\n\nbecause the code says so", "--author=An Agent <a@example.com>", "--date=2020-01-02T03:04:05+00:00");
    ok(["record", x], fixed("F1", sh(tree(x), "rev-parse", "HEAD")));
    expect(sh(repo, "log", "-1", "--format=%an|%ae|%aI|%B", branch())).toStartWith("An Agent|a@example.com|2020-01-02T03:04:05");
    expect(sh(repo, "log", "-1", "--format=%B", branch())).toBe("docs: sixty\n\nbecause the code says so");
    done(x);
    const landed = tip(), r = next().review!;
    ok(["record", r], reject);
    expect(sh(repo, "log", "-1", "--format=%B", branch())).toBe(`Revert "docs: sixty"\n\nThis reverts commit ${landed}.`);
  });
  test("uncommitted changes in the fixes worktree, and a change already there, are refused", () => {
    const x = toFix();
    const sha = commit(x);
    put(tree("fixes"), "src/limit.ts", "someone is typing\n");
    expect(no(["record", x], fixed("F1", sha))).toContain("someone is working in it");
    sh(tree("fixes"), "checkout", "-q", "src/limit.ts");
    put(tree("fixes"), "README.md", readFileSync(join(tree(x), "README.md"), "utf8"));
    sh(tree("fixes"), "commit", "-qam", "same change, by hand");
    expect(no(["record", x], fixed("F1", sha))).toContain("changes nothing that isn't on the branch already");
    expect(state().findings.F1.state).toBe("real");
  });
  test("a branch that is somewhere the ledger never put it is refused in words", () => {
    const x = toFix();
    ok(["record", x], fixed("F1", commit(x)));
    const base = sh(repo, "rev-parse", "main"), away = sh(repo, "commit-tree", "-p", base, "-m", "elsewhere", `${base}^{tree}`);
    edit((s) => { s.pending = { from: base, to: tip() }; });
    sh(repo, "update-ref", `refs/heads/${branch()}`, away);
    expect(no(["start"])).toContain("the ledger was moving it from");
    expect(tip()).toBe(away);
  });
  test("edits found while finishing a move are kept on a branch before the reset", () => {
    const x = toFix();
    ok(["record", x], fixed("F1", commit(x)));
    edit((s) => { s.pending = { from: sh(repo, "rev-parse", "main"), to: tip() }; });
    put(tree("fixes"), "src/limit.ts", "typed after the crash\n");
    ok(["start"]);
    const kept = sh(repo, "branch", "--list", "--format=%(refname:short)", "front-run/*/left-recovered-*");
    expect(sh(repo, "show", `${kept}:src/limit.ts`)).toBe("typed after the crash");
    expect(clean()).toBe("");
  });
  test("start refuses a git older than 2.40", async () => {
    const PATH = fakeGit("version", () => `echo 'git version 2.39.5'; exit 0`);
    const r = await finished(proc(["start", "--repo", repo], { env: { PATH } }));
    expect(r.text).toContain("needs git 2.40 or newer");
    expect(existsSync(join(repo, ".claude"))).toBe(false);
  });
});

describe("B: finish with jobs out", () => {
  test("is refused even with --cut until --ended all says the agents are stopped", () => {
    const x = toFix();
    put(tree(x), "half.md", "half\n");
    expect(no(["finish", "--cut", "enough"])).toContain("stop the workflow first");
    expect(existsSync(join(tree(x), "half.md"))).toBe(true);
    expect(no(["finish", "--cut", "enough", "--ended", "1"])).toContain("--ended all, or nothing");
    ok(["finish", "--cut", "enough", "--ended", "all"]);
    expect(sh(repo, "show", `front-run/${state().run}/left-${x}:half.md`)).toBe("half");
    expect(state().units[x].state).toBe("lost");
  });
});
