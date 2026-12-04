import type { MatchCandidate, SearchFilters } from "../domain/matching/scoring";
import type { ParticipantProfile } from "../domain/participant";

export interface EmbeddingProvider {
  /** Provider/model identity. Embeddings from different identities must never share one vector space. */
  readonly id: string;
  embed(text: string, task: "profile" | "query"): Promise<number[] | null>;
}

export interface LlmProvider {
  readonly id: string;
  rerank(viewer: ParticipantProfile, candidates: MatchCandidate[]): Promise<MatchCandidate[]>;
}

export interface CandidateCache {
  get(key: string): Promise<string[] | null>;
  set(key: string, candidateIds: string[], ttlSeconds: number): Promise<void>;
  /**
   * Optional distributed single-flight hook. Redis/Supabase adapters should implement it
   * with a short-lived SET-NX lock; the in-process fallback is only a development guard.
   */
  withLock?<T>(key: string, ttlSeconds: number, work: () => Promise<T>): Promise<T>;
}

export interface ExplanationCache {
  get(key: string): Promise<string | null>;
  set(key: string, reason: string, ttlSeconds: number): Promise<void>;
}

export interface ParticipantRepository {
  findProfile(eventId: string, attendeeId: string): Promise<ParticipantProfile | null>;
  listCandidates(input: {
    eventId: string;
    excludeAttendeeId: string | null;
    embedding?: number[] | null;
    embeddingModel?: string | null;
    terms?: string[];
    filters?: SearchFilters;
    welcomedIntents?: string[] | null;
    limit?: number;
  }): Promise<ParticipantProfile[]>;
  findCandidatesByIds(eventId: string, attendeeIds: string[]): Promise<ParticipantProfile[]>;
  setEmbedding(eventId: string, attendeeId: string, embedding: number[], embeddingModel: string): Promise<void>;
  /** Monotonic event corpus revision used in shared retrieval cache keys. */
  corpusRevision(eventId: string): Promise<number>;
}

export interface MatchRepository {
  /**
   * Replaces the participant's persisted list in final reranked order.
   * Returns false when expectedRevision is supplied and the profile has since changed.
   */
  save(eventId: string, participantId: string, candidates: MatchCandidate[], computationVersion: string, expectedRevision?: number): Promise<boolean>;
  listForParticipant(eventId: string, participantId: string, limit?: number): Promise<MatchCandidate[]>;
}

export interface RateLimiter {
  consume(key: string, limit: number, windowSeconds: number): Promise<boolean>;
}

export interface JobRecord {
  id: string | number;
  eventId: string;
  participantId: string;
  profileRevision?: number;
}

export interface MatchingJobQueue {
  claim(type: "embed" | "match"): Promise<JobRecord | null>;
  complete(id: string | number): Promise<void>;
  fail(id: string | number, error: unknown): Promise<void>;
  enqueue(eventId: string, participantId: string, type: "embed" | "match", profileRevision?: number): Promise<void>;
}
