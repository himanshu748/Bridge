import { describe, expect, it } from "vitest";
import {
  Intent,
  MatchingPipeline,
  ModelGateway,
  StaleRevisionError,
  isMutualInterest,
  pairScore,
  type CandidateCache,
  type EmbeddingProvider,
  type MatchCandidate,
  type MatchRepository,
  type ParticipantProfile,
  type ParticipantRepository,
} from "../../packages/engine/src";

function profile(overrides: Partial<ParticipantProfile>): ParticipantProfile {
  return {
    eventId: "event-1",
    attendeeId: "person-1",
    name: "Person",
    designation: "Engineer",
    domain: "AI",
    aboutMe: "Builds AI products",
    selfDescription: "Looking for collaborators",
    yearsOfExperience: 5,
    mostImpressiveBuild: "A retrieval product",
    intent: Intent.NETWORKING,
    interests: ["ai", "search"],
    venueZone: null,
    visible: true,
    profileComplete: true,
    embeddingModel: "test-embed",
    embedding: [1, 0, 0],
    ...overrides,
  };
}

class StaticEmbeddingProvider implements EmbeddingProvider {
  readonly id = "test-embed";
  calls = 0;
  async embed(): Promise<number[] | null> {
    this.calls += 1;
    return [1, 0, 0];
  }
}

class FailingEmbeddingProvider implements EmbeddingProvider {
  readonly id = "failing-embed";
  async embed(): Promise<number[] | null> {
    throw new Error("provider down");
  }
}

function participantRepository(participants: ParticipantProfile[]): ParticipantRepository & { listCalls: number } {
  return {
    listCalls: 0,
    async findProfile(eventId, attendeeId) {
      return participants.find((person) => person.eventId === eventId && person.attendeeId === attendeeId) ?? null;
    },
    async listCandidates(input) {
      this.listCalls += 1;
      return participants.filter((person) => person.eventId === input.eventId && person.attendeeId !== input.excludeAttendeeId);
    },
    async findCandidatesByIds(eventId, attendeeIds) {
      return participants.filter((person) => person.eventId === eventId && attendeeIds.includes(person.attendeeId));
    },
    async setEmbedding() {},
    async corpusRevision() {
      return 1;
    },
  };
}

function matchRepository(saveResult = true): MatchRepository & { saved: MatchCandidate[] | null; versions: string[] } {
  return {
    saved: null,
    versions: [],
    async save(_eventId, _participantId, candidates, computationVersion, expectedRevision) {
      this.saved = candidates;
      this.versions.push(computationVersion);
      if (expectedRevision === 99) return false;
      return saveResult;
    },
    async listForParticipant() {
      return [];
    },
  };
}

class MemoryCache implements CandidateCache {
  values = new Map<string, string[]>();
  async get(key: string) {
    return this.values.get(key) ?? null;
  }
  async set(key: string, candidateIds: string[]) {
    this.values.set(key, candidateIds);
  }
}

describe("backend engine scoring", () => {
  it("computes directional pair scores and requires both directions for mutual interest", () => {
    const viewer = profile({ intent: Intent.SEEKING_MENTOR, yearsOfExperience: 1, domain: "frontend" });
    const candidate = profile({ attendeeId: "person-2", intent: Intent.MENTORING, yearsOfExperience: 15, domain: "frontend" });
    const forward = pairScore(viewer, candidate);
    const reverse = pairScore(candidate, viewer);
    expect(forward.total).toBeGreaterThan(0);
    expect(reverse.total).toBeGreaterThan(0);
    expect(isMutualInterest(0.8, 0.2)).toBe(false);
    expect(isMutualInterest(0.8, 0.8)).toBe(true);
  });
});

describe("model gateway", () => {
  it("falls back to the next embedding provider and reports usage", async () => {
    const fallback = new StaticEmbeddingProvider();
    const gateway = new ModelGateway([new FailingEmbeddingProvider(), fallback]);
    const result = await gateway.embed("profile text", "profile");
    expect(result.embedding).toEqual([1, 0, 0]);
    expect(result.providerId).toBe("test-embed");
    expect(gateway.usageReport()).toEqual(expect.arrayContaining([
      expect.objectContaining({ providerId: "failing-embed", operation: "embed", failures: 1 }),
      expect.objectContaining({ providerId: "test-embed", operation: "embed", attempts: 1, failures: 0 }),
    ]));
  });
});

describe("matching pipeline", () => {
  it("persists profile matches in scored order with fallback reasons", async () => {
    const viewer = profile({ attendeeId: "viewer" });
    const candidate = profile({ attendeeId: "candidate", name: "Candidate" });
    const participants = participantRepository([viewer, candidate]);
    const matches = matchRepository();
    const gateway = new ModelGateway([new StaticEmbeddingProvider()]);
    const pipeline = new MatchingPipeline({ participants, matches, models: gateway });

    const ranked = await pipeline.run({ eventId: "event-1", participantId: "viewer", mode: "profile" });

    expect(ranked).toHaveLength(1);
    expect(ranked[0].participant.attendeeId).toBe("candidate");
    expect(ranked[0].reason).toContain("networking goals align");
    expect(matches.saved?.[0]?.participant.attendeeId).toBe("candidate");
    expect(matches.versions[0]).toContain("v2.engine.1");
  });

  it("reuses shared search retrieval through the cache", async () => {
    const viewer = profile({ attendeeId: "viewer" });
    const candidate = profile({ attendeeId: "candidate", name: "Candidate" });
    const participants = participantRepository([viewer, candidate]);
    const matches = matchRepository();
    const cache = new MemoryCache();
    const gateway = new ModelGateway([new StaticEmbeddingProvider()]);
    const pipeline = new MatchingPipeline({ participants, matches, models: gateway, cache });

    await pipeline.run({ eventId: "event-1", participantId: "viewer", mode: "search", query: "ai search" });
    await pipeline.run({ eventId: "event-1", participantId: "viewer", mode: "search", query: "ai search" });

    expect(participants.listCalls).toBe(1);
    expect(matches.saved).toBeNull();
  });

  it("rejects stale profile writes", async () => {
    const viewer = profile({ attendeeId: "viewer" });
    const candidate = profile({ attendeeId: "candidate" });
    const pipeline = new MatchingPipeline({
      participants: participantRepository([viewer, candidate]),
      matches: matchRepository(),
      models: new ModelGateway([new StaticEmbeddingProvider()]),
    });

    await expect(pipeline.run({ eventId: "event-1", participantId: "viewer", mode: "profile", expectedRevision: 99 })).rejects.toBeInstanceOf(StaleRevisionError);
  });
});
