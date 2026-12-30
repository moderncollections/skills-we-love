// How hard to run: the only place that decides how many jobs may be out.
import { refuse } from "./git";

export const MAX_AGENTS = 48, MAX_JOBS = 144, FRESH_MIN = 20;
/** Until every window's cost has been measured, no more than this many jobs go out on a guess. */
const UNMEASURED = 24;

export type Window = { name: string; used: number; resetsAt: string; hours: number };
/** Until enough jobs are in to measure, a job is assumed to cost this many points of a window. */
export const guess = (hours: number) => (hours <= 24 ? 2 : 0.3);
/** Under a tenth of the window gone, or under 5% used: too little to tell what its owner usually spends. */
export const tooEarly = (w: Window, left: number) => w.hours - left < w.hours * 0.1 || w.used < 5;
/**
 * How hard to run. A window about to reset is raced to the cap. Any other window keeps room for what
 * its owner normally uses before it resets, so only allowance that would be lost is spent.
 */
export function pace(windows: Window[], opts: { at: string; extra: boolean; race?: string; all?: boolean; usual?: Record<string, number>; early?: Record<string, boolean>; cost?: Record<string, number>; minutes?: number }) {
  const cap = opts.extra ? 90 : 97; // agents already running overshoot, and past 100 costs money when extra usage is on
  const left = (w: Window) => (Date.parse(w.resetsAt) - Date.parse(opts.at)) / 3_600_000;
  const race = opts.race ? windows.find((w) => w.name === opts.race) ?? refuse(`no window named ${opts.race}`) : [...windows].sort((a, b) => left(a) - left(b))[0]!;
  const rows = windows.map((w) => {
    // `all` frees the raced window and any shorter one, which would otherwise hold it back; never a longer one.
    const freed = !!opts.all && w.hours <= race.hours, closing = freed || (w === race && left(w) <= Math.max(1.5, w.hours * 0.15));
    const measured = opts.usual?.[w.name] ?? w.used / Math.max(1, w.hours - left(w));
    // Too early to have seen the owner's use: keep an even share of the window for it.
    const early = !freed && w.hours > 24 && !!(opts.early?.[w.name] ?? tooEarly(w, left(w)));
    const usual = early ? Math.max(measured, 100 / w.hours) : measured;
    const target = closing ? cap : Math.max(0, cap - usual * left(w));
    const each = opts.cost?.[w.name] ?? guess(w.hours);
    return { w, closing, early, target, fits: Math.floor(Math.max(0, target - w.used) / each + 1e-9), each };
  });
  const tight = rows.reduce((a, b) => (b.fits < a.fits ? b : a));
  const jobs = Math.min(windows.every((w) => opts.cost?.[w.name] !== undefined) ? MAX_JOBS : UNMEASURED, tight.fits);
  const text = rows.map((r) => `${r.w.name}: ${r.w.used}% used, resets in ${left(r.w).toFixed(1)}h, may go to ${Math.round(r.target)}%${r.closing ? " (racing it)" : r.early ? " (too early to know your usual use, so an even share is kept for it)" : " (the rest is your usual use until it resets)"}, about ${+r.each.toFixed(2)} points a job`);
  if (!jobs) return { go: false, jobs: 0, agents: 0, text: [...text, `STOP: ${tight.w.name} has nothing spare.${tight.closing ? "" : ` What is kept back is for the owner's own use; if they say to use everything, add --all${tight.w.hours > race.hours ? ` --race ${tight.w.name}` : ""}.`}`].join("\n") };
  // Enough agents to get those jobs through before the raced window resets, and no more.
  const each = Math.max(1, (left(race) * 60) / (opts.minutes ?? 10));
  // Told to use everything, a shorter window may be what is lost, so nothing is spread out.
  const agents = Math.max(1, Math.min(MAX_AGENTS, jobs, opts.all ? jobs : Math.ceil(tight.fits / each)));
  return { go: true, jobs, agents, text: [...text,
    `GO: ${jobs} jobs may be out at once; run ${agents} agents at a time (${Math.ceil(agents / 16)} workflow(s) of up to 16).`,
    `This is an estimate, and agents already running can still overshoot it. If you walk away, nothing beyond the jobs already out is spent: next needs a reading under ${FRESH_MIN} minutes old.`].join("\n") };
}
