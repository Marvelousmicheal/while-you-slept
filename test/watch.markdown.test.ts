import { describe, expect, it } from "vitest";
import { escapeHtml, inline, renderMarkdown, safeHref, slug } from "../src/watch/markdown.js";

describe("markdown renderer", () => {
  it("escapes HTML everywhere, including inside code, tables and link labels", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
    const html = renderMarkdown(
      [
        "<script>alert(1)</script>",
        "",
        "| A | B |",
        "|---|---|",
        "| <img src=x onerror=alert(1)> | `<b>` |",
        "",
        "- [<i>label</i>](https://example.com)",
        "",
        "```",
        "<style>",
        "```",
      ].join("\n"),
    );
    expect(html).not.toMatch(/<(script|img|i|b|style)[\s>]/);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("<td>&lt;img src=x onerror=alert(1)&gt;</td>");
    expect(html).toContain("<code>&lt;b&gt;</code>");
    expect(html).toContain("<pre><code>&lt;style&gt;</code></pre>");
  });

  it("keeps only safe link targets", () => {
    expect(safeHref("https://example.com/a")).toBe("https://example.com/a");
    expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
    expect(safeHref("#issues")).toBe("#issues");
    expect(safeHref("screenshots/site/index.png")).toBe("/screenshots/site/index.png");
    expect(safeHref("./screenshots/a.png")).toBe("/screenshots/a.png");
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:x", "data:text/html,x", "//evil.example", " "]) {
      expect(safeHref(bad), bad).toBeUndefined();
    }
    expect(inline("[click](javascript:void)")).toBe("click");
    expect(inline('[x](https://e.com/?a="b")')).toBe('<a href="https://e.com/?a=&quot;b&quot;" rel="noopener noreferrer">x</a>');
  });

  it("renders headings with ids, bold, code and links", () => {
    expect(renderMarkdown("## Needs a human")).toBe('<h2 id="needs-a-human">Needs a human</h2>');
    expect(inline("**10 pages** in `src/a.ts` see [/](screenshots/s/index.png)")).toBe(
      '<strong>10 pages</strong> in <code>src/a.ts</code> see <a href="/screenshots/s/index.png">/</a>',
    );
    expect(slug("Issues found (7)")).toBe("issues-found-7");
  });

  it("renders tables with column headers and a labelled scroll region", () => {
    const html = renderMarkdown("### Issues found (1)\n\n| Rule | Pages |\n|---|---|\n| `a\\|b` | 3 |");
    expect(html).toContain('aria-label="Issues found (1)"');
    expect(html).toContain('<th scope="col">Rule</th><th scope="col">Pages</th>');
    expect(html).toContain("<tr><td><code>a|b</code></td><td>3</td></tr>");
  });

  it("gives repeated headings and their tables unique ids and names", () => {
    const section = "### Found 1 problem\n\n| Rule |\n|---|\n| a |\n";
    const html = renderMarkdown(`${section}\n${section}`);
    expect([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1])).toEqual(["found-1-problem", "found-1-problem-2"]);
    expect([...html.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1])).toEqual(["Found 1 problem", "Found 1 problem, table 2"]);
  });

  it("renders paragraphs and nested lists", () => {
    expect(renderMarkdown("one\ntwo\n\nthree")).toBe("<p>one two</p>\n<p>three</p>");
    expect(renderMarkdown("- a\n  - b\n- c\n\n1. x\n2. y")).toBe("<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>\n<ol><li>x</li><li>y</li></ol>");
  });
});
