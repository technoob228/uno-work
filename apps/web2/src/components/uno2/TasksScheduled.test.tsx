import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { scheduleWhen } from "../../uno2/botSchedules.logic";
import { taskSections } from "../../uno2/taskApp.logic";
import type { BotChoiceCard, BotProfile, BotSchedule } from "../../uno2/types";
import { BotCards } from "./BotCards";
import { ScheduleRow } from "./BotSchedules";
import { TaskListBody } from "./BotSharedBoardPanel";
import type { TaskAppData } from "./useTaskApp";

const bot: BotProfile = {
  id: "uno",
  name: "Uno",
  emoji: "avatar:orbit",
  role: "",
  projects: [],
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
} as unknown as BotProfile;

function renderWithQuery(node: ReactNode): string {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>,
  );
}

function makeTaskData(schedules: readonly BotSchedule[]): TaskAppData {
  return {
    bots: [bot],
    groups: [],
    tasksByBot: { uno: [] },
    sections: taskSections([], { now: Date.now(), parked: new Set() }),
    parked: new Set(),
    later: [],
    schedules: schedules.map((schedule) => ({ bot, schedule })),
    loading: false,
    failed: false,
    signInNeeded: false,
    laterFailed: false,
  };
}

function localIanaZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function differentOffsetZone(): { readonly iana: string; readonly human: string } {
  const localOffset = new Date().getTimezoneOffset();
  // Pick a zone guaranteed to differ from the machine running the test.
  return localOffset === -180
    ? { iana: "Asia/Tokyo", human: "Tokyo time" }
    : { iana: "Europe/Moscow", human: "Moscow time" };
}

describe("Tasks Scheduled section", () => {
  it("shows upcoming reminders and recurring schedules in Scheduled, hides fired one-shots, and respects rhythm", () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    tomorrow.setMinutes(0, 0, 0);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const schedules: BotSchedule[] = [
      {
        id: "sch-reminder",
        bot_id: "uno",
        name: "Call the bank",
        cron: "0 13 24 12 *",
        timezone: localIanaZone(),
        prompt: "Remind me to call the bank",
        enabled: true,
        next_run_at: tomorrow.toISOString(),
        created_at: yesterday.toISOString(),
        updated_at: yesterday.toISOString(),
      },
      {
        id: "sch-weather",
        bot_id: "uno",
        name: "Morning weather",
        cron: "0 9 * * *",
        timezone: localIanaZone(),
        label: "Every day at 9:00",
        prompt: "Send weather forecast",
        enabled: true,
        next_run_at: tomorrow.toISOString(),
        created_at: yesterday.toISOString(),
        updated_at: yesterday.toISOString(),
      },
      {
        id: "sch-rhythm",
        bot_id: "uno",
        name: "Water the plants",
        cron: "0 22 * * *",
        rhythm: { kind: "every_n_days", days: 2 },
        timezone: localIanaZone(),
        label: "Every other day at 19:00",
        prompt: "Remind to water plants",
        enabled: true,
        next_run_at: tomorrow.toISOString(),
        created_at: yesterday.toISOString(),
        updated_at: yesterday.toISOString(),
      },
      {
        id: "sch-done-once",
        bot_id: "uno",
        name: "Already sent reminder",
        cron: "0 10 1 12 *",
        timezone: localIanaZone(),
        prompt: "Old reminder",
        enabled: false,
        last_run_at: yesterday.toISOString(),
        created_at: "2026-11-30T10:00:00Z",
        updated_at: yesterday.toISOString(),
      },
    ];

    const html = renderWithQuery(
      <TaskListBody data={makeTaskData(schedules)} onOpenTask={() => undefined} />,
    );

    expect(html).toContain('data-testid="tasks-scheduled"');
    expect(html).toContain("Scheduled");
    expect(html).toContain("Call the bank");
    expect(html).toContain("Morning weather");
    expect(html).toContain("Every day at 9:00");
    expect(html).toContain("Water the plants");
    expect(html).toContain("Every other day at 19:00");
    expect(html).not.toContain("Daily at 22:00 UTC");
    expect(html).not.toContain("Already sent reminder");
    expect(html).toContain('data-testid="schedule-task-menu-sch-weather"');
    expect(html).not.toContain(localIanaZone());
  });

  it("omits the Scheduled section when there are no active or upcoming schedules", () => {
    const html = renderWithQuery(
      <TaskListBody data={makeTaskData([])} onOpenTask={() => undefined} />,
    );
    expect(html).not.toContain('data-testid="tasks-scheduled"');
    expect(html).not.toContain("Scheduled");
  });
});

describe("Schedule timezone formatting", () => {
  it("hides same-offset timezone and humanizes different-offset timezone on confirmation cards", () => {
    const localZone = localIanaZone();
    const other = differentOffsetZone();

    const sameZoneCard: BotChoiceCard = {
      kind: "choice",
      id: "c-same",
      question: "Turn on Morning weather?",
      options: [{ label: "Confirm", value: "confirm_schedule", recommended: true }],
      meta: {
        kind: "confirm_schedule",
        schedule: {
          name: "Morning weather",
          cron: "0 9 * * *",
          timezone: localZone,
          label: "Every day at 9:00",
          quiet_when_empty: false,
        },
      },
    };
    const sameHtml = renderWithQuery(
      <BotCards cards={[sameZoneCard]} onChoose={async () => undefined} />,
    );
    expect(sameHtml).toContain("Every day at 9:00");
    expect(sameHtml).not.toContain(localZone);

    const otherZoneCard: BotChoiceCard = {
      kind: "choice",
      id: "c-other",
      question: "Turn on Morning digest?",
      options: [{ label: "Confirm", value: "confirm_schedule", recommended: true }],
      meta: {
        kind: "confirm_schedule",
        schedule: {
          name: "Morning digest",
          cron: "0 6 * * *",
          timezone: other.iana,
          label: "Every day at 9:00",
          quiet_when_empty: false,
        },
      },
    };
    const otherHtml = renderWithQuery(
      <BotCards cards={[otherZoneCard]} onChoose={async () => undefined} />,
    );
    expect(otherHtml).toContain(other.human);
    expect(otherHtml).not.toContain(other.iana);
  });

  it("never retells incomplete cron when rhythm is present and strips raw IANA zones in ScheduleRow", () => {
    const other = differentOffsetZone();
    const schedule: BotSchedule = {
      id: "sch-r",
      bot_id: "uno",
      name: "Biweekly check",
      cron: "0 12 * * 1",
      rhythm: { kind: "biweekly" },
      timezone: other.iana,
      label: `Every two weeks (${other.iana})`,
      prompt: "Check progress",
      enabled: true,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    };
    expect(scheduleWhen({ cron: "0 12 * * 1", rhythm: { kind: "biweekly" } })).toBe("");
    const html = renderWithQuery(<ScheduleRow schedule={schedule} botId="uno" />);
    expect(html).toContain(`Every two weeks (${other.human})`);
    expect(html).not.toContain(other.iana);
    expect(html).not.toContain("Mondays at 12:00 UTC");
  });
});
