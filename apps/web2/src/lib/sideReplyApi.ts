/**
 * Client for Uno Work 2.0 Side Reply (`POST /api/manager/threads/:threadId/side-reply`).
 *
 * @module lib/sideReplyApi
 */
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { environmentFetchJson } from "~/environments/http/target";

export type SideReplyAction = "answer" | "enqueue" | "stop";

export interface SideReplyFactsSummary {
  readonly currentStep: string | null;
  readonly modifiedFilesCount: number;
  readonly hasActiveGoal: boolean;
}

export interface SideReplyResponse {
  readonly action: SideReplyAction;
  readonly reply: string;
  readonly badge: string;
  readonly enqueueText: string | null;
  readonly needsMainWork: boolean;
  readonly factsSummary: SideReplyFactsSummary;
  readonly model: string | null;
  readonly fallback: boolean;
}

export async function requestSideReply(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly message: string;
}): Promise<SideReplyResponse> {
  return environmentFetchJson<SideReplyResponse>({
    environmentId: input.environmentId,
    pathname: `/api/manager/threads/${encodeURIComponent(input.threadId)}/side-reply`,
    method: "POST",
    body: { message: input.message },
  });
}
