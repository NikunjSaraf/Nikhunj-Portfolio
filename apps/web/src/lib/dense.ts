/**
 * Dense retrieval in the browser.
 *
 * The 65 passage vectors were computed at build time by the Python service
 * (see export_web.py) and ship with the bundle as 98KB of float32. Only the
 * visitor's question needs embedding at runtime, which is what the model
 * here is for.
 *
 * WHY cls POOLING IS NOT OPTIONAL
 * transformers.js defaults to mean pooling. bge uses the CLS token. Measured
 * against the fastembed vectors that ship in vectors.generated.ts:
 *
 *     pooling: 'cls'    cosine 0.999998   <- the same vectors
 *     pooling: 'mean'   cosine 0.906177   <- a different space
 *
 * Mean pooling does not throw. It silently returns plausible, worse answers,
 * which is the hardest kind of bug to notice. The Python side of the contract
 * is covered by tests/test_export_web.py (dimension, L2 normalisation, the
 * FAQ rule, and that VECTOR_IDS still matches the chunks). This value is not
 * covered by a test: doing so would download the model in CI. It was measured
 * by hand, and the numbers above are that measurement.
 *
 * LOADING
 * The model is ~33MB and is fetched from the Hugging Face CDN on first use,
 * then cached by the browser. Nothing here runs at page load: `warm()` is
 * called when the chat panel opens, and BM25 answers anything asked before
 * the model is ready.
 */

import { mockChunks, type MockChunk } from './chunks';

/**
 * The vectors are imported DYNAMICALLY, with the model.
 *
 * 98KB of float32 is 130KB as base64, and base64 of essentially random floats
 * does not compress — it added ~100KB gzipped to the initial bundle, tripling
 * first paint. They are also useless on their own: without the model there is
 * no query vector to compare them against. So they load when it does.
 */
interface VectorData {
  dim: number;
  queryPrefix: string;
  matrix: Float32Array;
  rowOf: Map<string, number>;
}

let vectorData: VectorData | null = null;

async function loadVectors(): Promise<VectorData> {
  if (vectorData) return vectorData;
  const m = await import('./vectors.generated');
  const bin = atob(m.VECTORS_B64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  vectorData = {
    dim: m.EMBEDDING_DIM,
    queryPrefix: m.QUERY_PREFIX,
    matrix: new Float32Array(bytes.buffer),
    // chunkId -> row, so a reordering of chunks.ts cannot silently misalign.
    rowOf: new Map(m.VECTOR_IDS.map((id, i) => [id, i] as const)),
  };
  return vectorData;
}

type Extractor = (text: string, opts: object) => Promise<{ data: Float32Array }>;

let loading: Promise<Extractor> | null = null;
let ready: Extractor | null = null;
let failed = false;

export const denseStatus = () =>
  ready ? 'ready' : failed ? 'failed' : loading ? 'loading' : 'idle';

/**
 * How long to wait for the model before giving up on it permanently.
 *
 * Without this, a network that cannot reach the CDN — a corporate proxy, a
 * blocked domain, an offline visitor — leaves the promise pending forever.
 * That was not theoretical: it is exactly what happened the first time this
 * ran in a sandboxed browser, and nothing surfaced, because an unsettled
 * promise throws no error and logs nothing.
 */
const LOAD_TIMEOUT_MS = 30_000;

/**
 * Start loading the model. Safe to call repeatedly; the work happens once.
 * Failure is not fatal and not retried — BM25 continues to serve.
 */
export function warm(): Promise<Extractor | null> {
  if (ready) return Promise.resolve(ready);
  if (failed) return Promise.resolve(null);
  if (!loading) {
    loading = (async () => {
      // Dynamic import: keeps transformers.js out of the initial bundle.
      const [{ pipeline }] = await Promise.all([
        import('@huggingface/transformers'),
        loadVectors(),
      ]);
      const fe = (await pipeline('feature-extraction', 'Xenova/bge-small-en-v1.5', {
        dtype: 'fp32',
      })) as unknown as Extractor;
      ready = fe;
      return fe;
    })();

    loading = Promise.race([
      loading,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('embedding model load timed out')), LOAD_TIMEOUT_MS),
      ),
    ]);

    loading.catch(() => {
      failed = true;
      loading = null;
    });
  }
  return loading.catch(() => null);
}

export interface DenseHit {
  chunk: MockChunk;
  score: number;
}

/**
 * Cosine similarity against every chunk.
 *
 * Both sides are L2-normalised, so cosine is a plain dot product, and 65 x 384
 * is 25k multiply-adds — far below the cost of a network call, let alone a
 * vector database. This is why the project ships no Qdrant.
 *
 * NEVER WAITS FOR THE MODEL
 * If it is not loaded yet this returns [] immediately and BM25 answers alone.
 * Awaiting the load here would mean the first question a visitor asks blocks
 * on a 33MB download — the exact delay the BM25 layer exists to avoid. The
 * load is kicked off in the background instead, so the NEXT question gets it.
 */
export async function searchDense(query: string): Promise<DenseHit[]> {
  const fe = ready;
  if (!fe) {
    void warm();
    return [];
  }

  const { dim, queryPrefix, matrix: V, rowOf } = await loadVectors();

  // The prefix goes on the QUERY only. Passages were embedded without it.
  const out = await fe(queryPrefix + query, { pooling: 'cls', normalize: true });
  const q = out.data;

  const hits: DenseHit[] = [];
  for (const chunk of mockChunks) {
    const row = rowOf.get(chunk.chunkId);
    if (row === undefined) continue;
    const off = row * dim;
    let dot = 0;
    for (let i = 0; i < dim; i += 1) dot += q[i]! * V[off + i]!;
    hits.push({ chunk, score: dot });
  }
  return hits.sort((a, b) => b.score - a.score);
}
