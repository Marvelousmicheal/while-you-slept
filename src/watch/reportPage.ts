import { escapeHtml, renderMarkdown } from "./markdown.js";

/** The morning report as a full, styled HTML page; the report's own `#` heading is the page's h1. */
export function reportPage(runId: string, markdown: string): string {
  const run = escapeHtml(runId);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="dark">
    <title>Morning report ${run} · While You Slept</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml">
    <link rel="stylesheet" href="/dashboard.css">
  </head>
  <body class="report-page">
    <a class="skip-link" href="#main">Skip to the report</a>
    <header class="report-bar container">
      <nav aria-label="Report"><a href="/">Back to the dashboard</a></nav>
      <span class="eyebrow">Night Shift · run ${run}</span>
    </header>
    <main id="main" tabindex="-1" class="container report">
${renderMarkdown(markdown)}
    </main>
  </body>
</html>
`;
}
