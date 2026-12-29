import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ModelError, type Extractor } from './groq.js';
import { FAULT_TOPICS, TOPICS, type Topic } from './topics.js';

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
      english: z.boolean(),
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
  /** Sentences judged to be greetings or headings, listed so a person can check that. */
  skipped: { text: string; night: ProseNight | null }[];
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

/** Words that chatter does not contain; a backstop for when the model dismisses a small fault. */
const TROUBLE =
  /\b(?:broken|faulty?|acting up|not working|stopped working|leak\w*|missing|stuck|problem|issue|complain\w*|urgent)\b/i;
const HEADING = /^#{1,6}\s/;

/** Text left after removing every used quote, one sentence at a time. */
function leftovers(source: Paragraph, spans: { start: number; end: number }[]): Paragraph[] {
  const result: Paragraph[] = [];
  const add = (from: number, to: number) => {
    for (const match of source.text.slice(from, to).matchAll(/[^.!?。！？\n]+[.!?。！？]*/gu)) {
      const text = match[0].replace(/^[\s\-*•>]+/, '').trim();
      if (!/[\p{L}\p{N}]{2,}/u.test(text)) continue;
      const at = from + match.index + match[0].indexOf(text);
      result.push({ text, offset: source.offset + at });
    }
  };
  let from = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.start > from) add(from, span.start);
    from = Math.max(from, span.end);
  }
  add(from, source.text.length);
  return result;
}

function checkNights(paragraphs: Paragraph[], raw: Extraction, note: Note) {
  return raw.nights
    .flatMap((night) => {
      const source = paragraphs[night.paragraph];
      const found = source && locate(night.heading, source.text);
      if (!found || !night.morning_day || !night.morning_month) return [];
      // The heading must really contain the morning's day, or the evening before it.
      const days = numbers(source.text.slice(found.start, found.end)).map(Number);
      const day = night.morning_day;
      const monthStart = day === 1 && days.some((d) => d >= 28);
      if (!days.includes(day) && !days.includes(day - 1) && !monthStart) {
        note(night.paragraph, 'night date not supported by its heading, dropped');
        return [];
      }
      const heading = source.text.slice(found.start, found.end);
      return [{ paragraph: night.paragraph, day, month: night.morning_month, heading }];
    })
    .sort((a, b) => a.paragraph - b.paragraph);
}

type Note = (paragraph: number, what: string) => void;
type RawEntry = Extraction['entries'][number];

/** Checks one model entry against its paragraph; null when it is chatter or not in the source. */
function checkEntry(item: RawEntry, source: Paragraph, night: ProseNight | null, note: Note) {
  // The list marker is layout, not part of what was written.
  let found = locate(item.quote.replace(/^\s*[-*•]\s+/, ''), source.text);
  if (!found) {
    note(item.paragraph, 'quote not found in the source, entry dropped');
    return null;
  }
  if (item.topic === 'none') return null;
  const rooms = [...new Set(item.rooms.map((room) => room.replace(/^\D+(?=\d)/, '').trim()))];
  const names = (text: string) => (room: string) =>
    new RegExp(`(?<!\\d)${escape(room)}(?!\\d)`).test(text);
  // The room can stand in another part of the same paragraph; then the whole paragraph is evidence.
  const cut = source.text.slice(found.start, found.end);
  if (!rooms.every(names(cut)) && rooms.every(names(source.text))) {
    const marker = /^\s*[-*•]\s+/.exec(source.text)?.[0].length ?? 0;
    found = { start: marker, end: source.text.length };
  }
  const quote = source.text.slice(found.start, found.end);
  const inQuote = (text: string | null) => text !== null && locate(text, quote) !== null;

  const supported = rooms.filter(names(quote));
  if (supported.length < rooms.length) note(item.paragraph, 'room not in the quote, dropped');

  // A digit in the summary that is not in the quote means the model added a fact.
  const known = new Set(numbers(quote));
  const invented = numbers(item.summary).some((n) => !known.has(n));
  if (invented) note(item.paragraph, 'summary had an unsupported number, original text used');
  // English needs no summary: the writer's own words cannot be distorted.
  const translate = !item.english || /[^\p{Script=Latin}\p{Script=Common}]/u.test(quote);

  let status = item.status;
  if ((status === 'resolved' || status === 'assumed') && !inQuote(item.status_quote)) {
    note(item.paragraph, `"${status}" without evidence, kept open`);
    status = 'open';
  }
  if (status === 'info' && FAULT_TOPICS.has(item.topic)) {
    note(item.paragraph, 'fault marked as a routine note, kept open');
    status = 'open';
  }
  const departureOk = item.departure !== 'none' && inQuote(item.departure_quote);
  const entry: ProseEntry = {
    quote,
    offset: source.offset + found.start,
    night,
    topic: item.topic,
    summary: translate && !invented && item.summary.trim() ? item.summary.trim() : quote,
    rooms: supported,
    guest: inQuote(item.guest) ? item.guest : null,
    status,
    departure: departureOk ? item.departure : 'none',
    departureQuote: departureOk ? item.departure_quote : null,
    missing: item.missing.filter((m) => m !== 'none'),
    classified: true,
  };
  return { entry, span: found };
}

/**
 * Accepts only model output that the source supports, and accounts for every sentence: it becomes
 * an entry, gets a second look on its own, or is listed as skipped. Nothing disappears silently.
 */
export async function readParagraphs(
  paragraphs: Paragraph[],
  ask: (texts: string[]) => Promise<Extraction>,
): Promise<CheckedLog> {
  const corrections: string[] = [];
  const note: Note = (paragraph, what) => corrections.push(`paragraph ${paragraph}: ${what}`);
  const raw = await ask(paragraphs.map((p) => p.text));

  const nights = checkNights(paragraphs, raw, note);
  const nightFor = (paragraph: number) =>
    nights.findLast((night) => night.paragraph <= paragraph) ?? null;
  const entries: ProseEntry[] = [];
  const spans = paragraphs.map((): { start: number; end: number }[] => []);
  const accept = (item: RawEntry, source: Paragraph | undefined, night: ProseNight | null) => {
    const checked = source && checkEntry(item, source, night, note);
    if (!checked) return null;
    // One routine sentence can be reported twice under two topics; keep the first.
    const repeat = entries.some(
      (e) => e.offset === checked.entry.offset && e.quote === checked.entry.quote,
    );
    if (!repeat || checked.entry.status !== 'info') entries.push(checked.entry);
    return checked.span;
  };
  for (const item of raw.entries) {
    const span = accept(item, paragraphs[item.paragraph], nightFor(item.paragraph));
    if (span) spans[item.paragraph]!.push(span);
  }
  const claims = raw.entries.filter((item) => item.topic !== 'none').length;
  if (claims && !entries.length) {
    throw new ModelError('bad_output', 'no model quote matched the source');
  }

  const skipped: CheckedLog['skipped'] = [];
  const doubtful: { part: Paragraph; night: ProseNight | null }[] = [];
  const firstNight = nights[0]?.paragraph ?? 0;
  paragraphs.forEach((source, index) => {
    const night = nightFor(index);
    for (const part of leftovers(source, spans[index]!)) {
      const structural =
        index < firstNight ||
        nights.some((n) => n.paragraph === index && n.heading.includes(part.text)) ||
        HEADING.test(source.text) ||
        /[:：]$/.test(part.text);
      if (structural) skipped.push({ text: part.text, night });
      else doubtful.push({ part, night });
    }
  });

  if (doubtful.length) {
    // Alone, a sentence cannot hide behind the greeting it was written next to.
    const second = await ask(doubtful.map(({ part }) => part.text));
    doubtful.forEach(({ part, night }, index) => {
      const answers = second.entries.filter((item) => item.paragraph === index);
      const used = answers.filter((item) => accept(item, part, night)).length;
      if (used) return;
      if (
        answers.length &&
        answers.every((item) => item.topic === 'none') &&
        !TROUBLE.test(part.text)
      ) {
        skipped.push({ text: part.text, night });
        return;
      }
      note(index, 'second look gave no usable answer, passed through unread');
      entries.push({
        quote: part.text,
        offset: part.offset,
        night,
        topic: 'other',
        summary: part.text,
        rooms: [],
        guest: null,
        status: 'open',
        departure: 'none',
        departureQuote: null,
        missing: [],
        classified: false,
      });
    });
  }
  return { entries: entries.sort((a, b) => a.offset - b.offset), skipped, corrections };
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const CACHE_LIMIT = 200;
/** How long one log may wait for model quota in total. */
const QUOTA_BUDGET_MS = 90_000;

/** Reads a log once per distinct text, so repeated requests get the same facts. */
export function createLogReader(extract: Extractor | null) {
  // Holds promises, so simultaneous requests for one log share a single reading.
  const cache = new Map<string, Promise<CheckedLog>>();

  return async (prose: string): Promise<CheckedLog & { cached: boolean }> => {
    const paragraphs = splitParagraphs(prose);
    if (!paragraphs.length) return { entries: [], skipped: [], corrections: [], cached: false };
    const key = createHash('sha256').update(prose).digest('hex');
    const hit = cache.get(key);
    if (hit) return { ...(await hit), cached: true };
    if (!extract) throw new ModelError('not_configured', 'GROQ_API_KEY is not set');

    const deadline = Date.now() + QUOTA_BUDGET_MS;
    const ask = async (texts: string[]): Promise<Extraction> => {
      for (let failures = 0; ;) {
        try {
          return await extract(texts);
        } catch (error) {
          if (!(error instanceof ModelError)) throw error;
          if (error.reason === 'rate_limited') {
            const wait = Math.max(1, error.retryAfter ?? Infinity) * 1000;
            if (Date.now() + wait > deadline) throw error;
            await new Promise((resolve) => setTimeout(resolve, wait));
          } else if (++failures > 1) {
            throw error;
          }
        }
      }
    };
    const reading = readParagraphs(paragraphs, ask);
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    cache.set(key, reading);
    // A failure is not a reading: the next request must try again.
    reading.catch(() => cache.delete(key));
    return { ...(await reading), cached: false };
  };
}
