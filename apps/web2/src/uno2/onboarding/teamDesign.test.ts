import { describe, expect, it } from "vitest";

import type { OnboardingScanManifestV1, OnboardingScannedProject } from "./onboardingContract";
import {
  botNameKey,
  botReason,
  botsLiveLine,
  connectorTitle,
  designSpecialists,
  newBotsIn,
  rankProjects,
  teamLead,
} from "./teamDesign";

const project = (
  slug: string,
  sessions: number,
  patch: Partial<OnboardingScannedProject> = {},
): OnboardingScannedProject => ({
  slug,
  name: slug,
  path: `/home/me/${slug}`,
  auto_sync_eligible: true,
  session_count_30d: sessions,
  git_remote: null,
  stack_hints: ["TypeScript"],
  recent_commits: [],
  readme_excerpt: null,
  ...patch,
});

const on = (
  computer: string,
  projects: readonly OnboardingScannedProject[],
): OnboardingScanManifestV1 => ({
  schema_version: 1,
  environment_id: computer,
  environment_label: computer,
  environment_kind: "mac",
  scanned_at: "2026-12-22T00:00:00Z",
  duration_ms: 1,
  provider_usage: [],
  recent_sessions: [],
  projects,
  scan_audit: {
    roots_checked: [],
    session_files_peeked: 0,
    project_dirs_inspected: 0,
    sensitive_files_skipped: 0,
    secrets_redacted_count: 0,
    payload_bytes: 0,
  },
});

const team = (
  manifests: readonly OnboardingScanManifestV1[],
  rest: Partial<Parameters<typeof designSpecialists>[0]> = {},
) =>
  designSpecialists({
    manifests,
    projectSlugs: rankProjects(manifests).map((p) => p.slug),
    connectors: [],
    ...rest,
  });

describe("which bots are offered", () => {
  it("one per project the person is active in, most active first, chats added across computers", () => {
    const manifests = [
      on("mac", [project("notes", 1), project("shop", 5), project("api", 9)]),
      on("cloud", [project("shop", 20)]),
    ];
    expect(team(manifests).map((b) => b.name)).toEqual(["shop", "api"]);
    expect(team(manifests)[0]!.projects).toEqual(["shop"]);
  });

  it("stops at three projects; the rest stay with the main bot", () => {
    const many = [on("mac", ["a", "b", "c", "d", "e"].map((s, i) => project(s, 50 - i)))];
    expect(team(many).map((b) => b.name)).toEqual(["a", "b", "c"]);
  });

  it("nothing found and nothing connected: no made-up roles", () => {
    expect(team([])).toEqual([]);
  });

  it("mail gets its own bot, with only mail", () => {
    const [inbox] = team([], { connectors: ["gmail", "github", "notion"] });
    expect(inbox).toMatchObject({ name: "Inbox", projects: [], connectors: ["gmail"] });
  });

  it("GitHub goes only to a project with code", () => {
    const manifests = [on("mac", [project("api", 9), project("book", 8, { stack_hints: [] })])];
    const [api, book] = team(manifests, { connectors: ["github"] });
    expect(api!.connectors).toEqual(["github"]);
    expect(book!.connectors).toEqual([]);
    expect(book!.role).not.toMatch(/Builds/);
  });

  it("a project that has a bot already, by project or by name, gets no second one", () => {
    const manifests = [on("mac", [project("shop", 9), project("billing-api", 8), project("new", 7)])];
    const existingBots = [
      { id: "1", name: "Uno", projects: ["shop", "billing-api", "new"] },
      { id: "2", name: "Cooper", projects: ["shop"] },
      { id: "3", name: "Billing API", projects: [] },
    ];
    // Uno sees everything; that alone doesn't count as the project having its bot.
    expect(team(manifests, { existingBots }).map((b) => b.name)).toEqual(["new"]);
  });
});

describe("why, in plain words", () => {
  const manifests = [on("mac", [project("shop", 41), project("api", 1), project("idle", 0)])];
  const bot = { is_main: false, projects: [] as string[], connectors: [] as string[] };

  it("counts real chats", () => {
    expect(botReason({ ...bot, projects: ["shop"] }, manifests)).toBe(
      "You had 41 chats in shop this month.",
    );
    expect(botReason({ ...bot, projects: ["api"] }, manifests)).toBe(
      "You had 1 chat in api this month.",
    );
    expect(botReason({ ...bot, projects: ["shop", "api", "idle"] }, manifests)).toBe(
      "You had 42 chats in shop and api this month.",
    );
  });

  it("names the app, and stays silent rather than invent", () => {
    expect(botReason({ ...bot, connectors: ["google-drive"] }, manifests)).toBe(
      "You connected Google Drive.",
    );
    expect(botReason({ ...bot, projects: ["idle"] }, manifests)).toBeNull();
    expect(botReason(bot, [])).toBeNull();
  });

  it("the line above the team says what the reading led to", () => {
    expect(teamLead(manifests)).toBe(
      "Uno found 42 chats in 3 projects. These bots take that work over.",
    );
    expect(teamLead([])).toMatch(/no projects yet/);
  });

  it("promises the person's own computer only when there is one", () => {
    expect(botsLiveLine(true)).toMatch(/your computer while it’s on/);
    expect(botsLiveLine(false)).not.toMatch(/your computer/);
  });

  it("small helpers", () => {
    expect(connectorTitle("linear_app")).toBe("Linear app");
    expect(newBotsIn([{ name: "Uno" }, { name: "Shop" }], ["UNO"]).map((b) => b.name)).toEqual([
      "Shop",
    ]);
  });
});

describe("the main bot says how much it sees", () => {
  const manifests = [on("mac", Array.from({ length: 20 }, (_, i) => project(`p${i}`, 20 - i)))];
  const main = { is_main: true, connectors: [] as string[] };
  const first = (n: number) => rankProjects(manifests).slice(0, n).map((p) => p.slug);

  it("never “all” when it got a part, also after projects are taken out", () => {
    expect(botReason({ ...main, projects: first(6) }, manifests)).toBe(
      "This bot sees 6 of your 20 projects.",
    );
    expect(botReason({ ...main, projects: first(5) }, manifests)).toBe(
      "This bot sees 5 of your 20 projects.",
    );
    expect(botReason({ ...main, projects: first(20) }, manifests)).toBe(
      "You have 20 projects. This bot sees them all.",
    );
  });
});

describe("bot names are compared one way", () => {
  it("whatever the case, spaces and punctuation", () => {
    expect(botNameKey("Billing-API")).toBe(botNameKey(" billing  api"));
    expect(botNameKey("Магазин")).not.toBe(botNameKey("Отчёты"));
    // Folder names from a Mac come decomposed.
    expect(botNameKey("Отчёты".normalize("NFD"))).toBe(botNameKey("Отчёты"));
    expect(botNameKey("🦊")).not.toBe(botNameKey("🐙"));
  });
});
