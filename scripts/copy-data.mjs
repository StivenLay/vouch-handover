// Fills public/data for the browser view and the curl example. The result is committed, because
// Vercel's Git builds do not serve files created in public/ during the build. Run after editing data/.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';

const data = new URL('../data/', import.meta.url);
const target = new URL('../public/data/', import.meta.url);
cpSync(data, target, { recursive: true });

// A ready request body, so the API can be tried with curl alone.
const { hotel, events } = JSON.parse(readFileSync(new URL('events.json', data), 'utf8'));
const proseText = readFileSync(new URL('night-logs.md', data), 'utf8');
for (const morningDate of ['2026-05-29', '2026-05-30']) {
  const body = JSON.stringify({ hotel, events, proseText, morningDate });
  writeFileSync(new URL(`request-${morningDate}.json`, target), body);
}
