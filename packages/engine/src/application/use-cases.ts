import { MatchingPipeline } from "../domain/matching/pipeline";
import type { SearchFilters } from "../domain/matching/scoring";
import type { RateLimiter } from "./ports";

export function computeMatches(
  input: { eventId: string; participantId: string; limit?: number; expectedRevision?: number },
  pipeline: MatchingPipeline,
) {
  return pipeline.run({ ...input, mode: "profile" });
}

export async function searchParticipants(
  input: { eventId: string; participantId: string; query: string; filters?: SearchFilters; limit?: number },
  dependencies: { pipeline: MatchingPipeline; limiter?: RateLimiter },
) {
  if (dependencies.limiter && !(await dependencies.limiter.consume(`search:${input.eventId}:${input.participantId}`, 30, 60))) {
    throw new Error("Too many searches. Wait a moment and try again.");
  }
  return dependencies.pipeline.run({ ...input, mode: "search" });
}
