import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { newLedger } from "../src/ledger/store.js";
import { runPaths } from "../src/run/runDir.js";
import { chooseWatchRun, parsePort, startWatch, type RunningWatch } from "../src/watch/index.js";
import { imageContentType, resolveInside, screenshotPath } from "../src/watch/safePath.js";
import { sseMessage } from "../src/watch/sse.js";
import { tempDir } from "./helpers.js";

describe("sseMessage", () => {
  it("formats an event with JSON data and an optional id", () => {
    expect(sseMessage("state", { a: 1 })).toBe('event: state\ndata: {"a":1}\n\n');
    expect(sseMessage("log", ["x"], 7)).toBe('id: 7\nevent: log\ndata: ["x"]\n\n');
  });

  it("keeps newlines inside strings escaped on one data line", () => {
    const message = sseMessage("log", { message: "two\nlines" });
    expect(message.split("\n").filter((line) => line.startsWith("data: "))).toHaveLength(1);
    expect(JSON.parse(message.split("data: ")[1] ?? "")).toEqual({ message: "two\nlines" });
  });

  it("rejects event names that could break the stream", () => {
    expect(() => sseMessage("state\ndata: x", {})).toThrow(/Invalid SSE event name/);
    expect(() => sseMessage("", {})).toThrow();
  });
});

describe("screenshot path safety", () => {
  const root = resolve("/runs/2026-12-17/screenshots");

  it("maps a screenshot URL to a file inside the folder", () => {
    expect(screenshotPath(root, "confs.tech/index.png")).toBe(join(root, "confs.tech", "index.png"));
    expect(screenshotPath(root, "confs.tech/pages%20about.PNG")).toBe(join(root, "confs.tech", "pages about.PNG"));
  });

  it("rejects traversal, absolute paths, null bytes, bad escapes and other file types", () => {
    for (const bad of ["../ledger.json", "..%2F..%2Fsecret.png", "%2E%2E/x.png", "/etc/x.png", "%2Fetc%2Fx.png", "a%00.png", "%E0%A4%A.png", "site/ledger.json", "", "site"]) {
      expect(screenshotPath(root, bad), bad).toBeUndefined();
    }
  });

  it("never accepts the folder itself", () => {
    expect(resolveInside(root, ".")).toBeUndefined();
    expect(resolveInside(root, "a/../../screenshots-other/x.png")).toBeUndefined();
  });

  it("knows image content types", () => {
    expect(imageContentType("a.png")).toBe("image/png");
    expect(imageContentType("a.JPG")).toBe("image/jpeg");
    expect(imageContentType("a.svg")).toBeUndefined();
  });
});

describe("watch options", () => {
  it("parses ports", () => {
    expect(parsePort("4200")).toBe(4200);
    for (const bad of ["0", "70000", "42a", "", "-1"]) expect(() => parsePort(bad)).toThrow(/Invalid port/);
  });

  it("picks the newest run or checks the one given", () => {
    const runsDir = tempDir();
    expect(() => chooseWatchRun(runsDir)).toThrow(/No runs/);
    for (const id of ["2026-12-16", "2026-12-17"]) {
      mkdirSync(join(runsDir, id));
      writeFileSync(join(runsDir, id, "ledger.json"), "{}");
    }
    expect(chooseWatchRun(runsDir)).toBe("2026-12-17");
    expect(chooseWatchRun(runsDir, "2026-12-16")).toBe("2026-12-16");
    expect(() => chooseWatchRun(runsDir, "../etc")).toThrow(/Invalid run id/);
    expect(() => chooseWatchRun(runsDir, "2026-01-01")).toThrow(/No run folder/);
  });
});

describe("watch server", () => {
  let watch: RunningWatch | undefined;
  afterEach(async () => {
    await watch?.close();
    watch = undefined;
  });

  async function serveRun(): Promise<{ watch: RunningWatch; runsDir: string }> {
    const runsDir = tempDir();
    const paths = runPaths(runsDir, "2026-12-17");
    mkdirSync(join(paths.screenshots, "site"), { recursive: true });
    writeFileSync(paths.ledger, JSON.stringify(newLedger("2026-12-17", "2026-12-17T22:00:00.000Z")));
    writeFileSync(paths.log, `${JSON.stringify({ ts: "2026-12-17T22:00:01.000Z", agent: "crew", event: "run.started" })}\n`);
    writeFileSync(join(paths.screenshots, "site", "index.png"), "png-bytes");
    writeFileSync(join(runsDir, "secret.png"), "secret");
    symlinkSync(join(runsDir, "secret.png"), join(paths.screenshots, "site", "link.png"));
    watch = await startWatch({ runsDir, port: 0, pollMs: 50 });
    return { watch, runsDir };
  }

  it("serves the page, screenshots and the first events, on 127.0.0.1 only", async () => {
    const { watch, runsDir } = await serveRun();
    expect(watch.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);

    const page = await fetch(watch.url);
    expect(page.headers.get("content-type")).toMatch(/text\/html/);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(await page.text()).toContain("<h1>While You Slept</h1>");

    for (const script of ["dashboard.js", "model.js"]) {
      expect((await fetch(`${watch.url}${script}`)).headers.get("content-type"), script).toMatch(/text\/javascript/);
    }

    const shot = await fetch(`${watch.url}screenshots/site/index.png`);
    expect(shot.headers.get("content-type")).toBe("image/png");
    expect(await shot.text()).toBe("png-bytes");

    const events = await fetch(`${watch.url}events`);
    expect(events.headers.get("content-type")).toMatch(/text\/event-stream/);
    const reader = events.body!.getReader();
    let text = "";
    while (!text.includes("event: log")) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain("event: state");
    expect(text).toContain('"event":"run.started"');

    const log = runPaths(runsDir, "2026-12-17").log;
    appendFileSync(log, `${JSON.stringify({ ts: "2026-12-17T22:00:02.000Z", agent: "omega", event: "omega.handoff" })}\n`);
    text = "";
    while (!text.includes("omega.handoff")) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain('"highlight":"handoff"');
    await reader.cancel();
  });

  it("refuses traversal, symlinks out of the folder, other methods and unknown paths", async () => {
    const { watch } = await serveRun();
    for (const path of ["screenshots/..%2F..%2Fsecret.png", "screenshots/..%2Fledger.json", "screenshots/site/link.png", "ledger.json", "nope"]) {
      expect((await fetch(`${watch.url}${path}`)).status, path).toBe(404);
    }
    expect((await fetch(watch.url, { method: "POST" })).status).toBe(405);
    expect((await fetch(`${watch.url}report`)).status).toBe(404);
  });

  it("serves the morning report as escaped, styled HTML once it exists", async () => {
    const { watch, runsDir } = await serveRun();
    writeFileSync(runPaths(runsDir, "2026-12-17").report, "# Morning report: 2026-12-17\n\n<script>x</script> **7 issues**\n");
    const report = await fetch(`${watch.url}report`);
    expect(report.status).toBe(200);
    expect(report.headers.get("content-type")).toMatch(/text\/html/);
    const html = await report.text();
    expect(html).toContain('<h1 id="morning-report-thursday-december-17-2026">Morning report: Thursday, December 17, 2026</h1>');
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt; <strong>7 issues</strong>");
    expect(html).toContain('<link rel="stylesheet" href="/dashboard.css">');
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
  });
});
