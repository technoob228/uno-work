import { Effect, Schema } from "effect";

import { EnvironmentId, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ExecutionEnvironmentPlatformOs = Schema.Literals([
  "darwin",
  "linux",
  "windows",
  "unknown",
]);
export type ExecutionEnvironmentPlatformOs = typeof ExecutionEnvironmentPlatformOs.Type;

export const ExecutionEnvironmentPlatformArch = Schema.Literals(["arm64", "x64", "other"]);
export type ExecutionEnvironmentPlatformArch = typeof ExecutionEnvironmentPlatformArch.Type;

export const ExecutionEnvironmentPlatform = Schema.Struct({
  os: ExecutionEnvironmentPlatformOs,
  arch: ExecutionEnvironmentPlatformArch,
});
export type ExecutionEnvironmentPlatform = typeof ExecutionEnvironmentPlatform.Type;

export const ExecutionEnvironmentCapabilities = Schema.Struct({
  repositoryIdentity: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Server understands thread.snooze / thread.unsnooze. Absent on pre-snooze
      servers, so clients treat missing as unsupported and hide the Snooze
      actions. Same key as upstream T3 Code. */
  threadSnooze: Schema.optionalKey(Schema.Boolean),
  /** Server understands thread.settle / thread.unsettle and projects
      settledOverride. Same key as upstream T3 Code. */
  threadSettlement: Schema.optionalKey(Schema.Boolean),
  /** Server tracks agent-spawned threads (spawnedByThreadId, controller,
      thread.control.set). Clients hide the control badge/handoff when absent. */
  agentThreads: Schema.optionalKey(Schema.Boolean),
  /** Server understands thread.meta.update `agentsClosedAt` ("Don't let
      agents write here", 0.0.115) and no longer locks agents out of a chat
      the person wrote in. Clients hide the switch when absent. */
  agentsCloseChat: Schema.optionalKey(Schema.Boolean),
  /** Server lets the person hand any chat of theirs to its agent
      (thread.control.set on a chat nobody spawned, Misha 14.11) and keeps
      `spawnKind` (subagent / thread). Absent: only spawned chats can be joined. */
  chatHandoff: Schema.optionalKey(Schema.Boolean),
  /** Server understands thread.handler.set ("Hand to…" another chat or an
      assistant, T63, 0.0.195): projects `handler`, sends the handler a brief,
      this chat's Ready and questions, and lets the handler write into a chat
      kept closed to other agents. Absent: clients keep Hand to agent / Join. */
  chatHandTo: Schema.optionalKey(Schema.Boolean),
  /** "Hand to…" across computers (T63-C, 0.0.196): a handler on another
      computer of the account (`handler.computer`) — letters go there through
      the console's pairing, its messages are fetched from there; and this
      daemon takes chats of other computers (`/api/manager/handed-chats`).
      Absent: only chats of the same computer. */
  chatHandToRemote: Schema.optionalKey(Schema.Boolean),
  /** The onboarding inventory says which chat started which, on any computer, and what a chat
      left running (`tells_tree`). Absent: the app offers only chats that work themselves. */
  chatTree: Schema.optionalKey(Schema.Boolean),
  /** Server projects who a chat answers to (28.10): `startedBy`,
      `latestPersonMessageAt` and the agents' person calls
      (`thread.person.call` / `.release`, bridge `/call-person`,
      `/person-not-needed`). Absent: clients tell agent chats only by
      `spawnedByThreadId` / `assistantRole` and no agent can call the person. */
  threadOwner: Schema.optionalKey(Schema.Boolean),
  /** Server speaks the "Continue on <machine>" protocol that sends files
      through the client (thread.continue.snapshot / land) instead of pushing
      them to origin. Clients refuse to continue to or from a machine without
      it and ask to update that machine. */
  threadContinueDirect: Schema.optionalKey(Schema.Boolean),
  /** Takes a chat's HTML pages in `thread.continue.land`. */
  threadContinuePages: Schema.optionalKey(Schema.Boolean),
  /** Server marks THE assistant chat (thread.assistantRole = "chat") and the
      chats the assistant starts ("spawned"). Absent on older servers: clients
      fall back to the newest chat of the default assistant project. */
  assistantChat: Schema.optionalKey(Schema.Boolean),
  /** The assistant chat runs on Hermes with a chosen LLM provider (0.0.84):
      `/api/manager/assistant/llm*` and `/api/ai-providers*` exist. Absent:
      clients keep the generic harness picker for that chat. */
  assistantLlm: Schema.optionalKey(Schema.Boolean),
  /** The assistant has conversations (0.0.85): `POST
      /api/manager/assistant/conversations`, every chat in its workspace runs
      on its engine, Telegram linking by code
      (`/api/manager/assistant/telegram/pair`) and a test message
      (`/api/manager/assistant/telegram/test`). Absent: clients show the one
      pinned chat and the manual chat-id Telegram setup. */
  assistantConversations: Schema.optionalKey(Schema.Boolean),
  /** An assistant on this computer can be held to its projects by a sandbox
      (Linux bubblewrap, feat/assistant-sandbox): it then sees only the
      projects it was given. False / absent: an assistant here sees every
      file of the computer; "only selected projects" needs its own computer. */
  assistantSandbox: Schema.optionalKey(Schema.Boolean),
  /** An assistant moves between computers (10.11): `/api/manager/assistant/move/*`
      export / import / activate / discard / release / unrelease. Absent: the
      app doesn't offer "Move" to or from this computer. */
  assistantMove: Schema.optionalKey(Schema.Boolean),
  /** Server answers `uno.computer.planLimits` (Home's "AI plan limits",
      0.0.157). Absent: clients don't offer the widget for this computer. */
  planLimits: Schema.optionalKey(Schema.Boolean),
  /** A chat stopped at the plan's limit goes on by itself after the reset:
      `resumeAfterPlanLimit` in server settings, `uno.computer.planResumeCancel`. */
  planResume: Schema.optionalKey(Schema.Boolean),
  /** Second Claude / ChatGPT accounts: `multipleAccounts` in server settings,
      `uno.computer.providerAccountAdd|Remove`, sign-in by instance. */
  providerAccounts: Schema.optionalKey(Schema.Boolean),
  /** "Ask me first" (`askBefore` in server settings) is honoured here. Absent:
      this computer still asks on its own; clients hide the switches. */
  askBefore: Schema.optionalKey(Schema.Boolean),
  /** The daemon cleans chat copies (worktrees) itself: `storageCleanup` in
      server settings, `uno.computer.worktreeCleanup*` RPCs, and the copy of a
      deleted chat is removed on the server (0.0.157). Absent: clients hide
      the cleanup settings and keep asking "Delete the worktree too?". */
  worktreeCleanup: Schema.optionalKey(Schema.Boolean),
  /** Upstream T3 capabilities the v2 phone adapter (compat/v2) serves:
      pin / unpin, server-side read state (thread.visit, thread.mark-unread),
      and the thread Stop button. Our own web ignores them. */
  threadPinning: Schema.optionalKey(Schema.Boolean),
  threadVisitedTracking: Schema.optionalKey(Schema.Boolean),
  threadStop: Schema.optionalKey(Schema.Boolean),
});
export type ExecutionEnvironmentCapabilities = typeof ExecutionEnvironmentCapabilities.Type;

/**
 * What kind of machine a daemon runs on, as the daemon itself reports it.
 *
 * `uno_box` is a managed Uno box, `computer` is a person's own laptop or
 * desktop (the Uno Work desktop app, or a macOS/Windows host), `server` is
 * anything else reachable over the network. Labels, icons and grouping in the
 * UI come from this, never from whether the daemon happens to be the one that
 * served the page.
 */
export const MachineKind = Schema.Literals(["uno_box", "computer", "server"]);
export type MachineKind = typeof MachineKind.Type;

export const ExecutionEnvironmentDescriptor = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  platform: ExecutionEnvironmentPlatform,
  serverVersion: TrimmedNonEmptyString,
  /** Upstream T3 negotiation: clients that speak orchestration protocol 2
      (the store phone app) refuse a server without it. Our own web ignores it;
      it opts into v2 per socket with ?orchestrationProtocol=2 (compat/v2). */
  orchestrationProtocolVersion: Schema.optionalKey(Schema.Int),
  capabilities: ExecutionEnvironmentCapabilities,
  /** Optional so daemons older than this field keep working. */
  machineKind: Schema.optionalKey(MachineKind),
  /** The box id in the Uno control plane when `machineKind` is `uno_box` and known. */
  unoBoxId: Schema.optionalKey(Schema.Number),
  /**
   * The update channel the daemon is on when it is not the release one —
   * "stage" on Misha's stage computer (0.0.139). Absent: the release.
   */
  channel: Schema.optionalKey(TrimmedNonEmptyString),
  /**
   * Thin Compute Hand protocol identifier (Uno Work 2.0, e.g. "hand_protocol_v1").
   * When present and compatible, the web/desktop client decouples its UI version
   * from the daemon version on this computer and warns only on real protocol
   * incompatibility.
   */
  handProtocol: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ExecutionEnvironmentDescriptor = typeof ExecutionEnvironmentDescriptor.Type;

export const EnvironmentConnectionState = Schema.Literals([
  "connecting",
  "connected",
  "reconnecting",
  "disconnected",
  "error",
]);
export type EnvironmentConnectionState = typeof EnvironmentConnectionState.Type;

export const RepositoryIdentityLocator = Schema.Struct({
  source: Schema.Literal("git-remote"),
  remoteName: TrimmedNonEmptyString,
  remoteUrl: TrimmedNonEmptyString,
});
export type RepositoryIdentityLocator = typeof RepositoryIdentityLocator.Type;

export const RepositoryIdentity = Schema.Struct({
  canonicalKey: TrimmedNonEmptyString,
  locator: RepositoryIdentityLocator,
  rootPath: Schema.optionalKey(TrimmedNonEmptyString),
  displayName: Schema.optionalKey(TrimmedNonEmptyString),
  provider: Schema.optionalKey(TrimmedNonEmptyString),
  owner: Schema.optionalKey(TrimmedNonEmptyString),
  name: Schema.optionalKey(TrimmedNonEmptyString),
});
export type RepositoryIdentity = typeof RepositoryIdentity.Type;

export const ScopedProjectRef = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
});
export type ScopedProjectRef = typeof ScopedProjectRef.Type;

export const ScopedThreadRef = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type ScopedThreadRef = typeof ScopedThreadRef.Type;

export const ScopedThreadSessionRef = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type ScopedThreadSessionRef = typeof ScopedThreadSessionRef.Type;
