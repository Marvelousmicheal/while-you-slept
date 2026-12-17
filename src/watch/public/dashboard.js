// The Night Shift dashboard: renders the state and log the watch server pushes over Server-Sent Events.

const STAGES = ["scouting", "auditing", "fixing", "verifying", "done"];
const ISSUE_COLUMNS = [
  ["found", "Found"],
  ["assigned", "Assigned"],
  ["fixing", "Fixing"],
  ["verifying", "Verifying"],
  ["pr_opened", "PR opened"],
  ["needs_human", "Needs a human"],
];
const COLUMN_LABELS = new Map(ISSUE_COLUMNS);
const LIVE_WINDOW_MS = 60_000;
const ANNOUNCE_EVERY_MS = 15_000;
const MAX_LOG_ROWS = 300;

const app = {
  view: null,
  logUpdatedAt: null,
  columns: new Map(),
  cards: new Map(),
  galleryKey: "",
  agents: new Set(),
  pending: { lines: 0, latest: "", moves: [] },
  lastAnnouncedAt: 0,
};

const byId = (id) => document.getElementById(id);

/** Creates an element; text always goes in as text, never as HTML. */
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "text") node.textContent = String(value);
    else if (key === "className") node.className = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  node.append(...children);
  return node;
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const pad = (n) => String(n).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const minutes = pad(Math.floor((total % 3600) / 60));
  return hours > 0 ? `${hours}h ${minutes}m ${pad(total % 60)}s` : `${minutes}m ${pad(total % 60)}s`;
}

// Header ---------------------------------------------------------------------------------------------

function renderHeader(view) {
  const s = view.summary;
  byId("run-date").textContent = view.runId;
  byId("footer-run").textContent = view.runId;
  byId("summary").textContent =
    `${plural(s.sites, "site")} · ${s.pagesAudited} of ${s.pagesTotal} pages audited · ` +
    `${plural(s.issues, "issue")} found · ${plural(s.prsOpened, "PR")} opened · ${s.needsHuman} need a human`;
  byId("report-link").textContent = view.reportAvailable ? "Morning report" : "Morning report (not written yet)";
}

function isLive() {
  return app.logUpdatedAt !== null && Date.now() - Date.parse(app.logUpdatedAt) < LIVE_WINDOW_MS;
}

function tick() {
  const view = app.view;
  if (view?.startedAt) {
    const end = view.endedAt ? Date.parse(view.endedAt) : Date.now();
    byId("run-time").textContent = formatDuration(end - Date.parse(view.startedAt));
  }
  const status = byId("status");
  const live = String(isLive());
  if (status.dataset.live !== live) {
    status.dataset.live = live;
    byId("status-text").textContent = live === "true" ? "Live" : "Idle";
  }
  flushAnnouncement();
}

// Announcements: polite, and at most one every ANNOUNCE_EVERY_MS ----------------------------------

function flushAnnouncement() {
  const { lines, latest, moves } = app.pending;
  if ((lines === 0 && moves.length === 0) || Date.now() - app.lastAnnouncedAt < ANNOUNCE_EVERY_MS) return;
  const parts = moves.length > 3 ? [`${moves.length} issues changed state.`] : [...moves];
  if (lines > 0) parts.push(`${plural(lines, "new log line")}. Latest: ${latest}`);
  byId("announcer").textContent = parts.join(" ");
  app.pending = { lines: 0, latest: "", moves: [] };
  app.lastAnnouncedAt = Date.now();
}

// Target cards ---------------------------------------------------------------------------------------

function stepList(stage) {
  const current = STAGES.indexOf(stage);
  const items = STAGES.map((name, i) => {
    const done = i < current;
    return el("li", { className: done ? "step-done" : null, "aria-current": i === current ? "step" : null }, [
      name,
      done ? el("span", { className: "visually-hidden", text: " (done)" }) : "",
    ]);
  });
  return el("ol", { className: "steps", "aria-label": `Stage: ${stage}` }, items);
}

function checkFact(label, result) {
  let text = "not checked yet";
  if (result) text = result.ok ? "✓ ok" : `✗ ${plural(result.problems.length, "problem")}: ${result.problems.join("; ")}`;
  const className = result ? `check-${result.ok ? "ok" : "bad"}` : null;
  return [el("dt", {}, [el("code", { text: label })]), el("dd", { className, text })];
}

function scoreFact(label, value) {
  return [el("dt", { text: label }), el("dd", { text: value === null ? "–" : `${value} / 100` })];
}

function targetCard(target, index) {
  const headingId = `target-${index}`;
  const progressId = `target-${index}-progress`;
  return el("article", { className: "card", "aria-labelledby": headingId }, [
    el("h3", { id: headingId, text: target.name }),
    stepList(target.stage),
    el("p", { className: "progress-label" }, [
      el("span", { id: progressId, text: "Pages audited" }),
      el("span", { text: `${target.pagesAudited} of ${target.pagesTotal}` }),
    ]),
    el("progress", {
      max: Math.max(target.pagesTotal, 1),
      value: target.pagesAudited,
      "aria-labelledby": progressId,
      "aria-valuetext": `${target.pagesAudited} of ${target.pagesTotal} pages`,
    }),
    el("dl", { className: "facts" }, [
      ...scoreFact("Average accessibility", target.a11yAverage),
      ...scoreFact("Average SEO", target.seoAverage),
      ...checkFact("robots.txt", target.robots),
      ...checkFact("sitemap.xml", target.sitemap),
    ]),
  ]);
}

function renderTargets(targets) {
  const cards = targets.map(targetCard);
  byId("targets").replaceChildren(...(cards.length > 0 ? cards : [el("p", { className: "empty", text: "No targets in the ledger yet." })]));
}

// Issue board ----------------------------------------------------------------------------------------

function ensureColumns() {
  if (app.columns.size > 0) return;
  const board = byId("board");
  for (const [state, label] of ISSUE_COLUMNS) {
    const headingId = `column-${state}`;
    const count = el("span", { className: "count", text: "(0)" });
    const list = el("ul", { "aria-labelledby": headingId });
    board.append(el("div", { className: "column" }, [el("h3", { id: headingId }, [`${label} `, count]), list]));
    app.columns.set(state, { list, count });
  }
}

function isWebUrl(url) {
  return typeof url === "string" && /^https?:\/\//.test(url);
}

function issueCard(issue, key) {
  const source = issue.sourceFile ? ["Source: ", el("code", { text: issue.sourceFile })] : ["Source: unknown"];
  const pr = isWebUrl(issue.prUrl) ? el("p", {}, [el("a", { href: issue.prUrl, rel: "noopener noreferrer", text: "Pull request" })]) : "";
  const card = el("li", { className: "issue", "data-impact": issue.impact }, [
    el("p", { className: "badges" }, [
      el("span", { className: `badge impact-${issue.impact}`, text: issue.impact }),
      el("span", { className: "badge", text: issue.kind === "seo" ? "SEO" : "a11y" }),
      el("span", { text: issue.target }),
    ]),
    el("p", {}, [el("code", { text: issue.rule })]),
    el("p", { text: `${plural(issue.pageCount, "page")} affected` }),
    el("p", {}, source),
    pr,
  ]);
  card.dataset.key = key;
  card.dataset.state = issue.state;
  return card;
}

/** Keeps unchanged cards in place (and focus with them); a changed card is rebuilt in its new column. */
function placeIssue(issue) {
  const key = JSON.stringify(issue);
  const previous = app.cards.get(issue.id);
  if (previous?.dataset.key === key) return;
  const card = issueCard(issue, key);
  if (previous) {
    previous.remove();
    if (previous.dataset.state !== issue.state) {
      card.classList.add("moved");
      app.pending.moves.push(`${issue.rule} on ${issue.target} moved to ${COLUMN_LABELS.get(issue.state)}.`);
    }
  }
  app.columns.get(issue.state)?.list.append(card);
  app.cards.set(issue.id, card);
}

function renderBoard(issues) {
  ensureColumns();
  const ids = new Set(issues.map((issue) => issue.id));
  for (const [id, card] of app.cards) {
    if (!ids.has(id)) {
      card.remove();
      app.cards.delete(id);
    }
  }
  issues.forEach(placeIssue);
  for (const { list, count } of app.columns.values()) count.textContent = `(${list.children.length})`;
}

// Activity log ---------------------------------------------------------------------------------------

function agentFilter() {
  return byId("agent-filter").value;
}

function noteAgent(agent) {
  if (app.agents.has(agent)) return;
  app.agents.add(agent);
  byId("agent-filter").append(el("option", { value: agent, text: agent }));
}

function logRow(entry) {
  const who = entry.target ? `${entry.agent}@${entry.target}` : entry.agent;
  const tagLabel = { resume: "Resume", handoff: "Handoff" }[entry.highlight];
  const tag = tagLabel ? [el("span", { className: `tag tag-${entry.highlight}`, text: tagLabel }), " "] : [];
  const filter = agentFilter();
  return el("li", { "data-agent": entry.agent, "data-highlight": entry.highlight, "data-level": entry.level, hidden: filter !== "" && filter !== entry.agent }, [
    el("time", { className: "log-time", datetime: entry.ts, text: new Date(entry.ts).toLocaleTimeString() }),
    el("span", { className: "log-who", text: who }),
    el("span", { className: "log-event" }, [...tag, entry.event]),
    el("span", { className: "log-message", text: entry.message }),
  ]);
}

function addLog(payload) {
  const list = byId("log");
  if (payload.reset) list.replaceChildren();
  app.logUpdatedAt = payload.logUpdatedAt;
  for (const entry of payload.entries) {
    noteAgent(entry.agent);
    list.prepend(logRow(entry));
  }
  while (list.children.length > MAX_LOG_ROWS) list.lastElementChild.remove();
  const latest = payload.entries.at(-1);
  if (!payload.reset && latest) {
    app.pending.lines += payload.entries.length;
    app.pending.latest = `${latest.agent} ${latest.event} ${latest.message}`.trim();
  }
  tick();
}

function applyFilter() {
  const filter = agentFilter();
  for (const row of byId("log").children) row.hidden = filter !== "" && row.dataset.agent !== filter;
}

// Screenshots ----------------------------------------------------------------------------------------

function openViewer(title, url) {
  byId("viewer-title").textContent = `Screenshot: ${title}`;
  byId("viewer-body").replaceChildren(el("img", { src: url, alt: `Full-page screenshot of ${title}` }));
  byId("viewer").showModal();
}

function thumbButton(targetName, shot) {
  const button = el("button", { type: "button", className: "thumb" }, [
    el("img", { src: shot.url, alt: "", loading: "lazy", decoding: "async", width: 320, height: 240 }),
    el("span", {}, [el("span", { className: "visually-hidden", text: "Open screenshot of " }), shot.label]),
  ]);
  button.addEventListener("click", () => openViewer(`${targetName} ${shot.label}`, shot.url));
  return button;
}

function galleryGroup(target, index) {
  const headingId = `gallery-${index}`;
  const items = target.screenshots.map((shot) => el("li", {}, [thumbButton(target.name, shot)]));
  return el("div", {}, [el("h3", { id: headingId, text: target.name }), el("ul", { className: "thumbs", "aria-labelledby": headingId }, items)]);
}

function renderGallery(targets) {
  const key = JSON.stringify(targets.map((t) => [t.name, t.screenshots]));
  if (key === app.galleryKey) return;
  app.galleryKey = key;
  const groups = targets.filter((t) => t.screenshots.length > 0).map(galleryGroup);
  byId("gallery").replaceChildren(...(groups.length > 0 ? groups : [el("p", { className: "empty", text: "No screenshots yet." })]));
}

// Wiring ---------------------------------------------------------------------------------------------

function applyState(view) {
  app.view = view;
  renderHeader(view);
  renderTargets(view.targets);
  renderBoard(view.issues);
  renderGallery(view.targets);
  tick();
}

function setConnection(text) {
  byId("connection").textContent = text;
}

function connect() {
  const source = new EventSource("/events");
  source.addEventListener("open", () => setConnection("Connected: updates arrive live."));
  source.addEventListener("error", () => setConnection("Connection lost: retrying…"));
  source.addEventListener("state", (event) => applyState(JSON.parse(event.data)));
  source.addEventListener("log", (event) => addLog(JSON.parse(event.data)));
}

function setUp() {
  const viewer = byId("viewer");
  byId("viewer-close").addEventListener("click", () => viewer.close());
  viewer.addEventListener("click", (event) => {
    if (event.target === viewer) viewer.close();
  });
  byId("agent-filter").addEventListener("change", applyFilter);
  setInterval(tick, 1000);
  connect();
}

setUp();
