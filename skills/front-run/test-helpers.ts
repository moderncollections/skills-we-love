// Shared by the front-run tests. Every case runs real commands against a throwaway git repo.
import { afterAll, beforeEach, setDefaultTimeout } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cli } from "./front-run";

export const SCRIPT = join(import.meta.dir, "front-run.ts");
export const top = realpathSync(mkdtempSync(join(tmpdir(), "front-run-test-")));
export let repo = "";
let n = 0;

export const sh = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-c", "commit.gpgsign=false", "-C", cwd, ...args]);
  if (r.exitCode) throw new Error(`git ${args.join(" ")}\n${r.stderr}`);
  return r.stdout.toString().trim();
};
export const put = (dir: string, path: string, text: string) => { mkdirSync(join(dir, path, ".."), { recursive: true }); writeFileSync(join(dir, path), text); };
export const run = (args: string[], input: unknown = "") => cli([...args, "--repo", repo], typeof input === "string" ? input : JSON.stringify(input));
export const ok = (args: string[], input?: unknown) => { const r = run(args, input); if (r.code) throw new Error(`${args.join(" ")}\n${r.text}`); return r.text; };
export const no = (args: string[], input?: unknown) => { const r = run(args, input); if (!r.code) throw new Error(`accepted: ${args.join(" ")}\n${r.text}`); return r.text; };

export const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
/** A reading with plenty spare. `next` hands nothing out without one. */
export const paced = (used = 1) => ok(["pace", "--window", `weekly,${used},${soon(2)},168`, "--extra-usage", "off"]);
export const jobs = (text: string) => JSON.parse(text.trim().split("\n").at(-1)!).jobs as Record<string, string>;
export const next = (...more: string[]) => { paced(); return jobs(ok(["next", ...more])); };

export const home = () => join(repo, ".git/front-run");
export const statePath = () => join(home(), readFileSync(join(home(), "current"), "utf8"), "state.json");
export const state = () => JSON.parse(readFileSync(statePath(), "utf8"));
export const edit = (fn: (s: any) => void) => { const s = state(); fn(s); writeFileSync(statePath(), JSON.stringify(s)); };
export const branch = () => `front-run/${state().run}/fixes`;
export const tree = (k: string) => join(repo, ".claude/worktrees", `front-run-${state().run}-${k}`);
export const reportOf = (out: string) => readFileSync(out.match(/report: (.*)/)![1]!, "utf8");

export const CLAIM = { lane: "stale", at: "README.md:3", quote: "The limit is 100 requests a minute.", text: "README says the limit is 100 a minute", why: "clients would be throttled", about: ["api:rate-limit"], stakes: 2 };
export const OTHER = { ...CLAIM, at: "src/limit.ts:1", quote: "LIMIT = 60", text: "Sixty was chosen for a plan nobody sells now", about: ["api:plan"] };
export const SAW = [{ did: "opened src/limit.ts", saw: "LIMIT = 60" }];
export const REAL = (id: string, change = "say 60") => ({ verdicts: [{ id, verdict: "real", evidence: SAW, change }] });
export const HOLDS = (id: string) => ({ verdicts: [{ id, verdict: "holds", evidence: SAW }] });
export const done = (k: string) => ok(["done", k, "--note", "read it all"]);

/** One claims-only run with the given findings recorded and the hunt closed. */
export function hunted(findings: object[] = [CLAIM], ...start: string[]) {
  ok(["start", "--lanes", "claims", ...start]);
  const k = next().hunt!;
  ok(["record", k], { findings });
  done(k);
  return k;
}
/** Every finding confirmed real; returns the fix jobs, one per file, with their worktrees made. */
export function toFixes(findings: object[] = [CLAIM], ...start: string[]) {
  hunted(findings, ...start);
  for (const c of next("--n", String(findings.length)).check!.split(" ")) {
    ok(["record", c], { verdicts: state().units[c].items.map((i: string) => REAL(i).verdicts[0]) });
    done(c);
  }
  const x = next("--n", String(findings.length)).fix!.split(" ");
  for (const k of x) ok(["work", k]);
  return x;
}
export const toFix = (over: object = {}, ...start: string[]) => toFixes([{ ...CLAIM, ...over }], ...start)[0]!;
export const fixJob = (finding: string) => Object.entries<any>(state().units).find(([, u]) => u.kind === "fix" && u.state === "out" && u.items.includes(finding))![0];
export function commit(k: string, path = "README.md", text = "# App\n\nThe limit is 60 requests a minute.\n", message = "docs: the limit is 60") {
  put(tree(k), path, text);
  sh(tree(k), "add", "-A");
  sh(tree(k), "commit", "-qm", message);
  return sh(tree(k), "rev-parse", "HEAD");
}
export const fixed = (id: string, sha: string) => ({ fixes: [{ id, commit: sha, summary: "it says 60 now" }] });

/** The program as its own process, the way agents run it. */
export function proc(args: string[], opts: { input?: string; env?: Record<string, string>; cwd?: string; wrap?: string[] } = {}) {
  return Bun.spawn([...(opts.wrap ?? []), process.execPath, SCRIPT, ...args], { cwd: opts.cwd, env: { ...process.env, ...opts.env } as Record<string, string>, stdin: new Blob([opts.input ?? ""]), stdout: "pipe", stderr: "pipe" });
}
export async function finished(p: ReturnType<typeof proc>) {
  const [out, err] = await Promise.all([new Response(p.stdout as ReadableStream).text(), new Response(p.stderr as ReadableStream).text()]);
  return { code: await p.exited, text: out + err };
}

/** A git that runs `script` in place of the real one when the arguments include `word`. */
export function fakeGit(word: string, script: (real: string) => string) {
  const dir = mkdtempSync(join(top, "bin-")), real = Bun.which("git")!;
  writeFileSync(join(dir, "git"), `#!/bin/sh\ncase " $* " in *" ${word} "*) ${script(real)};; esac\nexec '${real}' "$@"\n`);
  chmodSync(join(dir, "git"), 0o755);
  return `${dir}:${process.env.PATH}`;
}

/** A repository with a commit of its own inside a folder: git would add it as a pointer and nothing else. */
export function nestedRepo(dir: string) {
  put(dir, "f", "x\n");
  sh(dir, "init", "-q");
  sh(dir, "add", "-A");
  sh(dir, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-qm", "x");
}

/** A command the program printed for this verb, run the way an agent would: in a shell, as printed. */
export function typedOut(said: string, verb: string, message = "a change", id?: string) {
  const line = said.match(new RegExp(`bun '[^']*front-run\\.ts' ${verb} .*?--repo '[^']*'`))?.[0];
  if (!line) throw new Error(`no ${verb} command in: ${said}`);
  const r = Bun.spawnSync(["sh", "-c", line.replace(/"<[^">]*>"/, `'${message}'`).replace("<id>", id ?? "HEAD")], { stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, text: r.stdout.toString() + r.stderr.toString() };
}

/** The practice repo, made once and copied for each case. */
let made = "";
function template() {
  if (made && existsSync(made)) return made;
  made = join(top, "template");
  mkdirSync(made, { recursive: true });
  sh(made, "init", "-q", "-b", "main");
  sh(made, "config", "user.email", "t@example.com");
  sh(made, "config", "user.name", "T");
  put(made, "README.md", "# App\n\nThe limit is 100 requests a minute.\n");
  put(made, "src/limit.ts", "export const LIMIT = 60;\n");
  put(made, "src/limit.test.ts", "test('x', () => {});\n");
  put(made, "migrations/001.sql", "create table a (id int); -- limit 100\n");
  put(made, "package-lock.json", "{}\n");
  sh(made, "add", "-A");
  sh(made, "commit", "-qm", "fix: the limit was wrong");
  return made;
}
export function fresh(name?: string) {
  repo = join(top, name ?? String(++n));
  cpSync(template(), repo, { recursive: true });
  return repo;
}
export function useRepos() {
  setDefaultTimeout(60_000); // each case runs many git processes; the usual 5 s fails on a busy machine
  beforeEach(() => { fresh(); });
  afterAll(() => rmSync(top, { recursive: true, force: true }));
}
