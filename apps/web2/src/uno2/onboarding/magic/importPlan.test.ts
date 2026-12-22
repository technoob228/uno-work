import { describe, expect, it } from "vitest";

import type { BotMemoryResponse, BotProfile, MemoryFact, WorkspaceUISettings } from "../../types";
import type { HandoverInventoryResponse, HandoverPlan } from "../handoverTypes";
import {
  applyMagicImport,
  buildImportRows,
  fallbackFacts,
  type MagicImportClient,
  type MagicUndoJournal,
  undoMagicImport,
  type UndoStorage,
  welcomeMessage,
  workingStyleFrom,
  workingStyleSection,
} from "./importPlan";
import type { OnboardingProfileV1, SetupScanV1 } from "./setupScanTypes";

function scan(over: Partial<SetupScanV1> = {}): SetupScanV1 {
  return {
    schema_version: 1,
    scanned_at: "2026-12-21T00:00:00Z",
    duration_ms: 900,
    agents: [
      { id: "claude", installed: true, signed_in: true, sessions_30d: 212 },
      { id: "codex", installed: true, signed_in: true, sessions_30d: 37 },
    ],
    rules: [
      {
        source: "claude",
        scope: "global",
        path: "~/.claude/CLAUDE.md",
        bytes: 900,
        excerpt: [
          "# Rules",
          "- Ship from release branches; never push to main.",
          "- **No colored side stripes.** Ever.",
          "- Use `bun` for scripts",
          "- ok",
          "- see https://example.com for details on the style",
        ].join("\n"),
      },
      { source: "codex", scope: "project", path: "~/projects/app/AGENTS.md", project: "app", bytes: 40, excerpt: "x" },
    ],
    skills: [
      { source: "claude", scope: "global", name: "impeccable", description: "Design", path: "~/.claude/skills/impeccable", body_excerpt: "Body", files: 4 },
      { source: "claude", scope: "plugin", name: "Impeccable", description: "dup", path: "~/p", body_excerpt: "", files: 1 },
      { source: "claude", scope: "global", name: "sales-copy", description: "Copy", path: "~/s", body_excerpt: "", files: 1 },
    ],
    mcp_servers: [
      { source: "claude", scope: "global", name: "github", transport: "stdio", command: "npx", env_keys: ["GITHUB_TOKEN"], header_keys: [], known_connector: "github" },
      { source: "claude", scope: "global", name: "linear", transport: "http", url_origin: "https://mcp.linear.app", env_keys: [], header_keys: ["Authorization"], known_connector: "linear" },
      { source: "codex", scope: "global", name: "github", transport: "stdio", command: "npx", env_keys: ["GITHUB_TOKEN"], header_keys: [], known_connector: "github" },
    ],
    memory: [{ source: "claude", scope: "project", path: "~/.claude/projects/x/memory", entries: 12, excerpt: "notes" }],
    permissions: { claude_default_mode: "bypassPermissions" },
    sample_messages: ["Привет"],
    audit: { files_read: 10, sensitive_skipped: 2, secrets_redacted: 1, payload_bytes: 4000 },
    ...over,
  };
}

const plan = {
  schema_version: 1,
  generated_at: "",
  fallback_used: false,
  summary: {},
  projects: [],
  deals: [
    { deal_id: "d1", agents_closed: false, recommended_mode: "takeover", state: "waiting_human" },
    { deal_id: "d2", agents_closed: false, recommended_mode: "takeover", state: "active" },
    { deal_id: "d3", agents_closed: true, recommended_mode: "ignore", state: "done" },
  ],
  bots: [
    { bot_key: "main", is_main: true, name: "Uno", deal_ids: ["d1"], migrate_automation_ids: ["7", "8"] },
    { bot_key: "proj:app", is_main: false, name: "Work app", deal_ids: ["d2"] },
  ],
} as unknown as HandoverPlan;

const inventories = [{ assistant: { present: true } }] as unknown as HandoverInventoryResponse[];

describe("buildImportRows", () => {
  it("summarizes everything on one screen in plain words", () => {
    const rows = buildImportRows({
      scan: scan(),
      inventories,
      plan,
      connectedProviders: new Set(),
      answers: {},
      excludedDealIds: new Set(),
    });
    expect(rows.map((r) => [r.id, r.title, r.detail])).toEqual([
      ["rules", "Your rules from Claude Code and Codex", "Every bot follows them, plus 1 project’s rules · nothing overwritten"],
      ["skills", "2 skills", "Every bot can use them"],
      ["connections", "GitHub and Linear", "Connect in one tap"],
      ["memory", "Your assistant’s and agents’ memory", "Your main bot remembers it"],
      ["routines", "2 routines", "Now regular tasks of your main bot · the old ones are paused"],
      ["work", "2 things in progress", "Carried on by Uno and Work app"],
    ]);
    expect(rows.find((r) => r.id === "connections")?.connect).toEqual([{ provider: "github", label: "GitHub" }]);
  });

  it("says a key will be asked for, never copies it", () => {
    const rows = buildImportRows({
      scan: scan(),
      inventories,
      plan,
      connectedProviders: new Set(["github"]),
      answers: {},
      excludedDealIds: new Set(),
    });
    const conn = rows.find((r) => r.id === "connections");
    expect(conn?.detail).toBe("Linear needs its key — your bot will ask once");
    expect(JSON.stringify(rows)).not.toMatch(/GITHUB_TOKEN|Authorization/);
  });

  it("shows reading rows while scan and plan are pending, and drops work on Not now", () => {
    const pending = buildImportRows({
      scan: undefined,
      inventories: null,
      plan: null,
      connectedProviders: new Set(),
      answers: {},
      excludedDealIds: new Set(),
    });
    expect(pending.map((r) => [r.id, r.ready])).toEqual([
      ["rules", false],
      ["work", false],
    ]);
    const notNow = buildImportRows({
      scan: null,
      inventories: null,
      plan,
      connectedProviders: new Set(),
      answers: { handover: { optionId: "not_now" } },
      excludedDealIds: new Set(),
    });
    expect(notNow.some((r) => r.id === "work")).toBe(false);
    const picked = buildImportRows({
      scan: null,
      inventories: null,
      plan,
      connectedProviders: new Set(),
      answers: {},
      excludedDealIds: new Set(["d2"]),
    });
    expect(picked.find((r) => r.id === "work")?.title).toBe("1 thing in progress");
  });
});

describe("fallbackFacts", () => {
  it("picks short, strong rule lines without markdown or links", () => {
    expect(fallbackFacts(scan())).toEqual([
      "Ship from release branches; never push to main",
      "No colored side stripes. Ever",
      "Use bun for scripts",
    ]);
    expect(fallbackFacts(null)).toEqual([]);
  });
});

// ── apply & undo with an in-memory bot service ──────────────────────────────

function fakeClient(bots: BotProfile[]) {
  const state = {
    bots: new Map(bots.map((b) => [b.id, { ...b }])),
    facts: new Map<string, { botId: string; text: string }>(),
    docs: new Map<string, { botId: string; title: string; content: string }>(),
    order: ["b-old"] as readonly string[],
    seq: 0,
  };
  const client: MagicImportClient = {
    listBots: async () => [...state.bots.values()],
    updateBot: async (id, patch) => {
      const cur = state.bots.get(id)!;
      const next = { ...cur, ...patch } as BotProfile;
      state.bots.set(id, next);
      return next;
    },
    getMemory: async (botId) =>
      ({
        index: [],
        scopes: {
          bot: {
            scope: "bot",
            updated_at: "",
            facts: [...state.facts.entries()]
              .filter(([, f]) => f.botId === botId)
              .map(([id, f]) => ({ id, kind: "fact", text: f.text, updated_at: "" }) as MemoryFact),
          },
        },
      }) as BotMemoryResponse,
    listDocs: async (botId) =>
      [...state.docs.entries()]
        .filter(([, d]) => d.botId === botId)
        .map(([id, d]) => ({ id, title: d.title }) as never),
    addMemoryFact: async (botId, input) => {
      const id = `f${++state.seq}`;
      state.facts.set(id, { botId, text: input.text });
      return { id, kind: input.kind, text: input.text, updated_at: "" } as MemoryFact;
    },
    deleteMemoryFact: async (_botId, factId) => {
      state.facts.delete(factId);
    },
    createDoc: async (botId, input) => {
      const id = `doc${++state.seq}`;
      state.docs.set(id, { botId, title: input.title, content: input.content });
      return { id } as never;
    },
    deleteDoc: async (_botId, docId) => {
      state.docs.delete(docId);
    },
    getWorkspaceUI: async () => ({ bot_order: state.order }) as WorkspaceUISettings,
    patchWorkspaceUI: async (patch) => {
      if (patch.bot_order) state.order = patch.bot_order;
      return { bot_order: state.order } as WorkspaceUISettings;
    },
  };
  return { client, state };
}

function memoryUndo(): UndoStorage & { value: MagicUndoJournal | null } {
  const box = {
    value: null as MagicUndoJournal | null,
    load: () => box.value,
    save: (j: MagicUndoJournal | null) => {
      box.value = j;
    },
  };
  return box;
}

const profile: OnboardingProfileV1 = {
  schema_version: 1,
  language: "ru",
  facts: ["Катим из релизных веток"],
  bot_instruction: "Ship from release branches. Never push to main.",
  memory_facts: ["Миша — PM-фаундер", "Прод — только через ворота"],
  generated_by: "model",
};

function bot(id: string, instruction = ""): BotProfile {
  return { id, name: id, instruction, projects: [], allowed_computers: [] } as unknown as BotProfile;
}

describe("applyMagicImport", () => {
  it("a second setup writes nothing to the bots the person already had", async () => {
    const { client, state } = fakeClient([bot("main", "Be kind."), bot("old", "Mine."), bot("new")]);
    const undo = memoryUndo();
    const run = (over: Partial<Parameters<typeof applyMagicImport>[0]>) =>
      applyMagicImport({
        client,
        undo,
        mainBotId: "main",
        createdBotIds: ["main", "old"],
        enabled: new Set(["rules", "skills", "connections", "memory"]),
        scan: scan(),
        profile,
        style: workingStyleFrom({}, "app", "English"),
        ...over,
      });
    await run({});
    const before = structuredClone({
      main: state.bots.get("main"),
      old: state.bots.get("old"),
      facts: [...state.facts],
      docs: [...state.docs],
      order: state.order,
    });
    // Other answers and rules than the first time, and one bot made now.
    await run({
      createdBotIds: ["main", "old", "new"],
      focusBotId: "new",
      keepBotIds: new Set(["main", "old"]),
      profile: { ...profile, bot_instruction: "- Other rules", memory_facts: ["Another fact"] },
      style: workingStyleFrom({}, "shop", "Russian"),
    });
    expect({
      main: state.bots.get("main"),
      old: state.bots.get("old"),
      facts: [...state.facts],
      docs: [...state.docs],
      order: state.order,
    }).toEqual(before);
    expect(state.bots.get("new")!.instruction).toContain("- Other rules");
  });

  it("appends to new bots, never touches existing ones, and journals every write", async () => {
    const { client, state } = fakeClient([bot("main", "Be kind."), bot("proj"), bot("b-old", "Mine.")]);
    const undo = memoryUndo();
    const style = workingStyleFrom(
      { reach: { optionId: "here_and_telegram" }, freedom: { optionId: "forks" } },
      "uno-work-app",
      "Russian",
    );
    const res = await applyMagicImport({
      client,
      undo,
      mainBotId: "main",
      createdBotIds: ["main", "proj"],
      focusBotId: "proj",
      enabled: new Set(["rules", "skills", "memory", "work"]),
      scan: scan(),
      profile,
      style,
    });
    expect(res.warnings).toEqual([]);
    const main = state.bots.get("main")!;
    expect(main.instruction?.startsWith("Be kind.\n\n## How I work (brought over from Claude Code and Codex)")).toBe(true);
    expect(main.instruction).toContain("- Reply to me in Russian.");
    expect(main.instruction).toContain("ask in Uno and also message me in Telegram");
    expect(state.bots.get("b-old")!.instruction).toBe("Mine.");
    expect([...state.facts.values()].map((f) => f.text)).toEqual([
      "This week's focus: uno-work-app.",
      "Миша — PM-фаундер",
      "Прод — только через ворота",
    ]);
    expect([...state.docs.values()][0]?.title).toBe("Skills from your agents");
    expect(state.order).toEqual(["main", "proj", "b-old"]);

    const result = await undoMagicImport({ client, undo });
    expect(result).toEqual({ undone: 7, failed: 0 });
    expect(state.bots.get("main")!.instruction).toBe("Be kind.");
    expect(state.bots.get("proj")!.instruction).toBe("");
    expect(state.facts.size).toBe(0);
    expect(state.docs.size).toBe(0);
    expect(state.order).toEqual(["b-old"]);
    expect(undo.value).toBeNull();
  });

  it("gives an existing main bot the style as memory instead of editing it", async () => {
    const { client, state } = fakeClient([bot("main", "Mine.")]);
    await applyMagicImport({
      client,
      undo: memoryUndo(),
      mainBotId: "main",
      createdBotIds: [],
      enabled: new Set(),
      scan: null,
      profile: null,
      style: workingStyleFrom({ freedom: { optionId: "ask_first" } }, undefined, "English"),
    });
    expect(state.bots.get("main")!.instruction).toBe("Mine.");
    expect([...state.facts.values()].map((f) => f.text)).toEqual([
      "When you need me, ask in Uno.",
      "Ask me before changing files, running commands that change things, or sending anything.",
      "Reply to me in English.",
    ]);
  });

  it("is repeatable: a second run adds nothing twice and replaces its own section", async () => {
    const { client, state } = fakeClient([bot("main", "Be kind."), bot("proj")]);
    const undo = memoryUndo();
    const run = (freedom: "forks" | "ask_first") =>
      applyMagicImport({
        client,
        undo,
        mainBotId: "main",
        createdBotIds: ["main", "proj"],
        focusBotId: "proj",
        enabled: new Set(["rules", "skills", "memory", "connections"]),
        scan: scan(),
        profile,
        style: workingStyleFrom({ freedom: { optionId: freedom } }, "app", "Russian"),
      });
    await run("forks");
    const firstEntries = undo.value!.entries.length;
    const factsBefore = state.facts.size;
    const docsBefore = state.docs.size;
    await run("forks");
    expect(undo.value!.entries.length).toBe(firstEntries);
    expect(state.facts.size).toBe(factsBefore);
    expect(state.docs.size).toBe(docsBefore);
    expect(state.bots.get("main")!.instruction!.split("## Working with me").length).toBe(2);

    await run("ask_first");
    const main = state.bots.get("main")!.instruction!;
    expect(main.split("## Working with me").length).toBe(2);
    expect(main).toContain("Ask me before changing files");
    expect(main).not.toContain("Ask me only at real forks");
    expect(undo.value!.entries.filter((e) => e.kind === "instruction")).toHaveLength(2);

    await undoMagicImport({ client, undo });
    expect(state.bots.get("main")!.instruction).toBe("Be kind.");
    expect(state.bots.get("proj")!.instruction).toBe("");
    expect(state.facts.size).toBe(0);
    expect(state.docs.size).toBe(0);
  });

  it("gives an existing main bot the rules as a note it reads", async () => {
    const { client, state } = fakeClient([bot("main", "Mine.")]);
    const res = await applyMagicImport({
      client,
      undo: memoryUndo(),
      mainBotId: "main",
      createdBotIds: [],
      enabled: new Set(["rules"]),
      scan: scan(),
      profile,
      style: workingStyleFrom({}, undefined, "English"),
    });
    expect(res.rulesReachBots).toBe(true);
    expect(state.bots.get("main")!.instruction).toBe("Mine.");
    const doc = [...state.docs.values()].find((d) => d.title === "How I work (from your agents)");
    expect(doc?.content).toContain("Ship from release branches.");
  });

  it("notes connections without copying any key", async () => {
    const { client, state } = fakeClient([bot("main")]);
    await applyMagicImport({
      client,
      undo: memoryUndo(),
      mainBotId: "main",
      createdBotIds: ["main"],
      enabled: new Set(["connections"]),
      scan: scan(),
      profile: null,
      style: workingStyleFrom({}, undefined, "English"),
    });
    const text = [...state.facts.values()].map((f) => f.text).join("\n");
    expect(text).toContain("Connections in my coding agents: GitHub, Linear.");
    expect(text).toContain("secure key request");
    expect(text).not.toMatch(/GITHUB_TOKEN|Authorization/);
  });

  it("undo leaves the person's own edits and a bot order they changed", async () => {
    const { client, state } = fakeClient([bot("main", "Be kind."), bot("proj")]);
    const undo = memoryUndo();
    await applyMagicImport({
      client,
      undo,
      mainBotId: "main",
      createdBotIds: ["main"],
      focusBotId: "proj",
      enabled: new Set(),
      scan: null,
      profile: null,
      style: workingStyleFrom({}, undefined, "English"),
    });
    const withEdit = `${state.bots.get("main")!.instruction}\n\nMy own line.`;
    await client.updateBot("main", { instruction: withEdit });
    state.order = ["proj", "main", "b-old"];
    await undoMagicImport({ client, undo });
    expect(state.bots.get("main")!.instruction).toBe("Be kind.\n\nMy own line.");
    expect(state.order).toEqual(["proj", "main", "b-old"]);
  });

  it("a rerun from Settings treats bots set up by the first run as its own", async () => {
    const { client, state } = fakeClient([bot("main", "Be kind.")]);
    const undo = memoryUndo();
    const base = {
      client,
      undo,
      mainBotId: "main",
      scan: scan(),
      profile,
      style: workingStyleFrom({}, undefined, "Russian"),
    };
    await applyMagicImport({ ...base, createdBotIds: ["main"], enabled: new Set(["rules"]) });
    // Second run: "main" now exists before Start, so it is not in createdBotIds.
    await applyMagicImport({
      ...base,
      createdBotIds: [],
      enabled: new Set(["rules"]),
      style: workingStyleFrom({ freedom: { optionId: "ask_first" } }, undefined, "Russian"),
    });
    const text = state.bots.get("main")!.instruction!;
    expect(text.split("## Working with me").length).toBe(2);
    expect(text).toContain("Ask me before changing files");
    expect([...state.docs.values()].some((d) => d.title === "How I work (from your agents)")).toBe(false);
    expect(state.facts.size).toBe(0);
  });

  it("turning rules off on a rerun takes them out of the section", async () => {
    const { client, state } = fakeClient([bot("main")]);
    const undo = memoryUndo();
    const base = {
      client,
      undo,
      mainBotId: "main",
      createdBotIds: ["main"],
      scan: scan(),
      profile,
      style: workingStyleFrom({}, undefined, "English"),
    };
    await applyMagicImport({ ...base, enabled: new Set(["rules"]) });
    expect(state.bots.get("main")!.instruction).toContain("## How I work");
    await applyMagicImport({ ...base, enabled: new Set() });
    expect(state.bots.get("main")!.instruction).not.toContain("## How I work");
    expect(state.bots.get("main")!.instruction).toContain("## Working with me");
  });

  it("leaves a section the person edited alone", async () => {
    const { client, state } = fakeClient([bot("main")]);
    const undo = memoryUndo();
    const base = { client, undo, mainBotId: "main", createdBotIds: ["main"], scan: null, profile: null };
    await applyMagicImport({ ...base, enabled: new Set(), style: workingStyleFrom({}, undefined, "English") });
    const edited = state.bots.get("main")!.instruction!.replace("ask in Uno.", "ask in Uno, briefly.");
    await client.updateBot("main", { instruction: edited });
    await applyMagicImport({
      ...base,
      enabled: new Set(),
      style: workingStyleFrom({ freedom: { optionId: "ask_first" } }, undefined, "English"),
    });
    expect(state.bots.get("main")!.instruction).toBe(edited);
  });

  it("counts things the person already deleted as undone", async () => {
    const { client } = fakeClient([bot("main")]);
    const undo = memoryUndo();
    await applyMagicImport({
      client,
      undo,
      mainBotId: "main",
      createdBotIds: ["main"],
      enabled: new Set(["memory", "skills"]),
      scan: scan(),
      profile,
      style: workingStyleFrom({}, undefined, "English"),
    });
    const gone: MagicImportClient = {
      ...client,
      deleteMemoryFact: async () => {
        throw Object.assign(new Error("Not found"), { status: 404 });
      },
      deleteDoc: async () => {
        throw new Error("HTTP 404: no such doc");
      },
    };
    const r = await undoMagicImport({ client: gone, undo });
    expect(r.failed).toBe(0);
    expect(undo.value).toBeNull();
  });

  it("keeps entries that failed to undo so a retry can finish", async () => {
    const { client } = fakeClient([bot("main")]);
    const undo = memoryUndo();
    await applyMagicImport({
      client,
      undo,
      mainBotId: "main",
      createdBotIds: ["main"],
      enabled: new Set(["memory"]),
      scan: null,
      profile,
      style: workingStyleFrom({}, undefined, "Russian"),
    });
    const flaky: MagicImportClient = {
      ...client,
      deleteMemoryFact: async () => {
        throw new Error("offline");
      },
    };
    const r = await undoMagicImport({ client: flaky, undo });
    expect(r.failed).toBe(2);
    expect(undo.value?.entries.every((e) => e.kind === "fact")).toBe(true);
  });
});

describe("texts", () => {
  it("writes the working style in plain words", () => {
    expect(
      workingStyleSection({ reach: "here", freedom: "forks", languageName: "English", focusProject: "app" }),
    ).toBe(
      [
        "## Working with me",
        "- This week's focus: app.",
        "- When you need me, ask in Uno.",
        "- Do the work yourself. Ask me only at real forks: product choices, money, or risk.",
        "- Reply to me in English.",
      ].join("\n"),
    );
  });

  it("greets in the person's language with the first thing as one tap", () => {
    const ru = welcomeMessage({
      language: "ru",
      personName: "Миша",
      handedOver: 9,
      waiting: ["релиз 0.0.216", "тикет #71"],
      focusProject: "uno-work-app",
      firstThing: "релиз 0.0.216",
      knowsRules: true,
    });
    expect(ru.text).toBe(
      "Привет, Миша. Взял в работу 9 дел и знаю твои правила. Неделя — про uno-work-app. Тебя ждут: релиз 0.0.216; тикет #71.",
    );
    expect(ru.question).toBe("Начнём с «релиз 0.0.216»?");
    const en = welcomeMessage({ language: "en", handedOver: 1, waiting: [], knowsRules: false });
    expect(en.text).toBe("Hi. I’ve picked up 1 thing in progress.");
    expect(en.start).toBe("You pick");
  });
});
