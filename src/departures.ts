import type { Entry } from './entries.js';
import { addDays, formatDate, localDate, localTime, monthNumber, nearestDate } from './time.js';

/** What one entry says about when a guest leaves. Several dates mean the wording is ambiguous. */
export interface Departure {
  entry: Entry;
  dates: string[];
  basis: string;
}

const LEAVING = String.raw`(?:check(?:s|ing|ed)?[- ]?out|checkout|leav(?:es?|ing)|depart\w*|flight)`;
const NIGHTS = /\bstay(?:s|ing)?\s+(?:for\s+)?(\d{1,2})\s+nights?\b/i;
const EXPLICIT = new RegExp(
  String.raw`(?:through|until|${LEAVING})[^.]{0,40}?\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b`,
  'i',
);
const TOMORROW = new RegExp(`${LEAVING}[^.]*\\btomorrow\\b|\\btomorrow\\b[^.]*${LEAVING}`, 'i');
const TODAY = new RegExp(
  `${LEAVING}[^.]*\\b(?:today|this morning)\\b|\\b(?:today|this morning)\\b[^.]*${LEAVING}`,
  'i',
);
const CLOCK = new RegExp(`${LEAVING}\\s+(?:at\\s+)?([01]?\\d|2[0-3]):([0-5]\\d)`, 'i');

export function departuresOf(entry: Entry, timezone: string): Departure[] {
  const found: Departure[] = [];
  const add = (dates: (string | null)[], basis: string) => {
    const known = [...new Set(dates.filter((date): date is string => date !== null))];
    if (known.length) found.push({ entry, dates: known, basis });
  };
  // For a shift that ends on `morning`, night one is the evening before.
  const firstNight = addDays(entry.morning, -1);
  const written = entry.exact ? localDate(entry.at, timezone) : null;

  const nights = NIGHTS.exec(entry.summary);
  if (nights) {
    const date = addDays(firstNight, Number(nights[1]));
    add([date], `${nights[1]} nights from ${formatDate(firstNight)} means ${formatDate(date)}`);
  }
  const explicit = EXPLICIT.exec(entry.summary);
  if (explicit) {
    const date = nearestDate(Number(explicit[1]), monthNumber(explicit[2]!), entry.morning);
    if (date) add([date], `says ${formatDate(date)}`);
  }
  if (entry.departure === 'tomorrow' || (entry.kind === 'event' && TOMORROW.test(entry.summary))) {
    // After midnight "tomorrow" may mean the coming morning or the next calendar day.
    const dates =
      written && written !== entry.morning
        ? [entry.morning]
        : [entry.morning, addDays(entry.morning, 1)];
    const time = written
      ? `${formatDate(written)} ${localTime(entry.at, timezone)}`
      : `the ${entry.when}`;
    add(
      dates,
      `written ${written ? time : `in ${time}`}, "tomorrow" means ${dates.map(formatDate).join(' or ')}`,
    );
  } else if (entry.departure === 'today' || (entry.kind === 'event' && TODAY.test(entry.summary))) {
    add([entry.morning], `leaving on the morning of ${formatDate(entry.morning)}`);
  }
  const clock = entry.exact && CLOCK.exec(entry.summary);
  if (clock) {
    const time = `${clock[1]!.padStart(2, '0')}:${clock[2]}`;
    const date = time > localTime(entry.at, timezone) ? written! : addDays(written!, 1);
    add([date], `leaving at ${time} on ${formatDate(date)}`);
  }
  return found;
}
