import { describe, expect, it } from "vitest";
import { reportPage } from "../src/watch/reportPage.js";
import { clockTime, longDate, reportParts, withClockTimes } from "../src/watch/reportTimes.js";

const ZONE = "America/Los_Angeles";
const REPORT = [
  "# Morning report: 2026-12-21",
  "",
  "- Started: 2026-12-21T11:44:43.757Z",
  "- Duration: 1m 33s",
  "- Resumes: 2",
  "  - 2026-12-21T11:44:48.550Z: resumed at issue 1 of 1, step: auditing (site: 0 of 10 pages audited)",
  "  - 2026-12-21T20:05:00Z: something <else>",
  "",
  "## site",
  "",
  "- a list item",
].join("\n");

describe("report times", () => {
  it("shows local clock times", () => {
    expect(clockTime("2026-12-21T11:44:43.757Z", ZONE)).toBe("3:44 AM");
    expect(clockTime("2026-12-21T20:05:00Z", ZONE)).toBe("12:05 PM");
    expect(clockTime("2026-12-21T11:44:43.757Z", "Asia/Kolkata")).toBe("5:14 PM");
  });

  it("shows the run's own date, whatever the time zone", () => {
    expect(longDate("2026-12-21")).toBe("Monday, December 21, 2026");
    expect(longDate("2026-12-21-2")).toBe("Monday, December 21, 2026");
  });

  it("leaves dates, code and links alone", () => {
    const kept = "2026-12-21 `at 2026-12-21T11:44:43.757Z` [x](/2026-12-21T11:44:43Z)";
    expect(withClockTimes(`${kept} 2026-12-21T11:44:43Z`, ZONE)).toBe(`${kept} 3:44 AM`);
  });

  it("takes the resume list out of the text, and only that list", () => {
    const { intro, resumes, rest } = reportParts("2026-12-21", REPORT, ZONE);
    expect(intro).toBe("# Morning report: Monday, December 21, 2026\n\n- Started: 3:44 AM\n- Duration: 1m 33s\n- Resumes: 2");
    expect(resumes).toEqual([
      { time: "3:44 AM", place: "During the audit, 0 of 10 pages" },
      { time: "12:05 PM", place: "Something <else>" },
    ]);
    expect(rest).toBe("\n## site\n\n- a list item");
  });

  it("keeps a report without resumes whole", () => {
    const { intro, resumes, rest } = reportParts("2026-12-21", "# Morning report: 2026-12-21\n\n- Resumes: none\n\n## site", ZONE);
    expect({ intro, resumes }).toEqual({ intro: "", resumes: [] });
    expect(rest).toBe("# Morning report: Monday, December 21, 2026\n\n- Resumes: none\n\n## site");
  });
});

describe("report page", () => {
  it("shows the date once, no raw times, and the resumes as an escaped table", () => {
    const html = reportPage("2026-12-21", REPORT, ZONE);
    const body = html.slice(html.indexOf("<body"));
    expect(body.match(/December 21, 2026/g)).toHaveLength(1);
    expect(html).not.toMatch(/\dT\d\d:/);
    expect(html).toContain('aria-label="Resumes"');
    expect(html).toContain('<th scope="col">Time</th><th scope="col">Where it resumed</th>');
    expect(html).toContain("<td>12:05 PM</td><td>Something &lt;else&gt;</td>");
  });

  it("shows the date of a second run on the same date", () => {
    const html = reportPage("2026-12-21-2", "# Morning report: 2026-12-21-2\n\n- Resumes: none\n", ZONE);
    expect(html).toContain("<title>Morning report, Monday, December 21, 2026");
    expect(html).toContain("Morning report: Monday, December 21, 2026</h1>");
  });

  it("has no resume table when nothing was resumed", () => {
    const html = reportPage("2026-12-21", "# Morning report: 2026-12-21\n\n- Resumes: none\n", ZONE);
    expect(html).not.toContain("<table");
    expect(html).toContain("Monday, December 21, 2026</h1>");
  });
});
