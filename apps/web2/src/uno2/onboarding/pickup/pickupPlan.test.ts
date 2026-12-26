import { describe, expect, it } from "vitest";

import type { HandoverInventoryResponse, HandoverInventoryThread } from "../handoverTypes";
import type { OnboardingScanManifestV1, OnboardingScannedProject } from "../onboardingContract";
import type { ExistingBotRef } from "../teamDesign";
import {
  aliveAs,
  MAX_NEW_BOTS,
  needsPerson,
  type PickupReading,
  planPickup,
} from "./pickupPlan";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

function thread(over: Partial<HandoverInventoryThread> = {}): HandoverInventoryThread {
  return {
    thread_id: "t1",
    title: "Fix the checkout",
    project_id: "p-shop",
    project_name: "shop",
    workspace_root: "/home/ann/work/shop",
    status: "idle",
    pending_approval_count: 0,
    pending_user_input_count: 0,
    has_actionable_plan: false,
    pending_for_you: false,
    pinned: false,
    archived: false,
    agents_closed: false,
    turn_count: 2,
    compacted: false,
    created_at: ago(30),
    updated_at: ago(2),
    last_active_at: ago(2),
    excerpt_bytes: 100,
    deep_included: true,
    ...over,
  };
}

function reading(
  threads: readonly HandoverInventoryThread[],
  over: {
    readonly id?: string;
    readonly boxId?: number;
    readonly projects?: readonly Partial<OnboardingScannedProject>[];
    readonly old?: boolean;
  } = {},
): PickupReading {
  const id = over.id ?? "cloud";
  return {
    computer: { id, environmentId: `env-${id}`, name: id, ...(over.boxId ? { boxId: over.boxId } : {}) },
    inventory: {
      schema_version: 1,
      ...(over.old ? {} : { tells_standstill: true }),
      collected_at: ago(0),
      computer: {
        environment_id: `env-${id}`,
        name: id,
        platform: "linux",
        home_dir: "/home/ann",
        ...(over.boxId ? { box_id: over.boxId, computer_id: `computer:${over.boxId}` } : {}),
      },
      projects: [],
      threads,
      assistant: { present: false },
      automations: [],
      apps: [],
      audit: {} as HandoverInventoryResponse["audit"],
    },
    ...(over.projects
      ? {
          manifest: {
            schema_version: 1,
            environment_id: id,
            environment_label: id,
            environment_kind: "cloud_vm",
            home_dir: "/home/ann",
            projects: over.projects.map((project) => ({
              slug: "shop",
              name: "shop",
              path: "/home/ann/work/shop",
              auto_sync_eligible: true,
              session_count_30d: 1,
              git_remote: null,
              stack_hints: [],
              recent_commits: [],
              readme_excerpt: null,
              ...project,
            })),
          } as unknown as OnboardingScanManifestV1,
        }
      : {}),
  };
}

const plan = (
  readings: readonly PickupReading[],
  existingBots: readonly ExistingBotRef[] = [],
) => planPickup({ readings, existingBots, now: NOW });

const shape = (result: ReturnType<typeof plan>) =>
  result.bots.map((bot) => ({
    name: bot.name,
    ...(bot.botId ? { botId: bot.botId } : {}),
    chats: bot.chats.map((chat) => chat.threadId),
  }));

describe("which chats are alive", () => {
  const alive = (over: Partial<HandoverInventoryThread>, tells = true) =>
    aliveAs(thread(over), NOW, tells);

  it("work goes on, waits for the person, or broke off in the last days", () => {
    expect(alive({ status: "running", last_active_at: ago(60) })).toEqual({ reason: "working" });
    expect(alive({ status: "waiting", pending_approval_count: 1 })).toEqual({ reason: "allow" });
    expect(alive({ status: "waiting", pending_user_input_count: 1 })).toEqual({ reason: "answer" });
    expect(alive({ status: "error", stopped: "limit" })).toEqual({ reason: "stopped" });
    // Its computer tells the bot of a failure; nobody tells of a request left without an answer.
    expect(alive({ stopped: "unanswered" })).toEqual({ reason: "stopped", dropped: true });
    expect(alive({ asks: "Which address?" })).toEqual({ reason: "asks", question: "Which address?" });
  });

  it("one that works in passes goes on between them", () => {
    const between = { reason: "working", between: true };
    expect(alive({ passes: true })).toEqual(between);
    // A schedule wakes it once a week.
    expect(alive({ passes: true, last_active_at: ago(24 * 6) })).toEqual(between);
    expect(alive({ passes: true, status: "running" })).toEqual({ reason: "working" });
    expect(alive({ passes: true, asks: "Which address?" })).toMatchObject({ reason: "asks" });
  });

  it("one that never became work is shown apart", () => {
    const fell = { status: "error", stopped: "error" } as const;
    expect(alive({ ...fell, barely: "others" })).toEqual({ reason: "stopped", barely: true });
    expect(alive({ ...fell, barely: "theirs" })).toEqual({ reason: "stopped", barely: true });
    expect(alive({ asks: "What shall I do?", barely: "theirs" })).toMatchObject({ barely: true });
    // A schedule's chat asks the person.
    expect(alive({ asks: "Send it?", barely: "others" })).not.toHaveProperty("barely");
    expect(alive({ barely: "others", pending_approval_count: 1 })).toEqual({ reason: "allow" });
  });

  it("finished and forgotten chats are left alone", () => {
    expect(alive({})).toBeNull();
    // Its first step never began, or went down with its agent.
    expect(alive({ status: "running", last_active_at: ago(200) })).toBeNull();
    expect(alive({ stopped: "error", last_active_at: ago(24 * 4) })).toBeNull();
    expect(alive({ asks: "Which address?", last_active_at: ago(24 * 4) })).toBeNull();
    expect(alive({ pending_approval_count: 1, last_active_at: ago(24 * 20) })).toBeNull();
    expect(alive({ asks: "Want me to add tests?", offer: true, last_active_at: ago(30) })).toBeNull();
    expect(alive({ asks: "Want me to add tests?", offer: true, last_active_at: ago(5) })).toEqual({
      reason: "asks",
      question: "Want me to add tests?",
    });
  });

  it("a chat somebody already looks after is not taken", () => {
    const working = { status: "running" } as const;
    expect(alive({ ...working, handler_kind: "bot", handler_id: "b1" })).toBeNull();
    expect(alive({ ...working, handler_kind: "assistant" })).toBeNull();
    expect(alive({ ...working, archived: true })).toBeNull();
    expect(alive({ ...working, agents_closed: true })).toBeNull();
    expect(alive({ ...working, project_id: "assistant-home" })).toBeNull();
  });

  it("a plan to approve stays with the person", () => {
    expect(alive({ has_actionable_plan: true, asks: "Shall I start?" })).toBe("plan");
    expect(plan([reading([thread({ has_actionable_plan: true })])]).plansWaiting).toBe(1);
  });

  it("an older computer is read from its excerpts, and never woken on a guess", () => {
    const last = (role: "user" | "assistant", text: string) => ({ last_messages: [{ role, text }] });
    expect(alive(last("assistant", "Done.\n\nWhich address do we send from?"), false)).toEqual({
      reason: "asks",
      question: "Which address do we send from?",
    });
    const limit = last("assistant", "You've hit your usage limit · resets 3pm");
    expect(alive(limit, false)).toEqual({ reason: "stopped", dropped: true });
    expect(alive({ ...limit, status: "error" }, false)).toEqual({ reason: "stopped" });
    // The person may have stopped it: an older computer doesn't say.
    expect(alive(last("user", "And the footer?"), false)).toBeNull();
  });
});

describe("which bot takes them", () => {
  const course = {
    project_id: "p-course",
    project_name: "Лендинг курса",
    workspace_root: "/home/ann/work/course",
  };

  it("one bot per project, the one that needs the person first, the main one last", () => {
    const result = plan([
      reading([
        thread({ thread_id: "run", status: "running" }),
        thread({ thread_id: "ok", pending_approval_count: 1, status: "waiting" }),
        thread({ thread_id: "form", pending_user_input_count: 1, status: "waiting", ...course }),
        thread({ thread_id: "form2", asks: "Which font?", ...course }),
        thread({ thread_id: "done" }),
      ]),
    ]);
    expect(shape(result)).toEqual([
      { name: "Лендинг курса", chats: ["form", "form2"] },
      { name: "Shop", chats: ["ok", "run"] },
      { name: "Uno", chats: [] },
    ]);
    expect(result.bots[0]!.projects).toEqual(["course"]);
    expect(result.bots.flatMap((bot) => bot.chats).filter(needsPerson)).toHaveLength(3);
    // Every new bot has a face of its own.
    expect(new Set(result.bots.map((bot) => bot.emoji)).size).toBe(3);
  });

  it("a chat of no project and one in the home folder go to the main bot", () => {
    const result = plan([
      reading([
        thread({
          thread_id: "loose",
          status: "running",
          project_id: undefined,
          project_name: undefined,
          workspace_root: undefined,
        }),
        thread({ thread_id: "home", status: "running", workspace_root: "/home/ann" }),
      ]),
    ]);
    expect(shape(result)).toEqual([{ name: "Uno", chats: ["home", "loose"] }]);
    expect(result.bots[0]!.projects).toEqual([]);
  });

  it("the same repository on two computers is one project with one bot", () => {
    const git = "git@example.com:demo/shop.git";
    const readings = [
      reading([thread({ thread_id: "a", status: "running", git_remote: git })], { boxId: 7 }),
      reading(
        [
          thread({
            thread_id: "b",
            status: "running",
            workspace_root: "/Users/ann/shop-old",
            git_remote: "https://example.com/demo/shop",
          }),
        ],
        { id: "studio" },
      ),
    ];
    const result = plan(readings);
    expect(shape(result)).toEqual([
      { name: "Shop", chats: ["a", "b"] },
      { name: "Uno", chats: [] },
    ]);
    expect(result.bots[0]!.projects).toEqual(["shop", "shop-old"]);
    // How each chat's computer calls itself: a cloud one by its number, another by its own id.
    expect(result.bots[0]!.chats.map((chat) => [chat.computerId, chat.boxId])).toEqual([
      ["computer:7", 7],
      ["env-studio", undefined],
    ]);
    // Whichever computer answers first.
    expect(plan(readings.toReversed())).toEqual(result);
  });

  it("bots the person has get the chats; there is no second one", () => {
    const uno = { id: "uno", name: "Uno", projects: ["shop", "course"] };
    const all = [
      thread({ thread_id: "shop", status: "running" }),
      thread({ thread_id: "course", status: "running", ...course }),
    ];
    // By name, whatever its projects are.
    expect(
      shape(plan([reading(all)], [uno, { id: "s", name: "SHOP", projects: [] }])),
    ).toEqual([
      { name: "SHOP", botId: "s", chats: ["shop"] },
      { name: "Лендинг курса", chats: ["course"] },
      { name: "Uno", botId: "uno", chats: [] },
    ]);
    // By project: the one with the fewest others. Access to everything is no answer to "whose is it".
    expect(
      shape(
        plan(
          [reading(all)],
          [
            uno,
            { id: "wide", name: "Backend", projects: ["shop", "api", "infra"] },
            { id: "own", name: "Sales", projects: ["shop"] },
            { id: "any", name: "Inbox", projects: ["*"] },
          ],
        ),
      ),
    ).toEqual([
      { name: "Sales", botId: "own", chats: ["shop"] },
      { name: "Лендинг курса", chats: ["course"] },
      { name: "Uno", botId: "uno", chats: [] },
    ]);
    // The only bot is called like the project: it is the main one and the project's.
    const only = plan([reading(all.slice(0, 1))], [{ id: "s", name: "Shop", projects: [] }]);
    expect(shape(only)).toEqual([{ name: "Shop", botId: "s", chats: ["shop"] }]);
    expect(only.bots[0]!.projects).toEqual(["shop"]);
  });

  it("a busy project gets its bot without a live chat, a quiet one doesn't", () => {
    const result = plan([
      reading([], {
        projects: [
          { slug: "shop", session_count_30d: 14 },
          { slug: "notes", name: "notes", path: "/home/ann/work/notes", session_count_30d: 3 },
          { slug: "old", name: "old", path: "/home/ann/work/old", session_count_30d: 0 },
        ],
      }),
    ]);
    expect(shape(result)).toEqual([
      { name: "Shop", chats: [] },
      { name: "Uno", chats: [] },
    ]);
    expect(result.projects.map((project) => project.slug)).toEqual(["shop", "notes"]);
  });

  it("older projects the computer would ask about are in the line too, once each and last", () => {
    const base = reading([thread({ status: "running" })], { projects: [{ slug: "acme-shop" }] });
    const older = (id: string, path: string) => ({ id, name: id, path, is_uno_project: true });
    const result = plan([
      {
        ...base,
        inventory: {
          ...base.inventory,
          projects: [
            older("p-shop", "/home/ann/work/shop/"),
            older("p-blog", "/home/ann/projects/blog"),
            older("p-decided", "/home/ann/projects/decided"),
          ],
        },
        undecided: ["p-shop", "p-blog", "gone"],
        inCloud: ["p-shop", "p-decided"],
      },
    ]);
    expect(result.projects).toEqual([
      expect.objectContaining({ slug: "acme-shop", path: "/home/ann/work/shop", inCloud: true }),
      {
        slug: "blog",
        title: "p-blog",
        computerId: "cloud",
        path: "/home/ann/projects/blog",
        // The scan doesn't know it: its computer asks about it by itself.
        canSync: false,
      },
    ]);
    // They make no bot of their own: nobody works there now.
    expect(result.bots.map((bot) => bot.name)).toEqual(["Shop", "Uno"]);
  });

  it("the scan's cloud name wins: the bot sees the project under the name it is synced by", () => {
    const result = plan([
      reading([thread({ status: "running", workspace_root: "/home/ann/work/Магазин" })], {
        projects: [
          {
            slug: "project-1a2b",
            name: "Магазин",
            path: "~/work/Магазин",
            auto_sync_eligible: false,
          },
        ],
      }),
    ]);
    expect(result.bots[0]).toMatchObject({ name: "Shop", projects: ["project-1a2b"] });
    expect(result.bots[0]!.chats[0]).toMatchObject({ project: "project-1a2b", projectTitle: "shop" });
  });

  it("only a folder the computer has called a project may go to the cloud; its chat goes to a bot anyway", () => {
    const at = (id: string, path: string) =>
      thread({ thread_id: id, status: "running", workspace_root: path, project_name: id });
    const chats = [
      at("documents", "/home/ann/Documents"),
      at("downloads", "/home/ann/Downloads"),
      at("refused", "/home/ann/work/refused"),
      at("shop", "/home/ann/work/shop"),
    ];
    const going = (result: ReturnType<typeof plan>) => {
      expect(result.bots.flatMap((bot) => bot.chats)).toHaveLength(4);
      return result.projects.filter((one) => one.canSync).map((one) => one.title);
    };
    expect(
      going(
        plan([
          reading(chats, {
            projects: [
              { slug: "refused", path: "/home/ann/work/refused", auto_sync_eligible: false },
              { slug: "shop", path: "/home/ann/work/shop" },
            ],
          }),
        ]),
      ),
    ).toEqual(["shop"]);
    // The scan hasn't answered, or an older one doesn't say.
    expect(going(plan([reading(chats)]))).toEqual([]);
    const mute = { slug: "shop", path: "/home/ann/work/shop", auto_sync_eligible: undefined };
    expect(going(plan([reading(chats, { projects: [mute as never] })]))).toEqual([]);
  });

  it("two folders with one title get names a person can tell apart", () => {
    const names = plan([
      reading([
        thread({ thread_id: "a", status: "running", project_name: "Site", workspace_root: "/w/site-a" }),
        thread({ thread_id: "b", status: "running", project_name: "Site", workspace_root: "/w/site-b" }),
      ]),
    ]).bots.map((bot) => bot.name);
    expect(names).toEqual(["Site", "Site B", "Uno"]);
  });

  it("a crowd of projects: the freshest get bots, the rest goes to the main one", () => {
    const many = Array.from({ length: 34 }, (_, i) =>
      thread({
        thread_id: `t${i}`,
        status: "running",
        project_name: `p${i % 12}`,
        workspace_root: `/w/p${i % 12}`,
        last_active_at: ago(i),
      }),
    );
    const result = plan([reading(many)]);
    expect(result.bots).toHaveLength(MAX_NEW_BOTS + 1);
    expect(result.bots.flatMap((bot) => bot.chats)).toHaveLength(34);
    const main = result.bots.at(-1)!;
    expect(main).toMatchObject({ isMain: true, projects: expect.arrayContaining(["p11"]) });
    expect(main.chats.length).toBeGreaterThan(0);
  });

  it("chats that never became work make no bot: the main one has them, last and unticked", () => {
    const fell = { status: "error", stopped: "error", barely: "others" } as const;
    const result = plan([
      reading([
        thread({ thread_id: "try", ...fell, project_name: "old", workspace_root: "/w/old" }),
        thread({ thread_id: "work", status: "running", project_name: "shop" }),
      ]),
    ]);
    expect(shape(result)).toEqual([
      { name: "Shop", chats: ["work"] },
      { name: "Uno", chats: ["try"] },
    ]);
  });

  it("nothing found: the main bot alone", () => {
    expect(shape(plan([]))).toEqual([{ name: "Uno", chats: [] }]);
    expect(shape(plan([], [{ id: "u", name: "Uno", projects: [] }]))).toEqual([
      { name: "Uno", botId: "u", chats: [] },
    ]);
  });
});
