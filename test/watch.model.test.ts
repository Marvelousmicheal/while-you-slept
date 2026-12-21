import { describe, expect, it } from "vitest";
import type { TimelineMarker } from "../src/watch/logEntries.js";
import {
  BOARD_COLUMNS,
  boardColumn,
  cardStateLabel,
  clockText,
  groupMarkers,
  isEntryShown,
  MARKER_GAP_PX,
  moreCards,
  timelineAxis,
  timeOfDay,
  type RunTimes,
} from "../src/watch/public/model.js";
import { ISSUE_STATES } from "../src/ledger/schema.js";

const START = "2026-12-21T11:44:00.000Z";
const END = "2026-12-21T11:46:17.000Z";
const MUCH_LATER = Date.parse("2026-12-21T12:19:29.000Z");

function run(status: RunTimes["status"], times: Partial<RunTimes> = {}) {
  return { status, finishedAt: null, lastEventAt: null, timeline: [] as TimelineMarker[], ...times, startedAt: START };
}

function markerAt(seconds: number, kind: TimelineMarker["kind"] = "stage"): TimelineMarker {
  return { at: new Date(Date.parse(START) + seconds * 1000).toISOString(), kind, target: null, label: `${kind} ${seconds}` };
}

describe("header clock", () => {
  it("counts up only while the run is live", () => {
    expect(clockText(run("live"), Date.parse(START) + 61_000)).toBe(`Started ${timeOfDay(START)} · Running 1m 01s`);
    expect(clockText(run("live"), MUCH_LATER)).toBe(`Started ${timeOfDay(START)} · Running 35m 29s`);
  });

  it("says when an idle run stopped and how long it ran, whatever the time is now", () => {
    const text = `Stopped at ${timeOfDay(END)} · ran 2m 17s`;
    expect(clockText(run("idle", { lastEventAt: END }), Date.parse(END))).toBe(text);
    expect(clockText(run("idle", { lastEventAt: END }), MUCH_LATER)).toBe(text);
  });

  it("says when a finished run ended and how long it took", () => {
    expect(clockText(run("finished", { finishedAt: END, lastEventAt: END }), MUCH_LATER)).toBe(`Finished at ${timeOfDay(END)} · took 2m 17s`);
  });

  it("rounds to the nearest second, as the morning report does", () => {
    const finishedAt = "2026-12-21T11:45:32.969Z";
    expect(clockText(run("finished", { finishedAt }), MUCH_LATER)).toMatch(/took 1m 33s$/);
  });

  it("does not count while waiting, or before the ledger exists", () => {
    expect(clockText(run("waiting", { lastEventAt: END }), MUCH_LATER)).toBe(`Started ${timeOfDay(START)} · Paused`);
    expect(clockText({ ...run("idle"), startedAt: null }, MUCH_LATER)).toBe("Waiting for the ledger");
  });
});

describe("timeline axis", () => {
  it("ends now for a live run, and at the last event or end time otherwise", () => {
    expect(timelineAxis(run("live"), MUCH_LATER)).toMatchObject({ start: Date.parse(START), end: MUCH_LATER, endLabel: "Now" });
    expect(timelineAxis(run("idle", { lastEventAt: END }), MUCH_LATER)).toMatchObject({ end: Date.parse(END), endLabel: `Stopped ${timeOfDay(END)}` });
    expect(timelineAxis(run("finished", { finishedAt: END }), MUCH_LATER)).toMatchObject({ end: Date.parse(END), endLabel: `Finished ${timeOfDay(END)}` });
    expect(timelineAxis(run("waiting", { lastEventAt: END }), MUCH_LATER)).toMatchObject({ end: Date.parse(END), endLabel: `Last event ${timeOfDay(END)}` });
  });

  it("stretches to a marker that comes after the end time", () => {
    const view = { ...run("finished", { finishedAt: END }), timeline: [markerAt(200)] };
    expect(timelineAxis(view, MUCH_LATER).end).toBe(Date.parse(START) + 200_000);
  });
});

describe("event filter", () => {
  const story = { agent: "omega", bookkeeping: false };
  const bookkeeping = { agent: "omega", bookkeeping: true };

  it("hides bookkeeping until all events are asked for", () => {
    expect(isEntryShown(story, { agent: "", showAll: false })).toBe(true);
    expect(isEntryShown(bookkeeping, { agent: "", showAll: false })).toBe(false);
    expect(isEntryShown(bookkeeping, { agent: "", showAll: true })).toBe(true);
  });

  it("works together with the agent filter", () => {
    expect(isEntryShown(story, { agent: "omega", showAll: false })).toBe(true);
    expect(isEntryShown(bookkeeping, { agent: "omega", showAll: false })).toBe(false);
    expect(isEntryShown(bookkeeping, { agent: "fixer", showAll: true })).toBe(false);
  });
});

describe("problem board", () => {
  it("orders the columns by the flow and puts every state in exactly one", () => {
    expect(BOARD_COLUMNS.map((column) => column.label)).toEqual(["Found", "Fixing", "Checking", "PR opened", "Needs a human"]);
    expect(BOARD_COLUMNS.flatMap((column) => column.states).sort()).toEqual([...ISSUE_STATES].sort());
  });

  it("folds assigned into Found and verifying into Checking, and names the real state on the card", () => {
    expect(ISSUE_STATES.map((state) => [state, boardColumn(state).label, cardStateLabel(state)])).toEqual([
      ["found", "Found", null],
      ["assigned", "Found", "Assigned"],
      ["fixing", "Fixing", null],
      ["verifying", "Checking", "Verifying"],
      ["pr_opened", "PR opened", null],
      ["needs_human", "Needs a human", null],
    ]);
  });

  it("offers the rest only after six cards", () => {
    expect([0, 6, 7, 20].map((total) => moreCards(total))).toEqual([0, 0, 1, 14]);
  });
});

describe("marker groups", () => {
  const axis = { start: Date.parse(START), end: Date.parse(START) + 100_000 };
  const shape = (markers: TimelineMarker[], width: number) => groupMarkers(markers, axis, width).map((g) => [g.share, g.kind, g.markers.length]);

  it("keeps markers apart when there is room", () => {
    expect(shape([markerAt(0), markerAt(50, "resume"), markerAt(100)], 1000)).toEqual([[0, "stage", 1], [0.5, "resume", 1], [1, "stage", 1]]);
  });

  it("merges markers that would overlap, in order, and notes mixed kinds", () => {
    const markers = [markerAt(0), markerAt(1), markerAt(50, "resume"), markerAt(51, "handoff")];
    expect(shape(markers, 1000)).toEqual([[0, "stage", 2], [0.5, "mixed", 2]]);
    expect(groupMarkers(markers, axis, 1000).flatMap((g) => g.markers)).toEqual(markers);
    expect(shape(markers, 10_000)).toHaveLength(4);
  });

  it("never leaves two groups closer than the gap, even for a long chain of close markers", () => {
    const groups = groupMarkers(Array.from({ length: 101 }, (_, second) => markerAt(second)), axis, 1000);
    const gaps = groups.slice(1).map((group, i) => (group.share - groups[i]!.share) * 1000);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(MARKER_GAP_PX);
  });

  it("keeps markers outside the axis at its ends", () => {
    expect(shape([markerAt(-5), markerAt(500)], 1000)).toEqual([[0, "stage", 1], [1, "stage", 1]]);
  });
});
