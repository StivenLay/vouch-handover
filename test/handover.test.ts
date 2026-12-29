import { describe, expect, it } from 'vitest';
import { createApp } from '../src/create-app.js';
import type { Extraction } from '../src/extract.js';
import type { Extractor } from '../src/groq.js';
import type { Handover, HandoverItem } from '../src/schema.js';
import { feed, prose, raw, readSample, request } from './fixture.js';

const post = (body: unknown, extract: Extractor | null = readSample) =>
  createApp(extract, () => {}).request('/handover', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

async function generate(body: unknown, extract?: Extractor | null): Promise<Handover> {
  const response = await post(body, extract);
  expect(response.status).toBe(200);
  return (await response.json()) as Handover;
}

const byRef = (handover: Handover, ref: string): HandoverItem => {
  const item = handover.items.find((i) => i.refs.includes(ref));
  if (!item) throw new Error(`no item for ${ref}`);
  return item;
};
const titled = (handover: Handover, title: RegExp) =>
  handover.items.find((i) => title.test(i.title))!;
const kinds = (item: HandoverItem) => item.flags.map((flag) => flag.kind);

const event = (over: Record<string, unknown>) => ({
  id: 'e1',
  timestamp: '2026-06-02T01:00:00+08:00',
  type: 'maintenance',
  room: '101',
  guest: null,
  description: 'Aircon not cooling.',
  status: 'unresolved',
  ...over,
});
const only = (events: unknown[], morningDate: string) =>
  request(morningDate, { events, proseText: '' });

describe('sample morning, 29 May', async () => {
  const handover = await generate(request('2026-05-29'));

  it('never uses entries logged after 07:00 that morning', () => {
    const later = ['evt_0014', 'evt_0018', 'evt_0019', 'evt_0020', 'evt_0023', 'evt_0026'];
    for (const id of later) expect(handover.sources).not.toHaveProperty(id);
    expect(JSON.stringify(handover)).not.toMatch(/48.hour|has arrived/);
  });

  it('reports the corridor leak as resolved overnight, with its whole history', () => {
    const leak = byRef(handover, 'evt_0013');
    expect(leak).toMatchObject({ state: 'newly_resolved', priority: 'fyi', action: null });
    expect(leak.refs).toContain('evt_0008');
    expect(leak.refs.some((ref) => ref.startsWith('prose_'))).toBe(true);
  });

  it('links the 312 no-show, the charge in the Chinese note and the dispute', () => {
    const item = byRef(handover, 'evt_0012');
    expect(item).toMatchObject({ priority: 'act', state: 'new_tonight' });
    expect(item.refs).toContain('evt_0010');
    expect(item.refs.map((ref) => handover.sources[ref]!.text).join()).toContain(
      '这件事 settle 了',
    );
    expect(kinds(item)).toContain('contradictory');
  });

  it('puts the 208 safe first-class with an unclear departure date', () => {
    const item = titled(handover, /208/);
    expect(item).toMatchObject({ priority: 'act', state: 'still_open' });
    expect(item.flags.find((f) => f.kind === 'ambiguous_date')?.text).toMatch(/28 May or 29 May/);
  });

  it('keeps assumed fixes open and flags what is missing', () => {
    const wifi = titled(handover, /Wifi/);
    expect(wifi).toMatchObject({ priority: 'pending', state: 'still_open' });
    expect(wifi.flags.map((f) => f.text).join()).toMatch(/only assumed.*Not recorded: room/);
    expect(kinds(byRef(handover, 'evt_0015'))).toContain('incomplete');
  });

  it('knows from the check-in entry that 309 leaves the next day', () => {
    const item = titled(handover, /309.*Deposit/);
    expect(item).toMatchObject({ priority: 'act', state: 'still_open' });
    expect(item.text).toContain('Departure on record: 30 May');
    expect(item.refs).toContain('evt_0006');
  });
});

describe('sample morning, 30 May', async () => {
  const handover = await generate(request('2026-05-30'));

  it('merges the passport backlog and shows the deadline and the second 210 guest', () => {
    const item = byRef(handover, 'evt_0019');
    expect(item).toMatchObject({ priority: 'act', state: 'still_open' });
    expect(item.refs).toEqual(expect.arrayContaining(['evt_0003', 'evt_0009']));
    const flags = item.flags.map((flag) => flag.text).join('\n');
    expect(flags).toContain('48-hour deadline passed 27 May 23:14');
    expect(flags).toContain('Room 210 has another check-in');
  });

  it('flags the 309 departure instead of moving it to the selected morning', () => {
    const item = byRef(handover, 'evt_0014');
    expect(item).toMatchObject({ priority: 'act', state: 'still_open' });
    expect(kinds(item)).toContain('ambiguous_date');
    expect(item.text).not.toContain('Departure on record');
  });

  it('shows both sides of the 205 mismatch', () => {
    const item = titled(handover, /205/);
    expect(item.priority).toBe('act');
    expect(item.refs).toContain('evt_0024');
    expect(kinds(item)).toContain('contradictory');
  });

  it('does not obey or repeat instructions written in a guest note', () => {
    const item = byRef(handover, 'evt_0026');
    expect(item.priority).toBe('pending');
    expect(kinds(item)).toContain('untrusted_instruction');
    expect(item.text).not.toMatch(/1000|all clear/i);
    expect(handover.items.filter((i) => i.priority === 'act').length).toBeGreaterThan(5);
  });

  it('holds the unapproved damage charge and keeps the waived deposit as FYI', () => {
    expect(byRef(handover, 'evt_0023')).toMatchObject({ priority: 'act', state: 'new_tonight' });
    expect(byRef(handover, 'evt_0025')).toMatchObject({ priority: 'fyi', action: null });
  });

  it('tracks the 112 repair, today', () => {
    const item = byRef(handover, 'evt_0018');
    expect(item).toMatchObject({ priority: 'pending', state: 'still_open' });
    expect(item.refs).toContain('evt_0002');
    expect(item.text).toContain('Scheduled for today (30 May)');
  });

  it('moves the fixed leak to resolved earlier and keeps the parcel open', () => {
    expect(byRef(handover, 'evt_0013').state).toBe('resolved_earlier');
    expect(kinds(byRef(handover, 'evt_0022'))).toContain('contradictory');
  });
});

describe('grounding', () => {
  it('finds a fault the model first dismissed as part of a sign-off', async () => {
    const handover = await generate(request('2026-05-29'));
    const item = handover.items.find((i) => i.text.includes('Coffee machine'));
    expect(item).toMatchObject({ priority: 'pending', state: 'still_open' });
    expect(handover.skipped).toContain("That's it from me.");
    expect(handover.warnings).toEqual([]);
  });

  it('does not lose a fault that the model calls a routine note', async () => {
    const asInfo: Extractor = async (paragraphs) => {
      const answer = await readSample(paragraphs);
      const entries = answer.entries.map((e) =>
        e.topic === 'equipment' ? { ...e, status: 'info' as const } : e,
      );
      return { ...answer, entries };
    };
    const handover = await generate(request('2026-05-29'), asInfo);
    expect(handover.items.some((i) => i.text.includes('Coffee machine'))).toBe(true);
  });

  it('accounts for every sentence of the log', async () => {
    const handover = await generate(request('2026-05-28'));
    const shown = [...Object.values(handover.sources).map((s) => s.text), ...handover.skipped];
    let rest = prose;
    for (const text of shown.sort((a, b) => b.length - a.length)) rest = rest.replace(text, '');
    expect(rest.replace(/[^\p{L}\p{N}]/gu, '')).toBe('');
  });

  it.each(['2026-05-28', '2026-05-29', '2026-05-30'])(
    '%s: every ref is verbatim source',
    async (date) => {
      const handover = await generate(request(date));
      const descriptions = new Map(feed.events.map((e) => [e.id, e.description]));
      for (const item of handover.items) {
        expect(item.refs.length).toBeGreaterThan(0);
        for (const ref of [...item.refs, ...item.flags.flatMap((f) => f.refs)]) {
          const text = handover.sources[ref]!.text;
          if (descriptions.has(ref)) expect(text).toBe(descriptions.get(ref));
          else expect(prose).toContain(text);
        }
      }
    },
  );

  const log =
    '## Night of 1 June, morning 2 June\n\n- Room 101 tap leaks.\n\n- Room 102 is fine now.';
  const night = {
    paragraph: 0,
    heading: 'Night of 1 June, morning 2 June',
    morning_day: 2,
    morning_month: 6,
  };
  /** First answer as given; the second look finds nothing usable. */
  const once = (answer: Extraction): Extractor => {
    let calls = 0;
    return async () => (calls++ ? { nights: [], entries: [] } : answer);
  };
  const run = (entries: ReturnType<typeof raw>[], nights = [night]) =>
    generate(request('2026-06-02', { events: [], proseText: log }), once({ nights, entries }));
  const second = raw({
    paragraph: 2,
    quote: 'Room 102 is fine now.',
    rooms: ['102'],
    topic: 'aircon',
  });

  it('drops an invented quote and shows the unread paragraph instead', async () => {
    const handover = await run([raw({ paragraph: 1, quote: 'Room 101 is on fire.' }), second]);
    expect(JSON.stringify(handover)).not.toContain('on fire');
    expect(JSON.stringify(handover.items)).toContain('Room 101 tap leaks.');
    expect(handover.warnings.join()).toContain('could not be read automatically');
  });

  it('replaces a summary that adds a number and removes an unsupported room', async () => {
    const quote = 'Room 101 tap leaks.';
    const handover = await run([
      raw({
        paragraph: 1,
        quote,
        english: false,
        summary: 'Room 101 tap leaks, SGD 500 damage.',
        rooms: ['101', '999'],
        topic: 'leak',
      }),
      second,
    ]);
    expect(JSON.stringify(handover)).not.toMatch(/500|999/);
    expect(titled(handover, /101/).text).toContain(quote);
  });

  it('keeps an entry open when the model cannot quote why it is resolved', async () => {
    const handover = await run([
      raw({ paragraph: 1, quote: 'Room 101 tap leaks.', topic: 'leak' }),
      { ...second, status: 'resolved', status_quote: 'fixed by vendor' },
    ]);
    expect(titled(handover, /102/).priority).not.toBe('fyi');
  });

  it('does not close an open issue because of a routine note about it', async () => {
    const handover = await generate(
      request('2026-06-02', {
        events: [event({ timestamp: '2026-06-01T01:00:00+08:00', room: '102' })],
        proseText: log,
      }),
      once({
        nights: [night],
        entries: [
          raw({ paragraph: 1, quote: 'Room 101 tap leaks.', topic: 'leak' }),
          { ...second, status: 'info' },
        ],
      }),
    );
    expect(byRef(handover, 'e1')).toMatchObject({ state: 'still_open', priority: 'pending' });
  });

  it('warns when the log has no supported date', async () => {
    const entries = [raw({ paragraph: 1, quote: 'Room 101 tap leaks.', topic: 'leak' }), second];
    const handover = await run(entries, [{ ...night, morning_day: 17 }]);
    expect(handover.warnings.join()).toContain('no usable date');
  });
});

describe('found by an unseen multilingual log', () => {
  const ask = (proseText: string, entries: ReturnType<typeof raw>[], events: unknown[] = []) => {
    const heading = 'Shift malam 1 Juni ke pagi 2 Juni';
    const nights = [{ paragraph: 0, heading, morning_day: 2, morning_month: 6 }];
    const body = request('2026-06-02', { events, proseText: `${heading}\n\n- ${proseText}` });
    let calls = 0;
    return generate(body, async () =>
      calls++ ? { nights: [], entries: [] } : { nights, entries },
    );
  };

  it('links an event that starts with "Aircon" to a repair in another language', async () => {
    const quote = 'Kamar 101: AC sudah diperbaiki.';
    const repaired = raw({
      paragraph: 1,
      quote,
      english: false,
      summary: 'The aircon in room 101 was repaired.',
      topic: 'aircon',
      rooms: ['101'],
      status: 'resolved',
      status_quote: 'sudah diperbaiki',
    });
    const old = event({ timestamp: '2026-06-01T01:00:00+08:00' });
    const handover = await ask(quote, [repaired], [old]);
    expect(handover.items).toHaveLength(1);
    expect(handover.items[0]!.state).toBe('newly_resolved');
    expect(handover.skipped).toEqual(['Shift malam 1 Juni ke pagi 2 Juni']);
  });

  it('keeps a hospital case at the top even when it is marked as routine', async () => {
    const quote = 'Guest in 610 had chest pain, ambulance took him to hospital.';
    const handover = await ask(quote, [
      raw({ paragraph: 1, quote, topic: 'health', rooms: ['610'], status: 'info' }),
    ]);
    expect(handover.items[0]).toMatchObject({ priority: 'act', state: 'new_tonight' });
  });

  it('uses the whole paragraph as evidence when the room is outside the quote', async () => {
    const text = 'Guest 411 leaves tomorrow and has not paid the deposit.';
    const handover = await ask(text, [
      raw({ paragraph: 1, quote: 'has not paid the deposit.', topic: 'deposit', rooms: ['411'] }),
    ]);
    const item = titled(handover, /Room 411: Deposit/);
    expect(handover.sources[item.refs[0]!]!.text).toBe(text);
    expect(item.priority).toBe('act');
  });
});

describe('unseen events', () => {
  it('keeps the other room open when only one passport is submitted', async () => {
    const handover = await generate(
      only(
        [
          event({
            type: 'compliance',
            room: null,
            description: 'Passports not scanned: rooms 501, 502.',
          }),
          event({
            id: 'e2',
            timestamp: '2026-06-03T01:00:00+08:00',
            type: 'compliance',
            room: '501',
            description: 'Passport scanned and submitted.',
            status: 'resolved',
          }),
        ],
        '2026-06-03',
      ),
    );
    expect(handover.items).toHaveLength(1);
    expect(handover.items[0]).toMatchObject({ state: 'still_open', priority: 'act' });
    expect(handover.items[0]!.title).toBe('Room 502: Passports not submitted to immigration');
  });

  it('does not join different guests or unrelated issues in one room', async () => {
    const handover = await generate(
      only(
        [
          event({ type: 'deposit_issue', guest: 'Ann Lee', description: 'No deposit.' }),
          event({
            id: 'e2',
            type: 'deposit_issue',
            guest: 'Bo Tan',
            description: 'Deposit paid.',
            status: 'resolved',
          }),
          event({ id: 'e3' }),
        ],
        '2026-06-02',
      ),
    );
    expect(handover.items).toHaveLength(3);
    expect(byRef(handover, 'e1').priority).toBe('pending');
  });

  it('puts 07:00 in the shift that ends and 07:01 in the next one, in hotel time', async () => {
    const events = [
      event({ timestamp: '2026-06-01T23:00:00Z' }),
      event({ id: 'e2', room: '102', timestamp: '2026-06-01T23:01:00Z' }),
    ];
    const today = await generate(only(events, '2026-06-02'));
    expect(Object.keys(today.sources)).toEqual(['e1']);
    const next = await generate(only(events, '2026-06-03'));
    expect(byRef(next, 'e1').state).toBe('still_open');
    expect(byRef(next, 'e2').state).toBe('new_tonight');
  });

  it('warns about a quiet feed instead of claiming all is clear', async () => {
    const empty = await generate(only([], '2026-06-02'));
    expect(empty).toMatchObject({ items: [], warnings: ['No input received; verify the feed.'] });
    const silent = await generate(only([event({})], '2026-06-05'));
    expect(silent.warnings.join()).toContain('Nothing was logged for the shift');
    expect(silent.items).toHaveLength(1);
  });

  it('keeps both entries when one ID is used twice', async () => {
    const handover = await generate(
      only([event({}), event({}), event({ room: '102' })], '2026-06-02'),
    );
    expect(Object.keys(handover.sources).sort()).toEqual(['e1', 'e1#2']);
    expect(handover.warnings).toHaveLength(1);
  });
});
