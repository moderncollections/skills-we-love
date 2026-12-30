// bun test skills/front-run
// Every case runs real commands against a throwaway git repo.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HUNTS, alike, cli, lane, pace, shard, under } from "./front-run";

const top = realpathSync(mkdtempSync(join(tmpdir(), "front-run-test-")));
let repo = "", n = 0;
afterAll(() => rmSync(top, { recursive: true, force: true }));

const sh = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-c", "commit.gpgsign=false", "-C", cwd, ...args]);
  if (r.exitCode) throw new Error(`git ${args.join(" ")}\n${r.stderr}`);
  return r.stdout.toString().trim();
};
const put = (dir: string, path: string, text: string) => { mkdirSync(join(dir, path, ".."), { recursive: true }); writeFileSync(join(dir, path), text); };
const run = (args: string[], input: unknown = "") => cli([...args, "--repo", repo], typeof input === "string" ? input : JSON.stringify(input));
const ok = (args: string[], input?: unknown) => { const r = run(args, input); if (r.code) throw new Error(`${args.join(" ")}\n${r.text}`); return r.text; };
const no = (args: string[], input?: unknown) => { const r = run(args, input); if (!r.code) throw new Error(`accepted: ${args.join(" ")}\n${r.text}`); return r.text; };
const jobs = (text: string) => JSON.parse(text.split("\n")[1]!).jobs as Record<string, string>;
const next = (...more: string[]) => jobs(ok(["next", ...more]));
const state = () => { const home = join(repo, ".git/front-run"); return JSON.parse(readFileSync(join(home, readFileSync(join(home, "current"), "utf8"), "state.json"), "utf8")); };
const branch = () => `front-run/${state().run}/fixes`;
const tree = (k: string) => join(repo, ".claude/worktrees", `front-run-${state().run}-${k}`);

const CLAIM = { lane: "stale", at: "README.md:3", quote: "The limit is 100 requests a minute.", text: "README says the limit is 100 a minute", why: "clients would be throttled", about: ["api:rate-limit"], stakes: 2 };
const SAW = [{ did: "opened src/limit.ts", saw: "LIMIT = 60" }];
const REAL = (id: string) => ({ verdicts: [{ id, verdict: "real", evidence: SAW, change: "say 60" }] });
const done = (k: string) => ok(["done", k, "--note", "read it all"]);

/** One claims-only run with one recorded finding. Returns the hunt's job id. */
function found(over: object = {}, ...start: string[]) {
  ok(["start", "--lanes", "claims", ...start]);
  const k = next().hunt!;
  ok(["record", k], { findings: [{ ...CLAIM, ...over }] });
  done(k);
  return k;
}
/** Takes that finding to a fix job and returns it with its worktree made. */
function toFix(over: object = {}, ...start: string[]) {
  found(over, ...start);
  const c = next().check!;
  ok(["record", c], REAL("F1"));
  done(c);
  const x = next().fix!;
  ok(["work", x]);
  return x;
}
function commit(k: string, path = "README.md", text = "# App\n\nThe limit is 60 requests a minute.\n") {
  put(tree(k), path, text);
  sh(tree(k), "add", "-A");
  sh(tree(k), "commit", "-qm", "docs: the limit is 60");
  return sh(tree(k), "rev-parse", "HEAD");
}

beforeEach(() => {
  repo = join(top, String(++n));
  mkdirSync(repo);
  sh(repo, "init", "-q", "-b", "main");
  sh(repo, "config", "user.email", "t@example.com");
  sh(repo, "config", "user.name", "T");
  put(repo, "README.md", "# App\n\nThe limit is 100 requests a minute.\n");
  put(repo, "src/limit.ts", "export const LIMIT = 60;\n");
  put(repo, "src/limit.test.ts", "test('x', () => {});\n");
  put(repo, "migrations/001.sql", "create table a (id int); -- limit 100\n");
  put(repo, "package-lock.json", "{}\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-qm", "fix: the limit was wrong");
});

describe("lanes.md", () => {
  test("every lane a job can carry has its hunt, check and fix, and the shared parts exist", () => {
    for (const l of ["stale", "unproven", "conflict", "idea", "sibling", "toothless", "silent", "dead"]) for (const p of ["hunt", "check", "fix"]) expect(lane(l, p).length).toBeGreaterThan(60);
    for (const p of ["branches", "issues", "history"]) expect(lane("idea", p)).toContain("quote");
    expect(lane("all", "rules")).toContain("no push");
    expect(lane("all", "review")).toContain("should not be kept");
  });
});

describe("reading", () => {
  test("shards hold about one sitting, cover every file once, and put busy files first", () => {
    const files = Array.from({ length: 30 }, (_, i) => ({ path: `f${String(i).padStart(2, "0")}`, size: 20_000, churn: i }));
    for (const pass of [1, 2]) {
      const s = shard(files, pass);
      expect(s.length).toBe(6);
      expect(s.flat().sort()).toEqual(files.map((f) => f.path));
      expect(s[0]).toContain("f29");
    }
  });
  test("path rules match whole folders", () => {
    expect(under("src/a.ts", ["src"])).toBe(true);
    expect(under("src/a.ts", ["./src/"])).toBe(true);
    expect(under("srcs/a.ts", ["src"])).toBe(false);
  });
  test("lockfiles are left out, and --only and --skip narrow it", () => {
    expect(ok(["start"])).toContain("4 files to read");
    ok(["finish"]);
    expect(ok(["start", "--only", "src", "--skip", "src/limit.test.ts"])).toContain("1 files to read");
  });
});

describe("a run", () => {
  test("starts on its own branch and leaves the checkout alone", () => {
    put(repo, "README.md", "half-finished edit\n");
    ok(["start"]);
    expect(sh(repo, "branch", "--show-current")).toBe("main");
    expect(sh(repo, "status", "--short")).toBe("M README.md");
    expect(ok(["start"])).toStartWith("Resumed");
    expect(no(["record", "U9"])).toContain("no job U9");
    ok(["finish"]);
    expect(no(["start", "--lanes", "nope"])).toContain('no lane "nope"');
  });
  test("every lane gets a turn in the first wave, and conflicts wait for the claims", () => {
    ok(["start"]);
    next("--n", "40");
    const hunts = Object.values(state().units).map((u: any) => u.hunt);
    for (const h of HUNTS.filter((x) => x !== "conflicts")) expect(hunts).toContain(h);
    expect(hunts).not.toContain("conflicts");
    expect(ok(["board"])).toContain("conflicts: waits for the first claims pass");
  });
  test("the conflict lane compares the subjects the claims named", () => {
    ok(["start", "--lanes", "claims,conflicts"]);
    const k = next().hunt!;
    ok(["record", k], { findings: [CLAIM] });
    done(k);
    const two = next().hunt!.split(" ");
    expect(two.map((x) => ok(["work", x])).join("\n")).toContain("Subjects to compare across the whole repo:\n  api:rate-limit");
  });
  test("the sibling lane starts from past fixes", () => {
    ok(["start", "--lanes", "siblings"]);
    expect(ok(["work", next().hunt!])).toContain(sh(repo, "log", "--format=%h"));
  });
  test("it works from inside another worktree of the same repo, on that worktree's commit", () => {
    const wt = join(top, `wt${n}`);
    sh(repo, "worktree", "add", "-q", "-b", "side", wt);
    put(wt, "new.md", "hello\n");
    sh(wt, "add", "-A");
    sh(wt, "commit", "-qm", "side");
    expect(cli(["start", "--repo", wt]).code).toBe(0);
    expect(state().base).toBe(sh(wt, "rev-parse", "HEAD"));
    expect(ok(["board"])).toContain("open");
  });
});

describe("findings", () => {
  test("a quote must be in the file, and the lane must be the job's", () => {
    ok(["start", "--lanes", "claims"]);
    const k = next().hunt!;
    const bad = (over: object) => no(["record", k], { findings: [{ ...CLAIM, ...over }] });
    expect(bad({ quote: "The limit is 5." })).toContain("does not contain that quote");
    expect(bad({ at: "nope.md:1" })).toContain("not a file");
    expect(bad({ at: "../secret:1" })).toContain("inside the repo");
    expect(bad({ lane: "dead" })).toContain("stale, unproven");
    expect(bad({ about: [] })).toContain("subject");
    expect(bad({ stakes: 9 })).toContain("stakes");
    expect(no(["record", k], "{oops")).toContain("not valid JSON");
    expect(Object.keys(state().findings)).toEqual([]);
  });
  test("the same thing is recorded once", () => {
    ok(["start", "--lanes", "claims"]);
    const k = next().hunt!;
    ok(["record", k], { findings: [CLAIM] });
    expect(ok(["record", k], { findings: [{ ...CLAIM, text: "Another way of putting it entirely" }] })).toContain("F1 already covers");
    expect(alike("README says the limit is 100", "the README limit says 100")).toBeGreaterThan(0.7);
  });
});

describe("checking", () => {
  test("a verdict needs evidence and a fix needs a change", () => {
    found();
    const c = next().check!;
    expect(no(["record", c], { verdicts: [{ id: "F1", verdict: "holds", evidence: [] }] })).toContain("needs evidence");
    expect(no(["record", c], { verdicts: [{ id: "F1", verdict: "real", evidence: SAW }] })).toContain("change");
    expect(no(["record", c], { verdicts: [{ id: "F1", verdict: "build", evidence: SAW }] })).toContain("one of real");
    expect(no(["done", c, "--note", "done it"])).toContain("no result for F1");
    ok(["record", c], { verdicts: [{ id: "F1", verdict: "holds", evidence: SAW }] });
    expect(no(["record", c], REAL("F1"))).toContain("already has your verdict");
    done(c);
    expect(state().findings.F1.state).toBe("holds");
  });
  test("the highest stakes get a second, blind opinion, and a disagreement is reported, not fixed", () => {
    found({ stakes: 3 });
    const a = next().check!;
    expect(ok(["record", a], REAL("F1"))).toContain("second opinion");
    done(a);
    const b = next();
    expect(b.fix).toBeUndefined();
    const text = ok(["work", b.check!]);
    expect(text).toContain("withheld on purpose");
    expect(text).not.toContain("LIMIT = 60");
    expect(ok(["record", b.check!], { verdicts: [{ id: "F1", verdict: "holds", evidence: SAW }] })).toContain("disagree");
    expect(state().findings.F1.state).toBe("unclear");
  });
  test("the same bug met by two lanes is checked by one agent, and two findings can't each drop the other", () => {
    ok(["start", "--lanes", "claims,silent"]);
    const [a, b] = next().hunt!.split(" ");
    ok(["record", a!], { findings: [{ ...CLAIM, at: "src/limit.ts:1", quote: "LIMIT = 60" }] });
    ok(["record", b!], { findings: [{ ...CLAIM, lane: "silent", at: "src/limit.ts:1", quote: "LIMIT = 60", text: "Nobody hears about it when the limit is hit" }] });
    done(a!);
    done(b!);
    const c = next("--n", "2").check!;
    expect(c.split(" ").length).toBe(1);
    ok(["record", c], { verdicts: [{ id: "F2", verdict: "duplicate", of: "F1", evidence: SAW }] });
    expect(no(["record", c], { verdicts: [{ id: "F1", verdict: "duplicate", of: "F2", evidence: SAW }] })).toContain("names the finding it repeats");
  });
  test("a question for the owner is not fixed behind their back", () => {
    found();
    const c = next().check!;
    ok(["record", c], { verdicts: [{ id: "F1", verdict: "real", evidence: SAW, change: "x or y", owner: { question: "Is it 60 or 100?", pick: "60" } }] });
    done(c);
    expect(ok(["next"])).not.toContain("fix");
    ok(["finish", "--cut", "enough"]);
    const report = readFileSync(join(repo, ".git/front-run", state().run, "report.md"), "utf8");
    expect(report).toContain("**Is it 60 or 100?** I'd pick: 60");
    expect(report.indexOf("Needs you")).toBeLessThan(report.indexOf("What was covered"));
  });
});

describe("fixing", () => {
  test("a fix lands as one commit on the run's branch, is reviewed, and main never moves", () => {
    const main = sh(repo, "rev-parse", "main");
    const x = toFix();
    expect(ok(["record", x], { fixes: [{ id: "F1", commit: commit(x), summary: "README says 60" }] })).toContain("landed");
    done(x);
    expect(existsSync(tree(x))).toBe(false);
    expect(sh(repo, "show", `${branch()}:README.md`)).toContain("60 requests");
    const r = next().review!;
    expect(ok(["work", r])).toContain("what was done: README says 60");
    ok(["record", r], { reviews: [{ id: "F1", keep: true, did: "read src/limit.ts", saw: "60" + " there too" }] });
    done(r);
    expect(sh(repo, "rev-parse", "main")).toBe(main);
    expect(state().findings.F1.state).toBe("kept");
  });
  test("a rejected fix is taken back out", () => {
    const x = toFix();
    ok(["record", x], { fixes: [{ id: "F1", commit: commit(x), summary: "README says 60" }] });
    done(x);
    const r = next().review!;
    ok(["record", r], { reviews: [{ id: "F1", keep: false, did: "ran the server", saw: "it allows 100" }] });
    expect(sh(repo, "show", `${branch()}:README.md`)).toContain("100 requests");
    expect(state().findings.F1.state).toBe("reverted");
  });
  test("a protected file can't be changed", () => {
    const x = toFix({ at: "migrations/001.sql:1", quote: "limit 100" }, "--protect", "migrations");
    expect(ok(["work", x])).toContain("Never change: migrations");
    expect(no(["record", x], { fixes: [{ id: "F1", commit: commit(x, "migrations/001.sql", "x\n"), summary: "edited" }] })).toContain("protected: migrations/001.sql");
    ok(["record", x], { fixes: [{ id: "F1", cannot: "the migration has been applied" }] });
    expect(state().findings.F1.state).toBe("owner");
  });
  test("a fixer is told what is waiting for the owner", () => {
    ok(["start", "--lanes", "claims"]);
    const k = next().hunt!;
    ok(["record", k], { findings: [CLAIM, { ...CLAIM, at: "src/limit.ts:1", quote: "LIMIT = 60", text: "Is sixty even the number anybody chose here" }] });
    done(k);
    for (const c of next("--n", "2").check!.split(" ")) {
      const id = state().units[c].items[0];
      const v = REAL(id);
      ok(["record", c], id === "F1" ? v : { verdicts: [{ ...v.verdicts[0], owner: { question: "Which limit was meant?", pick: "60" } }] });
      done(c);
    }
    expect(ok(["work", next().fix!])).toContain("don't settle any of these on the way past:\n  F2 src/limit.ts:1: Which limit was meant?");
  });
  test("two fixes that clash: the second is told to rebase, and nothing is left half-applied", () => {
    const x = toFix();
    const sha = commit(x);
    put(tree("fixes"), "README.md", "# App\n\nThe limit is 75.\n");
    sh(tree("fixes"), "commit", "-qam", "someone landed first");
    expect(no(["record", x], { fixes: [{ id: "F1", commit: sha, summary: "README says 60" }] })).toContain("rebase");
    expect(sh(tree("fixes"), "status", "--short")).toBe("");
    expect(state().findings.F1.state).toBe("real");
  });
  test("an idea worth having is built on a branch of its own", () => {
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
    ok(["record", b], { fixes: [{ id: "F1", commit: commit(b, "src/limit.ts", "export const LIMIT = 60; // shown\n"), summary: "the error names the limit" }] });
    done(b);
    expect(sh(repo, "show", `front-run/${state().run}/F1:src/limit.ts`)).toContain("shown");
    expect(sh(repo, "show", `${branch()}:src/limit.ts`)).not.toContain("shown");
  });
});

describe("handing out", () => {
  test("work nearest to finished goes out before new reading", () => {
    found();
    const j = next("--n", "1");
    expect(Object.keys(j)).toEqual(["check"]);
  });
  test("a job that died is handed out again, keeps what it saved, and is given up after three tries", () => {
    ok(["start", "--lanes", "claims"]);
    const k = next().hunt!;
    ok(["record", k], { findings: [CLAIM] });
    expect(next("--ended", "1").hunt).toBe(k);
    expect(Object.keys(state().findings)).toEqual(["F1"]);
    expect(next("--ended", "2").hunt).toBe(k);
    ok(["next", "--ended", "3"]);
    expect(state().units[k].state).toBe("failed");
    expect(ok(["board"])).toContain(`gave up after 3 tries: ${k}`);
  });
  test("a lane that stops paying is finished, and the run says when nothing is left", () => {
    ok(["start", "--lanes", "claims"]);
    done(next().hunt!);
    expect(ok(["next"])).toStartWith("DRY");
  });
  test("a lane that still pays is read again, packed another way", () => {
    found();
    const j = next();
    expect(state().units[j.hunt!].pass).toBe(2);
    expect(ok(["work", j.hunt!])).toContain("Already recorded, look past them:\n  F1");
  });
  test("a job can't be worked twice", () => {
    ok(["start", "--lanes", "claims"]);
    const k = next().hunt!;
    done(k);
    expect(no(["work", k])).toContain("nothing to do");
    expect(no(["record", k], { findings: [CLAIM] })).toContain("is done");
  });
});

describe("finishing", () => {
  test("not while jobs are out, unless cut; the report says what was not read", () => {
    ok(["start", "--lanes", "claims"]);
    const k = next().hunt!;
    expect(no(["finish"])).toContain(`still out: ${k}`);
    ok(["done", k, "--note", "most of it", "--unread", "src/limit.ts"]);
    const out = ok(["finish"]);
    const report = readFileSync(out.match(/report: (.*)/)![1]!, "utf8");
    expect(report).toContain("3 files read in full");
    expect(report).toContain("1 not: src/limit.ts");
    expect(readdirSync(join(repo, ".claude/worktrees"))).toEqual([]);
    expect(no(["next"])).toContain("no run is open");
  });
  test("a claim that holds is reported as the claim, and an unread job is not counted as a pass", () => {
    found();
    const c = next("--n", "1").check!;
    ok(["record", c], { verdicts: [{ id: "F1", verdict: "holds", evidence: SAW }] });
    done(c);
    next();
    const report = readFileSync(ok(["finish", "--cut", "out of time"]).match(/report: (.*)/)![1]!, "utf8");
    expect(report).toContain('still true (1)\n\n- F1 `README.md:3` "The limit is 100 requests a minute."');
    expect(report).toContain("claims: 2 pass(es), the last one 1 job(s) short");
  });
});

describe("pace", () => {
  const at = "2027-01-04T12:00:00Z";
  const weekly = (used: number, resetsAt: string) => ({ name: "weekly", used, resetsAt, hours: 168 });
  test("a window about to reset is raced", () => {
    const p = pace([weekly(60, "2027-01-05T00:00:00Z")], { at });
    expect(p.go).toBe(true);
    expect(p.text).toContain("may go to 97% (racing it)");
  });
  test("one that isn't leaves room for the owner's usual use, unless told to empty it", () => {
    // 42 hours in, 21% used: half a percent an hour, so 63% more by the reset.
    const w = weekly(21, "2027-01-09T18:00:00Z");
    expect(pace([w], { at }).text).toContain("may go to 34%");
    expect(pace([weekly(50, "2027-01-08T12:00:00Z")], { at }).text).toContain("STOP: weekly has nothing spare");
    expect(pace([w], { at, all: true }).text).toContain("97% (racing it)");
  });
  test("racing the short window never eats a long one", () => {
    const p = pace([{ name: "5-hour", used: 10, resetsAt: "2027-01-04T13:00:00Z", hours: 5 }, weekly(50, "2027-01-08T12:00:00Z")], { at });
    expect(p.text).toContain("STOP: weekly");
  });
  test("with paid overflow on it stops well short of the limit", () => {
    expect(pace([weekly(90, "2027-01-04T20:00:00Z")], { at, paid: true }).go).toBe(false);
  });
  test("speed is set from what the agents were seen to use", () => {
    const w = weekly(64, "2027-01-04T23:00:00Z"); // 33% to spend in 11 hours: 3 an hour
    const readings = [{ at: "2027-01-04T11:30:00Z", used: 63, running: 16 }, { at, used: 64, running: 16 }]; // 16 agents: 2 an hour
    expect(pace([w], { at, readings }).agents).toBe(24);
    expect(pace([weekly(20, "2027-01-04T14:00:00Z")], { at, readings: [{ at: "2027-01-04T11:00:00Z", used: 19, running: 16 }, { at, used: 20, running: 16 }] }).text).toContain("unused");
  });
  test("the command remembers the owner's usual rate from before the run", () => {
    ok(["start"]);
    const soon = new Date(Date.now() + 126 * 3_600_000).toISOString();
    ok(["pace", "--window", `weekly,21,${soon},168`]);
    const usual = state().usual.weekly;
    ok(["pace", "--window", `weekly,30,${soon},168`]);
    expect(state().usual.weekly).toBe(usual);
    expect(no(["pace", "--window", "weekly,x"])).toContain("--window is");
  });
});

test("a refusal saves nothing, and an unknown command prints the list", () => {
  ok(["start", "--lanes", "claims"]);
  const k = next().hunt!, was = JSON.stringify(state());
  no(["record", k], { findings: [CLAIM, { ...CLAIM, lane: "dead" }] });
  expect(JSON.stringify(state())).toBe(was);
  expect(cli(["constructor"]).code).toBe(2);
});
