import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { request } from './fixture.js';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

it('commits the public sample feed, identical to data/', () => {
  const tracked = execFileSync('git', ['ls-files', 'public/data'], { encoding: 'utf8' });
  for (const name of ['events.json', 'night-logs.md']) {
    expect(tracked).toContain(`public/data/${name}`);
    expect(read(`public/data/${name}`)).toBe(read(`data/${name}`));
  }
  for (const date of ['2026-05-29', '2026-05-30']) {
    expect(tracked).toContain(`public/data/request-${date}.json`);
    expect(JSON.parse(read(`public/data/request-${date}.json`))).toEqual(request(date));
  }
});
