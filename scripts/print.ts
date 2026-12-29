// Prints a handover for the sample feed: npx tsx scripts/print.ts 2026-05-30 [--live]
import { createApp } from '../src/create-app.js';
import { createGroq } from '../src/groq.js';
import type { Handover } from '../src/schema.js';
import { readSample, request } from '../test/fixture.js';

const live = process.argv.includes('--live');
const app = createApp(live ? createGroq(process.env.GROQ_API_KEY ?? '') : readSample, () => {});
for (const date of process.argv.slice(2).filter((arg) => !arg.startsWith('--'))) {
  const response = await app.request('/handover', {
    method: 'POST',
    body: JSON.stringify(request(date)),
  });
  const body = (await response.json()) as Handover;
  console.log(`\n===== ${date} HTTP ${response.status}`, body.warnings ?? body);
  for (const item of body.items ?? []) {
    console.log(`\n[${item.priority}/${item.state}] ${item.text}\n   refs ${item.refs.join(' ')}`);
    for (const flag of item.flags) console.log(`   ! ${flag.kind}: ${flag.text}`);
  }
}
