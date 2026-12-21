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

export function isEntryShown({ agent, bookkeeping }, filter) {
  return (filter.showAll || !bookkeeping) && (filter.agent === "" || filter.agent === agent);
}

export function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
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
