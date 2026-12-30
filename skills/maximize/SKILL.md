---
name: maximize
description: "Carries every open Claude or Codex session through to finished work: tracks outcomes, gives each unfinished one a manager, sends its session the gaps against what its owner asked for, checks the replies, settles sessions that collide, and brings back only what the owner must decide. USE WHEN 'maximize', 'review my sessions', 'push my sessions', 'are my sessions done', 'finish my open sessions', 'maximize preview', or on a loop: /loop 30m /maximize."
---

# maximize: carry every open session's work to done

**Not ready: do not run this skill (30 December 2026).** A review found it can pass on permission to merge, and words, that the owner never gave. If someone asks for it, tell them this and stop.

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

`mx start` reads this session's log to see who started the run.

- The owner typed /maximize here: sessions may merge their own finished PRs under each
  repo's own merge rules.
- A loop, a schedule, another session, or no log to read: sessions stop at a draft PR.
- "preview", "dry run", "don't send": `mx start --preview`. Show the board and the gaps; send
  nothing.
- "don't merge", in any words: `mx start --no-merge`, at the start or later. It can only tighten.

It checks again at every send and writes the limit into the message, so don't restate or widen
it. Narrower instructions from the owner ("only the website") hold for the whole run. After a
compaction, run `mx start` again: it resumes and prints the board, the questions still waiting,
everything the owner has settled and what they have typed here.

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
the later session where the first one's work is with `mx send <item> --note`. A note states a
fact and asks for no work, so it may go to a session that is mid-turn and needs no reply.

## A manager for each unfinished outcome

Start one per item, in rank order, with `mx brief <item>` as its prompt, and keep it for the
life of the item: when a reply comes, that manager checks it. A coordinator that did this
checking itself ran out of context three times in 86 minutes. Take a manager's fifteen
lines; open a file yourself only when a decision turns on it.

Work that leaves the company or carries a decision (a contract, a customer document, public
copy, a legal record) also gets one fresh auditor on the strongest model before it
closes.

## Pushing

A gap (`mx gap`) is where the work falls short of what the owner asked for. It names the claim,
file or figure and the check that closes it: "The revenue figure in section 2 has no source;
check it against the 10-K", never "be more thorough". It cites the owner's words, and the script
looks them up and sends the whole message they came from. Read that message before you send: a
quote can match while the message says "don't". A better idea they did not ask for is
`mx idea`. An early version had a session draft new contract terms on its own idea, and the
owner had to stop it. The headline and a note are held to the same rule, and only you can
hold them to it. A gap that no longer stands is `mx gap <item> --drop`.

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
- Ask (`mx ask`) only for what their recorded words and the repo's instructions don't
  already answer, and always with your pick. `mx needs` prints each question once; put
  it in your message as text, not in a question box, so the answer lands in the log. If a fact in
  it changes, `--replaces` the old one and say what changed.
- Never tell a session the owner approved something they did not say, and never ask one session
  to answer for the owner.
- Sending, posting, spending, deleting, production deploys and live customer accounts stay with the owner.
  Bring those to the point of one yes: the draft saved, the amount and recipient named.
- Don't start, archive, rename or move sessions.

## Finishing and reporting

`mx finish` refuses while an item is open, a reply is missing, an answer was never passed on, or
the owner has typed something you haven't read. Close early (`--cut`) only when the
owner stops the run or usage runs out, and say which.

Whenever you write to the owner: one line of counts (finished, moving, waiting) and what kind of
run it is; then what finished since you last wrote, each with a link to the thing itself; then
what `mx needs` printed. Leave out sessions that need nothing. State is in
`~/.maximize/`, private to each person's machine.
