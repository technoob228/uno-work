/**
 * Who the assistant answers in Telegram groups (10.11), through the real
 * Telegram connector against a fake Bot API (global `fetch` stub — nothing
 * leaves the test):
 *
 * - in a group only the owner is heard until the owner picks people or lets
 *   everyone in — per group; whoever wrote is remembered so they can be
 *   picked by name;
 * - a person let in talks in a chat apart from the owner's, approval-only,
 *   marked as holding a stranger's text, with a line saying who writes;
 * - a group the owner called the bot in is offered as waiting and the bot
 *   says where to add it; a stranger's group is never remembered;
 * - Uno's older shared bot takes no groups; Uno's assistant bot takes them
 *   when the console has them on (T57): its bound groups wait to be added,
 *   and the owner's choice is pushed to the console (`unoSetGroupAccess`).
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { ASSISTANT_PROJECT_ID, type OrchestrationCommand } from "@t3tools/contracts";
import { Effect, Layer, Option, Stream } from "effect";

import { OutsideThreads } from "../automations/outsideThreads.ts";
import { ServerConfig } from "../config.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ManagerConnectorBindingRepositoryLive } from "../persistence/Layers/ManagerConnectorBindings.ts";
import { ManagerConnectorRepositoryLive } from "../persistence/Layers/ManagerConnectors.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { ManagerConnectorRepository } from "../persistence/Services/ManagerConnectors.ts";
import { ProjectionPendingApprovalRepository } from "../persistence/Services/ProjectionPendingApprovals.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ManagerTelegramService, ManagerTelegramServiceLive } from "./Layers/TelegramConnector.ts";

const OWN = "123456:own-bot-token-for-tests-only";
const TGA = "tga_" + "c".repeat(64);
const OWNER = 777;
const ANNA = 7;
const DIMA = 8;
const FAMILY = -100500;
const BOOK_CLUB = -100900;
const projectId = ASSISTANT_PROJECT_ID;

let queued: Array<unknown> = [];
let sent: Array<{ readonly chatId: string; readonly text: string }> = [];
/** The console's `unoGroupsInfo` result; null: an older console (404). */
let groupsInfo: unknown = null;
let accessPushes: Array<Record<string, unknown>> = [];
const marked: Array<string> = [];
const dispatched: Array<OrchestrationCommand> = [];

const json = (body: unknown, status = 200) => Response.json(body, { status });

beforeEach(() => {
  queued = [];
  sent = [];
  groupsInfo = null;
  accessPushes = [];
  marked.length = 0;
  dispatched.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url).pathname;
      if (path.endsWith("/getMe")) return json({ ok: true, result: { username: "my_bot" } });
      if (path.endsWith("/getUpdates")) {
        if (queued.length > 0) return json({ ok: true, result: [queued.shift()] });
        await new Promise((resolve) => setTimeout(resolve, 100));
        return json({ ok: true, result: [] });
      }
      if (path.endsWith("/sendMessage")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          chat_id?: unknown;
          text?: unknown;
        };
        sent.push({ chatId: String(body.chat_id), text: String(body.text ?? "") });
        return json({ ok: true, result: { message_id: 1 } });
      }
      if (path.endsWith("/sendChatAction")) return json({ ok: true, result: true });
      if (path.endsWith("/unoGroupsInfo") && groupsInfo !== null) {
        return json({ ok: true, result: groupsInfo });
      }
      if (path.endsWith("/unoSetGroupAccess") && groupsInfo !== null) {
        const push = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        accessPushes.push(push);
        // The console keeps what it was told.
        const info = groupsInfo as { groups?: Array<Record<string, unknown>> };
        const bound = info.groups?.find((group) => group.chat_id === push.chat_id);
        if (bound !== undefined) {
          Object.assign(bound, {
            members: push.members,
            user_ids: push.user_ids,
            hear_all: push.hear_all,
          });
        }
        return json({ ok: true, result: true });
      }
      return new Response("not found", { status: 404 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const repositories = Layer.mergeAll(
  ManagerConnectorRepositoryLive,
  ManagerConnectorBindingRepositoryLive,
).pipe(Layer.provideMerge(SqlitePersistenceMemory));

const connectorLayer = ManagerTelegramServiceLive.pipe(
  Layer.provideMerge(repositories),
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(OrchestrationEngineService)({
        readEvents: () => Stream.empty,
        streamDomainEvents: Stream.empty,
        dispatch: (command) =>
          Effect.sync(() => {
            dispatched.push(command);
            return { sequence: dispatched.length };
          }),
      }),
      Layer.mock(ProjectionSnapshotQuery)({
        getShellSnapshot: () =>
          Effect.succeed({
            snapshotSequence: 1,
            projects: [],
            threads: [],
            updatedAt: "2026-11-10T00:00:00.000Z",
          }),
        getThreadShellById: () => Effect.succeed(Option.none()),
        getThreadDetailById: () => Effect.succeed(Option.none()),
        getProjectShellById: (id) =>
          Effect.succeed(
            Option.some({
              id,
              title: "Uno",
              workspaceRoot: "/tmp/Uno",
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-11-10T00:00:00.000Z",
              updatedAt: "2026-11-10T00:00:00.000Z",
            }),
          ),
      }),
      Layer.mock(ProjectionPendingApprovalRepository)({
        listByThreadId: () => Effect.succeed([]),
      }),
      Layer.succeed(OutsideThreads, {
        has: (threadId) => Effect.succeed(marked.includes(threadId)),
        mark: () => Effect.void,
        markMembers: (threadId) => Effect.sync(() => void marked.push(threadId)),
        hasLetters: () => Effect.succeed(false),
        markLetters: () => Effect.void,
        unmark: () => Effect.void,
      }),
      ServerSettingsService.layerTest({ uno: { apiKey: "sk-uno-test" } } as never),
      ServerConfig.layerTest(process.cwd(), { prefix: "uno-tg-groups-test-" }),
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const saveRow = (botToken: string, allowedChatIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const repository = yield* ManagerConnectorRepository;
    yield* repository.upsert({
      projectId,
      kind: "telegram",
      config: {
        botToken,
        allowedChatIds: [...allowedChatIds],
        ownerUserIds: [String(OWNER)],
        enabled: true,
        defaultModelSelection: null,
      },
      updatedAt: new Date().toISOString(),
    });
  });

let nextId = 1;
const groupUpdate = (
  chat: { readonly id: number; readonly title: string },
  from: { readonly id: number; readonly first_name: string; readonly username?: string },
  text: string,
) => {
  const id = nextId++;
  return {
    update_id: id,
    message: {
      message_id: id,
      chat: { ...chat, type: "supergroup" },
      from: { ...from, is_bot: false, language_code: "en" },
      text,
    },
  };
};
const family = { id: FAMILY, title: "Family" };
const owner = { id: OWNER, first_name: "Misha" };
const anna = { id: ANNA, first_name: "Anna", username: "anna_k" };
const dima = { id: DIMA, first_name: "Dima" };

const waitUntil = (check: () => boolean, attempts = 80) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (check()) return true;
      yield* Effect.sleep("100 millis");
    }
    return check();
  });

const turns = () =>
  dispatched.flatMap((command) => (command.type === "thread.turn.start" ? [command] : []));
/** Waits until the poller has taken everything queued, then a moment more. */
const settle = Effect.gen(function* () {
  yield* waitUntil(() => queued.length === 0);
  yield* Effect.sleep("400 millis");
});

it.live("in a group only the owner is heard, until people are picked — per group", () =>
  Effect.gen(function* () {
    yield* saveRow(OWN, [String(OWNER), String(FAMILY)]);
    const telegram = yield* ManagerTelegramService;

    // Anna calls the bot: ignored, but remembered so the owner can pick her.
    queued.push(groupUpdate(family, anna, "@my_bot what's for dinner?"));
    yield* settle;
    expect(turns()).toEqual([]);
    const before = yield* telegram.groups(projectId);
    expect(before.supported).toBe(true);
    expect(before.groups).toEqual([
      {
        chatId: String(FAMILY),
        title: "Family",
        members: "owners",
        people: [
          {
            id: String(ANNA),
            name: "Anna",
            username: "anna_k",
            owner: false,
            selected: false,
            allowed: false,
          },
        ],
      },
    ]);

    // The owner picks Anna.
    const changed = yield* telegram.setGroupAccess({
      projectId,
      chatId: String(FAMILY),
      members: "selected",
      userIds: [String(ANNA)],
    });
    expect(changed.ok).toBe(true);

    queued.push(groupUpdate(family, anna, "@my_bot what's for dinner?"));
    expect(yield* waitUntil(() => turns().length === 1)).toBe(true);
    const annaTurn = turns()[0]!;
    expect(annaTurn.message.text).toContain(
      '[From Anna (@anna_k), a member of the Telegram group "Family"',
    );
    expect(annaTurn.message.text).toContain("not your owner");
    expect(annaTurn.message.text).toContain("what's for dinner?");
    // Approval-only, and its tools ask: the chat holds a stranger's text.
    expect(annaTurn.runtimeMode).toBe("approval-required");
    expect(marked).toEqual([annaTurn.threadId]);

    // Dima was not picked: still silence.
    queued.push(groupUpdate(family, dima, "@my_bot and me?"));
    yield* settle;
    expect(turns()).toHaveLength(1);

    // The owner in the same group: a chat of their own, no member line.
    queued.push(groupUpdate(family, owner, "@my_bot status?"));
    expect(yield* waitUntil(() => turns().length === 2)).toBe(true);
    const ownerTurn = turns()[1]!;
    expect(ownerTurn.threadId).not.toBe(annaTurn.threadId);
    expect(ownerTurn.message.text).not.toContain("not your owner");
    expect(marked).toEqual([annaTurn.threadId]);

    // Back to only me: Anna is ignored again, and stays picked for later.
    yield* telegram.setGroupAccess({ projectId, chatId: String(FAMILY), members: "owners" });
    queued.push(groupUpdate(family, anna, "@my_bot hello?"));
    yield* settle;
    expect(turns()).toHaveLength(2);
    const after = yield* telegram.groups(projectId);
    expect(after.groups[0]?.members).toBe("owners");
    expect(after.groups[0]?.people.find((p) => p.id === String(ANNA))).toMatchObject({
      selected: true,
      allowed: false,
    });
  }).pipe(Effect.provide(connectorLayer)),
);

it.live("a group the owner called the bot in waits to be added; a stranger's does not", () =>
  Effect.gen(function* () {
    yield* saveRow(OWN, [String(OWNER)]);
    const telegram = yield* ManagerTelegramService;
    const bookClub = { id: BOOK_CLUB, title: "Book club" };

    queued.push(groupUpdate({ id: -100901, title: "Spam" }, anna, "@my_bot hi"));
    queued.push(groupUpdate(bookClub, owner, "@my_bot hi"));
    expect(yield* waitUntil(() => sent.length === 1)).toBe(true);
    yield* settle;
    expect(turns()).toEqual([]);
    // The owner hears where to add it; the stranger's group hears nothing.
    expect(sent).toEqual([
      {
        chatId: String(BOOK_CLUB),
        text: expect.stringContaining("I don't answer in this group yet"),
      },
    ]);
    const view = yield* telegram.groups(projectId);
    expect(view.groups).toEqual([]);
    expect(view.pending).toEqual([{ chatId: String(BOOK_CLUB), title: "Book club" }]);

    // Added with everyone let in: anyone there is heard now.
    const added = yield* telegram.setGroupAccess({
      projectId,
      chatId: String(BOOK_CLUB),
      members: "anyone",
    });
    expect(added.ok && added.result.pending).toEqual([]);
    queued.push(groupUpdate(bookClub, dima, "@my_bot what do we read next?"));
    expect(yield* waitUntil(() => turns().length === 1)).toBe(true);
    expect(turns()[0]!.runtimeMode).toBe("approval-required");
  }).pipe(Effect.provide(connectorLayer)),
);

it.live("Uno's shared bot takes no groups", () =>
  Effect.gen(function* () {
    yield* saveRow(`unorelay:${TGA}`, [String(OWNER), String(FAMILY)]);
    const telegram = yield* ManagerTelegramService;
    expect((yield* telegram.groups(projectId)).supported).toBe(false);
    const outcome = yield* telegram.setGroupAccess({
      projectId,
      chatId: String(FAMILY),
      members: "anyone",
    });
    expect(outcome).toEqual({ ok: false, error: expect.stringContaining("own bot") });
  }).pipe(Effect.provide(connectorLayer)),
);

it.live("Uno's assistant bot with groups off at the console: the own bot is offered", () =>
  Effect.gen(function* () {
    groupsInfo = { enabled: false, bot_username: "uno_work_bot", groups: [] };
    yield* saveRow(`unorelay:${TGA}`, [String(OWNER), String(FAMILY)]);
    const telegram = yield* ManagerTelegramService;
    const view = yield* telegram.groups(projectId);
    expect(view).toMatchObject({ supported: false, bot: "shared", pending: [] });
    const outcome = yield* telegram.setGroupAccess({
      projectId,
      chatId: String(FAMILY),
      members: "anyone",
    });
    expect(outcome).toEqual({ ok: false, error: expect.stringContaining("own bot") });
    expect(accessPushes).toEqual([]);
  }).pipe(Effect.provide(connectorLayer)),
);

it.live(
  "Uno's assistant bot with groups on: bound groups are added at once, the choice reaches the console",
  () =>
    Effect.gen(function* () {
      groupsInfo = {
        enabled: true,
        bot_username: "uno_work_bot",
        groups: [
          {
            chat_id: String(FAMILY),
            title: "Family",
            members: "owners",
            user_ids: [],
            host: true,
            accounts: 1,
          },
          {
            chat_id: String(BOOK_CLUB),
            title: "Book club",
            members: "owners",
            user_ids: [],
            host: true,
            accounts: 2,
          },
        ],
      };
      yield* saveRow(`unorelay:${TGA}`, [String(OWNER), String(FAMILY)]);
      const telegram = yield* ManagerTelegramService;

      // The console bound both groups (the owner added the bot there); the one
      // not added here yet is added at once with "only me" (23.11), with
      // Telegram's names.
      const view = yield* telegram.groups(projectId);
      expect(view).toMatchObject({
        supported: true,
        bot: "shared",
        groups: [
          { chatId: String(FAMILY), title: "Family", members: "owners" },
          { chatId: String(BOOK_CLUB), title: "Book club", members: "owners" },
        ],
        pending: [],
      });
      // Same rule on both sides: nothing to push.
      expect(accessPushes).toEqual([]);

      // The owner picks Anna in Family: the console hears it.
      const changed = yield* telegram.setGroupAccess({
        projectId,
        chatId: String(FAMILY),
        members: "selected",
        userIds: [String(ANNA)],
      });
      expect(changed.ok).toBe(true);
      expect(accessPushes).toEqual([
        { chat_id: String(FAMILY), members: "selected", user_ids: [String(ANNA)], hear_all: false },
      ]);

      // "Hear everything" in Book club: only that group, pushed to the console.
      accessPushes = [];
      const heard = yield* telegram.setGroupAccess({
        projectId,
        chatId: String(BOOK_CLUB),
        members: "owners",
        hearAll: true,
      });
      expect(heard.ok && heard.result.groups.map((group) => group.hearAll === true)).toEqual([
        false,
        true,
      ]);
      expect(accessPushes).toEqual([
        { chat_id: String(BOOK_CLUB), members: "owners", user_ids: [], hear_all: true },
      ]);

      // What the console delivers is still checked here: Anna is heard (a chat
      // apart, approval-only), Dima — if he ever got through — is not.
      queued.push(groupUpdate(family, dima, "@my_bot and me?"));
      queued.push(groupUpdate(family, anna, "@my_bot what's for dinner?"));
      expect(yield* waitUntil(() => turns().length === 1)).toBe(true);
      yield* settle;
      expect(turns()).toHaveLength(1);
      expect(turns()[0]!.message.text).toContain("a member of the Telegram group");
      expect(turns()[0]!.runtimeMode).toBe("approval-required");
    }).pipe(Effect.provide(connectorLayer)),
);

it.live("Uno's assistant bot: the owner calling it in a new group is answered at once", () =>
  Effect.gen(function* () {
    groupsInfo = { enabled: true, bot_username: "uno_work_bot", reads_all: false, groups: [] };
    yield* saveRow(`unorelay:${TGA}`, [String(OWNER)]);
    const telegram = yield* ManagerTelegramService;
    const bookClub = { id: BOOK_CLUB, title: "Book club" };
    queued.push(groupUpdate(bookClub, owner, "@my_bot plan the next meeting"));
    expect(yield* waitUntil(() => turns().length === 1)).toBe(true);
    yield* settle;
    expect(sent.filter((entry) => entry.text.includes("I don't answer in this group yet"))).toEqual(
      [],
    );
    // Listed with "only me"; nobody else is heard there until the owner says so.
    const view = yield* telegram.groups(projectId);
    expect(view.groups).toMatchObject([{ chatId: String(BOOK_CLUB), members: "owners" }]);
    expect(view.readsAll).toBe(false);
    queued.push(groupUpdate(bookClub, dima, "@my_bot me too"));
    yield* settle;
    expect(turns()).toHaveLength(1);
  }).pipe(Effect.provide(connectorLayer)),
);
