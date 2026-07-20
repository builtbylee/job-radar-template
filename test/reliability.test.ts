import { describe, expect, it } from "vitest";

import {
  assessFeedCoverage,
  assessWatchlistCoverage,
  nextOutboxAttemptAt,
  observationDecision,
} from "../src/reliability";

describe("job observation decisions", () => {
  it("records every filter outcome and delivered match", () => {
    expect(observationDecision(false, false, false)).toEqual({
      decision: "title_excluded",
      reason: "title_filter",
    });
    expect(observationDecision(true, false, false)).toEqual({
      decision: "location_excluded",
      reason: "location_filter",
    });
    expect(observationDecision(true, true, false)).toEqual({
      decision: "alert_queued",
      reason: null,
    });
    expect(observationDecision(true, true, true)).toEqual({
      decision: "alerted",
      reason: null,
    });
  });
});

describe("silent coverage-loss detection", () => {
  it("flags empty and severe feed collapses only with a meaningful baseline", () => {
    expect(assessFeedCoverage(null, 0).suspicious).toBe(false);
    expect(assessFeedCoverage(2, 0).suspicious).toBe(false);
    expect(assessFeedCoverage(8, 0)).toEqual({
      suspicious: true,
      reason: "feed_returned_zero_jobs",
    });
    expect(assessFeedCoverage(20, 4)).toEqual({
      suspicious: true,
      reason: "feed_job_count_collapsed_below_20_percent",
    });
    expect(assessFeedCoverage(20, 5).suspicious).toBe(false);
  });

  it("flags a substantial fallback-page content collapse", () => {
    expect(assessWatchlistCoverage(499, 0).suspicious).toBe(false);
    expect(assessWatchlistCoverage(1_000, 200).suspicious).toBe(true);
    expect(assessWatchlistCoverage(1_000, 201).suspicious).toBe(false);
  });
});

describe("alert outbox retries", () => {
  it("retries quickly and caps the delay at thirty minutes", () => {
    const now = 1_000_000;
    expect(nextOutboxAttemptAt(now, 1)).toBe(now + 60_000);
    expect(nextOutboxAttemptAt(now, 2)).toBe(now + 5 * 60_000);
    expect(nextOutboxAttemptAt(now, 3)).toBe(now + 15 * 60_000);
    expect(nextOutboxAttemptAt(now, 4)).toBe(now + 30 * 60_000);
    expect(nextOutboxAttemptAt(now, 12)).toBe(now + 30 * 60_000);
  });
});
