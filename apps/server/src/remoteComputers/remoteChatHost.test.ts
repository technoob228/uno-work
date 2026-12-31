import {
  type OrchestrationCommand,
  type OrchestrationCommandOrigin,
  type OrchestrationProject,
  type OrchestrationProjectShell,
  type OrchestrationThread,
  type OrchestrationThreadShell,
  type ProjectId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import {
  defaultProjectFor,
  lastUsedModel,
  makeRemoteChatHost,
  REMOTE_CHAT_LAST_MESSAGE_CHARS,
  type RemoteChatHostDeps,
} from "./remoteChatHost.ts";
import type { IncomingRemoteChat } from "./remoteChatStore.ts";

const T0 = "2026-10-28T10:00:00.000Z";
const SITE = "project-site" as ProjectId;
const UNO = "assistant-uno" as ProjectId;

const project = (id: ProjectId, overrides: Partial<OrchestrationProjectShell> = {}) =>
  ({
    id,
    title: id,
    workspaceRoot: `/home/uno/projects/${id}`,
    defaultModelSelection: null,
    scripts: [],
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  }) as OrchestrationProjectShell;

const thread = (id: string, overrides: Partial<OrchestrationThreadShell> = {}) =>
  ({
    id: id as ThreadId,
    projectId: SITE,
    title: id,
    modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
    session: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...overrides,
  }) as OrchestrationThreadShell;

function host(options: {
  readonly projects?: ReadonlyArray<OrchestrationProjectShell>;
  readonly threads?: ReadonlyArray<OrchestrationThreadShell>;
  readonly ledger?: ReadonlyMap<string, string>;
  /** The chat's last answer; the short default otherwise. */
  readonly answer?: string;
  readonly providers?: ReadonlyArray<ServerProvider>;
  /** The chat's messages; one answer otherwise. */
  readonly messages?: () => ReadonlyArray<Record<string, unknown>>;
  readonly outcomeOf?: RemoteChatHostDeps["outcomeOf"];
  readonly newChatRuntimeMode?: RemoteChatHostDeps["newChatRuntimeMode"];
}) {
  const projects = options.projects ?? [project(SITE), project(UNO)];
  const threads = new Map((options.threads ?? []).map((entry) => [entry.id as string, entry]));
  const incoming: IncomingRemoteChat[] = [];
  const dispatched: Array<{ command: OrchestrationCommand; origin?: OrchestrationCommandOrigin }> =
    [];
  const remoteHost = makeRemoteChatHost({
    engine: {
      dispatch: (command, dispatchOptions) =>
        Effect.sync(() => {
          dispatched.push({
            command,
            ...(dispatchOptions?.origin ? { origin: dispatchOptions.origin } : {}),
          });
          if (command.type === "thread.create") {
            threads.set(
              command.threadId,
              thread(command.threadId, {
                projectId: command.projectId,
                title: command.title,
                runtimeMode: command.runtimeMode,
              }),
            );
          }
          return { sequence: dispatched.length };
        }),
    },
    projections: {
      getShellSnapshot: () =>
        Effect.succeed({
          snapshotSequence: 1,
          projects: [...projects],
          threads: [...threads.values()],
          updatedAt: T0,
        }),
      getThreadShellById: (id) => Effect.succeed(Option.fromNullishOr(threads.get(id))),
      getThreadDetailById: (id) =>
        Effect.succeed(
          threads.has(id)
            ? Option.some({
                ...threads.get(id),
                messages: options.messages?.() ?? [
                  { role: "assistant", text: options.answer ?? "Fixed it, tests pass." },
                ],
              } as unknown as OrchestrationThread)
            : Option.none(),
        ),
      getProjectShellById: (id) =>
        Effect.succeed(Option.fromNullishOr(projects.find((entry) => entry.id === id))),
      getActiveProjectByWorkspaceRoot: (root) =>
        Effect.succeed(
          Option.fromNullishOr(
            projects.find((entry) => entry.workspaceRoot === root) as
              | OrchestrationProject
              | undefined,
          ),
        ),
      getFirstActiveThreadIdByProjectId: () => Effect.succeed(Option.none()),
    },
    getProviders: Effect.succeed(options.providers ?? []),
    incoming: {
      record: (entry) =>
        Effect.sync(() => {
          const at = incoming.findIndex((known) => known.threadId === entry.threadId);
          if (at === -1) incoming.push(entry);
          else incoming[at] = entry;
        }),
      list: Effect.sync(() => [...incoming]),
    },
    ...(options.outcomeOf ? { outcomeOf: options.outcomeOf } : {}),
    ...(options.newChatRuntimeMode ? { newChatRuntimeMode: options.newChatRuntimeMode } : {}),
    startedChats: Effect.succeed(options.ledger ?? new Map()),
    assistantName: (projectId, title) => Effect.succeed(projectId === UNO ? "Uno" : title),
    home: "/home/uno",
    nowMs: () => Date.parse(T0),
  });
  return { remoteHost, dispatched, incoming, threads };
}

const startedBy = {
  assistantName: "Ada",
  assistantProjectId: "assistant-ada",
  fromComputerName: "MacBook",
  fromBoxId: null,
  fromThreadId: "thread-ada",
};

describe("remote chat host", () => {
  it("takes the person's access for new chats in a project with no chats, capped by the asker", async () => {
    // 28.12: a full-access chat's helper asked for every command there.
    const modeFor = async (
      setting: "full-access" | "approval-required" | null,
      asked: "full-access" | "auto-accept-edits",
    ) => {
      const { remoteHost, dispatched } = host({
        threads: [thread("elsewhere", { projectId: "other" as ProjectId })],
        newChatRuntimeMode: () => Effect.succeed(setting),
      });
      await Effect.runPromise(
        remoteHost.create({
          text: "Run the checks",
          cwd: "~/projects/project-site",
          runtimeMode: asked,
          startedBy,
        }),
      );
      const created = dispatched[0]!.command;
      return created.type === "thread.create" ? created.runtimeMode : null;
    };
    expect(await modeFor("full-access", "full-access")).toBe("full-access");
    expect(await modeFor("full-access", "auto-accept-edits")).toBe("auto-accept-edits");
    expect(await modeFor("approval-required", "full-access")).toBe("approval-required");
    expect(await modeFor(null, "full-access")).toBe("approval-required");
  });

  it("starts the chat in the folder's project, never wider than asked, records who", async () => {
    const { remoteHost, dispatched, incoming } = host({
      threads: [thread("earlier", { updatedAt: "2026-10-27T10:00:00.000Z" })],
    });
    const reply = await Effect.runPromise(
      remoteHost.create({
        text: "Fix the build",
        cwd: "~/projects/project-site",
        runtimeMode: "approval-required",
        startedBy,
      }),
    );
    expect(reply.status).toBe(200);
    const created = dispatched[0]!.command;
    expect(created.type).toBe("thread.create");
    if (created.type === "thread.create") {
      expect(created.projectId).toBe(SITE);
      expect(created.runtimeMode).toBe("approval-required");
      // No default AI on the project: what its newest chat ran on.
      expect(created.modelSelection.instanceId).toBe("claudeAgent");
    }
    expect(dispatched[1]!.command.type).toBe("thread.turn.start");
    expect(dispatched[0]!.origin).toMatchObject({ kind: "system", component: "remote-chat" });
    expect(incoming).toEqual([
      expect.objectContaining({ assistantName: "Ada", fromComputerName: "MacBook" }),
    ]);
  });

  it("records the assistant's app levels so this computer limits its chat", async () => {
    const { remoteHost, incoming } = host({ threads: [thread("earlier")] });
    const apps = { restricted: true, permissions: { gmail: "read" as const } };
    await Effect.runPromise(
      remoteHost.create({
        text: "Fix",
        cwd: "~/projects/project-site",
        startedBy: { ...startedBy, apps, preset: "helper" },
      }),
    );
    expect(incoming[0]).toMatchObject({ apps, preset: "helper" });
  });

  it("an assistant's own folder and a missing folder are refused", async () => {
    const { remoteHost } = host({});
    const own = await Effect.runPromise(
      remoteHost.create({ text: "hi", projectId: UNO, startedBy }),
    );
    expect(own.status).toBe(403);
    // A folder that isn't here and no AI to open the home folder with: said plainly.
    const missing = await Effect.runPromise(
      remoteHost.create({ text: "hi", cwd: "~/nowhere", startedBy }),
    );
    expect(missing.status).toBe(409);
    expect(JSON.stringify(missing.body)).toContain("No AI is ready");
  });

  it("a folder that isn't here, or no projects at all: the chat starts in the home folder", async () => {
    const home = project("home-folder" as never, {
      workspaceRoot: "/home/uno",
      title: "Home folder",
      defaultModelSelection: { instanceId: "uno", model: "smart" } as never,
    });
    const { remoteHost, dispatched } = host({ projects: [home] });
    const reply = await Effect.runPromise(
      remoteHost.create({ text: "uname -a", cwd: "~/projects/coffee-site", startedBy }),
    );
    expect(reply.status).toBe(200);
    expect((reply.body as { projectId: string }).projectId).toBe("home-folder");
    const fresh = await Effect.runPromise(remoteHost.create({ text: "uname -a", startedBy }));
    expect(fresh.status).toBe(200);
    expect(dispatched.some(({ command }) => command.type === "project.create")).toBe(false);
  });

  it("status only for chats that came from another computer", async () => {
    const { remoteHost, threads } = host({ threads: [thread("local")] });
    expect((await Effect.runPromise(remoteHost.status("local"))).status).toBe(404);
    const created = await Effect.runPromise(
      remoteHost.create({ text: "Fix", runtimeMode: "full-access", startedBy }),
    );
    const threadId = (created.body as { threadId: string }).threadId;
    threads.set(
      threadId,
      thread(threadId, {
        latestTurn: {
          turnId: "turn-1",
          state: "completed",
          requestedAt: T0,
          startedAt: T0,
          completedAt: T0,
          assistantMessageId: null,
        } as never,
      }),
    );
    const status = await Effect.runPromise(remoteHost.status(threadId));
    expect(status.body).toMatchObject({ state: "done", lastMessage: "Fixed it, tests pass." });
  });

  it("a long answer travels with its conclusion: the asking computer reads nothing else", async () => {
    // 10.11, bright-falcon #1086: 600 characters from the start ended at
    // "Checked:", and the assistant that asked never saw "Your call".
    const answer = [
      "**Done:** the server is found.",
      `**Checked:** ${"the panel's code, the database and the logs. ".repeat(200)}`,
      "**Your call:** someone with the provider's account has to add the key. [Report](https://r-1.uno4.me/x)",
    ].join("\n\n");
    const { remoteHost, threads } = host({ threads: [thread("local")], answer });
    const created = await Effect.runPromise(
      remoteHost.create({ text: "Look into the ticket", runtimeMode: "full-access", startedBy }),
    );
    expect(created).toMatchObject({ status: 200 });
    const threadId = (created.body as { threadId: string }).threadId;
    threads.set(
      threadId,
      thread(threadId, {
        latestTurn: {
          turnId: "turn-1",
          state: "completed",
          requestedAt: T0,
          startedAt: T0,
          completedAt: T0,
          assistantMessageId: null,
        } as never,
      }),
    );
    const status = await Effect.runPromise(remoteHost.status(threadId));
    const lastMessage = (status.body as { lastMessage: string }).lastMessage;
    expect(answer.length).toBeGreaterThan(REMOTE_CHAT_LAST_MESSAGE_CHARS);
    expect(lastMessage.length).toBeLessThanOrEqual(REMOTE_CHAT_LAST_MESSAGE_CHARS);
    expect(lastMessage.startsWith("**Done:** the server is found.")).toBe(true);
    expect(lastMessage).toContain("**Your call:** someone with the provider's account");
    expect(lastMessage.endsWith("[Report](https://r-1.uno4.me/x)")).toBe(true);
  });

  it("started-by lists this computer's assistants' chats and other computers'", async () => {
    const { remoteHost } = host({
      threads: [
        thread("uno-main", { projectId: UNO, assistantRole: "chat" } as never),
        thread("spawned", { spawnedByThreadId: "uno-main" as ThreadId }),
        thread("person"),
      ],
    });
    await Effect.runPromise(remoteHost.create({ text: "Fix", startedBy }));
    const reply = await Effect.runPromise(remoteHost.startedBy());
    const items = (reply.body as { items: Array<Record<string, unknown>> }).items;
    expect(items.find((item) => item["threadId"] === "spawned")).toMatchObject({
      assistantName: "Uno",
      local: true,
    });
    expect(items.find((item) => item["local"] === false)).toMatchObject({
      assistantName: "Ada",
      fromComputerName: "MacBook",
    });
    expect(items.some((item) => item["threadId"] === "person")).toBe(false);
    expect(items.some((item) => item["threadId"] === "uno-main")).toBe(false);
  });
});

describe("a chat started from another computer goes on", () => {
  const person = { id: "m-person", role: "user", text: "And the footer", createdAt: "later" };
  const start = async (options: Parameters<typeof host>[0]) => {
    const fixture = host({ threads: [thread("earlier")], ...options });
    const created = await Effect.runPromise(
      fixture.remoteHost.create({ text: "Fix", runtimeMode: "full-access", startedBy }),
    );
    const threadId = (created.body as { threadId: string }).threadId;
    const say = (patch: Record<string, unknown> = {}) =>
      Effect.runPromise(
        fixture.remoteHost.message(threadId, {
          text: "Now the header",
          fromThreadId: "thread-ada",
          runtimeMode: "full-access",
          ...patch,
        }),
      );
    const set = (patch: Partial<OrchestrationThreadShell>) =>
      fixture.threads.set(threadId, { ...fixture.threads.get(threadId)!, ...patch });
    const status = async () =>
      (await Effect.runPromise(fixture.remoteHost.status(threadId))).body as Record<
        string,
        unknown
      >;
    return { ...fixture, threadId, say, set, status };
  };
  const running = { session: { status: "running", updatedAt: T0 } as never };

  it("takes a message only from the chat that started it, and never wider than it runs", async () => {
    const { say, set, dispatched } = await start({});
    expect((await say({ fromThreadId: "someone" })).status).toBe(404);
    expect(dispatched).toHaveLength(2);
    expect(await say()).toMatchObject({ status: 200 });
    expect(dispatched[2]).toMatchObject({
      command: { type: "thread.turn.start", message: { text: "Now the header" } },
      origin: { kind: "system", component: "remote-chat" },
    });
    set({ runtimeMode: "full-access" });
    expect((await say({ runtimeMode: "approval-required" })).body).toMatchObject({
      error: "runtime_mode_escalation",
    });
    set({ agentsClosedAt: T0 } as never);
    expect((await say()).body).toMatchObject({ error: "agents_closed" });
    set({ agentsClosedAt: null, archivedAt: T0 } as never);
    expect((await say()).status).toBe(404);
  });

  it("mid-turn: taken while nobody else wrote there, busy once the person did", async () => {
    let messages: Array<Record<string, unknown>> = [];
    const { say, set, incoming } = await start({ messages: () => messages });
    set(running);
    messages = [{ id: incoming[0]!.messageIds![0], role: "user", text: "Fix", createdAt: "x" }];
    expect((await say()).status).toBe(200);
    messages = [...messages, person];
    expect((await say()).body).toMatchObject({ error: "target_busy" });
    set({ hasPendingApprovals: true });
    expect((await say()).body).toMatchObject({ error: "human_active" });
  });

  it("the status says whose turn it was and whether more follows", async () => {
    let messages: Array<Record<string, unknown>> = [];
    let settled: unknown = null;
    const { set, status, incoming } = await start({
      messages: () => messages,
      outcomeOf: () => Effect.succeed({ at: T0, settled: settled as never, stillWorking: false }),
    });
    expect(await status()).toMatchObject({ state: "running" });
    messages = [{ id: incoming[0]!.messageIds![0], role: "user", text: "Fix", createdAt: "x" }];
    settled = {
      verdict: {
        settled: true,
        status: "completed",
        turn: { turnId: "turn-7", completedAt: T0 },
        error: null,
      },
    };
    set({ backgroundWork: { count: 1, since: T0 } } as never);
    const own = await status();
    expect(own).toMatchObject({
      state: "done",
      turnId: "turn-7",
      turnEndedAt: T0,
      stillWorking: true,
    });
    expect(own["byPerson"]).toBeUndefined();
    expect(own["taken"]).toBe(false);
    set({ agentsClosedAt: T0 } as never);
    expect(await status()).toMatchObject({ taken: true });
    set({ agentsClosedAt: null } as never);
    messages = [...messages, person];
    expect(await status()).toMatchObject({ byPerson: true, taken: true });
    // It never started there: said at once, with the reason.
    settled = {
      verdict: { settled: true, status: "error", turn: null, error: "Sign in", notStarted: true },
    };
    expect(await status()).toMatchObject({ state: "failed", error: "Sign in", notStarted: true });
  });
});

describe("the AI a chat from another computer starts on", () => {
  const provider = (driver: string, models: ReadonlyArray<string>, patch: object = {}) =>
    ({
      instanceId: driver,
      driver,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: T0,
      models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
      slashCommands: [],
      skills: [],
      ...patch,
    }) as unknown as ServerProvider;
  const claude = provider("claudeAgent", ["claude-opus-5-5"]);
  const signedOutCodex = provider("codex", ["gpt-5-codex"], {
    auth: { status: "unauthenticated" },
  });
  const onCodex = project(SITE, {
    defaultModelSelection: { instanceId: "codex", model: "gpt-5-codex" } as never,
  });
  const startedOn = (dispatched: ReturnType<typeof host>["dispatched"]) =>
    dispatched.flatMap(({ command }) =>
      command.type === "thread.create" ? [command.modelSelection.instanceId as string] : [],
    );

  it("a harness asked for by name and signed out here: refused, nothing starts", async () => {
    const { remoteHost, dispatched } = host({ providers: [claude, signedOutCodex] });
    const reply = await Effect.runPromise(
      remoteHost.create({ text: "Fix", provider: "codex", startedBy }),
    );
    expect(reply).toMatchObject({ status: 409, body: { error: "harness_not_ready" } });
    expect(dispatched).toHaveLength(0);
  });

  it("nobody named one and the project's default is signed out: one that works takes it", async () => {
    const { remoteHost, dispatched } = host({
      projects: [onCodex],
      providers: [claude, signedOutCodex],
    });
    const reply = await Effect.runPromise(
      remoteHost.create({ text: "Fix", projectId: SITE, startedBy }),
    );
    expect(reply.status).toBe(200);
    expect(startedOn(dispatched)).toEqual(["claudeAgent"]);
  });

  it("nothing works here: refused, not started to die", async () => {
    const { remoteHost, dispatched } = host({ projects: [onCodex], providers: [signedOutCodex] });
    const reply = await Effect.runPromise(
      remoteHost.create({ text: "Fix", projectId: SITE, startedBy }),
    );
    expect(reply).toMatchObject({ status: 409, body: { error: "harness_not_ready" } });
    expect(dispatched).toHaveLength(0);
  });
});

describe("defaults", () => {
  it("the project used last, never an assistant's", () => {
    expect(
      defaultProjectFor(
        [project(SITE), project(UNO), project("project-old" as ProjectId)],
        [
          thread("a", { projectId: UNO, updatedAt: "2026-10-28T12:00:00.000Z" }),
          thread("b", { projectId: SITE, updatedAt: "2026-10-28T11:00:00.000Z" }),
        ],
      ),
    ).toBe(SITE);
  });
  it("last used model: the project's newest chat, else any", () => {
    expect(lastUsedModel([], SITE)).toBeNull();
    expect(
      lastUsedModel([thread("x", { projectId: "other" as ProjectId })], SITE)?.instanceId,
    ).toBe("claudeAgent");
  });
});
