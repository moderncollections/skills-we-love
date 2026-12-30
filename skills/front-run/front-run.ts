#!/usr/bin/env bun
// front-run.ts: the ledger behind the front-run skill.
//
// Agents do the work; this file hands it out, checks what comes back and remembers it. Everything
// is written the moment it is recorded, because a usage window can close mid-sentence. State is in
// <repo>/.git/front-run/<run>/ (never committed). Fixes land one commit each on the branch
// front-run/<run>/fixes in a worktree of their own. Nothing here pushes, merges or touches your
// checkout. Commands: see USAGE. What each lane looks for: lanes.md.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const USAGE = `front-run.ts <command>   (run it inside the repo, or add --repo <path>)
  start [--from <ref>] [--lanes claims,ideas,...] [--only <path>]... [--skip <path>]... [--protect <path>]...
                                 open a run, or resume the open one
  pace --window "<name>,<used %>,<resets at>,<length in hours>"... [--race <name>] [--all] [--paid-overflow]
                                 GO with how many agents at once, or STOP
  next [--n 48] [--ended <wave>] hand out work; prints the args for the workflow
  work <U1>                      one agent's brief
  record <U1> < result.json      save results (the brief shows the shape)
  done <U1> --note "<what you covered>" [--unread <file>]...
  board                          where the run stands
  finish [--cut "<reason>"]      write report.md and clean up`;

const ROOT = import.meta.dir;
const SHARD_BYTES = 100_000, BIG_FILE = 400_000, LEASE_MIN = 60, MAX_TRIES = 3, MAX_PASSES = 4, MAX_AGENTS = 48;
export const HUNTS = ["claims", "conflicts", "ideas", "siblings", "toothless", "silent", "dead"] as const;
type Hunt = (typeof HUNTS)[number];
/** What each hunt may record. */
const RECORDS: Record<Hunt, string[]> = {
  claims: ["stale", "unproven"], conflicts: ["conflict"], ideas: ["idea"], siblings: ["sibling"], toothless: ["toothless"], silent: ["silent"], dead: ["dead"],
};
type Kind = "hunt" | "check" | "fix" | "build" | "review";
type Unit = { kind: Kind; hunt?: Hunt; pass?: number; items: string[]; source?: string; wave: number; state: "queued" | "out" | "done" | "failed"; at?: string; tries: number; note?: string; unread?: string[]; tree?: boolean };
type Evidence = { did: string; saw: string };
type Check = { unit: string; verdict: string; evidence: Evidence[] };
type Finding = {
  lane: string; at: string; quote?: string; text: string; why: string; about: string[]; stakes: 1 | 2 | 3; by: string; pass: number;
  state: "new" | "holds" | "real" | "unclear" | "duplicate" | "build" | "park" | "drop" | "owner" | "landed" | "built" | "kept" | "reverted" | "rejected";
  checks: Check[]; change?: string; of?: string; owner?: { question: string; pick: string }; commit?: string; branch?: string; summary?: string; review?: Evidence;
};
type Reading = { at: string; used: number; running: number };
type State = {
  version: 1; run: string; repo: string; base: string; startedAt: string; open: boolean; hunts: Hunt[]; only: string[]; protect: string[]; wave: number;
  n: Record<string, number>; queue: Record<string, { items: string[]; source?: string }[]>; pass: Record<string, number>; dry: string[];
  units: Record<string, Unit>; findings: Record<string, Finding>; skipped: string[]; tooBig: string[]; pace: Record<string, Reading[]>; usual: Record<string, number>; cut?: string;
};

class Refusal extends Error {}
const refuse = (why: string): never => { throw new Refusal(why); };
const now = () => new Date().toISOString();
const list = <T>(v: Record<string, T>) => Object.entries(v);
const id = (s: State, letter: string) => `${letter}${(s.n[letter] = (s.n[letter] ?? 0) + 1)}`;
const flat = (t: string) => t.replace(/\s+/g, " ").trim();

function git(cwd: string, ...args: string[]) {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
  return { ok: r.exitCode === 0, out: r.stdout.toString().trimEnd(), err: r.stderr.toString().trim() };
}
const must = (cwd: string, ...args: string[]) => { const r = git(cwd, ...args); return r.ok ? r.out : refuse(`git ${args.join(" ")}: ${r.err}`); };

// ---- state -------------------------------------------------------------------------------------

const homeOf = (repo: string) => join(resolve(repo, must(repo, "rev-parse", "--git-common-dir")), "front-run");
const runDir = (s: State) => join(homeOf(s.repo), s.run);
const treesDir = (s: State) => process.env.FRONT_RUN_WORKTREES ?? join(s.repo, ".claude/worktrees");
const treeOf = (s: State, name: string) => join(treesDir(s), `front-run-${s.run}-${name}`);
const fixBranch = (s: State) => `front-run/${s.run}/fixes`;

/** The main checkout, wherever in the repo (or in which worktree) an agent happens to stand. */
function repoRoot(path: string) {
  const r = git(path, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (!r.ok) refuse(`${path} is not in a git repo; run this inside it or pass --repo <path>`);
  return basename(r.out) === ".git" ? dirname(r.out) : must(path, "rev-parse", "--show-toplevel");
}

function load(repo: string): State | null {
  const at = join(homeOf(repo), "current");
  if (!existsSync(at)) return null;
  return JSON.parse(readFileSync(join(homeOf(repo), readFileSync(at, "utf8").trim(), "state.json"), "utf8"));
}

function save(s: State) {
  const path = join(runDir(s), "state.json");
  mkdirSync(runDir(s), { recursive: true });
  writeFileSync(`${path}.${process.pid}`, JSON.stringify(s), { mode: 0o600 });
  renameSync(`${path}.${process.pid}`, path);
  writeFileSync(join(homeOf(s.repo), "current"), s.run);
}

/** Dozens of agents record at once, and landing a fix runs git, so waiters are patient. */
function locked<T>(repo: string, work: () => T): T {
  const lock = join(homeOf(repo), "lock");
  mkdirSync(homeOf(repo), { recursive: true });
  for (let tries = 0; ; tries++) {
    try { mkdirSync(lock); break; } catch (e: any) {
      if (e?.code !== "EEXIST") refuse(`can't write in ${homeOf(repo)} (${e?.code})`);
      const held = statSync(lock, { throwIfNoEntry: false });
      if (held && Date.now() - held.mtimeMs > 180_000) { rmSync(lock, { recursive: true, force: true }); continue; }
      if (tries > Number(process.env.FRONT_RUN_LOCK_TRIES ?? 2400)) refuse("the ledger is busy; run the same command again");
      Bun.sleepSync(50);
    }
  }
  try { return work(); } finally { rmSync(lock, { recursive: true, force: true }); }
}

// ---- what there is to read ---------------------------------------------------------------------

const NOT_TEXT = /\.(png|jpe?g|gif|webp|avif|ico|icns|svg|pdf|zip|gz|tgz|bz2|xz|7z|jar|wasm|so|dylib|dll|exe|bin|woff2?|ttf|otf|eot|mp[34]|mov|webm|wav|ogg|psd|sqlite|db|parquet|pyc|map|snap|min\.(js|css))$/i;
const GENERATED = /(^|\/)(node_modules|vendor|third_party|dist|build|\.next|\.venv|__snapshots__)\/|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|uv\.lock|poetry\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/;
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|kts|swift|c|cc|cpp|h|hpp|cs|php|scala|ex|exs|erl|clj|lua|dart|vue|svelte|sh|bash|zsh|sql|tf)$/i;
const TEST = /(^|\/)(tests?|__tests__|spec|e2e)\/|[._-](test|spec)\.[a-z]+$|(^|\/)test_[^/]+$/i;
export const under = (file: string, paths: string[]) => paths.some((p) => { const q = p.replace(/^\.\//, "").replace(/\/+$/, ""); return file === q || file.startsWith(`${q}/`); });

/** Files packed into shards of about one sitting, busiest shard first. */
export function shard(files: { path: string; size: number; churn: number }[], pass: number): string[][] {
  // Later passes pack by activity instead of folder, so files meet different neighbours.
  const order = [...files].sort((a, b) => (pass % 2 ? a.path.localeCompare(b.path) : b.churn - a.churn || a.path.localeCompare(b.path)));
  const out: { paths: string[]; size: number; churn: number }[] = [];
  for (const f of order) {
    const last = out.at(-1);
    if (last && last.size + f.size <= SHARD_BYTES) { last.paths.push(f.path); last.size += f.size; last.churn += f.churn; }
    else out.push({ paths: [f.path], size: f.size, churn: f.churn });
  }
  return out.sort((a, b) => b.churn - a.churn).map((x) => x.paths);
}

const batches = <T>(all: T[], n: number) => Array.from({ length: Math.ceil(all.length / n) }, (_, i) => all.slice(i * n, i * n + n));

function readable(s: State) {
  const tree = treeOf(s, "fixes");
  const churn = new Map<string, number>();
  for (const f of must(s.repo, "log", s.base, "--since=6 months ago", "--name-only", "--format=").split("\n")) if (f) churn.set(f, (churn.get(f) ?? 0) + 1);
  s.tooBig = [];
  return must(tree, "ls-files", "-z").split("\0").filter((p) => p && !NOT_TEXT.test(p) && !GENERATED.test(p) && !under(p, s.skipped) && (!s.only.length || under(p, s.only))).flatMap((path) => {
    const st = statSync(join(tree, path), { throwIfNoEntry: false });
    if (!st?.isFile() || !st.size) return [];
    if (st.size > BIG_FILE) { s.tooBig.push(path); return []; }
    return [{ path, size: st.size, churn: churn.get(path) ?? 0 }];
  });
}

/** One pass of a hunt over everything it reads. */
function plan(s: State, hunt: Hunt, pass: number, files: ReturnType<typeof readable>): { items: string[]; source?: string }[] {
  const shards = (test: (p: string) => boolean) => shard(files.filter((f) => test(f.path)), pass).map((items) => ({ items }));
  switch (hunt) {
    case "claims": return shards(() => true);
    case "ideas": return [...(pass === 1 ? ["branches", "issues", "history"].map((source) => ({ items: [], source })) : []), ...shards(() => true)];
    case "toothless": return shards((p) => TEST.test(p) && CODE.test(p));
    case "silent": case "dead": return shards((p) => CODE.test(p) && !TEST.test(p));
    case "siblings": {
      const log = must(s.repo, "log", s.base, "--no-merges", "-i", "-E", "--grep=(^|[^a-z])(fix|bug|regress|hotfix|revert)", "--format=%h", "-n", String(400 * pass));
      return batches(log.split("\n").filter(Boolean).slice(400 * (pass - 1)), 4).map((items) => ({ items, source: "commits" }));
    }
    case "conflicts": {
      const seen = new Set(list(s.units).filter(([, u]) => u.hunt === "conflicts").flatMap(([, u]) => u.items));
      const about = [...new Set(list(s.findings).flatMap(([, f]) => f.about))].filter((a) => !seen.has(a)).sort();
      return batches(about, 10).map((items) => ({ items, source: "subjects" }));
    }
  }
}

// ---- pace --------------------------------------------------------------------------------------

export type Window = { name: string; used: number; resetsAt: string; hours: number };
/**
 * How hard to run. A window about to reset is raced to 97%. Any other window keeps room for what
 * its owner normally uses before it resets, so only allowance that would be lost is spent.
 */
export function pace(windows: Window[], opts: { at: string; race?: string; all?: boolean; paid?: boolean; usual?: Record<string, number>; readings?: Reading[] }) {
  const cap = opts.paid ? 90 : 97; // agents already running overshoot, and past 100 costs money when overflow is on
  const left = (w: Window) => Math.max(0, (Date.parse(w.resetsAt) - Date.parse(opts.at)) / 3_600_000);
  const race = opts.race ? windows.find((w) => w.name === opts.race) ?? refuse(`no window named ${opts.race}`) : [...windows].sort((a, b) => left(a) - left(b))[0]!;
  const rows = windows.map((w) => {
    const closing = w === race && (opts.all || left(w) <= Math.max(1.5, w.hours * 0.15));
    const usual = opts.usual?.[w.name] ?? w.used / Math.max(1, w.hours - left(w));
    const target = closing ? cap : Math.max(0, cap - usual * left(w));
    return { w, closing, target, room: target - w.used, left: left(w) };
  });
  const tight = rows.reduce((a, b) => (b.room < a.room ? b : a));
  const mine = rows.find((r) => r.w === race)!;
  const lines = rows.map((r) => `${r.w.name}: ${r.w.used}% used, resets in ${r.left.toFixed(1)}h, may go to ${Math.round(r.target)}%${r.closing ? " (racing it)" : " (the rest is your usual use until it resets)"}`);
  if (tight.room < 1) return { go: false, agents: 0, text: [...lines, `STOP: ${tight.w.name} has nothing spare.`].join("\n") };
  // What one agent costs, from readings far enough apart to mean something.
  const r = opts.readings ?? [];
  const last = r.at(-1), first = last && r.find((x) => last.used - x.used >= 1 && last.used - x.used < 100 && Date.parse(last.at) - Date.parse(x.at) >= 5 * 60_000 && x.running > 0);
  const each = first && last ? (last.used - first.used) / ((Date.parse(last.at) - Date.parse(first.at)) / 3_600_000) / first.running : 0;
  const wanted = each ? Math.ceil(tight.room / Math.max(0.1, mine.left) / each) : 16;
  const agents = Math.min(MAX_AGENTS, Math.max(4, wanted));
  const short = each && wanted > MAX_AGENTS ? ` Even ${MAX_AGENTS} agents leave about ${Math.round(tight.room - MAX_AGENTS * each * mine.left)}% unused.` : "";
  return { go: true, agents, text: [...lines, `GO: ${agents} agents at once (${Math.ceil(agents / 16)} workflow(s) of up to 16).${each ? "" : " First reading; read again in 10 minutes to set the speed."}${short}`].join("\n") };
}

// ---- handing out work --------------------------------------------------------------------------

const live = (s: State) => list(s.units).filter(([, u]) => u.state === "out" || u.state === "queued");
const busy = (s: State) => new Set(live(s).filter(([, u]) => u.kind !== "hunt").flatMap(([, u]) => u.items));
const fileOf = (f: Finding) => f.at.replace(/:\d+(-\d+)?$/, "");
const needsSecond = (f: Finding) => f.stakes === 3 && f.checks.length === 1 && f.state !== "duplicate";
const needsCheck = (f: Finding) => f.state === "new" || needsSecond(f);

function add(s: State, u: Omit<Unit, "wave" | "state" | "tries">) {
  const k = id(s, "U");
  s.units[k] = { ...u, wave: s.wave, state: "queued", tries: 0 };
  return k;
}

function group(items: [string, Finding][], key: (f: Finding) => string, size: number) {
  const by = new Map<string, string[]>();
  for (const [k, f] of items) by.set(key(f), [...(by.get(key(f)) ?? []), k]);
  return [...by.values()].flatMap((ks) => batches(ks, size));
}

/** Work nearest to finished goes first, so whatever moment the window closes, most of it counts. */
function fill(s: State, n: number) {
  const room = () => n - list(s.units).filter(([, u]) => u.state === "queued").length;
  const free = () => { const b = busy(s); return list(s.findings).filter(([k]) => !b.has(k)).sort(([, a], [, b]) => b.stakes - a.stakes); };
  const push = (kind: Kind, groups: string[][], tree = false) => { for (const items of groups) { if (room() <= 0) return; add(s, { kind, items, ...(tree ? { tree } : {}) }); } };
  push("review", group(free().filter(([, f]) => f.state === "landed" || f.state === "built"), (f) => f.state, 3), true);
  const held = new Set(live(s).filter(([, u]) => u.kind === "fix").flatMap(([, u]) => u.items.map((k) => fileOf(s.findings[k]!))));
  push("fix", group(free().filter(([, f]) => f.state === "real" && !needsSecond(f) && !held.has(fileOf(f))), fileOf, 4), true);
  // By file, not lane: two lanes often meet the same bug, and one checker can tell.
  for (const tree of [true, false]) push("check", group(free().filter(([, f]) => needsCheck(f) && (f.lane === "toothless") === tree), (f) => `${fileOf(f)} ${f.checks.length}`, 4), tree);
  push("build", free().filter(([, f]) => f.state === "build").map(([k]) => [k]), true);
  // One shard from each hunt in turn, so an early stop still leaves every lane touched.
  let files: ReturnType<typeof readable> | undefined;
  for (let moved = true; moved && room() > 0;) {
    moved = false;
    for (const h of s.hunts) {
      if (room() <= 0) break;
      if (!s.queue[h]?.length && !s.dry.includes(h)) nextPass(s, h, () => (files ??= readable(s)));
      const job = s.queue[h]?.shift();
      if (!job) continue;
      add(s, { kind: "hunt", hunt: h, pass: s.pass[h]!, ...job, ...(h === "toothless" ? { tree: true } : {}) });
      moved = true;
    }
  }
}

/** Start a hunt's next pass once the last is in, unless it stopped paying. */
function nextPass(s: State, h: Hunt, files: () => ReturnType<typeof readable>) {
  const done = s.pass[h] ?? 0;
  if (live(s).some(([, u]) => u.kind === "hunt" && u.hunt === h)) return;
  if (h === "conflicts" && s.hunts.includes("claims") && (s.pass["claims"] ?? 0) < 2 && (!s.pass["claims"] || s.queue["claims"]?.length || live(s).some(([, u]) => u.hunt === "claims"))) return;
  if (done) {
    const units = list(s.units).filter(([, u]) => u.hunt === h && u.pass === done).length;
    const found = list(s.findings).filter(([, f]) => f.pass === done && RECORDS[h].includes(f.lane)).length;
    if (done >= MAX_PASSES || (h !== "conflicts" && h !== "siblings" && found < units / 5)) { s.dry.push(h); return; }
  }
  s.pass[h] = done + 1;
  s.queue[h] = plan(s, h, done + 1, files());
  if (!s.queue[h]!.length) s.dry.push(h);
}

function makeTree(s: State, k: string) {
  const u = s.units[k]!, path = treeOf(s, k);
  if (existsSync(path)) return path;
  if (u.kind === "build") {
    const branch = `front-run/${s.run}/${u.items[0]}`;
    must(s.repo, "worktree", "add", "-q", "--no-track", "-B", branch, path, s.base);
  } else must(s.repo, "worktree", "add", "-q", "--detach", path, fixBranch(s));
  return path;
}
const dropTree = (s: State, k: string) => { if (existsSync(treeOf(s, k))) git(s.repo, "worktree", "remove", "--force", treeOf(s, k)); };

// ---- briefs ------------------------------------------------------------------------------------

/** The text under "## lane" / "### part" in lanes.md. */
export function lane(name: string, part: string): string {
  const all = readFileSync(join(ROOT, "lanes.md"), "utf8");
  const sect = all.split(/^## /m).find((x) => x.startsWith(`${name}\n`)) ?? refuse(`lanes.md has no "## ${name}"`);
  const sub = sect.split(/^### /m).find((x) => x.startsWith(`${part}\n`)) ?? refuse(`lanes.md § ${name} has no "### ${part}"`);
  return sub.slice(part.length).trim();
}

const show = (s: State, k: string) => {
  const f = s.findings[k]!;
  return [`${k} [${f.lane}, stakes ${f.stakes}] ${f.at}`, ...(f.quote ? [`  says: ${f.quote}`] : []), `  finding: ${f.text}`, `  why it matters: ${f.why}`,
    ...(f.about.length ? [`  about: ${f.about.join(", ")}`] : [])].join("\n");
};
const proof = (c: { verdict?: string; evidence: Evidence[] }) => c.evidence.map((e) => `  ${c.verdict ? `${c.verdict}: ` : ""}${e.did} -> ${e.saw}`).join("\n");

const SHAPES: Record<Kind, string> = {
  hunt: `{"findings":[{"lane":"<LANES>","at":"path/to/file:12","quote":"<text copied from that file>","text":"<the finding, one sentence>","why":"<what goes wrong if nobody looks>","about":["<subject, like api:rate-limit>"],"stakes":2}]}`,
  check: `{"verdicts":[{"id":"F1","verdict":"<VERDICTS>","evidence":[{"did":"<the command, page or file:line>","saw":"<what it showed>"}],"change":"<for real: what should change>","of":"<for duplicate: F2>","owner":{"question":"<only if a person must decide>","pick":"<your recommendation>"}}]}`,
  fix: `{"fixes":[{"id":"F1","commit":"<sha>","summary":"<what changed>"},{"id":"F2","cannot":"<why not>"}]}`,
  build: `{"fixes":[{"id":"F1","commit":"<sha>","summary":"<what it does and how to try it>"}]}   or   {"fixes":[{"id":"F1","cannot":"<why not>"}]}`,
  review: `{"reviews":[{"id":"F1","keep":true,"did":"<what you ran or opened>","saw":"<what it showed>"}]}`,
};

function brief(s: State, k: string): string {
  const u = s.units[k]!, me = `bun ${join(ROOT, "front-run.ts")}`, repo = `--repo '${s.repo}'`;
  const tree = u.tree ? makeTree(s, k) : treeOf(s, "fixes");
  const lanes = [...new Set(u.kind === "hunt" ? RECORDS[u.hunt!] : u.items.map((i) => s.findings[i]!.lane))];
  const idea = lanes.includes("idea");
  const job: string[] = [];
  if (u.kind === "hunt") {
    for (const l of lanes) job.push(`${l}: ${lane(l, "hunt")}`);
    job.push(u.source === "commits" ? `Start from these past fixes (git show <sha>): ${u.items.join(", ")}`
      : u.source === "subjects" ? `Subjects to compare across the whole repo:\n  ${u.items.join("\n  ")}`
      : u.source ? lane("idea", u.source) : `Read every one of these files in full, not a search over them:\n  ${u.items.join("\n  ")}`);
    const known = list(s.findings).filter(([, f]) => lanes.includes(f.lane) && (u.source === "subjects" || u.items.includes(fileOf(f))));
    if (known.length) job.push(`Already recorded, look past them:\n${known.slice(0, 80).map(([i, f]) => `  ${i} ${f.at}: ${f.text}`).join("\n")}`);
    const names = [...new Set(list(s.findings).flatMap(([, f]) => f.about))].sort();
    if (names.length) job.push(`Subject names in use; reuse one where it fits: ${names.slice(0, 150).join(", ")}`);
  } else {
    const part = u.kind === "check" ? "check" : u.kind === "review" ? "review" : "fix";
    for (const l of lanes) job.push(`${l}: ${lane(part === "review" ? "all" : l, part)}`);
    for (const i of u.items) {
      const f = s.findings[i]!;
      job.push([show(s, i),
        // A second checker is told there was a first, not what it said, so the two stay independent.
        ...(u.kind === "check" ? (f.checks.length ? ["  Someone else has checked this too. Their answer is withheld on purpose."] : [])
          : f.checks.map(proof)),
        ...(f.change ? [`  should change: ${f.change}`] : []),
        ...(u.kind === "review" ? [`  what was done: ${f.summary}`, `  see it: git show ${f.commit}`] : [])].join("\n"));
    }
  }
  if (u.kind === "check") {
    const files = new Set(u.items.map((i) => fileOf(s.findings[i]!)));
    const near = list(s.findings).filter(([i, f]) => !u.items.includes(i) && f.state !== "duplicate" && files.has(fileOf(f)));
    if (near.length) job.push(`Also recorded in the same place. If one of yours is the same problem, or its fix would be the same change, the verdict is duplicate:\n${near.slice(0, 40).map(([i, f]) => `  ${i} [${f.lane}] ${f.at}: ${f.text}`).join("\n")}`);
  }
  const writes = u.kind === "fix" || u.kind === "build";
  const waiting = list(s.findings).filter(([, f]) => f.state === "owner");
  if (writes && waiting.length) job.push(`Waiting for the owner's answer; don't settle any of these on the way past:\n${waiting.slice(0, 40).map(([i, f]) => `  ${i} ${f.at}: ${f.owner!.question}`).join("\n")}`);
  const shape = SHAPES[u.kind].replace("<LANES>", lanes.join("|")).replace("<VERDICTS>", !idea ? "real|holds|unclear|duplicate" : lanes.length === 1 ? "build|park|drop|duplicate" : "real|holds|unclear|duplicate, or for an idea build|park|drop|duplicate");
  return [
    `You have job ${k} (${u.kind}${u.hunt ? `, ${u.hunt}` : ""}) in a front-run: a clean-up of ${s.repo}. Today is ${now().slice(0, 10)}.`,
    `Work in ${tree}. ${writes ? "Edit and commit there and nowhere else." : u.tree ? "It is yours alone: edit it freely to test things, but nothing in it is kept." : "It is shared: read and run things, change no file."}`,
    lane("all", "rules"),
    ...(s.protect.length ? [`Never change: ${s.protect.join(", ")}`] : []),
    ...job,
    `Record as you go, not at the end; the usage window can close at any moment:`,
    `${me} record ${k} ${repo} <<'JSON'\n${shape}\nJSON`,
    `When finished: ${me} done ${k} ${repo} --note "<what you covered>"${u.kind === "hunt" && !u.source ? ` and --unread <file> for each file you did not read in full` : ""}`,
    "If a command answers REFUSED, fix what it names and run it again. Your final message is one line; the ledger is the report.",
  ].join("\n\n");
}

// ---- taking results ----------------------------------------------------------------------------

const str = (v: unknown, what: string, min = 3): string => (typeof v === "string" && v.trim().length >= min ? v.trim() : refuse(`${what} is missing or too short`));
const evidence = (v: any, what: string): Evidence => ({ did: str(v?.did, `${what}: did`, 4), saw: str(v?.saw, `${what}: saw`, 4) });
const rowsOf = (data: any, key: string): any[] => (Array.isArray(data?.[key]) && data[key].length ? data[key] : refuse(`the JSON needs a non-empty "${key}" list`));

const bag = (t: string) => new Set(t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3));
export function alike(a: string, b: string) {
  const x = bag(a), y = bag(b), small = Math.min(x.size, y.size);
  return small ? [...x].filter((w) => y.has(w)).length / small : 0;
}

function inFile(s: State, path: string, quote: string) {
  if (isAbsolute(path) || path.split("/").includes("..")) refuse(`${path}: use a path inside the repo`);
  const text = git(s.repo, "show", `${fixBranch(s)}:${path}`);
  const base = text.ok ? text : git(s.repo, "show", `${s.base}:${path}`);
  if (!base.ok) refuse(`${path} is not a file in this repo`);
  if (!flat(base.out).includes(flat(quote))) refuse(`${path} does not contain that quote. Copy the text exactly.`);
}

const take: Record<Kind, (s: State, k: string, u: Unit, data: any) => string> = {
  hunt(s, k, u, data) {
    const out: string[] = [];
    for (const r of rowsOf(data, "findings")) {
      const at = str(r.at, "at"), text = str(r.text, "text", 10);
      if (!RECORDS[u.hunt!].includes(r.lane)) refuse(`lane is one of ${RECORDS[u.hunt!].join(", ")} in this job, got "${r.lane}"`);
      if (![1, 2, 3].includes(r.stakes)) refuse("stakes is 1, 2 or 3");
      const outside = /^(branch|issue|commit|pr):/.test(at);
      const quote = outside ? undefined : str(r.quote, `${at}: quote`);
      const file = at.replace(/:\d+(-\d+)?$/, "");
      if (!outside) inFile(s, file, quote!);
      const twin = list(s.findings).find(([, f]) => f.lane === r.lane && fileOf(f) === file && ((quote && f.quote && flat(f.quote) === flat(quote)) || alike(f.text, text) >= 0.75));
      if (twin) { out.push(`${twin[0]} already covers "${text}"`); continue; }
      const about = (Array.isArray(r.about) ? r.about : []).map((a: unknown) => String(a).toLowerCase().trim()).filter(Boolean);
      if (u.hunt === "claims" && !about.length) refuse(`${at}: a claim needs at least one subject in "about"`);
      const f = id(s, "F");
      s.findings[f] = { lane: r.lane, at, ...(quote ? { quote } : {}), text, why: str(r.why, `${at}: why`), about, stakes: r.stakes, by: k, pass: u.pass!, state: "new", checks: [] };
      out.push(`${f} saved`);
    }
    return out.join("\n");
  },

  check(s, k, u, data) {
    const out: string[] = [];
    for (const r of rowsOf(data, "verdicts")) {
      const f = mine(s, u, r.id);
      if (f.checks.some((c) => c.unit === k)) refuse(`${r.id} already has your verdict`);
      const allowed = f.lane === "idea" ? ["build", "park", "drop", "duplicate"] : ["real", "holds", "unclear", "duplicate"];
      if (!allowed.includes(r.verdict)) refuse(`${r.id}: verdict is one of ${allowed.join(", ")}`);
      const ev = (Array.isArray(r.evidence) ? r.evidence : []).map((e: any) => evidence(e, r.id));
      if (!ev.length) refuse(`${r.id}: a verdict needs evidence: what you did and what you saw`);
      if (r.verdict === "duplicate" && (!s.findings[r.of] || r.of === r.id || s.findings[r.of]!.state === "duplicate")) refuse(`${r.id}: "of" names the finding it repeats`);
      const change = r.verdict === "real" || r.verdict === "build" ? str(r.change, `${r.id}: change`) : undefined;
      const owner = r.owner ? { question: str(r.owner.question, `${r.id}: owner.question`), pick: str(r.owner.pick, `${r.id}: owner.pick`, 1) } : undefined;
      const before = f.checks[0];
      f.checks.push({ unit: k, verdict: r.verdict, evidence: ev });
      f.state = r.verdict;
      if (change) f.change ??= change;
      if (owner) f.owner ??= owner;
      if (r.verdict === "duplicate") { f.of = r.of; const kept = s.findings[r.of]!; if (f.stakes > kept.stakes) kept.stakes = f.stakes; }
      if (before && before.verdict !== r.verdict) f.state = "unclear";
      else if (f.owner && ["real", "build", "unclear"].includes(f.state)) f.state = "owner";
      out.push(`${r.id}: ${f.state}${needsSecond(f) ? ", a second opinion will follow" : before && before.verdict !== r.verdict ? " (the two checks disagree)" : ""}`);
    }
    return out.join("\n");
  },

  fix: (s, k, u, data) => land(s, k, u, data, false),
  build: (s, k, u, data) => land(s, k, u, data, true),

  review(s, _k, u, data) {
    const out: string[] = [];
    for (const r of rowsOf(data, "reviews")) {
      const f = mine(s, u, r.id);
      if (f.state !== "landed" && f.state !== "built") refuse(`${r.id} is already ${f.state}`);
      if (typeof r.keep !== "boolean") refuse(`${r.id}: keep is true or false`);
      const review = evidence(r, r.id);
      if (r.keep) f.state = "kept";
      else if (f.state === "built") f.state = "rejected";
      else {
        const tree = treeOf(s, "fixes"), back = git(tree, "revert", "--no-edit", f.commit!);
        if (back.ok) f.state = "reverted";
        else {
          git(tree, "revert", "--abort");
          f.state = "owner";
          f.owner = { question: `A reviewer rejected ${f.commit} but later fixes build on it, so it could not be taken out. Keep it?`, pick: `No: ${review.saw}` };
        }
      }
      f.review = review;
      out.push(`${r.id}: ${f.state}`);
    }
    return out.join("\n");
  },
};

const mine = (s: State, u: Unit, k: string) => (u.items.includes(k) ? s.findings[k]! : refuse(`${k} is not in this job (${u.items.join(", ")})`));

/** A fix is one commit in the agent's own worktree, copied onto the run's branch. */
function land(s: State, k: string, u: Unit, data: any, own: boolean) {
  const out: string[] = [], tree = treeOf(s, k), main = treeOf(s, "fixes");
  for (const r of rowsOf(data, "fixes")) {
    const f = mine(s, u, r.id);
    if (f.state !== (own ? "build" : "real")) refuse(`${r.id} is already ${f.state}`);
    if ("cannot" in r) {
      f.state = own ? "park" : "owner";
      f.summary = str(r.cannot, `${r.id}: cannot`);
      if (!own) f.owner = { question: `This is wrong but could not be fixed here: ${f.summary}`, pick: f.change ?? "leave it" };
      out.push(`${r.id}: ${f.state}`);
      continue;
    }
    const summary = str(r.summary, `${r.id}: summary`);
    const sha = must(tree, "rev-parse", "--verify", `${str(r.commit, `${r.id}: commit`, 7)}^{commit}`);
    if (list(s.findings).some(([i, x]) => i !== r.id && x.summary?.endsWith(`(${sha.slice(0, 9)})`))) refuse(`${sha.slice(0, 9)} already landed for another finding; one commit per finding`);
    // A build may take several commits, so all of them are looked at, not only the last.
    const touched = must(tree, "diff", "--name-only", ...(own ? [s.base, sha] : [`${sha}^`, sha])).split("\n").filter(Boolean);
    if (!touched.length) refuse(`${sha.slice(0, 9)} changes nothing`);
    const barred = touched.filter((p) => under(p, s.protect));
    if (barred.length) refuse(`protected: ${barred.join(", ")}. Leave those out, or record "cannot".`);
    if (own) { f.branch = `front-run/${s.run}/${r.id}`; f.commit = sha.slice(0, 9); f.state = "built"; f.summary = summary; }
    else {
      const pick = git(main, "cherry-pick", sha);
      if (!pick.ok) {
        git(main, "cherry-pick", "--abort");
        refuse(`${r.id} does not apply on top of the fixes that landed meanwhile. In your worktree run \`git rebase --onto ${fixBranch(s)} ${sha.slice(0, 9)}^\`, settle it, check it again, and record the new commit.`);
      }
      f.commit = must(main, "rev-parse", "--short=9", "HEAD");
      f.state = "landed";
      f.summary = `${summary} (${sha.slice(0, 9)})`;
    }
    out.push(`${r.id}: ${f.state} as ${f.commit}`);
  }
  return out.join("\n");
}

// ---- commands ----------------------------------------------------------------------------------

type Flags = { _: string[]; [k: string]: string[] };
function parse(argv: string[]): Flags {
  const f: Flags = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) { f._.push(a); continue; }
    const next = argv[i + 1];
    (f[a.slice(2)] ??= []).push(next === undefined || next.startsWith("--") ? "" : argv[++i]!);
  }
  return f;
}
const one = (f: Flags, k: string) => f[k]?.at(-1);
const many = (f: Flags, k: string) => (f[k] ?? []).filter(Boolean);
const unit = (s: State, f: Flags) => { const k = f._[0] ?? refuse("which job? e.g. U1"); return [k, s.units[k] ?? refuse(`no job ${k}`)] as const; };

const count = (s: State, ...states: string[]) => list(s.findings).filter(([, f]) => states.includes(f.state)).length;

function board(s: State) {
  const out = live(s).filter(([, u]) => u.state === "out");
  const waves = [...new Set(out.map(([, u]) => u.wave))];
  const failed = list(s.units).filter(([, u]) => u.state === "failed").map(([k]) => k);
  return [
    `${s.run} on ${s.repo} at ${s.base.slice(0, 9)}, ${s.open ? "open" : "closed"}`,
    `findings: ${list(s.findings).length} (${count(s, "new")} unchecked, ${count(s, "holds")} hold up, ${count(s, "real")} to fix, ${count(s, "landed", "built")} waiting for review, ${count(s, "kept")} fixed and reviewed, ${count(s, "owner")} for the owner, ${count(s, "unclear")} unsettled)`,
    ...s.hunts.map((h) => {
      const units = list(s.units).filter(([, u]) => u.hunt === h && u.pass === s.pass[h]);
      return `${h}: ${!s.pass[h] ? (h === "conflicts" ? "waits for the first claims pass" : "not started") : `pass ${s.pass[h]}, ${units.filter(([, u]) => u.state === "done").length} of ${units.length + (s.queue[h]?.length ?? 0)} read`}${s.dry.includes(h) ? ", nothing left to find" : ""}`;
    }),
    `out now: ${out.length}${waves.length ? ` (wave ${waves.join(", ")})` : ""}`,
    ...(failed.length ? [`gave up after ${MAX_TRIES} tries: ${failed.join(", ")}`] : []),
  ].join("\n");
}

const CLAIMS = new Set(["stale", "unproven"]);

export function report(s: State): string {
  const of = (...states: string[]) => list(s.findings).filter(([, f]) => states.includes(f.state)).sort(([, a], [, b]) => b.stakes - a.stakes);
  const sect = (title: string, rows: string[]) => (rows.length ? [`## ${title} (${rows.length})`, "", ...rows, ""] : []);
  const seen = (f: Finding) => f.checks.flatMap((c) => c.evidence).slice(0, 2).map((e) => `${e.did}: ${e.saw}`).join("; ");
  const line = (k: string, f: Finding, more: string) => `- ${k} \`${f.at}\` ${f.text} ${more}`.trimEnd();
  const short = (h: Hunt) => (s.queue[h]?.length ?? 0) + list(s.units).filter(([, u]) => u.hunt === h && u.pass === s.pass[h] && u.state !== "done").length;
  const read = new Set(list(s.units).filter(([, u]) => u.state === "done" && u.kind === "hunt" && !u.source).flatMap(([, u]) => u.items.filter((i) => !u.unread?.includes(i))));
  const unread = [...new Set([...list(s.units).filter(([, u]) => u.kind === "hunt" && !u.source).flatMap(([, u]) => u.items), ...s.hunts.filter((h) => h !== "conflicts" && h !== "siblings").flatMap((h) => s.queue[h] ?? []).flatMap((j) => j.items)])].filter((p) => !read.has(p));
  return [
    `# Front-run ${s.run}`, "", `Base ${s.base.slice(0, 9)}. Fixes are on \`${fixBranch(s)}\`, one commit each, not pushed.${s.cut ? ` Stopped early: ${s.cut}.` : ""}`, "",
    ...sect("Needs you", of("owner").map(([k, f]) => line(k, f, `**${f.owner!.question}** I'd pick: ${f.owner!.pick}`))),
    ...sect("Fixed and reviewed", of("kept").filter(([, f]) => !f.branch).map(([k, f]) => line(k, f, `Fixed in ${f.commit}: ${f.summary}`))),
    ...sect("Ideas built, each on its own branch", of("kept").filter(([, f]) => f.branch).map(([k, f]) => line(k, f, `\`${f.branch}\`: ${f.summary}`))),
    ...sect("Fixed or built, but nobody reviewed it", of("landed", "built").map(([k, f]) => line(k, f, `${f.branch ?? f.commit}: ${f.summary}`))),
    ...sect("Wrong and not fixed yet", of("real", "build").map(([k, f]) => line(k, f, `Should change: ${f.change}`))),
    ...sect("Could not be settled", of("unclear").map(([k, f]) => line(k, f, `Saw: ${seen(f)}`))),
    ...sect("Checked again and still true", of("holds").filter(([, f]) => CLAIMS.has(f.lane)).map(([k, f]) => `- ${k} \`${f.at}\` "${flat(f.quote ?? f.text)}" (${seen(f)})`)),
    ...sect("Looked wrong, turned out fine", of("holds").filter(([, f]) => !CLAIMS.has(f.lane)).map(([k, f]) => line(k, f, `(${seen(f)})`))),
    ...sect("Ideas worth keeping for later", of("park").map(([k, f]) => line(k, f, `(${f.summary ?? seen(f)})`))),
    ...sect("Ideas to drop", of("drop").map(([k, f]) => line(k, f, `(${seen(f)})`))),
    ...sect("Fixes and builds a reviewer turned down", of("reverted", "rejected").map(([k, f]) => line(k, f, `(${f.review!.saw})`))),
    ...sect("Recorded, never checked", of("new").map(([k, f]) => line(k, f, ""))),
    "## What was covered", "",
    ...s.hunts.map((h) => `- ${h}: ${s.pass[h] ? `${s.pass[h]} pass(es)${short(h) ? `, the last one ${short(h)} job(s) short` : ""}` : "not reached"}`),
    `- ${read.size} files read in full by at least one agent${unread.length ? `, ${unread.length} not: ${unread.slice(0, 40).join(", ")}${unread.length > 40 ? " and more" : ""}` : ""}`,
    ...(s.tooBig.length ? [`- too big to read, skipped: ${s.tooBig.join(", ")}`] : []),
    ...(s.skipped.length ? [`- left out on request: ${s.skipped.join(", ")}`] : []),
    `- ${count(s, "duplicate")} duplicates dropped, ${list(s.units).filter(([, u]) => u.state === "failed").length} jobs given up`, "",
  ].join("\n");
}

const commands: Record<string, (s: State, f: Flags, input: string) => string> = {
  pace(s, f) {
    const windows = many(f, "window").map((w): Window => {
      const [name, used, resetsAt, hours] = w.split(",").map((x) => x.trim());
      if (!name || !(Number(used) >= 0) || !Number.isFinite(Date.parse(resetsAt ?? "")) || !(Number(hours) > 0)) refuse(`--window is "name,used %,resets at,length in hours", got "${w}"`);
      return { name: name!, used: Number(used), resetsAt: resetsAt!, hours: Number(hours) };
    });
    if (!windows.length) refuse("--window is required");
    const at = now(), running = live(s).filter(([, u]) => u.state === "out").length;
    for (const w of windows) {
      const passed = w.hours - (Date.parse(w.resetsAt) - Date.parse(at)) / 3_600_000;
      s.usual[w.name] ??= w.used / Math.max(1, passed); // before this run spent anything
      const past = s.pace[w.name] ??= [];
      if (past.length && past.at(-1)!.used > w.used) past.length = 0; // it reset
      past.push({ at, used: w.used, running });
    }
    const race = one(f, "race") ?? [...windows].sort((a, b) => a.resetsAt.localeCompare(b.resetsAt))[0]!.name;
    return pace(windows, { at, race, all: "all" in f, paid: "paid-overflow" in f, usual: s.usual, readings: s.pace[race] ?? [] }).text;
  },

  next(s, f) {
    const n = Number(one(f, "n") ?? 48);
    if (!(n >= 1 && n <= 900)) refuse("--n is 1 to 900");
    const ended = many(f, "ended").map(Number);
    for (const [k, u] of list(s.units)) {
      if (u.state !== "out" || !(ended.includes(u.wave) || Date.now() - Date.parse(u.at!) > LEASE_MIN * 60_000)) continue;
      dropTree(s, k);
      const open = unfinished(s, k, u);
      if (u.kind !== "hunt" && !open.length) u.state = "done";
      else { u.items = u.kind === "hunt" ? u.items : open; u.state = u.tries >= MAX_TRIES ? "failed" : "queued"; }
    }
    s.wave++;
    fill(s, n);
    const out = list(s.units).filter(([, u]) => u.state === "queued").slice(0, n);
    if (!out.length) {
      const still = live(s).filter(([, u]) => u.state === "out");
      return still.length ? `Nothing new until these come back: ${still.map(([k]) => k).join(", ")}` : "DRY: every lane is finished and every finding is settled. Run finish.";
    }
    for (const [, u] of out) Object.assign(u, { state: "out", at: now(), wave: s.wave, tries: u.tries + 1 });
    const jobs = (["review", "fix", "check", "build", "hunt"] as const).flatMap((kind) => { const ks = out.filter(([, u]) => u.kind === kind).map(([k]) => k); return ks.length ? [[kind, ks.join(" ")]] : []; });
    return `wave ${s.wave}: ${out.length} jobs (${jobs.map(([kind, ks]) => `${ks!.split(" ").length} ${kind}`).join(", ")})\n${JSON.stringify({ cli: join(ROOT, "front-run.ts"), repo: s.repo, wave: s.wave, jobs: Object.fromEntries(jobs) })}`;
  },

  work(s, f) {
    const [k, u] = unit(s, f);
    if (u.state !== "out") refuse(`${k} is ${u.state}; there is nothing to do`);
    u.at = now();
    return brief(s, k);
  },

  record(s, f, input) {
    const [k, u] = unit(s, f);
    if (u.state !== "out") refuse(`${k} is ${u.state}`);
    let data: any;
    try { data = JSON.parse(input); } catch (e: any) { refuse(`that is not valid JSON: ${e.message}`); }
    u.at = now();
    return take[u.kind](s, k, u, data);
  },

  done(s, f) {
    const [k, u] = unit(s, f);
    if (u.state !== "out") refuse(`${k} is already ${u.state}`);
    const left = u.kind === "hunt" ? [] : unfinished(s, k, u);
    if (left.length) refuse(`no result for ${left.join(", ")}; record one for each`);
    u.note = str(one(f, "note"), "--note");
    if (many(f, "unread").length) u.unread = many(f, "unread");
    u.state = "done";
    dropTree(s, k);
    return `${k} done`;
  },

  board: (s) => board(s),

  finish(s, f) {
    const out = live(s).filter(([, u]) => u.state === "out").map(([k]) => k);
    if (out.length && !("cut" in f)) refuse(`still out: ${out.join(", ")}. Wait, or close early with --cut "<reason>".`);
    if ("cut" in f) s.cut = str(one(f, "cut"), "--cut");
    for (const k of Object.keys(s.units)) dropTree(s, k);
    const path = join(runDir(s), "report.md");
    writeFileSync(path, report(s));
    git(s.repo, "worktree", "remove", "--force", treeOf(s, "fixes"));
    s.open = false;
    return `${board(s)}\nreport: ${path}\nfixes: ${fixBranch(s)} (${must(s.repo, "rev-list", "--count", `${s.base}..${fixBranch(s)}`)} commits)`;
  },
};

/** The findings of a job that still have no result from it. */
function unfinished(s: State, k: string, u: Unit) {
  const wants = { check: (f: Finding) => !f.checks.some((c) => c.unit === k), fix: (f: Finding) => f.state === "real", build: (f: Finding) => f.state === "build", review: (f: Finding) => f.state === "landed" || f.state === "built", hunt: () => false }[u.kind];
  return u.items.filter((i) => s.findings[i] && wants(s.findings[i]!));
}

function start(repo: string, from: string, f: Flags): State {
  const base = must(from, "rev-parse", "--verify", `${one(f, "from") || "HEAD"}^{commit}`);
  const hunts = one(f, "lanes") ? one(f, "lanes")!.split(",").map((x) => x.trim()) : [...HUNTS];
  for (const h of hunts) if (!HUNTS.includes(h as Hunt)) refuse(`no lane "${h}"; the lanes are ${HUNTS.join(", ")}`);
  const stamp = now().replace(/[-:]/g, "").slice(0, 13).replace("T", "-");
  let run = stamp;
  for (let i = 2; existsSync(join(homeOf(repo), run)); i++) run = `${stamp}-${i}`;
  const s: State = {
    version: 1, run, repo, base, startedAt: now(), open: true, hunts: hunts as Hunt[], protect: many(f, "protect"), wave: 0, n: {},
    only: many(f, "only"), queue: {}, pass: {}, dry: [], units: {}, findings: {}, skipped: many(f, "skip"), tooBig: [], pace: {}, usual: {},
  };
  if (!process.env.FRONT_RUN_WORKTREES && !git(repo, "check-ignore", "-q", ".claude/worktrees/x").ok) {
    const ex = join(homeOf(repo), "../info/exclude");
    mkdirSync(dirname(ex), { recursive: true });
    writeFileSync(ex, `${existsSync(ex) ? readFileSync(ex, "utf8").trimEnd() + "\n" : ""}.claude/worktrees/\n`);
  }
  must(repo, "worktree", "add", "-q", "--no-track", "-b", fixBranch(s), treeOf(s, "fixes"), base);
  return s;
}

/** Exit 0 with output, 1 with a refusal (nothing saved), 2 for an unknown command. */
export function cli(argv: string[], input = ""): { code: number; text: string } {
  const [name, ...rest] = argv;
  if (!name || (name !== "start" && !Object.hasOwn(commands, name))) return { code: 2, text: USAGE };
  const f = parse(rest);
  try {
    const here = one(f, "repo") || process.cwd(), repo = repoRoot(here);
    if (name === "board") return { code: 0, text: board(load(repo) ?? refuse("no run in this repo; `start` one")) };
    return { code: 0, text: locked(repo, () => {
      const old = load(repo);
      if (name === "start") {
        if (old?.open) return `Resumed. It was started at ${old.startedAt.slice(0, 16)}Z.\n${board(old)}`;
        const s = start(repo, here, f);
        save(s);
        return `Started ${s.run}: ${readable(s).length} files to read, fixes go to ${fixBranch(s)}.\n${board(s)}`;
      }
      const s = old?.open ? old : refuse("no run is open in this repo; `start` one");
      const text = commands[name]!(s, f, input);
      save(s);
      return text;
    }) };
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    return { code: 1, text: `REFUSED: ${e.message}` };
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const { code, text } = cli(argv, argv[0] === "record" ? await Bun.stdin.text() : "");
  (code ? console.error : console.log)(text);
  process.exit(code);
}
