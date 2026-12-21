import type { TimelineMarker } from "../logEntries.js";
import type { DashboardView } from "../view.js";

export type RunTimes = Pick<DashboardView, "status" | "startedAt" | "finishedAt" | "lastEventAt">;

export interface TimelineAxis {
  start: number;
  end: number;
  startLabel: string;
  endLabel: string;
}

export interface MarkerGroup {
  share: number;
  kind: TimelineMarker["kind"] | "mixed";
  markers: TimelineMarker[];
}

export const MARKER_GAP_PX: number;
export function formatDuration(ms: number): string;
export function timeOfDay(time: string | number): string;
export function runEnd(view: RunTimes, now: number): number;
export function clockText(view: RunTimes, now: number): string;
export function timelineAxis(view: RunTimes & { startedAt: string; timeline: readonly TimelineMarker[] }, now: number): TimelineAxis;
export function groupMarkers(markers: readonly TimelineMarker[], axis: Pick<TimelineAxis, "start" | "end">, widthPx: number): MarkerGroup[];
