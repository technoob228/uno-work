import { describe, expect, it } from "vitest";

import {
  describeScheduleCadence,
  formatNextRun,
  formatScheduleTimezone,
  isOneShotSchedule,
  isVisibleScheduledItem,
  nextScheduleRunMs,
  scheduleSubtitle,
} from "./botSchedules.logic";

describe("botSchedules.logic — Scheduled & timezones", () => {
  const NOW = Date.parse("2026-12-23T14:00:00Z"); // 11:00 in UTC-3 (Buenos Aires), 17:00 in UTC+3 (Moscow)

  it("hides a timezone with the same offset as the user and formats another timezone in plain words", () => {
    // User in UTC-3 (offsetMinutes = +180): Buenos Aires and Sao Paulo are both UTC-3 -> hidden.
    expect(
      formatScheduleTimezone("America/Argentina/Buenos_Aires", {
        nowMs: NOW,
        localOffsetMinutes: 180,
      }),
    ).toBeNull();
    expect(
      formatScheduleTimezone("America/Sao_Paulo", {
        nowMs: NOW,
        localOffsetMinutes: 180,
      }),
    ).toBeNull();

    // Different offset -> human city name, never raw IANA code.
    expect(
      formatScheduleTimezone("Europe/Moscow", {
        nowMs: NOW,
        localOffsetMinutes: 180,
      }),
    ).toBe("Moscow time");
    expect(
      formatScheduleTimezone("America/Argentina/Buenos_Aires", {
        nowMs: NOW,
        localOffsetMinutes: -180,
      }),
    ).toBe("Buenos Aires time");
    expect(
      formatScheduleTimezone("America/New_York", {
        nowMs: NOW,
        localOffsetMinutes: -180,
      }),
    ).toBe("New York time");
    expect(
      formatScheduleTimezone("UTC", {
        nowMs: NOW,
        localOffsetMinutes: 180,
      }),
    ).toBe("UTC");
  });

  it("formats next run time in the user's local clock (Today / Tomorrow / weekday / date)", () => {
    // User in America/Argentina/Buenos_Aires (UTC-3): NOW is Dec 23 11:00 local.
    expect(
      formatNextRun(Date.parse("2026-12-23T22:00:00Z"), {
        nowMs: NOW,
        timeZone: "America/Argentina/Buenos_Aires",
      }),
    ).toBe("Today at 19:00");
    expect(
      formatNextRun(Date.parse("2026-12-24T13:00:00Z"), {
        nowMs: NOW,
        timeZone: "America/Argentina/Buenos_Aires",
      }),
    ).toBe("Tomorrow at 10:00");
    expect(
      formatNextRun(Date.parse("2026-12-25T12:00:00Z"), {
        nowMs: NOW,
        timeZone: "America/Argentina/Buenos_Aires",
      }),
    ).toBe("Fri at 9:00");
    expect(
      formatNextRun(Date.parse("2027-01-05T13:30:00Z"), {
        nowMs: NOW,
        timeZone: "America/Argentina/Buenos_Aires",
      }),
    ).toBe("Jan 5 at 10:30");
  });

  it("describes recurring crons in local words and never retells cron when rhythm is present", () => {
    // 12:00 UTC in UTC-3 (offset +180) is 9:00 local.
    expect(
      describeScheduleCadence(
        { cron: "0 12 * * *" },
        { nowMs: NOW, offsetMinutes: 180 },
      ),
    ).toBe("Every day at 9:00");

    // 11:00 UTC weekdays in UTC-3 is 8:00 local.
    expect(
      describeScheduleCadence(
        { cron: "0 11 * * 1-5" },
        { nowMs: NOW, offsetMinutes: 180 },
      ),
    ).toBe("Weekdays at 8:00");

    // Rhythm present -> use label, never retell incomplete 5-field cron.
    expect(
      describeScheduleCadence(
        {
          cron: "0 22 * * *",
          rhythm: { kind: "every_n_days", days: 2 },
          label: "Every other day at 19:00",
        },
        { nowMs: NOW, offsetMinutes: 180 },
      ),
    ).toBe("Every other day at 19:00");
    expect(
      describeScheduleCadence(
        {
          cron: "0 22 * * *",
          rhythm: { kind: "every_n_days", days: 2 },
        },
        { nowMs: NOW, offsetMinutes: 180 },
      ),
    ).toBeNull();
  });

  it("filters out one-shot reminders that have already fired while keeping upcoming reminders and paused recurring schedules", () => {
    const upcomingOnce = {
      cron: "0 13 24 12 *",
      enabled: true,
      next_run_at: "2026-12-24T13:00:00Z",
      created_at: "2026-12-23T10:00:00Z",
    };
    expect(isOneShotSchedule(upcomingOnce)).toBe(true);
    expect(isVisibleScheduledItem(upcomingOnce, NOW)).toBe(true);

    // One-shot that already ran (last_run_at set, disabled) -> hidden.
    expect(
      isVisibleScheduledItem(
        {
          cron: "0 13 22 12 *",
          enabled: false,
          last_run_at: "2026-12-22T13:00:05Z",
          created_at: "2026-12-21T10:00:00Z",
        },
        NOW,
      ),
    ).toBe(false);

    // One-shot whose specific date already passed even without last_run_at -> hidden.
    expect(
      isVisibleScheduledItem(
        {
          cron: "0 12 17 12 *",
          enabled: true,
          created_at: "2026-12-09T18:00:00Z",
        },
        NOW,
      ),
    ).toBe(false);

    // Explicit once flag with last_run_at -> hidden.
    expect(
      isVisibleScheduledItem(
        {
          cron: "0 10 * * *",
          once: true,
          enabled: false,
          last_run_at: "2026-12-23T10:00:00Z",
          created_at: "2026-12-22T10:00:00Z",
        },
        NOW,
      ),
    ).toBe(false);

    // Paused recurring schedule with last_run_at -> stays visible so user can resume/delete.
    expect(
      isVisibleScheduledItem(
        {
          cron: "0 12 * * *",
          enabled: false,
          last_run_at: "2026-12-22T12:00:00Z",
          created_at: "2026-12-01T10:00:00Z",
        },
        NOW,
      ),
    ).toBe(true);
  });

  it("computes next run from cron when next_run_at is absent, and skips cron when rhythm is set", () => {
    // 0 12 * * * after 2026-12-23T14:00:00Z -> 2026-12-24T12:00:00Z
    expect(
      nextScheduleRunMs({ cron: "0 12 * * *", enabled: true }, NOW),
    ).toBe(Date.parse("2026-12-24T12:00:00Z"));

    // With rhythm and no next_run_at -> null (do not guess from incomplete 5-field cron).
    expect(
      nextScheduleRunMs(
        { cron: "0 12 * * *", rhythm: { kind: "every_n_days", days: 2 }, enabled: true },
        NOW,
      ),
    ).toBeNull();
  });

  it("builds a clean subtitle combining next run, cadence, and only non-local timezone", () => {
    const localSubtitle = scheduleSubtitle(
      {
        cron: "0 12 * * *",
        timezone: "America/Argentina/Buenos_Aires",
        label: "Every day at 9:00",
        enabled: true,
        next_run_at: "2026-12-24T12:00:00Z",
      },
      { nowMs: NOW, timeZone: "America/Argentina/Buenos_Aires", localOffsetMinutes: 180 },
    );
    expect(localSubtitle).toBe("Tomorrow at 9:00 · Every day at 9:00");

    const remoteSubtitle = scheduleSubtitle(
      {
        cron: "0 6 * * *",
        timezone: "Europe/Moscow",
        label: "Every day at 9:00",
        enabled: true,
        next_run_at: "2026-12-24T06:00:00Z",
      },
      { nowMs: NOW, timeZone: "America/Argentina/Buenos_Aires", localOffsetMinutes: 180 },
    );
    expect(remoteSubtitle).toBe("Tomorrow at 3:00 · Every day at 9:00 · Moscow time");
  });
});
