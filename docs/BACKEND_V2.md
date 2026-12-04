# Bridge v2 backend core

This document fixes the backend ownership boundary for the v2 rebuild. The backend core is framework-independent and does not own database schema, row-level security, or authentication. Those remain database/auth work.

## Ownership boundary

| Backend core owns | Database/auth owns |
| --- | --- |
| Participant and intent domain rules | Supabase/Postgres tables and constraints |
| Matching pipeline and scorers | RLS policies and tenant isolation |
| Search ranking semantics | SQL indexes, pgvector index, and roster queries |
| Repository/cache/model/queue ports | Concrete database adapters |
| Model gateway, fallback, timeouts, concurrency | Auth/session/identity provider integration |
| Queue-agnostic worker handlers | Queue storage and delivery infrastructure |
| Unit tests with in-memory fakes | Database migration and auth integration tests |

The first implementation lives in `packages/engine` so it can be tested before the v2 web app and database adapters are wired.

## Runtime flow

1. A completed participant profile is embedded through the model gateway.
2. Profile matching retrieves about 50 eligible event candidates, filters visibility/profile completion/intent compatibility, scores both directions, takes the top 12, reranks with an LLM when available, and persists the final order.
3. Search embeds or tokenizes the query, retrieves a shared event-scoped candidate list, hydrates and re-checks eligibility, applies query relevance plus personal compatibility, reranks, and returns results without persisting them.
4. Shared retrieval cache keys include event, corpus revision, normalized query, filters, welcomed intents, retrieval kind/model, and limit. Cache adapters may implement `withLock` for distributed single-flight behavior.
5. Worker handlers are queue-agnostic: an embedding job writes the vector and enqueues matching; a matching job runs the pipeline with the profile revision so stale writes are rejected.

## Matching rules

The composite score uses weighted semantic, intent, domain, interest, complementarity, and seniority scorers. The mutual-interest flag is not intent compatibility alone: the forward score `viewer → candidate` and reverse score `candidate → viewer` both need to cross the threshold. Query relevance is kept distinct from personal compatibility on the search path.

## Model gateway

All embedding and rerank calls go through `ModelGateway`:

- providers are ordered and swappable;
- each call has a timeout;
- a circuit breaker stops repeated calls to a failing provider;
- a bulkhead bounds concurrent calls;
- failure falls back to the next provider;
- when every LLM provider fails, the deterministic scored order remains usable;
- attempts and failures are reported without exposing credentials.

## Integration contract for database/auth work

Database/auth implementation should provide concrete adapters for these ports:

- `ParticipantRepository`
- `MatchRepository`
- `CandidateCache`
- `ExplanationCache` when pair-level explanation caching is added to the application adapter
- `RateLimiter`
- `MatchingJobQueue`

The backend core should not import Supabase, Keycloak, Next.js, or SQL. Adapters translate database rows into `ParticipantProfile` and enforce tenant isolation/RLS at the database layer.

## Immediate backend backlog

1. Pair-explanation cache keys with viewer/candidate direction, profile revisions, prompt/model versions, and query context.
2. Reverse-direction candidate hydration for mutual-interest scoring when embeddings are incomplete.
3. Retrieval cache invalidation hooks driven by roster/profile corpus revision changes.
4. Cost accounting beyond attempt/failure counts once provider token metadata is available.
5. Intro-request, contact-reveal, notification, and venue-location use cases after the matching core is accepted.
