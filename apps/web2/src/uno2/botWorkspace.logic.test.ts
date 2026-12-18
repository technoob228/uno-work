import { describe, expect, it } from "vitest";

import { parseBotInline, parseBotMarkdown, panelTargetForLink, safeHref } from "./botMarkdown";
import {
  cronForTiming,
  describeCron,
  formatDuration,
  formatRelativeTime,
  isValidCron,
  labelForTiming,
  localTimeToUtc,
  scheduleWhen,
} from "./botSchedules.logic";

describe("botMarkdown", () => {
  it("splits headings, lists, code, quotes and rules into blocks", () => {
    const blocks = parseBotMarkdown(
      [
        "## Production overnight",
        "",
        "All green. Two notes:",
        "",
        "- DKIM still 1024",
        "- backups ok",
        "",
        "1. check",
        "2. ship",
        "",
        "```bash",
        "dig TXT resend._domainkey.uno.place",
        "```",
        "",
        "> quoted",
        "",
        "---",
      ].join("\n"),
    );
    expect(blocks.map((block) => block.kind)).toEqual([
      "heading",
      "paragraph",
      "list",
      "list",
      "code",
      "quote",
      "rule",
    ]);
    const code = blocks.find((block) => block.kind === "code");
    expect(code && code.kind === "code" ? code.lang : null).toBe("bash");
    const ordered = blocks[3];
    expect(ordered && ordered.kind === "list" ? ordered.ordered : null).toBe(true);
  });

  it("keeps an unclosed fence as code to the end", () => {
    const blocks = parseBotMarkdown("Look:\n```\nline 1\nline 2");
    expect(blocks.at(-1)).toEqual({ kind: "code", lang: "", code: "line 1\nline 2" });
  });

  it("parses bold, italic, code and links but leaves snake_case alone", () => {
    const inline = parseBotInline(
      "**Done** — see `uno_fluid_bot` and [the page](https://pult.uno4.me)",
    );
    expect(inline.map((part) => part.kind)).toEqual(["bold", "text", "code", "text", "link"]);
    expect(parseBotInline("task_cooper_dkim is done")).toEqual([
      { kind: "text", text: "task_cooper_dkim is done" },
    ]);
  });

  it("drops unsafe links", () => {
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,hi")).toBeNull();
    expect(safeHref("https://uno.place/changelog")).toBe("https://uno.place/changelog");
    expect(safeHref("/bots/cooper")).toBe("/bots/cooper");
    const inline = parseBotInline("[x](javascript:alert(1))");
    expect(inline.some((part) => part.kind === "link")).toBe(false);
  });

  it("opens Uno apps and sites in the panel, other links in a tab", () => {
    expect(panelTargetForLink("https://pult.uno4.me/today", "https://misha.uno4.work")).toEqual({
      url: "https://pult.uno4.me/today",
      name: "Pult",
    });
    expect(panelTargetForLink("https://cut.app.uno4.dev", "https://misha.uno4.work")?.name).toBe(
      "Cut",
    );
    expect(
      panelTargetForLink(
        "/app?url=https%3A%2F%2Fdocs.uno4.me&name=Docs",
        "https://misha.uno4.work",
      ),
    ).toEqual({ url: "https://docs.uno4.me/", name: "Docs" });
    expect(panelTargetForLink("https://github.com/x", "https://misha.uno4.work")).toBeNull();
    expect(panelTargetForLink("https://uno4.me.evil.com", "https://misha.uno4.work")).toBeNull();
  });
});

describe("botSchedules.logic", () => {
  it("turns a local time into UTC with the day shift", () => {
    // Moscow (UTC+3): getTimezoneOffset() is -180.
    expect(localTimeToUtc("15:00", -180)).toEqual({ hour: 12, minute: 0, dayShift: 0 });
    expect(localTimeToUtc("01:30", -180)).toEqual({ hour: 22, minute: 30, dayShift: -1 });
    // Buenos Aires (UTC-3): +180.
    expect(localTimeToUtc("23:00", 180)).toEqual({ hour: 2, minute: 0, dayShift: 1 });
    expect(localTimeToUtc("25:00", 0)).toBeNull();
  });

  it("builds the UTC cron for presets and moves weekdays with the date", () => {
    const base = { time: "15:00", weekday: 5, customCron: "" };
    expect(cronForTiming({ ...base, preset: "daily" }, -180)).toBe("0 12 * * *");
    expect(cronForTiming({ ...base, preset: "weekly" }, -180)).toBe("0 12 * * 5");
    expect(cronForTiming({ ...base, preset: "weekdays" }, -180)).toBe("0 12 * * 1-5");
    expect(cronForTiming({ ...base, preset: "weekdays", time: "01:00" }, -180)).toBe(
      "0 22 * * 0-4",
    );
    expect(cronForTiming({ ...base, preset: "weekdays", time: "23:00" }, 180)).toBe("0 2 * * 2-6");
    expect(cronForTiming({ ...base, preset: "custom", customCron: "0  9 * * 1-5" })).toBe(
      "0 9 * * 1-5",
    );
    expect(cronForTiming({ ...base, preset: "custom", customCron: "every day" })).toBeNull();
  });

  it("describes crons and schedules in plain words", () => {
    expect(describeCron("0 12 * * 5")).toBe("Fridays at 12:00 UTC");
    expect(describeCron("0 12 17 12 *")).toBe("Dec 17 at 12:00 UTC");
    expect(describeCron("30 6 * * *")).toBe("Daily at 06:30 UTC");
    expect(describeCron("0 9 * * 1-5")).toBe("Weekdays at 09:00 UTC");
    expect(describeCron("*/5 * * * *")).toBe("Custom · */5 * * * *");
    expect(labelForTiming({ preset: "weekly", time: "15:00", weekday: 5, customCron: "" })).toBe(
      "Fridays at 15:00",
    );
    expect(scheduleWhen({ label: "Fridays at 15:00 MSK", cron: "0 12 * * 5" })).toBe(
      "Fridays at 15:00 MSK",
    );
    expect(scheduleWhen({ cron: "0 12 * * 5" })).toBe("Fridays at 12:00 UTC");
    expect(isValidCron("0 12 * * 5")).toBe(true);
    expect(isValidCron("0 12 * *")).toBe(false);
  });

  it("formats relative times and durations", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(formatRelativeTime("2026-12-10T11:59:40Z", now)).toBe("just now");
    expect(formatRelativeTime("2026-12-10T11:55:00Z", now)).toBe("5 min ago");
    expect(formatRelativeTime("2026-12-10T09:00:00Z", now)).toBe("3 h ago");
    expect(formatRelativeTime("2026-12-09T10:00:00Z", now)).toBe("yesterday");
    expect(formatRelativeTime("2026-12-05T10:00:00Z", now)).toBe("Dec 5");
    expect(formatRelativeTime(null, now)).toBe("");
    expect(formatDuration(420)).toBe("420 ms");
    expect(formatDuration(1_800)).toBe("1.8 s");
    expect(formatDuration(214_000)).toBe("3 min 34 s");
  });
});
