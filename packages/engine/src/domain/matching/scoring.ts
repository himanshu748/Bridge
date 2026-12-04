import { areIntentsMutuallyCompatible, isIntentCompatible, type Intent } from "../participant";
import type { ParticipantProfile } from "../participant";

export interface Scorer {
  readonly name: string;
  readonly weight: number;
  score(viewer: ParticipantProfile, candidate: ParticipantProfile): number;
}

export interface SearchFilters {
  intent?: Intent | null;
  domain?: string | null;
}

export const NO_FILTERS: SearchFilters = Object.freeze({});

export interface MatchCandidate {
  participant: ParticipantProfile;
  /** Composite personal compatibility in the viewer's direction, 0–100. */
  score: number;
  scoreBreakdown: Record<string, number>;
  mutualInterest: boolean;
  reason: string | null;
}

export function tokenize(value: string | null | undefined): Set<string> {
  return new Set((value ?? "").toLowerCase().match(/[\p{L}\p{N}+#.]+/gu) ?? []);
}

export function cosineSimilarity(left: number[] | null | undefined, right: number[] | null | undefined): number {
  if (!left?.length || !right?.length || left.length !== right.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }
  if (!leftNorm || !rightNorm) return 0;
  return Math.max(0, Math.min(1, (dot / Math.sqrt(leftNorm * rightNorm) + 1) / 2));
}

export class SemanticScorer implements Scorer {
  readonly name = "semantic";
  readonly weight = 0.3;
  score(viewer: ParticipantProfile, candidate: ParticipantProfile): number {
    const vectorScore = cosineSimilarity(viewer.embedding, candidate.embedding);
    if (vectorScore > 0) return vectorScore;
    const left = tokenize([viewer.aboutMe, viewer.selfDescription, viewer.mostImpressiveBuild].join(" "));
    const right = tokenize([candidate.aboutMe, candidate.selfDescription, candidate.mostImpressiveBuild].join(" "));
    if (!left.size || !right.size) return 0.25;
    let shared = 0;
    for (const word of left) if (right.has(word)) shared += 1;
    return shared / Math.sqrt(left.size * right.size);
  }
}

export class IntentScorer implements Scorer {
  readonly name = "intent";
  readonly weight = 0.25;
  score(viewer: ParticipantProfile, candidate: ParticipantProfile): number {
    return isIntentCompatible(viewer.intent, candidate.intent) ? 1 : 0;
  }
}

export class DomainScorer implements Scorer {
  readonly name = "domain";
  readonly weight = 0.15;
  score(viewer: ParticipantProfile, candidate: ParticipantProfile): number {
    const viewerDomain = viewer.domain?.trim().toLowerCase();
    const candidateDomain = candidate.domain?.trim().toLowerCase();
    if (!viewerDomain || !candidateDomain) return 0.45;
    return viewerDomain === candidateDomain ? 1 : 0.55;
  }
}

export class InterestCoverageScorer implements Scorer {
  readonly name = "interests";
  readonly weight = 0.2;
  score(viewer: ParticipantProfile, candidate: ParticipantProfile): number {
    const left = new Set([...viewer.interests, viewer.domain ?? ""].flatMap((value) => [...tokenize(value)]));
    const right = new Set([...candidate.interests, candidate.domain ?? ""].flatMap((value) => [...tokenize(value)]));
    if (!left.size || !right.size) return 0.4;
    const shared = [...left].filter((word) => right.has(word)).length;
    return shared / Math.max(1, Math.min(left.size, right.size));
  }
}

export class ComplementarityScorer implements Scorer {
  readonly name = "complementarity";
  readonly weight = 0.05;
  score(viewer: ParticipantProfile, candidate: ParticipantProfile): number {
    if (areIntentsMutuallyCompatible(viewer.intent, candidate.intent)) return 1;
    return viewer.domain && candidate.domain && viewer.domain !== candidate.domain ? 0.7 : 0.45;
  }
}

export class SeniorityScorer implements Scorer {
  readonly name = "seniority";
  readonly weight = 0.05;
  score(viewer: ParticipantProfile, candidate: ParticipantProfile): number {
    if (viewer.yearsOfExperience == null || candidate.yearsOfExperience == null) return 0.5;
    return Math.max(0.25, 1 - Math.abs(viewer.yearsOfExperience - candidate.yearsOfExperience) / 20);
  }
}

export function defaultScorers(): Scorer[] {
  return [
    new SemanticScorer(),
    new IntentScorer(),
    new DomainScorer(),
    new InterestCoverageScorer(),
    new ComplementarityScorer(),
    new SeniorityScorer(),
  ];
}

export interface PairScore {
  total: number;
  breakdown: Record<string, number>;
}

export function clampScore(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

export function pairScore(viewer: ParticipantProfile, candidate: ParticipantProfile, scorers: Scorer[] = defaultScorers()): PairScore {
  const breakdown = Object.fromEntries(scorers.map((scorer) => [scorer.name, clampScore(scorer.score(viewer, candidate))]));
  const totalWeight = scorers.reduce((sum, scorer) => sum + scorer.weight, 0) || 1;
  const total = scorers.reduce((sum, scorer) => sum + breakdown[scorer.name] * scorer.weight, 0) / totalWeight;
  return { total, breakdown };
}

/** Diagram rule: mutual interest is high compatibility in both directions, not merely compatible intents. */
export function isMutualInterest(forwardScore: number, reverseScore: number, threshold = 0.68): boolean {
  return forwardScore >= threshold && reverseScore >= threshold;
}

export function matchesFilters(candidate: ParticipantProfile, filters: SearchFilters = NO_FILTERS): boolean {
  if (filters.intent && candidate.intent !== filters.intent) return false;
  if (filters.domain && candidate.domain?.trim().toLowerCase() !== filters.domain.trim().toLowerCase()) return false;
  return true;
}

export function queryTerms(query: string): string[] {
  return [...tokenize(query)].filter((term) => term.length > 1).slice(0, 12);
}

/** Query relevance is separate from personal compatibility; the pipeline combines both for search. */
export function queryRelevance(query: string, candidate: ParticipantProfile): number {
  const terms = queryTerms(query);
  if (!terms.length) return 0;
  const text = tokenize([
    candidate.name,
    candidate.designation,
    candidate.domain,
    candidate.aboutMe,
    candidate.selfDescription,
    candidate.mostImpressiveBuild,
    candidate.interests.join(" "),
  ].join(" "));
  const hits = terms.filter((term) => text.has(term)).length;
  return hits / terms.length;
}
