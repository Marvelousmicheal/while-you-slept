export type LogHighlight = "resume" | "handoff" | null;

/** `pages`, `pause` and `watch` rows repeat, so the dashboard folds a run of them into one row. */
export type StoryKind = "plain" | "pages" | "resume" | "pause" | "watch" | "problem";

/** `{fix}` stands for the problem a fix branch works on and `{pr}` for a link to `url`; the page fills both in. */
export interface Story {
  text: string;
  kind: StoryKind;
  url: string | null;
}

export interface LogEntry {
  ts: string;
  level: string;
  agent: string;
  target: string | null;
  event: string;
  message: string;
  highlight: LogHighlight;
  bookkeeping: boolean;
  branch: string | null;
  story: Story | null;
}

export interface TimelineMarker {
  at: string;
  kind: "stage" | "resume" | "pause";
  target: string | null;
  label: string;
}

/** Start, finish and resumes come from the ledger, not the log. */
const STAGE_EVENTS: Readonly<Record<string, string>> = {
  "scout.done": "Scouted",
  "audit.done": "Audited",
  "gate.pr_opened": "PR opened",
  "target.failed": "Gave up",
};
/** Omega's own input and output nodes are not role handoffs. */
const NOT_HANDOFFS = new Set(["", "input finished", "output finished"]);
const BOOKKEEPING_EVENTS = new Set(["omega.checkpoint", "omega.step.started"]);

/** Long messages (stack traces, browser logs) are cut to keep the page light. */
export const MAX_MESSAGE_LENGTH = 400;

const RESUME_EVENTS = new Set(["run.resumed", "omega.resume"]);
const NEWLINE = 0x0a;
const BRANCH_PREFIX = /^(night-shift\/\S+?):\s*/;
const STEP_WORDS: Readonly<Record<string, string>> = {
  scouting: "scouting",
  auditing: "auditing",
  fixing: "fixing",
  verifying: "checking a fix",
};

export function highlightOf(event: string): LogHighlight {
  if (RESUME_EVENTS.has(event)) return "resume";
  return event === "omega.handoff" ? "handoff" : null;
}

/** Omega's own progress lines, which say nothing about the night's work. */
export function isBookkeeping(event: string, message: string): boolean {
  return BOOKKEEPING_EVENTS.has(event) || (event === "omega.handoff" && NOT_HANDOFFS.has(message));
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function shorten(message: string): string {
  return message.length > MAX_MESSAGE_LENGTH ? `${message.slice(0, MAX_MESSAGE_LENGTH - 1)}…` : message;
}

function seconds(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  return total < 60 ? `${total}s` : `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, "0")}s`;
}

function afterBranch(message: string): string {
  return message.replace(BRANCH_PREFIX, "");
}

const story = (text: string, kind: StoryKind = "plain", url: string | null = null): Story => ({ text, kind, url });

function resumeStory(message: string): Story {
  const step = STEP_WORDS[/step: (\w+)/.exec(message)?.[1] ?? ""];
  return story(step ? `Picked up where it stopped, while ${step}` : "Picked up where it stopped", "resume");
}

function tirionStory(message: string, fields: Record<string, unknown>): Story {
  const status = text(fields.status) ?? /^(\w+)/.exec(message)?.[1] ?? "";
  const ms = Number(/in (\d+) ms/.exec(message)?.[1]);
  if (status !== "succeeded") return story(`Tirion's attempt on {fix} ${status || "failed"}`, "problem");
  return story(Number.isFinite(ms) ? `Tirion finished {fix} in ${seconds(ms)}` : "Tirion finished {fix}");
}

function gateStory(message: string, fields: Record<string, unknown>): Story {
  const result = afterBranch(message);
  const pass = typeof fields.pass === "boolean" ? fields.pass : result === "pass";
  return pass ? story("Build, tests and scope checks passed for {fix}") : story(`Checks failed for {fix}: ${result}`, "problem");
}

function siteOf(fields: Record<string, unknown>): string {
  return text(fields.target) ?? "a site";
}

function capitalize(message: string): string {
  return message.charAt(0).toUpperCase() + message.slice(1);
}

/** "3 pull requests open, 1 merged, 0 closed" becomes "Checked 4 pull requests: 3 open, 1 merged". */
function prCheckStory(_message: string, fields: Record<string, unknown>): Story {
  const labels = [["open", "open"], ["merged", "merged"], ["closed", "closed"], ["unknown", "could not be checked"]] as const;
  const counts = labels.map(([field, label]) => ({ label, count: Number(fields[field] ?? 0) })).filter(({ count }) => count > 0);
  const total = counts.reduce((sum, { count }) => sum + count, 0);
  if (total === 0) return story("No pull requests to check yet");
  const checked = `Checked ${total} pull request${total === 1 ? "" : "s"}`;
  if (counts.length > 1 || counts[0]?.label !== "open") return story(`${checked}: ${counts.map(({ label, count }) => `${count} ${label}`).join(", ")}`);
  return story(`${checked}: ${total === 1 ? "still open" : "all still open"}`);
}

type StoryRule = (message: string, fields: Record<string, unknown>) => Story | null;

const STORIES: Readonly<Record<string, StoryRule>> = {
  "run.started": (m) => story(`Started work on ${m.split(": ").slice(1).join(": ") || "the targets"}`),
  "run.resumed": (m) => resumeStory(m),
  "scout.done": (m) => story(`Found ${m}`),
  "site.checked": () => story("Checked robots.txt and sitemap.xml"),
  "page.audited": () => story("Audited 1 page", "pages"),
  "page.failed": (_m, f) => story(`Could not audit ${text(f.page) ?? "a page"}`, "problem"),
  "audit.done": (m) => story(`Audit finished: ${m.replace(/\ba11y\b/, "accessibility")}`),
  "fixer.existing_fix": () => story("Found an earlier fix for {fix}, checking it again"),
  "fixer.pr_exists": (m) => story("{fix} already has {pr} waiting for review", "plain", urlIn(m)),
  "fixer.pr_closed": (m) => story("{pr} for {fix} was closed without merging", "plain", urlIn(m)),
  "fixer.pr_merged": (m) => story("{pr} was merged but {fix} is still there, fixing it again", "plain", urlIn(m)),
  "fixer.usage_limit": () => story("Hit the usage limit", "pause"),
  "tirion.start": (m) => {
    const attempt = Number(/attempt (\d+)/.exec(m)?.[1]);
    return story(attempt > 1 ? `Tirion started fixing {fix}, attempt ${attempt}` : "Tirion started fixing {fix}");
  },
  "tirion.finished": tirionStory,
  "fixer.attempt_failed": () => story("The attempt on {fix} failed", "problem"),
  "gate.checked": gateStory,
  "gate.back_to_fixer": (m) => story(`Sent {fix} back to Tirion: ${afterBranch(m)}`, "problem"),
  "gate.pr_opened": (m) => story("Opened {pr} for {fix}", "plain", urlIn(m)),
  "gate.pr_exists": (m) => story("{fix} already has {pr}", "plain", urlIn(m)),
  "gate.sonar": (m) => story(`SonarQube quality gate: ${m.split(":")[0] ?? m}`),
  "run.waiting": () => story("Paused until the usage limit resets", "pause"),
  "run.wait_over": () => story("The usage limit reset, carrying on"),
  "run.time_up": () => story("Out of time, starting no new work"),
  "run.interrupted": () => story("The crew was stopped", "problem"),
  "round.stalled": () => story("Nothing left it can fix, stopping"),
  "patrol.started": (m) => story(capitalize(m)),
  "patrol.resumed": (m) => story(`Still ${m}`),
  "patrol.waiting": (m) => story(`Keeping watch, ${m}`, "watch"),
  "patrol.prs": prCheckStory,
  "patrol.unchanged": (_m, f) => story(`Main has not changed on ${siteOf(f)}`),
  "patrol.main_moved": (_m, f) => story(`Main moved on ${siteOf(f)}, auditing again`),
  "target.failed": () => story("Gave up on this site for tonight", "problem"),
  "target.low_disk": () => story("Low on disk space, skipping this site", "problem"),
  "report.written": () => story("Wrote the morning report"),
  "run.finished": () => story("Finished for the night"),
  "night.commit": () => story("Committed the run log"),
};

function urlIn(message: string): string | null {
  return /https?:\/\/\S+/.exec(message)?.[0] ?? null;
}

/** One plain sentence for the events that tell the night's story; null for the crew's plumbing. Errors always get one. */
export function storyOf(event: string, message: string, level: string, fields: Record<string, unknown> = {}): Story | null {
  const rule = STORIES[event];
  if (rule) return rule(message, fields);
  return level === "error" ? story(message || event, "problem") : null;
}

function parseJsonObject(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function parseLogLine(line: string): LogEntry | undefined {
  const record = parseJsonObject(line);
  const ts = text(record?.ts);
  const event = text(record?.event);
  if (!record || !ts || !event) return undefined;
  const message = shorten(text(record.message) ?? "");
  const level = text(record.level) ?? "info";
  return {
    ts,
    level,
    agent: text(record.agent) ?? "crew",
    target: text(record.target),
    event,
    message,
    highlight: highlightOf(event),
    bookkeeping: isBookkeeping(event, message),
    branch: text(record.branch) ?? BRANCH_PREFIX.exec(message)?.[1] ?? null,
    story: storyOf(event, message, level, record),
  };
}

export function timelineMarker(entry: LogEntry): TimelineMarker | undefined {
  const stage = STAGE_EVENTS[entry.event];
  if (stage) return { at: entry.ts, kind: "stage", target: entry.target, label: stage };
  if (entry.event === "run.waiting") return { at: entry.ts, kind: "pause", target: null, label: "Paused for the usage limit" };
  // Not a pause: pauses next to each other are drawn as one, which would hide the start of the watch.
  if (entry.event === "patrol.started") return { at: entry.ts, kind: "stage", target: null, label: capitalize(entry.message) };
  return undefined;
}

const RUN_EVENTS: ReadonlySet<string> = new Set(["run.started", "run.resumed", "run.finished"]);

/** A start or resume after a finish reopens the run, so only the last of these events counts; `before` is kept when none is in `entries`. */
export function finishedAt(entries: readonly Pick<LogEntry, "ts" | "event">[], before: string | null = null): string | null {
  const last = entries.findLast((entry) => RUN_EVENTS.has(entry.event));
  if (!last) return before;
  return last.event === "run.finished" ? last.ts : null;
}

export function parseLogText(chunk: string): LogEntry[] {
  return chunk
    .split("\n")
    .map((line) => parseLogLine(line))
    .filter((entry): entry is LogEntry => entry !== undefined);
}

/** Only complete lines are used, so a line still being written (or a character cut in half) is read again on the next pass. */
export function completeLines(bytes: Uint8Array): { text: string; consumed: number } {
  const consumed = bytes.lastIndexOf(NEWLINE) + 1;
  return { text: Buffer.from(bytes.subarray(0, consumed)).toString("utf8"), consumed };
}
