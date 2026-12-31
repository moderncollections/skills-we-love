# maximize in the Claude desktop app

## Which model does the work

Call `mcp__ccd_session_mgmt__get_usage` at the start and again before each round of pushes. Look
at every all-models window (weekly, and 5-hour when shown). Per-model windows don't count.

- All under 80%: readers and managers are `general-purpose` subagents with `model: "sonnet"`.
  Auditors are fresh read-only agents with `model: "opus"`. Don't use Codex.
- Any at 80% or more, or usage can't be read: start no Claude subagents. Run each reader, manager
  and auditor through the Codex CLI in Bash, in the background, if the owner has it. That sends
  session transcripts to another company, so ask the owner the first time in a run. Codex may need
  the shell sandbox off.
  `codex exec -m <a strong model> -c model_reasoning_effort=high -s read-only --skip-git-repo-check -C <folder> "<brief>" < /dev/null`.
  It can't call the session tools, so put the transcript path in the brief (`mx brief` does) and
  check PR state yourself. `mx words --all`, `mx brief` and `mx board` write nothing, so they work
  from its read-only sandbox.
- No Codex, the owner says no, or it fails or is out of quota: stop, `mx finish --cut`, and say which items were not reached
  and when the Claude window resets.

A model the owner names for the run replaces all of this.

## Listing and reading

- `mcp__ccd_session_mgmt__list_sessions` with `limit: 300`. A scheduled task can add hundreds of
  runs, and a lower limit pushes real sessions off the end. A large result is saved to a file:
  give that path to `mx sessions --file`. Otherwise write the JSON to your scratchpad first.
- `mx words <session>` prints what the owner typed, including messages sent mid-turn, which most
  readers miss. `list_events` often returns tool calls as stubs.
- `isRunning` goes false while a session waits on its own subagents. `state` says `working`.
  `needs_input` means a question or an approval is open in that chat: read it, and bring the
  question to the owner if their recorded words don't answer it.
- A session's last message can be stale. Check a PR with `gh pr view <n> --repo <slug> --json
  state,isDraft,mergeable,statusCheckRollup` before repeating it.

## Archiving

- `mcp__ccd_session_mgmt__archive_session`, one call per session, with the `reason` that
  `mx archive` printed and the row's `label` as `session`. List again first if the last list is more
  than a few minutes old: the script judges the list you gave it.
- Never pass "self", and never call `delete_session`. `unarchive_session` takes a mistake back.
- Runs of one scheduled task that `mx sessions` skipped have no item, so leave them.

## Managers and messages

- Start managers together in one message, named `mgr-<item>`. Resume one with `SendMessage` to
  that name. At most 20 subagents run at once.
- Only you message sessions: `SendMessage` with `to` set to the `local_…` id. A subagent's send
  goes out under your name and the reply comes back to you, not to it.
- "Delivered" means its turn started; "queued" means it reads the message after its current step;
  "not delivered" usually means the owner archived it: `mx sent <S> --failed "archived"`.
- Replies wake you as cross-session messages. End your turn while you wait; the run stays open.
  A session that dies never replies, so leave one background `sleep 1500` running while messages
  are out. When it ends, check the silent sessions with `get_session`, then start another.
