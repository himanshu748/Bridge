export enum Intent {
  NETWORKING = "NETWORKING",
  SEEKING_MENTOR = "SEEKING_MENTOR",
  MENTORING = "MENTORING",
  LOOKING_FOR_COFOUNDER = "LOOKING_FOR_COFOUNDER",
  LOOKING_FOR_COLLABORATORS = "LOOKING_FOR_COLLABORATORS",
  LOOKING_FOR_WORK = "LOOKING_FOR_WORK",
  HIRING = "HIRING",
  RAISING_FUNDING = "RAISING_FUNDING",
  INVESTING = "INVESTING",
}

/** Directional compatibility: the array contains intents a person welcomes. */
export const INTENT_COMPATIBILITY: Record<Intent, Intent[]> = {
  [Intent.NETWORKING]: Object.values(Intent),
  [Intent.SEEKING_MENTOR]: [Intent.MENTORING, Intent.NETWORKING],
  [Intent.MENTORING]: [Intent.SEEKING_MENTOR, Intent.NETWORKING],
  [Intent.LOOKING_FOR_COFOUNDER]: [Intent.LOOKING_FOR_COFOUNDER, Intent.NETWORKING],
  [Intent.LOOKING_FOR_COLLABORATORS]: [Intent.LOOKING_FOR_COLLABORATORS, Intent.NETWORKING],
  [Intent.LOOKING_FOR_WORK]: [Intent.HIRING, Intent.NETWORKING],
  [Intent.HIRING]: [Intent.LOOKING_FOR_WORK, Intent.NETWORKING],
  [Intent.RAISING_FUNDING]: [Intent.INVESTING, Intent.NETWORKING],
  [Intent.INVESTING]: [Intent.RAISING_FUNDING, Intent.NETWORKING],
};

export function isIntentCompatible(from: Intent, to: Intent): boolean {
  return INTENT_COMPATIBILITY[from]?.includes(to) ?? false;
}

export function areIntentsMutuallyCompatible(a: Intent, b: Intent): boolean {
  return isIntentCompatible(a, b) && isIntentCompatible(b, a);
}

export function welcomedIntents(intent: Intent): Intent[] | null {
  const welcomed = INTENT_COMPATIBILITY[intent] ?? [];
  return welcomed.length === Object.values(Intent).length ? null : [...welcomed].sort();
}

export interface ParticipantProfile {
  eventId: string;
  attendeeId: string;
  name: string;
  designation: string | null;
  domain: string | null;
  aboutMe: string | null;
  selfDescription: string | null;
  yearsOfExperience: number | null;
  mostImpressiveBuild: string | null;
  intent: Intent;
  interests: string[];
  venueZone: string | null;
  visible: boolean;
  profileComplete: boolean;
  profileRevision?: number;
  embedding?: number[] | null;
  embeddingModel?: string | null;
}

export function profileText(profile: ParticipantProfile): string {
  return [
    profile.name,
    profile.designation,
    profile.domain,
    profile.aboutMe,
    profile.selfDescription,
    profile.mostImpressiveBuild,
    profile.interests.join(" "),
    profile.intent,
  ].filter(Boolean).join("\n");
}
