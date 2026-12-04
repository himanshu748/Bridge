import { createHash } from "node:crypto";
import type { CandidateCache, MatchRepository, ParticipantRepository } from "../../application/ports";
import type { ModelGateway } from "../../application/model-gateway";
import { isIntentCompatible, profileText, welcomedIntents, type ParticipantProfile } from "../participant";
import {
  defaultScorers,
  isMutualInterest,
  matchesFilters,
  pairScore,
  queryRelevance,
  queryTerms,
  type MatchCandidate,
  type Scorer,
  type SearchFilters,
  NO_FILTERS,
} from "./scoring";

export const MATCHING_PIPELINE_VERSION = "v2.engine.1";
export const SEARCH_RETRIEVAL_TTL_SECONDS = 300;

export interface MatchingInput {
  eventId: string;
  participantId: string;
  mode: "profile" | "search";
  query?: string;
  filters?: SearchFilters;
  limit?: number;
  expectedRevision?: number;
}

/** The profile changed while matching ran; the newer job will publish instead. */
export class StaleRevisionError extends Error {
  constructor() {
    super("Profile changed during matching; the newer job will publish results");
    this.name = "StaleRevisionError";
  }
}

/** One retrieve → filter → score → top-K → rerank pipeline, shared by profile matching and live search. */
export class MatchingPipeline {
  private readonly scorers: Scorer[];
  private readonly inFlightRetrievals = new Map<string, Promise<string[]>>();

  constructor(
    private readonly dependencies: {
      participants: ParticipantRepository;
      matches: MatchRepository;
      models: ModelGateway;
      cache?: CandidateCache | null;
      scorers?: Scorer[];
    },
  ) {
    this.scorers = dependencies.scorers ?? defaultScorers();
  }

  async run(input: MatchingInput): Promise<MatchCandidate[]> {
    const viewer = await this.dependencies.participants.findProfile(input.eventId, input.participantId);
    if (!viewer?.profileComplete) throw new Error("Complete your event profile before continuing");
    if (input.mode === "search" && !input.query?.trim()) throw new Error("Enter a search query");

    const embeddedViewer = await this.ensureViewerEmbedding(viewer, input.mode);
    const limit = Math.max(1, Math.min(50, input.limit ?? 12));
    const retrieval = await this.retrieve(input, embeddedViewer);
    const compatible = retrieval.filter((candidate) =>
      candidate.attendeeId !== input.participantId &&
      candidate.visible &&
      candidate.profileComplete &&
      isIntentCompatible(embeddedViewer.intent, candidate.intent) &&
      matchesFilters(candidate, input.filters ?? NO_FILTERS),
    );

    const query = input.mode === "search" ? input.query?.trim() : undefined;
    const scored = this.score(embeddedViewer, compatible, query).slice(0, limit);
    const reranked = await this.dependencies.models.rerank(embeddedViewer, scored);
    const rerankedCandidates = reranked ? completeShortlist(reranked.candidates, scored) : null;
    const ranked = (rerankedCandidates ?? scored).map(addFallbackReason);

    if (input.mode === "profile") {
      const saved = await this.dependencies.matches.save(
        input.eventId,
        input.participantId,
        ranked,
        `${MATCHING_PIPELINE_VERSION}+${reranked?.providerId ?? "scored"}`,
        input.expectedRevision,
      );
      if (!saved) throw new StaleRevisionError();
    }
    return ranked;
  }

  private async ensureViewerEmbedding(viewer: ParticipantProfile, mode: "profile" | "search"): Promise<ParticipantProfile> {
    if (mode === "search") return viewer;
    const currentProvider = this.dependencies.models.primaryEmbeddingProviderId;
    if (viewer.embedding?.length && viewer.embeddingModel === currentProvider) return viewer;
    const result = await this.dependencies.models.embed(profileText(viewer), "profile");
    if (result.embedding && result.providerId) {
      await this.dependencies.participants.setEmbedding(viewer.eventId, viewer.attendeeId, result.embedding, result.providerId);
      return { ...viewer, embedding: result.embedding, embeddingModel: result.providerId };
    }
    return { ...viewer, embedding: null, embeddingModel: null };
  }

  private async retrieve(input: MatchingInput, viewer: ParticipantProfile): Promise<ParticipantProfile[]> {
    const limit = 50;
    const filters = input.filters ?? NO_FILTERS;
    if (input.mode !== "search") {
      const embedding = viewer.embedding?.length ? viewer.embedding : null;
      return this.dependencies.participants.listCandidates({
        eventId: input.eventId,
        excludeAttendeeId: input.participantId,
        embedding,
        embeddingModel: viewer.embeddingModel,
        welcomedIntents: welcomedIntents(viewer.intent),
        limit,
      });
    }

    const query = input.query!.trim().toLowerCase().replace(/\s+/g, " ");
    const terms = queryTerms(query);
    const embeddedQuery = await this.dependencies.models.embed(query, "query");
    const corpus = await this.dependencies.participants.corpusRevision(input.eventId);
    const key = createHash("sha256").update(JSON.stringify([
      MATCHING_PIPELINE_VERSION,
      input.eventId,
      corpus,
      query,
      filters.intent ?? null,
      filters.domain?.toLowerCase() ?? null,
      welcomedIntents(viewer.intent),
      embeddedQuery.embedding ? embeddedQuery.providerId : "lexical",
      limit,
    ])).digest("hex");

    const ids = await this.sharedCandidateIds(key, async () => (await this.dependencies.participants.listCandidates({
      eventId: input.eventId,
      excludeAttendeeId: null,
      embedding: embeddedQuery.embedding,
      embeddingModel: embeddedQuery.providerId,
      terms,
      filters,
      welcomedIntents: welcomedIntents(viewer.intent),
      limit,
    })).map((candidate) => candidate.attendeeId));

    const hydrated = await this.dependencies.participants.findCandidatesByIds(input.eventId, ids);
    const byId = new Map(hydrated.map((candidate) => [candidate.attendeeId, candidate]));
    return ids.map((id) => byId.get(id)).filter((candidate): candidate is ParticipantProfile => Boolean(candidate));
  }

  private async sharedCandidateIds(key: string, compute: () => Promise<string[]>): Promise<string[]> {
    const cache = this.dependencies.cache;
    if (!cache) return compute();
    const cached = await cache.get(key);
    if (cached) return cached;

    const writeAndReturn = async () => {
      const ids = await compute();
      await cache.set(key, ids, SEARCH_RETRIEVAL_TTL_SECONDS);
      return ids;
    };

    if (cache.withLock) {
      return cache.withLock(`retrieval-lock:${key}`, 15, async () => {
        const lockedCacheHit = await cache.get(key);
        return lockedCacheHit ?? writeAndReturn();
      });
    }

    const running = this.inFlightRetrievals.get(key);
    if (running) return running;
    const work = writeAndReturn().finally(() => this.inFlightRetrievals.delete(key));
    this.inFlightRetrievals.set(key, work);
    return work;
  }

  /** Personal compatibility is directional; query relevance is a separate component on the search path. */
  private score(viewer: ParticipantProfile, candidates: ParticipantProfile[], query?: string): MatchCandidate[] {
    return candidates.map((participant) => {
      const forward = pairScore(viewer, participant, this.scorers);
      const reverse = pairScore(participant, viewer, this.scorers);
      const relevance = query ? queryRelevance(query, participant) : null;
      const compatibility = forward.total * 100;
      const score = relevance == null ? compatibility : compatibility * 0.8 + relevance * 20;
      return {
        participant,
        score: Math.round(score),
        scoreBreakdown: {
          ...forward.breakdown,
          reverse: Math.round(reverse.total * 100) / 100,
          ...(relevance == null ? {} : { queryRelevance: Math.round(relevance * 100) / 100 }),
        },
        mutualInterest: isMutualInterest(forward.total, reverse.total),
        reason: null,
      };
    }).sort((a, b) => b.score - a.score || a.participant.attendeeId.localeCompare(b.participant.attendeeId));
  }
}

function completeShortlist(reranked: MatchCandidate[], scored: MatchCandidate[]): MatchCandidate[] {
  const seen = new Set(reranked.map((candidate) => candidate.participant.attendeeId));
  return [...reranked, ...scored.filter((candidate) => !seen.has(candidate.participant.attendeeId))];
}

function addFallbackReason(candidate: MatchCandidate): MatchCandidate {
  if (candidate.reason) return candidate;
  const person = candidate.participant;
  const sharedIntent = candidate.mutualInterest ? "Your networking goals align" : "Their background adds a complementary perspective";
  const detail = person.domain ? ` in ${person.domain}` : "";
  return { ...candidate, reason: `${sharedIntent}${detail}.` };
}
