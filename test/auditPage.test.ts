import { join } from "node:path";
import type { Browser } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import rawConfig from "../crew.config.js";
import { auditPage, titleCandidates } from "../src/agents/auditor/index.js";
import { parseConfig } from "../src/config/load.js";
import type { Rendering } from "../src/config/schema.js";
import { page, tempDir, testTarget } from "./helpers.js";

vi.mock("../src/agents/auditor/axe.js", () => ({ runAxe: () => Promise.resolve([]) }));

const RAW = `<!doctype html><html lang="en"><head><title>confs.tech</title>
<meta property="og:title" content="Confs.tech"><meta property="og:description" content="Find a conference">
<meta name="twitter:card" content="summary">
</head><body><div id="root"></div></body></html>`;

const RENDERED = `<html lang="en"><head><title>JavaScript | Confs.tech</title>
<meta name="description" content="JavaScript conferences"><link rel="canonical" href="https://confs.tech/javascript">
</head><body><div id="root"><h1>JavaScript</h1></div></body></html>`;

/** A stand-in for Chromium: the page "renders" to RENDERED, while fetch returns the raw HTML. */
function fakeBrowser(): Browser {
  const tab = {
    goto: () => Promise.resolve({ ok: () => true, status: () => 200 }),
    content: () => Promise.resolve(RENDERED),
    screenshot: () => Promise.resolve(Buffer.from("")),
  };
  const context = { newPage: () => Promise.resolve(tab), close: () => Promise.resolve() };
  return { newContext: () => Promise.resolve(context) } as unknown as Browser;
}

async function audit(rendering: Rendering) {
  vi.stubGlobal("fetch", () => Promise.resolve(new Response(RAW)));
  const dir = tempDir();
  const target = testTarget({ folder: join(dir, "site"), rendering });
  const result = await auditPage({ target, config: parseConfig(rawConfig), runDir: dir }, fakeBrowser(), { path: "/javascript", url: "http://localhost:1/javascript" }, []);
  return { target, result };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("auditPage", () => {
  it("checks a client-rendered page on the rendered DOM and its social tags on the raw HTML", async () => {
    const { result } = await audit("client");
    expect(result.record.title).toBe("JavaScript | Confs.tech");
    expect(result.candidates.map((c) => [c.rule, c.seoSource])).toEqual([["seo-og-image-missing", "raw"]]);
  });

  it("checks a server-rendered page on the raw HTML only", async () => {
    const { result } = await audit("server");
    expect(result.record.title).toBe("confs.tech");
    expect(result.candidates.map((c) => [c.rule, c.seoSource]).sort()).toEqual([
      ["seo-canonical-missing", "raw"],
      ["seo-h1-missing", "raw"],
      ["seo-meta-description-missing", "raw"],
      ["seo-og-image-missing", "raw"],
    ]);
  });

  it("marks duplicate titles with the HTML the page checks read", () => {
    const pages = [page("/", { title: "Confs.tech" }), page("/ux", { title: "Confs.tech" })];
    expect(titleCandidates(testTarget({ rendering: "client" }), pages)[0]?.seoSource).toBe("rendered");
    expect(titleCandidates(testTarget({ rendering: "server" }), pages)[0]?.seoSource).toBe("raw");
  });
});
