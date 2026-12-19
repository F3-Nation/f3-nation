export const FUTURE_REVIEW_MESSAGE =
  "Last annual review can't be in the future.";

export function reviewToday(offsetMinutes: number, now = Date.now()): string {
  return new Date(now + offsetMinutes * 60_000).toISOString().slice(0, 10);
}

export function validReviewDate({
  lastAnnualReview,
  reviewUtcOffsetMinutes = 840,
}: {
  lastAnnualReview?: string | null;
  reviewUtcOffsetMinutes?: number;
}): boolean {
  return (
    !lastAnnualReview || lastAnnualReview <= reviewToday(reviewUtcOffsetMinutes)
  );
}

export function localReviewToday(): string {
  return reviewToday(-new Date().getTimezoneOffset());
}

export function validLocalReviewDate(value?: string | null): boolean {
  return !value || value <= localReviewToday();
}
