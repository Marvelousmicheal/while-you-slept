// Read-only: it never sends anything back. Text always goes into the page as text, never as HTML.
import {
  BOARD_COLUMNS,
  boardColumn,
  CARDS_SHOWN,
  cardStateLabel,
  clockText,
  groupMarkers,
  isEntryShown,
  moreCards,
  STATE_LABELS,
  timelineAxis,
  timeOfDay,
} from "./model.js";

const STATUS_LABELS = { live: "Live", waiting: "Waiting", idle: "Idle", finished: "Finished" };
const STEP_LABELS = { scouting: "Scout", auditing: "Audit", fixing: "Fix", verifying: "Verify", done: "Done" };
const STEP_STATES = { done: "Done", current: "In progress", skipped: "Skipped", pending: "Pending" };
const ROW_LABELS = { resume: "Resume", handoff: "Handoff" };
const ANNOUNCE_EVERY_MS = 15_000;
const MAX_LOG_ROWS = 300;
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
  byId("stat-pages-total").textContent = `of ${formatCount(summary.pagesTotal)}`;
  byId("stat-elements").textContent = `on ${plural(summary.elements, "element")}`;
  for (const node of document.querySelectorAll(".stat[data-good]")) {
    const value = summary[node.querySelector("[data-stat]").dataset.stat];
    node.dataset.tone = value > 0 ? "ok" : "quiet";
  }
  const needsHuman = summary.needsHuman > 0;
  byId("stat-needs-human").dataset.tone = needsHuman ? "human" : "quiet";
  byId("stat-needs-human-note").textContent = needsHuman ? "Waiting for you" : "All clear";
}

// Night timeline -------------------------------------------------------------------------------------

function markerText(marker) {
  return marker.target ? `${marker.target}: ${marker.label}` : marker.label;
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
      el("span", { className: "step-state" }, [hidden(": "), STEP_STATES[status]]),
    ]);
  });
  return el("ol", { className: "steps", "aria-label": "Stages" }, items);
}

function progressBlock(target, index) {
  const labelId = `target-${index}-progress`;
  const { pagesAudited: done, pagesTotal: total } = target;
  return el("div", {}, [
    el("p", { className: "progress-row" }, [
      el("span", { id: labelId, text: "Pages audited" }),
      el("strong", { className: "num", text: `pages ${done} of ${total}` }),
    ]),
    el("progress", { max: Math.max(total, 1), value: done, "aria-labelledby": labelId, "aria-valuetext": `${done} of ${total} pages` }),
  ]);
}

function scoreBar(value) {
  const fill = el("span", { className: "bar-fill" });
  fill.style.width = `${value ?? 0}%`;
  return el("span", { className: "bar", "aria-hidden": "true" }, [fill]);
}

function score(label, value) {
  const text = value === null ? [el("span", { text: "–" }), el("small", { text: " not scored" })] : [String(value), el("small", { text: " / 100" })];
  return el("div", { className: "score" }, [
    el("dt", { text: label }),
    el("dd", {}, [el("span", { className: "score-value num" }, text), scoreBar(value)]),
  ]);
}

function checkRow(label, result) {
  let state = "unknown";
  let text = "Not checked yet";
  if (result) {
    state = String(result.ok);
    text = result.ok ? "OK" : `${plural(result.problems.length, "problem")}: ${result.problems.join("; ")}`;
  }
  const glyph = { true: "check", false: "cross", unknown: "dash" }[state];
  return el("li", { className: "check", "data-ok": state }, [icon(glyph), el("code", { text: label }), el("span", { className: "check-result", text })]);
}

function targetHead(target, headingId) {
  const url = isWebUrl(target.url)
    ? el("a", { className: "target-url", href: target.url, rel: "noopener noreferrer", text: target.url })
    : el("span", { className: "target-url", text: "Address not known yet" });
  return el("div", { className: "target-head" }, [el("h3", { id: headingId, text: target.name }), url]);
}

function targetCard(target, index, live) {
  const headingId = `target-${index}`;
  return el("article", { className: "panel target", "aria-labelledby": headingId, "data-live": String(live && target.stage !== "done") }, [
    targetHead(target, headingId),
    stepper(target.steps),
    progressBlock(target, index),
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
  byId("targets").replaceChildren(...(cards.length > 0 ? cards : [el("p", { className: "empty panel", text: "No targets in the ledger yet." })]));
}

// Problem board --------------------------------------------------------------------------------------

function ensureColumns() {
  if (app.columns.size > 0) return;
  const board = byId("board");
  for (const { id, label } of BOARD_COLUMNS) {
    const headingId = `column-${id}`;
    const listId = `${headingId}-cards`;
    const count = el("span", { className: "count num", text: "0" });
    const list = el("ul", { id: listId, className: "column-list", "aria-labelledby": headingId });
    const more = el("button", { type: "button", className: "button column-more", "aria-expanded": "false", "aria-controls": listId, hidden: true });
    const column = { label, list, count, more, expanded: false };
    more.addEventListener("click", () => {
      column.expanded = !column.expanded;
      showCards(column);
    });
    const heading = el("h3", { id: headingId, className: "column-head" }, [
      el("span", { className: "column-title" }, [el("span", { className: "column-dot", "aria-hidden": "true" }), label]),
      hidden(", "),
      count,
      hidden(" problems"),
    ]);
    board.append(el("div", { className: "column", "data-column": id }, [heading, list, el("p", { className: "empty column-empty", text: "None" }), more]));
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

function kindChip(kind) {
  return el("span", { className: "chip chip-kind" }, [hidden("Kind: "), kind === "seo" ? "SEO" : "a11y"]);
}

function stateChip(state) {
  const label = cardStateLabel(state);
  return label ? [el("span", { className: "chip chip-state" }, [hidden("State: "), label])] : [];
}

function problemTitle(problem) {
  const more = problem.rules.length - 1;
  return more > 0 ? `${problem.title}, and ${plural(more, "more rule")}` : problem.title;
}

function problemCard(problem, key) {
  const source = problem.sourceFile
    ? el("code", { className: "issue-source", title: problem.sourceFile, text: problem.sourceFile })
    : el("span", { text: "Source file unknown" });
  const pr = isWebUrl(problem.prUrl) ? el("a", { className: "issue-pr", href: problem.prUrl, rel: "noopener noreferrer", text: "View pull request" }) : "";
  const extent = `${plural(problem.elementCount, "element")} on ${plural(problem.pageCount, "page")}`;
  const card = el("li", { className: "issue" }, [
    el("p", { className: "chips" }, [
      el("span", { className: "chip", "data-impact": problem.impact }, [hidden("Impact: "), problem.impact]),
      ...problem.kinds.map((kind) => kindChip(kind)),
      ...stateChip(problem.state),
      el("span", { className: "issue-target", text: problem.target }),
    ]),
    el("p", { className: "issue-title", text: problemTitle(problem) }),
    el("code", { className: "issue-rule", text: problem.rules.join(", ") }),
    el("p", { className: "issue-meta" }, [el("span", { className: "num", text: extent }), source]),
    pr,
  ]);
  card.dataset.key = key;
  card.dataset.state = problem.state;
  return card;
}

/** Unchanged cards stay in place so focus and the FLIP animation are not disturbed. A moved card goes first, so the cap never hides it. */
function placeProblem(problem) {
  const key = JSON.stringify(problem);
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

function logFilter() {
  return { agent: byId("agent-filter").value, showAll: byId("show-all").checked };
}

function noteAgent(agent) {
  if (app.agents.has(agent)) return;
  app.agents.add(agent);
  byId("agent-filter").append(el("option", { value: agent, text: agent }));
}

function logRow(entry, fresh) {
  const who = entry.target ? `${entry.agent} · ${entry.target}` : entry.agent;
  const label = ROW_LABELS[entry.highlight];
  const tag = label ? [el("span", { className: `row-label row-label-${entry.highlight}`, text: label }), " "] : [];
  const row = el("li", { className: fresh ? "is-new" : null, "data-highlight": entry.highlight, "data-level": entry.level }, [
    el("time", { className: "log-time", datetime: entry.ts, text: new Date(entry.ts).toLocaleTimeString() }),
    el("span", { className: "agent-tag" }, [hidden("Agent: "), who]),
    el("span", { className: "log-event" }, [...tag, entry.event]),
    el("span", { className: "log-message", text: entry.message }),
  ]);
  app.entries.set(row, entry);
  return row;
}

function addLog(payload) {
  const list = byId("log");
  if (payload.reset) list.replaceChildren();
  for (const entry of payload.entries) {
    noteAgent(entry.agent);
    list.prepend(logRow(entry, !payload.reset));
  }
  while (list.children.length > MAX_LOG_ROWS) list.lastElementChild.remove();
  applyFilter();
  const shown = payload.entries.filter((entry) => isEntryShown(entry, logFilter()));
  const latest = shown.at(-1);
  if (!payload.reset && latest) {
    app.pending.lines += shown.length;
    app.pending.latest = `${latest.agent} ${latest.event} ${latest.message}`.trim();
  }
  tick();
}

function applyFilter() {
  const filter = logFilter();
  const rows = [...byId("log").children];
  for (const row of rows) row.hidden = !isEntryShown(app.entries.get(row), filter);
  const empty = byId("log-empty");
  empty.hidden = rows.some((row) => !row.hidden);
  empty.textContent = rows.length > 0 ? "No events match this filter." : "No activity yet.";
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
  byId("gallery").replaceChildren(...(groups.length > 0 ? groups : [el("p", { className: "empty panel", text: "No screenshots yet." })]));
}

// Announcements: polite, and at most one every ANNOUNCE_EVERY_MS ----------------------------------

function flushAnnouncement() {
  const { lines, latest, moves } = app.pending;
  if ((lines === 0 && moves.length === 0) || Date.now() - app.lastAnnouncedAt < ANNOUNCE_EVERY_MS) return;
  const parts = moves.length > 3 ? [`${moves.length} problems changed state.`] : [...moves];
  if (lines > 0) parts.push(`${plural(lines, "new log line")}. Latest: ${latest}`);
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
}

function setConnection(text) {
  byId("connection").textContent = text;
}

function connect() {
  const source = new EventSource("/events");
  source.addEventListener("open", () => setConnection("Connected, updates arrive live"));
  source.addEventListener("error", () => setConnection("Connection lost, retrying…"));
  source.addEventListener("state", (event) => applyState(JSON.parse(event.data)));
  source.addEventListener("log", (event) => addLog(JSON.parse(event.data)));
}

function setUp() {
  const viewer = byId("viewer");
  byId("viewer-close").addEventListener("click", () => viewer.close());
  viewer.addEventListener("click", (event) => {
    if (event.target === viewer) viewer.close();
  });
  for (const id of ["agent-filter", "show-all"]) byId(id).addEventListener("change", applyFilter);
  ensureColumns();
  keepKeyboardScrollable(byId("log-panel"));
  new ResizeObserver(() => placeMarkers(app.view)).observe(byId("timeline-markers"));
  setInterval(tick, 1000);
  connect();
}

setUp();
