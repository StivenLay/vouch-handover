import { readFileSync } from 'node:fs';
import { splitParagraphs, type Extraction } from '../src/extract.js';
import type { Extractor } from '../src/groq.js';

const read = (name: string) => readFileSync(new URL(`../data/${name}`, import.meta.url), 'utf8');

export const feed = JSON.parse(read('events.json')) as {
  hotel: { id: string; name: string; timezone: string };
  events: Record<string, unknown>[];
};
export const prose = read('night-logs.md');

export const request = (morningDate: string, over: Record<string, unknown> = {}) => ({
  hotel: feed.hotel,
  events: feed.events,
  proseText: prose,
  morningDate,
  ...over,
});

type RawEntry = Extraction['entries'][number];

/** A model entry with defaults, so tests only state what matters. */
export const raw = (over: Partial<RawEntry> & { quote: string }): RawEntry => ({
  paragraph: 0,
  english: true,
  summary: over.quote,
  topic: 'other',
  rooms: [],
  guest: null,
  status: 'open',
  status_quote: null,
  departure_quote: null,
  departure: 'none',
  missing: [],
  ...over,
});

/** Hand-written reading of the sample log: what a correct model answer looks like. */
export const readSample: Extractor = async (paragraphs) => {
  // Second look: leftover sentences arrive alone.
  if (!paragraphs.some((p) => p.includes('Night of Wed'))) {
    return {
      nights: [],
      entries: paragraphs.map((quote, paragraph) =>
        raw({ paragraph, quote, topic: quote.startsWith('Coffee machine') ? 'equipment' : 'none' }),
      ),
    };
  }
  const at = (text: string) => paragraphs.findIndex((p) => p.includes(text));
  const whole = (text: string) => paragraphs[at(text)]!.replace(/^- /, '');
  const item = (text: string, over: Partial<RawEntry>) =>
    raw({ paragraph: at(text), quote: whole(text), summary: whole(text), ...over });
  const chatter = (text: string) => raw({ paragraph: at(text), quote: text, topic: 'none' });
  return {
    nights: [
      {
        paragraph: at('Night of Wed'),
        heading: 'Night of Wed 27 May → morning Thu 28 May',
        morning_day: 28,
        morning_month: 5,
      },
    ],
    entries: [
      chatter('Night logs'),
      chatter('Some nights'),
      chatter('Hi all'),
      chatter('Few things to pass on'),
      raw({
        paragraph: at('gentleman in 210'),
        quote: 'One late check-in around 1am, gentleman in 210, all fine, deposit taken.',
        topic: 'check_in',
        rooms: ['210'],
        status: 'info',
      }),
      item('112 aircon', { topic: 'aircon', rooms: ['112'] }),
      item('(near 215)', { topic: 'leak', rooms: ['215'] }),
      item('no-show', {
        english: false,
        summary:
          'The 312 no-show (last night guaranteed booking): one night was charged under the booking terms; the writer says this is settled.',
        topic: 'no_show',
        rooms: ['312'],
        status: 'resolved',
        status_quote: '这件事 settle 了',
      }),
      item('wifi', {
        topic: 'wifi',
        status: 'assumed',
        status_quote: 'I assume it sorted itself out',
        missing: ['room'],
      }),
      item('309 —', { topic: 'deposit', rooms: ['309'] }),
      item('205 had the door', { topic: 'occupancy', rooms: ['205'], guest: 'Mr Chen' }),
      item('208 房', {
        english: false,
        summary:
          'The guest in 208 came down to say the room safe will not open; their passport and some cash are locked inside, and they check out early tomorrow morning to catch a flight. Resetting the code did not work; maintenance or a safe company is needed soon.',
        topic: 'safe',
        rooms: ['208'],
        departure: 'tomorrow',
        departure_quote: '明天一早要退房赶飞机',
      }),
      // The real model did this: a sign-off and a fault, together called chatter.
      item('Coffee machine', { topic: 'none' }),
    ],
  };
};

export { splitParagraphs };
