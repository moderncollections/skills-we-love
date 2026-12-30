// What the run says about itself: the board and report.md.
import { guarded, type Note } from "./owner";
import { adminOf, git, precious, Refusal, type Hunt, type Finding, type State, now, list, lines, must, names, fixBranch, live, needsSecond, stageOf, gaveUp, MAX_TRIES } from "./ledger";

export const count = (s: State, ...states: string[]) => list(s.findings).filter(([, f]) => states.includes(f.state)).length;
export const givenUp = (s: State) => [
  ...s.gaveUp.map((h) => `the ${h} lane`),
  ...list(s.units).filter(([, u]) => u.state === "failed" && u.kind === "hunt").map(([k, u]) => `${k} (${u.hunt} hunt)`),
  ...list(s.findings).filter(([, f]) => gaveUp(f)).map(([k, f]) => `${k} (${stageOf(f)})`),
];

export function board(s: State) {
  const out = live(s);
  const waves = [...new Set(out.map(([, u]) => u.wave))];
  const gone = givenUp(s);
  return [
    `${s.run} on ${s.repo} at ${s.base.slice(0, 9)}, ${s.open ? "open" : "closed"}`,
    `findings: ${list(s.findings).length} (${count(s, "new")} unchecked, ${count(s, "holds")} hold up, ${count(s, "real")} to fix, ${count(s, "landed", "built")} waiting for review, ${count(s, "kept")} fixed and reviewed, ${count(s, "owner")} for the owner, ${count(s, "unclear")} unsettled)`,
    ...s.hunts.map((h) => {
      const units = list(s.units).filter(([, u]) => u.hunt === h && u.pass === s.pass[h] && u.state !== "lost");
      return `${h}: ${!s.pass[h] ? (h === "conflicts" ? "waits for the first claims pass" : "not started") : `pass ${s.pass[h]}, ${units.filter(([, u]) => u.state === "done").length} of ${units.length + (s.queue[h]?.length ?? 0)} read`}${s.dry.includes(h) ? ", nothing left to find" : ""}`;
    }),
    `out now: ${out.length}${waves.length ? ` (wave ${waves.join(", ")})` : ""}`,
    ...(gone.length ? [`gave up on: ${gone.join(", ")}`] : []),
  ].join("\n");
}

/** Line breaks and control characters shown as escapes, so a name can't start a line of its own. */
const visible = (t: string) => t.replace(/[\x00-\x1f\x7f\u2028\u2029]/g, (c) => (c === "\n" ? "\\n" : c === "\r" ? "\\r" : c === "\t" ? "\\t" : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`));
/** Recorded words, paths and names as plain text: no HTML, links, images or emphasis. */
export const plain = (t: string) => visible(t).replace(/[\\<>&`\[\]*_|#!~]/g, "\\$&").replace(/:\/\//g, "\\://").replace(/\bwww\./g, "www\\.").replace(/@/g, "@\u200b");
/** A code mark that nothing inside can close. */
export function code(raw: string) {
  const t = visible(raw), fence = "`".repeat(Math.max(0, ...(t.match(/`+/g) ?? []).map((x) => x.length)) + 1), pad = /^`|`$/.test(t) ? " " : "";
  return `${fence}${pad}${t}${pad}${fence}`;
}

/** Fixes no longer on the branch: reverted, or gone from its history (a reset, a rebase). */
export function undone(s: State) {
  const out = new Set<string>(), undoes = new Map<string, string>();
  for (const entry of must(s.repo, "log", "--reverse", "--format=%H%n%B%x1e", `${s.base}..${fixBranch(s)}`).split("\x1e")) {
    const sha = entry.trim().slice(0, 40), target = entry.match(/^This reverts commit ([0-9a-f]{40})/m)?.[1];
    if (!target) continue;
    // However long the chain of reverts, each one flips the commit it finally undoes.
    const first = undoes.get(target) ?? target;
    undoes.set(sha, first);
    if (!out.delete(first)) out.add(first);
  }
  const on = lines(s.repo, "rev-list", `${s.base}..${fixBranch(s)}`);
  return (f: Finding) => !f.branch && !!f.commit && (!on.some((x) => x.startsWith(f.commit!)) || [...out].some((x) => x.startsWith(f.commit!)));
}

function uncompared(s: State) {
  const seen = new Set(list(s.units).filter(([, u]) => u.hunt === "conflicts").flatMap(([, u]) => u.items));
  return new Set(list(s.findings).flatMap(([, f]) => f.about).filter((a) => !seen.has(a))).size;
}

/** The ignored files in a tree that was left; none named when the tree can't be read. */
function held(tree: string) {
  try { return adminOf(tree) ? precious(tree).slice(0, 10) : []; } catch (e) { if (!(e instanceof Refusal)) throw e; return []; }
}

const CLAIMS = new Set(["stale", "unproven"]);

export function report(s: State, leftovers: { branches: string[]; trees: string[]; stash: Note[] } = { branches: [], trees: [], stash: [] }): string {
  const of = (...states: string[]) => list(s.findings).filter(([, f]) => states.includes(f.state)).sort(([, a], [, b]) => b.stakes - a.stakes);
  const sect = (title: string, rows: string[]) => (rows.length ? [`## ${title} (${rows.length})`, "", ...rows, ""] : []);
  const seen = (f: Finding) => f.checks.flatMap((c) => c.evidence).slice(0, 2).map((e) => `${plain(e.did)}: ${plain(e.saw)}`).join("; ");
  const line = (k: string, f: Finding, more: string) => `- ${k} ${code(f.at)} ${plain(f.text)} ${more}${f.raisedLate ? " (called top stakes after its one check)" : ""}${needsSecond(f) && f.state !== "holds" ? " (a second check was due)" : ""}${gaveUp(f) ? ` (gave up after ${MAX_TRIES} tries to ${stageOf(f)} it)` : ""}`.trimEnd();
  const wants = (f: Finding) => `Should change: ${[...new Set(f.checks.map((c) => c.change).filter(Boolean))].map((c) => plain(c!)).join(" / ")}`;
  const split = (f: Finding) => (new Set(f.checks.map((c) => c.verdict)).size > 1 ? ` The checks disagreed: ${f.checks.map((c) => `${c.verdict} (${c.evidence.map((e) => `${plain(e.did)}: ${plain(e.saw)}`).join("; ")})`).join(" against ")}` : "");
  const head = git(s.repo, "rev-parse", "-q", "--verify", fixBranch(s)).out || s.base, suite = s.suite?.commit === head ? s.suite : undefined;
  const after = (f: Finding) => list(s.findings).filter(([, x]) => x.takenOutAt && x.takenOutAt > f.reviewedAt!).map(([k]) => k);
  const before = (f: Finding) => (after(f).length ? ` (reviewed before ${after(f).join(", ")} was taken out; the suite is the check)` : "");
  const oneLook = (f: Finding) => f.state === "holds" && needsSecond(f);
  const short = (h: Hunt) => (s.queue[h]?.length ?? 0) + list(s.units).filter(([, u]) => u.hunt === h && u.pass === s.pass[h] && (u.state === "out" || u.state === "failed")).length;
  const hunted = list(s.units).filter(([, u]) => u.kind === "hunt" && !u.source);
  const read = new Set(hunted.filter(([, u]) => u.state === "done").flatMap(([, u]) => u.items.filter((i) => !u.unread?.includes(i))));
  const unread = [...new Set([...hunted.flatMap(([, u]) => u.items), ...s.hunts.filter((h) => h !== "conflicts" && h !== "siblings").flatMap((h) => s.queue[h] ?? []).flatMap((j) => j.items)])].filter((p) => !read.has(p));
  const differs = (to: string) => (s.protect.length ? names(s.repo, "diff", "--name-only", "--no-renames", "-z", s.base, to, "--", ...guarded(s)) : []);
  const touched = differs(head), ideas = list(s.findings).filter(([, f]) => f.branch && f.state !== "rejected").flatMap(([, f]) => differs(f.commit!).map((p) => `PROTECTED paths differ on ${code(f.branch!)}: ${plain(p)}`));
  const all = (xs: string[]) => xs.map(plain).join(", ");
  const gone = givenUp(s), byHand = undone(s);
  return [
    `# Front-run ${s.run}`, "",
    suite ? `The full test suite ${suite.passed ? "passed" : "FAILED"} on ${suite.commit.slice(0, 9)}: ${plain(suite.note)}` : "The full test suite was not run on the finished branch.", "",
    `Base ${s.base.slice(0, 9)}. Fixes are on ${code(fixBranch(s))}, one commit each, not pushed.${s.cut ? ` Stopped early: ${plain(s.cut)}.` : ""}`,
    ...(s.protect.length ? [touched.length ? `PROTECTED paths differ on the fixes branch: ${all(touched)}` : `Protected paths are unchanged on the fixes branch (checked with git diff): ${all(s.protect)}`, ...ideas] : []),
    ...(s.allow.length ? [`Commands allowed to run outside the box: ${all(s.allow.map((a) => a.join(" ")))}`] : []),
    ...(s.filters.length ? [`Filters from git config allowed to run: ${all(s.filters)}`] : []),
    ...(s.outerBox ? ["Commands could run in the sandbox around this program instead of a box of their own (--outer-box)."] : []), "",
    ...sect("Needs you", of("owner").map(([k, f]) => line(k, f, `**${plain(f.owner!.question)}** I'd pick: ${plain(f.owner!.pick)}${split(f)}`))),
    ...sect("Fixed and reviewed", of("kept").filter(([, f]) => !f.branch && !byHand(f)).map(([k, f]) => line(k, f, `Fixed in ${f.commit}: ${plain(f.summary!)}${before(f)}`))),
    ...sect("Ideas built, each on its own branch", of("kept").filter(([, f]) => f.branch).map(([k, f]) => line(k, f, `${code(f.branch!)}: ${plain(f.summary!)}`))),
    ...sect("Fixed or built, but nobody reviewed it", of("landed", "built").filter(([, f]) => !byHand(f)).map(([k, f]) => line(k, f, `${f.branch ? code(f.branch) : f.commit}: ${plain(f.summary!)}`))),
    ...sect("Fixed, then taken out of the branch", of("kept", "landed").filter(([, f]) => byHand(f)).map(([k, f]) => line(k, f, `Was ${f.commit}: ${plain(f.summary!)}${f.takenOut ? ` Taken out: ${plain(f.takenOut)}` : ""}`))),
    ...sect("Wrong and not fixed yet", of("real", "build").map(([k, f]) => line(k, f, wants(f)))),
    ...sect("Checked once; a second check was due", of("holds").filter(([, f]) => oneLook(f)).map(([k, f]) => line(k, f, `(${seen(f)})`))),
    ...sect("Could not be settled", of("unclear").map(([k, f]) => line(k, f, `Saw: ${seen(f)}`))),
    ...sect("Checked again and still true", of("holds").filter(([, f]) => CLAIMS.has(f.lane) && !oneLook(f)).map(([k, f]) => `- ${k} ${code(f.at)} "${plain(f.quote ?? f.text)}" (${seen(f)})`)),
    ...sect("Looked wrong, turned out fine", of("holds").filter(([, f]) => !CLAIMS.has(f.lane) && !oneLook(f)).map(([k, f]) => line(k, f, `(${seen(f)})`))),
    ...sect("Ideas worth keeping for later", of("park").map(([k, f]) => line(k, f, `(${f.summary ? plain(f.summary) : seen(f)})`))),
    ...sect("Ideas to drop", of("drop").map(([k, f]) => line(k, f, `(${seen(f)})`))),
    ...sect("Fixes and builds a reviewer turned down", of("reverted", "rejected").map(([k, f]) => line(k, f, `(${plain(f.review!.saw)})`))),
    ...sect("Duplicates", of("duplicate").map(([k, f]) => line(k, f, `(repeats ${f.of})`))),
    ...sect("Recorded, never checked", of("new").map(([k, f]) => line(k, f, ""))),
    ...sect("Unfinished work kept on branches, unreviewed", leftovers.branches.map((b) => `- ${code(b)}`)),
    ...sect("Stash entries", leftovers.stash.map((n) => `- ${plain(n.text)} ${code(n.command)}`)),
    ...sect("Worktrees left where they are: work that could not be committed, or ignored files (never committed)", leftovers.trees.map((t) => `- ${code(t)} ${all(held(t))}`.trimEnd())),
    "## What was covered", "",
    ...s.hunts.map((h) => `- ${h}: ${s.pass[h] ? `${s.pass[h]} pass(es)${short(h) ? `, the last one ${short(h)} job(s) short` : ""}` : s.dry.includes(h) ? "no files for it here" : "not reached"}`),
    `- ${read.size} files read in full by at least one agent${unread.length ? `, ${unread.length} not: ${all(unread.slice(0, 40))}${unread.length > 40 ? " and more" : ""}` : ""}`,
    ...(s.tooBig.length ? [`- too big to read, skipped: ${all(s.tooBig)}`] : []),
    ...(s.skipped.length ? [`- left out on request: ${all(s.skipped)}`] : []),
    `- ${count(s, "duplicate")} duplicates dropped`,
    ...(s.hunts.includes("conflicts") && s.pass["conflicts"] && uncompared(s) ? [`- conflicts: ${uncompared(s)} subject(s) never compared`] : []),
    ...(s.badNames.length ? [`- names with line breaks or control characters, not read: ${all(s.badNames)}`] : []),
    ...(gone.length ? [`- gave up on ${gone.length}: ${gone.join(", ")}`] : []), "",
  ].join("\n");
}
