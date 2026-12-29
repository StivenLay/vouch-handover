const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export const SHIFT_END_HOUR = 7;

export function offsetMs(timezone: string): number {
  const [hours, minutes] = timezone.slice(1).split(':').map(Number);
  return (timezone.startsWith('-') ? -1 : 1) * (hours! * 60 + minutes!) * MINUTE;
}

/** 07:00 hotel time on that date, as epoch ms. */
export function shiftEnd(date: string, timezone: string): number {
  return Date.parse(`${date}T00:00:00Z`) + SHIFT_END_HOUR * 60 * MINUTE - offsetMs(timezone);
}

/** The morning whose handover first covers this moment: after 07:00 belongs to the next morning. */
export function morningOf(at: number, timezone: string): string {
  const local = at + offsetMs(timezone);
  return new Date(local - SHIFT_END_HOUR * 60 * MINUTE - 1 + DAY).toISOString().slice(0, 10);
}

export function localDate(at: number, timezone: string): string {
  return new Date(at + offsetMs(timezone)).toISOString().slice(0, 10);
}

export function localTime(at: number, timezone: string): string {
  return new Date(at + offsetMs(timezone)).toISOString().slice(11, 16);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

export function formatDate(date: string): string {
  const month = MONTHS[Number(date.slice(5, 7)) - 1]!;
  return `${Number(date.slice(8))} ${month[0]!.toUpperCase()}${month.slice(1)}`;
}

/** Day and month without a year: use the year that lands closest to a known date. */
export function nearestDate(day: number, month: number, near: string): string | null {
  const year = Number(near.slice(0, 4));
  const candidates = [year - 1, year, year + 1]
    .map((y) => new Date(Date.UTC(y, month - 1, day)))
    .filter((d) => d.getUTCMonth() === month - 1 && d.getUTCDate() === day)
    .map((d) => d.toISOString().slice(0, 10));
  const distance = (d: string) => Math.abs(Date.parse(d) - Date.parse(near));
  return candidates.sort((a, b) => distance(a) - distance(b))[0] ?? null;
}

export function monthNumber(name: string): number {
  return MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
}

/** First date on or after `from` that falls on the named weekday. */
export function nextWeekday(name: string, from: string): string {
  const target = WEEKDAYS.indexOf(name.toLowerCase());
  const current = new Date(`${from}T00:00:00Z`).getUTCDay();
  return addDays(from, (target - current + 7) % 7);
}
