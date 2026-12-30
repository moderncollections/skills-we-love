---
name: front-run
description: "Races a usage-limit reset: spends the tokens you would otherwise lose on swarms of agents that clean up a codebase. They re-check dated claims, test unproven ones, settle contradictions, work through ideas nobody had time for, hunt siblings of past bugs, tests that can't fail, silent failures and dead code; every finding is checked by a second agent and every fix by a third. USE WHEN 'front run', 'front-run', 'use up my tokens', 'burn my remaining usage', 'my limit resets soon', 'tokens expire', or a deep clean-up sweep of a repo. Uses a very large number of tokens; run it only when the person asks."
---

# front-run: spend what's about to expire

Usage left at the reset is gone. This turns it into a branch of reviewed fixes and a report of what
is still true, what wasn't, and what only the owner can decide. Tokens are the thing to spend; the
owner's attention is not, so whatever reaches them unchecked is listed as unchecked.

You coordinate. `fr` is `bun <this skill's folder>/front-run.ts`, run inside the repo: it hands out
jobs, refuses results with no evidence, lands each fix as its own commit, and saves as it goes.
Its flags are strict: a misspelt one is refused. It needs git 2.40 or newer. Agents do the reading,
checking and fixing. When `fr` refuses, fix the cause it names.

Asking for a front-run is the go-ahead for a large swarm of agents and for the Workflow tool. It is
not a go-ahead to push, merge, deploy or message anyone, and no agent here does.

## Start

1. `fr start`. Before it, find out what the repo says must never be edited (applied migrations,
   versioned prompts, legal text, audit records) and pass them as `--protect <path>...`. `--from
   origin/main` if the checkout is behind. `--only`, `--skip` and `--lanes` narrow it when asked.
   If a run is already open, it resumes, and only `--protect` can be added.
2. Commands from the repo run through `fr try`, with no network and writes only in the job's
   worktree and a temp folder, and agents commit with `fr commit`, which runs no hooks. The program
   boxes what is run through it; that agents use it is an instruction they could ignore, not a lock,
   and a boxed command can still read what you can read. Inside an agent's sandbox `try` can't make
   its box and says to run that one command with the sandbox switched off. Two choices are the
   owner's alone, given to `start`: `--allow "<first words>"` runs a command outside any box, and
   `--outer-box` accepts the sandbox already there in place of one. `start` also refuses a filter in git
   config (other than git-lfs) that the files go through; only the owner accepts one, with
   `--allow-filter <name>`.
3. Read the plan's usage (in the Claude desktop app, `mcp__ccd_session_mgmt__get_usage`; elsewhere
   ask the owner for the numbers from `/usage`) and pass every window that covers the model in use:
   `fr pace --window "weekly,21,<resets at>,168" --window "5-hour,40,<resets at>,5" --extra-usage off`.
   `--extra-usage` says whether paid usage past the limit is switched on. Never switch it on.

`pace` races a window that is close to its reset up to 97% (90% with extra usage on). For any
other window it leaves room for the owner's usual use (early in a long window, at least an even
share of it, since there is little to judge by), and says STOP when nothing is spare. It says
how many jobs may be out at once; that is an estimate, and running agents can overshoot. Tell the
owner in one line which it is. If they want the window emptied however far off the reset is, and
nothing kept for them in it or in any shorter one, that's `--all`, with `--race <its name>` when
another window resets first.

## Run

Repeat until `pace` says STOP or `next` says DRY:

- `fr next --n <three times the agents pace gave>` prints a line and then the JSON. Pass the JSON
  unchanged as `args` (an object, not a string) to the Workflow tool, with
  `scriptPath: <this skill's folder>/front-run.workflow.js`. One workflow runs up to 16 agents at a
  time, so for more, call `next` again and start a second and third beside it.
- `next` needs a reading under 20 minutes old, so read usage and `fr pace` about every ten minutes.
- When a wave ends, `fr next --ended <its number>` takes back the jobs that died and hands out the
  next. Resuming in a new session, use `--ended all`: the old agents are gone.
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

The fixes were tested one by one, not together. BEFORE `finish`, run the repo's full test suite
on the fixes branch: `fr try fixes --minutes 60 -- <the suite>`. If it can't run boxed, run it
directly in the fixes worktree only if the owner allowed that. Then record it:
`fr suite --passed|--failed --note "<command and what it printed>"`. Remove anything you linked or
created there first. If it fails, find the finding behind it, `fr take-out <F1> --why "<why>"` (not
`git revert`, which runs the repo's hooks) and run the suite again; the report lists it as taken out.

Then `fr finish` writes the report and removes the worktrees. It refuses while anything is left to
do or the suite's last run on the branch failed; `--cut "<reason>"` closes early. With jobs still
out, stop the workflow first, then add `--ended all`. Unfinished work an agent left behind is committed to branches `front-run/<run>/left-*`;
a worktree holding ignored files that can't be rebuilt stays where it is. The report lists both.

Tell the owner, in this order: whether the suite passed; what needs their decision, with your pick;
what was fixed, the few that matter most first, and the branch name; which ideas were built and how
to try them; what was checked and is still true, as a count; what was not checked or not covered;
any leftover branches and any stash entry the report says has gone. Give the usage before and after. Open a pull request only if they ask.
