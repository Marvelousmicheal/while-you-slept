const CLOCK_TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const HOUR_MS = 60 * 60_000;

/** The next time the local clock shows `value`, so `07:00` given in the evening means tomorrow morning. */
export function nextClockTime(value: string, now: Date): Date {
  const match = CLOCK_TIME.exec(value);
  if (!match) throw new Error(`"${value}" is not a time: use HH:MM, from 00:00 to 23:59`);
  const [hour, minute] = [Number(match[1]), Number(match[2])];
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
  return today > now ? today : new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hour, minute);
}

export function hoursFrom(value: string, now: Date): Date {
  const hours = Number(value);
  if (value.trim() === "" || !Number.isFinite(hours) || hours <= 0) throw new Error(`"${value}" is not a number of hours above 0`);
  return new Date(now.getTime() + hours * HOUR_MS);
}
