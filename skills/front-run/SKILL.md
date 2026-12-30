---
name: front-run
description: "Races a usage-limit reset: spends the tokens you would otherwise lose on swarms of agents that clean up a codebase. They re-check dated claims, test unproven ones, settle contradictions, work through ideas nobody had time for, hunt siblings of past bugs, tests that can't fail, silent failures and dead code; every finding is checked by a second agent and every fix by a third. USE WHEN 'front run', 'front-run', 'use up my tokens', 'burn my remaining usage', 'my limit resets soon', 'tokens expire', or a deep clean-up sweep of a repo. Uses a very large number of tokens; run it only when the person asks."
---

# front-run: spend what's about to expire

**Not ready: do not run this skill (30 December 2026).** A review found it can lose work and go past its own spending limit. If someone asks for it, tell them this and stop.

Usage left at the reset is gone. This turns it into a branch of reviewed fixes and a report of what
is still true, what wasn't, and what only the owner can decide. Tokens are the thing to spend; the
owner's attention is not, so nothing reaches them unchecked.

You coordinate. `fr` is `bun <this skill's folder>/front-run.ts`, run inside the repo: it hands out
jobs, refuses results with no evidence, lands each fix as its own commit, and saves
as it goes. Agents do the reading, checking and fixing. When `fr` refuses, fix the cause it names.

Asking for a front-run is the go-ahead for a large swarm of agents and for the Workflow tool. It is
not a go-ahead to push, merge, deploy or message anyone, and no agent here does.

## Start

1. `fr start`. Before it, find out what the repo says must never be edited (applied migrations,
   versioned prompts, legal text, audit records) and pass each as `--protect <path>`. `--from
   origin/main` if the checkout is behind. `--only`, `--skip` and `--lanes` narrow it when asked.
   If a run is already open, it resumes.
2. Read the plan's usage (in the Claude desktop app, `mcp__ccd_session_mgmt__get_usage`; elsewhere
   ask the owner for the numbers from `/usage`) and pass every window that covers the model in use:
   `fr pace --window "weekly,21,2027-01-05T01:00:00Z,168" --window "5-hour,40,<resets at>,5"`.

`pace` races a window that is close to its reset up to 97%. For any other window it leaves room for
the owner's usual use, and says STOP when nothing is spare. Tell the owner in one line which it is.
If they want the window emptied however far off the reset is, that's `--all`. Add `--paid-overflow`
when paid extra usage is switched on: it stops at 90%, since agents already running overshoot and
past the limit each token costs money. Never switch paid usage on.

## Run

Repeat until `pace` says STOP or `next` says DRY:

- `fr next --n <three times the agents pace gave>` prints one JSON line. Pass it unchanged as
  `args` (an object, not a string) to the Workflow tool, with
  `scriptPath: <this skill's folder>/front-run.workflow.js`. One workflow runs up to 16 agents at a
  time, so for more, call `next` again and start a second and third beside it.
- When a wave ends, `fr next --ended <its number>` takes back the jobs that died and hands out the
  next. While waves run, read usage and `fr pace` about every ten minutes; the second reading sets
  the speed.
- No Workflow tool: start that many subagents yourself, each told to run
  `fr work <job> --repo <path>` and do what it prints. In Codex these are native subagents.

Don't read the findings as they come in; `fr board` is enough. Jobs nearest to finished go out
first, so whenever the window closes, most of what was started is done. If it closes on you,
`/front-run` after the reset picks up from the ledger.

## What the agents work on

| Lane | Looks for |
|---|---|
| claims | statements that were true on a date, and statements nothing ever proved, commands in the docs included |
| conflicts | two places that can't both be right, compared subject by subject across the repo |
| ideas | TODOs, stalled branches, open issues, unfinished plans, and the agents' own ideas |
| siblings | the mistake behind each past bug fix, still alive somewhere else |
| toothless | tests that still pass when the code is broken |
| silent | failures nobody would hear about |
| dead | code, flags, settings and dependencies nothing uses |

[lanes.md](lanes.md) holds the wording each agent gets; edit it to change a lane. A lane is read
again from another angle until a pass stops paying.

Each finding is checked by an agent that didn't find it, and the highest-stakes ones by two who
can't see each other's answer. A fix is one commit, reviewed by an agent told to reject it; what
fails review is reverted. An idea worth having is built on a branch of its own.

## Finish

`fr finish` writes the report and removes the worktrees (`--cut "<reason>"` if jobs are still out).
Then run the repo's full test suite once on the fixes branch: the fixes were tested one by one, not
together. If it fails, find the commit and revert it.

Tell the owner, in this order: what needs their decision, with your pick; what was fixed, the few
that matter most first, and the branch name; which ideas were built and how to try them; what
was checked and is still true, as a count; what was not covered. Give the usage before and after.
Open a pull request only if they ask.
