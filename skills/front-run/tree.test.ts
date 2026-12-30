// A job's tree: always a real worktree before anything is written there, advice that moves no branch,
// and nothing surprising landing from it.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { pace } from "./front-run";
import { SAW, branch, commit, done, fakeGit, finished, fixed, nestedRepo, next, no, ok, proc, put, repo, reportOf, sh, state, toFix, tree, typedOut, useRepos } from "./test-helpers";

useRepos();

const hunt = () => { ok(["start", "--lanes", "claims"]); return next().hunt!; };
const top = (dir: string) => sh(dir, "rev-parse", "--show-toplevel");

describe("Z1: work makes the tree, and only git's record makes a folder one", () => {
  test("a hunter's brief comes with its own tree already there", () => {
    const k = hunt();
    ok(["work", k]);
    expect(top(tree(k)).endsWith(`-${k}`)).toBe(true);
  });
  test("files left in a plain folder there are moved into the tree, and the owner's work is out of reach", () => {
    put(repo, "README.md", "the owner's own edit\n");
    const k = hunt();
    put(tree(k), "tools/scratch.sh", "echo\n");
    ok(["work", k]);
    expect(top(tree(k)).endsWith(`-${k}`)).toBe(true);
    expect(readFileSync(join(tree(k), "tools/scratch.sh"), "utf8")).toBe("echo\n");
    sh(tree(k), "reset", "-q", "--hard");
    expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("the owner's own edit\n");
  });
  test("one that would overwrite a file of the repo stays aside, nothing is lost, and the report names it", () => {
    const k = hunt();
    put(tree(k), "README.md", "mine\n");
    const brief = ok(["work", k]);
    const aside = state().moves[0].aside;
    expect(brief).toContain(`Files that were where your tree goes are in '${aside}'`);
    expect(readFileSync(join(aside, "README.md"), "utf8")).toBe("mine\n");
    expect(readFileSync(join(tree(k), "README.md"), "utf8")).not.toBe("mine\n");
    const out = ok(["finish", "--cut", "enough", "--ended", "all"]);
    expect(out).toContain(`left in place: ${aside}`);
    expect(reportOf(out)).toContain(aside.split("/").at(-1));
  });
});

describe("Z2: no advice moves a branch", () => {
  test("done detaches first, and its advice stays detached", () => {
    const x = toFix();
    sh(repo, "branch", "theirs");
    const was = sh(repo, "rev-parse", "theirs");
    ok(["record", x], { fixes: [{ id: "F1", cannot: "needs a decision" }] });
    sh(tree(x), "checkout", "-q", "theirs");
    commit(x, "more.txt", "1\n");
    const after = sh(repo, "rev-parse", "theirs");
    const said = no(["done", x, "--note", "done"]);
    const ran = join(repo, "../hook-ran");
    put(repo, ".git/hooks/reference-transaction", `#!/bin/sh\necho ran >> '${ran}'\n`);
    chmodSync(join(repo, ".git/hooks/reference-transaction"), 0o755);
    expect(typedOut(said, "discard").code).toBe(0);
    expect(existsSync(ran)).toBe(false); // nor does it set off the repo's hooks
    expect(sh(repo, "rev-parse", "theirs")).toBe(after);
    expect(after).not.toBe(was);
    done(x);
  });
  test("so does record, before the squash and rebase advice", () => {
    const x = toFix();
    sh(tree(x), "checkout", "-q", "-b", "theirs");
    commit(x, "a.txt", "1\n");
    const two = commit(x, "b.txt", "2\n");
    expect(no(["record", x], fixed("F1", two))).toContain(` commit ${x} --squash -m `);
    expect(sh(tree(x), "branch", "--show-current")).toBe("");
  });
});

describe("Z3: a build is reviewed whole", () => {
  test("the reviewer is shown every commit of it", () => {
    ok(["start", "--lanes", "ideas"]);
    const ks = next().hunt!.split(" ");
    ok(["record", ks[0]!], { findings: [{ lane: "idea", at: "issue:12", text: "Show the limit in the error message", why: "people guess", stakes: 2 }] });
    ks.forEach(done);
    const c = next().check!;
    ok(["record", c], { verdicts: [{ id: "F1", verdict: "build", evidence: SAW, change: "add it" }] });
    done(c);
    const b = next().build!;
    ok(["work", b]);
    const first = commit(b, "src/more.ts", "// one\n"), second = commit(b, "src/more.ts", "// two\n");
    ok(["record", b], fixed("F1", second));
    done(b);
    const r = next().review!;
    const brief = ok(["work", r]);
    expect(brief).toContain(`git log -p --reverse --no-ext-diff --no-textconv ${state().base.slice(0, 9)}..${second.slice(0, 9)}`);
    expect(brief).toContain(`Its commits: ${first.slice(0, 7)}`);
    expect(brief).not.toContain("see the change with git show");
  });
});

describe("Z4: what lands holds no surprises", () => {
  for (const [what, target] of [["absolute", "/etc/hosts"], ["relative, out of the tree", "../../../outside"]] as const) {
    test(`commit and record refuse a link that is ${what}`, () => {
      const x = toFix();
      symlinkSync(target, join(tree(x), "link"));
      expect(no(["commit", x, "-m", "link"])).toContain("link (a link that leads outside the tree)");
      sh(tree(x), "add", "-A");
      sh(tree(x), "commit", "-qm", "link");
      expect(no(["record", x], fixed("F1", sh(tree(x), "rev-parse", "HEAD")))).toContain("adds what can't land: link");
    });
  }
  test("a link through another link is followed; one that stays inside is fine", () => {
    const x = toFix();
    symlinkSync("..", join(tree(x), "src/up"));
    symlinkSync("src/up/../x", join(tree(x), "sneaky"));
    symlinkSync("README.md", join(tree(x), "fine"));
    const said = no(["commit", x, "-m", "links"]);
    expect(said).toContain("sneaky (a link that leads outside");
    expect(said).not.toContain("fine (");
    expect(said).not.toContain("src/up (");
  });
  test("commit leaves a linked node_modules out, says so, and the job can still finish", () => {
    const x = toFix();
    symlinkSync(join(repo, "src"), join(tree(x), "node_modules"));
    put(tree(x), "README.md", "# App\n\nThe limit is 60 requests a minute.\n");
    const said = ok(["commit", x, "-m", "docs: 60"]);
    expect(said).toContain("Left out: node_modules");
    ok(["record", x], fixed("F1", said.match(/committed (\w+)/)![1]!));
    done(x);
    expect(sh(repo, "ls-tree", "--name-only", branch())).not.toContain("node_modules");
  });
  test("a repository inside the tree is refused", () => {
    const x = toFix();
    nestedRepo(join(tree(x), "clone"));
    expect(no(["commit", x, "-m", "clone"])).toContain("clone (a repository inside the tree)");
  });
});

describe("Z5: a rebase front-run suggested is finished by commit", () => {
  test("markers are refused, then the resolved tree is committed, recorded and done", () => {
    const x = toFix();
    const sha = commit(x, "src/limit.ts", "export const LIMIT = 1;\n");
    put(tree("fixes"), "src/limit.ts", "export const LIMIT = 2;\n");
    sh(tree("fixes"), "-c", "core.hooksPath=/dev/null", "commit", "-qam", "by hand");
    const said = no(["record", x], fixed("F1", sha));
    expect(said).not.toContain("git ");
    expect(typedOut(said, "rebase").text).toContain("stopped on a conflict in: src/limit.ts");
    expect(no(["commit", x, "-m", "docs: 60"])).toContain("conflict markers are still in: src/limit.ts");
    put(tree(x), "src/limit.ts", "export const LIMIT = 60;\nexport const WAS = 1;\n");
    const made = ok(["commit", x, "-m", "docs: 60, over the hand edit"]).match(/committed (\w+)/)![1]!;
    expect(sh(tree(x), "status")).not.toContain("rebas");
    ok(["record", x], fixed("F1", made));
    done(x);
    expect(sh(repo, "log", "-1", "--format=%s", branch())).toBe("docs: 60, over the hand edit");
  });
  test("a rebase of a branch is not carried on", () => {
    const x = toFix();
    commit(x, "a.txt", "1\n");
    sh(tree(x), "checkout", "-q", "-b", "theirs");
    const tip = sh(repo, "rev-parse", "theirs");
    Bun.spawnSync(["git", "-c", "commit.gpgsign=false", "-C", tree(x), "rebase", "-f", "--exec", "false", "HEAD~1"]);
    expect(no(["commit", x, "-m", "x"])).toContain(` discard ${x} `);
    expect(sh(repo, "rev-parse", "theirs")).toBe(tip);
  });
});

describe("Z6: early in a window the owner's use is assumed even", () => {
  const at = "2027-01-04T12:00:00Z";
  const weekly = (used: number, resetsAt: string) => ({ name: "weekly", used, resetsAt, hours: 168 });
  const target = (used: number, resetsAt: string, all = false) => pace([weekly(used, resetsAt)], { at, extra: false, all }).text.match(/may go to (\d+)%/)![1];
  test("under a tenth gone, or under 5% used", () => {
    expect(target(4, "2027-01-11T02:00:00Z")).toBe("3");   // 10 h in: 34% at the measured rate, 3% at the even one
    expect(target(4, "2027-01-08T16:00:00Z")).toBe("37");  // 68 h in but 4% used
    expect(target(30, "2027-01-08T16:00:00Z")).toBe("53"); // the same with a measured rate
  });
  test("not close to the reset, nor with --all", () => {
    expect(target(4, "2027-01-04T20:00:00Z")).toBe("97");
    expect(target(4, "2027-01-08T16:00:00Z", true)).toBe("97");
  });
});

describe("Z7: the branch is only moved from where it was read", () => {
  test("a commit made between the read and the swap is not overwritten", async () => {
    const x = toFix();
    const sha = commit(x);
    const fixes = tree("fixes");
    const PATH = fakeGit("update-ref", (real) => `'${real}' -C '${fixes}' -c core.hooksPath=/dev/null -c commit.gpgsign=false commit -q --allow-empty -m moved`);
    const r = await finished(proc(["record", x, "--repo", repo], { env: { PATH }, input: JSON.stringify(fixed("F1", sha)) }));
    expect(r.text).toContain("could not move");
    expect(sh(repo, "log", "-1", "--format=%s", branch())).toBe("moved");
    expect(state().findings.F1.state).toBe("real");
  });
});
