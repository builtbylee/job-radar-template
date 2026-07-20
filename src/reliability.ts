export type ObservationDecision =
  | "title_excluded"
  | "location_excluded"
  | "alert_queued"
  | "alerted";

export interface CoverageAssessment {
  suspicious: boolean;
  reason: string | null;
}

const OUTBOX_RETRY_DELAYS_MS = [
  60_000,
  5 * 60_000,
  15 * 60_000,
  30 * 60_000,
] as const;

export const OBSERVATION_RETENTION_MS = 30 * 24 * 60 * 60_000;
export const COVERAGE_CONFIRMATION_COUNT = 2;
export const OUTBOX_MAX_ATTEMPTS = 12;

export function assessFeedCoverage(
  baseline: number | null,
  observed: number,
): CoverageAssessment {
  if (baseline === null || baseline < 3) {
    return { suspicious: false, reason: null };
  }
  if (observed === 0) {
    return { suspicious: true, reason: "feed_returned_zero_jobs" };
  }
  if (baseline >= 10 && observed <= Math.floor(baseline * 0.2)) {
    return {
      suspicious: true,
      reason: "feed_job_count_collapsed_below_20_percent",
    };
  }
  return { suspicious: false, reason: null };
}

export function assessWatchlistCoverage(
  baseline: number | null,
  observed: number,
): CoverageAssessment {
  if (baseline === null || baseline < 500) {
    return { suspicious: false, reason: null };
  }
  if (observed <= Math.floor(baseline * 0.2)) {
    return {
      suspicious: true,
      reason: "career_page_content_collapsed_below_20_percent",
    };
  }
  return { suspicious: false, reason: null };
}

export function nextOutboxAttemptAt(now: number, attempts: number): number {
  const index = Math.min(
    Math.max(attempts - 1, 0),
    OUTBOX_RETRY_DELAYS_MS.length - 1,
  );
  const delay =
    OUTBOX_RETRY_DELAYS_MS[index] ??
    OUTBOX_RETRY_DELAYS_MS[3];
  return now + delay;
}

export function observationDecision(
  titleAccepted: boolean,
  locationAccepted: boolean,
  alreadyDelivered: boolean,
): { decision: ObservationDecision; reason: string | null } {
  if (!titleAccepted) {
    return { decision: "title_excluded", reason: "title_filter" };
  }
  if (!locationAccepted) {
    return { decision: "location_excluded", reason: "location_filter" };
  }
  if (alreadyDelivered) {
    return { decision: "alerted", reason: null };
  }
  return { decision: "alert_queued", reason: null };
}
