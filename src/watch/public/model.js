// Pure display rules, kept apart from the DOM code in dashboard.js so they can be tested without a browser.

/** Closer markers than this would overlap: a merged marker is 20px wide. */
export const MARKER_GAP_PX = 24;

export const BOARD_COLUMNS = [
  { id: "found", label: "Found", states: ["found", "assigned"] },
  { id: "fixing", label: "Fixing", states: ["fixing"] },
  { id: "checking", label: "Checking", states: ["verifying"] },
  { id: "pr_opened", label: "PR opened", states: ["pr_opened"] },
  { id: "needs_human", label: "Needs a human", states: ["needs_human"] },
];

export const IMPACT_LABELS = { critical: "Critical", serious: "Serious", moderate: "Moderate", minor: "Minor" };
export const KIND_LABELS = { a11y: "Accessibility", seo: "SEO" };

export const STATE_LABELS = {
  found: "Found",
  assigned: "Assigned",
  fixing: "Fixing",
  verifying: "Verifying",
  pr_opened: "PR opened",
  needs_human: "Needs a human",
};

export const CARDS_SHOWN = 6;

export function boardColumn(state) {
  return BOARD_COLUMNS.find((column) => column.states.includes(state));
}

/** The state a card must name itself, because its column's heading says something else. */
export function cardStateLabel(state) {
  const label = STATE_LABELS[state];
  return label === boardColumn(state).label ? null : label;
}

export function moreCards(total) {
  return Math.max(0, total - CARDS_SHOWN);
}

/** The raw log hides only Omega's bookkeeping lines; the agent filter narrows it further. */
export function isRawEntryShown({ agent, bookkeeping }, agentFilter) {
  return !bookkeeping && (agentFilter === "" || agentFilter === agent);
}

const REPEATING_KINDS = new Set(["pages", "pause", "watch"]);

/** Folds a repeating story row (pages audited, a pause or watch heartbeat) into the row above it when both are of that kind on the same site. */
export function foldsInto(previous, entry) {
  const kind = entry.story?.kind;
  return previous !== null && REPEATING_KINDS.has(kind) && previous.kind === kind && previous.target === entry.target;
}

export function pagesText(count) {
  return `Audited ${count} page${count === 1 ? "" : "s"}`;
}

/** Splits a story sentence at its {fix} and {pr} slots, so the page can put a title and a link in them. */
export function storyParts(text, fixTitle) {
  return text
    .replace("{fix}", fixTitle ?? "a problem")
    .split(/(\{pr\})/)
    .filter((part) => part !== "")
    .map((part) => (part === "{pr}" ? { pr: true } : { text: part }));
}

export function prLabel(url) {
  const number = /\/pull\/(\d+)/.exec(url ?? "")?.[1];
  return number ? `pull request #${number}` : "a pull request";
}

export function problemMeta(problem, showState) {
  const parts = [IMPACT_LABELS[problem.impact] ?? problem.impact, ...problem.kinds.map((kind) => KIND_LABELS[kind] ?? kind)];
  parts.push(`${problem.elementCount} element${problem.elementCount === 1 ? "" : "s"} on ${problem.pageCount} page${problem.pageCount === 1 ? "" : "s"}`);
  const state = showState ? cardStateLabel(problem.state) : null;
  if (state) parts.push(state);
  return parts.join(" · ");
}

/** Keeps the start and the file name of a long path and drops the middle folders. */
export function shortPath(path, max = 44) {
  if (path.length <= max) return path;
  const parts = path.split("/");
  const file = parts.at(-1);
  if (parts.length < 3 || file.length + parts[0].length + 5 > max) return `…${path.slice(-(max - 1))}`;
  return `${parts[0]}/…/${file}`;
}

/** The night's date from a run id, which has a number after it for a later run on the same date. */
export function runDate(runId) {
  return /^\d{4}-\d{2}-\d{2}/.exec(runId)?.[0] ?? runId;
}

export function minuteOf(iso) {
  return Math.floor(Date.parse(iso) / 60_000);
}

export function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
}

export function timeOfDay(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function runEnd(view, now) {
  const end = view.finishedAt ?? view.lastEventAt;
  return view.status === "live" || end === null ? now : Date.parse(end);
}

export function clockText(view, now) {
  if (!view.startedAt) return "Waiting for the ledger";
  const end = runEnd(view, now);
  const duration = formatDuration(end - Date.parse(view.startedAt));
  const started = `Started ${timeOfDay(view.startedAt)}`;
  if (view.status === "live") return `${started} · Running ${duration}`;
  if (view.status === "waiting") return `${started} · Paused`;
  if (view.status === "finished") return `Finished at ${timeOfDay(end)} · took ${duration}`;
  return `Stopped at ${timeOfDay(end)} · ran ${duration}`;
}

export function timelineAxis(view, now) {
  const lastMarker = view.timeline.at(-1);
  const end = Math.max(runEnd(view, now), lastMarker ? Date.parse(lastMarker.at) : 0);
  const word = { live: "Now", finished: "Finished", waiting: "Last event", idle: "Stopped" }[view.status];
  return {
    start: Date.parse(view.startedAt),
    end,
    startLabel: `Started ${timeOfDay(view.startedAt)}`,
    endLabel: view.status === "live" ? word : `${word} ${timeOfDay(end)}`,
  };
}

/** Each group sits at its first marker, so two groups are never closer than the gap. Markers must be oldest first. */
export function groupMarkers(markers, { start, end }, widthPx) {
  const span = Math.max(end - start, 1);
  const groups = [];
  for (const marker of markers) {
    const share = Math.min(1, Math.max(0, (Date.parse(marker.at) - start) / span));
    const group = groups.at(-1);
    if (group && (share - group.share) * widthPx < MARKER_GAP_PX) {
      group.markers.push(marker);
      if (group.kind !== marker.kind) group.kind = "mixed";
    } else groups.push({ share, kind: marker.kind, markers: [marker] });
  }
  return groups;
}
