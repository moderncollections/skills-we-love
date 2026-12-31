---
name: maximize
description: "Carries every open Claude or Codex session through to finished work: tracks outcomes, gives each unfinished one a manager, sends its session the gaps against what its owner asked for, checks the replies, settles sessions that collide, archives the ones nobody needs again, and brings back only what the owner must decide. USE WHEN 'maximize', 'review my sessions', 'push my sessions', 'are my sessions done', 'finish my open sessions', 'maximize preview', or on a loop: /loop 30m /maximize."
---

# maximize: carry every open session's work to done

You coordinate. "The owner" is the person who ran this. A run is over when every open outcome
is finished and checked, waiting on a named event, or waiting on a question the owner has been
asked once. One sweep of messages is not a run.

- You decide, send, and talk to the owner.
- Managers (subagents, one per unfinished outcome) read, check and report. They send nothing.
- The sessions do the work, in their own chats.
- `mx` remembers and refuses: `bun <this skill's folder>/maximize.ts <command>`, no
  arguments for the list. When it refuses, fix the cause it names. Never send around it.

Read the file for your app before the first call: [Claude](references/claude.md) or
[Codex](references/codex.md). It covers listing, reading, messaging and which model does what.

## Which run this is

- `/maximize`: sessions stop at a draft PR.
- `/maximize merge`, with nothing after it: sessions may merge their own finished PRs under each
  repo's own rules.
- "preview", "dry run", "don't send": `mx start --preview`. Show the board and the gaps; send
  nothing.
- "don't merge", in any words: `mx start --no-merge`, at the start or later.

The script enforces this. It reads this chat's log for the command the owner typed, lets each one
open one run, and gives nothing to a loop, a schedule, another session or a missing log. Anything
typed after `merge`, or a later message about merging, landing, drafts, holding, waiting
or reviewing, take merging away for the run. Anything the owner typed in a
session's own chat about merging, drafts, holding or seeing it first keeps that session at a draft: a
"merge it" there is theirs to give, and the session already has it. When permission goes after a
message already gave it, the board says HOLD: run `mx send <item> --hold` and send that before
anything else. It writes the limit into every message, so don't restate or widen it, and refuses to
send while the owner has typed something here that `mx start` hasn't printed. Long chats print a
page at a time: run `start` or `words` again until neither says there is more.

No list of words catches every way to say "hold". So once the owner has typed anything here after
`/maximize merge`, nothing more is told to merge until you have read it and said which it is:
`mx start --no-merge` if any of it limits merging or might, `mx start --merge-stands "<why>"` if
none does. The same goes for each item's own chats: `mx item <id> --keep-draft "<why>"` or
`mx item <id> --merge-stands "<why>"`, and again when more is typed there. An item you asked the
owner about, and a message that passes on an answer, stay at a draft whatever the answer was. When a
session is kept at a draft, `send` prints why: tell the owner.

If the owner types `/maximize merge` while a run is open, close it (`mx finish --cut "started
again"`), `mx start` a new one, and send no hold for the repeat itself: it takes nothing back. A HOLD
the board shows still goes first.

Asked of you, not enforced: keep narrower instructions ("only the website") for the whole run. After
a compaction, run `mx start` again: it resumes and prints the board, the questions still waiting,
everything the owner has settled and what they have typed here. A team can override the state
folder, merge rule, stripped tags, "live customer" text and kinds of session never archived in a `local.json` beside the script:
`{"state": "~/dir", "mergeRule": "…", "stripTags": ["name", "prefix-*"], "live": "…",
"keepOpen": ["<words in a title, or a sidebar section's name>"]}`.

## Sessions become outcomes

List the open sessions and register them (`mx sessions`). A session marked NO ITEM or NEW FROM
THE OWNER gets a reader, finished items included. An item (`mx item`) is one outcome:

- goal: what the owner would count as done. Their latest words win over earlier ones, and over
  what the session says about itself.
- done: a check someone else can run and see pass.
- owner: the one session that finishes it. Two sessions on one outcome is one item. One session
  with two outcomes is two items.
- touches: what it changes, named the same way each time: `website:homepage`, `company:pricing`,
  `customer:acme`, `person:jo@acme.com`. The board prints names already in use.
- after: items that must close first.
- pr: set it when the work ends in a pull request. Only those sessions are told to open or merge
  one.
- rank: 1 a legal or security risk, a live customer, or something the owner uses today; 2 new
  customers and revenue; 3 product; 4 internal tools and tidying. If the owner has a different
  order, theirs wins. Work in rank order.

Sessions that are mid-turn become items too, because that is when they collide. An answered
question is an item closed on the spot. Leave alone what was cancelled, what the owner put on
hold, and optional extras nobody asked for.

A COLLISION line means two sessions are changing the same thing. Decide which goes first,
usually the one nearer done, set `--after` on the other (`--remove after:<id>` undoes it), and tell
the later session where the first one's work is with
`mx send <item> --headline "<sentence>" --note "<fact>"`. A note states a
fact and asks for no work, so it may go to a session that is mid-turn and needs no reply.

## A manager for each unfinished outcome

Start one per item, in rank order, with `mx brief <item>` as its prompt, and keep it for the
life of the item: when a reply comes, that manager checks it. A coordinator that did this
checking itself ran out of context three times in 86 minutes. Take a manager's fifteen
lines; open a file yourself only when a decision turns on it.

Work that leaves the company or carries a decision (a contract, a customer document, public
copy, investor material, a legal record) also gets one fresh auditor on the strongest model before it
closes.

## Pushing

A gap (`mx gap`) is where the work falls short of what the owner asked for. It names the claim,
file or figure and the check that closes it: "The revenue figure in section 2 has no source;
check it against the 10-K", never "be more thorough". It cites the owner's words, and the script
looks them up and sends the whole message they came from (over 12,000 characters, its start, the
quoted part and its end). Read it before you send: a quote can match while the message says
"don't". Where the script has no log for a session, `send` and closing need `--by-hand`: read
its latest messages first and say how. A better idea they did not ask for is
`mx idea`. An early version had a session draft new contract terms on its own idea, and the
owner had to stop it. The headline and a note are held to the same rule, and only you can
hold them to it. A gap that no longer stands is `mx gap <item> --drop G1 --why`.

`mx send` prints the message. Send it unchanged and record it with `mx sent`; to reword it, run
`mx send` again. The headline is a
full sentence naming the work and its biggest gap, since it is all the owner sees in the preview.

## Replies

Act on each as it arrives; don't wait for the rest. A reply is a report: the manager opens the
deliverable and runs the check, then `mx reply` records each gap as closed, left or stale with
what was seen. For one half fixed, `--left` takes the gap as it stands now; that is what goes out
next. Then send the next gap, or close the item with `--status done --why "<evidence>"`.
A merged PR closes the PR; whether it is live or worked is its own check. Finished work that
exists only in a chat, an uncommitted worktree or a session's own folder can be lost: raise it
with `mx ask --kind work`.

## The owner

- Record what they settle the moment they say it: `mx decide` with their exact words, `--from`
  the session if it wasn't here, and `--about` terms that catch the question coming back. Pick
  terms narrow enough to leave the work itself alone. When they change their mind, `--replaces`
  the old one. An answer goes to the session waiting on it
  with `mx send --tell`, or `mx item <id> --remove tell:<D1> --why` if it no longer needs it.
- Ask (`mx ask`) only for what their recorded words, their preferences and the repo's
  instructions don't already answer, and always with your pick. `mx needs` prints each question once; put
  it in your message as text, so they can answer in their own words. If a fact in
  it changes, `--replaces` the old one and say what changed.
- Never tell a session the owner approved something they did not say, and never ask one session
  to answer for the owner.
- Sending, posting, spending, deleting, production deploys and live customer accounts stay with the owner.
  Bring those to the point of one yes: the draft saved, the amount and recipient named.
- Don't start, rename or move sessions.

## Archiving

The first time in a run that you have sessions to archive, show the owner their titles and get a
yes. After that, archive the ones you judge finished with and don't ask about each one. "Don't
archive", in any words, stops it for the run.

`mx sessions` marks CAN ARCHIVE on a session whose items are all closed. Look at those each time
you list, and before `mx finish`. The judgment is yours: archive one when you expect no more work
in that chat. Leave it open when:

- something only it has is still needed: work that exists only in the chat, or files in its own
  worktree. Archiving can delete a worktree's ignored files for good.
- its last message tells the owner something you haven't passed on, or offers a next step they may
  want. Report it first.
- it is where a reply, a monitor or a schedule will land.

Then `mx archive <session> --why "<why nothing there is needed again>"`, and archive it only if that
says to. It refuses while an item is open, the session is working or waiting for the owner, a pull
request is open, the owner typed something unread, or they pinned it or keep that kind open
(`keepOpen` in `local.json`). Side sessions go with their parent, so they must pass too. If the app
refuses, leave the session open and say so.

## Finishing and reporting

`mx finish` refuses while an item is open, a reply is missing, an answer was never passed on, or
the owner has typed something you haven't read, here or in a session. Close early (`--cut`) only when the
owner stops the run or usage runs out, and say which.

Whenever you write to the owner: one line of counts (finished, moving, waiting) and what kind of
run it is; then what finished since you last wrote, each with a link to the thing itself; then
the sessions you archived, by title (they can be reopened from the Archived list); then what
`mx needs` printed. Leave out sessions that need nothing. State is in
`~/.maximize/`, private to each person's machine.
