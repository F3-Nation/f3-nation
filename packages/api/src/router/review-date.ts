import { ORPCError } from "@orpc/server";
import { z } from "zod";

import {
  FUTURE_REVIEW_MESSAGE,
  validReviewDate,
} from "@acme/validators/review-date";

export const reviewOffset = {
  reviewUtcOffsetMinutes: z.number().int().min(-720).max(840).optional(),
};

export function validateReviewInput<
  T extends {
    lastAnnualReview?: string | null;
    reviewUtcOffsetMinutes?: number;
  },
>(request: T) {
  const { reviewUtcOffsetMinutes, ...input } = request;

  if (
    !validReviewDate({
      lastAnnualReview: input.lastAnnualReview,
      reviewUtcOffsetMinutes,
    })
  ) {
    throw new ORPCError("BAD_REQUEST", {
      message: FUTURE_REVIEW_MESSAGE,
    });
  }

  return input;
}
