export interface ContactVerificationCandidate {
  readonly company: string;
  readonly contactName: string;
  readonly contactTitle: string;
  readonly candidateEmail?: string;
  readonly linkedIn?: string;
  readonly evidenceClassification:
    | "STRONGLY_INFERRED"
    | "WEAKLY_INFERRED"
    | "UNAVAILABLE";
}

export const CONTACT_VERIFICATION_QUEUE_VERSION = "starter-1";

export const CONTACT_VERIFICATION_CANDIDATES:
  readonly ContactVerificationCandidate[] = [];
