# Skills we love

Agent skills we use ourselves at [Modern Collections](https://moderncollections.io), cleaned up so
anyone can run them. They work in Claude Code and the Claude desktop app; where a skill also runs
in Codex, its folder says how.

> **Don't run `maximize` or `front-run` yet (30 December 2026).** A review found that `maximize` can
> tell a session to merge when you didn't say so, and that `front-run` can lose work and go past its
> own spending limit. We are fixing both, and this note goes when the fixes have been reviewed.
> `thermo-nuclear-code-quality-review` is not affected.

| Skill | What it does |
|---|---|
| [maximize](skills/maximize/SKILL.md) | Goes through all your open agent sessions, compares each with what you asked for, sends it the gaps, checks the replies, and brings back only what you must decide |
| [front-run](skills/front-run/SKILL.md) | Your usage limit is about to reset and there are tokens left. Spends them on swarms of agents that re-check old claims, settle contradictions, work through forgotten ideas and clean up the repo, on a branch you review |
| [thermo-nuclear-code-quality-review](skills/thermo-nuclear-code-quality-review/SKILL.md) | A very strict review of a change's structure: giant files, tangled conditions, needless layers. Written by [Cursor](https://github.com/cursor/plugins), copied unchanged |

## Install

Copy the folder you want into `~/.claude/skills/` (every project) or `.claude/skills/` (one project):

```sh
git clone https://github.com/moderncollections/skills-we-love.git
mkdir -p ~/.claude/skills
cp -R skills-we-love/skills/front-run ~/.claude/skills/
```

Then type `/front-run` in Claude Code. Read a skill before you run it: these start other agents and
run scripts on your machine.

`maximize` and `front-run` need [Bun](https://bun.sh). `maximize` reads and messages your other
sessions through the Claude desktop app's session tools, so it needs the app, or Codex.

## What they will and won't do

- `front-run` uses a lot of tokens on purpose. It paces itself against your plan's limit and stops
  before paid overage. It works on its own branches and never pushes, merges or edits your checkout.
- `maximize` sends messages to your sessions as soon as you run it. Start with `/maximize preview`
  to see them first. If you typed `/maximize` yourself, sessions may merge their own finished pull
  requests; say "don't merge" and they won't.
- Both keep their records on your machine: `~/.maximize/` and `.git/front-run/`.

## Add a skill

One folder under `skills/`, named like the skill, with a `SKILL.md` that has a `name` and a
`description` saying when to use it. If someone else wrote it, keep their licence in the folder and
say where it came from. If it has a script, add a test and run `bun test`.

## Licence

[Apache 2.0](LICENSE), except folders that carry their own `LICENSE`.
