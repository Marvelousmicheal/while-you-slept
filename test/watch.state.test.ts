import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Ledger } from "../src/ledger/schema.js";
import { newLedger } from "../src/ledger/store.js";
import { alreadyProposedReason, emptyTargetRecord, upsertIssue } from "../src/ledger/transitions.js";
import { runPaths } from "../src/run/runDir.js";
import { completeLines, finishedAt, MAX_MESSAGE_LENGTH, parseLogLine, parseLogText, storyOf, timelineMarker } from "../src/watch/logEntries.js";
import { ruleTitle } from "../src/watch/ruleTitles.js";
import { RunReader } from "../src/watch/reader.js";
import { average, buildTimeline, buildView, parseLedgerText, resumeLabel, runStatus, targetSteps } from "../src/watch/view.js";
import { candidate, page, tempDir } from "./helpers.js";

const NOW = "2026-12-17T22:00:00.000Z";
const NO_FILES = { screenshots: {}, reportAvailable: false };
const QUIET = { logUpdatedAt: null, now: Date.parse(NOW) };
const statuses = (steps: { status: string }[]) => steps.map((s) => s.status);

function sampleLedger(): Ledger {
  const ledger = newLedger("2026-12-17", NOW);
  const record = emptyTargetRecord("site");
  record.stage = "auditing";
  record.pages = [
    page("/", { audited: true, a11yScore: 90, seoScore: 80, screenshot: "screenshots/site/index.png" }),
    page("/about", { audited: true, a11yScore: 81, seoScore: null }),
    page("/blog"),
  ];
  record.siteChecks.robots = { ok: false, problems: ["no Sitemap line"] };
  ledger.targets.site = record;
  upsertIssue(ledger, candidate({ pages: ["/", "/about"] }), NOW);
  upsertIssue(ledger, candidate({ kind: "seo", rule: "seo-title", selector: "title" }), NOW);
  ledger.issues[1]!.state = "pr_opened";
  ledger.issues[1]!.prUrl = "https://github.com/o/r/pull/1";
  return ledger;
}

function logLine(event: string, extra: Record<string, unknown> = {}): string {
  return `${JSON.stringify({ ts: NOW, level: "info", agent: "auditor", target: "site", event, ...extra })}\n`;
}

function runFolder() {
  const paths = runPaths(tempDir(), "2026-12-17");
  mkdirSync(paths.dir, { recursive: true });
  return paths;
}

describe("log lines", () => {
  it("parses a crew log line and marks resumes and handoffs", () => {
    expect(parseLogLine(logLine("page.audited", { message: "1/3 /" }))).toEqual({
      ts: NOW,
      level: "info",
      agent: "auditor",
      target: "site",
      event: "page.audited",
      message: "1/3 /",
      highlight: null,
      bookkeeping: false,
      branch: null,
      story: { text: "Audited 1 page", kind: "pages", url: null },
    });
    expect(parseLogLine(logLine("run.resumed"))?.highlight).toBe("resume");
    expect(parseLogLine(logLine("omega.resume"))?.highlight).toBe("resume");
    expect(parseLogLine(logLine("omega.handoff"))?.highlight).toBe("handoff");
  });

  it("tells Omega's bookkeeping lines from the story of the night", () => {
    const bookkeeping = (event: string, message?: string) => parseLogLine(logLine(event, { message }))?.bookkeeping;
    for (const event of ["omega.checkpoint", "omega.step.started", "omega.handoff"]) expect(bookkeeping(event), event).toBe(true);
    expect(bookkeeping("omega.handoff", "output finished")).toBe(true);
    expect(bookkeeping("omega.handoff", "scout finished")).toBe(false);
    for (const event of ["run.started", "audit.done", "tirion.start", "gate.checked", "run.waiting", "run.resumed", "omega.resume", "omega.step.failed"]) {
      expect(bookkeeping(event, "text"), event).toBe(false);
    }
  });

  it("tells the night as one plain sentence per event that matters", () => {
    const say = (event: string, message = "", extra: Record<string, unknown> = {}) => parseLogLine(logLine(event, { message, ...extra }))?.story;
    const branch = "night-shift/site/robots-dac799";
    expect(say("run.started", "run 2026-12-21: confs.tech, thesvg")?.text).toBe("Started work on confs.tech, thesvg");
    expect(say("scout.done", "10 pages to audit")?.text).toBe("Found 10 pages to audit");
    expect(say("audit.done", "2 a11y and 3 SEO issues")?.text).toBe("Audit finished: 2 accessibility and 3 SEO issues");
    expect(say("tirion.start", `${branch}: 1 issues, attempt 1`, { branch })?.text).toBe("Tirion started fixing {fix}");
    expect(say("tirion.start", `${branch}: 1 issues, attempt 2`, { branch })?.text).toBe("Tirion started fixing {fix}, attempt 2");
    expect(say("tirion.finished", "succeeded in 15885 ms", { status: "succeeded" })?.text).toBe("Tirion finished {fix} in 16s");
    expect(say("tirion.finished", "failed in 900 ms", { status: "failed" })).toMatchObject({ kind: "problem" });
    expect(say("gate.checked", `${branch}: pass`, { pass: true })?.text).toBe("Build, tests and scope checks passed for {fix}");
    expect(say("gate.checked", `${branch}: tests failed`, { pass: false })).toEqual({ text: "Checks failed for {fix}: tests failed", kind: "problem", url: null });
    expect(say("gate.pr_opened", "https://github.com/o/r/pull/3", { branch })).toEqual({ text: "Opened {pr} for {fix}", kind: "plain", url: "https://github.com/o/r/pull/3" });
    expect(say("run.resumed", "resumed at issue 1 of 5, step: verifying (site: audited), round 1")).toEqual({
      text: "Picked up where it stopped, while checking a fix",
      kind: "resume",
      url: null,
    });
    expect(say("run.waiting", "waiting for the usage limit to reset at 05:10")?.kind).toBe("pause");
    expect(parseLogLine(logLine("fixer.pr_exists", { message: `${branch}: https://github.com/o/r/pull/1 is open` }))?.branch).toBe(branch);
  });

  it("tells the watch until the end of the night in plain sentences", () => {
    const say = (event: string, message = "", fields: Record<string, unknown> = {}) => storyOf(event, message, "info", fields)?.text;
    expect(say("patrol.started", "keeping watch until 06:30")).toBe("Keeping watch until 06:30");
    expect(say("patrol.resumed", "keeping watch until 06:30")).toBe("Still keeping watch until 06:30");
    expect(storyOf("patrol.waiting", "next check at 03:30", "info")).toEqual({ text: "Keeping watch, next check at 03:30", kind: "watch", url: null });
    expect(say("patrol.prs", "", { open: 4, merged: 0, closed: 0, unknown: 0 })).toBe("Checked 4 pull requests: all still open");
    expect(say("patrol.prs", "", { open: 1, merged: 0, closed: 0, unknown: 0 })).toBe("Checked 1 pull request: still open");
    expect(say("patrol.prs", "", { open: 2, merged: 1, closed: 0, unknown: 1 })).toBe("Checked 4 pull requests: 2 open, 1 merged, 1 could not be checked");
    expect(say("patrol.prs", "", { open: 0, merged: 0, closed: 0, unknown: 0 })).toBe("No pull requests to check yet");
    expect(say("patrol.unchanged", "", { target: "confs.tech" })).toBe("Main has not changed on confs.tech");
    expect(say("patrol.main_moved", "", { target: "thesvg" })).toBe("Main moved on thesvg, auditing again");
  });

  it("keeps the crew's plumbing out of the story, but never an error", () => {
    for (const event of ["run.programs", "run.keep_awake", "run.lock_taken_over", "round.start", "turn.start", "server.started", "omega.resume", "omega.handoff", "gate.done"]) {
      expect(storyOf(event, "pid 9958 /Users/me/bin/tirion", "info"), event).toBeNull();
    }
    expect(storyOf("omega.step.failed", "fixer: boom", "error")).toEqual({ text: "fixer: boom", kind: "problem", url: null });
    const night: [string, string][] = [
      ["run.resumed", "resumed at issue 1 of 5, step: fixing (site: audited), round 1, site turn 1"],
      ["audit.done", "2 a11y and 3 SEO issues"],
      ["tirion.start", "night-shift/site/robots-dac799: 1 issues, attempt 1"],
      ["tirion.finished", "succeeded in 15885 ms"],
      ["gate.checked", "night-shift/site/robots-dac799: pass"],
      ["report.written", "runs/2026-12-21/morning-report.md (1 passed checks, PR held)"],
      ["run.finished", "report: runs/2026-12-21/morning-report.md"],
    ];
    const sentences = night.map(([event, message]) => storyOf(event, message, "info")?.text ?? "");
    for (const sentence of sentences) expect(sentence).not.toMatch(/omega\.|night-shift\/|runs\/|\bms\b/);
  });

  it("finds the end of a run, unless a later start or resume reopened it", () => {
    const at = (event: string, ts: string) => ({ event, ts });
    const finished = at("run.finished", "2026-12-18T05:00:00.000Z");
    expect(finishedAt([at("run.started", NOW), finished, at("report.written", NOW)])).toBe(finished.ts);
    expect(finishedAt([finished, at("run.resumed", NOW)])).toBe(null);
    expect(finishedAt([at("page.audited", NOW)], finished.ts)).toBe(finished.ts);
    expect(finishedAt([])).toBe(null);
  });

  it("skips torn, foreign and blank lines and shortens long messages", () => {
    const text = `${logLine("a")}{"ts":"x","eve\n[1,2]\n\n${logLine("b", { message: "x".repeat(5000) })}`;
    const entries = parseLogText(text);
    expect(entries.map((e) => e.event)).toEqual(["a", "b"]);
    expect(entries[1]?.message).toHaveLength(MAX_MESSAGE_LENGTH);
  });

  it("uses only complete lines, even when a multi-byte character is cut", () => {
    const bytes = Buffer.from(`${logLine("a")}{"message":"caf\u00e9`);
    const cut = bytes.subarray(0, bytes.length - 1);
    const { text, consumed } = completeLines(cut);
    expect(text).toBe(logLine("a"));
    expect(consumed).toBe(Buffer.byteLength(logLine("a")));
    expect(completeLines(Buffer.from("no newline yet")).consumed).toBe(0);
  });
});

describe("dashboard view", () => {
  it("summarizes targets, scores, checks, issues and screenshots", () => {
    const view = buildView("2026-12-17", sampleLedger(), { screenshots: { site: ["index.png", "blog.png"] }, reportAvailable: true }, QUIET);
    expect(view.summary).toEqual({ sites: 1, pagesAudited: 2, pagesTotal: 3, problems: 2, elements: 2, fixed: 0, prsOpened: 1, needsHuman: 0 });
    expect(view.targets[0]).toMatchObject({
      name: "site",
      url: "http://localhost:1",
      stage: "auditing",
      a11yAverage: 86,
      seoAverage: 80,
      robots: { ok: false, problems: ["no Sitemap line"] },
      sitemap: null,
      screenshots: [
        { url: "/screenshots/site/index.png", label: "/" },
        { url: "/screenshots/site/blog.png", label: "blog.png" },
      ],
    });
    expect(view.problems.map((p) => [p.rules, p.title, p.state, p.elementCount, p.pageCount, p.prUrl])).toEqual([
      [["image-alt"], "Images without alt text", "found", 1, 2, null],
      [["seo-title"], "Title", "pr_opened", 1, 1, "https://github.com/o/r/pull/1"],
    ]);
    expect(view.reportAvailable).toBe(true);
  });

  it("shows a card for each of three targets, including one not started yet", () => {
    const ledger = sampleLedger();
    ledger.targets.thesvg = { ...emptyTargetRecord("thesvg"), stage: "audited", pages: [page("/icon/github", { audited: true, a11yScore: 89, seoScore: 92 })] };
    ledger.targets["kana-dojo"] = emptyTargetRecord("kana-dojo");
    const view = buildView("2026-12-17", ledger, NO_FILES, QUIET);
    expect(view.targets.map((t) => [t.name, t.stage])).toEqual([["site", "auditing"], ["thesvg", "audited"], ["kana-dojo", "pending"]]);
    expect(view.summary).toMatchObject({ sites: 3, pagesAudited: 3, pagesTotal: 4 });
  });

  it("counts a PR an earlier run opened as a PR on the dashboard", () => {
    const ledger = sampleLedger();
    const url = "https://github.com/o/r/pull/7";
    Object.assign(ledger.issues[0]!, { state: "pr_opened", prUrl: url, reason: alreadyProposedReason(url) });
    const view = buildView("2026-12-17", ledger, NO_FILES, QUIET);
    expect(view.summary).toMatchObject({ prsOpened: 2, needsHuman: 0 });
    expect(view.problems.find((p) => p.prUrl === url)?.state).toBe("pr_opened");
  });

  it("shows one card per problem, titled after its most severe rule", () => {
    const ledger = newLedger("2026-12-17", NOW);
    const sourceFile = { path: "src/App.js", confidence: "high" as const, matchedOn: ["app"] };
    upsertIssue(ledger, candidate({ kind: "seo", rule: "seo-title", impact: "minor", selector: "title", pages: ["/"], sourceFile }), NOW);
    for (const id of ["a", "b", "c"]) upsertIssue(ledger, candidate({ rule: "color-contrast", impact: "serious", selector: `#${id}`, pages: ["/", `/${id}`], sourceFile }), NOW);
    const view = buildView("2026-12-17", ledger, NO_FILES, QUIET);
    expect(view.summary).toMatchObject({ problems: 1, elements: 4 });
    expect(view.problems).toEqual([
      {
        id: "site src/App.js", target: "site", kinds: ["a11y", "seo"], rules: ["color-contrast", "seo-title"], title: "Low colour contrast",
        impact: "serious", state: "found", elementCount: 4, pageCount: 4, sourceFile: "src/App.js", prUrl: null, branch: null,
      },
    ]);
  });

  it("is empty but valid before the ledger exists", () => {
    const view = buildView("2026-12-17", undefined, NO_FILES, QUIET);
    expect(view).toMatchObject({ runId: "2026-12-17", startedAt: null, status: "idle", targets: [], problems: [], waitingForResetAt: null });
    expect(view.summary.sites).toBe(0);
  });

  it("shows each step as done, current, skipped or pending", () => {
    const ledger = sampleLedger();
    const record = ledger.targets.site!;
    const issue = ledger.issues[0]!;
    expect(statuses(targetSteps({ ...record, stage: "pending" }, []))).toEqual(["pending", "pending", "pending", "pending", "pending"]);
    expect(statuses(targetSteps({ ...record, stage: "scouted" }, []))).toEqual(["done", "pending", "pending", "pending", "pending"]);
    expect(statuses(targetSteps(record, [issue]))).toEqual(["done", "current", "pending", "pending", "pending"]);
    const fixing = { ...issue, state: "fixing" as const, history: [...issue.history, { state: "fixing" as const, at: NOW }] };
    expect(statuses(targetSteps({ ...record, stage: "audited" }, [fixing]))).toEqual(["done", "done", "current", "pending", "pending"]);
  });

  it("marks steps that never ran as skipped, not done, once the target is done", () => {
    const ledger = sampleLedger();
    const done = { ...ledger.targets.site!, stage: "done" as const };
    expect(statuses(targetSteps(done, ledger.issues))).toEqual(["done", "done", "skipped", "skipped", "done"]);
    const fixed = { ...ledger.issues[0]!, state: "pr_opened" as const, history: ["assigned", "fixing", "verifying", "pr_opened"].map((state) => ({ state: state as "fixing", at: NOW })) };
    expect(statuses(targetSteps(done, [fixed]))).toEqual(["done", "done", "done", "done", "done"]);
  });

  it("reports live, idle and finished", () => {
    const ledger = sampleLedger();
    const now = Date.parse(NOW);
    const justNow = new Date(now - 5_000).toISOString();
    const longAgo = new Date(now - 120_000).toISOString();
    expect(runStatus(ledger, { logUpdatedAt: justNow, now })).toEqual({ status: "live", finishedAt: null });
    expect(runStatus(ledger, { logUpdatedAt: longAgo, now })).toEqual({ status: "idle", finishedAt: null });
    expect(runStatus({ ...ledger, endedAt: longAgo }, { logUpdatedAt: justNow, now })).toEqual({ status: "finished", finishedAt: longAgo });
    const doneTarget = { ...ledger.targets.site!, stage: "done" as const, finishedAt: "2026-12-17T21:58:00.000Z" };
    const allDone = { ...ledger, targets: { site: doneTarget } };
    expect(runStatus(allDone, { logUpdatedAt: longAgo, now })).toEqual({ status: "finished", finishedAt: "2026-12-17T21:58:00.000Z" });
    expect(runStatus(allDone, { logUpdatedAt: justNow, now }).status).toBe("live");
    expect(runStatus(undefined, QUIET).status).toBe("idle");
  });

  it("shows a wait for the usage limit while the heartbeat goes on, and idle once it stops", () => {
    const resetsAt = "2026-12-18T02:00:00.000Z";
    const ledger: Ledger = { ...sampleLedger(), usageLimit: { hitAt: NOW, resetsAt, waitingUntil: "2026-12-18T02:02:00.000Z" } };
    const viewAfter = (minutes: number, shown = ledger) => {
      const { status, waitingForResetAt } = buildView("r", shown, NO_FILES, { logUpdatedAt: NOW, now: Date.parse(NOW) + minutes * 60_000 });
      return { status, waitingForResetAt };
    };
    expect(viewAfter(10)).toEqual({ status: "waiting", waitingForResetAt: resetsAt });
    expect(viewAfter(12)).toEqual({ status: "idle", waitingForResetAt: null });
    const over: Ledger = { ...ledger, usageLimit: { hitAt: NOW, resetsAt, waitingUntil: null } };
    expect(viewAfter(0, over)).toEqual({ status: "live", waitingForResetAt: null });
  });

  it("stays live between the heartbeats of the watch, even when every target is done", () => {
    const ledger = sampleLedger();
    Object.assign(ledger.targets.site!, { stage: "done", finishedAt: NOW });
    ledger.watch = { since: NOW, until: NOW, endedAt: null, nextPrCheckAt: NOW, nextMainCheckAt: NOW, prChecks: 0, mainChecks: 0, findings: [] };
    const statusAfter = (minutes: number) => runStatus(ledger, { logUpdatedAt: NOW, now: Date.parse(NOW) + minutes * 60_000 }).status;
    expect([5, 10, 12].map((minutes) => statusAfter(minutes))).toEqual(["live", "live", "finished"]);
  });

  it("gives the time of the last event once the run is no longer live", () => {
    const ledger = sampleLedger();
    const lastLogAt = "2026-12-17T22:02:17.000Z";
    const viewAt = (now: string) => buildView("r", ledger, NO_FILES, { logUpdatedAt: lastLogAt, lastLogAt, now: Date.parse(now) });
    expect(viewAt("2026-12-17T22:02:20.000Z")).toMatchObject({ status: "live", lastEventAt: null });
    expect(viewAt("2026-12-17T22:40:00.000Z")).toMatchObject({ status: "idle", lastEventAt: lastLogAt });
    expect(buildView("r", ledger, NO_FILES, QUIET).lastEventAt).toBe(NOW);
    ledger.resumes.push({ at: "2026-12-17T23:00:00.000Z", message: "resumed" });
    expect(viewAt("2026-12-18T01:00:00.000Z").lastEventAt).toBe("2026-12-17T23:00:00.000Z");
  });

  it("counts issues with a fix written as fixed, unless they ended with a human", () => {
    const ledger = sampleLedger();
    const through = (states: string[]) => states.map((state) => ({ state: state as "verifying", at: NOW }));
    ledger.issues[0]!.history = through(["found", "assigned", "fixing", "verifying"]);
    ledger.issues[0]!.state = "verifying";
    expect(buildView("r", ledger, NO_FILES, QUIET).summary.fixed).toBe(1);
    ledger.issues[0]!.state = "needs_human";
    expect(buildView("r", ledger, NO_FILES, QUIET).summary.fixed).toBe(0);
  });

  it("maps rule ids to plain titles", () => {
    expect(ruleTitle("seo-title-duplicate")).toBe("Duplicate page titles");
    expect(ruleTitle("color-contrast")).toBe("Low colour contrast");
    expect(ruleTitle("seo-twitter-card-missing")).toBe("Twitter card missing");
    expect(ruleTitle("some_new-rule")).toBe("Some new rule");
    expect(ruleTitle("-")).toBe("-");
  });

  it("builds the night timeline from the ledger and the log, oldest first", () => {
    const ledger = sampleLedger();
    ledger.targets.site!.startedAt = "2026-12-17T22:00:01.000Z";
    ledger.resumes.push({ at: "2026-12-17T23:00:00.000Z", message: "resumed at issue 1 of 2" });
    const logMarkers = ["scout.done", "gate.pr_opened"].map((event) => timelineMarker(parseLogLine(logLine(event, { message: "x" }))!)!);
    const opened = { ...logMarkers[1]!, at: "2026-12-17T22:30:00.000Z" };
    const tooEarly = { ...logMarkers[0]!, at: "2026-12-17T21:00:00.000Z" };
    expect(buildTimeline(ledger, [logMarkers[0]!, opened, tooEarly]).map((m) => [m.kind, m.target, m.label])).toEqual([
      ["stage", "site", "Scouted"],
      ["stage", "site", "Started"],
      ["stage", "site", "PR opened"],
      ["resume", null, "Resumed after a restart"],
    ]);
    expect(buildTimeline(undefined, logMarkers)).toEqual([]);
  });

  it("puts progress and pauses on the timeline, but not Omega's handoffs", () => {
    const marker = (event: string, message: string) => timelineMarker(parseLogLine(logLine(event, { message }))!);
    expect(marker("audit.done", "2 a11y")?.label).toBe("Audited");
    expect(marker("run.waiting", "waiting")).toMatchObject({ kind: "pause", label: "Paused for the usage limit" });
    expect(marker("patrol.started", "keeping watch until 06:30")).toMatchObject({ kind: "stage", target: null, label: "Keeping watch until 06:30" });
    for (const event of ["patrol.waiting", "patrol.resumed", "patrol.prs"]) expect(marker(event, "x"), event).toBeUndefined();
    expect(marker("omega.handoff", "scout finished")).toBeUndefined();
    expect(marker("page.audited", "1/3")).toBeUndefined();
  });

  it("marks a wait once, however many heartbeats it logs", () => {
    const ledger = sampleLedger();
    const pause = (minute: number) => ({ at: `2026-12-17T22:${String(minute).padStart(2, "0")}:00.000Z`, kind: "pause" as const, target: null, label: "Paused" });
    const resumed = { at: "2026-12-17T22:35:00.000Z", kind: "stage" as const, target: "site", label: "Audited" };
    expect(buildTimeline(ledger, [pause(10), pause(20), pause(30), resumed, pause(40)]).map((m) => [m.kind, m.at.slice(14, 16)])).toEqual([
      ["pause", "10"],
      ["stage", "35"],
      ["pause", "40"],
    ]);
  });

  it("labels resumes with the step they picked up in", () => {
    expect(resumeLabel("resumed at issue 1 of 5, step: auditing (site: 2 of 10 pages audited), round 1, site turn 1")).toBe(
      "Resumed during the audit, 2 of 10 pages",
    );
    expect(resumeLabel("resumed at issue 1 of 5, step: verifying (site: audited), round 1")).toBe("Resumed during the checks");
    expect(resumeLabel("resumed at issue 1 of 2")).toBe("Resumed after a restart");
  });

  it("averages only known scores", () => {
    expect(average([null, null])).toBeNull();
    expect(average([90, null, 81])).toBe(86);
  });

  it("rejects torn or invalid ledger text", () => {
    const text = JSON.stringify(sampleLedger());
    expect(parseLedgerText(text)?.runId).toBe("2026-12-17");
    expect(parseLedgerText(text.slice(0, text.length / 2))).toBeUndefined();
    expect(parseLedgerText('{"version":2}')).toBeUndefined();
    expect(parseLedgerText("")).toBeUndefined();
  });
});

describe("RunReader", () => {
  it("copes with a run folder that has no files yet", async () => {
    const reader = new RunReader(runPaths(tempDir(), "2026-12-17"));
    expect(await reader.refresh()).toEqual([]);
    expect(reader.view().targets).toEqual([]);
    expect(reader.logUpdatedAt).toBeNull();
  });

  it("keeps the last good ledger when the file becomes half-written or vanishes", async () => {
    const paths = runFolder();
    const text = JSON.stringify(sampleLedger());
    writeFileSync(paths.ledger, text);
    const reader = new RunReader(paths);
    await reader.refresh();
    expect(reader.view().summary.problems).toBe(2);

    writeFileSync(paths.ledger, text.slice(0, 200));
    await reader.refresh();
    expect(reader.view().summary.problems).toBe(2);

    writeFileSync(paths.ledger, JSON.stringify(newLedger("2026-12-17", NOW)));
    await reader.refresh();
    expect(reader.view().summary.problems).toBe(0);
  });

  it("reads only new complete log lines and finishes a torn line once it is written", async () => {
    const paths = runFolder();
    writeFileSync(paths.log, logLine("one"));
    const reader = new RunReader(paths, 2);
    expect((await reader.refresh()).map((e) => e.event)).toEqual(["one"]);
    expect(reader.logUpdatedAt).not.toBeNull();

    const two = logLine("two");
    appendFileSync(paths.log, two.slice(0, 10));
    expect(await reader.refresh()).toEqual([]);
    appendFileSync(paths.log, `${two.slice(10)}${logLine("three")}`);
    expect((await reader.refresh()).map((e) => e.event)).toEqual(["two", "three"]);
    expect(reader.recent().map((e) => e.event)).toEqual(["two", "three"]);
    expect(reader.view(Date.now() + 3_600_000).lastEventAt).toBe(NOW);
  });

  it("starts over when the log is replaced by a shorter file", async () => {
    const paths = runFolder();
    writeFileSync(paths.log, logLine("one") + logLine("two"));
    const reader = new RunReader(paths);
    await reader.refresh();
    writeFileSync(paths.log, logLine("new"));
    expect((await reader.refresh()).map((e) => e.event)).toEqual(["new"]);
  });

  it("shows an old run as finished when only its log says run.finished", async () => {
    const paths = runFolder();
    writeFileSync(paths.ledger, JSON.stringify(sampleLedger()));
    writeFileSync(paths.log, logLine("run.started") + logLine("run.finished"));
    const reader = new RunReader(paths);
    await reader.refresh();
    expect(reader.view(Date.parse(NOW))).toMatchObject({ status: "finished", finishedAt: NOW, endedAt: null });
    appendFileSync(paths.log, logLine("run.resumed"));
    await reader.refresh();
    expect(reader.view(Date.parse(NOW)).status).toBe("live");
  });

  it("lists screenshots per target and notices the morning report", async () => {
    const paths = runFolder();
    writeFileSync(paths.ledger, JSON.stringify(sampleLedger()));
    mkdirSync(join(paths.screenshots, "site"), { recursive: true });
    writeFileSync(join(paths.screenshots, "site", "index.png"), "png");
    writeFileSync(join(paths.screenshots, "site", "notes.txt"), "not an image");
    writeFileSync(join(paths.screenshots, "site", ".index.png.tmp"), "temp");
    writeFileSync(paths.report, "# Morning report\n");
    const reader = new RunReader(paths);
    await reader.refresh();
    const view = reader.view();
    expect(view.targets[0]?.screenshots).toEqual([{ url: "/screenshots/site/index.png", label: "/" }]);
    expect(view.reportAvailable).toBe(true);
  });
});
