import { runDate } from "../run/runDir.js";
import { inlineTokens } from "./inlineTokens.js";
import { resumeLabel } from "./view.js";

const ISO_TIME = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
const RESUME_COUNT = /^- Resumes: \d/;
const RESUME_ITEM = /^ {2}- (\S+Z): (\S.*)$/;

export interface ResumeRow {
  time: string;
  place: string;
}

export interface ReportParts {
  intro: string;
  resumes: ResumeRow[];
  rest: string;
}

/** Without a time zone these use the one of this machine, which is also the reader's: the server only listens on 127.0.0.1. */
export function clockTime(iso: string, timeZone?: string): string {
  const text = new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone });
  return text.replaceAll("\u202F", " ");
}

export function longDate(runId: string): string {
  return new Date(`${runDate(runId)}T00:00:00Z`).toLocaleDateString("en-US", { dateStyle: "full", timeZone: "UTC" });
}

/** Code and links stay as they are, so a time inside a branch name or an address is not changed. */
export function withClockTimes(line: string, timeZone?: string): string {
  const localize = (text: string): string => text.replaceAll(ISO_TIME, (iso) => clockTime(iso, timeZone));
  let out = "";
  let last = 0;
  for (const { start, end } of inlineTokens(line)) {
    out += localize(line.slice(last, start)) + line.slice(start, end);
    last = end;
  }
  return out + localize(line.slice(last));
}

function resumeRow(line: string, timeZone?: string): ResumeRow | undefined {
  const [, iso, message] = RESUME_ITEM.exec(line) ?? [];
  if (!iso || !message) return undefined;
  const place = /step: \w+/.test(message) ? resumeLabel(message).replace(/^Resumed d/, "D") : message.replace(/^resumed at /, "");
  return { time: clockTime(iso, timeZone), place: place.charAt(0).toUpperCase() + place.slice(1) };
}

export function reportParts(runId: string, markdown: string, timeZone?: string): ReportParts {
  const dated = markdown.replace(`# Morning report: ${runId}`, `# Morning report: ${longDate(runId)}`);
  const lines = dated.replaceAll("\r\n", "\n").split("\n");
  const resumesStart = lines.findIndex((line) => RESUME_COUNT.test(line)) + 1;
  const resumes: ResumeRow[] = [];
  for (const line of resumesStart > 0 ? lines.slice(resumesStart) : []) {
    const row = resumeRow(line, timeZone);
    if (!row) break;
    resumes.push(row);
  }
  const localized = (part: readonly string[]): string => part.map((line) => withClockTimes(line, timeZone)).join("\n");
  return {
    intro: localized(lines.slice(0, resumesStart)),
    resumes,
    rest: localized(lines.slice(resumesStart + resumes.length)),
  };
}
