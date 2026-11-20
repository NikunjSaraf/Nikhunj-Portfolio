/* =============================================================================
 * MongoDB collections, JSON-Schema validators and indexes.
 *
 *   make indexes
 *   # or:
 *   mongosh "$MONGODB_URI" --file infra/mongo/init/01-indexes.js
 *
 * Idempotent: safe to run on every deploy. Existing collections get collMod'd,
 * existing indexes are left alone, and search index definitions are updated in
 * place when they differ.
 *
 * Requires the mongodb/mongodb-atlas-local image (or Atlas). The plain `mongo`
 * image has no $search / $vectorSearch and the createSearchIndex calls below
 * will fail against it — that failure is the intended signal, not a bug.
 * ========================================================================== */

const DB_NAME = process.env.MONGO_DB || 'portfolio';
const EMBEDDING_DIM = parseInt(process.env.EMBEDDING_DIMENSIONS || '384', 10);
const CONVERSATION_TTL_DAYS = parseInt(process.env.CONVERSATION_TTL_DAYS || '90', 10);

db = db.getSiblingDB(DB_NAME);

print(`\n── ${DB_NAME} ── embedding dim ${EMBEDDING_DIM}, conversation TTL ${CONVERSATION_TTL_DAYS}d\n`);

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function ensureCollection(name, options) {
  const exists = db.getCollectionNames().includes(name);
  if (!exists) {
    db.createCollection(name, options);
    print(`  + created collection  ${name}`);
  } else if (options && options.validator) {
    db.runCommand({
      collMod: name,
      validator: options.validator,
      validationLevel: options.validationLevel || 'strict',
      validationAction: options.validationAction || 'error',
    });
    print(`  ~ updated validator   ${name}`);
  }
}

function ensureIndex(collection, keys, options) {
  db.getCollection(collection).createIndex(keys, options);
  print(`  = index               ${collection}.${options.name}`);
}

function ensureSearchIndex(collection, name, type, definition) {
  const coll = db.getCollection(collection);
  let existing = [];
  try {
    existing = coll.aggregate([{ $listSearchIndexes: { name } }]).toArray();
  } catch (e) {
    print(`  ! $listSearchIndexes failed on ${collection}: ${e.message}`);
    print(`    This server does not support Atlas Search. Use mongodb/mongodb-atlas-local.`);
    throw e;
  }

  if (existing.length === 0) {
    coll.createSearchIndex(name, type, definition);
    print(`  + search index        ${collection}.${name} (${type}) — building asynchronously`);
  } else {
    coll.updateSearchIndex(name, definition);
    print(`  ~ search index        ${collection}.${name} (${type}) — definition updated`);
  }
}

// ===========================================================================
// chunks — the vector store. One document per embedded unit of content.
// ===========================================================================
ensureCollection('chunks', {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      title: 'chunk',
      required: [
        'chunkId',
        'sourceId',
        'section',
        'ordinal',
        'text',
        'embedding',
        'embeddingModel',
        'embeddingDim',
        'contentHash',
        'metadata',
        'resumeVersion',
        'ingestRunId',
        'updatedAt',
      ],
      additionalProperties: false,
      properties: {
        _id: { bsonType: 'objectId' },

        chunkId: {
          bsonType: 'string',
          description: 'Deterministic: "<section>.<sourceId>#<ordinal>". Upsert key — makes re-ingestion idempotent.',
        },
        sourceId: {
          bsonType: 'string',
          description: 'The resume.json item id this came from. Provenance for citations and UI anchors.',
        },
        section: {
          enum: [
            'profile',
            'experience',
            'project',
            'skill',
            'education',
            'publication',
            'award',
            'certification',
            'faq',
          ],
          description: 'Used as a $vectorSearch pre-filter and to choose the citation renderer.',
        },
        ordinal: {
          bsonType: 'int',
          minimum: 0,
          description: 'Position within the source item, so long prose reassembles in order.',
        },

        text: {
          bsonType: 'string',
          minLength: 1,
          description: 'Exactly what was embedded AND what is shown as a citation. Includes the contextual header prefix.',
        },
        tokenCount: { bsonType: 'int', minimum: 0 },

        embedding: {
          bsonType: 'array',
          minItems: EMBEDDING_DIM,
          maxItems: EMBEDDING_DIM,
          items: { bsonType: 'double' },
          description: `Exactly ${EMBEDDING_DIM} floats. A wrong-length vector is rejected here rather than failing obscurely inside $vectorSearch.`,
        },
        embeddingModel: {
          bsonType: 'string',
          description: 'Stored so a model change is detectable and can force a full re-embed.',
        },
        embeddingDim: { bsonType: 'int', minimum: 1 },

        contentHash: {
          bsonType: 'string',
          description: 'sha256 of `text`. If unchanged, ingestion skips the embedding call entirely.',
        },

        metadata: {
          bsonType: 'object',
          required: ['title'],
          additionalProperties: false,
          properties: {
            title: { bsonType: 'string', description: 'Citation heading, e.g. "Senior Backend Engineer at Northwind Labs".' },
            subtitle: { bsonType: 'string', description: 'Citation subheading, e.g. "2024-03 – present".' },
            dateStart: { bsonType: ['string', 'null'] },
            dateEnd: { bsonType: ['string', 'null'] },
            skills: { bsonType: 'array', items: { bsonType: 'string' } },
            tags: { bsonType: 'array', items: { bsonType: 'string' } },
            url: { bsonType: ['string', 'null'] },
            anchor: { bsonType: ['string', 'null'], description: 'Fragment the UI scrolls to when a citation is clicked.' },
            isCurated: {
              bsonType: 'bool',
              description: 'true for faq entries. The curated answer tier retrieves only these and returns `text` verbatim.',
            },
            curatedAnswer: {
              bsonType: ['string', 'null'],
              description: 'For faq chunks: the answer alone, without the question prefix that was embedded.',
            },
          },
        },

        resumeVersion: { bsonType: 'int', minimum: 1 },
        ingestRunId: {
          bsonType: 'string',
          description: 'The run that last wrote this chunk. After a run, chunks with a different value are stale and get deleted — that is how removed content disappears.',
        },
        ingestedAt: { bsonType: 'date' },
        updatedAt: { bsonType: 'date' },
      },
    },
  },
  validationLevel: 'strict',
  validationAction: 'error',
});

ensureIndex('chunks', { chunkId: 1 }, { name: 'uq_chunkId', unique: true });
ensureIndex('chunks', { ingestRunId: 1 }, { name: 'ix_ingestRunId' });
ensureIndex('chunks', { sourceId: 1, ordinal: 1 }, { name: 'ix_source_ordinal' });
ensureIndex('chunks', { contentHash: 1 }, { name: 'ix_contentHash' });
ensureIndex('chunks', { section: 1, 'metadata.isCurated': 1 }, { name: 'ix_section_curated' });

// --- vector index ----------------------------------------------------------
// cosine, because bge embeddings are normalised and cosine is what the model
// was trained against. Filter fields must be declared here to be usable as a
// `filter` inside $vectorSearch — they cannot be added at query time.
ensureSearchIndex('chunks', 'chunks_vector', 'vectorSearch', {
  fields: [
    {
      type: 'vector',
      path: 'embedding',
      numDimensions: EMBEDDING_DIM,
      similarity: 'cosine',
    },
    { type: 'filter', path: 'section' },
    { type: 'filter', path: 'metadata.isCurated' },
    { type: 'filter', path: 'metadata.skills' },
    { type: 'filter', path: 'metadata.tags' },
  ],
});

// --- lexical index ---------------------------------------------------------
// The keyword half of hybrid retrieval. Exact terms ("Kubernetes", "B.Tech",
// a company name) are exactly what embeddings are worst at.
ensureSearchIndex('chunks', 'chunks_text', 'search', {
  mappings: {
    dynamic: false,
    fields: {
      // One primary analyzer plus a `multi` alternate. Two entries of the SAME
      // type in an array are rejected outright ("field contained multiple
      // [string] type definitions") — `multi` is how you index one field two
      // ways. Primary is stemmed (recall: "engineering" matches "engineer");
      // the `exact` multi is unstemmed (precision: "Atlas" must not match
      // "atlases"). Query it as: path: { value: 'text', multi: 'exact' }.
      text: {
        type: 'string',
        analyzer: 'lucene.english',
        multi: { exact: { type: 'string', analyzer: 'lucene.standard' } },
      },
      section: { type: 'token' },

      // Nested fields MUST be mapped as a `document`. Dotted keys such as
      // "metadata.title" are accepted without error under `dynamic: false`
      // and then silently never match anything — verified the hard way; see
      // scripts/smoke-schema.js, which exists to catch exactly this.
      metadata: {
        type: 'document',
        fields: {
          title: { type: 'string', analyzer: 'lucene.english' },
          subtitle: { type: 'string', analyzer: 'lucene.english' },

          // lucene.standard, NOT lucene.keyword. The keyword analyzer emits the
          // entire value as one token on BOTH sides, so the query "Does he know
          // FastAPI?" becomes a single token that can never match the stored
          // token "fastapi" — and it is case-sensitive besides. Standard
          // lowercases and tokenises, so "FastAPI" in a sentence matches the
          // skill id `fastapi`, and "vector search" matches `vector-search`.
          skills: { type: 'string', analyzer: 'lucene.standard' },
          tags: { type: 'string', analyzer: 'lucene.standard' },
        },
      },
    },
  },
});

// ===========================================================================
// conversations — one document per visitor session, turns embedded.
// Embedded rather than a separate messages collection: a session is small and
// bounded, so this is one read per conversation and one atomic append.
// ===========================================================================
ensureCollection('conversations', {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      title: 'conversation',
      required: ['sessionId', 'startedAt', 'lastMessageAt', 'expiresAt', 'turns', 'turnCount'],
      additionalProperties: false,
      properties: {
        _id: { bsonType: 'objectId' },
        sessionId: { bsonType: 'string', description: 'Client-generated UUID held in sessionStorage. No accounts, no cookies.' },

        startedAt: { bsonType: 'date' },
        lastMessageAt: { bsonType: 'date' },
        expiresAt: {
          bsonType: 'date',
          description: 'Set explicitly to lastMessageAt + TTL on every append. The TTL index fires on this field.',
        },

        ipHash: {
          bsonType: ['string', 'null'],
          description: 'sha256(ip + server salt). NEVER the raw IP — enough to spot abuse, not enough to identify a person.',
        },
        country: { bsonType: ['string', 'null'] },
        userAgentFamily: { bsonType: ['string', 'null'], description: 'e.g. "Chrome". Not the full UA string.' },
        referrer: { bsonType: ['string', 'null'] },

        turns: {
          bsonType: 'array',
          maxItems: 50,
          description: 'Capped so one document can never grow unbounded.',
          items: {
            bsonType: 'object',
            required: ['role', 'text', 'at'],
            additionalProperties: false,
            properties: {
              role: { enum: ['user', 'assistant'] },
              text: { bsonType: 'string' },
              at: { bsonType: 'date' },
              tier: {
                enum: ['llm', 'retrieval', 'curated', 'refusal', null],
                description: 'Which answer tier served this. The metric that tells you how often the LLM was actually available.',
              },
              citations: { bsonType: 'array', items: { bsonType: 'string' }, description: 'chunkIds.' },
              retrievalScores: { bsonType: 'array', items: { bsonType: 'double' } },
              latencyMs: { bsonType: 'int', minimum: 0 },
              model: { bsonType: ['string', 'null'] },
              promptTokens: { bsonType: ['int', 'null'] },
              completionTokens: { bsonType: ['int', 'null'] },
              feedback: { enum: ['up', 'down', null] },
            },
          },
        },
        turnCount: { bsonType: 'int', minimum: 0 },

        flags: {
          bsonType: 'object',
          additionalProperties: false,
          properties: {
            injectionSuspected: { bsonType: 'bool' },
            rateLimited: { bsonType: 'bool' },
            offTopic: { bsonType: 'bool' },
          },
        },
      },
    },
  },
  validationLevel: 'strict',
  validationAction: 'error',
});

ensureIndex('conversations', { sessionId: 1 }, { name: 'uq_sessionId', unique: true });
ensureIndex('conversations', { lastMessageAt: -1 }, { name: 'ix_lastMessageAt' });
ensureIndex('conversations', { ipHash: 1, startedAt: -1 }, { name: 'ix_ipHash_startedAt' });
// expireAfterSeconds 0 = "delete when `expiresAt` passes". The application owns
// the retention window, not the index definition.
ensureIndex('conversations', { expiresAt: 1 }, { name: 'ttl_expiresAt', expireAfterSeconds: 0 });

// ===========================================================================
// ingest_runs — audit trail. Answers "when did the chatbot last learn this?"
// ===========================================================================
ensureCollection('ingest_runs', {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['runId', 'startedAt', 'status'],
      additionalProperties: false,
      properties: {
        _id: { bsonType: 'objectId' },
        runId: { bsonType: 'string', description: 'ULID or timestamped id. Written onto every chunk the run touches.' },
        startedAt: { bsonType: 'date' },
        finishedAt: { bsonType: ['date', 'null'] },
        status: { enum: ['running', 'succeeded', 'failed'] },
        trigger: { enum: ['manual', 'ci', 'schedule', null] },

        resumeVersion: { bsonType: ['int', 'null'] },
        resumeHash: { bsonType: ['string', 'null'], description: 'sha256 of the whole source file. Equal hash ⇒ nothing to do.' },
        gitSha: { bsonType: ['string', 'null'] },

        embeddingModel: { bsonType: ['string', 'null'] },
        embeddingDim: { bsonType: ['int', 'null'] },

        counts: {
          bsonType: 'object',
          additionalProperties: false,
          properties: {
            itemsRead: { bsonType: 'int' },
            chunksTotal: { bsonType: 'int' },
            chunksCreated: { bsonType: 'int' },
            chunksUpdated: { bsonType: 'int' },
            chunksUnchanged: { bsonType: 'int', description: 'Skipped by content hash — no embedding call made.' },
            chunksDeleted: { bsonType: 'int', description: 'Stale chunks removed because their content left the source file.' },
            embeddingCalls: { bsonType: 'int' },
          },
        },
        durationMs: { bsonType: ['int', 'null'] },
        error: { bsonType: ['string', 'null'] },
      },
    },
  },
  validationLevel: 'strict',
  validationAction: 'error',
});

ensureIndex('ingest_runs', { runId: 1 }, { name: 'uq_runId', unique: true });
ensureIndex('ingest_runs', { startedAt: -1 }, { name: 'ix_startedAt' });

// ===========================================================================
// eval_runs — retrieval quality over time. This is what lets a PR fail because
// answer quality dropped, rather than because a test asserted a string.
// ===========================================================================
ensureCollection('eval_runs', {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['startedAt', 'questionSetVersion', 'metrics'],
      additionalProperties: false,
      properties: {
        _id: { bsonType: 'objectId' },
        startedAt: { bsonType: 'date' },
        gitSha: { bsonType: ['string', 'null'] },
        gitRef: { bsonType: ['string', 'null'] },
        embeddingModel: { bsonType: ['string', 'null'] },
        retrievalConfig: { bsonType: ['object', 'null'], description: 'topK, numCandidates, rrfK, rerank on/off — so a result is reproducible.' },
        questionSetVersion: { bsonType: 'int' },
        metrics: {
          bsonType: 'object',
          additionalProperties: false,
          properties: {
            n: { bsonType: 'int' },
            recallAt3: { bsonType: 'double' },
            recallAt5: { bsonType: 'double' },
            recallAt10: { bsonType: 'double' },
            mrr: { bsonType: 'double' },
            ndcgAt10: { bsonType: 'double' },
            meanLatencyMs: { bsonType: 'double' },
          },
        },
        failures: {
          bsonType: 'array',
          items: {
            bsonType: 'object',
            additionalProperties: false,
            properties: {
              questionId: { bsonType: 'string' },
              question: { bsonType: 'string' },
              expected: { bsonType: 'array', items: { bsonType: 'string' } },
              got: { bsonType: 'array', items: { bsonType: 'string' } },
            },
          },
        },
      },
    },
  },
  validationLevel: 'strict',
  validationAction: 'error',
});

ensureIndex('eval_runs', { startedAt: -1 }, { name: 'ix_startedAt' });

print('\n✓ schema applied. Vector/search indexes build asynchronously —');
print('  poll readiness with:  db.chunks.aggregate([{ $listSearchIndexes: {} }])\n');
