const ABSOLUTE = /\bresets?\b[^\n]*?\((\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})\)/gi;
const RELATIVE = /\bresets? in (?=\d)(?:(\d+)h)?\s*(?:(\d+)m\b)?/gi;

function absoluteReset(output: string): Date | null {
  const match = [...output.matchAll(ABSOLUTE)].at(-1);
  if (!match) return null;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day, hour, minute);
  // Date rolls an impossible date such as month 13 over into a valid one.
  return date.getMonth() === month - 1 && date.getDate() === day && hour < 24 && minute < 60 ? date : null;
}

function relativeReset(output: string, now: Date): Date | null {
  const match = [...output.matchAll(RELATIVE)].at(-1);
  if (!match || (match[1] === undefined && match[2] === undefined)) return null;
  const minutes = Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
  return new Date(now.getTime() + minutes * 60_000);
}

/** When the limit resets, as an ISO time. Tirion prints the absolute time in local time. */
export function parseResetTime(output: string, now: Date): string | null {
  return (absoluteReset(output) ?? relativeReset(output, now))?.toISOString() ?? null;
}
