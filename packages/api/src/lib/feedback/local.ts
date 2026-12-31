import { randomUUID } from "node:crypto";

import type { FeedbackDestination, FeedbackTicket } from "./destination";

/** Stand-in for development: answers as a real destination does, and creates nothing. */
export class LocalDestination implements FeedbackDestination {
  submit(): Promise<FeedbackTicket> {
    return Promise.resolve({ reference: `LOCAL-${randomUUID().slice(0, 8)}` });
  }
}
