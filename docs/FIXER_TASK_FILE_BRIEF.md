# Fixer task file brief: never put the task text on the command line

## The bug

In a real run the Fixer handed Tirion a color-contrast issue whose selector is `a[href$="ConfsTech"]`. The task text went into argv as `--prompt "<task>"`. Omega's `LocalSandbox` command allowlist guard (`sandbox-allowlist-guard` in `@future-agi/omega-core`) checks every argument for shell hazards and refused to launch: "Sandbox command is not in commandAllowlist: an array subscript holding an expansion is evaluated as arithmetic, which runs code". Tirion never started (failed in 4 ms), both attempts were used up, and the issue went to `needs_human` with a crew error as the reason.

## What to change

1. **Task in a file.** The Fixer writes each attempt's task to `runs/<date>/fixer/<group slug>.attempt-<n>.task.md` (ignored like the rest of `fixer/`) and runs Tirion with `--prompt @<absolute path>`. Tirion reads relative and absolute `@path` prompts; use an absolute path. No task text, selector or HTML snippet ever appears in argv.
2. **Keep argv boring.** Check the remaining args (folder, profile, model, path) with Omega's exported `allowlistValueHazard` / `allowlistProgramArgumentHazard` before launching; if one is flagged, fail the attempt with a clear crew error instead of launching.
3. **A launch refusal is not a failed fix.** When the subagent never started (the sandbox refused the command, or the command was not found), do not use up an attempt and do not mark the issue `needs_human`. Put the group back to `assigned` with the reason, log `fixer.launch_failed` at error level, and move on, the way a usage limit is handled.

## Tests and checks

Unit tests: the command uses `--prompt @<abs path>` and the file holds the task; a task containing `$`, backticks, `$(...)`, `a[href$="x"]` and newlines never reaches argv; a flagged argument fails before launch; a sandbox refusal keeps the group `assigned` without using an attempt. Mock the subagent runner. `pnpm test`, `pnpm typecheck` and `pnpm lint` must pass. Follow the comment rule in `docs/TIRION_KICKOFF.md`.

Commit in small steps with clear messages ending with:
`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
Do not push.
