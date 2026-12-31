// owner.ts: reads a session's log for what the owner typed, and whether it lets sessions merge.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export class Refusal extends Error {}
export const refuse = (why: string): never => { throw new Refusal(why); };

// ---- the team's overrides ------------------------------------------------------------------------

type Local = { state?: string; mergeRule?: string; stripTags?: string[]; live?: string; keepOpen?: string[] };
let overrides: Local | undefined;
export function local(): Local {
  if (overrides) return overrides;
  const path = join(import.meta.dir, "local.json");
  if (!existsSync(path)) return (overrides = {});
  let v: any;
  try { v = JSON.parse(readFileSync(path, "utf8")); } catch { refuse(`${path} is not JSON`); }
  for (const [k, x] of Object.entries(v ?? {})) {
    if (!["state", "mergeRule", "stripTags", "live", "keepOpen"].includes(k)) refuse(`${path} has an unknown key: ${k}`);
    if (["stripTags", "keepOpen"].includes(k) ? !Array.isArray(x) || x.some((t) => typeof t !== "string") : typeof x !== "string") refuse(`${path}: ${k} has the wrong type`);
  }
  return (overrides = v ?? {});
}

// ---- the owner's words -------------------------------------------------------------------------

/** `limits` is what is searched for a hold, where that isn't the whole message. */
export type Word = { at: string; text: string; message?: string; pasted?: true; command?: { name: string; args: string }; all?: string; loose?: true; limits?: string };
type Turn = { at: string; human: boolean; scheduled: boolean; raw: string; box?: Omit<Word, "at"> };
const textOf = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.filter((b: any) => b?.type === "text").map((b: any) => b.text ?? "").join("\n") : "";

// What the app or a tool puts inside a message. None of it is the owner's.
const blockNames = () => ["system-reminder", "persisted-output", "artifact-view-context", "ide_*", ...(local().stripTags ?? [])]
  .map((t) => t.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*$/, "[\\w-]*")).join("|");
/** The text with every paste, nested ones included, put as `as`. Markers that don't pair up make all of it a paste. */
function unpaste(text: string, as = "") {
  let out = "", depth = 0, end = 0;
  for (const m of text.matchAll(/<(\/?)pasted_content\b[^>]*>/g)) {
    if (!depth) out += text.slice(end, m.index);
    depth += m[1] ? -1 : 1;
    if (depth < 0) return as;
    if (!depth) out += as;
    end = m.index + m[0].length;
  }
  return depth ? as : out + text.slice(end);
}
const COMMAND = /^<command-message>[^<]*<\/command-message>\s*<command-name>([^<]*)<\/command-name>\s*(?:<command-args>([\s\S]*?)<\/command-args>\s*)?$/;
/** This skill's own name, also when it is installed as part of a plugin. */
const OURS = /^[/$]([\w-]+:)?maximize(?![\w:-])/i;

function typed(raw: string): Omit<Word, "at"> | null {
  const block = `<(${blockNames()})(?=[\\s>])[^>]*>[\\s\\S]*?</\\1>`;
  const head = raw.replace(new RegExp(`^\\s*(?:${block}\\s*)*`), "");
  if (head.startsWith("<bash-")) return null;
  // Only tags that are the whole message are a command the owner ran; anywhere else they are text.
  const c = head.match(COMMAND);
  if (c) {
    const [name, args] = [c[1]!, c[2] ?? ""];
    return { text: `${name} ${unpaste(args)}`.trim(), command: { name, args: unpaste(args) }, all: `${name} ${args}` };
  }
  const all = raw.replace(new RegExp(block, "g"), "").trim();
  const own = unpaste(all).trim();
  // A paste on its own may be dictation or someone else's email, so it is never the owner's word.
  return own ? { text: own, message: unpaste(all, "[pasted text left out]"), all } : all ? { text: all, message: all.replace(/<\/?pasted_content\b[^>]*>/g, "").trim(), pasted: true, all } : null;
}

/**
 * What the owner said through a question box, or while turning a tool down. A question is an agent's
 * text, so only the answer can be quoted. A tool could print the second shape itself, so those words
 * can hold work back and are shown, and are never quoted as the owner's. Neither is ever a command.
 */
function boxed(row: any, asked: Set<string>, merges: Set<string>): Omit<Word, "at">[] {
  const blocks: any[] = Array.isArray(row.message?.content) ? row.message.content.filter((b: any) => b?.type === "tool_result") : [];
  return blocks.flatMap((b) => fromTool(row, b, asked, merges) ?? []);
}
function fromTool(row: any, block: any, asked: Set<string>, merges: Set<string>): Omit<Word, "at"> | undefined {
  const r = asked.has(block.tool_use_id) ? row.toolUseResult : undefined;
  if (r && typeof r === "object") {
    // A reply typed in place of a choice, and a note typed beside one, are the owner's too.
    const note = (q: string) => (typeof r.annotations?.[q]?.notes === "string" && r.annotations[q].notes.trim() ? ` (${r.annotations[q].notes.trim()})` : "");
    const pairs = [...new Set([...Object.keys(r.answers ?? {}), ...Object.keys(r.annotations ?? {})])]
      .map((q) => { const a = r.answers?.[q] ?? ""; return [q, `${Array.isArray(a) ? a.join(", ") : a}${note(q)}`.trim()] as const; }).filter(([, a]) => a);
    const typed = typeof r.response === "string" ? r.response.trim() : "";
    const message = [...pairs.map(([q, a]) => `Asked "${q}", answered: ${a}`), ...(typed ? [`Asked "${(r.questions ?? []).map((q: any) => q?.question ?? "").join(" / ")}", answered: ${typed}`] : [])].join("\n");
    if (!message) return;
    // Pasted text is no more the owner's in an answer than in a message.
    const own = [...pairs.map(([, a]) => a), typed].map((a) => unpaste(a).trim()).filter(Boolean).join("\n");
    // An ordinary question that says "wait" or "main" is an agent's words; one about merging colours the answer.
    const limits = [...pairs.map(([q]) => q), ...(r.questions ?? []).map((q: any) => q?.question)].some((q) => /merg|\bdraft|\bhold\b|\bland\b|\bship\b/i.test(q ?? "")) ? message : [...pairs.map(([, a]) => a), typed].join("\n");
    return own ? { text: own, message: unpaste(message, "[pasted text left out]"), all: message, limits } : { text: message, message, pasted: true, all: message, limits };
  }
  const out = textOf(block.content);
  if (!out.startsWith("The user doesn't want to proceed")) return;
  const said = out.match(/the user said:\s*([\s\S]*)/)?.[1]?.trim() || (merges.has(block.tool_use_id) ? "(turned down a command that merges)" : "");
  return said ? { text: said, message: said, all: said, loose: true } : undefined;
}

/** Every row that starts a turn, whoever sent it. Messages typed mid-turn are `attachment` rows. */
export function turns(jsonl: string): Turn[] {
  const out: Turn[] = [], asked = new Set<string>(), merges = new Set<string>();
  for (const line of jsonl.split("\n")) {
    if (!line.includes('"user"') && !line.includes("queued_command") && !line.includes('"tool_use"')) continue;
    let row: any;
    try { row = JSON.parse(line); } catch { continue; }
    const origin = row.attachment?.origin ?? row.origin;
    const human = origin?.kind === "human";
    if (row.isSidechain || row.isCompactSummary || (row.isMeta && (human || !origin))) continue;
    if (row.type === "assistant" && Array.isArray(row.message?.content)) for (const b of row.message.content) if (b?.type === "tool_use") {
      if (b.name === "AskUserQuestion") asked.add(b.id);
      else if (/\bmerge/i.test(`${b.name} ${b.input?.command ?? ""}`)) merges.add(b.id);
    }
    for (const box of row.type === "user" ? boxed(row, asked, merges) : []) out.push({ at: row.timestamp ?? "", human: true, scheduled: false, raw: box.all!, box });
    const raw = row.type === "user" ? textOf(row.message?.content)
      : row.type === "attachment" && row.attachment?.type === "queued_command" ? textOf(row.attachment.prompt) : "";
    // Text with no mark of who sent it may be a person's, so it can hold work back, and is never quoted.
    const unmarked = raw && !origin && !/^\s*(<|\[Request interrupted)/.test(raw) ? { text: raw, message: raw, all: raw, loose: true } : undefined;
    if (raw) out.push({ at: row.timestamp ?? "", human, scheduled: origin?.subkind === "scheduled-trigger", raw, ...(unmarked ? { box: unmarked } : {}) });
  }
  return out;
}

/**
 * Every message the owner typed, in order. The app marks a person's messages with origin "human";
 * scheduled runs, other sessions and the app's own notices carry another. Unmarked text is `loose`.
 */
export function ownerWords(jsonl: string): Word[] {
  return turns(jsonl).flatMap((t) => {
    const w = wordsOf(t);
    return w ? [{ at: t.at, ...w }] : [];
  });
}

const wordsOf = (t: Turn) => t.box ?? (t.human ? typed(t.raw) : null);

export const even = (s: string) => s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
export const plain = (s: string) => even(s).toLowerCase().replace(/^[\s"'.]+|[\s"'.?!]+$/g, "");

/** The message a quote comes from: all of it, or at least two words inside it. Latest first. */
export const said = (words: Word[], quote: string) => {
  const q = plain(quote);
  return q ? words.findLast((w) => !w.loose && (plain(w.text) === q || (q.includes(" ") && plain(w.text).includes(q)))) : undefined;
};

/** A very long message: its start, the part around the quote and its end, each cut marked. */
export function excerpt(message: string, words: string, side = 3000) {
  const all = even(message);
  const at = Math.max(0, all.toLowerCase().indexOf(plain(words)));
  const parts = [[0, side], [Math.max(0, at - side / 2), at + words.length + side / 2], [all.length - side, all.length]].sort((a, b) => a[0]! - b[0]!);
  let out = "", end = 0;
  for (const [from, to] of parts) {
    if (from! > end) out += ` [${from! - end} characters left out] `;
    out += all.slice(Math.max(from!, end), to);
    end = Math.max(end, Math.min(to!, all.length));
  }
  return out;
}

export function titleOf(jsonl: string): string | undefined {
  let title: string | undefined;
  for (const line of jsonl.split("\n")) {
    if (!line.includes('"custom-title"')) continue;
    try { const row = JSON.parse(line); if (row.type === "custom-title") title = row.customTitle; } catch {}
  }
  return title;
}

// ---- who may merge -----------------------------------------------------------------------------

// Wide on purpose. A miss merges work the owner wanted held; a false match only leaves a finished
// PR open for them.
const DRAFTS = /\bdrafts?\b/, HOLDS = /\bhold(s|ing)?\b/, WAITS = /\bwait(s|ed|ing)?\b/, REVIEWS = /\breview\w*/, LOOPS = /^\/loop\b.*/;
const OFTEN = /\b(every (\d+ ?\w*|few|half|other|minute|hour|day|morning|evening|night|week)|each (minute|hour|day|morning|night)|hourly|on a (loop|schedule|timer))\b/;
const LIMITS = [
  /\S{0,20}((?<!e)merg|mrege|meger)\S{0,20}/, /\bland(s|ed|ing)?\b/, DRAFTS, HOLDS, WAITS, REVIEWS, /\bfr(ee|o)ze(n)?\b/,
  /\b(only|just) (open )?(the )?prs?\b|\bprs? only\b/, /\b(no|not|never|nothing|without|\w+n['’]t|(do|wo|ca|does|did|is|are|should|must|could|would)nt)\b.{0,40}\b(push|ship|deploy|publish|release|go(es)? (in|live|out))\w*/,
  /\b(before|until|unless) .{0,30}\b(push|ship|deploy|publish|release|go(es)? (in|live|out))\w*/,
  LOOPS, OFTEN,
  /\b(stop|stay) at (the |a )?(draft|prs?)\b|\bleave (the|them|it|those|all|every)( \w+){0,2} (open|unmerged)\b/,
  /\b(leave|keep|stop|hold)\b.{0,30}\b(prs?|pull requests?)\b|^pr it\b|\b(leave|keep)\b.{0,20}\b(open|for me|to me)\b|\btake it from there\b/,
  /\b(let me|i want to|i need to|i should|i['’]ll|i will)\b.{0,30}\b(see|look|check|read|approve|test|try)\b/,
  /\b(show|ask|tell|ping|check with|run it by) me\b.{0,20}\b(first|before)\b|\b(first|before)\b.{0,20}\b(show|ask|tell|ping|check with) me\b/,
  /\b(touch|leave|hands off|off|into?|to) main\b/,
];
const limit = (text: string) => LIMITS.map((l) => plain(text).match(l)?.[0]).find(Boolean);
// A later or earlier "don't send ..." means a preview only when it is about this run's messages.
const NOTHING_SENT = /\b((don'?t|do not) send (anything|any messages?|messages?)|send nothing)( out)?( yet| for now)?( to (the |any |my |other )*sessions?)?\s*([.,;:!?)\n]|$|\b(and|but|just|only)\b)/;
/** Typed later, only a plain "preview" or "don't send" on its own means the whole run. */
const ALONE = /^((ok|please|no|wait|actually|just)[, ]+)*((a )?(preview|dry[ -]?run)( (only|please|first|mode))*|(don'?t|do not) send( yet| for now)?)( please)?$/;
const isCall = (t: Turn) => {
  if (t.box) return false;
  if (!t.human) return (t.scheduled && /maximize/i.test(t.raw)) || /(^|>)\s*[/$]([\w-]+:)?maximize\b/im.test(t.raw);
  const w = typed(t.raw);
  return !!w && !w.pasted && OURS.test(w.text);
};
const isLoop = (t: Turn) => !t.box && (t.human ? /^\/([\w-]+:)?(loop|schedule)\b.*maximize/is.test(typed(t.raw)?.text ?? "") : /(^|>)\s*\/([\w-]+:)?(loop|schedule)\b.*maximize/is.test(t.raw));
export const latestCall = (jsonl: string | null) => (jsonl === null ? undefined : turns(jsonl).findLast(isCall));

/**
 * Why sessions may not merge, or "" when the owner typed `/maximize merge` and nothing since limits
 * it. `bound` is the invocation that opened the run; without it, the latest one.
 */
export function noMerge(jsonl: string | null, bound?: string): string {
  if (jsonl === null) return "this app keeps no log I can read, so I can't tell who started the run";
  if (process.env.CLAUDE_CODE_SESSION_ATTENDED === "0") return "nobody is in this session";
  const all = turns(jsonl);
  const calls = all.filter(isCall);
  const last = calls.at(-1);
  if (!last) return "nobody typed /maximize in this session";
  if (!last.human) return "the latest /maximize here came from a schedule or another session";
  const open = bound === undefined ? last : calls.find((t) => t.at === bound);
  if (!open) return "the /maximize that opened this run is not in the log";
  // Nothing may follow `merge`: what else is typed could be a condition no list of words would catch.
  const args = open.human ? typed(open.raw)?.command && typed(open.raw)!.all!.replace(/^\S+/, "").trim() : undefined;
  if (!/^merge\b/i.test(args ?? "")) return "the owner did not type /maximize merge";
  if (!/^merge[.!]*$/i.test(args!)) return `the owner typed more than /maximize merge ("${even(args!).slice(0, 80)}"), and that may be a condition. For merging they type /maximize merge on its own and the rest as its own message`;
  let again = "";
  for (const t of all.slice(all.indexOf(open) + 1)) {
    const w = wordsOf(t), call = isCall(t);
    // Only `merge` on its own asks for merging again; a plain /maximize, or one with more to it, means drafts.
    if (call && again !== DRAFTS_NOW) again = t.human && /^merge[.!]*$/i.test((typed(t.raw)?.all ?? "").replace(/^\S+/, "").trim()) ? AGAIN : DRAFTS_NOW;
    // What is typed after a second /maximize merge still counts; that command itself limits nothing.
    const hit = w && limit(call ? w.all!.replace(/^\/?([\w-]+:)?maximize(\s+merge\b)?/i, "") : w.limits ?? w.all!);
    if (hit) return `the owner typed "${hit}"`;
    if (isLoop(t)) return "maximize was put on a loop here";
  }
  return again;
}

/** Nothing was taken back: the owner may be asking for merging, which only a new run can have. */
export const AGAIN = "/maximize merge was typed again here. Finish this run (--cut \"started again\"), start a new one, and send no hold for the repeat itself; a hold the board shows still goes first";
const DRAFTS_NOW = "maximize was run again here, without merge on its own";
/** The words, if any, by which the owner asked for nothing to be sent to the sessions, from the row at `since` on. */
export function asksPreview(jsonl: string | null, since: string): string {
  if (jsonl === null) return "";
  // By place, not time: a message queued before /maximize can land after it.
  const all = turns(jsonl), from = all.findIndex((t) => t.at === since);
  for (const t of from < 0 ? all.filter((t) => t.at >= since) : all.slice(from)) {
    const w = t.box ?? (t.human || isCall(t) || isLoop(t) ? typed(t.raw) : null);
    if (!w) continue;
    const text = plain(w.text), args = plain(text.replace(OURS, "").replace(/^\s*merge\b[\s,.;:]*/, ""));
    // Pasted beside the command counts too: a preview can only hold things back.
    const hit = args.match(NOTHING_SENT)?.[0] ?? (isCall(t) ? plain(w.all ?? "").match(NOTHING_SENT)?.[0] : undefined) ?? (t.box ? undefined : args.match(ALONE)?.[0]) ?? (isCall(t) ? args.match(/^(preview|dry[ -]?run)\b|\b(don'?t|do not) send( yet| for now)?$/)?.[0] : undefined) ?? text.match(/\bmaximize\W{1,3}(preview|dry[ -]?run)\b/)?.[0];
    if (hit) return hit.trim();
  }
  return "";
}
/** Where the latest request for this skill sits when nobody typed the command: a loop, or plain words. */
export const latestMention = (jsonl: string | null) => (jsonl === null ? undefined : turns(jsonl).findLast((t) => !t.box && (t.human || t.scheduled) && /maximize/i.test(t.raw)));

/**
 * Anything the owner typed in one of the item's own chats that touches merging, drafts or holding
 * settles it there: a hold stands, and "merge it" is theirs to give that session, not ours to repeat.
 * No list catches every wording, so the message also tells the session to look for itself.
 */
export const TOUCHES_MERGING = [
  ...LIMITS.filter((l) => ![DRAFTS, HOLDS, WAITS, REVIEWS, LOOPS, OFTEN].includes(l)), /\bship\b/, /\b(origin|main|master)\b/,
  /\bdrafts? (only|prs?|pull)\b|\b(in|as|as an?) drafts?\b|\b(only|just|keep|leave|stay|stop|open)\b.{0,40}\bdrafts?\b/,
  /\bhold (off|on|it|this|that|them|for|the|all|until|till)\b|\bon hold\b|\b(let'?s|please|just|and) (hold|wait)\b|^(hold|wait)\b|\bwait(ing)? (for|on|until|till|before)\b/,
  /\b(until|till|before|unless|after|when|once) (i|i['’]ve|you hear)\b|\b(i|i['’]ll|let me|me)\b.{0,30}\b(see|look|check|read|review|approve|test|try)\b/,
  /\bmy (approval|ok|okay|go-ahead|sign-?off|review)\b/, /\breview\b.{0,30}\b(first|before|all)\b/,
  /\b(leave|keep|stop|just|only|hold)\b.{0,30}\b(prs?|pull requests?)\b|\b(prs?|pull requests?)\b.{0,30}\b(leave|open|stop|only|there)\b|^pr it\b/,
];
