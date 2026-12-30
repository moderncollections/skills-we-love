// The box commands from the repo run in: no network, and writes only where the job may write.
import { refuse } from "./ledger";

const PROFILE = `(version 1)(allow default)(deny network*)(deny file-write*)(deny appleevent-send)(deny lsopen)(deny job-creation)
(allow file-write* (subpath (param "TREE")) (subpath (param "TMP")) (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))
(deny file-write* (literal (param "DOTGIT")))`;

/** The command prefix that boxes a command on this system, or null when it has no box. */
export function boxFor(platform: string, tree: string, tmp: string, bwrap = Bun.which("bwrap")): string[] | null {
  if (platform === "darwin") return ["/usr/bin/sandbox-exec", "-D", `TREE=${tree}`, "-D", `TMP=${tmp}`, "-D", `DOTGIT=${tree}/.git`, "-p", PROFILE];
  if (platform !== "linux" || !bwrap) return null;
  return [bwrap, "--ro-bind", "/", "/", "--bind", tree, tree, "--ro-bind", `${tree}/.git`, `${tree}/.git`, "--bind", tmp, tmp, "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--die-with-parent", "--"];
}

export function scrubbed(tmp: string): Record<string, string> {
  const keep = Object.entries(process.env).filter(([k, v]) => v !== undefined && (/^(PATH|HOME|LANG|TERM|USER|SHELL)$/.test(k) || k.startsWith("LC_")));
  return { ...(Object.fromEntries(keep) as Record<string, string>), TMPDIR: tmp, XDG_CACHE_HOME: tmp };
}

/** Whether a process run without a box of ours can still reach the network or this machine's ports. */
function connects(env: Record<string, string>) {
  let listener: { port: number; stop(force: boolean): void } | undefined;
  try { listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }); } catch {}
  // curl, not Bun: Bun reports a connection the system forbade as merely refused.
  const reach = (url: string) => {
    const r = Bun.spawnSync(["/usr/bin/curl", "-q", "-sS", "-v", "-k", "--noproxy", "*", "--connect-timeout", "2", "--max-time", "3", "-o", "/dev/null", url], { env, stdout: "ignore", stderr: "pipe" });
    return r.stderr.toString();
  };
  try {
    const outside = reach("https://1.1.1.1:443"), local = reach(`http://127.0.0.1:${listener?.port ?? 1}`);
    if (!outside.includes("Trying") || !local.includes("Trying")) return true; // the probe itself did not run
    return /Connected to/.test(outside + local) || (!listener && !local.includes("Operation not permitted"));
  } finally { listener?.stop(true); }
}

export const NO_BOX = (why: string) => `the command was NOT run: ${why}. Read what it does instead. A checker's verdict is "unclear"; a fixer says in the summary that the tests weren't run. Do not run it another way.`;
const NESTED = `the command was NOT run: this program is already inside a sandbox, so it can't make its own box. Run this same try command with your own sandbox switched off for that one command; it makes its own box. If you aren't allowed to, don't run the command another way: a checker's verdict is "unclear", and a fixer says in the summary that the tests weren't run.`;

/** The box to use. [] only when the owner chose the sandbox already around this program, and it shuts the network. */
export function hold(tree: string, tmp: string, env: Record<string, string>, outerBox: boolean) {
  const box = boxFor(process.platform, tree, tmp) ?? refuse(NO_BOX("there is no sandbox on this system"));
  const probe = Bun.spawnSync([...box, "/usr/bin/true"], { env, cwd: tree, stdout: "ignore", stderr: "pipe" });
  if (probe.exitCode === 0) return box;
  if (process.platform === "darwin" && /Operation not permitted/.test(probe.stderr.toString())) {
    if (!outerBox) refuse(NESTED);
    if (!connects(env)) return [];
  }
  return refuse(NO_BOX("it can't be boxed here and the network may be open"));
}
