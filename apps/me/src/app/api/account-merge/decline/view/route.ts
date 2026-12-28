import { getMergeDecline } from "@/lib/api/client";
import { mergeDeclineRoute } from "@/lib/merge-decline-route";

export const POST = mergeDeclineRoute(getMergeDecline);
