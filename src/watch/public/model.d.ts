import type { IssueState } from "../../ledger/schema.js";
import type { LogEntry, TimelineMarker } from "../logEntries.js";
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

export interface BoardColumn {
  id: string;
  label: string;
  states: IssueState[];
}

export interface StoryPart {
  text?: string;
  pr?: true;
}

export interface FoldableRow {
  kind: string;
  target: string | null;
}

type ProblemView = DashboardView["problems"][number];

export const MARKER_GAP_PX: number;
export const BOARD_COLUMNS: readonly BoardColumn[];
export const STATE_LABELS: Readonly<Record<IssueState, string>>;
export const CARDS_SHOWN: number;
export function boardColumn(state: IssueState): BoardColumn;
export function cardStateLabel(state: IssueState): string | null;
export function moreCards(total: number): number;
export const IMPACT_LABELS: Readonly<Record<string, string>>;
export const KIND_LABELS: Readonly<Record<string, string>>;
export function isRawEntryShown(entry: Pick<LogEntry, "agent" | "bookkeeping">, agentFilter: string): boolean;
export function foldsInto(previous: FoldableRow | null, entry: Pick<LogEntry, "story" | "target">): boolean;
export function pagesText(count: number): string;
export function storyParts(text: string, fixTitle: string | null): StoryPart[];
export function prLabel(url: string | null): string;
export function problemMeta(problem: ProblemView, showState: boolean): string;
export function shortPath(path: string, max?: number): string;
export function runDate(runId: string): string;
export function minuteOf(iso: string): number;
export function formatDuration(ms: number): string;
export function timeOfDay(time: string | number): string;
export function runEnd(view: RunTimes, now: number): number;
export function clockText(view: RunTimes, now: number): string;
export function timelineAxis(view: RunTimes & { startedAt: string; timeline: readonly TimelineMarker[] }, now: number): TimelineAxis;
export function groupMarkers(markers: readonly TimelineMarker[], axis: Pick<TimelineAxis, "start" | "end">, widthPx: number): MarkerGroup[];
