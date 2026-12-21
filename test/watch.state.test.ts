import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Ledger } from "../src/ledger/schema.js";
import { newLedger } from "../src/ledger/store.js";
import { alreadyProposedReason, emptyTargetRecord, upsertIssue } from "../src/ledger/transitions.js";
import { runPaths } from "../src/run/runDir.js";
import { completeLines, MAX_MESSAGE_LENGTH, parseLogLine, parseLogText, timelineMarker } from "../src/watch/logEntries.js";
import { ruleTitle } from "../src/watch/ruleTitles.js";
import { RunReader } from "../src/watch/reader.js";
import { average, buildTimeline, buildView, parseLedgerText, runStatus, targetSteps } from "../src/watch/view.js";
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
        impact: "serious", state: "found", elementCount: 4, pageCount: 4, sourceFile: "src/App.js", prUrl: null,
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
    const logMarkers = ["scout.done", "omega.handoff"].map((event) => timelineMarker(parseLogLine(logLine(event, { message: "scout finished" }))!)!);
    const handoff = { ...logMarkers[1]!, at: "2026-12-17T22:30:00.000Z" };
    const tooEarly = { ...logMarkers[0]!, at: "2026-12-17T21:00:00.000Z" };
    expect(buildTimeline(ledger, [logMarkers[0]!, handoff, tooEarly]).map((m) => [m.kind, m.target, m.label])).toEqual([
      ["stage", "site", "Scouted"],
      ["stage", "site", "Started"],
      ["handoff", "site", "Handoff: scout finished"],
      ["resume", null, "Resumed: resumed at issue 1 of 2"],
    ]);
    expect(buildTimeline(undefined, logMarkers)).toEqual([]);
  });

  it("turns only stage events and role handoffs into timeline markers", () => {
    const marker = (event: string, message: string) => timelineMarker(parseLogLine(logLine(event, { message }))!);
    expect(marker("audit.done", "2 a11y")?.label).toBe("Audited");
    expect(marker("omega.handoff", "input finished")).toBeUndefined();
    expect(marker("page.audited", "1/3")).toBeUndefined();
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
