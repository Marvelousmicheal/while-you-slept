import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Ledger } from "../src/ledger/schema.js";
import { newLedger } from "../src/ledger/store.js";
import { emptyTargetRecord, upsertIssue } from "../src/ledger/transitions.js";
import { runPaths } from "../src/run/runDir.js";
import { completeLines, MAX_MESSAGE_LENGTH, parseLogLine, parseLogText } from "../src/watch/logEntries.js";
import { RunReader } from "../src/watch/reader.js";
import { average, buildView, parseLedgerText, runStatus, targetSteps } from "../src/watch/view.js";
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
    });
    expect(parseLogLine(logLine("run.resumed"))?.highlight).toBe("resume");
    expect(parseLogLine(logLine("omega.resume"))?.highlight).toBe("resume");
    expect(parseLogLine(logLine("omega.handoff"))?.highlight).toBe("handoff");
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
    expect(view.summary).toEqual({ sites: 1, pagesAudited: 2, pagesTotal: 3, issues: 2, prsOpened: 1, needsHuman: 0 });
    expect(view.targets[0]).toMatchObject({
      name: "site",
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
    expect(view.issues.map((i) => [i.rule, i.state, i.pageCount, i.prUrl])).toEqual([
      ["image-alt", "found", 2, null],
      ["seo-title", "pr_opened", 1, "https://github.com/o/r/pull/1"],
    ]);
    expect(view.reportAvailable).toBe(true);
  });

  it("is empty but valid before the ledger exists", () => {
    const view = buildView("2026-12-17", undefined, NO_FILES, QUIET);
    expect(view).toMatchObject({ runId: "2026-12-17", startedAt: null, status: "idle", targets: [], issues: [] });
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
    expect(reader.view().summary.issues).toBe(2);

    writeFileSync(paths.ledger, text.slice(0, 200));
    await reader.refresh();
    expect(reader.view().summary.issues).toBe(2);

    writeFileSync(paths.ledger, JSON.stringify(newLedger("2026-12-17", NOW)));
    await reader.refresh();
    expect(reader.view().summary.issues).toBe(0);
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
