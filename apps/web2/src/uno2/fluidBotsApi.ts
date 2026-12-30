/**
 * The Fluid Bots client surface (`/v1/bots/*`, `/v1/inbox`, `/v1/workspace/ui`), shared by the live
 * HTTP client (`fluidBotsClient.ts`) and the local demo store
 * (`fluidBotsDemo.ts`) so both stay exactly interchangeable.
 *
 * @module uno2/fluidBotsApi
 */
import type { CarryAnswer } from "./onboarding/pickup/pickupCarry";
import type {
  AccountSharedBoard,
  BotBurst,
  BotBurstDetailResponse,
  BotDoc,
  BotDocSummary,
  BotInboxResponse,
  BotMemoryResponse,
  BotProfile,
  BotProjectChat,
  BotProjectChatsResponse,
  BotSchedule,
  BotStreamResponse,
  BotTalkPage,
  BotTalksResponse,
  BotTelegramLink,
  BotTask,
  BotTaskDetailResponse,
  CreateBotDocInput,
  CreateBotInput,
  CreateBotScheduleInput,
  CreateBotTaskInput,
  CreateMemoryFactInput,
  DistillMemoryResponse,
  HandoverImportInput,
  HandoverImportResponse,
  ImportHermesInput,
  KnowledgeProjectsResponse,
  MemoryFact,
  OnboardingApplyJournal,
  OnboardingJournalRecord,
  ProjectChatSyncInput,
  ProjectChatSyncResponse,
  RecordBotMessageItem,
  RecordBotMessagesResponse,
  RunBotScheduleResponse,
  SendBotMessageInput,
  SendBotMessageResponse,
  SteerTaskInput,
  TaskTraceResponse,
  UpdateBotDocInput,
  UpdateBotInput,
  UpdateBotScheduleInput,
  VoiceInterimUpdate,
  WorkspaceUIPatch,
  WorkspaceUISettings,
  WorkspaceUIUndoResponse,
} from "./types";

export type ClientTransportMode = "live" | "demo" | "auth_required";

export interface FluidBotsClient {
  readonly getMode: () => ClientTransportMode;
  readonly getBaseUrl: () => string | null;
  readonly getApiKey: () => string | null;
  readonly listBots: () => Promise<readonly BotProfile[]>;
  readonly createBot: (input: CreateBotInput) => Promise<BotProfile>;
  readonly updateBot: (botId: string, patch: UpdateBotInput) => Promise<BotProfile>;
  /** A one-time address that links whoever opens it; each call cancels the last one. */
  readonly createTelegramLink: (botId: string) => Promise<BotTelegramLink>;
  readonly deleteBot: (botId: string) => Promise<void>;
  readonly getStream: (
    botId: string,
    params?: { readonly limit?: number; readonly before?: number },
  ) => Promise<BotStreamResponse>;
  /** What others and the bot have said to each other; to look at, never to answer in. */
  readonly listTalks: (botId: string) => Promise<BotTalksResponse>;
  readonly getTalk: (
    botId: string,
    talkId: string,
    params?: { readonly limit?: number; readonly before?: number },
  ) => Promise<BotTalkPage>;
  readonly sendMessage: (
    botId: string,
    input: SendBotMessageInput,
    /** `onDelta` / `onInterim`: ask for the reply via SSE (words + 2s interim status updates). */
    options?: {
      readonly onDelta?: (step: number, delta: string) => void;
      readonly onInterim?: (interim: VoiceInterimUpdate) => void;
    },
  ) => Promise<SendBotMessageResponse>;
  readonly sendMessageStream: (
    botId: string,
    input: SendBotMessageInput,
    callbacks?: {
      readonly onDelta?: (step: number, delta: string) => void;
      readonly onInterim?: (interim: VoiceInterimUpdate) => void;
    },
  ) => Promise<SendBotMessageResponse>;
  readonly recordMessages: (
    botId: string,
    items: readonly RecordBotMessageItem[],
  ) => Promise<RecordBotMessagesResponse>;
  readonly listTasks: (botId: string) => Promise<readonly BotTask[]>;
  readonly createTask?: (botId: string, input: CreateBotTaskInput) => Promise<BotTask>;
  readonly handoverImport?: (
    botId: string,
    input: HandoverImportInput,
  ) => Promise<HandoverImportResponse>;
  /** Memory and schedules of the assistant of Uno 1.x; null: this service can't do it yet. */
  readonly carry?: (botId: string, body: object) => Promise<CarryAnswer | null>;
  readonly listBursts?: (botId: string) => Promise<readonly BotBurst[]>;
  readonly getBurst?: (botId: string, burstId: string) => Promise<BotBurstDetailResponse>;
  /** Live & recent project chats (Mac & cloud) automatically linked to this bot's projects. */
  readonly getProjectChats?: (
    botId: string,
    params?: {
      readonly refresh?: boolean;
      readonly project?: string;
      readonly includeDone?: boolean;
      readonly limit?: number;
    },
  ) => Promise<BotProjectChatsResponse>;
  /** Convenience flat list alias backed by `getProjectChats`. */
  readonly listProjectChats?: (botId: string) => Promise<readonly BotProjectChat[]>;
  /** Push a local computer's read-only project chats snapshot (`POST /v1/project-chats/sync`). */
  readonly syncProjectChats?: (input: ProjectChatSyncInput) => Promise<ProjectChatSyncResponse>;
  readonly getSharedBoard?: (params?: {
    readonly status?: "all";
    readonly limit?: number;
    readonly hours?: number;
    readonly include_project_chats?: boolean;
    readonly refresh_project_chats?: boolean;
    readonly bot_id?: string;
  }) => Promise<AccountSharedBoard>;
  readonly getTask: (botId: string, taskId: string) => Promise<BotTaskDetailResponse>;
  readonly getTaskTrace: (botId: string, taskId: string) => Promise<TaskTraceResponse>;
  readonly steerTask: (botId: string, taskId: string, input: SteerTaskInput) => Promise<BotTask>;
  readonly getMemory: (botId: string) => Promise<BotMemoryResponse>;
  readonly addMemoryFact: (botId: string, input: CreateMemoryFactInput) => Promise<MemoryFact>;
  readonly deleteMemoryFact: (botId: string, factId: string, scope: string) => Promise<void>;
  readonly confirmMemoryFact: (botId: string, factId: string, scope: string) => Promise<void>;
  readonly distillMemory: (botId: string) => Promise<DistillMemoryResponse>;
  readonly listSchedules: (botId: string) => Promise<readonly BotSchedule[]>;
  readonly createSchedule: (botId: string, input: CreateBotScheduleInput) => Promise<BotSchedule>;
  readonly updateSchedule: (
    botId: string,
    scheduleId: string,
    patch: UpdateBotScheduleInput,
  ) => Promise<BotSchedule>;
  readonly deleteSchedule: (botId: string, scheduleId: string) => Promise<void>;
  readonly runScheduleNow: (botId: string, scheduleId: string) => Promise<RunBotScheduleResponse>;
  /** Collaborative cloud docs (`/v1/bots/{botId}/docs`): GET, POST, PATCH, DELETE — never PUT. */
  readonly listDocs: (botId: string) => Promise<readonly BotDocSummary[]>;
  readonly createDoc: (botId: string, input: CreateBotDocInput) => Promise<BotDoc>;
  readonly getDoc: (botId: string, docId: string) => Promise<BotDoc>;
  readonly updateDoc: (botId: string, docId: string, patch: UpdateBotDocInput) => Promise<BotDoc>;
  readonly deleteDoc: (botId: string, docId: string) => Promise<void>;
  readonly getInbox: () => Promise<BotInboxResponse>;
  readonly dismissInboxItem: (itemId: string) => Promise<void>;
  readonly importHermes: (input: ImportHermesInput) => Promise<BotProfile>;
  /** The account-wide workspace UI (`/v1/workspace/ui`): GET, PATCH, POST — never PUT. */
  readonly getWorkspaceUI: () => Promise<WorkspaceUISettings>;
  readonly patchWorkspaceUI: (patch: WorkspaceUIPatch) => Promise<WorkspaceUISettings>;
  readonly undoWorkspaceUI: () => Promise<WorkspaceUIUndoResponse>;
  readonly resetWorkspaceUI: () => Promise<WorkspaceUISettings>;
  /** Account-wide onboarding apply journal (`onboarding:apply:v1`, `/v1/workspace/onboarding-journal`). */
  readonly getOnboardingJournal?: () => Promise<OnboardingJournalRecord>;
  readonly saveOnboardingJournal?: (
    journal: OnboardingApplyJournal,
    expectedVersion: number,
  ) => Promise<OnboardingJournalRecord>;
  /** Auto-indexed projects from Claude/Codex/Gemini chats & git (`/v1/knowledge/projects`). */
  readonly getKnowledgeProjects: () => Promise<KnowledgeProjectsResponse>;
  /**
   * Low-level JSON call using the active client's transport (desktop account
   * bridge, same-origin `/_bots` proxy with `X-Uno-Account: 1`, or direct key).
   */
  readonly requestEndpoint?: <T>(path: string, init?: RequestInit) => Promise<T>;
}

/**
 * Thrown when `PATCH /v1/workspace/onboarding-journal` returns HTTP 409
 * `version_conflict` because another window or tab updated the journal first.
 */
export class OnboardingJournalVersionConflictError extends Error {
  readonly status = 409;
  readonly currentVersion: number | null;
  readonly currentJournal: OnboardingApplyJournal | null;
  constructor(
    currentVersion: number | null = null,
    currentJournal: OnboardingApplyJournal | null = null,
    message = "Setup is already running in another window. Wait for it to finish or close it, then try again.",
  ) {
    super(message);
    this.name = "OnboardingJournalVersionConflictError";
    this.currentVersion = currentVersion;
    this.currentJournal = currentJournal;
  }
}

export function isOnboardingJournalVersionConflictError(
  error: unknown,
): error is OnboardingJournalVersionConflictError {
  return error instanceof OnboardingJournalVersionConflictError;
}

export function isActiveBotTask(task: Pick<BotTask, "status">): boolean {
  return task.status === "queued" || task.status === "running" || task.status === "waiting_user";
}

/** `task:<botId>:<taskId>` — the inbox id of a task outcome. */
export function inboxItemIdFor(botId: string, taskId: string): string {
  return `task:${botId}:${taskId}`;
}
