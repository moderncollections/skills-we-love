// Flags, spending and the box repo commands run in.
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { boxFor, pace } from "./front-run";
import { CLAIM, done, edit, finished, hunted, next, no, ok, paced, proc, repo, sh, soon, state, toFix, top, useRepos, branch } from "./test-helpers";

useRepos();

describe("8: flags are strict", () => {
  test("an unknown flag, a missing value and a stray word are refused by name", () => {
    expect(no(["start", "--protec", "src"])).toContain("unknown flag --protec");
    expect(no(["start", "--protect"])).toContain("--protect needs a value");
    expect(no(["start", "--from", "--lanes", "claims"])).toContain("--from needs a value");
    expect(no(["start", "now"])).toContain('stray word "now"');
    expect(no(["start", "--from", "HEAD", "extra"])).toContain('stray word "extra"');
    ok(["start", "--lanes", "claims"]);
    expect(no(["finish", "--force"])).toContain("unknown flag --force");
    expect(no(["next", "--ended"])).toContain("--ended needs a value");
    expect(no(["board", "--n", "3"])).toContain("unknown flag --n");
  });
  test("= and space both work, list flags take every value and repeat, and = carries a value starting with --", () => {
    ok(["start", "--lanes=claims", "--protect", "migrations", "src", "--protect=README.md"]);
    expect(state()).toMatchObject({ hunts: ["claims"], protect: ["migrations", "src", "README.md"] });
    ok(["finish", "--cut=--time was up"]);
    expect(state().cut).toBe("--time was up");
  });
});

describe("9: spending is bounded", () => {
  const at = "2027-01-04T12:00:00Z";
  const weekly = (used: number, resetsAt: string) => ({ name: "weekly", used, resetsAt, hours: 168 });
  const read = (w: string, extra = "off") => ["pace", "--window", w, "--extra-usage", extra];
  test("a window about to reset is raced, to 90% with extra usage on and 97% off", () => {
    expect(pace([weekly(60, "2027-01-05T00:00:00Z")], { at, extra: false }).text).toContain("may go to 97% (racing it)");
    expect(pace([weekly(90, "2027-01-04T20:00:00Z")], { at, extra: true }).go).toBe(false);
  });
  test("one that isn't leaves room for the owner's usual use, unless told to empty it", () => {
    const w = weekly(21, "2027-01-09T18:00:00Z"); // 42 hours in, so 63% more by the reset at the usual rate
    expect(pace([w], { at, extra: false }).text).toContain("may go to 34%");
    expect(pace([weekly(50, "2027-01-08T12:00:00Z")], { at, extra: false }).text).toContain("STOP: weekly has nothing spare");
    expect(pace([w], { at, extra: false, all: true }).text).toContain("97% (racing it)");
  });
  test("racing the short window never eats a long one, and times are compared as times", () => {
    const five = { name: "5-hour", used: 10, resetsAt: "2027-01-04T18:00:00+05:00", hours: 5 }; // 13:00Z
    const p = pace([weekly(50, "2027-01-04T14:00:00Z"), five], { at, extra: false });
    expect(p.text.split("\n")[1]).toContain("(racing it)");
  });
  test("the raced window is the one that really resets first, however its time is written", () => {
    ok(["start", "--lanes", "claims"]);
    const five = new Date(Date.now() + 6 * 3_600_000).toISOString().replace("Z", "+05:00"); // an hour away, sorts after
    const said = ok(["pace", "--window", `weekly,50,${soon(2)},168`, "--window", `5-hour,10,${five},5`, "--extra-usage", "off"]);
    expect(said.split("\n")[1]).toContain("(racing it)");
    expect(said.split("\n")[0]).not.toContain("(racing it)");
  });
  test("jobs out follow the room and a guess per job, never above 144, with no floor of four agents", () => {
    const short = (used: number) => pace([{ name: "5-hour", used, resetsAt: "2027-01-04T13:00:00Z", hours: 5 }], { at, extra: false });
    expect(short(92)).toMatchObject({ go: true, jobs: 2, agents: 1 });
    expect(short(96)).toMatchObject({ go: false, jobs: 0 });
    // On a guess, 24 at most; a measured cost lifts that.
    const roomy = weekly(10, "2027-01-04T14:00:00Z");
    expect(pace([roomy], { at, extra: false }).jobs).toBe(24);
    expect(pace([roomy], { at, extra: false, cost: { weekly: 0.3 } }).jobs).toBe(144);
    expect(pace([roomy, { name: "5-hour", used: 1, resetsAt: "2027-01-04T13:00:00Z", hours: 5 }], { at, extra: false, cost: { weekly: 0.3 } }).jobs).toBe(24);
    expect(pace([{ name: "5-hour", used: 1, resetsAt: "2027-01-04T13:00:00Z", hours: 5 }], { at, extra: false, cost: { "5-hour": 2 } })).toMatchObject({ jobs: 48, agents: 8 }); // 10 minutes each, 60 minutes left
    expect(short(1).text).toContain("estimate");
    expect(short(1).text).toContain("nothing beyond the jobs already out is spent");
  });
  test("--extra-usage every time, every window every time, and no reset in the past", () => {
    ok(["start", "--lanes", "claims"]);
    const five = `5-hour,10,${soon(2)},5`, week = `weekly,1,${soon(2)},168`;
    expect(no(["pace", "--window", week])).toContain("--extra-usage on|off is required");
    ok(["pace", "--window", week, "--window", five, "--extra-usage", "off"]);
    expect(no(read(week))).toContain("missing: 5-hour");
    expect(no(read(`weekly,1,${soon(-1)},168`))).toContain("not a time in the future");
    expect(no(read("weekly,1,friday,168"))).toContain("not a time in the future");
    expect(no(read("weekly,,x,168"))).toContain("--window is");
  });
  test("the cost of a job is measured once four are in, and again after a reset", () => {
    ok(["start", "--lanes", "claims"]);
    const week = (used: number) => read(`weekly,${used},${soon(2)},168`);
    expect(ok(week(10))).toContain("0.3 points a job");
    edit((s) => { for (let i = 0; i < 4; i++) s.units[`X${i}`] = { kind: "hunt", hunt: "claims", items: [], wave: 1, state: i ? "done" : "lost", at: soon(0), startedAt: soon(0), endedAt: soon(0), tries: 0 }; });
    expect(ok(week(29))).toContain("5 points a job"); // (19 + 1 for rounding) / 4
    // Finished jobs are the measure: the many that died at once don't thin it out.
    edit((s) => { for (let i = 0; i < 40; i++) s.units[`Y${i}`] = { ...s.units.X0, state: i ? "lost" : "done" }; });
    expect(ok(week(29))).toContain("5 points a job");
    expect(ok(week(3))).toContain("0.3 points a job");
  });
  test("next needs a reading under 20 minutes old and hands out nothing after STOP", () => {
    ok(["start", "--lanes", "claims"]);
    expect(no(["next"])).toContain("run pace");
    paced();
    edit((s) => { s.go.until = soon(-1 / 60); });
    expect(no(["next"])).toContain("no usage reading from the last 20 minutes");
    ok(read(`weekly,97,${soon(1)},168`));
    expect(no(["next"])).toContain("STOP");
    expect(Object.keys(state().units)).toEqual([]);
  });
  test("next hands out no more than the reading allows, counting what is out and what ended since", () => {
    ok(["start", "--lanes", "claims,ideas"]);
    ok(read(`5-hour,93,${soon(1)},5`)); // 4 points of room at 2 a job
    const first = Object.values(JSON.parse(ok(["next", "--n", "48"]).split("\n")[1]!).jobs).join(" ").split(" ");
    expect(first.length).toBe(2);
    expect(ok(["next"])).toContain("No new jobs: the last reading allows 2 at once");
    first.forEach(done);
    expect(ok(["next"])).toContain("No new jobs");
    ok(read(`5-hour,93,${soon(1)},5`));
    expect(ok(["next"])).toContain("wave 2: 2 jobs");
  });
});

/** Run from inside another sandbox, sandbox-exec can't nest; the program then has to prove the network is shut. */
const nested = process.platform === "darwin" && Bun.spawnSync(["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)", "/usr/bin/true"]).exitCode !== 0;
const boxed = process.platform === "darwin";

describe("13: fr try", () => {
  /** A fix job to run things in, and a way to run them as an agent would. */
  async function job(...start: string[]) {
    // Run from inside a sandbox, only the owner's --outer-box lets anything run.
    const x = toFix({}, ...start, ...(nested ? ["--outer-box"] : []));
    const attempt = (command: string[], o: { wrap?: string[]; minutes?: string; env?: Record<string, string> } = {}) =>
      finished(proc(["try", x, "--repo", repo, ...(o.minutes ? ["--minutes", o.minutes] : []), "--", ...command], { wrap: o.wrap, env: o.env }));
    return { x, attempt };
  }
  test("there is a box for macOS and for Linux with bwrap, and none elsewhere", () => {
    expect(boxFor("darwin", "/t", "/m")!.join(" ")).toContain("(deny network*)(deny file-write*)");
    expect(boxFor("linux", "/t", "/m", "/usr/bin/bwrap")!.join(" ")).toBe("/usr/bin/bwrap --ro-bind / / --bind /t /t --ro-bind /t/.git /t/.git --bind /m /m --dev /dev --proc /proc --unshare-net --die-with-parent --");
    expect(boxFor("linux", "/t", "/m", null)).toBeNull();
    expect(boxFor("win32", "/t", "/m")).toBeNull();
  });
  test.if(boxed)("it runs in the job's tree with no secrets, and reports output and exit code", async () => {
    const { x, attempt } = await job();
    const r = await attempt(["sh", "-c", 'pwd; echo "key=$SECRET_TOKEN proxy=$HTTPS_PROXY"; echo "$TMPDIR $XDG_CACHE_HOME"; touch made; exit 3'], { env: { SECRET_TOKEN: "s3cret", HTTPS_PROXY: "http://p" } });
    expect(r.code).toBe(0);
    expect(r.text).toContain("exit code 3");
    expect(r.text).toContain("key= proxy=\n");
    expect(r.text).not.toContain("s3cret");
    expect(r.text).toMatch(/(\S*fr-try-\S+) \1/);
    expect(r.text).toContain(`front-run-${state().run}-${x}`);
    const long = await attempt(["sh", "-c", "head -c 100000 /dev/zero | tr '\\0' a; echo END"]);
    expect(long.text.length).toBeLessThan(20_400);
    expect(long.text.trim()).toEndWith("END");
    expect((await attempt(["sleep", "30"], { minutes: "0.02" })).text).toContain("killed after 0.02 minutes");
    expect((await attempt(["no-such-program"])).text).not.toContain("exit code 0");
  }, 30_000);
  test.if(boxed && !nested)("in its own box: no network, and writes only in the tree and the temp folder", async () => {
    const { x, attempt } = await job();
    const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const outside = join(top, "outside.txt");
    const r = await attempt(["sh", "-c", `curl -sS -m 3 http://127.0.0.1:${server.port}; echo "curl $?"; echo x > '${outside}'; echo "write $?"; echo y > in-tree && echo y > "$TMPDIR/t" && echo inside-ok`]);
    server.stop(true);
    expect(r.text).toContain("in the box");
    expect(r.text).toContain("curl 7");
    expect(r.text).toContain("inside-ok");
    expect(existsSync(outside)).toBe(false);
    expect(existsSync(join(repo, ".claude/worktrees", `front-run-${state().run}-${x}`, "in-tree"))).toBe(true);
  }, 30_000);
  const around = (rules: string) => (nested ? undefined : ["/usr/bin/sandbox-exec", "-p", `(version 1)(allow default)${rules}`]);
  test.if(boxed)("G: already inside a sandbox it refuses, and says to switch that sandbox off for the one command", async () => {
    const x = toFix();
    for (const rules of nested ? [""] : ["", "(deny network*)"]) {
      const r = await finished(proc(["try", x, "--repo", repo, "--", "echo", "ran-anyway"], { wrap: around(rules) }));
      expect(r.code).toBe(1);
      expect(r.text).toContain("Run this same try command with your own sandbox switched off");
      expect(r.text).toContain('verdict is "unclear"');
      expect(r.text).not.toContain("ran-anyway\n");
    }
  }, 30_000);
  test.if(boxed)("G: --outer-box, the owner's choice at start, accepts that sandbox only if it shuts the network", async () => {
    const x = toFix({}, "--outer-box");
    const attempt = (rules: string) => finished(proc(["try", x, "--repo", repo, "--", "echo", "hello"], { wrap: around(rules) }));
    if (!nested) {
      const open = await attempt("");
      expect(open.code).toBe(1);
      expect(open.text).toContain("the network may be open");
    }
    const shut = await attempt("(deny network*)");
    if (shut.code) expect(shut.text).toContain("NOT run"); // an outer sandbox that lets some port through
    else expect(shut.text).toContain("writes limited only by that sandbox");
    expect(no(["start", "--outer-box"])).toContain("only --protect can be added");
  }, 30_000);
  test("G: try fixes runs the suite in the fixes worktree with no job", async () => {
    ok(["start", "--lanes", "claims", "--allow", "sh -c"]);
    const r = await finished(proc(["try", "fixes", "--repo", repo, "--", "sh", "-c", "pwd; git branch --show-current"]));
    expect(r.text).toContain(`front-run-${state().run}-fixes`);
    expect(r.text).toContain(branch());
    expect(Object.keys(state().units)).toEqual([]);
  }, 20_000);
  test("only what the owner allowed at start runs outside the box, on whole words", async () => {
    const { attempt } = await job("--allow", "sh -c");
    const r = await attempt(["sh", "-c", 'echo "key=$SECRET_TOKEN"'], { env: { SECRET_TOKEN: "s3cret" } });
    expect(r.text).toContain("allowed by the owner, run outside the box");
    expect(r.text).toContain("key=s3cret");
    const other = await attempt(["sh", "-x", "-c", "true"], { env: { SECRET_TOKEN: "s3cret" } });
    expect(other.text).not.toContain("allowed by the owner");
    expect(no(["start", "--allow", "curl"])).toContain("only --protect can be added");
  }, 30_000);
  test("the ledger is free while a command runs, and a shared job gets a throwaway tree of its own", async () => {
    hunted();
    const c = next().check!;
    const running = proc(["try", c, "--repo", repo, "--allow-nothing"]);
    expect((await finished(running)).text).toContain("unknown flag --allow-nothing");
    ok(["finish", "--cut", "enough", "--ended", "all"]);
    ok(["start", "--lanes", "claims", "--allow", "sh -c"]);
    const k = next().hunt!;
    const slow = proc(["try", k, "--repo", repo, "--", "sh", "-c", "touch started; sleep 3; echo slow-done"]);
    const mine = join(repo, ".claude/worktrees", `front-run-${state().run}-${k}`);
    while (!existsSync(join(mine, "started"))) await Bun.sleep(50);
    const at = Date.now();
    ok(["record", k], { findings: [CLAIM] });
    expect(Date.now() - at).toBeLessThan(2000);
    expect((await finished(slow)).text).toContain("slow-done");
    expect(sh(join(repo, ".claude/worktrees", `front-run-${state().run}-fixes`), "status", "--short")).toBe("");
    done(k);
    expect(existsSync(mine)).toBe(false);
    expect(no(["try", k, "--", "true"])).toBeTruthy();
  }, 30_000);
});
