import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/create-app.js';
import { createGroq, ModelError, type Extractor } from '../src/groq.js';
import type { LogFields } from '../src/logger.js';
import entry from '../src/index.js';
import { feed, readSample, request } from './fixture.js';

const send = (app: ReturnType<typeof createApp>, body: unknown) =>
  app.request('/handover', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const quiet = () => {};
const changed = (over: Record<string, unknown>) => ({ events: [{ ...feed.events[0], ...over }] });

describe('bad input', () => {
  it.each([
    ['malformed JSON', '{"hotel":'],
    ['a JSON null', 'null'],
    ['an impossible date', request('2026-02-30')],
    ['a wrong date format', request('30/05/2026')],
    ['events that are not a list', request('2026-05-30', { events: {} })],
    ['prose that is not text', request('2026-05-30', { proseText: 5 })],
    ['a missing hotel', request('2026-05-30', { hotel: undefined })],
    ['a bad timezone', request('2026-05-30', { hotel: { ...feed.hotel, timezone: 'SGT' } })],
    [
      'an invalid timestamp',
      request('2026-05-30', changed({ timestamp: '2026-05-32T00:00:00+08:00' })),
    ],
    [
      'a timestamp without offset',
      request('2026-05-30', changed({ timestamp: '2026-05-25T23:14:00' })),
    ],
    ['a numeric room', request('2026-05-30', changed({ room: 204 }))],
  ])('answers 400 for %s', async (_name, body) => {
    const extract = vi.fn(readSample);
    const response = await send(createApp(extract, quiet), body);
    expect(response.status).toBe(400);
    expect(await response.json()).toHaveProperty('error.code');
    expect(extract).not.toHaveBeenCalled();
  });
});

describe('model failure', () => {
  const failing = (error: Error) => vi.fn<Extractor>().mockRejectedValue(error);

  it.each([
    ['unavailable', 502, 2],
    ['bad_output', 502, 2],
    ['rate_limited', 503, 1],
  ] as const)('%s gives %i and no items', async (reason, status, calls) => {
    const extract = failing(new ModelError(reason, 'x', 600));
    const response = await send(createApp(extract, quiet), request('2026-05-30'));
    expect(response.status).toBe(status);
    expect(await response.json()).not.toHaveProperty('items');
    expect(extract).toHaveBeenCalledTimes(calls);
  });

  it('gives 503 without a key, but still serves a feed that has no prose', async () => {
    const app = createApp(null, quiet);
    expect((await send(app, request('2026-05-30'))).status).toBe(503);
    expect((await send(app, request('2026-05-30', { proseText: ' ' }))).status).toBe(200);
  });

  it('fails when nothing the model quoted is in the log', async () => {
    const extract: Extractor = async (paragraphs) => {
      const real = await readSample(paragraphs);
      return { ...real, entries: real.entries.map((e) => ({ ...e, quote: 'made up' })) };
    };
    expect((await send(createApp(extract, quiet), request('2026-05-30'))).status).toBe(502);
  });

  it('turns HTTP errors and broken JSON from the model into typed errors', async () => {
    const answer = (response: Response) => createGroq('k', 'm', async () => response)(['x']);
    await expect(answer(new Response('', { status: 500 }))).rejects.toMatchObject({
      reason: 'unavailable',
    });
    await expect(
      answer(new Response('', { status: 429, headers: { 'retry-after': '3' } })),
    ).rejects.toMatchObject({ reason: 'rate_limited', retryAfter: 3 });
    const body = { choices: [{ message: { content: '{"entries":' } }] };
    await expect(answer(Response.json(body))).rejects.toMatchObject({ reason: 'bad_output' });
  });
});

it('waits for quota more than once, shares one reading, and forgets a failed one', async () => {
  vi.useFakeTimers();
  try {
    const limited = new ModelError('rate_limited', 'x', 20);
    const extract = vi.fn(readSample).mockRejectedValueOnce(limited).mockRejectedValueOnce(limited);
    const app = createApp(extract, quiet);
    const both = Promise.all([send(app, request('2026-05-29')), send(app, request('2026-05-30'))]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await both).map((response) => response.status)).toEqual([200, 200]);
    expect(extract).toHaveBeenCalledTimes(4); // two refusals, first read, second look
  } finally {
    vi.useRealTimers();
  }
  const down = new ModelError('unavailable', 'x');
  const flaky = vi.fn(readSample).mockRejectedValueOnce(down).mockRejectedValueOnce(down);
  const app = createApp(flaky, quiet);
  expect((await send(app, request('2026-05-30'))).status).toBe(502);
  expect((await send(app, request('2026-05-30'))).status).toBe(200);
});

it('reads a log once, so repeats return identical facts', async () => {
  const extract = vi.fn(readSample);
  const app = createApp(extract, quiet);
  const first = await (await send(app, request('2026-05-30'))).json();
  const again = await (await send(app, request('2026-05-30'))).json();
  expect(again).toEqual(first);
  expect(extract).toHaveBeenCalledTimes(2); // first read plus the second look
});

it('logs hotel, night and reason without guest data', async () => {
  const lines: LogFields[] = [];
  const app = createApp(readSample, (_level, event, fields) => lines.push({ event, ...fields }));
  await send(app, request('2026-05-30'));
  const item = lines.find((line) => line.event === 'handover.item');
  expect(item).toMatchObject({ hotel: 'lumen-sg', morningDate: '2026-05-30' });
  expect(item).toHaveProperty('reason');
  expect(JSON.stringify(lines)).not.toMatch(/Jaydeep|Hannah|passport and some cash/);
});

it('exports the app the way Vercel expects and sends / to the page', async () => {
  expect(entry.fetch).toBeTypeOf('function');
  const response = await entry.request('/');
  expect(response.headers.get('location')).toBe('/index.html');
});
