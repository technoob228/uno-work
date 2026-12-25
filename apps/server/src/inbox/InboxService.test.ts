import { ThreadId, type OrchestrationEvent } from "@t3tools/contracts";
import { Effect, Layer, Option, PubSub, Stream } from "effect";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ServerConfig, type ServerConfigShape } from "../config.ts";
import { AssistantPushService } from "../manager/Services/AssistantPush.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { makeInboxService } from "./InboxService.ts";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "inbox-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const event = (type: string, payload: unknown): OrchestrationEvent =>
  ({ type, payload, metadata: {} }) as unknown as OrchestrationEvent;

const run = <A>(
  body: (
    service: Effect.Success<ReturnType<typeof makeInboxService>>,
    publish: (event: OrchestrationEvent) => Promise<void>,
  ) => Promise<A>,
  bot?: {
    /** A bot leads the chat and shows the person what it asks. */
    leads: boolean;
    readonly shell: Record<string, unknown>;
    /** Its bot could not be told. */
    readonly unreached: PubSub.PubSub<ThreadId>;
  },
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* PubSub.unbounded<OrchestrationEvent>();
        const service = yield* makeInboxService().pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig, { stateDir: root } as ServerConfigShape),
              Layer.mock(OrchestrationEngineService)({
                streamDomainEvents: Stream.fromPubSub(events),
              }),
              Layer.mock(ProjectionSnapshotQuery)({
                getThreadShellById: () =>
                  Effect.succeed(
                    Option.some({
                      title: "Landing page for the bakery",
                      archivedAt: null,
                      ...bot?.shell,
                    } as never),
                  ),
                getThreadDetailById: () =>
                  Effect.succeed(
                    Option.some({
                      messages: [{ role: "assistant", text: "**Done** — button added.\nMore." }],
                    } as never),
                  ),
              }),
              bot === undefined
                ? Layer.empty
                : Layer.mock(AssistantPushService)({
                    enabled: true,
                    reportsOutcomeOf: () => Effect.succeed(false),
                    botAsksFor: () => Effect.sync(() => bot.leads),
                    botUnreached: Stream.fromPubSub(bot.unreached),
                  }),
            ),
          ),
        );
        // Let the forked event listener subscribe before anything is published.
        yield* Effect.sleep("20 millis");
        const publish = (next: OrchestrationEvent) =>
          Effect.runPromise(PubSub.publish(events, next)).then(
            () => new Promise<void>((resolve) => setTimeout(resolve, 30)),
          );
        return yield* Effect.promise(() => body(service, publish));
      }),
    ),
  );

describe("InboxService", () => {
  it("turns a finished turn into an item, and keeps it across a restart", async () => {
    await run(async (service, publish) => {
      await publish(
        event("thread.session-set", {
          threadId: "t1",
          session: { status: "running", activeTurnId: "x", lastError: null },
        }),
      );
      await publish(
        event("thread.session-set", {
          threadId: "t1",
          session: { status: "ready", activeTurnId: null, lastError: null },
        }),
      );
      const snapshot = await Effect.runPromise(service.snapshot);
      expect(snapshot.unread).toBe(1);
      expect(snapshot.items[0]).toMatchObject({
        kind: "agent.done",
        title: "Landing page for the bakery",
        body: "Answer to your question: Done — button added.",
        open: { kind: "thread", threadId: "t1" },
      });
      await Effect.runPromise(
        service.post({
          kind: "app",
          source: { kind: "app", id: "office", name: "Office", icon: null },
          title: "Boris commented on report.docx",
        }),
      );
    });
    // The scope closed = the daemon stopped; the file is private and complete.
    const file = path.join(root, "inbox.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, "utf8")).items).toHaveLength(2);

    await run(async (service, publish) => {
      expect((await Effect.runPromise(service.snapshot)).items).toHaveLength(2);
      // Writing to the chat again reads its "finished" item.
      await publish(event("thread.turn-start-requested", { threadId: "t1" }));
      const snapshot = await Effect.runPromise(service.snapshot);
      expect(snapshot.unread).toBe(1);
      await Effect.runPromise(service.update({ action: "readAll" }));
      expect((await Effect.runPromise(service.snapshot)).unread).toBe(0);
    });
  });

  it("a call into a chat is a Needs-you item until the agent takes it back", async () => {
    await run(async (service, publish) => {
      await publish(event("thread.person-called", { threadId: "t1", reason: "Pick a plan" }));
      let snapshot = await Effect.runPromise(service.snapshot);
      expect(snapshot.unread).toBe(1);
      expect(snapshot.items[0]).toMatchObject({
        kind: "agent.input",
        title: "Landing page for the bakery",
        body: "Needs you: Pick a plan",
        open: { kind: "thread", threadId: "t1" },
      });
      await publish(event("thread.person-released", { threadId: "t1" }));
      snapshot = await Effect.runPromise(service.snapshot);
      expect(snapshot.unread).toBe(0);
    });
  });

  it("the answer to the person stays unread through three agent turns, until they open the chat (Misha 13.11)", async () => {
    const agent = { kind: "agent", threadId: "helper" };
    await run(async (service, publish) => {
      const turn = async (origin?: unknown) => {
        await publish({
          ...event("thread.turn-start-requested", { threadId: "t1" }),
          metadata: origin === undefined ? {} : { origin },
        } as unknown as OrchestrationEvent);
        for (const status of ["running", "ready"]) {
          await publish(
            event("thread.session-set", {
              threadId: "t1",
              session: { status, activeTurnId: status === "running" ? "x" : null, lastError: null },
            }),
          );
        }
      };
      await turn();
      await turn(agent);
      await turn(agent);
      await turn(agent);
      let snapshot = await Effect.runPromise(service.snapshot);
      expect(snapshot.unread).toBe(1);
      expect(snapshot.items).toHaveLength(1);
      const answer = snapshot.items[0]!;
      expect(answer).toMatchObject({
        kind: "agent.done",
        body: "Answer to your question: Done — button added.",
        readAt: null,
      });
      // The person opens the chat: the window reads its news.
      await Effect.runPromise(service.update({ action: "read", ids: [answer.id] }));
      snapshot = await Effect.runPromise(service.snapshot);
      expect(snapshot.unread).toBe(0);
    });
  });

  it("is quiet about a chat a bot leads, and asks itself when the bot can't be told", async () => {
    const unreached = await Effect.runPromise(PubSub.unbounded<ThreadId>());
    const bot = { leads: false, shell: { hasPendingApprovals: true }, unreached };
    const asksToRun = (requestId: string) =>
      event("thread.activity-appended", {
        threadId: "t1",
        activity: {
          id: `act-${requestId}`,
          kind: "approval.requested",
          summary: "Command approval requested",
          payload: { requestId, requestKind: "command", detail: "npm run deploy" },
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      });
    const handler = { kind: "bot", botId: "bot-1", threadId: "bot:bot-1" };
    await run(async (service, publish) => {
      const unread = async () => (await Effect.runPromise(service.snapshot)).unread;
      await publish(asksToRun("apr-1"));
      expect(await unread()).toBe(1);

      // Handed to the bot: what it asked is shown there, its item is no news any more.
      bot.leads = true;
      await publish(
        event("thread.handler-changed", { threadId: "t1", handler, previousHandler: null }),
      );
      expect(await unread()).toBe(0);
      await publish(asksToRun("apr-2"));
      await publish(event("thread.person-called", { threadId: "t1", reason: "Pick a plan" }));
      await publish(
        event("thread.session-set", {
          threadId: "t1",
          session: { status: "error", activeTurnId: null, lastError: "Broke off" },
        }),
      );
      expect(await unread()).toBe(0);

      // The bot can't be told of it: nothing that waits for the person is lost.
      bot.leads = false;
      await Effect.runPromise(PubSub.publish(unreached, ThreadId.make("t1")));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(await unread()).toBe(1);
      expect((await Effect.runPromise(service.snapshot)).items[0]).toMatchObject({
        kind: "agent.approval",
        readAt: null,
        open: { kind: "thread", threadId: "t1" },
      });

      // Read there, then given back to the person: it asks again.
      await Effect.runPromise(service.update({ action: "readAll" }));
      await publish(
        event("thread.handler-changed", {
          threadId: "t1",
          handler: null,
          previousHandler: handler,
        }),
      );
      expect(await unread()).toBe(1);
    }, bot);
  });
});
