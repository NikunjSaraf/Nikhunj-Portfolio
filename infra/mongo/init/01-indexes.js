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
 * Runs against the plain `mongo` image. Retrieval lives in Qdrant (ADR-0005),
 * so this database needs no Atlas Search and no vector index — it is the
 * system of record, not the query engine.
 *
 * `chunks` still stores `embedding`. That is deliberate: it makes Qdrant a
 * disposable derived index that can be rebuilt with zero embedding calls.
 * ========================================================================== */

const DB_NAME = process.env.MONGO_DB || 'portfolio';
const EMBEDDING_DIM = parseInt(process.env.EMBEDDING_DIMENSIONS || '384', 10);
const CONVERSATION_TTL_DAYS = parseInt(process.env.CONVERSATION_TTL_DAYS || '90', 10);

db = db.getSiblingDB(DB_NAME);

print(
  `\n── ${DB_NAME} ── embedding dim ${EMBEDDING_DIM}, conversation TTL ${CONVERSATION_TTL_DAYS}d\n`,
);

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
          description:
            'Deterministic: "<section>.<sourceId>#<ordinal>". Upsert key — makes re-ingestion idempotent.',
        },
        sourceId: {
          bsonType: 'string',
          description:
            'The resume.json item id this came from. Provenance for citations and UI anchors.',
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
          description:
            'Copied into the Qdrant payload as a retrieval filter, and used to choose the citation renderer in the UI.',
        },
        ordinal: {
          bsonType: 'int',
          minimum: 0,
          description: 'Position within the source item, so long prose reassembles in order.',
        },

        text: {
          bsonType: 'string',
          minLength: 1,
          description:
            'Exactly what was embedded AND what is shown as a citation. Includes the contextual header prefix.',
        },
        tokenCount: { bsonType: 'int', minimum: 0 },

        embedding: {
          bsonType: 'array',
          minItems: EMBEDDING_DIM,
          maxItems: EMBEDDING_DIM,
          items: { bsonType: 'double' },
          description: `Exactly ${EMBEDDING_DIM} floats. Mongo is NOT the query engine — Qdrant is — but the vector is stored here so Qdrant can be rebuilt without re-embedding. The length check catches a model/config mismatch at write time.`,
        },
        embeddingModel: {
          bsonType: 'string',
          description: 'Stored so a model change is detectable and can force a full re-embed.',
        },
        embeddingDim: { bsonType: 'int', minimum: 1 },

        contentHash: {
          bsonType: 'string',
          description:
            'sha256 of `text`. If unchanged, ingestion skips the embedding call entirely.',
        },

        metadata: {
          bsonType: 'object',
          required: ['title'],
          additionalProperties: false,
          properties: {
            title: {
              bsonType: 'string',
              description: 'Citation heading, e.g. "Senior Backend Engineer at Northwind Labs".',
            },
            subtitle: {
              bsonType: 'string',
              description: 'Citation subheading, e.g. "2024-03 – present".',
            },
            dateStart: { bsonType: ['string', 'null'] },
            dateEnd: { bsonType: ['string', 'null'] },
            skills: { bsonType: 'array', items: { bsonType: 'string' } },
            tags: { bsonType: 'array', items: { bsonType: 'string' } },
            url: { bsonType: ['string', 'null'] },
            anchor: {
              bsonType: ['string', 'null'],
              description: 'Fragment the UI scrolls to when a citation is clicked.',
            },
            isCurated: {
              bsonType: 'bool',
              description:
                'true for faq entries. The curated answer tier retrieves only these and returns `text` verbatim.',
            },
            curatedAnswer: {
              bsonType: ['string', 'null'],
              description:
                'For faq chunks: the answer alone, without the question prefix that was embedded.',
            },
          },
        },

        resumeVersion: { bsonType: 'int', minimum: 1 },
        ingestRunId: {
          bsonType: 'string',
          description:
            'The run that last wrote this chunk. After a run, chunks with a different value are stale and get deleted — that is how removed content disappears.',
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
// Covering index for the Qdrant rebuild path: stream chunkId + vector + payload
// without touching the full documents.
ensureIndex('chunks', { ingestRunId: 1, chunkId: 1 }, { name: 'ix_rebuild' });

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
        sessionId: {
          bsonType: 'string',
          description: 'Client-generated UUID held in sessionStorage. No accounts, no cookies.',
        },

        startedAt: { bsonType: 'date' },
        lastMessageAt: { bsonType: 'date' },
        expiresAt: {
          bsonType: 'date',
          description:
            'Set explicitly to lastMessageAt + TTL on every append. The TTL index fires on this field.',
        },

        ipHash: {
          bsonType: ['string', 'null'],
          description:
            'sha256(ip + server salt). NEVER the raw IP — enough to spot abuse, not enough to identify a person.',
        },
        country: { bsonType: ['string', 'null'] },
        userAgentFamily: {
          bsonType: ['string', 'null'],
          description: 'e.g. "Chrome". Not the full UA string.',
        },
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
                description:
                  'Which answer tier served this. The metric that tells you how often the LLM was actually available.',
              },
              citations: {
                bsonType: 'array',
                items: { bsonType: 'string' },
                description: 'chunkIds.',
              },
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
        runId: {
          bsonType: 'string',
          description: 'ULID or timestamped id. Written onto every chunk the run touches.',
        },
        startedAt: { bsonType: 'date' },
        finishedAt: { bsonType: ['date', 'null'] },
        status: { enum: ['running', 'succeeded', 'failed'] },
        trigger: { enum: ['manual', 'ci', 'schedule', null] },

        resumeVersion: { bsonType: ['int', 'null'] },
        resumeHash: {
          bsonType: ['string', 'null'],
          description: 'sha256 of the whole source file. Equal hash ⇒ nothing to do.',
        },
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
            chunksUnchanged: {
              bsonType: 'int',
              description: 'Skipped by content hash — no embedding call made.',
            },
            chunksDeleted: {
              bsonType: 'int',
              description: 'Stale chunks removed because their content left the source file.',
            },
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
        retrievalConfig: {
          bsonType: ['object', 'null'],
          description: 'topK, numCandidates, rrfK, rerank on/off — so a result is reproducible.',
        },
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
            refusalRate: {
              bsonType: 'double',
              description:
                'Share of behaviour:"refuse" questions that actually refused. The gate pins this at 1 with JSON Schema const — it is not a ratchet. A safety metric with nowhere to be stored is one nobody can audit afterwards, which is why it sits alongside the quality metrics rather than being checked and discarded.',
            },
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

// ===========================================================================
// visitors — one document per session: who came, what they chose, what they
// did, and where they left.
//
// This is the only collection that exists to tell Nikhunj something rather
// than to serve an answer, so the privacy rules are tighter, not looser:
//
//   - NO raw IP. `country` is derived at the edge and the address is dropped.
//     A country is useful ("three people from Germany this week"); an IP is a
//     liability with no matching benefit.
//   - NO raw user agent string. Device class and browser family only, both of
//     which are low-entropy and cannot re-identify anyone.
//   - NO cross-session id. `sessionId` is per visit and expires with the row.
//   - Same 90-day TTL as `conversations`, enforced by the database rather than
//     by remembering to delete.
//
// The questions asked are stored because they are the single most valuable
// signal the site produces — what people actually want to know, which feeds
// straight back into data/resume.json and the FAQ.
// ===========================================================================
ensureCollection('visitors', {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['sessionId', 'startedAt', 'expiresAt'],
      additionalProperties: false,
      properties: {
        _id: { bsonType: 'objectId' },
        sessionId: { bsonType: 'string', description: 'Per-visit, not per-person.' },
        startedAt: { bsonType: 'date' },
        lastSeenAt: { bsonType: 'date' },
        expiresAt: { bsonType: 'date', description: 'TTL anchor. 90 days.' },

        // --- where, coarsely -------------------------------------------
        country: {
          bsonType: ['string', 'null'],
          description: 'ISO-3166 alpha-2, derived at the edge. The IP is never stored.',
        },
        region: { bsonType: ['string', 'null'], description: 'Optional, e.g. a German state.' },
        timezone: { bsonType: ['string', 'null'], description: 'IANA name the browser reports.' },
        language: { bsonType: ['string', 'null'], description: 'Primary Accept-Language tag.' },

        // --- what they chose --------------------------------------------
        lens: {
          enum: ['recruiter', 'engineer', 'curious', null],
          description:
            'The "Who is asking?" answer. The headline signal: it is a visitor telling you why they came.',
        },
        lensChangedTo: {
          bsonType: ['array', 'null'],
          description:
            'Later switches, in order. A recruiter who switches to Engineering is interesting.',
          items: { enum: ['recruiter', 'engineer', 'curious'] },
        },

        // --- what they did ----------------------------------------------
        referrer: { bsonType: ['string', 'null'], description: 'Origin only, never the full URL.' },
        deviceClass: { enum: ['desktop', 'tablet', 'mobile', null] },
        browserFamily: {
          bsonType: ['string', 'null'],
          description: 'Family only, never the full UA.',
        },
        bootSkipped: { bsonType: ['bool', 'null'] },

        cardsOpened: {
          bsonType: 'array',
          description:
            'Chunk sources opened, in order — "experience.be-the-bank". What people actually read.',
          items: { bsonType: 'string' },
        },
        railsReached: {
          bsonType: 'array',
          description: 'Rail ids scrolled into view. Where attention stopped.',
          items: { bsonType: 'string' },
        },
        questionsAsked: {
          bsonType: 'array',
          maxItems: 50,
          description: 'The most valuable output of the whole site: what people want to know.',
          items: {
            bsonType: 'object',
            additionalProperties: false,
            required: ['text', 'at'],
            properties: {
              text: { bsonType: 'string', maxLength: 500 },
              at: { bsonType: 'date' },
              tier: { enum: ['llm', 'retrieval', 'curated', 'refusal', null] },
              source: { enum: ['typed', 'suggested', 'card', 'footer', null] },
              citedSources: { bsonType: 'array', items: { bsonType: 'string' } },
            },
          },
        },

        // --- how it ended -------------------------------------------------
        exitSection: {
          bsonType: ['string', 'null'],
          description: 'Last section in view. Where people stop reading.',
        },
        maxScrollPct: { bsonType: ['int', 'null'], minimum: 0, maximum: 100 },
        durationMs: { bsonType: ['long', 'int', 'null'] },
        contactIntent: {
          enum: ['role', 'project', 'question', 'other', null],
          description: 'Which reason they picked in the contact panel, if any.',
        },
        contactClicked: { bsonType: ['bool', 'null'] },
      },
    },
  },
  validationLevel: 'strict',
  validationAction: 'error',
});

ensureIndex('visitors', { sessionId: 1 }, { name: 'uq_sessionId', unique: true });
ensureIndex('visitors', { expiresAt: 1 }, { name: 'ttl_expiresAt', expireAfterSeconds: 0 });
ensureIndex('visitors', { startedAt: -1 }, { name: 'ix_startedAt' });
// Answers "which countries, and what did each lens do?" without a scan.
ensureIndex('visitors', { country: 1, startedAt: -1 }, { name: 'ix_country_time' });
ensureIndex('visitors', { lens: 1, startedAt: -1 }, { name: 'ix_lens_time' });

print('\n✓ mongo schema applied. Retrieval indexes live in Qdrant —');
print('  provision them with:  scripts/apply-qdrant.py\n');
