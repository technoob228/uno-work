import type {
  OrchestrationCommand,
  OrchestrationProjectShell,
  OrchestrationThreadShell,
  ProjectId,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import { newChatRuntimeMode } from "../orchestration/projectThreadModes.ts";
import { type AgentThreadsDeps, makeAgentThreadsHandlers } from "./service.ts";

const OWN = "project-own" as ProjectId;
const OTHER = "project-other" as ProjectId;
const CALLER = "thread-caller" as ThreadId;
const ASKS = "thread-asks" as ThreadId;
const T0 = "2026-12-28T10:00:00.000Z";

const project = (id: ProjectId) =>
  ({
    id,
    title: id,
    workspaceRoot: `/p/${id}`,
    defaultModelSelection: { instanceId: "codex", model: "gpt-5.4" },
    scripts: [],
    createdAt: T0,
    updatedAt: T0,
  }) as unknown as OrchestrationProjectShell;

const thread = (id: ThreadId, projectId: ProjectId, runtimeMode: RuntimeMode) =>
  ({
    id,
    projectId,
    title: id,
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode,
    interactionMode: "default",
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
    session: null,
  }) as unknown as OrchestrationThreadShell;

/** The mode of a chat the caller starts in another project, whose first chat asks for everything. */
async function startedMode(caller: RuntimeMode, setting: RuntimeMode | null) {
  const threads = [thread(CALLER, OWN, caller), thread(ASKS, OTHER, "approval-required")];
  const dispatched: OrchestrationCommand[] = [];
  const handlers = makeAgentThreadsHandlers({
    engine: {
      dispatch: (command: OrchestrationCommand) =>
        Effect.sync(() => {
          dispatched.push(command);
          return { sequence: dispatched.length };
        }),
    },
    projections: {
      getThreadShellById: (id: ThreadId) =>
        Effect.succeed(Option.fromNullishOr(threads.find((entry) => entry.id === id))),
      getProjectShellById: (id: ProjectId) => Effect.succeed(Option.some(project(id))),
      getShellSnapshot: () =>
        Effect.succeed({
          snapshotSequence: 1,
          projects: [project(OWN), project(OTHER)],
          threads,
          updatedAt: T0,
        }),
      getFirstActiveThreadIdByProjectId: () => Effect.succeed(Option.some(ASKS)),
    },
    getAgentThreadsScope: Effect.succeed("any-project" as const),
    getProviders: Effect.succeed([]),
    newChatRuntimeMode: () => Effect.succeed(setting),
  } as unknown as AgentThreadsDeps);
  await Effect.runPromise(
    handlers.createThread(
      { context: { threadId: CALLER, cwd: "/p/project-own" }, kind: "thread" },
      { text: "Run the checks", projectId: OTHER },
    ),
  );
  const created = dispatched[0];
  return created?.type === "thread.create" ? created.runtimeMode : null;
}

describe("access of a chat an agent starts in another project", () => {
  it("is the person's setting for new chats, never wider than the chat that asked", async () => {
    expect(await startedMode("full-access", "full-access")).toBe("full-access");
    expect(await startedMode("auto-accept-edits", "full-access")).toBe("auto-accept-edits");
    expect(await startedMode("full-access", "approval-required")).toBe("approval-required");
  });

  it("stays narrow when the settings can't be read", async () => {
    expect(await startedMode("full-access", null)).toBe("approval-required");
  });

  it("reads the project's own setting before the computer's", async () => {
    const settings = Effect.succeed({
      defaultRuntimeMode: "full-access" as const,
      projectSettingsOverrides: { [OTHER]: { defaultRuntimeMode: "approval-required" as const } },
    });
    expect(await Effect.runPromise(newChatRuntimeMode(settings, OTHER))).toBe("approval-required");
    expect(await Effect.runPromise(newChatRuntimeMode(settings, OWN))).toBe("full-access");
    expect(await Effect.runPromise(newChatRuntimeMode(Effect.fail("unreadable"), OWN))).toBeNull();
  });
});
