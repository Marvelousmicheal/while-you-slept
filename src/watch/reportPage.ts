import { escapeHtml, renderMarkdown, renderTable } from "./markdown.js";
import { longDate, reportParts } from "./reportTimes.js";

function reportBody(runId: string, markdown: string, timeZone?: string): string {
  const { intro, resumes, rest } = reportParts(runId, markdown, timeZone);
  const table = renderTable("Resumes", ["Time", "Where it resumed"], resumes.map(({ time, place }) => [time, place]));
  return [renderMarkdown(intro), ...(resumes.length > 0 ? [table] : []), renderMarkdown(rest)].join("\n");
}

/** The report's own `#` heading is the page's only h1, and it carries the date of the night. */
export function reportPage(runId: string, markdown: string, timeZone?: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="dark">
    <title>Morning report, ${escapeHtml(longDate(runId))} · While You Slept</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml">
    <link rel="stylesheet" href="/dashboard.css">
  </head>
  <body class="report-page">
    <a class="skip-link" href="#main">Skip to the report</a>
    <header class="report-bar container">
      <nav aria-label="Report"><a href="/">Back to the dashboard</a></nav>
      <span class="eyebrow">Night Shift</span>
    </header>
    <main id="main" tabindex="-1" class="container report">
${reportBody(runId, markdown, timeZone)}
    </main>
  </body>
</html>
`;
}
