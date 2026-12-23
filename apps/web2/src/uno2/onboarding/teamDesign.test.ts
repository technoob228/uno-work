import { describe, expect, it } from "vitest";

import type { OnboardingScanManifestV1, OnboardingScannedProject } from "./onboardingContract";
import {
  botNameKey,
  botReason,
  connectorTitle,
  designTeam,
  extensionReason,
  howBotsLive,
  newBotsIn,
  productOf,
  projectAbout,
  rankProjects,
  readableName,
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

const design = (
  manifests: readonly OnboardingScanManifestV1[],
  rest: Partial<Parameters<typeof designTeam>[0]> = {},
) =>
  designTeam({
    manifests,
    projectSlugs: rankProjects(manifests).map((p) => p.slug),
    connectors: [],
    ...rest,
  });
const team = (...args: Parameters<typeof design>) => design(...args).specialists;

describe("which bots are offered", () => {
  it("one per project with real work, most active first, chats added across computers", () => {
    const manifests = [
      on("mac", [project("notes", 1), project("shop", 5), project("atlas", 19)]),
      on("cloud", [project("shop", 20)]),
    ];
    expect(team(manifests).map((b) => b.name)).toEqual(["Shop", "Atlas"]);
    expect(team(manifests)[0]!.projects).toEqual(["shop"]);
  });

  it("projects of one product share a bot", () => {
    const [harbor, ...rest] = team([
      on("mac", [project("harbor-api", 9), project("harbor-web", 8), project("cv", 1)]),
    ]);
    expect(harbor).toMatchObject({ name: "Harbor", projects: ["harbor-api", "harbor-web"] });
    expect(harbor!.role).toBe("Builds and fixes harbor-api and harbor-web");
    expect(rest).toEqual([]);
  });

  it("no reason, no bot: a few chats a month aren’t one", () => {
    expect(team([on("mac", [project("shop", 9), project("atlas", 2)])])).toEqual([]);
  });

  it("stops at three projects; the rest stay with the main bot", () => {
    const names = ["alpha", "bravo", "coral", "delta", "ember"];
    const many = [on("mac", names.map((s, i) => project(s, 50 - i)))];
    expect(team(many).map((b) => b.name)).toEqual(["Alpha", "Bravo", "Coral"]);
  });

  it("nothing found and nothing connected: no made-up roles", () => {
    expect(design([])).toEqual({ specialists: [], extensions: [] });
  });

  it("mail gets its own bot, with only mail, unless a bot reads it already", () => {
    const connectors = ["gmail", "github", "notion"];
    const [inbox] = team([], { connectors });
    expect(inbox).toMatchObject({ name: "Inbox", projects: [], connectors: ["gmail"] });
    const existingBots = [{ id: "1", name: "Pilot", projects: [], connectors: ["gmail"] }];
    expect(team([], { connectors, existingBots })).toEqual([]);
  });

  it("GitHub goes only to a project with code, and the role says what the project is", () => {
    const manifests = [
      on("mac", [
        project("atlas", 19, { readme_excerpt: "# Atlas\n\nMaps for hikers. Offline first." }),
        project("book", 18, { stack_hints: [] }),
      ]),
    ];
    const [atlas, book] = team(manifests, { connectors: ["github"] });
    expect(atlas!.connectors).toEqual(["github"]);
    expect(atlas!.role).toBe("Builds and fixes Atlas: maps for hikers");
    expect(book!.connectors).toEqual([]);
    expect(book!.role).toBe("Looks after Book");
  });
});

describe("a person who has bots gets more for them, not a second team", () => {
  const existingBots = [
    { id: "main", name: "Pilot", emoji: "🧭", projects: ["home-scripts"] },
    { id: "harbor", name: "Harbor", projects: ["harbor-web"] },
    { id: "lumen", name: "Lumen", projects: ["lumen-notes"] },
  ];
  const manifests = [
    on("mac", [
      project("tidepool", 42),
      project("harbor-api", 27),
      project("harbor-web", 18),
      project("lumen-notes", 14),
      project("garden-map", 7),
      project("old-landing", 0),
    ]),
  ];

  it("a neighbour goes to the bot of that product, small ones to the main bot", () => {
    const { specialists, extensions } = design(manifests, { existingBots });
    expect(specialists.map((b) => b.name)).toEqual(["Tidepool"]);
    expect(extensions).toEqual([
      expect.objectContaining({ bot_id: "harbor", projects: ["harbor-api"], why: "product" }),
      expect.objectContaining({ bot_id: "main", projects: ["garden-map"], why: "main" }),
    ]);
  });

  it("a bot that sees everything gets nothing added, and a namesake is never offered", () => {
    const seesAll = [{ id: "main", name: "Pilot", projects: ["*"] }];
    expect(design(manifests, { existingBots: seesAll }).extensions).toEqual([]);
    const namesake = [...existingBots, { id: "t", name: "Tidepool", projects: [] }];
    const next = design(manifests, { existingBots: namesake });
    expect(next.specialists).toEqual([]);
    expect(next.extensions.find((one) => one.bot_id === "t")?.projects).toEqual(["tidepool"]);
  });

  it("says why each one gets them", () => {
    const { extensions } = design(manifests, { existingBots });
    expect(extensions.map((one) => extensionReason(one, manifests))).toEqual([
      "27 chats this month, next to harbor-web.",
      "7 chats this month, too few for a bot of its own.",
    ]);
  });
});

describe("why, in plain words", () => {
  const manifests = [
    on("mac", [
      project("shop", 41, {
        session_count_14d: 28,
        recent_titles: [
          "Fix the tray icon",
          "Import cookies from the old profile without losing the session",
        ],
      }),
      project("api", 1),
      project("idle", 0),
    ]),
  ];
  const bot = { is_main: false, projects: [] as string[], connectors: [] as string[] };

  it("counts real chats and names the latest ones", () => {
    expect(botReason({ ...bot, projects: ["shop"] }, manifests)).toBe(
      "28 chats in 2 weeks. Latest: “Fix the tray icon”, “Import cookies from the old profile…”.",
    );
    expect(botReason({ ...bot, projects: ["api"] }, manifests)).toBe("1 chat this month.");
  });

  it("names the app, and stays silent rather than invent", () => {
    expect(botReason({ ...bot, connectors: ["google-drive"] }, manifests)).toBe(
      "You connected Google Drive, and no bot reads it yet.",
    );
    expect(botReason({ ...bot, projects: ["idle"] }, manifests)).toBeNull();
    expect(botReason(bot, [])).toBeNull();
  });

  it("the line above the team says what the reading led to", () => {
    expect(teamLead(manifests)).toBe(
      "Uno found 42 chats in 3 projects. These bots take that work over.",
    );
    expect(teamLead(manifests, { newBots: 1, extended: 2 })).toBe(
      "Uno found 42 chats in 3 projects. You need one new bot, and 2 of your bots get more projects.",
    );
    expect(teamLead(manifests, { newBots: 0, extended: 1 })).toBe(
      "Uno found 42 chats in 3 projects. You need no new bots: 1 of your bots gets more projects.",
    );
    expect(teamLead([])).toMatch(/no projects yet/);
  });

  it("promises the person's own computer only when there is one", () => {
    expect(howBotsLive(true)).toHaveLength(3);
    expect(howBotsLive(true).join(" ")).toMatch(/your computer while it’s on/);
    expect(howBotsLive(false).join(" ")).toMatch(/nothing runs on your computer/);
  });

  it("small helpers", () => {
    expect(connectorTitle("linear_app")).toBe("Linear app");
    expect(newBotsIn([{ name: "Uno" }, { name: "Shop" }], ["UNO"]).map((b) => b.name)).toEqual([
      "Shop",
    ]);
    expect(["harbor-api", "my-site", "2024-notes", "ab-c"].map(productOf)).toEqual([
      "harbor",
      null,
      null,
      null,
    ]);
    expect(["harbor-api", "My Site", "cv"].map(readableName)).toEqual(["Harbor API", "My Site", "Cv"]);
    // A badge, a table or a redacted key is not a sentence about the project.
    expect(projectAbout(project("a", 1, { readme_excerpt: "![ci](https://x)" }))).toBeNull();
    expect(projectAbout(project("a", 1, { readme_excerpt: "# A\nToo short" }))).toBeNull();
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
