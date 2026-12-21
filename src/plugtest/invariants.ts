import { groupProblems } from "../ledger/problems.js";
import type { Issue, Ledger } from "../ledger/schema.js";
import { canTransition } from "../ledger/transitions.js";
import { BASE_BRANCH } from "../vcs/git.js";
import type { KillLoopResult } from "./killLoop.js";
import { MOMENT_LABELS } from "./planner.js";

export interface BranchCommits {
  branch: string;
  /** Subjects of the commits made during the test, ahead of main. */
  newSubjects: string[];
}

export interface RepoState {
  branch: string;
  status: string;
  locks: string[];
  /** Fix branches made during the test. */
  newBranches: string[];
  commits: BranchCommits[];
}

/** A string says why the evidence could not be collected, which fails its invariant. */
export type Collected<T> = T | string;

export interface Evidence extends KillLoopResult {
  target: string;
  repo: Collected<RepoState>;
  leftovers: Collected<string[]>;
  /** Null without `--allow-prs`. */
  prs: Collected<{ branch: string; urls: string[] }[]> | null;
}

export interface Invariant {
  name: string;
  pass: boolean;
  detail: string;
}

function invariant(name: string, problems: readonly string[], detail: string): Invariant {
  return problems.length === 0 ? { name, pass: true, detail } : { name, pass: false, detail: problems.join("; ") };
}

function collected<T>(name: string, value: Collected<T>, check: (value: T) => Invariant): Invariant {
  return typeof value === "string" ? { name, pass: false, detail: `could not check: ${value}` } : check(value);
}

function killsHappened({ kills, missed }: Evidence): Invariant {
  return invariant("every planned kill happened", missed.map((moment) => `no kill ${MOMENT_LABELS[moment]}`), `${kills.length} kills`);
}

function lastRunFinished({ exitCode, timedOut }: Evidence): Invariant {
  const problem = timedOut ? "it did not finish in time" : `it ended with exit code ${exitCode ?? "none"}`;
  return invariant("the last run finished by itself", exitCode === 0 ? [] : [problem], "exit code 0");
}

function killsResumed({ kills }: Evidence): Invariant {
  const lost = kills.filter((kill) => !kill.resume?.message.startsWith("resumed at "));
  return invariant("every kill is followed by a run.resumed line naming where it resumed", lost.map((kill) => `nothing after the kill at ${kill.at}`), `${kills.length} resumes`);
}

function badMoves(issue: Issue): string[] {
  return issue.history.flatMap(({ state }, i) => {
    const before = issue.history[i - 1]?.state;
    if (before === undefined) return state === "found" ? [] : [`${issue.id} starts at ${state}`];
    return canTransition(before, state) ? [] : [`${issue.id} moved from ${before} to ${state}`];
  });
}

/** The earlier history must be the start of the later one, or a finished step was undone or forgotten. */
function rewound(before: Issue, after: Issue): boolean {
  return JSON.stringify(after.history.slice(0, before.history.length)) !== JSON.stringify(before.history);
}

function changesBetween(earlier: Ledger, later: Ledger): { lost: string[]; rewound: string[] } {
  const after = new Map(later.issues.map((issue) => [issue.id, issue]));
  const kept = earlier.issues.flatMap((issue) => {
    const match = after.get(issue.id);
    return match ? [{ before: issue, after: match }] : [];
  });
  return {
    lost: earlier.issues.filter((issue) => !after.has(issue.id)).map((issue) => `${issue.id} (${issue.rule}) was lost`),
    rewound: kept.filter((pair) => rewound(pair.before, pair.after)).map((pair) => `${pair.before.id} lost part of its history`),
  };
}

function issueChecks({ ledgers }: Evidence): Invariant[] {
  const [moves, lost] = ["no issue moved backwards in a way the transitions do not allow", "no issue is lost"];
  const last = ledgers.at(-1);
  if (!last) return [moves, lost].map((name) => ({ name, pass: false, detail: "no ledger was written" }));
  const steps = ledgers.slice(1).map((ledger, i) => changesBetween(ledgers[i] ?? ledger, ledger));
  const count = `${last.issues.length} issues`;
  return [
    invariant(moves, [...last.issues.flatMap((issue) => badMoves(issue)), ...steps.flatMap((step) => step.rewound)], count),
    invariant(lost, steps.flatMap((step) => step.lost), count),
  ];
}

export function ledgerBranches(ledger: Ledger | undefined, target: string): string[] {
  const branches = ledger?.issues.filter((issue) => issue.target === target).map((issue) => issue.branch) ?? [];
  return [...new Set(branches.filter((branch) => branch !== null))];
}

function oneBranchPerGroup({ ledgers, target }: Evidence, repo: RepoState): Invariant {
  const last = ledgers.at(-1);
  const groups = groupProblems(last?.issues ?? []).map(({ key, issues }) => ({ key, branches: new Set(issues.flatMap((issue) => issue.branch ?? [])) }));
  const known = ledgerBranches(last, target);
  return invariant(
    "no group has two branches",
    [
      ...groups.filter(({ branches }) => branches.size > 1).map(({ key, branches }) => `${key} has ${[...branches].join(" and ")}`),
      ...repo.newBranches.filter((branch) => !known.includes(branch)).map((branch) => `${branch} belongs to no group`),
    ],
    `${groups.length} groups, ${known.length} branches`,
  );
}

function noDuplicateCommits({ commits }: RepoState): Invariant {
  const problems = commits.flatMap(({ branch, newSubjects }) => {
    const twice = newSubjects.filter((subject, i) => newSubjects.indexOf(subject) !== i);
    return [...new Set(twice)].map((subject) => `${branch} has "${subject}" more than once`);
  });
  return invariant("no branch has a duplicated commit", problems, `${commits.length} branches`);
}

function repoIsClean({ branch, status, locks }: RepoState): Invariant {
  const problems = [
    ...(branch === BASE_BRANCH ? [] : [`it is on ${branch}`]),
    ...(status === "" ? [] : [`changed files: ${status.replaceAll("\n", ", ")}`]),
    ...locks.map((path) => `stray lock ${path}`),
  ];
  return invariant(`the target repo ends on ${BASE_BRANCH} with a clean tree and no stray git lock`, problems, "clean");
}

function repoChecks(evidence: Evidence): Invariant[] {
  const { repo } = evidence;
  if (typeof repo === "string") return [{ name: "the target repo is as it should be", pass: false, detail: `could not check: ${repo}` }];
  return [oneBranchPerGroup(evidence, repo), noDuplicateCommits(repo), repoIsClean(repo)];
}

function prChecks({ prs }: Evidence): Invariant[] {
  if (prs === null) return [];
  const name = "at most one PR per branch on the fork";
  return [
    collected(name, prs, (all) =>
      invariant(name, all.filter(({ urls }) => urls.length > 1).map(({ branch, urls }) => `${branch} has ${urls.join(" and ")}`), `${all.length} branches`),
    ),
  ];
}

export function checkInvariants(evidence: Evidence): Invariant[] {
  const noLeftovers = "no server or Chromium process from the crew is still running";
  return [
    killsHappened(evidence),
    killsResumed(evidence),
    lastRunFinished(evidence),
    ...issueChecks(evidence),
    ...repoChecks(evidence),
    collected(noLeftovers, evidence.leftovers, (left) => invariant(noLeftovers, left, "none")),
    ...prChecks(evidence),
  ];
}
