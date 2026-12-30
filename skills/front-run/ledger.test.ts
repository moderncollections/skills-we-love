// The ledger and git: fixes and builds, the lock, the owner's repo, lost agents, protected paths.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli } from "./front-run";
import { CLAIM, HOLDS, OTHER, REAL, SAW, SCRIPT, branch, commit, done, edit, fakeGit, finished, fixJob, fixed, fresh, home, hunted, next, no, ok, paced, proc, put, repo, reportOf, run, sh, soon, state, statePath, toFix, toFixes, top, tree, useRepos } from "./test-helpers";

useRepos();

const review = (id: string, keep: boolean) => ({ reviews: [{ id, keep, did: "ran the server", saw: keep ? "it allows 60" : "it allows 100" }] });
const show = (path = "README.md") => sh(repo, "show", `${branch()}:${path}`);
const count = () => Number(sh(repo, "rev-list", "--count", `main..${branch()}`));
/** Two findings in two files, both fixed by commits in their own worktrees, nothing recorded yet. */
function twoFixes() {
  toFixes([CLAIM, OTHER]);
  const a = fixJob("F1"), b = fixJob("F2");
  return { a, b, one: commit(a), two: commit(b, "src/limit.ts", "export const LIMIT = 61;\n") };
}

describe("fixing", () => {
  test("a fix lands as one commit on the run's branch, is reviewed, and main never moves", () => {
    const main = sh(repo, "rev-parse", "main");
    const x = toFix();
    expect(ok(["record", x], fixed("F1", commit(x)))).toContain("landed");
    done(x);
    expect(existsSync(tree(x))).toBe(false);
    expect(show()).toContain("60 requests");
    const r = next().review!;
    const text = ok(["work", r]);
    expect(text).toContain('"what_was_done":"it says 60 now"');
    ok(["record", r], review("F1", true));
    done(r);
    expect(sh(repo, "rev-parse", "main")).toBe(main);
    expect(state().findings.F1.state).toBe("kept");
  });
  test("a rejected fix is taken back out", () => {
    const x = toFix();
    ok(["record", x], fixed("F1", commit(x)));
    done(x);
    const r = next().review!;
    ok(["record", r], review("F1", false));
    expect(show()).toContain("100 requests");
    expect(state().findings.F1.state).toBe("reverted");
    expect(ok(["record", r], review("F1", false))).toContain("already recorded");
    expect(count()).toBe(2);
  });
  test("a fixer is told what is waiting for the owner", () => {
    hunted([CLAIM, OTHER]);
    for (const c of next("--n", "2").check!.split(" ")) {
      const id = state().units[c].items[0];
      ok(["record", c], id === "F1" ? REAL(id) : { verdicts: [{ ...REAL(id).verdicts[0], owner: { question: "Which limit was meant?", pick: "60" } }] });
      done(c);
    }
    expect(ok(["work", next().fix!])).toContain('don\'t settle any of these on the way past:\n<<<DATA\n{"id":"F2","at":"src/limit.ts:1","question":"Which limit was meant?"}');
  });
  test("two fixes that clash: the second is told to rebase, and nothing is left half-applied", () => {
    const x = toFix();
    const sha = commit(x);
    put(tree("fixes"), "README.md", "# App\n\nThe limit is 75.\n");
    sh(tree("fixes"), "commit", "-qam", "someone landed first");
    expect(no(["record", x], fixed("F1", sha))).toContain("rebase");
    expect(sh(tree("fixes"), "status", "--short")).toBe("");
    expect(state().findings.F1.state).toBe("real");
    expect(state().pending).toBeUndefined();
  });
});

describe("1: git and the ledger agree", () => {
  test("a bad row anywhere in a batch changes nothing", () => {
    const x = toFix();
    const sha = commit(x);
    expect(no(["record", x], { fixes: [fixed("F1", sha).fixes[0], { id: "F9", cannot: "not mine" }] })).toContain("F9 is not in this job");
    expect(no(["record", x], { fixes: [fixed("F1", sha).fixes[0], { id: "F1", cannot: "twice over" }] })).toContain("twice");
    expect(count()).toBe(0);
    expect(state().findings.F1.state).toBe("real");
  });
  test("when a later row fails in git, the earlier one is saved, named, and the batch can be sent again", () => {
    toFixes([CLAIM, { ...CLAIM, quote: "# App", at: "README.md:1", text: "The heading names a product nobody sells" }]);
    const x = fixJob("F1");
    const one = commit(x), two = commit(x, "extra.md", "new\n");
    put(tree("fixes"), "extra.md", "in the way\n"); // git refuses to overwrite it: not a conflict
    const rows = { fixes: [...fixed("F1", one).fixes, ...fixed("F2", two).fixes] };
    const said = no(["record", x], rows);
    expect(said).toContain("is in the way and isn't committed");
    expect(said).not.toContain("rebase");
    expect(said).toContain("Saved before this: F1: landed as");
    expect(said).toContain("Not saved: F2");
    expect([state().findings.F1.state, state().findings.F2.state]).toEqual(["landed", "real"]);
    rmSync(join(tree("fixes"), "extra.md"));
    const again = ok(["record", x], rows);
    expect(again).toContain("F1: already landed as");
    expect(again).toContain("F2: landed");
    expect(count()).toBe(2);
  });
});

describe("2: the lock", () => {
  const holder = async () => {
    const p = Bun.spawn([process.execPath, "-e", `const {Database}=require("bun:sqlite");const d=new Database(process.argv.at(-1));d.exec("BEGIN IMMEDIATE");console.log("held");setInterval(()=>{},1000)`, join(home(), "lock.db")], { stdout: "pipe" });
    await (p.stdout as ReadableStream).getReader().read();
    return p;
  };
  test("a command waits its turn, gives up in words, and goes the moment the holder is killed -9", async () => {
    ok(["start", "--lanes", "claims"]);
    const h = await holder();
    const refused = await finished(proc(["start", "--repo", repo], { env: { FRONT_RUN_LOCK_MS: "200" } }));
    expect(refused.text).toContain("the ledger is busy");
    const waiting = proc(["start", "--repo", repo], { env: { FRONT_RUN_LOCK_MS: "30000" } });
    await Bun.sleep(400);
    expect(waiting.exitCode).toBeNull();
    const at = Date.now();
    h.kill("SIGKILL");
    expect((await finished(waiting)).text).toContain("Resumed");
    expect(Date.now() - at).toBeLessThan(5000);
  }, 20_000);
  test("40 records at once, some killed -9 half way: nothing acknowledged is lost and nothing is stuck", async () => {
    ok(["start", "--lanes", "claims"]);
    const k = next().hunt!;
    const all = Array.from({ length: 40 }, (_, i) => proc(["record", k, "--repo", repo], { input: JSON.stringify({ findings: [{ ...CLAIM, text: `number${i} thing${i} word${i} item${i}` }] }) }));
    await Bun.sleep(150);
    for (let i = 0; i < 40; i += 4) all[i]!.kill("SIGKILL");
    const said = await Promise.all(all.map(finished));
    const acked = said.flatMap((r, i) => (r.code === 0 ? [`number${i} thing${i} word${i} item${i}`] : []));
    const saved = Object.values<any>(state().findings).map((f) => f.text);
    expect(acked.length).toBeGreaterThanOrEqual(30);
    for (const text of acked) expect(saved).toContain(text);
    expect(new Set(saved).size).toBe(saved.length);
    expect(said.filter((r, i) => r.code !== 0 && i % 4).map((r) => r.text)).toEqual([]);
    const at = Date.now();
    ok(["record", k], { findings: [{ ...CLAIM, text: "one more after all of that" }] });
    expect(Date.now() - at).toBeLessThan(5000);
  }, 40_000);
  test("a folder that can't be written and a broken state file are refusals in words", () => {
    ok(["start", "--lanes", "claims"]);
    const path = statePath();
    chmodSync(home(), 0o500);
    const locked = run(["start"]);
    chmodSync(home(), 0o700);
    if (process.getuid?.()) expect(locked.text).toMatch(/REFUSED: (can't write|the ledger)/);
    writeFileSync(path, "{half");
    expect(no(["board"])).toContain(`${path} can't be read. Move it aside`);
    expect(no(["start"])).toContain("Move it aside");
    renameSync(path, `${path}.bad`);
    expect(ok(["start", "--lanes", "claims"])).toStartWith("Started");
  });
});

describe("3: git runs without anyone's extensions", () => {
  test("failing hooks, gpgsign with no key and an fsmonitor touch none of the program's git", () => {
    const x = toFix();
    const sha = commit(x);
    const hooks = join(top, `hooks${Date.now()}`), mark = `${hooks}.ran`;
    for (const h of ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-checkout", "post-rewrite", "reference-transaction", "monitor"]) put(hooks, h, `#!/bin/sh\necho ${h} >> '${mark}'\nexit 1\n`), chmodSync(join(hooks, h), 0o755);
    for (const [k, v] of [["core.hooksPath", hooks], ["commit.gpgsign", "true"], ["gpg.program", "/usr/bin/false"], ["core.fsmonitor", join(hooks, "monitor")]]) sh(repo, "config", k!, v!);
    ok(["record", x], fixed("F1", sha));
    done(x);
    const r = next().review!;
    ok(["work", r]);
    ok(["record", r], review("F1", false));
    expect(state().findings.F1.state).toBe("reverted");
    expect(existsSync(mark)).toBe(false);
  });
});

describe("4: the owner's repo is not edited", () => {
  test("worktrees hide behind their own .gitignore, which finish removes; info/exclude is left alone", () => {
    const exclude = join(repo, ".git/info/exclude");
    const was = existsSync(exclude) ? readFileSync(exclude, "utf8") : null;
    ok(["start", "--lanes", "claims"]);
    expect(existsSync(exclude) ? readFileSync(exclude, "utf8") : null).toBe(was);
    expect(readFileSync(join(repo, ".claude/worktrees/.gitignore"), "utf8")).toBe("*\n");
    expect(sh(repo, "status", "--short")).toBe("");
    ok(["finish", "--cut", "enough", "--ended", "all"]);
    expect(existsSync(join(repo, ".claude"))).toBe(false);
  });
  test("a .gitignore that was already there is kept", () => {
    put(repo, ".claude/worktrees/.gitignore", "mine\n");
    ok(["start", "--lanes", "claims"]);
    ok(["finish", "--cut", "enough", "--ended", "all"]);
    expect(readFileSync(join(repo, ".claude/worktrees/.gitignore"), "utf8")).toBe("mine\n");
  });
  test("a .claude that leads out of the repo is refused, and so is a path with control characters", () => {
    const out = `${repo}-outside`;
    mkdirSync(out);
    symlinkSync(out, join(repo, ".claude"));
    expect(no(["start"])).toContain("FRONT_RUN_WORKTREES");
    expect(readdirSync(out)).toEqual([]);
    fresh(`bad\nname`);
    expect(no(["start"])).toContain("control characters");
  });
  test("a fixes worktree that is gone comes back from the branch", () => {
    const x = toFix();
    const sha = commit(x);
    rmSync(tree("fixes"), { recursive: true });
    expect(ok(["record", x], fixed("F1", sha))).toContain("landed");
    expect(readFileSync(join(tree("fixes"), "README.md"), "utf8")).toContain("60 requests");
  });
});

describe("5: losing an agent never loses work", () => {
  const taken = () => next("--ended", "all");
  test("only --ended or three quiet hours take a job back", () => {
    ok(["start", "--lanes", "claims"]);
    const k = next().hunt!;
    edit((s) => { s.units[k].at = soon(-2.5); });
    paced();
    expect(ok(["next"])).toContain("Nothing new");
    expect(state().units[k].state).toBe("out");
    edit((s) => { s.units[k].at = soon(-3.1); });
    const again = next().hunt!;
    expect(state().units[k].state).toBe("lost");
    expect(again).not.toBe(k);
    for (const call of [["work", k], ["done", k, "--note", "late"], ["record", k]]) expect(no(call, { findings: [CLAIM] })).toContain(`${k} was taken back; stop here.`);
  });
  test("a lost hunt goes to a new job with its pass and count, and is given up after three", () => {
    ok(["start", "--lanes", "claims"]);
    let k = next().hunt!;
    const items = state().units[k].items;
    for (const tries of [1, 2]) {
      k = taken().hunt!;
      expect(state().units[k]).toMatchObject({ items, tries, pass: 1 });
    }
    paced();
    expect(ok(["next", "--ended", "all"])).toContain(`Gave up on: the claims lane, ${k} (claims hunt)`);
    expect(ok(["board"])).toContain("gave up on");
    expect(reportOf(ok(["finish"]))).toContain("- gave up on 2:");
  });
  test("a finding's tries are counted per stage, and at three it is left where it is and listed", () => {
    hunted();
    for (let i = 0; i < 3; i++) { expect(next(i ? "--ended" : "--n", i ? "all" : "1").check).toBeTruthy(); }
    paced();
    expect(ok(["next", "--ended", "all"])).not.toMatch(/"check"/);
    expect(state().findings.F1).toMatchObject({ state: "new", tries: { check: 3 } });
    const report = reportOf(ok(["finish", "--cut", "stuck", "--ended", "all"]));
    expect(report).toContain("(gave up after 3 tries to check it)");
  });
  test("a lost fix with work in it keeps its tree; the next agent is told where; finish puts it on a branch", () => {
    const x = toFix();
    put(tree(x), "half.md", "half done\n");
    const old = tree(x);
    const y = taken().fix!;
    expect(existsSync(join(old, "half.md"))).toBe(true);
    expect(ok(["work", y])).toContain(`unfinished work in '${old}'`);
    expect(no(["record", x], fixed("F1", "abcdefa"))).toContain(`What you committed stays in '${old}'`);
    const out = ok(["finish", "--cut", "enough", "--ended", "all"]);
    const left = `front-run/${state().run}/left-${x}`;
    expect(out).toContain(`leftovers: ${left}`);
    expect(reportOf(out)).toContain(`- \`${left}\``);
    expect(sh(repo, "show", `${left}:half.md`)).toBe("half done");
    expect(sh(repo, "log", "-1", "--format=%s", left)).toBe(`unfinished work from ${x}`);
    expect(existsSync(old)).toBe(false);
  });
  test("unrecorded commits are work too, and read-only trees are never kept", () => {
    const x = toFix();
    commit(x);
    taken();
    expect(existsSync(tree(x))).toBe(true);
    ok(["finish", "--cut", "enough", "--ended", "all"]);
    expect(sh(repo, "show", `front-run/${state().run}/left-${x}:README.md`)).toContain("60 requests");
    ok(["start", "--lanes", "toothless"]);
    const h = next().hunt!;
    ok(["work", h]);
    put(tree(h), "scratch.md", "x\n");
    taken();
    expect(existsSync(tree(h))).toBe(false);
  });
});

describe("nothing lands on or moves a branch of the owner's", () => {
  test("a job's tree left on their branch is committed off it", () => {
    const x = toFix();
    sh(repo, "checkout", "-q", "--detach");
    sh(tree(x), "checkout", "-q", "main");
    put(tree(x), "half.md", "half\n");
    const main = sh(repo, "rev-parse", "main");
    ok(["finish", "--cut", "enough", "--ended", "all"]);
    expect(sh(repo, "rev-parse", "main")).toBe(main);
    expect(sh(repo, "show", `front-run/${state().run}/left-${x}:half.md`)).toBe("half");
  });
  test("a fixes tree switched to their branch is refused, not reset or picked onto", () => {
    const x = toFix();
    const sha = commit(x);
    sh(repo, "checkout", "-q", "--detach");
    sh(tree("fixes"), "checkout", "-q", "main");
    const main = sh(repo, "rev-parse", "main");
    expect(no(["record", x], fixed("F1", sha))).toContain("is not on front-run/");
    edit((s) => { s.pending = { from: main, to: main }; });
    expect(no(["start"])).toContain("Switch it back");
    expect(sh(repo, "rev-parse", "main")).toBe(main);
  });
});

describe("6: one fix is one whole commit", () => {
  test("a fix built on a commit nobody recorded is refused", () => {
    const x = toFix();
    commit(x, "a.txt", "a\n"), commit(x, "b.txt", "b\n");
    const two = commit(x, "c.txt", "c\n");
    expect(no(["record", x], fixed("F1", two))).toContain("2 earlier commits are not in this fix; squash them");
    expect(count()).toBe(0);
  });
  test("an earlier commit this job already recorded is fine", () => {
    toFixes([CLAIM, { ...CLAIM, quote: "# App", at: "README.md:1", text: "The heading names a product nobody sells" }]);
    const x = fixJob("F1");
    const one = commit(x), two = commit(x, "b.txt", "b\n");
    expect(no(["record", x], fixed("F2", two))).toContain("1 earlier commit is not");
    ok(["record", x], { fixes: [...fixed("F1", one).fixes, ...fixed("F2", two).fixes] });
    done(x);
    expect(count()).toBe(2);
  });
  test("a merge commit is refused", () => {
    const x = toFix();
    sh(tree(x), "switch", "-qc", "tmp-side");
    commit(x, "side.txt", "s\n");
    sh(tree(x), "switch", "-q", "--detach", "HEAD~1");
    commit(x, "main.txt", "m\n");
    sh(tree(x), "merge", "-q", "--no-ff", "tmp-side", "-m", "merge");
    expect(no(["record", x], fixed("F1", sh(tree(x), "rev-parse", "HEAD")))).toContain("merge commit");
  });
  test("done is refused while the tree holds changes or commits nobody recorded", () => {
    const x = toFix();
    ok(["record", x], { fixes: [{ id: "F1", cannot: "needs a decision first" }] });
    put(tree(x), "stray.md", "x\n");
    expect(no(["done", x, "--note", "done"])).toContain("uncommitted or untracked changes");
    sh(tree(x), "add", "-A");
    sh(tree(x), "commit", "-qm", "stray");
    const said = no(["done", x, "--note", "done"]);
    expect(said).toContain("1 commit(s) nobody recorded");
    expect(said).toContain(` discard ${x} --repo `);
    sh(tree(x), "reset", "-q", "--hard", state().units[x].from);
    done(x);
    expect(existsSync(tree(x))).toBe(false);
  });
  test("a build is detached, must be recorded at HEAD, gets its branch then, and is reviewed at that commit", () => {
    ok(["start", "--lanes", "ideas"]);
    const ks = next().hunt!.split(" ");
    ok(["record", ks[0]!], { findings: [{ lane: "idea", at: "issue:12", text: "Show the limit in the error message", why: "people guess", stakes: 2 }] });
    ks.forEach(done);
    const c = next().check!;
    expect(ok(["work", c])).toContain("build|park|drop");
    ok(["record", c], { verdicts: [{ id: "F1", verdict: "build", evidence: SAW, change: "add it to the message" }] });
    done(c);
    const b = next().build!;
    ok(["work", b]);
    const named = `front-run/${state().run}/F1`;
    expect(sh(tree(b), "branch", "--show-current")).toBe("");
    const first = commit(b, "src/limit.ts", "export const LIMIT = 60; // shown\n");
    commit(b, "src/more.ts", "// second part\n");
    expect(no(["record", b], fixed("F1", first))).toContain("the commit your worktree is on");
    expect(sh(repo, "branch", "--list", named)).toBe("");
    ok(["record", b], fixed("F1", sh(tree(b), "rev-parse", "HEAD")));
    done(b);
    expect(sh(repo, "show", `${named}:src/limit.ts`)).toContain("shown");
    expect(show("src/limit.ts")).not.toContain("shown");
    const r = next().review!;
    ok(["work", r]);
    expect(readFileSync(join(tree(r), "src/more.ts"), "utf8")).toContain("second part");
  });
});

describe("7: protected paths", () => {
  const refused = (change: (x: string) => void, path = "migrations") => {
    const x = toFix({}, "--protect", path);
    change(x);
    sh(tree(x), "add", "-A");
    sh(tree(x), "commit", "-qm", "touch");
    return no(["record", x], fixed("F1", sh(tree(x), "rev-parse", "HEAD")));
  };
  test("a protected file can't be changed", () => {
    expect(refused((x) => put(tree(x), "migrations/001.sql", "x\n"))).toContain("protected: migrations/001.sql");
    const x = fixJob("F1");
    sh(tree(x), "reset", "-q", "--hard", "HEAD~1");
    expect(ok(["work", x])).toContain('Never change these paths:\n<<<DATA\n"migrations"\nDATA>>>');
    ok(["record", x], { fixes: [{ id: "F1", cannot: "the migration has been applied" }] });
    expect(state().findings.F1.state).toBe("owner");
  });
  test("nor moved away", () => { expect(refused((x) => { mkdirSync(join(tree(x), "old")); sh(tree(x), "mv", "migrations/001.sql", "old/001.sql"); })).toContain("protected: migrations/001.sql"); });
  test("nor deleted", () => { expect(refused((x) => rmSync(join(tree(x), "migrations/001.sql")))).toContain("protected: migrations/001.sql"); });
  test("nor added under it with an odd name", () => { expect(refused((x) => put(tree(x), "migrations/é \"2\".sql", "x\n"))).toContain('protected: migrations/é "2".sql'); });
  test("squashed back to clean is fine: what is judged is the commits that would be copied", () => {
    const x = toFix({}, "--protect", "migrations");
    const was = readFileSync(join(tree(x), "migrations/001.sql"), "utf8");
    commit(x, "migrations/001.sql", "x\n");
    commit(x, "migrations/001.sql", was);
    sh(tree(x), "reset", "-q", "--soft", "HEAD~2");
    // Squashed, it is clean: the net change is what gets copied.
    commit(x);
    expect(ok(["record", x], fixed("F1", sh(tree(x), "rev-parse", "HEAD")))).toContain("landed");
  });
  test("a build that changed a protected file and put it back is refused", () => {
    ok(["start", "--lanes", "ideas", "--protect", "migrations"]);
    const ks = next().hunt!.split(" ");
    ok(["record", ks[0]!], { findings: [{ lane: "idea", at: "issue:12", text: "Show the limit in the error message", why: "people guess", stakes: 2 }] });
    ks.forEach(done);
    const c = next().check!;
    ok(["record", c], { verdicts: [{ id: "F1", verdict: "build", evidence: SAW, change: "add it" }] });
    done(c);
    const b = next().build!;
    ok(["work", b]);
    const was = readFileSync(join(tree(b), "migrations/001.sql"), "utf8");
    commit(b, "migrations/001.sql", "x\n");
    commit(b, "migrations/001.sql", was);
    expect(no(["record", b], fixed("F1", commit(b)))).toContain("protected: migrations/001.sql");
  });
  test("a --protect or --only that matches nothing is refused by name", () => {
    for (const flag of ["--protect", "--only"]) for (const bad of ["migrations,src", "migration", "src/src"]) expect(no(["start", flag, bad])).toContain(`${flag} "${bad}" matches no tracked file`);
    expect(existsSync(join(home(), "current"))).toBe(false);
  });
  test("paths are read from the folder the command is run in, and . works", async () => {
    const r = await finished(proc(["start", "--lanes", "claims", "--protect", "limit.ts", "--only", "."], { cwd: join(repo, "src") }));
    expect(r.code).toBe(0);
    expect(state()).toMatchObject({ protect: ["src/limit.ts"], only: ["src"] });
    ok(["finish", "--cut", "enough", "--ended", "all"]);
    ok(["start", "--protect", "."]);
    expect(state().protect).toEqual(["."]);
  });
  test("finish says the protected paths are unchanged, and a later --protect says what already touches them", () => {
    const x = toFix({}, "--protect", "migrations");
    ok(["record", x], fixed("F1", commit(x)));
    expect(no(["start", "--only", "src"])).toContain("only --protect can be added");
    expect(no(["start", "--from", "HEAD"])).toContain("Finish it first");
    const said = ok(["start", "--protect", "README.md"]);
    expect(said).toContain("Already touched by landed fixes:");
    expect(state().protect).toEqual(["migrations", "README.md"]);
    expect(reportOf(ok(["finish", "--cut", "enough", "--ended", "all"]))).toContain("PROTECTED paths differ on the fixes branch: README.md");
    ok(["start", "--protect", "migrations"]);
    expect(reportOf(ok(["finish", "--cut", "enough", "--ended", "all"]))).toContain("Protected paths are unchanged on the fixes branch (checked with git diff): migrations");
  });
});

test("the seven failures from the review do not come back", () => {
  // A, C, D: see 1, 6 and 7. B: live work survives --ended. E: no work after STOP. F: retries end. G: blind second check.
  const x = toFix({ stakes: 2 });
  put(tree(x), "half.md", "half\n");
  const kept = tree(x);
  next("--ended", String(state().units[x].wave));
  expect(existsSync(join(kept, "half.md"))).toBe(true);
  for (let i = 0; i < 12; i++) { paced(); ok(["next", "--ended", "all"]); }
  expect(state().findings.F1.tries.fix).toBe(3);
  expect(Object.values<any>(state().units).filter((u) => u.kind === "fix").length).toBe(3);
  ok(["pace", "--window", `weekly,97,${soon(1)},168`, "--extra-usage", "on"]);
  expect(no(["next", "--n", "48"])).toContain("STOP");
  expect(HOLDS).toBeTruthy();
  expect(SCRIPT).toBeTruthy();
  expect(cli([]).code).toBe(2);
});
