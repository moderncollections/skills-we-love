# Where this came from

Written by Cursor, not by us: `cursor-team-kit/skills/thermo-nuclear-code-quality-review` in
[cursor/plugins](https://github.com/cursor/plugins), MIT licensed (see `LICENSE`). `SKILL.md` is
byte-for-byte the upstream file at commit `af458a9b16b38f5777f6961c27cd628910380dfa`, copied
2026-12-30. Send fixes upstream; to update, copy the file again and change the commit here.

It only runs when you call it by name, because upstream sets `disable-model-invocation: true`.

What we learned running it, if you want it on every pull request:

- Run it on large diffs only (we use 300 changed lines, tests left out). On small ones it costs
  more than it finds.
- Review inline from the diff. One subagent per review cost us about 95k tokens each.
- Let only real bugs block a merge. Take the structural findings as suggestions.
