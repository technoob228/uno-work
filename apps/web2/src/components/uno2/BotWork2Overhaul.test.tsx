import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { EnvironmentState } from "../../store";
import { createDemoFluidBotsStore } from "../../uno2/fluidBotsClient";
import {
  extractStoreProjectChats,
  mergeProjectChats,
} from "../../uno2/projectChats";
import { focusHeaderPillState, groupTasks, taskSections } from "../../uno2/taskApp.logic";
import type { BotProfile, BotProjectChat, BotTask } from "../../uno2/types";
import { collectBotDeliverables } from "../../uno2/useBotDeliverables";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { BotReviewPill } from "./BotSharedBoardPanel";
import { InWorkRow } from "./tasks/InWorkRow";
import { ProjectChatsSection } from "./tasks/ProjectChatsSection";
import { ReadyReviewCard } from "./tasks/ReadyReviewCard";
import { ResultsShelfPreview } from "./tasks/ResultsShelfPreview";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useParams: () => null,
}));

vi.mock("../sidebar/SidebarShowButton", () => ({
  SidebarShowButton: () => null,
}));

vi.mock("../ui/sidebar", () => ({
  SidebarInset: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  useOptionalSidebar: () => null,
}));

vi.mock("./WorkspaceComputerControls", () => ({ useWorkspaceEnvironmentId: () => null }));

const { FluidBotView } = await import("./FluidBotView");
const { BotTasksTab } = await import("./tasks/BotTasksTab");
const { PreviewPaneProvider } = await import("../preview/PreviewPaneContext");

const SIDE_STRIPE_RE = /border-l-[2-9]|border-s-[2-9]|border-r-[2-9]|shadow-\[inset/;

const NOW = Date.parse("2026-12-30T18:00:00Z");

const BOT_SCOUT: BotProfile = {
  id: "scout",
  name: "Scout",
  emoji: "🧭",
  role: "Ops lead",
  projects: ["uno-work", "bakery"],
  allowed_computers: ["ephemeral"],
  workspace_paths: { "uno-work": "~/projects/uno-work-app" },
  model_roles: { voice: "voice", worker: "coder", distill: "distill" },
  engine: "fluid",
  created_at: "2026-12-20T09:00:00Z",
  updated_at: "2026-12-30T18:00:00Z",
};

const BOT_UNO: BotProfile = {
  id: "uno",
  name: "Uno",
  emoji: "🟣",
  role: "Ops lead",
  projects: ["fishcode"],
  allowed_computers: ["ephemeral"],
  model_roles: { voice: "voice", worker: "coder", distill: "distill" },
  engine: "fluid",
  created_at: "2026-12-20T09:00:00Z",
  updated_at: "2026-12-30T18:00:00Z",
};

function makeTask(id: string, status: BotTask["status"], extra?: Partial<BotTask>): BotTask {
  return {
    id,
    bot_id: "scout",
    title: `Task ${id}`,
    mode: "focused",
    status,
    role_tier: "coder",
    rules: [],
    summary: "",
    created_at: "2026-12-30T17:00:00Z",
    updated_at: "2026-12-30T17:55:00Z",
    ...extra,
  };
}

function renderQuery(node: ReactNode, queryClient?: QueryClient): string {
  const client =
    queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe("Uno Work 2.0 Bot UX Overhaul (Focus / Review / Results / Project chats)", () => {
  it("computes Focus header pill counts across working, needs you, and ready cleanly", () => {
    const groups = groupTasks([BOT_SCOUT, BOT_UNO], {
      scout: [
        makeTask("t-run", "running", { title: "Build release" }),
        makeTask("t-ask", "waiting_user", {
          title: "Approve rollout",
          waiting_question: "Push to early channel?",
        }),
      ],
      uno: [
        makeTask("t-ready", "done", {
          bot_id: "uno",
          title: "Q4 Pricing Page",
          result: "Published live: https://pricing.uno4.me",
        }),
      ],
    });
    const { now } = taskSections(groups, { now: NOW });
    const pill = focusHeaderPillState(now);
    expect(pill).toEqual({
      working: 1,
      paused: 0,
      needsYou: 1,
      ready: 1,
      label: "1 working · 1 needs you · 1 ready",
      tone: "attention",
    });

    const pillHtml = renderQuery(
      <BotReviewPill now={now} reviewOpen={false} onToggle={() => undefined} />,
    );
    expect(pillHtml).toContain('data-testid="bot-review-pill"');
    expect(pillHtml).toContain("1 working · 1 needs you · 1 ready");
    expect(pillHtml).not.toMatch(SIDE_STRIPE_RE);

    // Silent when nothing is active/needs you/ready
    expect(focusHeaderPillState([]).label).toBeNull();
    expect(
      renderQuery(<BotReviewPill now={[]} reviewOpen={false} onToggle={() => undefined} />),
    ).toBe("");
  });

  it("mounts the quiet status pill in FluidBotView top bar without side stripes", async () => {
    const demo = createDemoFluidBotsStore();
    const bots = await demo.listBots();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(uno2QueryKeys.bots, bots);
    queryClient.setQueryData(uno2QueryKeys.botStream("scout"), await demo.getStream("scout"));
    const scoutTasks = await demo.listTasks("scout");
    queryClient.setQueryData(uno2QueryKeys.botTasks("scout"), scoutTasks);
    queryClient.setQueryData(uno2QueryKeys.botDocs("scout"), await demo.listDocs("scout"));
    queryClient.setQueryData([...uno2QueryKeys.allBotTasks, bots.map((b) => b.id).join(",")], {
      scout: scoutTasks,
      uno: await demo.listTasks("uno"),
      juniper: await demo.listTasks("juniper"),
    });

    const html = renderQuery(<FluidBotView botId="scout" />, queryClient);
    expect(html).toContain('data-testid="bot-review-pill"');
    expect(html).toContain("2 working");
    expect(html).toContain("1 needs you");
    expect(html).not.toMatch(SIDE_STRIPE_RE);
  });

  it("renders ReadyReviewCard with owner vs team origin, Accept & Not quite, and primary CTA discipline", () => {
    const teamGroup = groupTasks([BOT_SCOUT], {
      scout: [
        makeTask("t-team", "done", {
          title: "Fix checkout totals",
          result: "Updated tax rounding and verified on https://shop.uno4.me",
          origin: {
            talk_id: "talk-anna",
            seq: 4,
            who: "Anna",
            place: "telegram",
            title: "Bakery team",
            text: "Can you check the checkout tax rounding?",
            at: "2026-12-30T16:40:00Z",
          },
        }),
      ],
    })[0]!;

    const firstHtml = renderQuery(
      <ul>
        <ReadyReviewCard
          group={teamGroup}
          showBot
          isFirstPrimary
          canOpenTalks
          onOpen={() => undefined}
        />
      </ul>,
    );
    expect(firstHtml).toContain("from Anna");
    expect(firstHtml).toContain('data-testid="origin-talk-link-t-team"');
    expect(firstHtml).toContain('data-testid="ready-accept-t-team"');
    expect(firstHtml).toContain('data-testid="ready-not-quite-t-team"');
    expect(firstHtml).toContain("bg-primary");
    expect(firstHtml).not.toMatch(SIDE_STRIPE_RE);

    const ownerGroup = groupTasks([BOT_SCOUT], {
      scout: [
        makeTask("t-own", "done", {
          title: "Update menu PDF",
          result: "Saved menu.pdf: https://shop.uno4.me/menu.pdf",
        }),
      ],
    })[0]!;
    const secondHtml = renderQuery(
      <ul>
        <ReadyReviewCard
          group={ownerGroup}
          showBot
          isFirstPrimary={false}
          canOpenTalks
          onOpen={() => undefined}
        />
      </ul>,
    );
    expect(secondHtml).toContain("from you");
    expect(secondHtml).not.toContain("bg-primary");
    expect(secondHtml).not.toMatch(SIDE_STRIPE_RE);
  });

  it("renders InWorkRow with live step and quiet Steer + Stop actions", () => {
    const runningGroup = groupTasks([BOT_SCOUT], {
      scout: [
        makeTask("t-work", "running", {
          title: "Audit nightly backups",
          live_snapshot: {
            phase: "running",
            step: 2,
            current_action: "Verifying checksums on snapshot #3",
            updated_at: "2026-12-30T17:58:00Z",
          },
        }),
      ],
    })[0]!;

    const html = renderQuery(
      <ul>
        <InWorkRow
          group={runningGroup}
          showBot
          canOpenTalks
          onOpen={() => undefined}
        />
      </ul>,
    );
    expect(html).toContain("Audit nightly backups");
    expect(html).toContain("Verifying checksums on snapshot #3");
    expect(html).toContain('data-testid="inwork-steer-t-work"');
    expect(html).toContain('data-testid="inwork-stop-t-work"');
    expect(html).not.toMatch(SIDE_STRIPE_RE);
  });

  it("synthesizes Deliverables from BotDocs + task reports + deliverables while skipping traces and later docs", () => {
    const items = collectBotDeliverables({
      bots: [BOT_SCOUT, BOT_UNO],
      docsByBot: [
        {
          bot: BOT_SCOUT,
          docs: [
            {
              id: "doc_launch",
              bot_id: "scout",
              title: "Launch Plan.md",
              kind: "markdown",
              excerpt: "Phases and sign-off",
              version: 2,
              updated_by: "bot",
              updated_at: "2026-12-30T17:40:00Z",
            },
            {
              id: "uno2_later_scout",
              bot_id: "scout",
              title: "Later",
              kind: "markdown",
              excerpt: "Internal list",
              version: 1,
              updated_by: "user",
              updated_at: "2026-12-30T17:59:00Z",
            },
          ],
        },
      ],
      tasksByBot: {
        scout: [
          makeTask("t-deliv", "done", {
            title: "Ship landing page",
            artifact_urls: [
              "https://launch.uno4.me",
              "/v1/artifacts/scout/traces/t-deliv.json",
            ],
            report: {
              title: "Launch Audit Report",
              updated_at: "2026-12-30T17:50:00Z",
            },
          }),
        ],
      },
      reviewedMap: {},
    });

    expect(items.map((item) => item.title)).toEqual([
      "Ship landing page",
      "Launch Audit Report",
      "Launch Plan.md",
    ]);
    expect(items.some((item) => item.id.includes("later"))).toBe(false);
    expect(items.some((item) => item.url?.includes("/traces/"))).toBe(false);

    const shelfHtml = renderQuery(
      <ResultsShelfPreview
        items={items}
        showBot
        onOpenItem={() => undefined}
        onViewAll={() => undefined}
      />,
    );
    expect(shelfHtml).toContain('data-testid="tasks-results-shelf"');
    expect(shelfHtml).toContain("Launch Audit Report");
    expect(shelfHtml).toContain("Launch Plan.md");
    expect(shelfHtml).not.toMatch(SIDE_STRIPE_RE);
  });

  it("extracts, merges, and renders automatic Project chats across Mac and Cloud without duplicates", () => {
    const envId = "env-mac-1" as EnvironmentId;
    const projId = "proj-1" as ProjectId;
    const threadId = "thr-live-1" as ThreadId;
    const envState = {
      projectIds: [projId],
      projectById: {
        [projId]: {
          id: projId,
          environmentId: envId,
          name: "uno-work-app",
          cwd: "/Users/mikhail/uno-project/uno-work-app",
          defaultModelSelection: null,
          scripts: [],
        },
      },
      threadIds: [threadId],
      threadIdsByProjectId: { [projId]: [threadId] },
      threadShellById: {},
      threadSessionById: {},
      threadTurnStateById: {},
      messageIdsByThreadId: {},
      messageByThreadId: {},
      activityIdsByThreadId: {},
      activityByThreadId: {},
      proposedPlanIdsByThreadId: {},
      proposedPlanByThreadId: {},
      turnDiffIdsByThreadId: {},
      turnDiffSummaryByThreadId: {},
      sidebarThreadSummaryById: {
        [threadId]: {
          id: threadId,
          environmentId: envId,
          projectId: projId,
          title: "Polish Bot Review UX",
          interactionMode: "default",
          session: {
            provider: "claudeAgent",
            status: "running",
            createdAt: "2026-12-30T17:00:00Z",
            updatedAt: "2026-12-30T17:58:00Z",
            orchestrationStatus: "running",
          },
          createdAt: "2026-12-30T17:00:00Z",
          archivedAt: null,
          pinnedAt: null,
          updatedAt: "2026-12-30T17:58:00Z",
          latestTurn: null,
          branch: "feat/fix1230-track5-ui",
          worktreePath: null,
          latestUserMessageAt: "2026-12-30T17:58:00Z",
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          hasActionableProposedPlan: false,
        },
      },
      bootstrapComplete: true,
    } as unknown as EnvironmentState;

    const storeChats = extractStoreProjectChats({
      bots: [BOT_SCOUT],
      environmentStateById: { [envId]: envState },
      resolveEnvironmentLabel: () => "MacBook Pro",
    });
    expect(storeChats).toHaveLength(1);
    expect(storeChats[0]).toMatchObject({
      thread_id: threadId,
      computer: "MacBook Pro",
      computer_kind: "mac",
      status: "running",
    });

    const backendChats: readonly BotProjectChat[] = [
      {
        thread_id: threadId,
        project: "uno-work",
        title: "Polish Bot Review UX",
        computer: "MacBook Pro",
        status: "running",
        updated_at: "2026-12-30T17:59:00Z",
        last_summary: "Building ReadyReviewCard and ProjectChatsSection",
      },
      {
        thread_id: "thr-cloud-2",
        project: "bakery",
        title: "Deploy checkout fix",
        computer: "Cloud · uno-work",
        computer_kind: "cloud",
        status: "waiting",
        updated_at: "2026-12-30T17:40:00Z",
        last_summary: "Waiting for approval",
      },
    ];

    const merged = mergeProjectChats([backendChats, storeChats]);
    expect(merged).toHaveLength(2);
    // Waiting sorts ahead of running
    expect(merged[0]?.thread_id).toBe("thr-cloud-2");
    expect(merged[1]?.environment_id).toBe(envId);
    expect(merged[1]?.last_summary).toContain("ReadyReviewCard");

    const html = renderQuery(
      <ProjectChatsSection
        chats={merged}
        computers={[
          {
            computer_id: "10",
            computer_name: "Mikhails-MacBook-Air",
            is_own_computer: true,
            state: "offline",
            chats_count: 1,
            note: "asleep or offline",
          },
        ]}
        stale
        onRefresh={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="tasks-project-chats"');
    expect(html).toContain('data-testid="project-chats-refresh"');
    expect(html).toContain('data-testid="project-chats-computer-notes"');
    expect(html).toContain("Mikhails-MacBook-Air is offline");
    expect(html).toContain("Deploy checkout fix");
    expect(html).toContain("Polish Bot Review UX");
    expect(html).toContain("MacBook Pro");
    expect(html).toContain("Cloud · uno-work");
    expect(html).not.toMatch(/this computer|this machine|this mac/i);
    expect(html).not.toMatch(SIDE_STRIPE_RE);
  });

  it("shows scope switch (This bot / All bots) and Results tab in BotTasksTab even with proactivity off", async () => {
    const demo = createDemoFluidBotsStore();
    const bots = await demo.listBots();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(uno2QueryKeys.bots, bots);
    const scoutTasks = await demo.listTasks("scout");
    queryClient.setQueryData(uno2QueryKeys.botTasks("scout"), scoutTasks);
    queryClient.setQueryData([...uno2QueryKeys.allBotTasks, bots.map((b) => b.id).join(",")], {
      scout: scoutTasks,
      uno: await demo.listTasks("uno"),
      juniper: await demo.listTasks("juniper"),
    });
    queryClient.setQueryData([...uno2QueryKeys.allBotDocs, bots.map((b) => b.id).join(",")], [
      { bot: bots[0]!, docs: await demo.listDocs("scout") },
    ]);

    const html = renderQuery(
      <PreviewPaneProvider>
        <BotTasksTab botId="scout" card={null} shown composer />
      </PreviewPaneProvider>,
      queryClient,
    );
    expect(html).toContain('data-testid="bot-tasks-bar"');
    expect(html).toContain('data-testid="tasks-scope-bot"');
    expect(html).toContain('data-testid="tasks-scope-all"');
    expect(html).toContain('data-testid="right-panel-tab-review"');
    expect(html).toContain('data-testid="right-panel-tab-deliverables"');
    expect(html).toContain("Results");
    expect(html).not.toMatch(SIDE_STRIPE_RE);
  });
});
