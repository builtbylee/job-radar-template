import type { ContactVerificationCandidate } from "./contact-verification-queue";

export type HunterVerificationCandidate =
  ContactVerificationCandidate & {
    readonly candidateEmail: string;
  };

export const HUNTER_VERIFICATION_QUEUE_VERSION = "starter-1";

export const HUNTER_VERIFICATION_CANDIDATES:
  readonly HunterVerificationCandidate[] = [];
