/**
 * Build the vector index the browser searches.
 *
 * Two steps, because the chunks are defined in TypeScript and the embedding
 * model lives in Python:
 *   1. load apps/web/src/lib/chunks.ts and dump the chunks to JSON
 *   2. hand that to the ai-service, which embeds it and writes a TS module
 *
 * Run with: npm run build:vectors
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const { mockChunks } = await import(join(root, 'apps/web/src/lib/chunks.ts'));

const payload = mockChunks.map((c) => ({
  chunkId: c.chunkId,
  title: c.title,
  text: c.text,
  isCurated: Boolean(c.isCurated),
}));

const tmp = join(mkdtempSync(join(tmpdir(), 'vectors-')), 'chunks.json');
writeFileSync(tmp, JSON.stringify(payload));
console.log(`  ${payload.length} chunks (${payload.filter((c) => c.isCurated).length} curated)`);

const out = join(root, 'apps/web/src/lib/vectors.generated.ts');
execFileSync('uv', ['run', 'python', '-m', 'portfolio_ai.export_web', tmp, out], {
  cwd: join(root, 'apps/ai-service'),
  stdio: 'inherit',
});
