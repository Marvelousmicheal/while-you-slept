# Pull-the-plug test: 2026-12-21

**PASS: all 9 invariants hold.**

- Target: confs.tech
- Pull requests: held (`--no-pr`)
- Started: 2026-12-21T11:44:41.833Z
- Ended: 2026-12-21T11:46:16.935Z

## Kills and resumes

1. 2026-12-21T11:44:46.482Z: killed with SIGKILL at a random moment
   - Last step logged: auditor: audit.start 10 of 10 pages left
   - Resume: 2026-12-21T11:44:48.558Z: resumed at issue 1 of 1, step: auditing (confs.tech: 0 of 10 pages audited), round 1, confs.tech turn 1
2. 2026-12-21T11:44:54.122Z: killed with SIGKILL during the audit
   - Last step logged: auditor: page.audited 1/10 /: 4 findings
   - Resume: 2026-12-21T11:44:56.253Z: resumed at issue 1 of 5, step: auditing (confs.tech: 1 of 10 pages audited), round 1, confs.tech turn 1
3. 2026-12-21T11:45:01.160Z: killed with SIGKILL at a random moment
   - Last step logged: auditor: page.audited 1/9 /javascript: 4 findings
   - Resume: 2026-12-21T11:45:03.234Z: resumed at issue 1 of 5, step: auditing (confs.tech: 2 of 10 pages audited), round 1, confs.tech turn 1
4. 2026-12-21T11:45:41.987Z: killed with SIGKILL while Tirion was running
   - Last step logged: fixer: tirion.start night-shift/confs.tech/robots-dac799: 1 issues, attempt 1
   - Resume: 2026-12-21T11:45:44.965Z: resumed at issue 1 of 5, step: fixing (confs.tech: audited), round 1, confs.tech turn 1
5. 2026-12-21T11:46:05.906Z: killed with SIGKILL during the Gatekeeper's build or re-audit
   - Last step logged: gatekeeper: gate.build.start npm run build
   - Resume: 2026-12-21T11:46:08.813Z: resumed at issue 1 of 5, step: verifying (confs.tech: audited), round 1, confs.tech turn 1

## Invariants

| Invariant | Result | Detail |
|---|---|---|
| every planned kill happened | pass | 5 kills |
| every kill is followed by a run.resumed line naming where it resumed | pass | 5 resumes |
| the last run finished by itself | pass | exit code 0 |
| no issue moved backwards in a way the transitions do not allow | pass | 5 issues |
| no issue is lost | pass | 5 issues |
| no group has two branches | pass | 4 groups, 4 branches |
| no branch has a duplicated commit | pass | 4 branches |
| the target repo ends on main with a clean tree and no stray git lock | pass | clean |
| no server or Chromium process from the crew is still running | pass | none |
