import type {
  MergeEmail,
  MergeRequest,
  MergeSummary,
} from "@/lib/merge-request";

const none = { kept: [], moving: [], deleted: [] };
const noAttendance = { attended: 0, planned: 0, q: 0, coQ: 0 };

export const mergeSummary = (
  overrides: Partial<MergeSummary> = {},
): MergeSummary => ({
  keptAccount: { userId: 1, email: "new@example.test", f3Name: "Tackle" },
  oldAccounts: [
    {
      userId: 2,
      email: "old@example.test",
      f3Name: "Tackle",
      lostProfileFields: [],
    },
  ],
  attendance: {
    kept: noAttendance,
    moving: noAttendance,
    deleted: noAttendance,
    upgraded: 0,
  },
  roles: none,
  positions: none,
  achievements: none,
  expansionRequests: none,
  apiKeys: none,
  slackIdentities: none,
  connections: none,
  ...overrides,
});

export const mergeEmail = (
  overrides: Partial<MergeEmail> = {},
): MergeEmail => ({
  email: "old@example.test",
  status: "awaiting_code",
  codeExpiresAt: null,
  holdUntil: null,
  slack: null,
  ...overrides,
});

export const mergeRequest = (
  overrides: Partial<MergeRequest> = {},
): MergeRequest => ({
  id: 7,
  status: "open",
  expiresAt: "2999-01-15T12:00:00.000Z",
  slackCheckedAt: null,
  emails: [mergeEmail()],
  summary: null,
  ...overrides,
});
