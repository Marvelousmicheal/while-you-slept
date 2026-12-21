// Read-only: it never sends anything back. Text always goes into the page as text, never as HTML.
import {
  BOARD_COLUMNS,
  boardColumn,
  CARDS_SHOWN,
  clockText,
  foldsInto,
  groupMarkers,
  isRawEntryShown,
  minuteOf,
  moreCards,
  pagesText,
  prLabel,
  problemMeta,
  shortPath,
  STATE_LABELS,
  storyParts,
  timelineAxis,
  timeOfDay,
} from "./model.js";

const STATUS_LABELS = { live: "Live", waiting: "Waiting", idle: "Idle", finished: "Finished" };
const STEP_LABELS = { scouting: "Scout", auditing: "Audit", fixing: "Fix", verifying: "Verify", done: "Done" };
const STEP_STATES = { done: "Done", current: "In progress", skipped: "Skipped", pending: "Pending" };
const ANNOUNCE_EVERY_MS = 15_000;
const MAX_LOG_ROWS = 300;
const MAX_STORY_ROWS = 200;
const MAX_TIP_ROWS = 6;
const NUMBER_TWEEN_MS = 500;
const FLIP_MS = 450;
const EASE = "cubic-bezier(0.2, 0.7, 0.2, 1)";
const SVG_NS = "http://www.w3.org/2000/svg";
const ICON_PATHS = { check: "M3.5 8.5l3 3 6-7", cross: "M4.5 4.5l7 7M11.5 4.5l-7 7", dash: "M4.5 8h7" };

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

const app = {
  view: null,
  columns: new Map(),
  cards: new Map(),
  targetsKey: "",
  timelineKey: "",
  galleryKey: "",
  agents: new Set(),
  entries: new WeakMap(),
  story: { top: null, rows: [] },
  fixTitles: new Map(),
  multiTarget: false,
  scrollChecks: [],
  pending: { lines: 0, latest: "", moves: [] },
  lastAnnouncedAt: 0,
};

const byId = (id) => document.getElementById(id);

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

function hidden(text) {
  return el("span", { className: "visually-hidden", text });
}

/** Always decorative, so the text next to it carries the meaning. */
function icon(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", ICON_PATHS[name]);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

function formatCount(count) {
  return count.toLocaleString("en-US");
}

function plural(count, word) {
  return `${formatCount(count)} ${word}${count === 1 ? "" : "s"}`;
}

function isWebUrl(url) {
  return typeof url === "string" && /^https?:\/\//.test(url);
}

function resetTime(iso) {
  const date = new Date(iso);
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === new Date().toDateString()) return time;
  return `${time} on ${date.toLocaleDateString("en-US", { weekday: "long" })}`;
}

function runDateText(runId) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(runId);
  if (!match) return runId;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

function setNumber(node, to) {
  const from = Number(node.dataset.value ?? 0);
  node.dataset.value = String(to);
  if (from === to || reducedMotion.matches) {
    node.textContent = formatCount(to);
    return;
  }
  const started = performance.now();
  const step = (now) => {
    if (node.dataset.value !== String(to)) return;
    const t = Math.min(1, (now - started) / NUMBER_TWEEN_MS);
    node.textContent = formatCount(Math.round(from + (to - from) * (1 - (1 - t) ** 3)));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Header and stat tiles ------------------------------------------------------------------------------

function renderHeader(view) {
  const date = byId("run-date");
  date.textContent = runDateText(view.runId);
  date.setAttribute("datetime", view.runId);
  byId("footer-run").textContent = view.runId;
  byId("status").dataset.status = view.status;
  byId("status-text").textContent = STATUS_LABELS[view.status];
  renderClock(view);
  const report = byId("report-link");
  if (view.reportAvailable) {
    report.setAttribute("href", "/report");
    report.removeAttribute("aria-disabled");
    report.textContent = "Morning report";
  } else {
    report.removeAttribute("href");
    report.setAttribute("aria-disabled", "true");
    report.textContent = "Report not written yet";
  }
}

/** The text changes only with the wait itself, so screen readers hear it once. */
function renderWaiting(view) {
  const text = view.waitingForResetAt ? `Waiting for the usage limit to reset at ${resetTime(view.waitingForResetAt)}` : "";
  const notice = byId("wait-notice");
  if (notice.textContent !== text) notice.textContent = text;
}

function renderStats(summary) {
  for (const node of document.querySelectorAll("[data-stat]")) setNumber(node, summary[node.dataset.stat] ?? 0);
  const pagesLeft = summary.pagesAudited < summary.pagesTotal;
  byId("stat-pages-total").textContent = pagesLeft ? ` of ${formatCount(summary.pagesTotal)}` : "";
  for (const node of document.querySelectorAll(".stat[data-good]")) {
    const value = summary[node.querySelector("[data-stat]").dataset.stat];
    node.dataset.tone = value > 0 ? "ok" : "quiet";
  }
  byId("stat-needs-human").dataset.tone = summary.needsHuman > 0 ? "human" : "quiet";
}

// Night timeline -------------------------------------------------------------------------------------

function markerText(marker) {
  return app.multiTarget && marker.target ? `${marker.target}: ${marker.label}` : marker.label;
}

function tipRow(marker) {
  return el("span", { className: "tip-row" }, [el("time", { datetime: marker.at, text: timeOfDay(marker.at) }), " ", markerText(marker)]);
}

function markerTip(markers) {
  const rows = markers.slice(0, MAX_TIP_ROWS).map((marker) => tipRow(marker));
  const more = markers.length - rows.length;
  if (more > 0) rows.push(el("span", { className: "tip-row", text: `and ${plural(more, "more event")}` }));
  return el("span", { className: "marker-tip" }, rows);
}

function markerItem({ kind, markers }) {
  const merged = markers.length > 1;
  const mark = merged
    ? el("span", { className: "mark-count", "aria-hidden": "true", text: markers.length })
    : el("span", { className: `mark mark-${kind}`, "aria-hidden": "true" });
  const heading = merged ? [hidden(`${plural(markers.length, "event")}: `)] : [];
  return el("li", { tabindex: 0, "data-kind": kind }, [mark, ...heading, markerTip(markers)]);
}

/** Rebuilds the markers only when the groups change, and then keeps the focus on the same place in the list. */
function placeMarkers(view) {
  if (!view?.startedAt) return;
  const list = byId("timeline-markers");
  const groups = groupMarkers(view.timeline, timelineAxis(view, Date.now()), list.clientWidth);
  const key = JSON.stringify(groups.map((group) => group.markers));
  if (key !== app.timelineKey) {
    app.timelineKey = key;
    const focused = [...list.children].indexOf(document.activeElement);
    list.replaceChildren(...groups.map((group) => markerItem(group)));
    if (focused >= 0) list.children[Math.min(focused, groups.length - 1)]?.focus();
  }
  for (const [i, { share }] of groups.entries()) list.children[i].style.setProperty("--share", String(share));
}

function renderTimeline(view) {
  const panel = document.querySelector(".timeline");
  panel.dataset.empty = String(!view.startedAt);
  panel.dataset.status = view.status;
  if (!view.startedAt) return;
  const { startLabel, endLabel } = timelineAxis(view, Date.now());
  byId("timeline-start").textContent = startLabel;
  byId("timeline-end").textContent = endLabel;
  placeMarkers(view);
}

// Target cards ---------------------------------------------------------------------------------------

const STEP_ICONS = { done: "check", skipped: "dash" };

function stepper(steps) {
  const items = steps.map(({ name, status }) => {
    const glyph = STEP_ICONS[status];
    return el("li", { className: "step", "data-status": status, "aria-current": status === "current" ? "step" : null }, [
      el("span", { className: "step-icon", "aria-hidden": "true" }, glyph ? [icon(glyph)] : []),
      el("span", { className: "step-name", text: STEP_LABELS[name] ?? name }),
      hidden(`: ${STEP_STATES[status]}`),
    ]);
  });
  return el("ol", { className: "steps", "aria-label": "Stages" }, items);
}

function scoreBar(value) {
  const fill = el("span", { className: "bar-fill" });
  fill.style.width = `${value ?? 0}%`;
  return el("span", { className: "bar", "aria-hidden": "true" }, [fill]);
}

function score(label, value) {
  const text = value === null ? ["–", hidden(" not scored yet")] : [String(value), hidden(" out of 100")];
  return el("div", { className: "score" }, [
    el("dt", { text: label }),
    el("dd", {}, [el("span", { className: "score-value" }, text), scoreBar(value)]),
  ]);
}

function checkRow(label, result) {
  let state = "unknown";
  let text = "Not checked yet";
  if (result) {
    state = String(result.ok);
    text = result.ok ? "" : result.problems.map((problem) => problem.replace(/^line (\d+): /, "Line $1: ")).join(" ");
  }
  const glyph = { true: "check", false: "cross", unknown: "dash" }[state];
  const detail = text ? el("span", { className: "check-result", text }) : hidden(": OK");
  return el("li", { className: "check", "data-ok": state }, [icon(glyph), el("code", { text: label }), detail]);
}

function targetCard(target, index, live) {
  const headingId = `target-${index}`;
  return el("article", { className: "target", "aria-labelledby": headingId, "data-live": String(live && target.stage !== "done") }, [
    el("h3", { id: headingId, text: target.name }),
    stepper(target.steps),
    el("dl", { className: "scores" }, [score("Accessibility", target.a11yAverage), score("SEO", target.seoAverage)]),
    el("ul", { className: "checks", "aria-label": "Site checks" }, [checkRow("robots.txt", target.robots), checkRow("sitemap.xml", target.sitemap)]),
  ]);
}

/** Rebuilds the cards only when they changed, so focus stays put between updates. */
function renderTargets(view) {
  const live = view.status === "live";
  const key = JSON.stringify([live, view.targets.map(({ screenshots: _shots, ...rest }) => rest)]);
  if (key === app.targetsKey) return;
  app.targetsKey = key;
  const cards = view.targets.map((target, index) => targetCard(target, index, live));
  byId("targets").replaceChildren(...(cards.length > 0 ? cards : [el("p", { className: "empty", text: "No sites in the ledger yet." })]));
}

// Problem board --------------------------------------------------------------------------------------

function ensureColumns() {
  if (app.columns.size > 0) return;
  const board = byId("board");
  for (const { id, label } of BOARD_COLUMNS) {
    const headingId = `column-${id}`;
    const listId = `${headingId}-cards`;
    const count = el("span", { className: "count", text: "0" });
    const list = el("ul", { id: listId, className: "column-list", "aria-labelledby": headingId });
    const more = el("button", { type: "button", className: "button column-more", "aria-expanded": "false", "aria-controls": listId, hidden: true });
    const column = { label, list, count, more, expanded: false };
    more.addEventListener("click", () => {
      column.expanded = !column.expanded;
      showCards(column);
    });
    const heading = el("h3", { id: headingId, className: "column-head" }, [label, hidden(", "), count, hidden(" problems")]);
    board.append(el("div", { className: "column", "data-column": id }, [heading, list, more]));
    app.columns.set(id, column);
  }
}

function showCards({ label, list, count, more, expanded }) {
  const cards = [...list.children];
  const extra = moreCards(cards.length);
  count.textContent = formatCount(cards.length);
  for (const [i, card] of cards.entries()) card.hidden = !expanded && i >= CARDS_SHOWN;
  more.hidden = extra === 0;
  more.setAttribute("aria-expanded", String(expanded));
  more.replaceChildren(expanded ? "Show fewer" : `Show ${formatCount(extra)} more`, hidden(` in ${label}`));
}

function problemTitle(problem) {
  const more = problem.rules.length - 1;
  return more > 0 ? `${problem.title}, and ${plural(more, "more rule")}` : problem.title;
}

function problemCard(problem, key) {
  const source = problem.sourceFile
    ? el("code", { className: "issue-source", title: problem.sourceFile, text: shortPath(problem.sourceFile) })
    : null;
  const pr = isWebUrl(problem.prUrl) ? el("a", { className: "issue-pr", href: problem.prUrl, rel: "noopener noreferrer", text: "View pull request" }) : null;
  const site = app.multiTarget ? el("p", { className: "issue-site", text: problem.target }) : null;
  const card = el("li", { className: "issue", "data-impact": problem.impact, title: problem.rules.join(", ") }, [
    el("p", { className: "issue-title", text: problemTitle(problem) }),
    el("p", { className: "issue-meta" }, [el("span", { className: "impact-dot", "aria-hidden": "true" }), problemMeta(problem, true)]),
    ...[site, source, pr].filter((node) => node !== null),
  ]);
  card.dataset.key = key;
  card.dataset.state = problem.state;
  return card;
}

/** Unchanged cards stay in place so focus and the FLIP animation are not disturbed. A moved card goes first, so the cap never hides it. */
function placeProblem(problem) {
  const key = JSON.stringify([app.multiTarget, problem]);
  const previous = app.cards.get(problem.id);
  if (previous?.dataset.key === key) return null;
  const card = problemCard(problem, key);
  const hadFocus = previous?.contains(document.activeElement) ?? false;
  const moved = previous !== undefined && previous.dataset.state !== problem.state;
  if (moved) app.pending.moves.push(`${problemTitle(problem)} on ${problem.target} moved to ${STATE_LABELS[problem.state]}.`);
  const { list } = app.columns.get(boardColumn(problem.state).id);
  if (previous?.parentElement === list) previous.replaceWith(card);
  else if (previous) {
    previous.remove();
    list.prepend(card);
  } else list.append(card);
  app.cards.set(problem.id, card);
  if (hadFocus) card.querySelector("a")?.focus();
  return moved ? problem.id : null;
}

function slideMoved(before, ids) {
  if (reducedMotion.matches) return;
  for (const id of ids) {
    const card = app.cards.get(id);
    const first = before.get(id);
    if (!card || !first) continue;
    const last = card.getBoundingClientRect();
    if (first.width === 0 || last.width === 0) continue;
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    if (dx === 0 && dy === 0) continue;
    card.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: FLIP_MS, easing: EASE });
  }
}

function renderBoard(problems) {
  ensureColumns();
  app.fixTitles = new Map(problems.filter((problem) => problem.branch).map((problem) => [problem.branch, problemTitle(problem)]));
  const before = new Map([...app.cards].map(([id, card]) => [id, card.getBoundingClientRect()]));
  const ids = new Set(problems.map((problem) => problem.id));
  for (const [id, card] of app.cards) {
    if (ids.has(id)) continue;
    card.remove();
    app.cards.delete(id);
  }
  const moved = problems.map((problem) => placeProblem(problem)).filter((id) => id !== null);
  for (const column of app.columns.values()) showCards(column);
  slideMoved(before, moved);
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

function who(entry) {
  return app.multiTarget && entry.target ? `${entry.agent} · ${entry.target}` : entry.agent;
}

function logRow(entry, fresh) {
  const agent = entry.target ? `${entry.agent} · ${entry.target}` : entry.agent;
  const row = el("li", { className: fresh ? "is-new" : null, "data-highlight": entry.highlight, "data-level": entry.level }, [
    el("time", { className: "log-time", datetime: entry.ts, text: new Date(entry.ts).toLocaleTimeString() }),
    el("span", { className: "log-agent" }, [hidden("Agent: "), agent]),
    el("span", { className: "log-event", text: entry.event }),
    el("span", { className: "log-message", text: entry.message }),
  ]);
  app.entries.set(row, entry);
  return row;
}

function storySentence(entry, pages) {
  if (entry.story.kind === "pages") return [pagesText(pages)];
  return storyParts(entry.story.text, app.fixTitles.get(entry.branch) ?? null).map((part) =>
    part.pr ? (isWebUrl(entry.story.url) ? el("a", { href: entry.story.url, rel: "noopener noreferrer", text: prLabel(entry.story.url) }) : "a pull request") : part.text,
  );
}

function storyRow(entry, fresh) {
  const mark = ["resume", "pause"].includes(entry.story.kind) ? el("span", { className: `mark mark-${entry.story.kind}`, "aria-hidden": "true" }) : "";
  const text = el("span", { className: "story-text" }, [mark, ...storySentence(entry, 1)]);
  const time = el("time", { className: "story-time", datetime: entry.ts, text: timeOfDay(entry.ts) });
  const row = el("li", { className: fresh ? "is-new" : null, "data-kind": entry.story.kind }, [time, text, el("span", { className: "story-agent", text: who(entry) })]);
  return { row, text, time, kind: entry.story.kind, target: entry.target, pages: 1, ts: entry.ts };
}

/** Folded rows keep the time of their latest line, so the newest row always shows the newest time. */
function addStory(entry, fresh) {
  const story = app.story;
  if (foldsInto(story.top, entry)) {
    const top = story.top;
    top.pages += 1;
    if (top.kind === "pages") top.text.replaceChildren(...storySentence(entry, top.pages));
    top.time.dateTime = entry.ts;
    top.time.textContent = timeOfDay(entry.ts);
    top.ts = entry.ts;
    return;
  }
  const added = storyRow(entry, fresh);
  byId("story").prepend(added.row);
  story.top = added;
  story.rows.unshift(added);
  while (story.rows.length > MAX_STORY_ROWS) story.rows.pop().row.remove();
}

/** A run of rows in the same minute shows its time once, on the newest of them, which is the top one. */
function markRepeatedTimes() {
  const { rows } = app.story;
  for (const [i, row] of rows.entries()) {
    const newer = rows[i - 1];
    row.time.classList.toggle("is-repeat", newer !== undefined && minuteOf(newer.ts) === minuteOf(row.ts));
  }
}

function addLog(payload) {
  const list = byId("log");
  if (payload.reset) {
    list.replaceChildren();
    byId("story").replaceChildren();
    app.story = { top: null, rows: [] };
  }
  for (const entry of payload.entries) {
    noteAgent(entry.agent);
    list.prepend(logRow(entry, !payload.reset));
    if (entry.story) addStory(entry, !payload.reset);
  }
  while (list.children.length > MAX_LOG_ROWS) list.lastElementChild.remove();
  markRepeatedTimes();
  applyFilter();
  const latest = payload.entries.filter((entry) => entry.story).at(-1);
  if (!payload.reset && latest) {
    app.pending.lines += 1;
    app.pending.latest = `${latest.agent}: ${storyParts(latest.story.text, app.fixTitles.get(latest.branch) ?? null).map((part) => part.text ?? prLabel(latest.story.url)).join("")}`;
  }
  tick();
}

function applyFilter() {
  const raw = byId("show-raw").checked;
  byId("story-panel").hidden = raw;
  byId("log-panel").hidden = !raw;
  byId("agent-filter").closest("label").hidden = !raw;
  byId("story-empty").hidden = app.story.rows.length > 0;
  const rows = [...byId("log").children];
  for (const row of rows) row.hidden = !isRawEntryShown(app.entries.get(row), agentFilter());
  const empty = byId("log-empty");
  empty.hidden = rows.some((row) => !row.hidden);
  empty.textContent = rows.length > 0 ? "No events match this filter." : "No activity yet.";
  for (const check of app.scrollChecks) check();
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
    el("span", { className: "thumb-caption", title: shot.label }, [hidden("Open screenshot of "), shot.label]),
  ]);
  button.addEventListener("click", () => openViewer(`${targetName} ${shot.label}`, shot.url));
  return button;
}

function galleryGroup(target, index) {
  const headingId = `gallery-${index}`;
  const items = target.screenshots.map((shot) => el("li", {}, [thumbButton(target.name, shot)]));
  return el("div", { className: "gallery-group" }, [
    el("h3", { id: headingId, text: target.name }),
    el("ul", { className: "thumbs", "aria-labelledby": headingId }, items),
  ]);
}

function renderGallery(targets) {
  const key = JSON.stringify(targets.map((t) => [t.name, t.screenshots]));
  if (key === app.galleryKey) return;
  app.galleryKey = key;
  const groups = targets.filter((t) => t.screenshots.length > 0).map((target, index) => galleryGroup(target, index));
  byId("gallery").replaceChildren(...(groups.length > 0 ? groups : [el("p", { className: "empty", text: "No screenshots yet." })]));
}

// Announcements: polite, and at most one every ANNOUNCE_EVERY_MS ----------------------------------

function flushAnnouncement() {
  const { lines, latest, moves } = app.pending;
  if ((lines === 0 && moves.length === 0) || Date.now() - app.lastAnnouncedAt < ANNOUNCE_EVERY_MS) return;
  const parts = moves.length > 3 ? [`${moves.length} problems changed state.`] : [...moves];
  if (lines > 0) parts.push(latest);
  byId("announcer").textContent = parts.join(" ");
  app.pending = { lines: 0, latest: "", moves: [] };
  app.lastAnnouncedAt = Date.now();
}

// Wiring ---------------------------------------------------------------------------------------------

function renderClock(view) {
  byId("run-clock").textContent = clockText(view, Date.now());
}

/** Only a live run counts up; any other state stays as it was drawn. */
function tick() {
  if (app.view?.status === "live") {
    renderClock(app.view);
    placeMarkers(app.view);
  }
  flushAnnouncement();
}

function applyState(view) {
  app.view = view;
  app.multiTarget = view.targets.length > 1;
  renderHeader(view);
  renderWaiting(view);
  renderStats(view.summary);
  renderTimeline(view);
  renderTargets(view);
  renderBoard(view.problems);
  renderGallery(view.targets);
  tick();
}

/** A scrolling area is a tab stop only while it overflows: keyboards can always scroll it and never stop there for nothing. */
function keepKeyboardScrollable(region) {
  const update = () => {
    const overflows = region.scrollWidth > region.clientWidth || region.scrollHeight > region.clientHeight;
    if (overflows) region.tabIndex = 0;
    else if (region !== document.activeElement) region.removeAttribute("tabindex");
  };
  const observer = new ResizeObserver(update);
  for (const box of [region, ...region.children]) observer.observe(box);
  app.scrollChecks.push(update);
}

function setConnection(text) {
  byId("connection").textContent = text;
}

function connect() {
  const source = new EventSource("/events");
  source.addEventListener("open", () => setConnection("Live"));
  source.addEventListener("error", () => setConnection("Reconnecting…"));
  source.addEventListener("state", (event) => applyState(JSON.parse(event.data)));
  source.addEventListener("log", (event) => addLog(JSON.parse(event.data)));
}

function setUp() {
  const viewer = byId("viewer");
  byId("viewer-close").addEventListener("click", () => viewer.close());
  viewer.addEventListener("click", (event) => {
    if (event.target === viewer) viewer.close();
  });
  for (const id of ["agent-filter", "show-raw"]) byId(id).addEventListener("change", applyFilter);
  ensureColumns();
  keepKeyboardScrollable(byId("story-panel"));
  keepKeyboardScrollable(byId("log-panel"));
  new ResizeObserver(() => placeMarkers(app.view)).observe(byId("timeline-markers"));
  setInterval(tick, 1000);
  connect();
}

setUp();
