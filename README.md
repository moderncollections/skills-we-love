# Skills we love

Agent skills we use ourselves at [Modern Collections](https://moderncollections.io), cleaned up so
anyone can run them. They work in Claude Code and the Claude desktop app; where a skill also runs
in Codex, its folder says how.

| Skill | What it does |
|---|---|
| [maximize](skills/maximize/SKILL.md) | Goes through all your open agent sessions, compares each with what you asked for, sends it the gaps, checks the replies, archives the finished ones, and brings back only what you must decide |
| [front-run](skills/front-run/SKILL.md) | Your usage limit is about to reset and there are tokens left. Spends them on swarms of agents that re-check old claims, settle contradictions, work through forgotten ideas and clean up the repo, on a branch you review |
| [thermo-nuclear-code-quality-review](skills/thermo-nuclear-code-quality-review/SKILL.md) | A very strict review of a change's structure: giant files, tangled conditions, needless layers. Written by [Cursor](https://github.com/cursor/plugins), copied unchanged |

## Install

Copy the folder you want into `~/.claude/skills/` (every project) or `.claude/skills/` (one project):

```sh
git clone https://github.com/moderncollections/skills-we-love.git
mkdir -p ~/.claude/skills
cp -R skills-we-love/skills/front-run ~/.claude/skills/
```

For Codex, copy it into `~/.codex/skills/` instead.

Then type `/front-run` in Claude Code, or `$front-run` in Codex. Read a skill before you run it: these
start other agents and run scripts on your machine.

`maximize` and `front-run` need [Bun](https://bun.sh), and `front-run` needs git 2.40 or newer.
`maximize` reads and messages your other sessions through the Claude desktop app's session tools, so
it needs the app, or Codex.

Both have been tested on a Mac only, `front-run` on practice repos without a full run by real agents,
and neither in a real Codex session. Start small: `/maximize preview`, or `/front-run` on a repo whose
work is pushed.

## What they will and won't do

- `front-run` uses a lot of tokens on purpose. It estimates what each agent costs and stops handing
  out work before your plan's limit, but agents already running can go a little past the estimate. It
  works on its own branches, and nothing in it pushes, merges or edits your checkout.
- `front-run` gives its agents a way to run your repo's commands with no network and no writes outside
  their own copy (macOS, or Linux with `bwrap`). Using it is an instruction to them, not a lock, and a
  boxed command can still read any file you can.
- `maximize` sends messages to your sessions as soon as you run it. Start with `/maximize preview`
  to see them first. Sessions stop at a draft pull request. Only `/maximize merge`, typed by you, lets
  them merge their own finished ones, and telling it, or a session, to hold off takes that back. It
  recognises a long list of ways to say so in English, not every one.
- `maximize` archives Claude sessions whose work is finished. It shows you the first ones and asks,
  then carries on for that run; say "don't archive" to stop it. You can reopen an archived session, but
  files Git ignores in its worktree can be gone for good. Sessions that are pinned, busy, waiting for
  you or on an open pull request stay.
- `maximize` can use OpenAI's Codex for its checks when your Claude usage is nearly gone. That sends
  session transcripts to OpenAI, so it asks you first.
- Both keep their records on your machine: `~/.maximize/` and `.git/front-run/`.

## Add a skill

One folder under `skills/`, named like the skill, with a `SKILL.md` that has a `name` and a
`description` saying when to use it. If someone else wrote it, keep their licence in the folder and
say where it came from. If it has a script, add a test and run `bun test`.

## Licence

[Apache 2.0](LICENSE), except folders that carry their own `LICENSE`.
