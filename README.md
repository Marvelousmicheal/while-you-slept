# While You Slept

**Flaky Test Night Crew** — a team of AI agents that hunts down and fixes flaky tests overnight, and only opens a pull request once SonarQube passes. You wake up to green CI and a morning report.

Built for the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) (WeMakeDevs × Sonar × Future AGI), December 17–23, 2026.

## The crew

| Agent | Job |
|---|---|
| **Scout** | Reruns the test suite to find tests that pass and fail inconsistently |
| **Diagnoser** | Reads the failures and works out the likely cause: timing, shared state, test order, network |
| **Fixer** | Hands each fix to Tirion to write the code change |
| **Gatekeeper** | Runs SonarQube on the change; a PR opens only if the quality gate passes |

Every step is checkpointed, so if the run is stopped it resumes from the last saved step without redoing work. At the end of the night it writes a plain-English morning report: what it found, what it fixed, and what still needs a human.

## Built with

- [Tirion](https://www.tirioncode.com) by Sonar: main build tool, connected to SonarQube Cloud
- [Omega](https://github.com/future-agi/omega) by Future AGI: runs the agent team overnight
- [SonarQube Cloud](https://sonarcloud.io): quality gate on every change
- Claude Code: planning and scaffolding help

## Status

Work in progress. Setup and run instructions will be added as the project takes shape.
