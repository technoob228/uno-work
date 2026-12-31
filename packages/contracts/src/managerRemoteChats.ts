/**
 * Chats that cross computers: what one daemon asks another one of the same
 * account (`apps/server/src/remoteComputers/`).
 */
import { Schema } from "effect";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { AssistantAppLevel, AssistantPreset } from "./manager.ts";
import { RuntimeMode } from "./orchestration.ts";

/**
 * `POST /api/manager/remote-chats` (owner session of the calling daemon,
 * paired through the console's `work/session`): an assistant on another
 * computer of the same account starts a chat here.
 */
export const ManagerRemoteChatCreateInput = Schema.Struct({
  text: TrimmedNonEmptyString,
  title: Schema.optional(Schema.String),
  /** Folder on THIS computer; absent: the default project of this computer. */
  cwd: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  /** Runtime mode cap: never more than the calling assistant has. */
  runtimeMode: Schema.optional(RuntimeMode),
  startedBy: Schema.Struct({
    assistantName: TrimmedNonEmptyString,
    assistantProjectId: Schema.NullOr(Schema.String),
    fromComputerName: Schema.String,
    fromBoxId: Schema.NullOr(Schema.Number),
    /** The caller's thread on its computer (for the done push back). */
    fromThreadId: Schema.String,
    /**
     * The assistant's app levels on its computer: the chat here opens this
     * computer's connected apps no wider (`restricted: false` — every app,
     * as there). Absent: the person's own chat, no limits.
     */
    apps: Schema.optional(
      Schema.Struct({
        restricted: Schema.Boolean,
        permissions: Schema.Record(Schema.String, AssistantAppLevel),
      }),
    ),
    /** Its mode: an Observer only reads apps here too. */
    preset: Schema.optional(AssistantPreset),
  }),
});
export type ManagerRemoteChatCreateInput = typeof ManagerRemoteChatCreateInput.Type;

export const ManagerRemoteChatResult = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
});
export type ManagerRemoteChatResult = typeof ManagerRemoteChatResult.Type;

/**
 * `POST /api/manager/remote-chats/:threadId/messages` (owner session of the
 * calling daemon): the chat that started this one writes into it again.
 */
export const ManagerRemoteChatMessageInput = Schema.Struct({
  text: TrimmedNonEmptyString,
  /** The chat that writes: only the one that started this chat may. */
  fromThreadId: Schema.String,
  /** Its runtime mode: it never drives a chat allowed more than itself. */
  runtimeMode: RuntimeMode,
});
export type ManagerRemoteChatMessageInput = typeof ManagerRemoteChatMessageInput.Type;

/** `GET /api/manager/remote-chats/:threadId` — one line of the status summary. */
export const ManagerRemoteChatStatus = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  /** running | waiting-for-you | done | failed | stopped | idle */
  state: Schema.String,
  /**
   * The last assistant message; a long one keeps its beginning and end
   * (≤ 4000 chars; ≤ 600 from its start on daemons before 0.0.186). null
   * while nothing yet.
   */
  lastMessage: Schema.NullOr(Schema.String),
  updatedAt: IsoDateTime,
  // Since 21.12 (absent from older daemons): what the chat that started this
  // one needs to be told each outcome once (manager/chatPush.ts).
  /** The turn the state is about, and when it ended. */
  turnId: Schema.optional(Schema.NullOr(Schema.String)),
  turnEndedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /** Why it failed. */
  error: Schema.optional(Schema.NullOr(Schema.String)),
  /** The harness refused to start the turn. */
  notStarted: Schema.optional(Schema.Boolean),
  /** Its turn ended, but work it started still runs and will wake it. */
  stillWorking: Schema.optional(Schema.Boolean),
  /** The newest message there is the person's, not the starter's. */
  byPerson: Schema.optional(Schema.Boolean),
  /**
   * The person there wrote in it, closed it to agents or gave it to somebody
   * else: nobody's bot is told of it by name. Absent from older daemons.
   */
  taken: Schema.optional(Schema.Boolean),
});
export type ManagerRemoteChatStatus = typeof ManagerRemoteChatStatus.Type;
