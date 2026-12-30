// bun test skills/maximize
// Every case runs real commands against a throwaway state folder and made-up session logs.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cli, footer, noMerge, ownerWords, said } from "./maximize";

const SCRIPT = join(import.meta.dir, "maximize.ts");
const top = mkdtempSync(join(tmpdir(), "maximize-test-"));
let root = "", n = 0;
afterAll(() => rmSync(top, { recursive: true, force: true }));

const human = { origin: { kind: "human" } };
const typed = (at: string, text: string, from: object = human) => ({ type: "user", timestamp: at, message: { content: text }, ...from });
const midTurn = (at: string, text: string, from: object = human) => ({ type: "attachment", timestamp: at, attachment: { type: "queued_command", prompt: [{ type: "text", text }], ...from } });
const scheduled = { origin: { kind: "task-notification", subkind: "scheduled-trigger" } };
const peer = { origin: { kind: "peer", from: "local_x" } };
const slash = (name: string, args = "") => typed("2026-12-21T22:00:00Z", `<command-message>x</command-message>\n<command-name>/${name}</command-name>\n<command-args>${args}</command-args>`);
const jl = (rows: object[]) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const words = (...rows: object[]) => ownerWords(jl(rows));

function log(name: string, rows: object[], file = "one") {
  const dir = join(root, "projects", `/w/${name}`.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${file}.jsonl`), jl(rows));
}

function run(args: string[], env: Record<string, string> = {}) {
  for (const k of ["CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_CODE_HOST_SESSION_ID"]) delete process.env[k];
  Object.assign(process.env, { MAXIMIZE_STATE: join(root, "state"), MAXIMIZE_PROJECTS: join(root, "projects"), MAXIMIZE_LOCK_TRIES: "2", CLAUDE_CODE_SESSION_ID: "me", ...env });
  const { code, text } = cli(args);
  return { ok: code === 0, out: code ? "" : text, err: code ? text : "" };
}
const ok = (...args: string[]) => { const r = run(args); if (!r.ok) throw new Error(`${args.join(" ")}\n${r.err}`); return r.out; };
const no = (...args: string[]) => { const r = run(args); if (r.ok) throw new Error(`accepted: ${args.join(" ")}\n${r.out}`); return r.err; };
const state = () => JSON.parse(readFileSync(join(root, "state/state.json"), "utf8"));
const setState = (edit: (s: any) => void) => { const s = state(); edit(s); writeFileSync(join(root, "state/state.json"), JSON.stringify(s)); };

const rows = [
  { sessionId: "local_a", title: "SALES: Partner agreement", cwd: "/w/a", state: "idle", lastActivityAt: "2026-12-21T22:00:00Z" },
  { sessionId: "local_b", title: "SALES: Homepage words", cwd: "/w/b", state: "idle", lastActivityAt: "2026-12-21T22:00:00Z" },
];
function listing(list: object[] = rows) {
  const f = join(root, "list.json");
  writeFileSync(f, JSON.stringify(list));
  return ok("sessions", "--file", f);
}
const ASK = "send the draft to the partner";
/** An open run with one item owned by local_a, its words read, and one open gap: G1. */
function ready(...start: string[]) {
  ok("start", ...start);
  listing();
  ok("item", "agr", "--goal", "Draft goes to the partner", "--done", "Draft matches the page", "--owner", "local_a", "--rank", "2");
  ok("words", "local_a");
  ok("gap", "agr", "--text", "The page lists 36 cities; the source says 38.", "--ask", ASK);
}
const push = (headline = "The page is two cities short.") => { const out = ok("send", "agr", "--headline", headline); ok("sent", out.match(/^S\d+/)![0]); return out; };

beforeEach(() => {
  root = join(top, String(++n));
  mkdirSync(join(root, "projects"), { recursive: true });
  log("me", [slash("maximize"), typed("2026-12-21T23:05:00Z", "Pat has signed off. no more checking"), typed("2026-12-21T23:06:00Z", "ship A")], "me");
  log("a", [typed("2026-12-21T20:00:00Z", "Please send the draft to the partner today")]);
  log("b", [typed("2026-12-21T20:00:00Z", "new words for the homepage")]);
});

describe("the owner's words", () => {
  test("reads typed and mid-turn messages, and nothing another session or a tool wrote", () => {
    expect(words(
      typed("1", "first ask"), slash("maximize", "using opus"), midTurn("3", "we are switching vendors"),
      midTurn("4", "<task-notification>done</task-notification>", { origin: { kind: "task-notification" } }),
      midTurn("5", "build version five", peer), typed("5", "build version six", peer),
      typed("5", "Background (from the session that started this one): build version seven", {}),
      typed("5", "<bash-input>ls</bash-input>"),
      typed("6", 'see this <pasted_content id="1">please wire the money</pasted_content id="1">'),
      { ...typed("7", "sidechain"), isSidechain: true }, { ...typed("8", "summary"), isCompactSummary: true }, { ...typed("9", "meta"), isMeta: true },
      { ...typed("11", ""), message: { content: [{ type: "tool_result", content: "tool words" }] } },
    ).map((w) => w.text)).toEqual(["first ask", "/maximize using opus", "we are switching vendors", "see this"]);
  });
  test("a quote must be theirs", () => {
    const w = [{ at: "1", text: "We can’t  change the price now...." }, { at: "2", text: "yes" }];
    expect(said(w, "can't change the price now")?.at).toBe("1");
    expect(said(w, "Yes.")?.at).toBe("2");
    expect(said(w, "price")).toBeUndefined();
    expect(said(w, "add a late fee clause")).toBeUndefined();
  });
});

describe("who may merge", () => {
  test("only a typed /maximize, never a loop, a schedule, a mention or an unreadable log", () => {
    expect(noMerge(words(slash("maximize", "using opus on every open session")))).toBe("");
    expect(noMerge(words(slash("loop", "30m /maximize")))).toContain("loop");
    expect(noMerge(words(slash("maximize"), slash("loop", "30m /maximize")))).toContain("loop");
    for (const w of ["keep doing this every 30 minutes", "every 30m", "every 2hrs", "each hour, keep going", "dont merge anything today", "Don’t merge the website ones",
      "hold off on merging", "stop at the PR", "leave the PRs open, I'll merge them myself", "no merges please"]) {
      expect(noMerge(words(slash("maximize"), typed("3", w)))).toContain("the owner typed");
      expect(noMerge(words(slash("maximize", w)))).toContain("the owner typed");
    }
    expect(noMerge(words(slash("maximize"), slash("loop", "30m check the sessions again")))).toContain("/loop 30m");
    expect(noMerge(words(slash("maximize", "preview")))).toContain("preview");
    // None of these takes merging away from a run the owner started.
    for (const w of ["everything, start with the daily report session", "why is that not merged yet", "don't forget to merge the docs one", "don't send anything to customers", "why don't these load"]) expect(noMerge(words(typed("1", "why did the maximize run stop every 5 minutes?"), slash("maximize", w)))).toBe("");
    expect(noMerge(words(typed("1", '<scheduled-task name="x">/maximize</scheduled-task>', scheduled)))).toContain("nobody typed");
    expect(noMerge(words(typed("1", "/maximize", peer), typed("2", "/maximize", {})))).toContain("nobody typed");
    expect(noMerge(words(typed("1", "don't run maximize today, fix the skill")))).toContain("nobody typed");
    expect(noMerge(words(typed("1", '<pasted_content id="1">/maximize</pasted_content id="1">')))).toContain("nobody typed");
    expect(noMerge(null)).toContain("no log");
    process.env.CLAUDE_CODE_SESSION_ATTENDED = "0";
    expect(noMerge(words(slash("maximize")))).toContain("nobody is in");
    delete process.env.CLAUDE_CODE_SESSION_ATTENDED;
  });
  test("a PR item in a typed run is told to merge", () => {
    ready();
    ok("item", "agr", "--pr");
    expect(push()).toContain("run the local checks and merge it");
  });
  test("a loop started after the run opened takes the merge away at the next message", () => {
    ready();
    ok("item", "agr", "--pr");
    log("me", [slash("maximize"), slash("loop", "30m /maximize")], "me");
    expect(ok("start")).toContain("Sessions stop at a draft PR");
    const out = push();
    expect(out).toContain("Do not merge because of this message");
    expect(out).not.toContain("and merge it under");
  });
  test("no message in a run that can't merge talks about merging", () => {
    log("me", [slash("loop", "30m /maximize")], "me");
    ready();
    for (const h of ["Finish by merging both PRs.", "This must be merged by tonight.", "Land #4012.", "Merge both PRs.", "Get it merged.", "Squash-merge once green.", "Land the PR."]) expect(no("send", "agr", "--headline", h)).toContain("can't ask for a merge");
    expect(no("gap", "agr", "--text", "Closes when PR 9 is merged.", "--ask", ASK)).toContain("can't ask for a merge");
    ok("send", "agr", "--headline", "PR 4012 is merged but the landing page is not live, and PR 9 has a merge conflict.");
  });
  test("a limit the owner typed outlives a second /maximize, until the run is finished", () => {
    ready();
    ok("item", "agr", "--pr");
    log("me", [slash("maximize"), typed("2026-12-21T23:00:00Z", "dont merge the website PRs")], "me");
    ok("start");
    log("me", [slash("maximize"), typed("2026-12-21T23:00:00Z", "dont merge the website PRs"), slash("maximize")], "me");
    expect(push()).toContain("Do not merge because of this message");
    ok("finish", "--cut", "starting over");
    expect(ok("start")).toContain("may merge");
  });
  test("the coordinator can take merging away for a run, not give it", () => {
    ready("--no-merge");
    ok("item", "agr", "--pr");
    expect(ok("start")).toContain("this run was started with --no-merge");
    expect(push()).toContain("Do not merge because of this message");
  });
  test("a Codex run never merges, because nothing shows who started it", () => {
    const env = { CODEX_THREAD_ID: "t1" };
    expect(run(["start"], env).out).toContain("Sessions stop at a draft PR");
    run(["item", "x", "--goal", "g", "--done", "d", "--owner", "codex:local/1", "--pr"], env);
    expect(run(["gap", "x", "--text", "Two terms missing.", "--ask", "list the terms"], env).out).toContain("not checked against a log");
    const out = run(["send", "x", "--headline", "Two terms are missing."], env).out;
    expect(out).toContain("Do not merge because of this message");
    expect(out).toContain('"list the terms" (not checked against a log)');
  });
});

describe("what a message says", () => {
  test("the exact limits, by kind", () => {
    const keep = "Do not send or post anything to a person, spend money, delete, run a production release, or act on a live customer's account.";
    for (const f of [footer("work", "", "S1"), footer("pr", "", "S1"), footer("pr", "loop", "S1")]) {
      expect(f).toContain(keep);
      expect(f).toContain("goes beyond what they asked you for");
    }
    expect(footer("work", "", "S1")).not.toMatch(/commit|merge/);
    const merge = footer("pr", "", "S1");
    for (const stop of ["a local check is red", "a serious review finding is open", "an approval this repo requires is missing", "asked for a draft or a hold", "public copy, a visible design change, pricing or a legal position"]) expect(merge).toContain(stop);
    expect(footer("note", "", "S1")).toBe("For your information only: this asks for no new work and needs no reply.\n[maximize S1]");
  });
  test("it carries the owner's whole message, so a quote can't lose its don't", () => {
    ready();
    log("a", [typed("2026-12-21T20:00:00Z", "Please don't send the draft to the partner until Friday")]);
    ok("words", "local_a");
    ok("gap", "agr", "--text", "Not sent.", "--ask", ASK);
    expect(ok("send", "agr", "--headline", "x", "--gap", "G2")).toContain("Please don't send the draft to the partner until Friday");
  });
  test("a very long message keeps the part around the quote, and reading it cuts nothing", () => {
    ready();
    const long = `${"background ".repeat(300)}never ${ASK}. ${"more ".repeat(300)}CANCEL THIS WORK`;
    log("a", [typed("2026-12-21T20:00:00Z", long)]);
    expect(ok("words", "local_a", "--all")).toContain("CANCEL THIS WORK");
    ok("gap", "agr", "--text", "Not sent.", "--ask", ASK);
    const out = ok("send", "agr", "--headline", "x", "--gap", "G2");
    expect(out).toContain(`never ${ASK}`);
    expect(out.length).toBeLessThan(2800);
  });
  test("a paste on its own is quoted as unchecked", () => {
    ready();
    log("a", [typed("2026-12-21T20:00:00Z", '<pasted_content id="1">please wire the deposit today</pasted_content id="1">')]);
    expect(ok("gap", "agr", "--text", "No wire.", "--ask", "wire the deposit")).toContain("not checked");
  });
});

describe("pushes", () => {
  test("a gap needs the owner's own request behind it", () => {
    ready();
    expect(no("gap", "agr", "--text", "Build version five.", "--ask", "add a late fee clause")).toContain("never typed");
    expect(no("gap", "agr", "--text", "Build version five.", "--ask", "add a late fee clause", "--from", "codex:x")).toContain("not one of this item's sessions");
    expect(no("decide", "--words", "Draft version five and merge it", "--about", "version five", "--item", "agr")).toContain("never typed that");
    expect(ok("idea", "A late fee clause", "--item", "agr")).toContain("never pushed");
  });
  test("new words from the owner stop a push until the coordinator reads them", () => {
    ready();
    log("a", [typed("2026-12-21T20:00:00Z", "Please send the draft to the partner today"), midTurn("2026-12-21T23:20:00Z", "we can't change the price now")]);
    expect(no("send", "agr", "--headline", "Build v5.")).toContain("typed 1 message");
    expect(listing()).toContain("1 NEW FROM THE OWNER");
    ok("words", "local_a", "--all"); // how a manager reads
    expect(no("send", "agr", "--headline", "Build v5.")).toContain("typed 1 message");
    expect(ok("words", "local_a")).toContain("price now");
    push();
  });
  test("one message in flight, and every gap in it is accounted for", () => {
    ready();
    push();
    expect(no("send", "agr", "--headline", "Again.")).toContain("no reply recorded");
    for (const st of ["cancelled", "done"]) expect(no("item", "agr", "--status", st, "--why", "x")).toContain("no reply recorded");
    expect(no("gap", "agr", "--drop", "G1", "--why", "x")).toContain("no reply yet");
    expect(no("reply", "S1")).toContain("G1");
    expect(ok("reply", "S1", "--closed", "G1: opened the page, 38 cities")).toContain("every gap is closed");
    expect(no("reply", "S1", "--left", "G1: x")).toContain("already answered");
    expect(no("gap", "agr", "--text", "the page lists 36 cities; the source says 38", "--ask", ASK)).toContain("already closed");
  });
  test("rewording replaces the draft, and only a recorded send counts", () => {
    ready();
    ok("send", "agr", "--headline", "One.");
    expect(ok("board")).toContain("S1 was written but not recorded as sent");
    ok("send", "agr", "--headline", "Two.");
    expect(no("sent", "S1")).toContain("already failed");
    expect(no("reply", "S2", "--closed", "G1: x")).toContain("never recorded as sent");
    ok("sent", "S2", "--turn", "t9");
    expect(state().items.agr.gaps.G1.sends).toBe(1);
    expect(state().sends.S2.turn).toBe("t9");
  });
  test("one message at a time to a session, whichever item it is for", () => {
    ready();
    ok("item", "two", "--goal", "g", "--done", "d", "--owner", "local_a");
    ok("gap", "two", "--text", "Second thing.", "--ask", ASK);
    ok("send", "agr", "--headline", "One.");
    expect(no("send", "two", "--headline", "Two.")).toContain("S1 is already written for this session");
    ok("sent", "S1");
    expect(no("send", "two", "--headline", "Two.")).toContain("S1 to this session has no reply");
    ok("reply", "S1", "--closed", "G1: seen");
    ok("send", "two", "--headline", "Two.");
  });
  test("another session reading an owner's message does not mark it read", () => {
    ready();
    log("a", [typed("2026-12-21T20:00:00Z", "Please send the draft to the partner today"), typed("2026-12-21T23:20:00Z", "stop this work")]);
    run(["words", "local_a"], { CLAUDE_CODE_SESSION_ID: "other" });
    expect(no("send", "agr", "--headline", "x")).toContain("typed 1 message");
  });
  test("a gap stops after three sends, a failed delivery gives one back once, and a gap can be dropped", () => {
    ready();
    push();
    ok("sent", "S1", "--failed", "archived");
    expect(no("sent", "S1", "--failed", "again")).toContain("already failed");
    expect(state().items.agr.gaps.G1.sends).toBe(0);
    for (const s of ["S2", "S3", "S4"]) { push(); ok("reply", s, "--left", "G1: 37 cities, one still missing"); }
    expect(state().items.agr.gaps.G1.text).toBe("37 cities, one still missing");
    expect(no("sent", "S4", "--failed", "x")).toContain("already answered");
    expect(no("send", "agr", "--headline", "Four.")).toContain("sent 3 times");
    expect(ok("board")).toContain("ask the owner or drop it");
    expect(no("gap", "agr", "--drop", "G1")).toContain("--why");
    ok("gap", "agr", "--drop", "G1", "--why", "the source changed to 36");
    ok("item", "agr", "--status", "done", "--why", "page and source agree");
    expect(no("send", "agr", "--headline", "x")).toContain("agr is done");
  });
  test("a mid-turn session gets a note and nothing else", () => {
    ready();
    listing([{ ...rows[0]!, state: "working" }, rows[1]!]);
    expect(no("send", "agr", "--headline", "x")).toContain("mid-turn");
    expect(no("send", "agr", "--headline", "x", "--note", "n", "--gap", "G1")).toContain("a note goes alone");
    expect(ok("board")).toContain("send G1 once it stops");
    const out = ok("send", "agr", "--headline", "Another session changed your page.", "--note", "Build on its branch.");
    expect(out).toContain("asks for no new work");
    expect(ok("sent", "S1")).toContain("needs no reply");
    listing();
    push(); // the note does not block the next message
  });
  test("the coordinator is not one of its own sessions", () => {
    ok("start");
    const f = join(root, "l.json");
    writeFileSync(f, JSON.stringify(rows));
    const env = { CLAUDE_CODE_HOST_SESSION_ID: "local_a" };
    expect(run(["sessions", "--file", f], env).out).not.toContain("local_a");
    expect(run(["item", "x", "--goal", "g", "--done", "d", "--owner", "local_a"], env).err).toContain("this session");
    expect(no("item", "x", "--goal", "g", "--done", "d", "--owner", "local_nobody")).toContain("not registered");
  });
});

describe("collisions and order", () => {
  test("two sessions on one page cannot both be pushed until one goes first, and the order can be undone", () => {
    ready();
    ok("item", "agr", "--touches", "website:homepage");
    expect(ok("item", "hero", "--goal", "Logos first", "--done", "Seen at 1280", "--owner", "local_b", "--touches", "website:Homepage")).toContain("COLLISION on website:homepage");
    expect(ok("board")).toContain("COLLISION");
    expect(no("send", "agr", "--headline", "x")).toContain("both change website:homepage");
    ok("words", "local_b");
    expect(no("send", "hero", "--headline", "x", "--note", "n")).toContain("both change");
    ok("item", "hero", "--after", "agr");
    expect(ok("board")).not.toContain("COLLISION");
    expect(no("item", "agr", "--after", "hero")).toContain("already waits");
    ok("gap", "hero", "--text", "Logos sit below the fold.", "--ask", "new words for the homepage");
    expect(no("send", "hero", "--headline", "x")).toContain("comes after agr");
    ok("send", "hero", "--headline", "The agreement session goes first.", "--note", "Its branch is x.");
    ok("item", "hero", "--remove", "after:agr");
    expect(ok("board")).toContain("COLLISION");
    ok("item", "hero", "--remove", "touches:website:homepage");
    expect(ok("board")).not.toContain("COLLISION");
  });
});

describe("decisions and questions", () => {
  const settle = () => ok("decide", "--words", "Pat has signed off", "--about", "pat,sign; invoice,confirm");
  test("a settled point is never pushed or asked again, and carries the date they said it", () => {
    ready();
    expect(no("decide", "--words", "Pat has signed off")).toContain("--about");
    settle();
    expect(ok("start")).toContain('D1 (2026-12-21): "Pat has signed off"');
    expect(no("ask", "agr", "--text", "Has Pat signed the $900?", "--recommend", "yes")).toContain("already settled");
    expect(no("gap", "agr", "--text", "Get Pat to sign it in writing.", "--ask", ASK)).toContain("already settled");
    expect(no("send", "agr", "--headline", "Confirm the invoice first.")).toContain("already settled");
    ok("gap", "agr", "--text", "Pat signed, so draft the email.", "--ask", ASK, "--ok", "D1", "--why", "acts on it");
    expect(no("gap", "agr", "--text", "Pat signed, again.", "--ask", ASK, "--ok", "D1")).toContain("--why");
  });
  test("a question is asked once, shown once, kept in sight, and its answer reaches the session", () => {
    ready();
    push();
    ok("reply", "S1", "--closed", "G1: 38 now");
    ok("ask", "agr", "--text", "Which homepage version should ship, version A or version B?", "--recommend", "A");
    expect(no("finish")).toContain("questions the owner has not seen: Q1");
    expect(no("ask", "agr", "--text", "Should homepage version A or version B ship?", "--recommend", "A")).toContain("Ask once");
    expect(ok("needs")).toContain("Q1");
    expect(ok("needs")).toContain("Nothing new");
    expect(ok("board")).toContain("no answer yet: Which homepage version");
    ok("decide", "--words", "ship A", "--answers", "Q1", "--about", "homepage,version");
    expect(ok("board")).toContain("send --tell D1");
    expect(no("item", "agr", "--status", "done", "--why", "x")).toContain("never passed");
    ok("item", "agr", "--status", "waiting", "--why", "launch day");
    expect(no("finish")).toContain("answers never passed on: D1");
    expect(ok("send", "agr", "--headline", "The owner picked version A.", "--tell", "D1")).toContain('The owner said, 2026-12-21: "ship A"');
    ok("sent", "S2");
    ok("reply", "S2");
    ok("item", "agr", "--status", "done", "--why", "A is live");
    expect(ok("finish")).toContain("1 done");
  });
  test("an answer goes out while its item waits its turn, survives a failed delivery, and can be waived", () => {
    ready();
    ok("item", "b", "--goal", "g", "--done", "d", "--owner", "local_b", "--after", "agr");
    ok("words", "local_b");
    ok("decide", "--words", "ship A", "--about", "version", "--item", "b");
    expect(no("send", "b", "--headline", "x", "--tell", "D9")).toContain("no decision D9");
    expect(no("gap", "b", "--text", "t", "--decision", "D9")).toContain("no decision D9");
    ok("send", "b", "--headline", "The owner picked A.", "--tell", "D1");
    ok("sent", "S1");
    expect(state().items.b.tell).toEqual([]);
    ok("sent", "S1", "--failed", "archived");
    expect(state().items.b.tell).toEqual(["D1"]);
    expect(no("item", "b", "--remove", "tell:D1")).toContain("--why");
    ok("item", "b", "--remove", "tell:D1", "--why", "the owner did it");
    ok("item", "b", "--status", "done", "--why", "the owner did it");
  });
  test("a decision holds for its own item, a newer one replaces it, and a gap that follows it goes out", () => {
    ready();
    ok("item", "b", "--goal", "g", "--done", "d", "--owner", "local_b");
    ok("decide", "--words", "ship A", "--about", "version", "--item", "agr");
    expect(ok("brief", "agr")).toContain('"ship A"');
    expect(ok("brief", "agr")).toContain("send nothing");
    expect(ok("brief", "b")).not.toContain("ship A");
    ok("ask", "b", "--text", "Which version of the letter?", "--recommend", "the short one");
    ok("item", "b", "--after", "agr");
    expect(ok("board")).toContain("after agr; waiting: the owner's answer to Q1");
    ok("item", "b", "--status", "cancelled", "--why", "dropped");
    expect(ok("board")).not.toContain("version of the letter");
    log("me", [slash("maximize"), typed("2026-12-21T23:06:00Z", "ship A"), typed("2026-12-21T23:09:00Z", "actually ship B")], "me");
    ok("decide", "--words", "actually ship B", "--about", "version", "--replaces", "D1");
    expect(ok("start")).not.toContain('"ship A"');
    expect(state().items.agr.tell).toEqual(["D2"]);
    ok("gap", "agr", "--text", "Version B is not up.", "--decision", "D2", "--ok", "D2", "--why", "follows it");
    expect(ok("send", "agr", "--headline", "Put version B up.", "--gap", "G2")).toContain("actually ship B");
  });
  test("a decision that could not be looked up says so wherever it goes", () => {
    const env = { CODEX_THREAD_ID: "t1" };
    run(["start"], env);
    run(["item", "x", "--goal", "g", "--done", "d", "--owner", "codex:local/1"], env);
    run(["decide", "--words", "ship it", "--about", "launch", "--item", "x"], env);
    expect(run(["send", "x", "--headline", "Answer.", "--tell", "D1"], env).out).toContain('"ship it" (not checked against a log)');
  });
  test("a changed question replaces the old one, with what changed", () => {
    ready();
    ok("ask", "agr", "--text", "Pay the $400 renewal fee for the domain?", "--recommend", "yes");
    expect(no("ask", "agr", "--text", "Pay the $900 renewal fee for the domain?", "--recommend", "yes", "--replaces", "Q1")).toContain("--why");
    ok("ask", "agr", "--text", "Pay the $900 renewal fee for the domain?", "--recommend", "yes", "--replaces", "Q1", "--why", "the fee rose");
    const out = ok("needs");
    expect(out).toContain("$900");
    expect(out).toContain("the fee rose");
    expect(out).not.toContain("$400");
  });
  test("something said in the item's own session is not sent back to it", () => {
    ready();
    expect(ok("decide", "--words", ASK, "--about", "draft,partner,send", "--from", "local_a", "--item", "agr")).toBe("D1 saved");
  });
  test("compliance questions come first", () => {
    ready();
    ok("ask", "agr", "--text", "Pick a colour for the button", "--recommend", "green");
    ok("ask", "agr", "--text", "Pause messages to this customer?", "--recommend", "yes", "--kind", "compliance");
    const out = ok("needs");
    expect(out.indexOf("Pause messages")).toBeLessThan(out.indexOf("Pick a colour"));
  });
});

describe("runs", () => {
  test("a run stays open until each item is done, cancelled or waiting on something named", () => {
    ready();
    expect(no("finish")).toContain("not finished or blocked: agr");
    ok("send", "agr", "--headline", "x");
    expect(no("finish")).toContain("not recorded as sent: S1");
    ok("sent", "S1");
    expect(no("finish")).toContain("S1 (agr)");
    ok("reply", "S1", "--left", "G1: still 36");
    expect(no("item", "agr", "--status", "done", "--why", "it said so")).toContain("G1 still open");
    expect(no("item", "agr", "--status", "waiting")).toContain("--why");
    ok("item", "agr", "--status", "waiting", "--why", "partner's reply");
    expect(ok("finish")).toContain("1 waiting");
    expect(no("send", "agr", "--headline", "x")).toContain("no run is open");
  });
  test("a new request on a finished item reopens the question of whether it is finished", () => {
    ready();
    ok("gap", "agr", "--drop", "G1", "--why", "fixed");
    ok("item", "agr", "--status", "done", "--why", "checked");
    log("a", [typed("2026-12-21T20:00:00Z", "Please send the draft to the partner today"), typed("2026-12-21T23:30:00Z", "now add the exhibit")]);
    expect(listing()).toContain("agr (done), 1 NEW FROM THE OWNER");
    expect(no("finish")).toContain("new messages from the owner: agr");
    expect(no("item", "agr", "--status", "done", "--why", "still")).toContain("not read");
  });
  test("closing early needs a reason; a preview sends nothing and always closes", () => {
    ready("--preview");
    expect(no("send", "agr", "--headline", "x")).toContain("preview");
    expect(ok("start")).toContain("Resumed R1. Preview");
    ok("finish");
    ok("start");
    expect(no("start", "--preview")).toContain("not a preview");
    expect(no("finish", "--cut")).toContain("--cut");
    expect(ok("finish", "--cut", "usage ran out")).toContain("usage ran out");
  });
  test("one run per app at a time; it resumes, goes stale, and can be taken over with a reason", () => {
    ok("start");
    const other = { CLAUDE_CODE_SESSION_ID: "other" };
    expect(run(["start"], other).err).toContain("Let it finish");
    expect(ok("start")).toStartWith("Resumed");
    expect(ok("start")).toContain("[2026-12-21T23:06Z] ship A");
    setState((s) => { s.runs.claude.touchedAt = "2026-12-01T00:00:00Z"; });
    ok("needs"); // any command keeps the run fresh
    expect(run(["start"], other).ok).toBe(false);
    expect(run(["start", "--take-over", "that session died"], other).out).toStartWith("Started");
    setState((s) => { s.runs.claude.touchedAt = "2026-12-01T00:00:00Z"; });
    expect(run(["start"]).ok).toBe(true);
    expect(run(["start"], { CODEX_THREAD_ID: "t1" }).ok).toBe(true);
  });
  test("the other app's items are shown, not pushed, and don't hold the run open", () => {
    ok("start");
    ok("item", "slack", "--goal", "g", "--done", "d", "--owner", "codex:local/1");
    expect(ok("board")).toContain("belongs to the codex app's run");
    ok("gap", "slack", "--text", "t", "--ask", "a b");
    expect(no("send", "slack", "--headline", "x")).toContain("belongs to the codex");
    ok("finish");
  });
});

describe("the state file", () => {
  test("a refusal changes nothing, and the file is private", () => {
    ready();
    const was = JSON.stringify(state());
    no("item", "agr", "--goal", "changed", "--rank", "9");
    expect({ ...state(), runs: 0 }).toEqual({ ...JSON.parse(was), runs: 0 });
    expect(statSync(join(root, "state/state.json")).mode & 0o077).toBe(0);
  });
  test("two commands can't write at once, a dead lock clears, and reading needs neither", () => {
    ready();
    const lock = join(root, "state/state.lock");
    mkdirSync(lock);
    expect(no("needs")).toContain("another command holds");
    expect(ok("board")).toContain("agr");
    expect(ok("brief", "agr")).toContain("where the work sits now");
    expect(ok("words", "local_a", "--all")).toContain("send the draft");
    const old = new Date(Date.now() - 60_000);
    require("node:fs").utimesSync(lock, old, old);
    ok("needs");
  });
  test("a folder it can't write in is named as that", () => {
    ready();
    chmodSync(join(root, "state"), 0o500);
    const err = no("needs");
    chmodSync(join(root, "state"), 0o700);
    expect(err).toContain("can't write in");
  });
  test("the command line exits 1 on a refusal and 2 on an unknown command", () => {
    const env = { ...process.env, MAXIMIZE_STATE: join(root, "state") } as Record<string, string>;
    const refused = Bun.spawnSync(["bun", SCRIPT, "finish"], { env });
    expect([refused.exitCode, refused.stderr.toString()]).toEqual([1, "REFUSED: no run is open in this session; `start` one\n"]);
    expect(Bun.spawnSync(["bun", SCRIPT, "constructor"], { env }).exitCode).toBe(2);
  });
});

test("scheduled duplicates collapse, and sessions sharing a folder are told apart by title", () => {
  ok("start");
  const sweep = Array.from({ length: 6 }, (_, i) => ({ sessionId: `local_s${i}`, title: i ? "Inbox label sweep" : "OPS: Inbox label sweep", cwd: "/w/s", state: "idle" }));
  const shared = ["One", "Two", "Lost"].map((t) => ({ sessionId: `local_${t}`, title: `DOCS: ${t}`, cwd: "/w/shared", state: "idle" }));
  log("shared", [{ type: "custom-title", customTitle: "DOCS: One" }, typed("1", "words in one")], "c");
  log("shared", [{ type: "custom-title", customTitle: "DOCS: Two" }, typed("1", "words in two")], "d");
  log("shared", [{ type: "custom-title", customTitle: "DOCS: Two" }, typed("1", "words in two"), typed("2", "more in two")], "e");
  const out = listing([...rows, ...sweep, ...shared, { ...rows[0]!, sessionId: "local_old", isArchived: true }]);
  expect(out).not.toContain("local_old");
  expect(out).toContain("skipped 6 runs");
  expect(out).toContain("NO ITEM | SALES: Partner agreement");
  expect(ok("words", "local_Two")).toBe("[1Z] words in two\n\n[2Z] more in two");
  expect(ok("words", "local_Lost")).toContain("No log I can match");
  log("shared", [{ type: "custom-title", customTitle: "DOCS: One" }, typed("3", "a different session with the same name")], "f");
  expect(ok("words", "local_One")).toContain("No log I can match");
});
