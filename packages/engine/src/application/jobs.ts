import { profileText } from "../domain/participant";
import { computeMatches } from "./use-cases";
import type { ModelGateway } from "./model-gateway";
import type { MatchingPipeline } from "../domain/matching/pipeline";
import type { MatchingJobQueue, ParticipantRepository } from "./ports";

/**
 * Queue-agnostic worker handlers. Supabase Edge Functions, pg-boss, or another
 * queue can call these without changing matching logic.
 */
export async function processEmbedJob(
  queue: MatchingJobQueue,
  dependencies: { participants: ParticipantRepository; models: ModelGateway },
): Promise<boolean> {
  const job = await queue.claim("embed");
  if (!job) return false;
  try {
    const profile = await dependencies.participants.findProfile(job.eventId, job.participantId);
    if (profile?.profileComplete) {
      const result = await dependencies.models.embed(profileText(profile), "profile");
      if (result.embedding && result.providerId) {
        await dependencies.participants.setEmbedding(job.eventId, job.participantId, result.embedding, result.providerId);
      }
    }
    await queue.complete(job.id);
    await queue.enqueue(job.eventId, job.participantId, "match", job.profileRevision);
  } catch (error) {
    await queue.fail(job.id, error);
  }
  return true;
}

export async function processMatchJob(queue: MatchingJobQueue, pipeline: MatchingPipeline): Promise<boolean> {
  const job = await queue.claim("match");
  if (!job) return false;
  try {
    await computeMatches({ eventId: job.eventId, participantId: job.participantId, expectedRevision: job.profileRevision }, pipeline);
    await queue.complete(job.id);
  } catch (error) {
    await queue.fail(job.id, error);
  }
  return true;
}
