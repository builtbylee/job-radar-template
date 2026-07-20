export type EnrichmentBenchmarkCohort =
  | "missing_email"
  | "unverified_email"
  | "user_verified_control";

export interface EnrichmentBenchmarkCandidate {
  readonly company: string;
  readonly contactName: string;
  readonly contactTitle: string;
  readonly companyDomain: string;
  readonly cohort: EnrichmentBenchmarkCohort;
  readonly linkedIn?: string;
  readonly baselineEmail?: string;
}

export const ENRICHMENT_BENCHMARK_QUEUE_VERSION = "starter-1";

export const ENRICHMENT_BENCHMARK_CANDIDATES:
  readonly EnrichmentBenchmarkCandidate[] = [];
