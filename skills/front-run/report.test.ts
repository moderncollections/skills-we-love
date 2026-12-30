// Second checks, readings, protected ideas and a report that renders nothing.
import { describe, expect, test } from "bun:test";
import { code, plain } from "./report";
import { CLAIM, HOLDS, OTHER, REAL, SAW, commit, done, edit, fixed, hunted, next, no, ok, reportOf, soon, state, useRepos } from "./test-helpers";

useRepos();

const cut = ["finish", "--cut", "enough", "--ended", "all"];

describe("I: second checks can't be skipped", () => {
  test("a stakes-3 finding sent to the owner is still checked twice, and stays with the owner", () => {
    hunted([{ ...CLAIM, stakes: 3 }]);
    const a = next().check!;
    ok(["record", a], { verdicts: [{ ...REAL("F1").verdicts[0], owner: { question: "Is it 60 or 100?", pick: "60" } }] });
    done(a);
    const b = next().check!;
    expect(ok(["work", b])).not.toContain("Is it 60");
    ok(["record", b], HOLDS("F1"));
    done(b);
    expect(state().findings.F1.state).toBe("owner");
    const report = reportOf(ok(cut));
    expect(report).toContain("## Needs you (1)");
    expect(report).toContain("The checks disagreed: real (opened src/limit.ts: LIMIT = 60) against holds (");
  });
  test("a top-stakes call while the fix is out changes nothing but is said", () => {
    hunted([CLAIM, OTHER]);
    for (const c of next("--n", "2").check!.split(" ")) { ok(["record", c], REAL(state().units[c].items[0])); done(c); }
    const x = next("--n", "1").fix!.split(" ")[0]!;
    const id = state().units[x].items[0];
    edit((s) => { s.units.U99 = { kind: "hunt", hunt: "claims", items: [], pass: 1, wave: 9, state: "out", at: soon(0), startedAt: soon(0), tries: 0 }; });
    ok(["record", "U99"], { findings: [{ ...(id === "F1" ? CLAIM : OTHER), stakes: 3 }] });
    expect(state().findings[id]).toMatchObject({ stakes: 2, raisedLate: true });
    expect(reportOf(ok(cut))).toContain("(called top stakes after its one check)");
  });
});

describe("J: a reading ends at the first reset", () => {
  test("until is the reset when that comes before 20 minutes", () => {
    ok(["start", "--lanes", "claims"]);
    const reset = soon(2 / 60);
    ok(["pace", "--window", `5-hour,1,${reset},5`, "--window", `weekly,1,${soon(2)},168`, "--extra-usage", "off"]);
    expect(state().go.until).toBe(reset);
    edit((s) => { s.go.until = soon(-1 / 3600); });
    expect(no(["next"])).toContain("a window has reset since it");
  });
});

describe("K: protecting a path mid-run", () => {
  test("names the built ideas that already touch it, and finish checks their branches", () => {
    ok(["start", "--lanes", "ideas"]);
    const ks = next().hunt!.split(" ");
    ok(["record", ks[0]!], { findings: [{ lane: "idea", at: "issue:12", text: "Show the limit in the error message", why: "people guess", stakes: 2 }] });
    ks.forEach(done);
    const c = next().check!;
    ok(["record", c], { verdicts: [{ id: "F1", verdict: "build", evidence: SAW, change: "add it" }] });
    done(c);
    const b = next().build!;
    ok(["work", b]);
    ok(["record", b], fixed("F1", commit(b, "migrations/001.sql", "x\n")));
    const branch = `front-run/${state().run}/F1`;
    expect(ok(["start", "--protect", "migrations"])).toContain(`Already touched by built ideas: F1 on ${branch}`);
    expect(reportOf(ok(cut))).toContain(`PROTECTED paths differ on \`${branch}\`: migrations/001.sql`);
  });
});

describe("L: nothing in the report renders", () => {
  test("html, links, images, emphasis and headings are all escaped", () => {
    const evil = "<img src=x> [click](http://evil.example) ![i](y) **bold** _it_ a|b # h & `tick\\<b> www.evil.example";
    hunted([{ ...CLAIM, text: evil, why: evil }]);
    const c = next().check!;
    ok(["record", c], { verdicts: [{ ...REAL("F1", evil).verdicts[0], evidence: [{ did: evil, saw: evil }] }] });
    done(c);
    ok(["suite", "--passed", "--note", evil]);
    const report = reportOf(ok(["finish", "--cut", evil, "--ended", "all"]));
    const bare = report.replace(/\\./g, "").replace(/`[^`\n]*`/g, "");
    expect(bare).not.toMatch(/<|>|\[|\]|\*\*|_it_|!\(|:\/\/|www\./);
    expect(report).toContain("\\<img src=x\\>");
  });
  test("a code mark is longer than any backtick run inside it", () => {
    expect(code("a``b")).toBe("```a``b```");
    expect(code("`x")).toBe("`` `x ``");
    expect(plain("a\\<b")).toBe("a\\\\\\<b");
  });
});
