import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ModelError, type Extractor } from './groq.js';
import { TOPICS, type Topic } from './topics.js';

export const extractionSchema = z.object({
  nights: z.array(
    z.object({
      paragraph: z.number().int(),
      heading: z.string(),
      morning_day: z.number().int().nullable(),
      morning_month: z.number().int().nullable(),
    }),
  ),
  entries: z.array(
    z.object({
      paragraph: z.number().int(),
      quote: z.string(),
      summary: z.string(),
      topic: z.enum([...TOPICS, 'none']),
      rooms: z.array(z.string()),
      guest: z.string().nullable(),
      status: z.enum(['open', 'resolved', 'assumed', 'info']),
      status_quote: z.string().nullable(),
      departure_quote: z.string().nullable(),
      departure: z.enum(['today', 'tomorrow', 'other', 'none']),
      missing: z.array(z.enum(['room', 'guest', 'none'])),
    }),
  ),
});
export type Extraction = z.infer<typeof extractionSchema>;

export interface ProseNight {
  day: number;
  month: number;
}

/** A model entry after code has checked it against the source. */
export interface ProseEntry {
  quote: string;
  offset: number;
  night: ProseNight | null;
  topic: Topic;
  summary: string;
  rooms: string[];
  guest: string | null;
  status: 'open' | 'resolved' | 'assumed' | 'info';
  departure: 'today' | 'tomorrow' | 'other' | 'none';
  departureQuote: string | null;
  missing: ('room' | 'guest')[];
  /** False when code had to add this paragraph because the model skipped it. */
  classified: boolean;
}

export interface CheckedLog {
  entries: ProseEntry[];
  /** What the checks changed or dropped, for the production log. Contains no log text. */
  corrections: string[];
}

interface Paragraph {
  text: string;
  offset: number;
}

export function splitParagraphs(prose: string): Paragraph[] {
  const result: Paragraph[] = [];
  // Blank lines and bullet or heading starts separate paragraphs; offsets point into the original.
  const pattern = /(?:^|\n)(?=\s*(?:[-*•]|\d+[.)]|#{1,6})\s)|\n\s*\n/g;
  let start = 0;
  const push = (end: number) => {
    const raw = prose.slice(start, end);
    const text = raw.trim();
    if (/[\p{L}\p{N}]/u.test(text)) result.push({ text, offset: start + raw.indexOf(text) });
  };
  for (const match of prose.matchAll(pattern)) {
    push(match.index);
    start = match.index;
  }
  push(prose.length);
  return result;
}

/** Finds the quote in the source. Only whitespace and quote style may differ; returns source text. */
export function locate(quote: string, source: string): { start: number; end: number } | null {
  const wanted = quote.trim();
  if (!wanted) return null;
  const exact = source.indexOf(wanted);
  if (exact >= 0) return { start: exact, end: exact + wanted.length };
  const pattern = wanted
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/["“”]/g, '["“”]')
    .replace(/['‘’]/g, "['‘’]")
    .replace(/[-–—‑]/g, '[-–—‑]')
    .replace(/\s+/g, '\\s+');
  const match = new RegExp(pattern, 'u').exec(source);
  return match && { start: match.index, end: match.index + match[0].length };
}

const numbers = (text: string) => text.match(/\d+/g) ?? [];

export function checkExtraction(paragraphs: Paragraph[], raw: Extraction): CheckedLog {
  const corrections: string[] = [];
  const note = (paragraph: number, what: string) =>
    corrections.push(`paragraph ${paragraph}: ${what}`);

  const nights = raw.nights
    .flatMap((night) => {
      const source = paragraphs[night.paragraph];
      const found = source && locate(night.heading, source.text);
      if (!found || !night.morning_day || !night.morning_month) return [];
      // The heading must really contain the morning's day, or the evening before it.
      const days = numbers(source.text.slice(found.start, found.end)).map(Number);
      const day = night.morning_day;
      if (
        !days.includes(day) &&
        !days.includes(day - 1) &&
        !(day === 1 && days.some((d) => d >= 28))
      ) {
        note(night.paragraph, 'night date not supported by its heading, dropped');
        return [];
      }
      return [{ paragraph: night.paragraph, day, month: night.morning_month }];
    })
    .sort((a, b) => a.paragraph - b.paragraph);
  const nightFor = (paragraph: number) =>
    nights.findLast((night) => night.paragraph <= paragraph) ?? null;

  const covered = new Set<number>(raw.nights.map((night) => night.paragraph));
  const entries: ProseEntry[] = [];

  for (const item of raw.entries) {
    const source = paragraphs[item.paragraph];
    const found = source && locate(item.quote, source.text);
    if (!found) {
      note(item.paragraph, 'quote not found in the source, entry dropped');
      continue;
    }
    if (item.topic === 'none') {
      // A skipped paragraph that names a room or a matter must not vanish as small talk.
      if (item.rooms.length === 0) covered.add(item.paragraph);
      continue;
    }
    covered.add(item.paragraph);
    const quote = source.text.slice(found.start, found.end);
    const inQuote = (text: string | null) => text !== null && locate(text, quote) !== null;

    const rooms = [...new Set(item.rooms.map((room) => room.replace(/^\D+(?=\d)/, '').trim()))];
    const supported = rooms.filter((room) =>
      new RegExp(`(?<!\\d)${escape(room)}(?!\\d)`).test(quote),
    );
    if (supported.length < rooms.length) note(item.paragraph, 'room not in the quote, dropped');

    // A digit in the summary that is not in the quote means the model added a fact.
    const known = new Set(numbers(quote));
    const invented = numbers(item.summary).some((n) => !known.has(n));
    if (invented) note(item.paragraph, 'summary had an unsupported number, original text used');

    let status = item.status;
    if ((status === 'resolved' || status === 'assumed') && !inQuote(item.status_quote)) {
      note(item.paragraph, `"${status}" without evidence, kept open`);
      status = 'open';
    }
    const departureOk = item.departure !== 'none' && inQuote(item.departure_quote);
    entries.push({
      quote,
      offset: source.offset + found.start,
      night: nightFor(item.paragraph),
      topic: item.topic,
      summary: invented || !item.summary.trim() ? quote : item.summary.trim(),
      rooms: supported,
      guest: inQuote(item.guest) ? item.guest : null,
      status,
      departure: departureOk ? item.departure : 'none',
      departureQuote: departureOk ? item.departure_quote : null,
      missing: item.missing.filter((m) => m !== 'none'),
      classified: true,
    });
  }

  paragraphs.forEach((paragraph, index) => {
    if (covered.has(index)) return;
    note(index, 'not covered by the model, passed through unread');
    entries.push({
      quote: paragraph.text,
      offset: paragraph.offset,
      night: nightFor(index),
      topic: 'other',
      summary: paragraph.text,
      rooms: [],
      guest: null,
      status: 'open',
      departure: 'none',
      departureQuote: null,
      missing: [],
      classified: false,
    });
  });
  return { entries: entries.sort((a, b) => a.offset - b.offset), corrections };
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const CACHE_LIMIT = 200;

/** Reads a log once per distinct text, so repeated requests get the same facts. */
export function createLogReader(extract: Extractor | null) {
  const cache = new Map<string, CheckedLog>();

  return async (prose: string): Promise<CheckedLog & { cached: boolean }> => {
    const paragraphs = splitParagraphs(prose);
    if (!paragraphs.length) return { entries: [], corrections: [], cached: false };
    const key = createHash('sha256').update(prose).digest('hex');
    const hit = cache.get(key);
    if (hit) return { ...hit, cached: true };
    if (!extract) throw new ModelError('not_configured', 'GROQ_API_KEY is not set');

    const texts = paragraphs.map((p) => p.text);
    const raw = await extract(texts).catch((error: unknown) => {
      if (error instanceof ModelError && error.reason !== 'rate_limited') return extract(texts);
      throw error;
    });
    const checked = checkExtraction(paragraphs, raw);
    if (!checked.entries.some((entry) => entry.classified) && raw.entries.length > 0) {
      const onlyChatter = raw.entries.every((entry) => entry.topic === 'none');
      if (!onlyChatter) throw new ModelError('bad_output', 'no model quote matched the source');
    }
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    cache.set(key, checked);
    return { ...checked, cached: false };
  };
}
