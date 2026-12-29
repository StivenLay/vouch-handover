// Reads the sample log several times with the real model and compares facts, not wording.
// npm run test:repeat [-- 3]
import { createApp } from '../src/create-app.js';
import { createGroq } from '../src/groq.js';
import type { Handover } from '../src/schema.js';
import { request } from '../test/fixture.js';

const extract = createGroq(process.env.GROQ_API_KEY ?? '');
const runs = Number(process.argv[2]) || 3;
const seen = new Map<string, number>();
for (let run = 0; run < runs; run++) {
  const app = createApp(extract, () => {}); // a new app has an empty cache
  for (const date of ['2026-05-29', '2026-05-30']) {
    const response = await app.request('/handover', {
      method: 'POST',
      body: JSON.stringify(request(date)),
    });
    const body = (await response.json()) as Handover;
    const facts = body.items
      ? [
          ...body.items.map(
            (i) =>
              `${i.priority} ${i.state} | ${i.title} | ${i.action} | ${[...new Set(i.flags.map((f) => f.kind))].sort()}`,
          ),
          ...body.skipped.map((text) => `skipped: ${text.slice(0, 60)}`),
          ...body.warnings,
        ]
      : [`HTTP ${response.status}`];
    for (const fact of facts) seen.set(`${date} ${fact}`, (seen.get(`${date} ${fact}`) ?? 0) + 1);
  }
}
const unstable = [...seen].filter(([, count]) => count < runs);
console.log(
  `${runs} runs: ${seen.size - unstable.length} facts identical, ${unstable.length} differ`,
);
for (const [fact, count] of unstable) console.log(`  ${count}/${runs} ${fact}`);
