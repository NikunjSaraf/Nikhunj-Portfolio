# ADR-0007: The gateway owns `visitors`; the AI service owns everything else

- **Status:** accepted
- **Date:** 2026-11-22
- **Deciders:** Nikhunj Saraf

## Context

Adding the `visitors` collection raised a question the project had not had to
answer: **two services, one database — who is allowed to write what?**

Until now it was simple, because only the Python service touched MongoDB.
ADR-0002 is explicit that the gateway stays thin — "no business logic, no
retrieval knowledge" — and a second service writing to the same database is
exactly the kind of thing that erodes a boundary like that.

But visitor telemetry is genuinely not an AI concern. Deriving a country from
a request, classifying a user agent, knowing when a connection closed: these
are properties of the edge. Routing them through the AI service means the AI
service grows an endpoint that has nothing to do with retrieval, and the
gateway has to serialise and forward data it already holds.

## Decision

Collections are owned by exactly one service. No collection has two writers.

```
GATEWAY (NestJS)
  visitors         country, lens, cards opened, questions asked, exit

AI SERVICE (FastAPI)
  chunks           the corpus and its embeddings
  conversations    transcripts, tiers, citations, token counts
  ingest_runs      ingestion audit
  eval_runs        retrieval quality over time
```

**The rule: a service owns a collection if it owns the knowledge the
collection records.** The gateway is the only thing that sees a request's
origin, so it owns visitors. Only the AI service knows which tier answered and
what it cited, so it owns conversations.

### Why `conversations` stays with the AI service

It is the near miss. Turns pass through the gateway, so the gateway _could_
write them. But a turn is only worth recording with its tier, its citations
and its token counts, and all three are produced on the other side of the
network boundary. Writing from the gateway would mean either relaying that
metadata back for no reason, or recording transcripts too thin to be useful.

This does mean the two most interesting collections — what people asked
(`visitors`) and how it was answered (`conversations`) — are written by
different services. They are joinable on `sessionId`, which both sides already
have. That is a cost, and it is the right one: the alternative is a shared
writer, and shared writers are how schemas rot.

## Alternatives considered

| Option                                                     | Why rejected                                                                                                                                                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AI service owns all Mongo; gateway posts telemetry to it   | Keeps one writer, but puts an endpoint with no AI purpose into the AI service and makes a visitor beacon depend on the AI service being up. Telemetry must never be able to break a visit. |
| Gateway owns all Mongo; AI service goes through it         | Inverts ADR-0002 completely. The gateway would need to understand chunks, tiers and ingest runs — exactly the knowledge it is supposed not to have.                                        |
| A separate analytics store (SQLite, a file, a third-party) | A third storage engine for four fields per visit. Mongo is already running, already has a validator and a TTL index, and already enforces the privacy shape.                               |
| No telemetry at all                                        | Was the position until this was asked for. Defensible — but then you never learn what people actually want to know, which is the most useful signal the site produces.                     |

## Consequences

- Positive: each collection has one writer and one schema owner. A field means
  one thing.
- Positive: the visitor beacon has no dependency on the AI service, so
  telemetry cannot slow down or break a visit.
- Positive: the gateway's Mongo surface stays tiny — one collection, one
  upsert, no reads on the request path.
- Negative: **the gateway now has a database client**, which it did not before.
  ADR-0002's "thin gateway" is slightly less thin, and the line has to be held
  deliberately rather than structurally. The guard is narrow: the gateway may
  write `visitors` and nothing else.
- Negative: answering "what did this person ask, and how was it answered?"
  needs a join across two collections written by two services. Acceptable at
  this scale; it would not be at a larger one.
- Negative: two Mongo connection pools against one small database.
  Insignificant here, worth remembering if either service is ever scaled out.
- Revisit if: the gateway grows a second reason to touch Mongo. That would be
  the signal that the boundary has moved and ADR-0002 needs rewriting rather
  than qualifying.
