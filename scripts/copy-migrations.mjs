import { cp } from 'node:fs/promises';
await cp(new URL('../src/db/migrations', import.meta.url), new URL('../dist/db/migrations', import.meta.url), { recursive: true });
await cp(new URL('../src/puffloop/web', import.meta.url), new URL('../dist/puffloop/web', import.meta.url), { recursive: true });
