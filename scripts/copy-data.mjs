// The browser view loads the sample feed from public/data; data/ stays the only committed copy.
import { cpSync } from 'node:fs';

cpSync(new URL('../data', import.meta.url), new URL('../public/data', import.meta.url), {
  recursive: true,
});
