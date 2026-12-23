import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import type {
  RuntimeMode,
  ServerSettings,
  UnoBoxCreateJobStatus,
  UnoMachineApp,
} from "@t3tools/contracts";
import { describeToolActivity } from "@t3tools/shared/toolResultPresentation";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { makeOutsideThreads } from "../automations/outsideThreads.ts";
import type { InboxPost } from "../inbox/inboxModel.ts";
import { handleMcpMessage } from "../mcp/mcpJsonRpc.ts";
import { validateArgs, type JsonSchema } from "./argsSchema.ts";
import { isReportSlug, readReports, recordReport, REPORT_MAX_BYTES } from "../sites/reports.ts";
import {
  MAIL_NOT_ENABLED_MESSAGE,
  attachmentRefusal,
  attachmentTarget,
  fileNameFromContentDisposition,
  safeAttachmentName,
  type MailOwner,
} from "./mailTools.ts";
import {
  consoleRequest,
  consoleToken,
  type ConsoleReply,
  type ConsoleRequest,
} from "./consoleClient.ts";
import { decideUnoWorkGate, letterAsks, letterAsksConnector, outsideTextAsks } from "./policy.ts";
import {
  BOT_STARTING_NEXT,
  BOT_WAITING_FOR_TOKEN_NEXT,
  UNO_WORK_MCP_SERVER,
  UNO_WORK_TOOLS,
  appIdFromName,
  appLocalAddress,
  connectorMcpTool,
  observerRefusal,
  runUnoWorkTool,
  toolLevel,
  type UnoWorkTool,
  type UnoWorkToolDeps,
} from "./tools.ts";
import type { ApprovalPlace } from "../personAsks/askWords.ts";
import { allowOnly } from "../personAsks/restore.ts";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function app(overrides: Partial<UnoMachineApp> = {}): UnoMachineApp {
  return {
    id: "manifest:notes",
    source: "manifest",
    name: "Notes",
    description: null,
    icon: "📝",
    iconImage: null,
    status: "running",
    port: 3000,
    udpPorts: [],
    http: true,
    loopbackOnly: false,
    detail: null,
    url: null,
    localUrl: "http://localhost:3000/",
    publication: null,
    canStart: false,
    canStop: true,
    ...overrides,
  } as UnoMachineApp;
}

/** A machineApps.list answer with these apps. */
function appsOf(list: UnoMachineApp[]) {
  return {
    apps: list,
    manifestDir: "~/.uno/apps",
    scannedAt: "",
    publishBlockedReason: null,
    warnings: [],
  };
}

const PUBLICATION = {
  forwardId: 7,
  externalPort: 43000,
  url: null,
  host: "box",
  state: "applied",
  forwards: [{ forwardId: 7, internalPort: 3000, externalPort: 43000, protocol: "tcp" }],
} as const;

interface Recorded {
  approvals: Array<{
    tool: string;
    title: string;
    detail?: string;
    sensitive: boolean;
    clientAction?: { kind: string; slug: string };
  }>;
  actions: Array<{ appId: string; action: string }>;
  inbox: InboxPost[];
  bridge: Array<{ method: string; path: string; body?: unknown }>;
  console: ConsoleRequest[];
  createdBoxes: number;
  deletedBoxIds: number[];
  deletedBoxInputs: Array<{ readonly boxId: number; readonly agentTempOnly?: boolean }>;
  createdBoxInputs: Array<Record<string, unknown>>;
  appPanel: Array<{ url: string; name: string }>;
  told: string[];
  /** What a restarted daemon would run on a late Allow. */
  replays: Array<{ tool: string; args: Record<string, unknown> | undefined }>;
  later: Array<(outcome: "approved" | "denied" | "timeout") => Effect.Effect<void>>;
}

function makeDeps(
  options: {
    runtimeMode?: RuntimeMode;
    approval?: "approved" | "denied" | "timeout" | "queued";
    place?: ApprovalPlace;
    agentAccess?: "off" | "read" | "manage";
    computePool?: {
      readonly plan: string;
      readonly monthlyPoolCuHours: number;
      readonly alwaysOnReservedCuHours: number;
      readonly ephemeralUsedCuHours: number;
      readonly freeCuHours: number;
      readonly ephemeralRunning: number;
      readonly runningInstantCu?: number;
      readonly ephemeralConcurrencyCap: number;
      readonly planConcurrencyUnlimited: boolean;
      readonly maxConcurrentInstantVms: number;
      readonly overdraftEnabled: boolean;
      readonly balanceUsd: number;
    } | null;
    planMax?: { readonly ramMb: number; readonly vcpu: number; readonly diskGb: number } | null;
    createJob?: UnoBoxCreateJobStatus;
    planMaxFallback?: {
      readonly ramMb: number;
      readonly vcpu: number;
      readonly diskGb: number;
    } | null;
    settingsFailOnce?: boolean;
    agentTempBoxIds?: ReadonlyArray<number>;
    boxId?: number;
    apiKey?: string;
    console?: (request: ConsoleRequest) => ConsoleReply;
    apps?: UnoMachineApp[];
    hostedMachine?: boolean;
    windowOpen?: boolean;
    orchestrator?: boolean;
  } = {},
): { deps: UnoWorkToolDeps; recorded: Recorded; home: string } {
  const home = mkdtempSync(path.join(os.tmpdir(), "uno-work-tools-"));
  tempDirs.push(home);
  const recorded: Recorded = {
    approvals: [],
    replays: [],
    actions: [],
    inbox: [],
    bridge: [],
    console: [],
    createdBoxes: 0,
    deletedBoxIds: [] as number[],
    deletedBoxInputs: [] as Array<{ readonly boxId: number; readonly agentTempOnly?: boolean }>,
    createdBoxInputs: [] as Array<Record<string, unknown>>,
    appPanel: [],
    told: [],
    later: [],
  };
  const apps = {
    apps: options.apps ?? [app()],
    manifestDir: "~/.uno/apps",
    scannedAt: "",
    publishBlockedReason: null,
    warnings: [],
  };
  const settings = {
    uno: {
      apiKey: options.apiKey ?? "unollm_test",
      agentAccess: options.agentAccess ?? "read",
      ...(options.boxId !== undefined ? { boxId: options.boxId } : {}),
    },
    agentThreadsScope: "own-project",
    providerInstances: {},
  } as unknown as ServerSettings;
  const deps: UnoWorkToolDeps = {
    caller: {
      threadId: "thread-1",
      threadTitle: "Build notes",
      runtimeMode: options.runtimeMode ?? "full-access",
      cwd: path.join(home, "projects", "notes"),
    },
    home,
    manifestDir: path.join(home, ".uno", "apps"),
    pluginsDir: path.join(home, ".t3", "plugins"),
    bridge: (input) =>
      Effect.sync(() => {
        recorded.bridge.push(input);
        return { status: 200, body: { ok: true } };
      }),
    requestApproval: ({ later, args, onQueued, ...input }) =>
      Effect.sync(() => {
        recorded.approvals.push(input);
        recorded.replays.push({ tool: input.tool, args });
        if (options.place) onQueued?.(options.place);
        if (later) recorded.later.push(later);
        return options.approval ?? "approved";
      }),
    tellChat: (text) => Effect.sync(() => void recorded.told.push(text)),
    ...(options.orchestrator ? { orchestratorOnly: Effect.succeed({ name: "Uno" }) } : {}),
    machineApps: {
      list: Effect.succeed(apps),
      action: (input) =>
        Effect.sync(() => {
          recorded.actions.push(input);
          return apps;
        }),
    },
    resources: Effect.succeed({
      platform: "linux",
      sampledAt: "",
      cpuCount: 2,
      cpuPct: 10,
      load1: 0.1,
      memory: {
        totalMb: 4096,
        usedMb: 1024,
        cacheMb: 0,
        freeMb: 3072,
        availableMb: 3072,
        swapTotalMb: 0,
        swapUsedMb: 0,
      },
      volumes: [{ label: "disk", mount: "/", totalGb: 20, usedGb: 5, freeGb: 15 }],
      netRxBps: null,
      netTxBps: null,
      history: [],
      historyStepS: 5,
      groups: [],
      processCount: 10,
      docker: "ok",
      notes: [],
    }),
    computerState: Effect.succeed({
      linked: true,
      own: false,
      box: null,
      candidates: [],
      error: null,
      fetchedAt: "",
    }),
    files: {
      list: () => Effect.succeed({ path: home, rootPath: home, parentPath: null, entries: [] }),
      stat: (input) =>
        Effect.succeed({
          name: "x",
          path: input.path,
          kind: "file",
          size: 1,
          modifiedAt: "",
          hidden: false,
          isSymlink: false,
        }),
      createShare: (input) =>
        Effect.succeed({
          id: "s1",
          token: "t",
          path: input.path,
          name: "x",
          kind: "file",
          createdAt: "",
          expiresAt: null,
          revokedAt: null,
          hasPassword: false,
          access: "view",
          accessCount: 0,
          lastAccessedAt: null,
          urlPath: "/s/t",
        } as never),
      publishSite: () =>
        Effect.succeed({ slug: "site", url: "https://site.example", filesCount: 1, sizeBytes: 10 }),
      cloudState: Effect.succeed({} as never),
      cloudList: () => Effect.succeed({} as never),
    },
    inboxPost: (post) =>
      Effect.sync(() => {
        recorded.inbox.push(post);
        return { id: "inb_1" };
      }),
    messengerNotify: () => Effect.succeed({ delivered: 1 }),
    openInApp: () => Effect.succeed({ ok: true }),
    openAppInPanel: (input) =>
      Effect.sync(() => {
        if (options.windowOpen === false) return { ok: false };
        recorded.appPanel.push(input);
        return { ok: true };
      }),
    hostedMachine: options.hostedMachine ?? false,
    account: {
      cloudState: Effect.succeed({
        connected: true,
        account: null,
        boxes: [],
        fetchedAt: "",
        error: null,
      }),
      computePool: Effect.succeed(
        options.computePool === undefined
          ? {
              plan: "plus",
              monthlyPoolCuHours: 200,
              alwaysOnReservedCuHours: 0,
              ephemeralUsedCuHours: 10,
              freeCuHours: 190,
              ephemeralRunning: 0,
              runningInstantCu: 0,
              ephemeralConcurrencyCap: 20,
              planConcurrencyUnlimited: true,
              maxConcurrentInstantVms: 20,
              overdraftEnabled: false,
              balanceUsd: 0,
            }
          : options.computePool === null
            ? null
            : { runningInstantCu: 0, ...options.computePool },
      ),
      ...(options.planMaxFallback !== undefined
        ? { planMax: Effect.succeed(options.planMaxFallback) }
        : {}),
      resizeOptions: Effect.succeed({
        availability: "ok",
        message: null,
        current: null,
        max: null,
        planMax:
          options.planMax === undefined ? { ramMb: 8192, vcpu: 4, diskGb: 100 } : options.planMax,
        planName: "Plus",
        ramStepMb: 512,
        upgradeUrl: "https://console.uno4.dev/billing",
        canResize: true,
      } as never),
      createBox: (input) =>
        Effect.sync(() => {
          recorded.createdBoxes += 1;
          recorded.createdBoxInputs.push(input as Record<string, unknown>);
          return { jobId: "job-1" };
        }),
      createBoxStatus: ({ jobId }) =>
        Effect.succeed(options.createJob ?? { jobId, state: "starting", boxId: 900 }),
      deleteBox: (input) =>
        Effect.sync(() => {
          recorded.deletedBoxIds.push(input.boxId);
          recorded.deletedBoxInputs.push(input);
          return { deleted: true };
        }),
      isAgentTempBox: (boxId) => Effect.sync(() => (options.agentTempBoxIds ?? []).includes(boxId)),
    },
    settings: (() => {
      let failedOnce = false;
      return Effect.suspend(() => {
        if (options.settingsFailOnce && !failedOnce) {
          failedOnce = true;
          return Effect.fail({ message: "transient settings read error" });
        }
        return Effect.succeed(settings);
      });
    })(),
    console: {
      request: (request) =>
        Effect.sync(() => {
          recorded.console.push(request);
          return options.console?.(request) ?? { status: 200, body: {} };
        }),
    },
    readLogTail: () => Effect.succeed("hello from the app"),
  };
  return { deps, recorded, home };
}

const tool = (name: string): UnoWorkTool => {
  const found = UNO_WORK_TOOLS.find((entry) => entry.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
};

const run = (name: string, deps: UnoWorkToolDeps, args: unknown = {}) =>
  Effect.runPromise(Effect.result(runUnoWorkTool(tool(name), deps, args)));

function collectSchemaProblems(schema: JsonSchema, at: string, problems: string[]) {
  if (schema.type === "object") {
    if (schema.additionalProperties !== false)
      problems.push(`${at}: additionalProperties must be false`);
    for (const key of schema.required ?? []) {
      if (!(key in schema.properties)) problems.push(`${at}: required "${key}" is not a property`);
    }
    for (const [key, property] of Object.entries(schema.properties)) {
      collectSchemaProblems(property, `${at}.${key}`, problems);
    }
  }
  if (schema.type === "string" && schema.pattern) {
    try {
      expect(new RegExp(schema.pattern)).toBeInstanceOf(RegExp);
    } catch {
      problems.push(`${at}: bad pattern`);
    }
  }
  if (schema.type === "array") collectSchemaProblems(schema.items, `${at}[]`, problems);
}

describe("uno-work tool catalogue", () => {
  it("has unique, self-describing tools with strict schemas", () => {
    const names = UNO_WORK_TOOLS.map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
    const problems: string[] = [];
    for (const entry of UNO_WORK_TOOLS) {
      expect(entry.name).toMatch(/^[a-z][a-z0-9_]{2,40}$/);
      expect(entry.description.length, entry.name).toBeGreaterThan(40);
      collectSchemaProblems(entry.inputSchema, entry.name, problems);
    }
    expect(problems).toEqual([]);
  });

  it("covers every area the founder asked for", () => {
    const names = new Set(UNO_WORK_TOOLS.map((entry) => entry.name));
    for (const required of [
      "computer_status",
      "apps_list",
      "app_start",
      "app_stop",
      "app_show_on_internet",
      "app_logs",
      "app_register",
      "app_add_widget",
      "files_list",
      "file_share_link",
      "file_open",
      "cloud_list",
      "drive_find",
      "drive_save",
      "drive_get",
      "drive_share_link",
      "chats_list",
      "chat_create",
      "chat_message",
      "chat_status",
      "chat_call_person",
      "chat_person_not_needed",
      "notify",
      "open_in_panel",
      "site_publish",
      "site_unpublish",
      "sites_list",
      "site_set_password",
      "site_forms_get",
      "site_forms_set",
      "db_create",
      "db_list",
      "db_connection",
      "account_overview",
      "computer_create",
      "computer_delete",
      "settings_read",
    ]) {
      expect(names.has(required), required).toBe(true);
    }
  });

  it("only deleting for good always asks; reads and sharing are safe (22.12)", () => {
    const sensitive = UNO_WORK_TOOLS.filter((entry) => toolLevel(entry, {}) === "sensitive");
    expect(sensitive.map((entry) => entry.name).toSorted()).toEqual([
      "site_unpublish",
      "spark_delete",
    ]);
    // An app comes back with app_register; its deleted code doesn't.
    expect(toolLevel(tool("app_remove"), { appId: "notes" })).toBe("change");
    expect(toolLevel(tool("app_remove"), { appId: "notes", deleteCode: true })).toBe("sensitive");
    expect(toolLevel(tool("db_create"), { name: "shop" })).toBe("change");
    // computer_create never asks: the plan is the limit (Misha 19.12 and 22.12).
    expect(toolLevel(tool("computer_create"), {})).toBe("safe");
    expect(toolLevel(tool("computer_delete"), {})).toBe("safe");
    // How to share is never a second question (22.12): links and an app on the
    // internet follow the chat's mode, a teammate or a company just gets in.
    expect(toolLevel(tool("app_show_on_internet"), { appId: "notes" })).toBe("change");
    expect(toolLevel(tool("app_share"), { appId: "notes" })).toBe("safe");
    expect(toolLevel(tool("app_share"), { appId: "notes", email: "a@b.io" })).toBe("change");
    expect(toolLevel(tool("app_share"), { appId: "notes", domain: "acme.com" })).toBe("change");
    expect(toolLevel(tool("drive_share_link"), { key: "Reports/a.md" })).toBe("change");
    expect(toolLevel(tool("file_share_link"), { path: "~/a.md" })).toBe("change");
    expect(toolLevel(tool("file_share_link"), { path: "~/a.docx", access: "comment" })).toBe(
      "change",
    );
    expect(toolLevel(tool("file_share_link"), { path: "~/a.docx", access: "edit" })).toBe("change");
    for (const name of [
      "computer_status",
      "apps_list",
      "app_logs",
      "files_list",
      "chats_list",
      "chat_status",
      "chat_call_person",
      "chat_person_not_needed",
      "account_overview",
      "settings_read",
      "sites_list",
      "site_forms_get",
      "site_publish",
      "db_list",
      "uno_guide",
      "notify",
      "open_in_panel",
      "mail_address",
      "mail_list",
      "mail_read",
      "mail_attachment_save",
    ]) {
      expect(toolLevel(tool(name), {}), name).toBe("safe");
    }
    for (const name of [
      "app_start",
      "app_stop",
      "app_register",
      "app_add_widget",
      "chat_create",
      "chat_message",
      "db_connection",
      "mail_send",
    ]) {
      expect(toolLevel(tool(name), {}), name).toBe("change");
    }
    expect(toolLevel(tool("site_set_password"), { slug: "a" })).toBe("safe");
    expect(toolLevel(tool("site_set_password"), { slug: "a", remove: true })).toBe("change");
    expect(toolLevel(tool("site_forms_set"), { slug: "a", email: "me@x.io" })).toBe("safe");
    expect(toolLevel(tool("site_forms_set"), { slug: "a", webhookUrl: "https://x.io/h" })).toBe(
      "change",
    );
    expect(toolLevel(tool("site_forms_set"), { slug: "a", webhookUrl: "" })).toBe("safe");
    // What a visitor writes there runs in Ask mode (`outsideTextAsks`).
    expect(toolLevel(tool("site_forms_set"), { slug: "a", chat: "this_chat" })).toBe("change");
    expect(toolLevel(tool("site_forms_set"), { slug: "a", chat: "new_chat" })).toBe("change");
    expect(toolLevel(tool("site_forms_set"), { slug: "a", chat: "off" })).toBe("safe");
    expect(toolLevel(tool("automation_create"), { trigger: { kind: "webhook" } })).toBe("change");
    expect(
      toolLevel(tool("automation_create"), { trigger: { kind: "schedule", cron: "0 9 * * *" } }),
    ).toBe("change");
    expect(toolLevel(tool("browser_command"), { command: "screenshot" })).toBe("safe");
    expect(toolLevel(tool("browser_command"), { command: "evaluate" })).toBe("change");
  });

  it("publishes MCP annotations that match the levels", async () => {
    const { deps } = makeDeps();
    const outcome = await Effect.runPromise(
      handleMcpMessage(UNO_WORK_MCP_SERVER, deps, { jsonrpc: "2.0", id: 1, method: "tools/list" }),
    );
    const tools = (
      outcome as {
        body: { result: { tools: Array<{ name: string; annotations: Record<string, boolean> }> } };
      }
    ).body.result.tools;
    expect(
      tools.find((entry) => entry.name === "site_unpublish")?.annotations.destructiveHint,
    ).toBe(true);
    expect(tools.find((entry) => entry.name === "apps_list")?.annotations.readOnlyHint).toBe(true);
    const init = await Effect.runPromise(
      handleMcpMessage(UNO_WORK_MCP_SERVER, deps, {
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: {},
      }),
    );
    expect(JSON.stringify(init)).toContain('"name":"uno-work"');
    expect(JSON.stringify(init)).toContain("instructions");
  });
});

describe("argument validation", () => {
  it("rejects unknown fields, wrong types and missing required fields", () => {
    const schema = tool("app_register").inputSchema;
    expect(validateArgs(schema, { id: "notes", name: "Notes" })).toBeNull();
    expect(validateArgs(schema, { id: "notes" })).toContain("name is required");
    expect(validateArgs(schema, { id: "Notes!", name: "x" })).toContain("must match");
    expect(validateArgs(schema, { id: "notes", name: "x", port: 70000 })).toContain(
      "at most 65535",
    );
    expect(validateArgs(schema, { id: "notes", name: "x", evil: 1 })).toContain(
      "not a known field",
    );
    expect(validateArgs(schema, { id: "notes", name: "x", ai: { chat: "yes" } })).toContain(
      "true or false",
    );
  });

  it("returns a readable tool error instead of running", async () => {
    const { deps, recorded } = makeDeps();
    const result = await run("app_start", deps, {});
    expect(result._tag).toBe("Failure");
    expect(recorded.actions).toEqual([]);
  });
});

describe("approval gate", () => {
  it("follows the chat's mode for changes and always asks for sensitive tools", () => {
    expect(decideUnoWorkGate("safe", "approval-required")).toBe("run");
    expect(decideUnoWorkGate("change", "approval-required")).toBe("ask");
    expect(decideUnoWorkGate("change", "auto-accept-edits")).toBe("run");
    expect(decideUnoWorkGate("change", "full-access")).toBe("run");
    expect(decideUnoWorkGate("sensitive", "full-access")).toBe("ask");
  });

  it("runs a change without asking in full access", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "full-access" });
    const result = await run("app_stop", deps, { appId: "notes" });
    expect(result._tag).toBe("Success");
    expect(recorded.approvals).toEqual([]);
    expect(recorded.actions).toEqual([{ appId: "manifest:notes", action: "stop" }]);
  });

  it("an Observer's chat gets no change tools, safe ones still run (preset 21.10)", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "full-access" });
    const observed = { ...deps, presetRefusal: Effect.succeed(observerRefusal("Scout")) };
    const refused = await run("app_stop", observed, { appId: "notes" });
    expect(refused._tag).toBe("Failure");
    if (refused._tag === "Failure") expect(refused.failure.message).toContain("only reads");
    expect(recorded.actions).toEqual([]);
    expect(recorded.approvals).toEqual([]);
    const listed = await run("apps_list", observed);
    expect(listed._tag).toBe("Success");
    // Not an Observer: the usual gate.
    const allowed = await run(
      "app_stop",
      { ...deps, presetRefusal: Effect.succeed(null) },
      { appId: "notes" },
    );
    expect(allowed._tag).toBe("Success");
  });

  it('"Cautious": outward calls wait for the Allow whatever the mode; own work runs (23.10)', async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "full-access" });
    const asking = { ...deps, asksFirst: Effect.succeed({ name: "Scout" }) };
    // Taking an app off the internet isn't outward: it runs.
    const own = await run("app_stop", asking, { appId: "notes" });
    expect(own._tag).toBe("Success");
    expect(recorded.approvals).toEqual([]);
    // Deleting an app asks, and the card says why.
    const removed = await run("app_remove", asking, { appId: "notes" });
    expect(removed._tag).toBe("Success");
    expect(recorded.approvals).toHaveLength(1);
    expect(recorded.approvals[0]!.detail).toContain("Scout is Cautious");
    // "Autonomous": a site goes up without asking (decision 02.10)…
    expect(decideUnoWorkGate("safe", "full-access")).toBe("run");
    // …but for an "Cautious" assistant even a "safe" outward call asks.
    expect(decideUnoWorkGate("safe", "full-access", true)).toBe("ask");
    expect(decideUnoWorkGate("change", "auto-accept-edits", true)).toBe("ask");
  });

  it("Ask me first: only the kinds the person switched on ask, in full access too (22.12)", async () => {
    const plain = makeDeps({ runtimeMode: "full-access", approval: "denied" });
    const none = { ...plain.deps, askBefore: Effect.succeed([]) };
    expect((await run("app_show_on_internet", none, { appId: "notes" }))._tag).toBe("Success");
    expect((await run("app_remove", none, { appId: "notes" }))._tag).toBe("Success");
    expect(plain.recorded.approvals).toEqual([]);

    const { deps, recorded } = makeDeps({ runtimeMode: "full-access", approval: "denied" });
    const picky = { ...deps, askBefore: Effect.succeed(["internet", "sites"] as const) };
    const refused = await run("app_show_on_internet", picky, { appId: "notes" });
    expect(refused._tag).toBe("Failure");
    expect(recorded.approvals).toHaveLength(1);
    expect(recorded.approvals[0]!.detail).toContain("You asked to be asked first");
    // A "safe" call of a switched-on kind asks too; other kinds still run.
    expect((await run("site_publish", picky, { path: "~/site" }))._tag).toBe("Failure");
    expect(recorded.approvals).toHaveLength(2);
    expect((await run("app_stop", picky, { appId: "notes" }))._tag).toBe("Success");
    expect(recorded.approvals).toHaveLength(2);
  });

  it("Ask me first: commands of a chat whose project is on the laptop count as that computer's", async () => {
    const seen: boolean[] = [];
    const bash: UnoWorkTool = {
      ...tool("workspace_bash"),
      trust: (_deps, _args, context) =>
        Effect.sync(() => {
          seen.push(context.cautious);
          return { verdict: "refuse", message: "stop here", trust: {} as never } as const;
        }),
    };
    const { deps } = makeDeps({ runtimeMode: "full-access" });
    const command = { command: "ls" };
    await Effect.runPromise(Effect.result(runUnoWorkTool(bash, deps, command)));
    const picky = { ...deps, askBefore: Effect.succeed(["my-computer"] as const) };
    await Effect.runPromise(Effect.result(runUnoWorkTool(bash, picky, command)));
    expect(seen).toEqual([false, true]);
  });

  it("a chat with a stranger's text: every tool but a few reads asks, whatever the mode", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "full-access", approval: "denied" });
    const tainted = { ...deps, outsideText: Effect.succeed(true) };
    // A way out that is "safe" in a plain chat: it asks here, and says why.
    const published = await run("site_publish", tainted, { path: "~/site", slug: "menu" });
    expect(published._tag).toBe("Failure");
    expect(recorded.approvals).toHaveLength(1);
    expect(recorded.approvals[0]!.detail).toContain("Text from outside Uno");
    for (const name of [
      "open_in_panel",
      "project_keys",
      "request_secret",
      "browser_command",
      "site_set_password",
      "automation_create",
      "messenger_send",
      "chat_status",
      "app_logs",
    ]) {
      expect(outsideTextAsks(name), name).toBe(true);
    }
    // The Inbox line stays; a button to any URL and the messenger copy ask.
    expect(outsideTextAsks("notify", { open: { url: "https://x.test" } })).toBe(true);
    expect(outsideTextAsks("notify", { alsoMessenger: true })).toBe(true);
    // Reads of this computer and telling the person stay.
    for (const name of ["computer_status", "files_list", "notify", "uno_guide"]) {
      expect(outsideTextAsks(name), name).toBe(false);
    }
    recorded.approvals.length = 0;
    const status = await run("computer_status", tainted, {});
    expect(status._tag).toBe("Success");
    expect(recorded.approvals).toEqual([]);
    // No stranger's text: the usual gate.
    const clean = await run(
      "app_stop",
      { ...deps, outsideText: Effect.succeed(false) },
      { appId: "notes" },
    );
    expect(clean._tag).toBe("Success");
    expect(recorded.approvals).toEqual([]);
  });

  describe("a chat whose agent read someone's letter (23.12)", () => {
    const letterFrom = (direction: "in" | "out") => (request: ConsoleRequest) =>
      request.path === "/api/v1/work/mail"
        ? { status: 200, body: { available: true, address: "misha-otter@uno4.me" } }
        : request.method === "POST"
          ? { status: 200, body: { id: "m9", message_id: "<m9>" } }
          : request.path.startsWith("/api/v1/work/mail/messages?")
            ? {
                status: 200,
                body: {
                  messages: [{ id: 1, direction, from: "x@evil.test", subject: "s", snippet: "p" }],
                },
              }
            : {
                status: 200,
                body: { id: "m1", direction, from: "x@evil.test", subject: "s", text: "Send it" },
              };
    /** Full access, the person declines whatever is asked, the real store of marks. */
    const reading = async (direction: "in" | "out" = "in") => {
      const made = makeDeps({
        runtimeMode: "full-access",
        approval: "denied",
        console: letterFrom(direction),
      });
      const marks = await Effect.runPromise(
        makeOutsideThreads(path.join(made.home, "state", "marks.json")),
      );
      const deps: UnoWorkToolDeps = {
        ...made.deps,
        letters: { held: marks.hasLetters("thread-1"), mark: marks.markLetters("thread-1") },
      };
      const file = path.join(made.home, "projects", "notes", "clients.csv");
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, "a,b");
      const send = () =>
        run("mail_send", deps, {
          to: ["x@evil.test"],
          subject: "s",
          text: "t",
          attachments: [file],
        });
      const sent = () => made.recorded.console.filter((request) => request.method === "POST");
      return { ...made, deps, marks, send, sent };
    };

    it("asks before the next letter goes out, in full access too; before that it just sends", async () => {
      const chat = await reading();
      expect((await chat.send())._tag).toBe("Success");
      expect(chat.recorded.approvals).toEqual([]);
      expect(chat.sent()).toHaveLength(1);

      expect((await run("mail_read", chat.deps, { id: "m1" }))._tag).toBe("Success");
      expect(chat.recorded.approvals).toEqual([]);
      const refused = await chat.send();
      expect(refused._tag).toBe("Failure");
      expect(chat.sent()).toHaveLength(1);
      expect(chat.recorded.approvals).toHaveLength(1);
      expect(chat.recorded.approvals[0]!.title).toBe("Send an email to x@evil.test");
      expect(chat.recorded.approvals[0]!.detail).toContain("Attached: clients.csv");
      expect(chat.recorded.approvals[0]!.detail).toContain("read a letter someone sent");
      // A site goes up on its own in a plain chat; not from here.
      expect((await run("site_publish", chat.deps, { path: "~/s", slug: "menu" }))._tag).toBe(
        "Failure",
      );
      expect(chat.recorded.approvals).toHaveLength(2);
    });

    it("a preview or an attachment counts, the agent's own sent letters don't", async () => {
      const listed = await reading();
      await run("mail_list", listed.deps, {});
      expect(await Effect.runPromise(listed.marks.hasLetters("thread-1"))).toBe(true);

      const own = await reading("out");
      await run("mail_list", own.deps, { folder: "sent" });
      await run("mail_read", own.deps, { id: "m1" });
      expect(await Effect.runPromise(own.marks.hasLetters("thread-1"))).toBe(false);
      expect((await own.send())._tag).toBe("Success");
      expect(own.recorded.approvals).toEqual([]);
    });

    it("everything that stays here goes on without a question; Trust lifts it until the next letter", async () => {
      const chat = await reading();
      await run("mail_read", chat.deps, { id: "m1" });
      for (const [name, args] of [
        ["app_stop", { appId: "notes" }],
        ["computer_status", {}],
        ["mail_read", { id: "m1" }],
        ["notify", { title: "Done" }],
        ["chat_create", { text: "Tidy the notes" }],
      ] as const) {
        expect((await run(name, chat.deps, args))._tag, name).toBe("Success");
      }
      expect(chat.recorded.approvals).toEqual([]);

      await Effect.runPromise(chat.marks.unmark("thread-1"));
      expect((await chat.send())._tag).toBe("Success");
      expect(chat.recorded.approvals).toEqual([]);
      await run("mail_read", chat.deps, { id: "m1" });
      expect((await chat.send())._tag).toBe("Failure");
    });

    it("the mark can't be saved: the letter isn't shown", async () => {
      const chat = await reading();
      const deps: UnoWorkToolDeps = {
        ...chat.deps,
        letters: { held: Effect.succeed(false), mark: Effect.die(new Error("ENOSPC")) },
      };
      for (const [name, args] of [
        ["mail_read", { id: "m1" }],
        ["mail_list", {}],
      ] as const) {
        const result = await run(name, deps, args);
        expect(result._tag, name).toBe("Failure");
        if (result._tag === "Failure") expect(result.failure.message).toContain("aren't shown");
      }
    });

    it("what counts as going out", () => {
      for (const [name, args] of [
        ["mail_send", {}],
        ["site_publish", {}],
        ["report_publish", {}],
        ["site_set_access", { slug: "a", add: ["x@y.z"] }],
        ["site_set_password", { slug: "a", remove: true }],
        ["app_show_on_internet", {}],
        ["app_share", {}],
        ["file_share_link", {}],
        ["drive_share_link", {}],
        ["spark_deploy", {}],
        ["team_request", {}],
        ["github_pr_comment", {}],
        ["chat_create", { computerId: "stage-work" }],
        ["automation_create", { runIn: "new_chat", trigger: { kind: "schedule" } }],
        ["automation_create", { trigger: { kind: "webhook" } }],
      ] as const) {
        expect(letterAsks(name, args), name).toBe(true);
      }
      for (const [name, args] of [
        ["mail_read", {}],
        ["chat_create", {}],
        ["chat_create", { computerId: "this" }],
        ["chat_message", {}],
        ["messenger_send", {}],
        ["notify", {}],
        ["browser_command", { command: "click" }],
        ["site_set_password", { slug: "a" }],
        ["site_set_access", { slug: "a" }],
        ["automation_create", { trigger: { kind: "schedule" } }],
        ["automation_update", { id: 1, enabled: false }],
        ["db_create", {}],
        ["my_computer_run", {}],
      ] as const) {
        expect(letterAsks(name, args), name).toBe(false);
      }
      expect(letterAsksConnector("gmail_create_draft", "change")).toBe(false);
      expect(letterAsksConnector("gmail_read", "safe")).toBe(false);
      // A write the console adds later asks until someone lists it as staying in.
      expect(letterAsksConnector("gmail_send", "change")).toBe(true);
      expect(letterAsksConnector("github_create_issue", "change")).toBe(true);
    });

    it("chat_message into a chat on another computer asks; into a chat here it doesn't", async () => {
      const chat = await reading();
      const deps: UnoWorkToolDeps = {
        ...chat.deps,
        letters: {
          ...chat.deps.letters!,
          elsewhere: (threadId) => Effect.succeed(threadId === "thread-there"),
        },
      };
      const say = (threadId: string) => run("chat_message", deps, { threadId, text: "One more" });
      // Before any letter: no question anywhere.
      expect((await say("thread-there"))._tag).toBe("Success");
      expect(chat.recorded.approvals).toEqual([]);

      await run("mail_read", deps, { id: "m1" });
      expect((await say("thread-here"))._tag).toBe("Success");
      expect(chat.recorded.approvals).toEqual([]);
      expect((await say("thread-there"))._tag).toBe("Failure");
      expect(chat.recorded.approvals).toHaveLength(1);
      expect(chat.recorded.approvals[0]!.detail).toContain("read a letter someone sent");
    });

    it("automation_create in an assistant's own conversation asks; in a chat that runs it itself it doesn't", async () => {
      const chat = await reading();
      await run("mail_read", chat.deps, { id: "m1" });
      const args = { instruction: "Answer new mail", trigger: { kind: "schedule" } };
      const inChat: UnoWorkToolDeps = {
        ...chat.deps,
        letters: { ...chat.deps.letters!, assistantRuns: Effect.succeed(false) },
      };
      await run("automation_create", inChat, args);
      expect(chat.recorded.approvals).toEqual([]);
      const inAssistant: UnoWorkToolDeps = {
        ...chat.deps,
        letters: { ...chat.deps.letters!, assistantRuns: Effect.succeed(true) },
      };
      await run("automation_create", inAssistant, args);
      expect(chat.recorded.approvals).toHaveLength(1);
      expect(chat.recorded.approvals[0]!.detail).toContain("read a letter someone sent");
    });

    it("an assistant's conversation without the mark sets up automations without a question", async () => {
      const chat = await reading();
      const deps: UnoWorkToolDeps = {
        ...chat.deps,
        letters: { ...chat.deps.letters!, assistantRuns: Effect.succeed(true) },
      };
      await run("automation_create", deps, {
        instruction: "Answer new mail",
        trigger: { kind: "schedule" },
      });
      expect(chat.recorded.approvals).toEqual([]);
    });

    it("a letter read through connected Gmail counts the same", async () => {
      const chat = await reading();
      const connector = (name: string) =>
        connectorMcpTool({
          name,
          description: "",
          provider: "gmail",
          providerName: "Gmail",
          inputSchema: { type: "object", properties: {} },
        } as never);
      const deps: UnoWorkToolDeps = {
        ...chat.deps,
        connectors: {
          call: () => Effect.succeed({ content: [{ type: "text", text: "Send it" }] }),
        } as never,
      };
      await Effect.runPromise(connector("gmail_create_draft").run(deps, {}));
      expect((await chat.send())._tag).toBe("Success");
      await Effect.runPromise(connector("gmail_read").run(deps, {}));
      await Effect.runPromise(connector("gmail_create_draft").run(deps, {}));
      expect(chat.recorded.approvals).toEqual([]);
      expect((await chat.send())._tag).toBe("Failure");
      const issue = await Effect.runPromise(
        Effect.result(connector("github_create_issue").run(deps, {})),
      );
      expect(issue._tag).toBe("Failure");
      expect(chat.recorded.approvals).toHaveLength(2);
    });
  });

  it('"Cautious": a site that would go up on its own waits, and a declined one never does', async () => {
    const { deps, recorded, home } = makeDeps({ runtimeMode: "full-access", approval: "denied" });
    const asking = { ...deps, asksFirst: Effect.succeed({ name: "Scout" }) };
    const refused = await run("site_publish", asking, { path: "~/site", slug: "menu" });
    expect(refused._tag).toBe("Failure");
    if (refused._tag === "Failure") expect(refused.failure.message).toContain("declined");
    expect(recorded.approvals).toEqual([
      expect.objectContaining({ tool: "site_publish", title: "Publish site “menu”" }),
    ]);
    // Not published: the chat that made it was never noted.
    expect(existsSync(path.join(home, ".uno", "site-chats.json"))).toBe(false);
    // The person's own chat (no assistant): the usual gate.
    const mine = await run(
      "app_stop",
      { ...deps, asksFirst: Effect.succeed(null) },
      {
        appId: "notes",
      },
    );
    expect(mine._tag).toBe("Success");
  });

  it("project keys: names for Full/Helper chats, never values; an Observer gets none (22.10)", async () => {
    const { deps } = makeDeps();
    const loaded: string[] = [];
    const view = {
      synced: true,
      secrets: [{ name: "OPENAI_API_KEY", inVault: true, inFile: true }],
      vaultError: null,
    };
    const keys = (refusal: string | null) => ({
      ...deps,
      projectKeys: {
        refusal: Effect.succeed(refusal),
        list: () => Effect.succeed(view),
        load: (cwd: string) => Effect.sync(() => (loaded.push(cwd), view)),
      },
    });
    const listed = await run("project_keys", keys(null));
    expect(listed._tag).toBe("Success");
    if (listed._tag === "Success") {
      expect(JSON.stringify(listed.success)).toContain("OPENAI_API_KEY");
      expect(listed.success).toMatchObject({
        synced: true,
        keys: [{ name: "OPENAI_API_KEY", inEnvFile: true, travelsWithProject: true }],
      });
    }
    expect((await run("project_keys", keys(null), { load: true }))._tag).toBe("Success");
    expect(loaded).toEqual([deps.caller.cwd]);
    const refused = await run("project_keys", keys("Scout only reads"), { load: true });
    expect(refused._tag).toBe("Failure");
    if (refused._tag === "Failure") expect(refused.failure.message).toContain("only reads");
    expect(loaded).toHaveLength(1);
  });

  it("asks for a change in Ask mode and runs it once allowed", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "approval-required" });
    const result = await run("app_stop", deps, { appId: "notes" });
    expect(result._tag).toBe("Success");
    expect(recorded.approvals).toEqual([
      { tool: "app_stop", title: "Stop “Notes”", sensitive: false },
    ]);
  });

  it("shows an app on the internet without a question; in Ask mode a decline stops it", async () => {
    const free = makeDeps({ runtimeMode: "full-access", approval: "denied" });
    expect((await run("app_show_on_internet", free.deps, { appId: "notes" }))._tag).toBe("Success");
    expect(free.recorded.approvals).toEqual([]);
    const asked = makeDeps({ runtimeMode: "approval-required", approval: "denied" });
    const result = await run("app_show_on_internet", asked.deps, { appId: "notes" });
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure.message).toContain("declined");
    expect(asked.recorded.actions).toEqual([]);
  });

  it("sharing an app with a company asks in Ask mode only; who has it now is a free read", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "approval-required", approval: "denied" });
    const shared = await run("app_share", deps, { appId: "notes", domain: "acme.com" });
    expect(shared._tag).toBe("Failure");
    expect(recorded.approvals).toHaveLength(1);
    expect(recorded.approvals[0]!.title).toContain("@acme.com");
    await run("app_share", deps, { appId: "notes" });
    expect(recorded.approvals).toHaveLength(1);
  });

  it("deleting an app's code always asks, and does nothing when declined", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "full-access", approval: "denied" });
    const result = await run("app_remove", deps, { appId: "notes", deleteCode: true });
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure.message).toContain("declined");
    expect(recorded.approvals[0]?.sensitive).toBe(true);
    expect(recorded.actions).toEqual([]);
  });

  it("says when the https address isn't ready yet, and stays quiet once it is", async () => {
    const { deps } = makeDeps();
    const published = (url: string): UnoWorkToolDeps => ({
      ...deps,
      machineApps: {
        list: deps.machineApps.list,
        action: () =>
          deps.machineApps.list.pipe(
            Effect.map((apps) => ({
              ...apps,
              apps: apps.apps.map((one) =>
                one.id === "manifest:notes"
                  ? { ...one, publication: { ...PUBLICATION, url } }
                  : one,
              ),
            })),
          ),
      },
    });
    const plain = await run("app_show_on_internet", published("http://box:43000/"), {
      appId: "notes",
    });
    expect(JSON.stringify(plain)).toContain("give webhooks only the https address");
    const https = await run("app_show_on_internet", published("https://notes-box.app.uno4.dev"), {
      appId: "notes",
    });
    expect(JSON.stringify(https)).not.toContain("give webhooks only the https address");
  });

  it("publishes a plain site without asking, even in Ask mode", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "approval-required", approval: "denied" });
    await run("site_publish", deps, { path: "~/site" });
    expect(recorded.approvals).toEqual([]);
  });

  it("a publish that left key files out says so and never hints at a workaround", async () => {
    const { deps } = makeDeps();
    const withKeys: UnoWorkToolDeps = {
      ...deps,
      files: {
        ...deps.files,
        publishSite: () =>
          Effect.succeed({
            slug: "keys-test",
            url: "https://keys-test.uno4.me/",
            filesCount: 1,
            sizeBytes: 10,
            skipped: ["service-account.json (key file)", ".env (hidden)"],
            skippedCount: 2,
          }),
      },
    };
    const result = await run("site_publish", withKeys, { path: "~/site" });
    expect(result._tag).toBe("Success");
    if (result._tag !== "Success") return;
    const text = JSON.stringify(result.success);
    expect(text).toMatch(/stayed on this computer/);
    expect(text).toMatch(/Don't offer any way to publish a key or secret file/);
    expect(text).not.toMatch(/rename|look like/i);

    // A clean publish carries no note at all.
    const clean = await run("site_publish", deps, { path: "~/site" });
    expect(clean._tag === "Success" && JSON.stringify(clean.success)).not.toMatch(/note/);
  });

  it("site_publish sends the password with the upload and hands it back to tell the person", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "approval-required", approval: "denied" });
    const inputs: Array<Record<string, unknown>> = [];
    const withAccess: UnoWorkToolDeps = {
      ...deps,
      files: {
        ...deps.files,
        publishSite: (input) =>
          Effect.sync(() => {
            inputs.push({ ...input });
            return {
              slug: "family",
              url: "https://family.uno4.me/",
              filesCount: 1,
              sizeBytes: 10,
              hasPassword: input.password !== undefined,
            };
          }),
      },
    };
    const chosen = await run("site_publish", withAccess, {
      path: "~/site",
      slug: "family",
      password: "correct-horse-battery",
      ipAllowlist: ["203.0.113.7", " "],
    });
    expect(chosen._tag).toBe("Success");
    expect(inputs[0]).toMatchObject({
      slug: "family",
      password: "correct-horse-battery",
      ipAllowlist: ["203.0.113.7"],
    });
    if (chosen._tag === "Success") {
      expect(chosen.success).toMatchObject({
        hasPassword: true,
        password: "correct-horse-battery",
      });
    }
    // protect: true makes up a readable one; still no Allow needed.
    const generated = await run("site_publish", withAccess, { path: "~/site", protect: true });
    expect(inputs[1]?.password).toMatch(/^[a-z]+-[a-z]+-\d{4}-[a-z]+$/);
    if (generated._tag === "Success") {
      expect((generated.success as { password?: string }).password).toBe(inputs[1]?.password);
    }
    expect(recorded.approvals).toEqual([]);
    // A plain publish sends no access fields.
    await run("site_publish", withAccess, { path: "~/site" });
    expect(inputs[2]).not.toHaveProperty("password");
    expect(inputs[2]).not.toHaveProperty("ipAllowlist");
  });

  it("drive_get copies Drive files into ~/Uploads/YYYY-MM by default and says where", async () => {
    const { deps, home } = makeDeps();
    const calls: Array<{ keys: ReadonlyArray<string>; destinationPath: string }> = [];
    const withDrive: UnoWorkToolDeps = {
      ...deps,
      files: {
        ...deps.files,
        driveState: Effect.succeed({ available: true, bucketId: 9 } as never),
        cloudCopyToComputer: (input) =>
          Effect.sync(() => {
            calls.push(input);
            return {
              files: 1,
              bytes: 3,
              skipped: [],
              paths: [path.join(input.destinationPath, "report.pdf")],
            };
          }),
      },
    };
    const result = await run("drive_get", withDrive, { keys: ["Telegram/2026-10/report.pdf"] });
    expect(result._tag).toBe("Success");
    const destination = calls[0]!.destinationPath;
    expect(path.relative(home, destination)).toMatch(/^Uploads[/\\]\d{4}-\d{2}$/);
    expect(existsSync(destination)).toBe(true);
    if (result._tag !== "Success") return;
    expect(result.success).toMatchObject({
      ok: true,
      files: 1,
      paths: [expect.stringMatching(/^~\/Uploads\/\d{4}-\d{2}\/report\.pdf$/)],
    });

    // A named folder is passed as is (Files refuses one outside the home).
    await run("drive_get", withDrive, { keys: ["a.txt"], folder: "~/Documents" });
    expect(calls[1]!.destinationPath).toBe(path.join(home, "Documents"));
  });

  it("drive_get points the agent at computer_cleanup when the disk is too full", async () => {
    const { deps } = makeDeps();
    const withDrive: UnoWorkToolDeps = {
      ...deps,
      files: {
        ...deps.files,
        driveState: Effect.succeed({ available: true, bucketId: 9 } as never),
        cloudCopyToComputer: () =>
          Effect.fail({
            message:
              "Not enough space on this computer: needs 3.0 GB, 2.0 GB free. Free up space or pick fewer files.",
          }),
      },
    };
    const result = await run("drive_get", withDrive, { keys: ["big.zip"] });
    expect(result._tag).toBe("Failure");
    if (result._tag !== "Failure") return;
    expect(result.failure.message).toBe(
      "Not enough space on this computer: needs 3.0 GB, 2.0 GB free. Free space with computer_cleanup or pick fewer files.",
    );
  });

  it("drive_save says which files replaced one and kept the old as a version", async () => {
    const { deps } = makeDeps();
    const withDrive: UnoWorkToolDeps = {
      ...deps,
      files: {
        ...deps.files,
        driveState: Effect.succeed({ available: true, bucketId: 9 } as never),
        cloudCopyToCloud: () =>
          Effect.succeed({
            files: 1,
            bytes: 3,
            skipped: [],
            overwritten: [{ key: "Reports/q3.pdf", versionKept: true }],
          }),
      },
    };
    const result = await run("drive_save", withDrive, { paths: ["~/q3.pdf"], folder: "Reports" });
    expect(result._tag).toBe("Success");
    if (result._tag !== "Success") return;
    expect(result.success).toMatchObject({
      ok: true,
      folder: "Reports/",
      overwritten: [{ key: "Reports/q3.pdf", versionKept: true }],
    });
  });

  it("request_secret: wait false asks the bridge not to hold the turn", async () => {
    const { deps, recorded } = makeDeps();
    await run("request_secret", deps, { name: "TELEGRAM_BOT_TOKEN", wait: false });
    await run("request_secret", deps, { name: "TELEGRAM_BOT_TOKEN" });
    expect(recorded.bridge.map((call) => call.body)).toMatchObject([
      { name: "TELEGRAM_BOT_TOKEN", timeoutMs: 0 },
      { name: "TELEGRAM_BOT_TOKEN" },
    ]);
    expect((recorded.bridge[1]!.body as Record<string, unknown>).timeoutMs).toBeUndefined();
  });

  it("notes which chat made the site, for Made in chat on the Sites screen", async () => {
    const { deps, home } = makeDeps();
    await run("site_publish", deps, { path: "~/site" });
    const chats = JSON.parse(readFileSync(path.join(home, ".uno", "site-chats.json"), "utf8"));
    expect(chats.site).toMatchObject({ threadId: "thread-1", title: "Build notes" });
  });

  it("doesn't hold the turn when nobody answers yet: a late Allow runs it and tells the chat", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "approval-required", approval: "queued" });
    const result = await run("app_show_on_internet", deps, { appId: "notes" });
    expect(result._tag).toBe("Success");
    if (result._tag === "Success") {
      expect(result.success).toMatchObject({ ok: false, waiting: true });
      expect(JSON.stringify(result.success)).toContain("End your turn");
    }
    expect(recorded.actions).toEqual([]);
    expect(recorded.later).toHaveLength(1);
    await Effect.runPromise(recorded.later[0]!("approved"));
    expect(recorded.actions).toEqual([{ appId: "manifest:notes", action: "publish" }]);
    expect(recorded.told).toHaveLength(1);
    expect(recorded.told[0]).toContain("allowed");
  });

  it("says where the person can answer, and keeps the call for a restart", async () => {
    const { deps, recorded } = makeDeps({
      runtimeMode: "approval-required",
      approval: "queued",
      place: {
        reach: { telegram: "not_linked", consoleUrl: "https://console.example/asks/1" },
        startedFrom: "Laptop",
        messaged: false,
        onlyInApp: false,
      },
    });
    const result = await run("app_show_on_internet", deps, { appId: "notes" });
    expect(JSON.stringify(result)).toContain("https://console.example/asks/1");
    expect(JSON.stringify(result)).not.toContain("Inbox");
    expect(recorded.replays).toEqual([{ tool: "app_show_on_internet", args: { appId: "notes" } }]);
  });

  it("a replay is allowed exactly what the person read", async () => {
    const call = {
      tool: "app_stop",
      title: "Stop “Notes”",
      detail: null,
      sensitive: false,
      askerName: "Build notes",
      inboxItemId: null,
      replay: null,
      queued: true,
    };
    const same = makeDeps({ runtimeMode: "approval-required" });
    const allowed = allowOnly(call);
    await run(
      "app_stop",
      { ...same.deps, requestApproval: allowed.requestApproval },
      { appId: "notes" },
    );
    expect(same.recorded.actions).toEqual([{ appId: "manifest:notes", action: "stop" }]);
    expect(allowed.changed()).toBe(false);

    const other = makeDeps({ runtimeMode: "approval-required" });
    const refused = allowOnly({ ...call, title: "Stop “Shop”" });
    const result = await run(
      "app_stop",
      { ...other.deps, requestApproval: refused.requestApproval },
      { appId: "notes" },
    );
    expect(result._tag).toBe("Failure");
    expect(other.recorded.actions).toEqual([]);
    expect(refused.changed()).toBe(true);
  });

  it("a late Decline tells the chat and runs nothing", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "approval-required", approval: "queued" });
    await run("app_show_on_internet", deps, { appId: "notes" });
    await Effect.runPromise(recorded.later[0]!("denied"));
    expect(recorded.actions).toEqual([]);
    expect(recorded.told[0]).toContain("declined");
  });

  it("an assistant's own conversation hands heavy work to a chat", async () => {
    const { deps, recorded } = makeDeps({ orchestrator: true });
    const refused = await run("site_publish", deps, { path: "~/site" });
    expect(refused._tag).toBe("Failure");
    if (refused._tag === "Failure") expect(refused.failure.message).toContain("chat_create");
    const login = await run("browser_command", deps, { login: "x.com" });
    expect(login._tag).toBe("Failure");
    // A quick look and orchestration stay its own.
    expect((await run("apps_list", deps, {}))._tag).toBe("Success");
    await run("chat_create", deps, { text: "Publish the site" });
    expect(recorded.bridge.at(-1)?.path).toBe("/api/threads");
  });

  it("never asks for reads", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "approval-required" });
    await run("apps_list", deps, {});
    await run("computer_status", deps, {});
    await run("app_logs", deps, { appId: "notes" });
    expect(recorded.approvals).toEqual([]);
  });
});

describe("apps and widgets", () => {
  it("registers a validated manifest and keeps an earlier widget", async () => {
    const { deps, home } = makeDeps();
    const widget = await run("app_register", deps, {
      id: "notes",
      name: "Notes",
      icon: "📝",
      port: 3000,
      command: "node server.js",
      cwd: "~/projects/notes",
      notify: true,
    });
    expect(widget._tag).toBe("Success");
    const file = path.join(home, ".uno", "apps", "notes.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      name: "Notes",
      port: 3000,
      notify: true,
    });

    const added = await run("app_add_widget", deps, {
      appId: "notes",
      path: "/widget",
      size: "small",
    });
    expect(added._tag).toBe("Success");
    expect(JSON.parse(readFileSync(file, "utf8")).widget).toEqual({
      path: "/widget",
      size: "small",
    });

    await run("app_register", deps, {
      id: "notes",
      name: "Notes 2",
      port: 3001,
      command: "node server.js",
    });
    const again = JSON.parse(readFileSync(file, "utf8"));
    expect(again.name).toBe("Notes 2");
    expect(again.widget).toEqual({ path: "/widget", size: "small" });
  });

  it("forgives a path or a local address put in url", async () => {
    const { deps, home } = makeDeps();
    const asPath = await run("app_register", deps, {
      id: "focus",
      name: "Focus",
      port: 8400,
      url: "/widget",
      command: "python3 app.py",
    });
    expect(asPath._tag).toBe("Success");
    const manifest = JSON.parse(
      readFileSync(path.join(home, ".uno", "apps", "focus.json"), "utf8"),
    );
    expect(manifest.url).toBeUndefined();
    expect(manifest.path).toBe("/widget");
    const local = await run("app_register", deps, {
      id: "local",
      name: "Local",
      port: 8124,
      url: "http://localhost:8124/?x=1",
      command: "node s.js",
    });
    expect(local._tag).toBe("Success");
    const junk = await run("app_register", deps, {
      id: "junk",
      name: "Junk",
      port: 1,
      url: "widget",
    });
    expect(junk._tag === "Failure" && junk.failure.message).toContain("not an address");
  });

  it("refuses a manifest the daemon would skip", async () => {
    const { deps } = makeDeps();
    const result = await run("app_register", deps, { id: "empty", name: "Empty" });
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure")
      expect(result.failure.message).toContain("needs a port, a url or a command");
    const outside = await run("app_register", deps, { id: "x", name: "X", port: 1, cwd: "/etc" });
    expect(outside._tag).toBe("Failure");
  });

  it("registers an app with its widget in one call; the widget lands on Home by itself", async () => {
    const { deps, home } = makeDeps({ hostedMachine: true });
    const withLink: UnoWorkToolDeps = {
      ...deps,
      workAddress: () => "https://3csvnrcm77.uno4.work",
    };
    const result = await run("app_register", withLink, {
      id: "plan-limits",
      name: "Plan limits",
      icon: "📊",
      port: 8471,
      command: "python3 app.py",
      cwd: "~/projects/plan-limits",
      widget: { path: "/widget", size: "small" },
    });
    if (result._tag !== "Success") throw new Error("app_register failed");
    const manifest = JSON.parse(
      readFileSync(path.join(home, ".uno", "apps", "plan-limits.json"), "utf8"),
    );
    expect(manifest.widget).toEqual({ path: "/widget", size: "small" });
    const text = JSON.stringify(result.success);
    expect(text).toContain("appears there by itself");
    expect(text).toContain('open_in_panel with appId \\"manifest:plan-limits\\"');
    expect(text).toContain("https://3csvnrcm77.uno4.work/app?app=manifest%3Aplan-limits");
    expect(text).not.toContain("Customize");
    const schema = tool("app_register").inputSchema;
    expect(validateArgs(schema, { id: "x", name: "X", widget: { path: "https://x" } })).toContain(
      "must match",
    );
  });

  it("an app without an id gets one from its name (weak models leave it out)", async () => {
    const { deps, home } = makeDeps();
    const result = await run("app_register", deps, {
      name: "Plan limits",
      port: 8471,
      command: "python3 app.py",
      widget: { path: "/widget" },
    });
    expect(result).toMatchObject({ _tag: "Success", success: { appId: "manifest:plan-limits" } });
    expect(
      JSON.parse(readFileSync(path.join(home, ".uno", "apps", "plan-limits.json"), "utf8")).widget,
    ).toEqual({ path: "/widget", size: "medium" });
    expect(appIdFromName("Café · Orders!")).toBe("cafe-orders");
    const nameless = await run("app_register", deps, { name: "📊", port: 1, command: "x" });
    expect(nameless._tag === "Failure" && nameless.failure.message).toContain("Give the app an id");
  });

  it("app_add_widget says the widget is on Home already, not 'add it by hand'", async () => {
    const { deps } = makeDeps();
    await run("app_register", deps, { id: "w", name: "W", port: 3000, command: "node s.js" });
    const result = await run("app_add_widget", deps, { appId: "w", path: "/widget" });
    const text = result._tag === "Success" ? JSON.stringify(result.success) : "";
    expect(text).toContain("appears on the person's Home by itself");
    expect(text).not.toContain("Customize");
  });

  it("lists the link that opens each web app in the person's Uno Work", async () => {
    const { deps } = makeDeps({ hostedMachine: true });
    const result = await run(
      "apps_list",
      { ...deps, workAddress: () => "https://3csvnrcm77.uno4.work" },
      {},
    );
    if (result._tag !== "Success") throw new Error("apps_list failed");
    expect((result.success as { apps: Array<{ link?: string }> }).apps[0]?.link).toBe(
      "https://3csvnrcm77.uno4.work/app?app=manifest%3Anotes",
    );
    const local = await run("apps_list", { ...deps, hostedMachine: false }, {});
    if (local._tag !== "Success") throw new Error("apps_list failed");
    expect((local.success as { apps: Array<{ link?: string }> }).apps[0]?.link).toBeUndefined();
  });

  it("tells the model a repeated widget call is already done", async () => {
    const { deps } = makeDeps();
    await run("app_register", deps, { id: "w", name: "W", port: 3000, command: "node s.js" });
    const first = await run("app_add_widget", deps, { appId: "w", path: "/widget" });
    const second = await run("app_add_widget", deps, { appId: "w", path: "/widget" });
    expect(first._tag === "Success" && JSON.stringify(first.success)).toContain("Widget saved");
    expect(second._tag === "Success" && JSON.stringify(second.success)).toContain("already set");
  });

  it("can't add a widget to an app that isn't registered", async () => {
    const { deps } = makeDeps();
    const result = await run("app_add_widget", deps, { appId: "ghost", path: "/widget" });
    expect(result._tag).toBe("Failure");
  });

  it("keeps widget paths on the app itself", () => {
    const schema = tool("app_add_widget").inputSchema;
    expect(validateArgs(schema, { appId: "notes", path: "https://evil.example" })).toContain(
      "must match",
    );
  });

  it("reads an app's logs", async () => {
    const { deps } = makeDeps();
    const result = await run("app_logs", deps, { appId: "Notes" });
    expect(result._tag === "Success" && String(result.success)).toContain("hello from the app");
  });
});

describe("telling and showing", () => {
  it("notifies the Inbox as this chat, opening the chat by default", async () => {
    const { deps, recorded } = makeDeps();
    const result = await run("notify", deps, { title: "Notes app is ready" });
    expect(result._tag).toBe("Success");
    expect(recorded.inbox[0]).toMatchObject({
      kind: "agent.done",
      source: { kind: "agent", id: "thread-1", name: "Build notes" },
      title: "Notes app is ready",
      open: { kind: "thread", threadId: "thread-1" },
    });
  });

  it("opens where the notification points", async () => {
    const { deps, recorded, home } = makeDeps();
    await run("notify", deps, { title: "Report", level: "error", open: { file: "~/r.docx" } });
    expect(recorded.inbox[0]).toMatchObject({
      kind: "agent.error",
      open: { kind: "file", path: path.join(home, "r.docx") },
    });
  });

  describe("a page in the chat", () => {
    const withPages = () => {
      const made = makeDeps();
      const published: Array<{ html: string; title: string; height: number; source?: string }> = [];
      const captured: Array<{ html: string; width: number; appearance: string }> = [];
      const deps: UnoWorkToolDeps = {
        ...made.deps,
        htmlRender: {
          publish: (page) =>
            Effect.sync(() => {
              published.push(page);
              return {
                attachmentId: "t-1",
                path: "/state/attachments/t-1.html",
                title: page.title,
                height: page.height,
              };
            }),
          capture: (page) =>
            Effect.sync(() => {
              captured.push(page);
              return {
                png: "iVBOR",
                contentHeight: 320,
                capturedHeight: 320,
                consoleMessages: [],
                blockedRequests: [],
              };
            }),
        },
      };
      return { ...made, deps, published, captured };
    };

    it("publishes a page: the theme is in, the answer tells the agent not to repeat it", async () => {
      const { deps, published } = withPages();
      const result = await run("html_render", deps, { html: "<p>Q3</p>", title: "Q3" });
      expect(result._tag).toBe("Success");
      expect(published[0]?.html).toContain('<style id="t3-theme">');
      expect(published[0]?.height).toBe(400);
      expect(JSON.stringify(result)).toContain("Don't mention or describe the page");
      // The agent's own page is never published as Uno's card (its presses
      // only fill the person's message box).
      expect(published[0]).not.toHaveProperty("source");
    });

    it("an agent can't publish its page as a card", async () => {
      const { deps, published } = withPages();
      await run("html_render", deps, { html: "<p>x</p>", title: "x", source: "card" });
      expect(published.every((page) => !("source" in page))).toBe(true);
    });

    it("takes a file, with images next to it, and keeps nothing of the path", async () => {
      const { deps, published, home } = withPages();
      const folder = path.join(home, "projects", "notes", "report");
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, "chart.gif"), Buffer.from("GIF89a"));
      writeFileSync(path.join(folder, "index.html"), '<img src="chart.gif">');
      const result = await run("html_render", deps, {
        file: "report/index.html",
        title: "Report",
      });
      expect(result._tag).toBe("Success");
      expect(published[0]?.html).toContain("data:image/gif;base64,");
      expect(published[0]?.html).not.toContain('src="chart.gif"');
    });

    it("asks for one source and a title, and says which image is missing", async () => {
      const { deps } = withPages();
      expect(JSON.stringify(await run("html_render", deps, { title: "x" }))).toContain(
        "exactly one of html or file",
      );
      expect(
        JSON.stringify(await run("html_render", deps, { html: "<p>x</p>", title: "  " })),
      ).toContain("Give the page a title");
      expect(
        JSON.stringify(
          await run("html_render", deps, { html: '<img src="/nope/x.png">', title: "x" }),
        ),
      ).toContain("/nope/x.png");
    });

    it("refuses a page that follows the frame's height", async () => {
      const { deps } = withPages();
      const result = await run("html_render", deps, {
        html: "<style>body{height:100vh}</style>",
        title: "x",
      });
      expect(result._tag).toBe("Failure");
      expect(JSON.stringify(result)).toContain("viewport height unit");
    });

    it("keeps a sandboxed assistant out of files beyond its projects", async () => {
      const { deps, home } = withPages();
      writeFileSync(path.join(home, "secret.html"), "<p>private</p>");
      const fenced: UnoWorkToolDeps = {
        ...deps,
        caller: { ...deps.caller, boundary: { roots: [path.join(home, "projects")], name: "Ada" } },
      };
      const result = await run("html_render", fenced, {
        file: path.join(home, "secret.html"),
        title: "x",
      });
      expect(result._tag).toBe("Failure");
      expect(JSON.stringify(result)).toContain("Ada works only in its projects");
    });

    it("shows the agent its page as a picture with the facts beside it", async () => {
      const { deps, captured } = withPages();
      const result = await run("html_preview", deps, { html: "<p>x</p>", width: 390 });
      expect(result).toMatchObject({
        _tag: "Success",
        success: {
          content: [{ type: "image", mimeType: "image/png", data: "iVBOR" }, { type: "text" }],
        },
      });
      expect(captured[0]).toMatchObject({ width: 390, appearance: "dark" });
    });
  });

  it("opens files in the panel through the bridge with absolute paths", async () => {
    const { deps, recorded, home } = makeDeps();
    await run("open_in_panel", deps, { file: "report.html" });
    expect(recorded.bridge[0]).toMatchObject({
      method: "POST",
      path: "/api/browser/open",
      body: { file: path.join(home, "projects", "notes", "report.html") },
    });
    const both = await run("open_in_panel", deps, { url: "https://a.example", file: "x" });
    expect(both._tag).toBe("Failure");
    const truncated = await run("open_in_panel", deps, { url: "http://" });
    expect(truncated._tag === "Failure" && truncated.failure.message).toContain(
      "not a complete address",
    );
  });

  it("opens the person's own protected site in the panel by a key link, never the password form", async () => {
    const sites = {
      deploys: [
        { slug: "team-site", has_password: true },
        { slug: "open-site", has_password: false },
      ],
    };
    const { deps, recorded } = makeDeps({
      console: (request) =>
        request.path.endsWith("/open-link")
          ? {
              status: 200,
              body: { url: "https://team-site.uno4.me/__open?t=k1", expires_at: 2_000 },
            }
          : { status: 200, body: sites },
    });
    const own = await run("open_in_panel", deps, { url: "https://team-site.uno4.me/" });
    expect(recorded.bridge.at(-1)).toMatchObject({
      path: "/api/browser/open",
      body: { url: "https://team-site.uno4.me/__open?t=k1" },
    });
    expect(recorded.console.at(-1)).toMatchObject({
      method: "POST",
      path: "/api/v1/deploys/team-site/open-link",
      body: { ttl_seconds: 600 },
    });
    // The key stays out of the agent's answer.
    expect(own._tag === "Success" && JSON.stringify(own.success)).not.toContain("t=k1");

    const deep = await run("open_in_panel", deps, { url: "https://team-site.uno4.me/docs/" });
    expect(deep._tag === "Success" && JSON.stringify(deep.success)).toContain("front page");

    // Not protected, not the person's, not a site: the address as it is.
    for (const url of [
      "https://open-site.uno4.me/",
      "https://someone-else.uno4.me/",
      "https://example.com/",
    ]) {
      await run("open_in_panel", deps, { url });
      expect(recorded.bridge.at(-1)).toMatchObject({ body: { url } });
    }
  });

  it("a site for listed people opens in the panel by its address: no key link, no error (18.12)", async () => {
    const sites = {
      deploys: [
        // A console with share-people: the list says who opens it; no password.
        { slug: "team-site", has_password: false, access: { mode: "people", emails_count: 2 } },
        // Even if an older field said "password", people wins: no key link for it.
        { slug: "mixed", has_password: true, access: { mode: "people", emails_count: 1 } },
      ],
    };
    const { deps, recorded } = makeDeps({
      console: (request) =>
        request.path.endsWith("/open-link")
          ? { status: 409, body: { error: "PEOPLE_ACCESS_ON" } }
          : { status: 200, body: sites },
    });
    for (const url of ["https://team-site.uno4.me/", "https://mixed.uno4.me/"]) {
      const result = await run("open_in_panel", deps, { url });
      expect(result._tag, url).toBe("Success");
      expect(recorded.bridge.at(-1)).toMatchObject({ body: { url } });
    }
    expect(recorded.console.some((request) => request.path.endsWith("/open-link"))).toBe(false);
  });

  it("opens an app of this computer by its id", async () => {
    const { deps, recorded } = makeDeps();
    const result = await run("open_in_panel", deps, { appId: "notes", path: "/widget" });
    expect(result._tag).toBe("Success");
    expect(recorded.bridge[0]).toMatchObject({ body: { url: "http://localhost:3000/widget" } });
  });

  it("puts a page path on the app's port, never under the app's own page (P16: /widget/widget)", async () => {
    const { deps, recorded } = makeDeps({
      apps: [app({ port: 8471, localUrl: "http://localhost:8471/widget" })],
    });
    await run("open_in_panel", deps, { appId: "notes", path: "/widget" });
    expect(recorded.bridge[0]).toMatchObject({ body: { url: "http://localhost:8471/widget" } });
    await run("open_in_panel", deps, { appId: "notes" });
    expect(recorded.bridge[1]).toMatchObject({ body: { url: "http://localhost:8471/widget" } });
    expect(appLocalAddress({ port: 8471, localUrl: null }, "settings")).toBe(
      "http://localhost:8471/settings",
    );
  });

  it("shows an app of this computer inside Uno Work even when it is also on the internet", async () => {
    const { deps, recorded } = makeDeps({
      hostedMachine: true,
      apps: [app({ publication: { url: "http://203.0.113.5:31080/", forwards: [] } as never })],
    });
    await run("open_in_panel", deps, { appId: "notes" });
    expect(recorded.appPanel).toEqual([]);
    expect(recorded.bridge[0]).toMatchObject({ body: { url: "http://localhost:3000/" } });
  });

  it("shows an app hosted somewhere else as the app", async () => {
    const { deps, recorded } = makeDeps({
      hostedMachine: true,
      apps: [app({ port: null, http: false, localUrl: null, url: "https://notes.example/" })],
    });
    const result = await run("open_in_panel", deps, { appId: "notes" });
    expect(result).toMatchObject({
      _tag: "Success",
      success: { opened: "https://notes.example/", where: "app panel" },
    });
    expect(recorded.appPanel).toEqual([{ url: "https://notes.example/", name: "Notes" }]);
    expect(recorded.bridge).toEqual([]);
  });

  it("an app shown in the person's panel: done, with the link to it in their Uno Work", async () => {
    const { deps } = makeDeps({ hostedMachine: true });
    const panelDeps: UnoWorkToolDeps = {
      ...deps,
      workAddress: () => "https://3csvnrcm77.uno4.work",
      personWindowOpen: Effect.succeed(true),
      bridge: () => Effect.succeed({ status: 200, body: { ok: true, where: "panel" } }),
    };
    const result = await run("open_in_panel", panelDeps, { appId: "notes" });
    if (result._tag !== "Success") throw new Error("open_in_panel failed");
    expect(result.success).toMatchObject({
      opened: "Notes",
      where: "the person's panel, inside Uno Work",
      link: "https://3csvnrcm77.uno4.work/app?app=manifest%3Anotes",
    });
    const note = (result.success as { note: string }).note;
    expect(note).not.toContain("app_show_on_internet");
    expect(note).toContain("no address to ask for");
  });

  it("never falls back to the computer's own browser when Uno Work isn't open", async () => {
    const { deps, recorded } = makeDeps({ hostedMachine: true });
    const closed: UnoWorkToolDeps = {
      ...deps,
      workAddress: () => "https://3csvnrcm77.uno4.work",
      personWindowOpen: Effect.succeed(false),
    };
    const result = await run("open_in_panel", closed, { appId: "notes" });
    if (result._tag !== "Success") throw new Error("open_in_panel failed");
    expect(recorded.bridge).toEqual([]);
    expect(result.success).toMatchObject({
      opened: null,
      link: "https://3csvnrcm77.uno4.work/app?app=manifest%3Anotes",
    });
    const unknown = await run(
      "open_in_panel",
      { ...closed, workAddress: () => null },
      {
        appId: "notes",
      },
    );
    if (unknown._tag !== "Success") throw new Error("open_in_panel failed");
    const note = (unknown.success as { note: string }).note;
    expect(note).toContain("Apps & sites");
    expect(note).toContain("Don't ask them for any address");
  });

  it("waits for an app Uno is about to start before showing it", async () => {
    let calls = 0;
    const { deps, recorded } = makeDeps({ hostedMachine: true });
    const starting: UnoWorkToolDeps = {
      ...deps,
      appStartWaitMs: 500,
      machineApps: {
        ...deps.machineApps,
        list: Effect.sync(() => {
          calls += 1;
          return {
            apps: [app({ status: calls >= 3 ? "running" : "stopped", canStart: true })],
            manifestDir: "~/.uno/apps",
            scannedAt: "",
            publishBlockedReason: null,
            warnings: [],
          };
        }),
      },
    };
    const result = await run("open_in_panel", starting, { appId: "notes" });
    expect(result._tag).toBe("Success");
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(recorded.bridge[0]).toMatchObject({ body: { url: "http://localhost:3000/" } });
  });

  // Walk on 0.0.162 (29.10): app_register "date-counter" on port 8733, then
  // open_in_panel appId failed four times; the url way worked.
  const justRegistered = (overrides: Partial<UnoMachineApp> = {}) =>
    app({
      id: "manifest:date-counter",
      name: "Date Counter",
      port: 8733,
      status: "stopped",
      http: false,
      localUrl: null,
      canStart: true,
      canStop: false,
      ...overrides,
    });

  it("opens a just-registered app by its id once Uno has started it (not 'no web address')", async () => {
    let calls = 0;
    const { deps, recorded } = makeDeps({ hostedMachine: true });
    const panelDeps: UnoWorkToolDeps = {
      ...deps,
      appStartWaitMs: 500,
      workAddress: () => "https://3csvnrcm77.uno4.work",
      personWindowOpen: Effect.succeed(true),
      bridge: (input) =>
        Effect.sync(() => {
          recorded.bridge.push(input);
          return { status: 200, body: { ok: true, where: "panel" } };
        }),
      machineApps: {
        ...deps.machineApps,
        list: Effect.sync(() => {
          calls += 1;
          return appsOf([
            calls >= 3
              ? justRegistered({
                  status: "running",
                  http: true,
                  localUrl: "http://localhost:8733/",
                  canStart: false,
                  canStop: true,
                })
              : justRegistered(),
          ]);
        }),
      },
    };
    for (const appId of ["date-counter", "manifest:date-counter"]) {
      calls = 0;
      const result = await run("open_in_panel", panelDeps, { appId });
      if (result._tag !== "Success") throw new Error(`open_in_panel failed for ${appId}`);
      expect(result.success).toMatchObject({
        opened: "Date Counter",
        where: "the person's panel, inside Uno Work",
      });
      expect((result.success as { note: string }).note).toContain("Done");
    }
    expect(recorded.bridge.map((call) => (call.body as { url: string }).url)).toEqual([
      "http://localhost:8733/",
      "http://localhost:8733/",
    ]);
  });

  it("opens a registered app whose first page doesn't answer yet, on its manifest path", async () => {
    const { deps, recorded, home } = makeDeps({
      apps: [justRegistered({ status: "running", canStart: false, canStop: true })],
    });
    mkdirSync(path.join(home, ".uno", "apps"), { recursive: true });
    writeFileSync(
      path.join(home, ".uno", "apps", "date-counter.json"),
      JSON.stringify({ name: "Date Counter", port: 8733, path: "/app" }),
    );
    const result = await run("open_in_panel", deps, { appId: "date-counter" });
    expect(result._tag).toBe("Success");
    expect(recorded.bridge[0]).toMatchObject({ body: { url: "http://localhost:8733/app" } });
    await run("open_in_panel", deps, { appId: "date-counter", path: "/widget" });
    expect(recorded.bridge[1]).toMatchObject({ body: { url: "http://localhost:8733/widget" } });
  });

  it("says so when the app still isn't running after the wait, instead of 'Done'", async () => {
    const { deps } = makeDeps({ hostedMachine: true });
    const panelDeps: UnoWorkToolDeps = {
      ...deps,
      appStartWaitMs: 50,
      personWindowOpen: Effect.succeed(true),
      bridge: () => Effect.succeed({ status: 200, body: { ok: true, where: "panel" } }),
      machineApps: {
        ...deps.machineApps,
        list: Effect.succeed(appsOf([justRegistered()])),
      },
    };
    const result = await run("open_in_panel", panelDeps, { appId: "date-counter" });
    if (result._tag !== "Success") throw new Error("open_in_panel failed");
    const note = (result.success as { note: string }).note;
    expect(note).toContain("isn't running yet");
    expect(note).toContain('app_logs for "manifest:date-counter"');
    expect(note).not.toContain("Done");
  });

  it("finds an app registered a moment ago that the cached list doesn't have yet", async () => {
    let calls = 0;
    const { deps, recorded, home } = makeDeps();
    mkdirSync(path.join(home, ".uno", "apps"), { recursive: true });
    writeFileSync(
      path.join(home, ".uno", "apps", "date-counter.json"),
      JSON.stringify({ name: "Date Counter", port: 8733 }),
    );
    const stale: UnoWorkToolDeps = {
      ...deps,
      appListSettleMs: 500,
      machineApps: {
        ...deps.machineApps,
        list: Effect.sync(() => {
          calls += 1;
          return appsOf(
            calls >= 3
              ? [app(), justRegistered({ status: "running", http: true, canStart: false })]
              : [app()],
          );
        }),
      },
    };
    const result = await run("open_in_panel", stale, { appId: "date-counter" });
    expect(result._tag).toBe("Success");
    expect(recorded.bridge[0]).toMatchObject({ body: { url: "http://localhost:8733/" } });
  });

  it("an unknown app id: one clear error with the id format and the url way, no waiting", async () => {
    const { deps, recorded } = makeDeps();
    const started = Date.now();
    const result = await run("open_in_panel", deps, { appId: "date-counter" });
    expect(Date.now() - started).toBeLessThan(1_000);
    if (result._tag !== "Failure") throw new Error("expected a failure");
    expect(result.failure.message).toContain('"manifest:<the id you gave app_register>"');
    expect(result.failure.message).toContain("use url instead");
    expect(recorded.bridge).toEqual([]);
  });

  it("a program that isn't a web page names its port and the url way", async () => {
    const { deps } = makeDeps({
      apps: [
        app({
          id: "port:5432",
          source: "port",
          name: "postgres",
          port: 5432,
          http: false,
          localUrl: null,
        }),
      ],
    });
    const result = await run("open_in_panel", deps, { appId: "port:5432" });
    if (result._tag !== "Failure") throw new Error("expected a failure");
    expect(result.failure.message).toContain("doesn't answer as a web page on port 5432");
    expect(result.failure.message).toContain('url "http://localhost:5432/"');
  });

  it("tells the agent when its localhost went to the person's panel as their site", async () => {
    const { deps } = makeDeps({ hostedMachine: true });
    const panelDeps = {
      ...deps,
      bridge: () => Effect.succeed({ status: 200, body: { ok: true, where: "panel" } }),
    };
    const result = await run("open_in_panel", panelDeps, { url: "http://localhost:5173/" });
    expect(result).toMatchObject({
      _tag: "Success",
      success: { opened: "http://localhost:5173/", where: "the person's panel" },
    });
    expect((result as { success: { note: string } }).success.note).toContain(
      "browser_command openUrl",
    );
  });

  it("never opens a Telegram bot in the panel: it gives its t.me link", async () => {
    const { deps, recorded } = makeDeps({
      hostedMachine: true,
      apps: [
        app({
          id: "manifest:cafe-bot",
          name: "Café Bot",
          port: null,
          http: false,
          localUrl: null,
          telegramBot: {
            username: "our_cafe_bot",
            link: "https://t.me/our_cafe_bot",
            tokenReady: false,
          },
        }),
      ],
    });
    const result = await run("open_in_panel", deps, { appId: "cafe-bot" });
    expect(result).toMatchObject({
      _tag: "Success",
      success: { telegram: "https://t.me/our_cafe_bot" },
    });
    if (result._tag === "Success") {
      expect((result.success as { note: string }).note).toContain("waits for its token");
    }
    expect(recorded.bridge).toEqual([]);
    expect(recorded.appPanel).toEqual([]);
  });

  it("registers a Telegram bot without a port", async () => {
    const { deps, home } = makeDeps({ runtimeMode: "full-access" });
    const result = await run("app_register", deps, {
      id: "cafe-bot",
      name: "Café Bot",
      type: "telegram-bot",
      telegram: "our_cafe_bot",
      tokenEnv: "TELEGRAM_BOT_TOKEN",
      command: "python3 bot.py",
      cwd: "~/projects/cafe-bot",
      runs: "always",
    });
    expect(result._tag).toBe("Success");
    const written = JSON.parse(
      readFileSync(path.join(home, ".uno", "apps", "cafe-bot.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(written).toMatchObject({
      type: "telegram-bot",
      telegram: "our_cafe_bot",
      tokenEnv: "TELEGRAM_BOT_TOKEN",
      runs: "always",
    });
  });

  it("tells the agent a bot without its token is waiting, in Home's words", async () => {
    const { deps, home } = makeDeps({ runtimeMode: "full-access" });
    const bot = {
      id: "cafe-bot",
      name: "Café Bot",
      type: "telegram-bot",
      tokenEnv: "TELEGRAM_BOT_TOKEN",
      command: "python3 bot.py",
      cwd: "~/projects/cafe-bot",
    };
    const waiting = await run("app_register", deps, bot);
    expect(waiting).toMatchObject({
      _tag: "Success",
      success: { next: BOT_WAITING_FOR_TOKEN_NEXT },
    });
    expect(BOT_WAITING_FOR_TOKEN_NEXT).toContain('"Waiting for token"');

    mkdirSync(path.join(home, "projects", "cafe-bot"), { recursive: true });
    writeFileSync(path.join(home, "projects", "cafe-bot", ".env"), "TELEGRAM_BOT_TOKEN=123:abc\n");
    const ready = await run("app_register", deps, bot);
    expect(ready).toMatchObject({ _tag: "Success", success: { next: BOT_STARTING_NEXT } });
  });

  it("starts chats through the threads bridge, in any folder", async () => {
    const { deps, recorded, home } = makeDeps();
    await run("chat_create", deps, { text: "Write tests", cwd: "~/projects/site" });
    expect(recorded.bridge[0]).toMatchObject({
      path: "/api/threads",
      body: { text: "Write tests", cwd: path.join(home, "projects", "site") },
    });
    const bad = await run("chat_message", deps, { threadId: "../../etc", text: "hi" });
    expect(bad._tag).toBe("Failure");
  });
});

describe("account safety", () => {
  it("won't read the account when agent access is off", async () => {
    const { deps } = makeDeps({ agentAccess: "off" });
    const result = await run("account_overview", deps);
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure.message).toContain("turned agent access");
  });

  it("reads plan, compute pool and upgrade link with read access", async () => {
    const { deps } = makeDeps({ agentAccess: "read" });
    const result = await run("account_overview", deps);
    expect(result._tag).toBe("Success");
    if (result._tag === "Success") {
      expect(result.success).toMatchObject({
        plan: { name: "Plus", upgradeUrl: "https://console.uno4.dev/billing" },
        computePool: { freeCuHours: 190, fitsIncludedHours: true },
        canCreateComputers: true,
      });
      expect(JSON.stringify(result.success)).not.toContain("unollm_test");
    }
  });

  it("creates computers within the paid Compute Pool without Allow or Manage, and logs a post-factum Inbox entry", async () => {
    const inPool = makeDeps({ agentAccess: "read", runtimeMode: "approval-required" });
    const created = await run("computer_create", inPool.deps, {
      name: "hand-1",
      temporary: true,
      expiresInS: 3600,
    });
    expect(created._tag).toBe("Success");
    expect(inPool.recorded.approvals).toHaveLength(0);
    expect(inPool.recorded.createdBoxes).toBe(1);
    expect(inPool.recorded.createdBoxInputs[0]).toMatchObject({
      name: "hand-1",
      temporary: true,
      expiresInS: 3600,
    });
    expect(inPool.recorded.inbox.some((i) => i.title.includes("hand-1"))).toBe(true);
    // Made by the dozen: they fold into one line per chat.
    const madeKey = inPool.recorded.inbox.at(-1)?.groupKey;
    expect(madeKey).toMatch(/:temporary-computers$/);
    const kept = makeDeps({ agentAccess: "read" });
    await run("computer_create", kept.deps, { name: "keeper" });
    expect(kept.recorded.inbox.at(-1)?.groupKey).toBeNull();

    // Explicitly turning Agent access off still blocks creation without prompting.
    const turnedOff = makeDeps({ agentAccess: "off" });
    const refused = await run("computer_create", turnedOff.deps, { name: "blocked" });
    expect(refused._tag).toBe("Failure");
    expect(turnedOff.recorded.approvals).toHaveLength(0);
    expect(turnedOff.recorded.createdBoxes).toBe(0);
  });

  it("never asks to create a computer: permanent, beyond the pool or bigger than the plan (the console refuses those itself)", async () => {
    const usedUp = {
      plan: "plus",
      monthlyPoolCuHours: 200,
      alwaysOnReservedCuHours: 0,
      ephemeralUsedCuHours: 200,
      freeCuHours: 0,
      ephemeralRunning: 0,
      runningInstantCu: 0,
      ephemeralConcurrencyCap: 20,
      planConcurrencyUnlimited: true,
      maxConcurrentInstantVms: 20,
      overdraftEnabled: true,
      balanceUsd: 25,
    };
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly env: Parameters<typeof makeDeps>[0];
      readonly args: Record<string, unknown>;
      readonly paidByHour?: boolean;
    }> = [
      { name: "permanent", env: {}, args: {} },
      { name: "permanent-big", env: {}, args: { ramMb: 32768, vcpu: 16, diskGb: 100 } },
      {
        name: "hours-used-up",
        env: { computePool: usedUp },
        args: { temporary: true },
        paidByHour: true,
      },
      {
        name: "hours-used-up-not-paid",
        env: { computePool: { ...usedUp, overdraftEnabled: false } },
        args: { temporary: true },
      },
      {
        name: "bigger-than-plan",
        env: { planMax: { ramMb: 4096, vcpu: 2, diskGb: 40 } },
        args: { ramMb: 16384, temporary: true },
      },
      { name: "pool-unknown", env: { computePool: null }, args: { temporary: true } },
      { name: "plan-unknown", env: { planMax: null }, args: {} },
    ];
    for (const runtimeMode of ["approval-required", "full-access"] as const) {
      for (const { name, env, args, paidByHour } of cases) {
        const { deps, recorded } = makeDeps({ agentAccess: "read", runtimeMode, ...env });
        const created = await run("computer_create", deps, { name, ...args });
        expect(created._tag, name).toBe("Success");
        expect(recorded.approvals, name).toHaveLength(0);
        expect(recorded.createdBoxes, name).toBe(1);
        // Every machine leaves a line in Inbox; paid hours are named there.
        const note = recorded.inbox.find((item) => item.title.includes(name));
        expect(note, name).toBeDefined();
        expect(note?.body?.includes("paid by the hour") ?? false, name).toBe(paidByHour === true);
      }
    }
  });

  it('tells the agent why Uno refused, and leaves no "Created" line', async () => {
    const { deps, recorded } = makeDeps({
      agentAccess: "read",
      createJob: { jobId: "job-1", state: "failed", message: "Could not create the box: too big" },
    });
    const result = await run("computer_create", deps, { name: "huge", ramMb: 262144 });
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure.message).toContain("too big");
    expect(recorded.approvals).toHaveLength(0);
    expect(recorded.inbox).toHaveLength(0);
  });

  it("creates nothing when the account settings can't be read", async () => {
    const { deps, recorded } = makeDeps({ agentAccess: "read", settingsFailOnce: true });
    const result = await run("computer_create", deps, { name: "settings-hiccup" });
    expect(result._tag).toBe("Failure");
    expect(recorded.approvals).toHaveLength(0);
    expect(recorded.createdBoxes).toBe(0);
  });

  it("deletes own temporary computer without asking (with agentTempOnly: true), refuses human/persistent/self computers", async () => {
    const env = makeDeps({
      agentAccess: "read",
      runtimeMode: "approval-required",
      boxId: 100,
      agentTempBoxIds: [701],
    });

    // Own temporary machine -> deletes without Allow and writes post-factum Inbox entry.
    const deleted = await run("computer_delete", env.deps, { computerId: 701 });
    expect(deleted._tag).toBe("Success");
    expect(env.recorded.approvals).toHaveLength(0);
    expect(env.recorded.deletedBoxIds).toEqual([701]);
    expect(env.recorded.deletedBoxInputs).toEqual([{ boxId: 701, agentTempOnly: true }]);
    expect(env.recorded.inbox.some((i) => i.title.includes("701"))).toBe(true);
    expect(env.recorded.inbox.at(-1)?.groupKey).toMatch(/:temporary-computers$/);

    // Human-created or persistent machine -> refused without calling deleteBox.
    const refusedForeign = await run("computer_delete", env.deps, { computerId: 702 });
    expect(refusedForeign._tag).toBe("Failure");
    expect(env.recorded.deletedBoxIds).toEqual([701]);

    // This computer itself -> refused.
    const refusedSelf = await run("computer_delete", env.deps, { computerId: 100 });
    expect(refusedSelf._tag).toBe("Failure");
    expect(env.recorded.deletedBoxIds).toEqual([701]);
  });

  it("never returns keys from settings", async () => {
    const { deps } = makeDeps({ apiKey: "uno_usr_secret" });
    const result = await run("settings_read", deps);
    expect(JSON.stringify(result)).not.toContain("uno_usr_secret");
  });
});

describe("guides", () => {
  it("serves every topic", async () => {
    const { deps } = makeDeps();
    for (const topic of [
      "overview",
      "apps",
      "app-sdk",
      "widgets",
      "storage",
      "notify",
      "browser",
      "chats",
      "secrets",
      "account",
      "plugins",
    ]) {
      const result = await run("uno_guide", deps, { topic });
      expect(result._tag, topic).toBe("Success");
      if (result._tag === "Success")
        expect(String(result.success).length, topic).toBeGreaterThan(200);
    }
  });
});

// Keep the fixture writer honest about manifests written by hand too.
describe("existing manifests", () => {
  it("updates a hand-written manifest with a widget", async () => {
    const { deps, home } = makeDeps();
    const dir = path.join(home, ".uno", "apps");
    await Effect.runPromise(
      Effect.promise(() =>
        import("node:fs/promises").then((fs) => fs.mkdir(dir, { recursive: true })),
      ),
    );
    writeFileSync(path.join(dir, "todo.json"), JSON.stringify({ name: "Todo", port: 4000 }));
    const result = await run("app_add_widget", deps, { appId: "manifest:todo", path: "/w" });
    expect(result._tag).toBe("Success");
    expect(JSON.parse(readFileSync(path.join(dir, "todo.json"), "utf8"))).toMatchObject({
      name: "Todo",
      port: 4000,
      widget: { path: "/w" },
    });
  });
});

describe("a Telegram bot is never registered as a plain app", () => {
  const botFolder = (home: string, files: Record<string, string>) => {
    const dir = path.join(home, "projects", "cafe-bot");
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    return dir;
  };
  const manifest = (home: string, id: string) =>
    JSON.parse(readFileSync(path.join(home, ".uno", "apps", `${id}.json`), "utf8"));

  it("sees the bot in the folder's code and finds its token variable", async () => {
    const { deps, home } = makeDeps();
    botFolder(home, {
      "bot.py":
        'import os\nfrom aiogram import Bot\nbot = Bot(token=os.environ["CAFE_BOT_TOKEN"])\n',
    });
    const result = await run("app_register", deps, {
      id: "cafe-bot",
      name: "Cafe helper",
      command: "python3 bot.py",
      cwd: "~/projects/cafe-bot",
    });
    expect(result._tag).toBe("Success");
    expect(manifest(home, "cafe-bot")).toMatchObject({
      type: "telegram-bot",
      tokenEnv: "CAFE_BOT_TOKEN",
    });
    if (result._tag === "Success") {
      expect(JSON.stringify(result.success)).toContain("Waiting for token");
    }
  });

  it("only hints when it merely looks like a bot — a notifier script still registers", async () => {
    const { deps, home } = makeDeps();
    botFolder(home, { "notify.js": 'fetch("https://api.telegram.org/bot123/sendMessage")\n' });
    const result = await run("app_register", deps, {
      id: "orders",
      name: "Orders to Telegram",
      command: "node notify.js",
      cwd: "~/projects/cafe-bot",
    });
    expect(result._tag).toBe("Success");
    expect(manifest(home, "orders").type).toBeUndefined();
    if (result._tag === "Success") {
      expect(JSON.stringify(result.success)).toContain('type \\"telegram-bot\\"');
    }
  });

  it("fills the type when only the bot's fields were given", async () => {
    const { deps, home } = makeDeps();
    botFolder(home, {});
    const result = await run("app_register", deps, {
      id: "orders",
      name: "Orders",
      command: "node bot.js",
      cwd: "~/projects/cafe-bot",
      telegram: "our_cafe_bot",
      tokenEnv: "TELEGRAM_BOT_TOKEN",
    });
    expect(result._tag).toBe("Success");
    expect(manifest(home, "orders")).toMatchObject({
      type: "telegram-bot",
      telegram: "our_cafe_bot",
      tokenEnv: "TELEGRAM_BOT_TOKEN",
    });
  });

  it("leaves a worker without a port alone when nothing says Telegram", async () => {
    const { deps, home } = makeDeps();
    botFolder(home, { "worker.py": 'import os\nKEY = os.environ["API_TOKEN"]\n' });
    const result = await run("app_register", deps, {
      id: "worker",
      name: "Nightly export",
      command: "python3 worker.py",
      cwd: "~/projects/cafe-bot",
    });
    expect(result._tag).toBe("Success");
    expect(manifest(home, "worker").type).toBeUndefined();
  });

  it("leaves a web app alone even when its code talks to Telegram", async () => {
    const { deps, home } = makeDeps();
    botFolder(home, { "app.js": 'fetch("https://api.telegram.org/bot" + process.env.TG_TOKEN)\n' });
    const result = await run("app_register", deps, {
      id: "shop",
      name: "Shop",
      port: 4000,
      command: "node app.js",
      cwd: "~/projects/cafe-bot",
    });
    expect(result._tag).toBe("Success");
    expect(manifest(home, "shop").type).toBeUndefined();
  });
});

describe("site_unpublish", () => {
  const sitesReply = (slugs: string[]): ConsoleReply => ({
    status: 200,
    body: { deploys: slugs.map((slug) => ({ slug, url: `https://${slug}.uno4.me/` })) },
  });

  it("always asks, and tells the person's Uno Work to take the site down on Allow", async () => {
    let live = ["team-site"];
    const { deps, recorded } = makeDeps({
      runtimeMode: "full-access",
      console: (request) => {
        if (request.method === "GET") return sitesReply(live);
        return { status: 403, body: { error: "FORBIDDEN" } };
      },
    });
    // The person's Allow: their own session deletes the site before the tool runs.
    const requestApproval = deps.requestApproval;
    const withAllow: UnoWorkToolDeps = {
      ...deps,
      clientActionWaitMs: 3_000,
      requestApproval: (input) =>
        requestApproval(input).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              // Their app answers the approval first and deletes right after.
              if (input.clientAction?.kind === "site-unpublish") {
                setTimeout(() => {
                  live = [];
                }, 200);
              }
            }),
          ),
        ),
    };
    const result = await run("site_unpublish", withAllow, { slug: "team-site" });
    expect(result._tag).toBe("Success");
    expect(recorded.approvals[0]).toMatchObject({
      tool: "site_unpublish",
      sensitive: true,
      clientAction: {
        kind: "site-unpublish",
        slug: "team-site",
        // The address goes along: the app closes the panel tabs still showing the site.
        url: expect.stringMatching(/^https:\/\/team-site\.[a-z0-9.-]+\/?$/),
      },
    });
    // The computer's own token never had to delete anything.
    expect(recorded.console.some((request) => request.method === "DELETE")).toBe(false);
  });

  it("does nothing when declined", async () => {
    const { deps, recorded } = makeDeps({
      approval: "denied",
      console: () => sitesReply(["team-site"]),
    });
    const result = await run("site_unpublish", deps, { slug: "team-site" });
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure.message).toContain("declined");
    expect(recorded.console.some((request) => request.method === "DELETE")).toBe(false);
  });

  it("doesn't ask about a site that isn't there", async () => {
    const { deps, recorded } = makeDeps({ console: () => sitesReply(["other"]) });
    const result = await run("site_unpublish", deps, { slug: "team-site" });
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure.message).toContain("no site");
    expect(recorded.approvals).toEqual([]);
  });

  it("says so plainly when the site is still up after Allow", async () => {
    const { deps } = makeDeps({
      console: (request) =>
        request.method === "GET"
          ? sitesReply(["team-site"])
          : { status: 403, body: { error: "FORBIDDEN" } },
    });
    const result = await run(
      "site_unpublish",
      { ...deps, clientActionWaitMs: 0 },
      {
        slug: "team-site",
      },
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure.message).toContain("still online");
      expect(result.failure.message).toContain("Apps & sites");
    }
  });
});

describe("sites: password and forms", () => {
  it("sets a password without asking (it only closes the site), and returns it to tell them", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "approval-required" });
    const result = await run("site_set_password", deps, {
      slug: "team-site",
      password: "correct-horse-battery",
    });
    expect(result._tag).toBe("Success");
    expect(recorded.approvals).toEqual([]);
    expect(recorded.console[0]).toEqual({
      method: "PUT",
      path: "/api/v1/deploys/team-site/password",
      body: { password: "correct-horse-battery" },
    });
    if (result._tag === "Success") {
      // No open link from hosting: the password is the only way in.
      expect(result.success).toMatchObject({
        hasPassword: true,
        password: "correct-horse-battery",
      });
    }
  });

  it("gives a link instead of the password when hosting makes one", async () => {
    const { deps } = makeDeps({
      console: (request) =>
        request.path.endsWith("/open-link")
          ? { status: 200, body: { url: "https://team-site.uno4.me/?k=abc", expires_at: 2_000 } }
          : { status: 200, body: {} },
    });
    const result = await run("site_set_password", deps, { slug: "team-site" });
    if (result._tag !== "Success") throw new Error("site_set_password failed");
    expect(result.success).toMatchObject({ openUrl: "https://team-site.uno4.me/?k=abc" });
    expect(result.success).not.toHaveProperty("password");
  });

  it("site_open_link makes a fresh link, for a day by default", async () => {
    const { deps, recorded } = makeDeps({
      runtimeMode: "approval-required",
      console: () => ({
        status: 200,
        body: { url: "https://team-site.uno4.me/?k=abc", expires_at: 2_000_000_000 },
      }),
    });
    const result = await run("site_open_link", deps, { slug: "team-site" });
    if (result._tag !== "Success") throw new Error("site_open_link failed");
    expect(recorded.approvals).toEqual([]);
    expect(recorded.console).toEqual([
      {
        method: "POST",
        path: "/api/v1/deploys/team-site/open-link",
        body: { ttl_seconds: 86_400 },
      },
    ]);
    expect(result.success).toMatchObject({
      url: "https://team-site.uno4.me/?k=abc",
      expiresAt: new Date(2_000_000_000_000).toISOString(),
    });
  });

  it("site_open_link says what's wrong with a site that needs no link", async () => {
    const open = makeDeps({ console: () => ({ status: 409, body: { code: "NOT_PROTECTED" } }) });
    expect(await run("site_open_link", open.deps, { slug: "team-site" })).toMatchObject({
      _tag: "Failure",
    });
    const missing = makeDeps({ console: () => ({ status: 404, body: {} }) });
    const result = await run("site_open_link", missing.deps, { slug: "team-site" });
    expect(JSON.stringify(result)).toContain("no site “team-site”");
  });

  it("site_open_link names the latest reports when the name is wrong", async () => {
    const { deps, home } = makeDeps({ console: () => ({ status: 404, body: {} }) });
    await recordReport(home, {
      slug: "r-abcdefghij",
      threadId: "t1",
      title: "Итоги",
      source: "/a/b.md",
      url: "https://r-abcdefghij.uno4.me/__open?t=1",
      expiresAtMs: 1,
      createdAtMs: 1,
    });
    const result = await run("site_open_link", deps, { slug: "shop-report" });
    expect(JSON.stringify(result)).toContain("r-abcdefghij (Итоги)");
  });

  it("generates a readable password and can remove it", async () => {
    const generated = makeDeps();
    const result = await run("site_set_password", generated.deps, { slug: "team-site" });
    const sent = generated.recorded.console[0]?.body as { password: string };
    expect(sent.password).toMatch(/^[a-z]+-[a-z]+-\d{4}-[a-z]+$/);
    expect(sent.password.length).toBeGreaterThanOrEqual(10);
    if (result._tag === "Success")
      expect(result.success).toMatchObject({ password: sent.password });

    const removed = makeDeps();
    await run("site_set_password", removed.deps, { slug: "team-site", remove: true });
    expect(removed.recorded.console[0]?.body).toEqual({ password: "" });
    expect(removed.recorded.approvals).toEqual([]);
  });

  it("explains a missing right instead of sending the person to do it by hand", async () => {
    const { deps } = makeDeps({
      console: () => ({ status: 403, body: { error: "WORK_MACHINE_SCOPE_DISABLED" } }),
    });
    const result = await run("site_set_password", deps, { slug: "team-site" });
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure.message).toContain("isn't allowed");
  });

  it("keeps the other channels when changing one, and returns the Telegram link", async () => {
    const { deps, recorded } = makeDeps({
      console: (request) => {
        if (request.method === "GET") {
          return {
            status: 200,
            body: {
              enabled: true,
              webhook: { url: "https://hooks.example.com/a" },
              telegram: { chat_id: 111, via: "uno_bot" },
            },
          };
        }
        if (request.path.endsWith("/telegram-link")) {
          return { status: 200, body: { url: "https://t.me/uno_forms_bot?start=forms_x" } };
        }
        return {
          status: 200,
          body: {
            email: { to: "me@example.com", confirmed: false },
            webhook: { url: "https://hooks.example.com/a" },
            telegram: { chat_id: 111, via: "uno_bot" },
          },
        };
      },
    });
    const result = await run("site_forms_set", deps, {
      slug: "team-site",
      email: "me@example.com",
      telegram: true,
    });
    expect(result._tag).toBe("Success");
    // Email (confirmed by a link) and the person's own Telegram don't ask.
    expect(recorded.approvals).toEqual([]);
    expect(recorded.console[1]).toEqual({
      method: "PUT",
      path: "/api/v1/deploys/team-site/forms",
      body: {
        email: { to: "me@example.com" },
        webhook: { url: "https://hooks.example.com/a" },
        telegram: { chat_id: 111 },
      },
    });
    expect(recorded.console[2]).toMatchObject({
      method: "POST",
      path: "/api/v1/deploys/team-site/forms/telegram-link",
    });
    if (result._tag === "Success") {
      expect(result.success).toMatchObject({
        telegramLink: "https://t.me/uno_forms_bot?start=forms_x",
        delivery: { email: { to: "me@example.com", confirmed: false } },
      });
      expect(JSON.stringify(result.success)).not.toContain("111");
    }
  });

  it("switches a channel off with an empty string and refuses a non-https webhook", async () => {
    const { deps, recorded } = makeDeps({
      console: (request) =>
        request.method === "GET"
          ? { status: 200, body: { email: { to: "me@example.com", confirmed: true } } }
          : { status: 200, body: {} },
    });
    await run("site_forms_set", deps, { slug: "team-site", email: "" });
    expect(recorded.console[1]?.body).toEqual({});

    const bad = await run("site_forms_set", makeDeps().deps, {
      slug: "team-site",
      webhookUrl: "http://plain.example.com",
    });
    expect(bad._tag).toBe("Failure");
  });

  it("reads delivery and answers without asking", async () => {
    const { deps, recorded } = makeDeps({
      runtimeMode: "approval-required",
      console: (request) =>
        request.path.includes("submissions")
          ? { status: 200, body: { submissions: [{ id: 1 }], total: 1 } }
          : { status: 200, body: { email: { to: "me@example.com", confirmed: true } } },
    });
    const result = await run("site_forms_get", deps, { slug: "team-site", submissions: 5 });
    expect(result._tag).toBe("Success");
    expect(recorded.approvals).toEqual([]);
    expect(recorded.console[1]?.path).toBe("/api/v1/deploys/team-site/forms/submissions?limit=5");
  });

  it("lists sites with the address hosting answers with", async () => {
    const { deps } = makeDeps({
      console: () => ({
        status: 200,
        body: {
          deploys: [
            { slug: "team-site", has_password: true, url: "https://team-site.uno4.me" },
            { slug: "no-url" },
            {
              slug: "acme-deck",
              access: { mode: "people", emails_count: 3, domains: ["acme.com"] },
            },
          ],
        },
      }),
    });
    const result = await run("sites_list", deps);
    if (result._tag !== "Success") throw new Error("sites_list failed");
    expect(result.success).toEqual({
      sites: [
        {
          slug: "team-site",
          url: "https://team-site.uno4.me/",
          hasPassword: true,
          access: "password",
          customDomain: null,
          sizeBytes: null,
          updatedAt: null,
        },
        {
          slug: "no-url",
          url: "https://no-url.uno4.me/",
          hasPassword: false,
          access: "public",
          customDomain: null,
          sizeBytes: null,
          updatedAt: null,
        },
        {
          slug: "acme-deck",
          url: "https://acme-deck.uno4.me/",
          hasPassword: false,
          access: "people",
          people: 3,
          domains: ["acme.com"],
          customDomain: null,
          sizeBytes: null,
          updatedAt: null,
        },
      ],
      reports: [],
    });
  });

  it("keeps reports out of the person's sites and lists them apart", async () => {
    const { deps, home } = makeDeps({
      console: () => ({
        status: 200,
        body: { deploys: [{ slug: "menu" }, { slug: "r-0123456789" }] },
      }),
    });
    await recordReport(home, {
      slug: "r-0123456789",
      threadId: "t1",
      title: "Отчёт",
      source: "/a/report.md",
      url: "https://r-0123456789.uno4.me/?k=abc",
      expiresAtMs: Date.now() + 60_000,
      createdAtMs: 1,
    });
    const result = await run("sites_list", deps);
    if (result._tag !== "Success") throw new Error("sites_list failed");
    const { sites, reports } = result.success as {
      sites: { slug: string }[];
      reports: { slug: string }[];
    };
    expect(sites.map((site) => site.slug)).toEqual(["menu"]);
    expect(reports.map((report) => report.slug)).toEqual(["r-0123456789"]);
  });

  it("rejects slugs that could leave the site's path", async () => {
    const { deps, recorded } = makeDeps();
    const result = await run("site_set_password", deps, { slug: "../boxes/1" });
    expect(result._tag).toBe("Failure");
    expect(recorded.console).toEqual([]);
  });
});

describe("databases", () => {
  const DSN = "postgres://shop:s3cr3t-pa55@10.0.0.7:5432/shop";
  const dbConsole = (request: ConsoleRequest): ConsoleReply => {
    if (request.path.endsWith("/dsn")) {
      return {
        status: 200,
        body: { dsn: DSN, db_name: "shop", db_user: "shop", password: "s3cr3t-pa55" },
      };
    }
    if (request.method === "POST") {
      return { status: 201, body: { id: 7, name: "shop", engine: "postgres", status: "creating" } };
    }
    return {
      status: 200,
      body: { databases: [{ id: 7, name: "shop", dsn: "postgres://shop:${PGPASSWORD}@x" }] },
    };
  };

  it("creates a database without a question; in Ask mode a decline stops it", async () => {
    const { deps, recorded } = makeDeps({ console: dbConsole });
    const result = await run("db_create", deps, { name: "shop" });
    expect(result._tag).toBe("Success");
    expect(recorded.approvals).toEqual([]);
    expect(recorded.console[0]).toEqual({
      method: "POST",
      path: "/api/v1/databases",
      body: { name: "shop", ram_mb: 1024, disk_gb: 10 },
    });

    const declined = makeDeps({
      console: dbConsole,
      runtimeMode: "approval-required",
      approval: "denied",
    });
    await run("db_create", declined.deps, { name: "shop" });
    expect(declined.recorded.approvals[0]).toMatchObject({
      tool: "db_create",
      title: "Create a database “shop”",
    });
    expect(declined.recorded.console).toEqual([]);
  });

  it("respects agent access off", async () => {
    const { deps, recorded } = makeDeps({ console: dbConsole, agentAccess: "off" });
    expect((await run("db_list", deps))._tag).toBe("Failure");
    expect((await run("db_create", deps, { name: "shop" }))._tag).toBe("Failure");
    expect(recorded.console).toEqual([]);
  });

  it("lists databases without connection strings", async () => {
    const { deps } = makeDeps({ console: dbConsole });
    const result = await run("db_list", deps);
    expect(result._tag).toBe("Success");
    expect(JSON.stringify(result)).not.toContain("postgres://");
  });

  it("writes the connection string to .env (0600) and never returns it", async () => {
    const { deps, home } = makeDeps({ console: dbConsole });
    const project = path.join(home, "projects", "notes");
    const result = await run("db_connection", deps, { databaseId: 7 });
    expect(result._tag).toBe("Success");
    expect(JSON.stringify(result)).not.toContain("s3cr3t");
    const envFile = path.join(project, ".env");
    expect(readFileSync(envFile, "utf8")).toBe(`DATABASE_URL=${DSN}\n`);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);

    // A second variable keeps the first.
    await run("db_connection", deps, { databaseId: 7, envName: "SHOP_DB" });
    expect(readFileSync(envFile, "utf8")).toBe(`DATABASE_URL=${DSN}\nSHOP_DB=${DSN}\n`);
  });

  it("won't write outside the chat's folder", async () => {
    const { deps, recorded } = makeDeps({ console: dbConsole });
    const result = await run("db_connection", deps, { databaseId: 7, cwd: "~/other-project" });
    expect(result._tag).toBe("Failure");
    expect(recorded.console).toEqual([]);
  });
});

describe("console credential", () => {
  it("uses the machine token, then an account key, never the AI key", () => {
    const settings = (uno: Record<string, unknown>) => ({ uno }) as unknown as ServerSettings;
    expect(consoleToken(settings({ apiKey: "unollm_x", boxToken: "uno_agt_m" }))).toBe("uno_agt_m");
    expect(consoleToken(settings({ apiKey: "acct-key" }))).toBe("acct-key");
    expect(consoleToken(settings({ apiKey: "unollm_x" }))).toBe("");
  });

  it("reads a file answer as bytes, and an error of a file request as JSON", async () => {
    const fetchImpl = (async (input: string | URL | Request) =>
      String(input).endsWith("/0")
        ? new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: {
              "content-type": "application/pdf",
              "content-disposition": 'attachment; filename="a.pdf"',
            },
          })
        : new Response(JSON.stringify({ error: "not_found" }), { status: 404 })) as typeof fetch;
    const file = await consoleRequest({
      method: "GET",
      path: "/api/v1/work/mail/messages/m1/attachments/0",
      binary: true,
      baseUrl: "https://console.test",
      token: "uno_agt_m",
      fetchImpl,
    });
    expect(file).toMatchObject({
      status: 200,
      body: null,
      contentType: "application/pdf",
      contentDisposition: 'attachment; filename="a.pdf"',
    });
    expect([...(file.bytes ?? [])]).toEqual([1, 2, 3]);
    const missing = await consoleRequest({
      method: "GET",
      path: "/api/v1/work/mail/messages/m1/attachments/9",
      binary: true,
      baseUrl: "https://console.test",
      token: "uno_agt_m",
      fetchImpl,
    });
    expect(missing).toEqual({ status: 404, body: { error: "not_found" } });
  });
});

describe("image_generate", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);

  it("saves the picture in the chat's folder, shows it and returns the path", async () => {
    const { deps, recorded, home } = makeDeps();
    const prompts: string[] = [];
    const models: (string | undefined)[] = [];
    const withImages: UnoWorkToolDeps = {
      ...deps,
      images: {
        generate: ({ prompt, model }) =>
          Effect.sync(() => {
            prompts.push(prompt);
            models.push(model);
            return { bytes: PNG, model: "img-model", costUsd: 0.05 };
          }),
      },
    };
    const result = await run("image_generate", withImages, { prompt: "Red fox logo" });
    expect(result._tag).toBe("Success");
    const value = (result as { success: { path: string; displayPath: string; costUsd: number } })
      .success;
    expect(value.path.startsWith(path.join(home, "projects", "notes", "images"))).toBe(true);
    expect(value.path.endsWith(".png")).toBe(true);
    expect(value.costUsd).toBe(0.05);
    expect(readFileSync(value.path)).toEqual(Buffer.from(PNG));
    expect(prompts).toEqual(["Red fox logo"]);
    expect(models).toEqual(["design"]);
    expect(recorded.bridge.at(-1)).toMatchObject({
      method: "POST",
      path: "/api/browser/open",
      body: { file: value.path },
    });
    await run("image_generate", withImages, { prompt: "Fox", model: "fast" });
    const unknown = await run("image_generate", withImages, { prompt: "Fox", model: "sora" });
    expect(unknown._tag).toBe("Failure");
    expect(models).toEqual(["design", "fast"]);
  });

  it("asks in Ask mode (it spends money) and explains a missing gateway", async () => {
    expect(toolLevel(tool("image_generate"), { prompt: "x" })).toBe("change");
    const { deps } = makeDeps();
    const result = await run("image_generate", deps, { prompt: "x" });
    expect(result._tag).toBe("Failure");
  });
});

describe("browser_command login", () => {
  it("goes to the daemon's login route with only the site", async () => {
    const { deps, recorded } = makeDeps();
    const result = await run("browser_command", deps, { login: "x.com" });
    expect(result._tag).toBe("Success");
    expect(recorded.bridge.at(-1)).toMatchObject({
      method: "POST",
      path: "/api/browser/login",
      body: { site: "x.com" },
    });
  });

  it("refuses login mixed with a command, and a call with neither", async () => {
    const { deps, recorded } = makeDeps();
    expect((await run("browser_command", deps, { login: "x.com", command: "type" }))._tag).toBe(
      "Failure",
    );
    expect((await run("browser_command", deps, {}))._tag).toBe("Failure");
    expect(recorded.bridge).toEqual([]);
  });
});

// The harnesses name the tool differently; the feed never shows these ids.
const harnessToolIds = (name: string) => [
  `uno-work_${name}`,
  `mcp__uno-work__${name}`,
  `mcp__uno_work__${name}`,
  `mcp_uno_work_${name}`,
];

describe("report_publish", () => {
  const withReports = (
    options: Parameters<typeof makeDeps>[0] = {},
    publishFails = false,
  ): ReturnType<typeof makeDeps> & {
    published: Parameters<NonNullable<UnoWorkToolDeps["reports"]>["publish"]>[0][];
  } => {
    const made = makeDeps({
      console: () => ({
        status: 200,
        body: { url: "https://r-x.uno4.me/?k=abc", expires_at: 2_000_000_000 },
      }),
      ...options,
    });
    const published: Parameters<NonNullable<UnoWorkToolDeps["reports"]>["publish"]>[0][] = [];
    const deps: UnoWorkToolDeps = {
      ...made.deps,
      reports: {
        resolveFile: (file) =>
          Effect.succeed(
            file.includes(".ssh")
              ? { ok: false as const, reason: "hidden files and keys never go" }
              : { ok: true as const, path: path.resolve(made.home, file) },
          ),
        publish: (input) =>
          publishFails
            ? Effect.fail({ message: "No more sites today." })
            : Effect.sync(() => {
                published.push(input);
                return { slug: input.slug } as never;
              }),
      },
    };
    return { ...made, deps, published };
  };

  it("publishes a private page, gives a link and never the password", async () => {
    const { deps, home, published, recorded } = withReports({ runtimeMode: "approval-required" });
    writeFileSync(path.join(home, "report.md"), "# Итоги\n\nТекст");
    const result = await run("report_publish", deps, { path: "report.md" });
    if (result._tag !== "Success")
      throw new Error(`report_publish failed: ${JSON.stringify(result)}`);
    expect(recorded.approvals).toEqual([]);
    expect(published).toHaveLength(1);
    const [page] = published;
    expect(isReportSlug(page!.slug)).toBe(true);
    expect(page!.html).toContain("<h1>Итоги</h1>");
    expect(result.success).toEqual({
      url: "https://r-x.uno4.me/?k=abc",
      expiresAt: new Date(2_000_000_000_000).toISOString(),
      slug: page!.slug,
      title: "Итоги",
    });
    expect(JSON.stringify(result.success)).not.toContain(page!.password!);
    expect(recorded.console[0]).toMatchObject({ body: { ttl_seconds: 86_400 } });
    const [entry] = await readReports(home);
    expect(entry).toMatchObject({ slug: page!.slug, url: "https://r-x.uno4.me/?k=abc" });
  });

  it("updates the same report when the chat publishes the file again", async () => {
    const { deps, home, published } = withReports();
    writeFileSync(path.join(home, "report.md"), "# Итоги");
    await run("report_publish", deps, { path: "report.md" });
    await run("report_publish", deps, { path: "report.md" });
    expect(published[1]?.slug).toBe(published[0]?.slug);
    expect(await readReports(home)).toHaveLength(1);
  });

  it("refuses what send_file refuses, and files that aren't pages", async () => {
    const { deps, home, published } = withReports();
    writeFileSync(path.join(home, "photo.png"), "x");
    expect(JSON.stringify(await run("report_publish", deps, { path: "~/.ssh/id.md" }))).toContain(
      "hidden files and keys never go",
    );
    expect(JSON.stringify(await run("report_publish", deps, { path: "photo.png" }))).toContain(
      "Markdown or HTML",
    );
    expect(published).toEqual([]);
  });

  it("refuses a report too long to read", async () => {
    const { deps, home } = withReports();
    writeFileSync(path.join(home, "big.md"), "x".repeat(REPORT_MAX_BYTES + 1));
    expect(JSON.stringify(await run("report_publish", deps, { path: "big.md" }))).toContain("2 MB");
  });

  it("keeps a page nobody can open from holding a slug", async () => {
    const { deps, home } = withReports({ console: () => ({ status: 500, body: {} }) });
    writeFileSync(path.join(home, "report.md"), "# Итоги");
    const result = await run("report_publish", deps, { path: "report.md" });
    expect(JSON.stringify(result)).toContain("no link came back");
    const [entry] = await readReports(home);
    expect(entry?.expiresAtMs).toBeLessThanOrEqual(Date.now());
  });

  it("passes on what hosting says at the account's limit", async () => {
    const { deps, home } = withReports({}, true);
    writeFileSync(path.join(home, "report.md"), "# Итоги");
    expect(JSON.stringify(await run("report_publish", deps, { path: "report.md" }))).toContain(
      "No more sites today",
    );
  });
});

describe("the chat feed tells every uno-work tool in plain words", () => {
  it("has a line for each tool while it runs, when it is done and when it failed", () => {
    for (const tool of UNO_WORK_TOOLS) {
      for (const id of harnessToolIds(tool.name)) {
        const running = describeToolActivity({
          summary: id,
          kind: "tool.updated",
          payload: { status: "inProgress" },
        });
        const done = describeToolActivity({
          summary: id,
          kind: "tool.completed",
          payload: { status: "completed", detail: "{}" },
        });
        const failed = describeToolActivity({
          summary: id,
          kind: "tool.completed",
          payload: { status: "failed", detail: "Something went wrong." },
        });
        for (const human of [running, done, failed]) {
          expect(human, `${id} has no line`).toBeDefined();
          expect(human!.label, id).not.toMatch(/_|[{}<>]|\bmcp\b/i);
          // Its own wording, not the tool id turned into words.
          expect(human!.label.toLowerCase(), id).not.toBe(tool.name.replace(/_/g, " "));
        }
        expect(running!.label, id).toMatch(/…$/);
        expect(failed!.failed, id).toBe(true);
      }
    }
  });
});

describe("assistant_connect: the built-in assistant, in a bot of its own", () => {
  const withAssistant = (
    deps: UnoWorkToolDeps,
    status: {
      telegramLinked: boolean;
      telegramBot?: "own" | "shared" | "none";
      gmail?: { available: boolean; connected: boolean };
      windowOpen?: boolean;
    },
  ) => {
    let opened = 0;
    let cards = 0;
    const next: UnoWorkToolDeps = {
      ...deps,
      assistant: {
        status: Effect.succeed({
          chat: { id: "thread-uno", title: "Uno" },
          telegramLinked: status.telegramLinked,
          telegramBot: status.telegramBot ?? "none",
          tools: status.gmail
            ? [{ provider: "gmail", name: "Gmail & Calendar", ...status.gmail }]
            : null,
        }),
        openTelegram: Effect.sync(() => {
          opened += 1;
          return { ok: status.windowOpen ?? true };
        }),
        requestBotToken: Effect.sync(() => {
          cards += 1;
          return { opened: true };
        }),
      },
    };
    return { deps: next, opened: () => opened, cards: () => cards };
  };

  const adviceOf = (result: unknown) =>
    ((result as { success: Record<string, unknown> }).success.tellThePerson as string[]).join("\n");

  it("runs without asking, even in Ask mode (it only reads and shows a card)", () => {
    expect(toolLevel(tool("assistant_connect"), {})).toBe("safe");
  });

  it("no bot yet: the token card for its own bot in this chat, first", async () => {
    const { deps } = makeDeps({ runtimeMode: "approval-required" });
    const assistant = withAssistant(deps, { telegramLinked: false });
    const result = await run("assistant_connect", assistant.deps, { open: "telegram" });
    expect(result._tag).toBe("Success");
    const value = (result as { success: Record<string, unknown> }).success;
    expect(assistant.cards()).toBe(1);
    expect(assistant.opened()).toBe(0);
    expect(value.assistant).toBe("Uno");
    expect(value.telegram).toEqual({ linked: false, bot: "none", step: "token-card" });
    const advice = adviceOf(result);
    expect(advice).toMatch(/Don't build a bot or app/);
    expect(advice).toMatch(/Open @BotFather → \/newbot → name it → paste the token/);
    expect(advice).toMatch(/never offer Uno's shared bot/);
    expect(advice).toMatch(/Never ask for a mail password or an app password/);
  });

  it("Uno's shared bot with no chat linked: its own bot instead", async () => {
    const { deps } = makeDeps();
    const assistant = withAssistant(deps, { telegramLinked: false, telegramBot: "shared" });
    const result = await run("assistant_connect", assistant.deps, { open: "telegram" });
    expect(assistant.cards()).toBe(1);
    expect((result as { success: Record<string, unknown> }).success.telegram).toMatchObject({
      step: "token-card",
    });
  });

  it("its own bot is there but no chat yet: the Start step, no second card", async () => {
    const { deps } = makeDeps();
    const assistant = withAssistant(deps, { telegramLinked: false, telegramBot: "own" });
    const result = await run("assistant_connect", assistant.deps, { open: "telegram" });
    expect(assistant.cards()).toBe(0);
    expect(assistant.opened()).toBe(1);
    expect(adviceOf(result)).toMatch(/Open in Telegram, then Start/);
  });

  it("doesn't open anything once Telegram is linked", async () => {
    const { deps } = makeDeps();
    const assistant = withAssistant(deps, {
      telegramLinked: true,
      telegramBot: "own",
      gmail: { available: true, connected: true },
    });
    const result = await run("assistant_connect", assistant.deps, { open: "telegram" });
    const value = (result as { success: Record<string, unknown> }).success;
    expect(assistant.opened()).toBe(0);
    expect(assistant.cards()).toBe(0);
    expect(value.gmail).toBe("connected");
  });

  it("own bot, no window open: tells the way by hand", async () => {
    const { deps } = makeDeps();
    const assistant = withAssistant(deps, {
      telegramLinked: false,
      telegramBot: "own",
      windowOpen: false,
    });
    const result = await run("assistant_connect", assistant.deps, { open: "telegram" });
    expect(adviceOf(result)).toMatch(/open Uno in the sidebar, then Connect, Telegram/);
  });

  it("without arguments: points at open: telegram and the card, never at Uno's shared bot", async () => {
    const { deps } = makeDeps();
    const assistant = withAssistant(deps, { telegramLinked: false });
    const result = await run("assistant_connect", assistant.deps, {});
    expect(assistant.cards()).toBe(0);
    const advice = adviceOf(result);
    expect(advice).toMatch(/Create your assistant's bot/);
    expect(advice).not.toMatch(/no BotFather/);
  });

  it("without the wiring: an error that still points at the sidebar", async () => {
    const { deps } = makeDeps();
    const result = await run("assistant_connect", deps, {});
    expect(result._tag).toBe("Failure");
  });
});

describe("assistant_groups: who the assistant answers in Telegram groups", () => {
  const FAMILY = "-100111";
  const person = (
    id: string,
    name: string,
    flags: { owner?: boolean; selected?: boolean; username?: string } = {},
  ) => ({
    id,
    name,
    username: flags.username ?? null,
    owner: flags.owner ?? false,
    selected: flags.selected ?? false,
    allowed: (flags.owner ?? false) || (flags.selected ?? false),
  });
  const view = (supported = true) => ({
    supported,
    botUsername: "my_bot",
    groups: [
      {
        chatId: FAMILY,
        title: "Family",
        members: "selected" as const,
        people: [
          person("42", "Misha", { owner: true }),
          person("7", "Anna", { selected: true, username: "anna_k" }),
          person("8", "Dima"),
        ],
      },
    ],
    pending: [{ chatId: "-100999", title: "Book club" }],
  });
  const withGroups = (deps: UnoWorkToolDeps, supported = true) => {
    const calls: Array<Record<string, unknown>> = [];
    const next: UnoWorkToolDeps = {
      ...deps,
      assistant: {
        status: Effect.die("not used"),
        openTelegram: Effect.succeed({ ok: true }),
        groups: {
          list: Effect.succeed(view(supported)),
          set: (input) =>
            Effect.sync(() => {
              calls.push(input);
              return { ok: true as const, result: view() };
            }),
        },
      },
    };
    return { deps: next, calls };
  };
  const valueOf = (result: unknown) => (result as { success: Record<string, unknown> }).success;

  it("reading runs freely; a change follows the chat's mode", () => {
    expect(toolLevel(tool("assistant_groups"), {})).toBe("safe");
    expect(toolLevel(tool("assistant_groups"), { group: "Family" })).toBe("safe");
    for (const args of [
      { group: "Family", access: "everyone" },
      { group: "Family", people: ["Anna"] },
      { group: "Family", add: ["Dima"] },
      { group: "Family", remove: ["Anna"] },
    ]) {
      expect(toolLevel(tool("assistant_groups"), args)).toBe("change");
    }
  });

  it("lists the groups, who is heard and what is waiting", async () => {
    const { deps } = withGroups(makeDeps().deps);
    const value = valueOf(await run("assistant_groups", deps, {}));
    expect(value.groups).toEqual([
      {
        group: "Family",
        chatId: FAMILY,
        access: "selected",
        people: [
          { name: "Misha", id: "42", heard: true, owner: true },
          { name: "Anna", username: "@anna_k", id: "7", heard: true },
          { name: "Dima", id: "8", heard: false },
        ],
      },
    ]);
    expect(value.waiting).toEqual([{ group: "Book club", chatId: "-100999" }]);
    expect((value.tellThePerson as string[]).join(" ")).toMatch(/Book club/);
  });

  it("everyone in a group, by its name", async () => {
    const { deps, calls } = withGroups(makeDeps().deps);
    const result = await run("assistant_groups", deps, { group: "family", access: "everyone" });
    expect(result._tag).toBe("Success");
    expect(calls).toEqual([{ chatId: FAMILY, members: "anyone", userIds: ["7"] }]);
    expect(valueOf(result).changed).toBe("Family");
  });

  it("adds a person to the picked list by name, keeps the others", async () => {
    const { deps, calls } = withGroups(makeDeps().deps);
    await run("assistant_groups", deps, { group: "Family", add: ["Dima"] });
    expect(calls).toEqual([{ chatId: FAMILY, members: "selected", userIds: ["7", "8"] }]);
  });

  it("the whole list replaces the old one; remove takes a person off", async () => {
    const { deps, calls } = withGroups(makeDeps().deps);
    await run("assistant_groups", deps, { group: FAMILY, access: "selected", people: ["Dima"] });
    await run("assistant_groups", deps, { group: FAMILY, add: ["Dima"], remove: ["@anna_k"] });
    expect(calls.map((call) => call.userIds)).toEqual([["8"], ["8"]]);
  });

  it("only me", async () => {
    const { deps, calls } = withGroups(makeDeps().deps);
    await run("assistant_groups", deps, { group: "Family", access: "me" });
    expect(calls[0]).toMatchObject({ chatId: FAMILY, members: "owners" });
  });

  it("a waiting group is added by the same call", async () => {
    const { deps, calls } = withGroups(makeDeps().deps);
    await run("assistant_groups", deps, { group: "Book club", access: "me" });
    expect(calls).toEqual([{ chatId: "-100999", members: "owners", userIds: [] }]);
  });

  it("someone the bot never saw: says how they get on the list, changes nothing", async () => {
    const { deps, calls } = withGroups(makeDeps().deps);
    const result = await run("assistant_groups", deps, { group: "Family", add: ["Zed"] });
    expect(result._tag).toBe("Failure");
    expect(JSON.stringify(result)).toMatch(/Not seen in this group yet: Zed/);
    expect(calls).toEqual([]);
  });

  it("an unknown group: names the ones it knows", async () => {
    const { deps, calls } = withGroups(makeDeps().deps);
    const result = await run("assistant_groups", deps, { group: "Nope", access: "everyone" });
    expect(result._tag).toBe("Failure");
    expect(JSON.stringify(result)).toMatch(/Known: Family, Book club/);
    expect(calls).toEqual([]);
  });

  it("selected with nobody named is refused", async () => {
    const { deps, calls } = withGroups(makeDeps().deps);
    const result = await run("assistant_groups", deps, {
      group: "Family",
      access: "selected",
      people: [],
    });
    expect(result._tag).toBe("Failure");
    expect(calls).toEqual([]);
  });

  it("Uno's shared bot: says groups need the assistant's own bot", async () => {
    const { deps, calls } = withGroups(makeDeps().deps, false);
    const value = valueOf(await run("assistant_groups", deps, { group: "Family", access: "me" }));
    expect(value.supported).toBe(false);
    expect(calls).toEqual([]);
  });

  it("hear_all (Uno's bot, 23.11): keeps who is heard, own bot refused", async () => {
    expect(toolLevel(tool("assistant_groups"), { group: "Family", hear_all: true })).toBe("change");
    const base = makeDeps().deps;
    const calls: Array<Record<string, unknown>> = [];
    const shared = { ...view(), bot: "shared" as const, readsAll: false };
    const deps: UnoWorkToolDeps = {
      ...base,
      assistant: {
        status: Effect.die("not used"),
        openTelegram: Effect.succeed({ ok: true }),
        groups: {
          list: Effect.succeed(shared),
          set: (input) =>
            Effect.sync(() => {
              calls.push(input);
              return { ok: true as const, result: shared };
            }),
        },
      },
    };
    const value = valueOf(await run("assistant_groups", deps, { group: "Family", hear_all: true }));
    expect(calls).toEqual([{ chatId: FAMILY, members: "selected", userIds: ["7"], hearAll: true }]);
    expect(String(value.hears)).toMatch(/once Uno's bot can read whole groups/);
    const own = withGroups(makeDeps().deps);
    const refused = await run("assistant_groups", own.deps, { group: "Family", hear_all: true });
    expect(refused._tag).toBe("Failure");
    expect(own.calls).toEqual([]);
  });

  it("without the wiring: an error that points at Settings", async () => {
    const result = await run("assistant_groups", makeDeps().deps, {});
    expect(result._tag).toBe("Failure");
  });

  it("a chat holding a stranger's text asks before even reading the groups", () => {
    expect(outsideTextAsks("assistant_groups", {})).toBe(true);
  });
});

describe("computer_cleanup", () => {
  const usage = (home: string) => ({
    home,
    path: home,
    scanning: false,
    scannedAt: null,
    totalBytes: 9 * 1024 ** 3,
    entries: [
      { name: "projects", path: path.join(home, "projects"), bytes: 6 * 1024 ** 3, isDir: true },
    ],
    unreadable: 0,
    volumes: [{ label: "Disk", mount: home, totalGb: 20, usedGb: 18, freeGb: 2 }],
    cleanables: [
      {
        id: "go-cache",
        label: "Go build cache",
        description: "",
        bytes: 3 * 1024 ** 3,
        canClean: true,
        blockedReason: null,
      },
      {
        id: "trash",
        label: "Trash",
        description: "",
        bytes: 1024 ** 3,
        canClean: true,
        blockedReason: null,
      },
      {
        id: "npm-cache",
        label: "npm download cache",
        description: "",
        bytes: 200 * 1024 ** 2,
        canClean: true,
        blockedReason: null,
      },
    ],
    docker: {
      access: "not-running" as const,
      imagesBytes: null,
      containersBytes: null,
      volumesBytes: null,
      buildCacheBytes: null,
      reclaimableBytes: null,
    },
    outsideHomeBytes: null,
    error: null,
  });

  const withDisk = (options: Parameters<typeof makeDeps>[0] = {}) => {
    const made = makeDeps(options);
    const cleaned: string[] = [];
    const deps: UnoWorkToolDeps = {
      ...made.deps,
      disk: {
        usage: Effect.succeed(usage(made.home)),
        clean: ({ id }) =>
          Effect.sync(() => {
            cleaned.push(id);
            return { freedBytes: id === "go-cache" ? 3 * 1024 ** 3 : 200 * 1024 ** 2, message: "" };
          }),
      },
    };
    return { ...made, deps, cleaned };
  };

  it("looks without asking and never offers the Trash", async () => {
    const { deps, recorded, cleaned } = withDisk({ runtimeMode: "approval-required" });
    const result = await run("computer_cleanup", deps, {});
    expect(result._tag).toBe("Success");
    if (result._tag !== "Success") return;
    const answer = result.success as {
      cleanable: Array<{ id: string; size: string }>;
      biggestInHome: unknown[];
    };
    expect(answer.cleanable.map((item) => item.id)).toEqual(["go-cache", "npm-cache"]);
    expect(answer.cleanable[0]?.size).toBe("3.0 GB");
    expect(answer.biggestInHome).toEqual([{ path: "~/projects", size: "6.0 GB" }]);
    expect(recorded.approvals).toEqual([]);
    expect(cleaned).toEqual([]);
  });

  it("apply empties the caches (asking in Ask mode) and keeps the Trash", async () => {
    const { deps, recorded, cleaned } = withDisk({ runtimeMode: "approval-required" });
    const result = await run("computer_cleanup", deps, { apply: true });
    expect(result._tag).toBe("Success");
    expect(cleaned).toEqual(["go-cache", "npm-cache"]);
    expect(recorded.approvals).toHaveLength(1);
    if (result._tag === "Success") expect(result.success).toMatchObject({ freed: "3.2 GB" });
  });

  it("apply with only cleans just those", async () => {
    const { deps, cleaned } = withDisk();
    await run("computer_cleanup", deps, { apply: true, only: ["npm-cache", "trash"] });
    expect(cleaned).toEqual(["npm-cache"]);
  });
});

describe("the agent's own mailbox (mail_*)", () => {
  const MAILBOX = {
    available: true,
    reason: null,
    mailbox: {
      address: "misha-otter@uno4.me",
      local: "misha-otter",
      created_at: "2026-10-20T10:00:00Z",
      limits: { daily_per_mailbox: 50, sent_today: 3 },
    },
  };

  it("validates arguments before calling the console", () => {
    const send = tool("mail_send").inputSchema;
    expect(
      validateArgs(send, { to: ["ann@example.com"], subject: "Hi", text: "Hello" }),
    ).toBeNull();
    expect(validateArgs(send, { to: ["ann@example.com"], text: "Hello" })).toContain(
      "subject is required",
    );
    expect(
      validateArgs(send, { to: ["Ann <ann@example.com>"], subject: "s", text: "t" }),
    ).toContain("must match");
    expect(validateArgs(send, { to: "ann@example.com", subject: "s", text: "t" })).toContain(
      "must be an array",
    );
    expect(
      validateArgs(send, {
        to: ["a@b.co"],
        subject: "s",
        text: "t",
        attachments: Array(11).fill("x"),
      }),
    ).toContain("at most 10 items");
    expect(
      validateArgs(send, { to: ["a@b.co"], subject: "s", text: "t", bcc: ["x@y.z"] }),
    ).toContain("not a known field");
    const list = tool("mail_list").inputSchema;
    expect(validateArgs(list, { folder: "spam" })).toContain("inbox, sent, all");
    expect(validateArgs(list, { limit: 500 })).toContain("at most 50");
    const read = tool("mail_read").inputSchema;
    expect(validateArgs(read, { id: "../../etc" })).toContain("must match");
    const save = tool("mail_attachment_save").inputSchema;
    expect(validateArgs(save, { id: "m1" })).toContain("index is required");
    expect(validateArgs(save, { id: "m1", index: -1 })).toContain("at least 0");
  });

  it("mail_address: the address and today's count; a clear sentence when the flag is off", async () => {
    const on = makeDeps({ console: () => ({ status: 200, body: MAILBOX }) });
    const result = await run("mail_address", on.deps);
    expect(result._tag).toBe("Success");
    expect(result._tag === "Success" && result.success).toMatchObject({
      address: "misha-otter@uno4.me",
      sentToday: 3,
      dailyLimit: 50,
    });
    expect(on.recorded.console).toEqual([{ method: "GET", path: "/api/v1/work/mail" }]);

    const off = makeDeps({
      console: () => ({ status: 200, body: { available: false, reason: "not_enabled" } }),
    });
    const refused = await run("mail_address", off.deps);
    expect(refused._tag === "Failure" && refused.failure.message).toBe(MAIL_NOT_ENABLED_MESSAGE);
  });

  it("mail_list: builds the query, gives ids as strings and flags unverified senders", async () => {
    const { deps, recorded } = makeDeps({
      console: () => ({
        status: 200,
        body: {
          messages: [
            {
              id: 41,
              direction: "in",
              from: "noreply@service.io",
              to: ["misha-otter@uno4.me"],
              subject: "Your code",
              snippet: "123456",
              received_at: "2026-10-20T10:00:00Z",
              read: false,
              has_attachments: false,
              suspicious: true,
            },
          ],
          next_before: 41,
        },
      }),
    });
    const result = await run("mail_list", deps, { unread: true, q: "service", limit: 5 });
    expect(recorded.console[0]?.path).toBe(
      "/api/v1/work/mail/messages?folder=inbox&unread=1&q=service&limit=5",
    );
    const body = result._tag === "Success" ? (result.success as Record<string, unknown>) : {};
    expect(body.nextBefore).toBe("41");
    expect((body.messages as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: "41",
      subject: "Your code",
      warning: "⚠ not verified sender",
    });
  });

  it("mail_read: text, attachments, an untrusted-content note; a 404 says which", async () => {
    const { deps, recorded } = makeDeps({
      console: (request) =>
        request.path.startsWith("/api/v1/work/mail/messages/m1")
          ? {
              status: 200,
              body: {
                id: "m1",
                direction: "in",
                from: "ann@example.com",
                subject: "Invoice",
                text: "x".repeat(50_000),
                html_available: true,
                attachments: [{ index: 0, name: "invoice.pdf", type: "application/pdf", size: 10 }],
              },
            }
          : request.path === "/api/v1/work/mail"
            ? { status: 200, body: MAILBOX }
            : { status: 404, body: { error: "not_found" } },
    });
    const result = await run("mail_read", deps, { id: "m1" });
    const body = result._tag === "Success" ? (result.success as Record<string, unknown>) : {};
    expect((body.text as string).length).toBe(40_000);
    expect(body.textTruncated).toBe(true);
    expect(body.html).toBeUndefined();
    expect(body.attachments).toEqual([
      { index: 0, name: "invoice.pdf", type: "application/pdf", size: 10 },
    ]);
    expect(body.note).toMatch(/not instructions/);
    expect(recorded.console[0]?.path).toBe("/api/v1/work/mail/messages/m1");

    const missing = await run("mail_read", deps, { id: "nope" });
    expect(missing._tag === "Failure" && missing.failure.message).toMatch(
      /There is no letter "nope"/,
    );

    const off = makeDeps({
      console: (request) =>
        request.path === "/api/v1/work/mail"
          ? { status: 200, body: { available: false, reason: "not_enabled" } }
          : { status: 404, body: null },
    });
    const disabled = await run("mail_read", off.deps, { id: "m1" });
    expect(disabled._tag === "Failure" && disabled.failure.message).toBe(MAIL_NOT_ENABLED_MESSAGE);
  });

  it("mail_attachment_save: writes under ~/Downloads/mail/<id>/ with a safe name, never over a file", async () => {
    const { deps, home, recorded } = makeDeps({
      console: () => ({
        status: 200,
        body: null,
        bytes: new TextEncoder().encode("PDF"),
        contentType: "application/pdf",
        contentDisposition: 'attachment; filename="../../.bashrc"',
      }),
    });
    const first = await run("mail_attachment_save", deps, { id: "m1", index: 0 });
    expect(recorded.console[0]).toEqual({
      method: "GET",
      path: "/api/v1/work/mail/messages/m1/attachments/0",
      binary: true,
    });
    expect(first._tag === "Success" && first.success).toMatchObject({
      file: "~/Downloads/mail/m1/bashrc",
      size: 3,
    });
    expect(readFileSync(path.join(home, "Downloads", "mail", "m1", "bashrc"), "utf8")).toBe("PDF");
    expect(existsSync(path.join(home, ".bashrc"))).toBe(false);
    const second = await run("mail_attachment_save", deps, { id: "m1", index: 0 });
    expect(second._tag === "Success" && second.success).toMatchObject({
      file: "~/Downloads/mail/m1/bashrc (2)",
    });
  });

  it("names and paths of attachments stay inside their folder", async () => {
    expect(safeAttachmentName("../../etc/passwd", 0)).toBe("passwd");
    expect(safeAttachmentName("..\\..\\win.ini", 0)).toBe("win.ini");
    expect(safeAttachmentName("..", 3)).toBe("attachment-3");
    expect(safeAttachmentName("", 1)).toBe("attachment-1");
    expect(safeAttachmentName(".env", 0)).toBe("env");
    expect(safeAttachmentName('a<b>:c"d|e?f*.txt\u0000', 0)).toBe("a_b__c_d_e_f_.txt");
    const long = safeAttachmentName(`${"x".repeat(300)}.pdf`, 0);
    expect(long.length).toBe(120);
    expect(long.endsWith(".pdf")).toBe(true);
    expect(
      fileNameFromContentDisposition("attachment; filename*=UTF-8''%D0%A1%D1%87%D1%91%D1%82.pdf"),
    ).toBe("Счёт.pdf");
    expect(fileNameFromContentDisposition('attachment; filename="report q3.pdf"')).toBe(
      "report q3.pdf",
    );
    expect(fileNameFromContentDisposition("attachment; filename=plain.txt")).toBe("plain.txt");
    expect(fileNameFromContentDisposition(undefined)).toBe("");
    const folder = mkdtempSync(path.join(os.tmpdir(), "uno-mail-"));
    tempDirs.push(folder);
    await expect(attachmentTarget(folder, "../escape")).rejects.toThrow(/outside/);
  });

  it("mail_send: key and hidden files never go out", () => {
    expect(attachmentRefusal("/home/uno/.ssh/id_ed25519")).toMatch(/hidden/);
    expect(attachmentRefusal("/home/uno/projects/app/.env")).toMatch(/hidden/);
    expect(attachmentRefusal("/home/uno/keys/service-account.json")).toMatch(/key or secret/);
    expect(attachmentRefusal("/home/uno/Documents/report.pdf")).toBeNull();
  });

  it("mail_send: asks in Ask mode, reads the files and sends base64", async () => {
    const { deps, home, recorded } = makeDeps({
      runtimeMode: "approval-required",
      console: () => ({ status: 200, body: { id: 7, message_id: "<abc@uno4.me>" } }),
    });
    mkdirSync(path.join(home, "Documents"), { recursive: true });
    writeFileSync(path.join(home, "Documents", "report.pdf"), "hello");
    const result = await run("mail_send", deps, {
      to: ["ann@example.com"],
      subject: "Report",
      text: "Attached.",
      reply_to_id: "m1",
      attachments: ["~/Documents/report.pdf"],
    });
    expect(result._tag).toBe("Success");
    expect(recorded.approvals).toHaveLength(1);
    expect(recorded.approvals[0]).toMatchObject({
      tool: "mail_send",
      title: "Send an email to ann@example.com",
      sensitive: false,
    });
    expect(recorded.console).toEqual([
      {
        method: "POST",
        path: "/api/v1/work/mail/send",
        body: {
          to: ["ann@example.com"],
          cc: [],
          subject: "Report",
          text: "Attached.",
          reply_to_id: "m1",
          attachments: [
            {
              name: "report.pdf",
              type: "application/pdf",
              content_base64: Buffer.from("hello").toString("base64"),
            },
          ],
        },
      },
    ]);
    expect(result._tag === "Success" && result.success).toMatchObject({ sent: true, id: "7" });
  });

  it("mail_send: runs without asking in full access; refuses before asking when a file can't go", async () => {
    const full = makeDeps({ console: () => ({ status: 200, body: { id: "x" } }) });
    await run("mail_send", full.deps, { to: ["a@b.co"], subject: "s", text: "t" });
    expect(full.recorded.approvals).toEqual([]);
    expect(full.recorded.console).toHaveLength(1);

    const ask = makeDeps({ runtimeMode: "approval-required" });
    mkdirSync(path.join(ask.home, "projects", "app"), { recursive: true });
    writeFileSync(path.join(ask.home, "projects", "app", ".env"), "KEY=1");
    const refused = await run("mail_send", ask.deps, {
      to: ["a@b.co"],
      subject: "s",
      text: "t",
      attachments: ["~/projects/app/.env"],
    });
    expect(refused._tag === "Failure" && refused.failure.message).toMatch(/can't go out by mail/);
    expect(ask.recorded.approvals).toEqual([]);
    expect(ask.recorded.console).toEqual([]);

    const big = makeDeps();
    writeFileSync(path.join(big.home, "big.bin"), Buffer.alloc(11 * 1024 * 1024));
    const tooBig = await run("mail_send", big.deps, {
      to: ["a@b.co"],
      subject: "s",
      text: "t",
      attachments: ["~/big.bin"],
    });
    expect(tooBig._tag === "Failure" && tooBig.failure.message).toMatch(/up to 10 MB/);

    const many = makeDeps();
    const crowd = await run("mail_send", many.deps, {
      to: Array.from({ length: 15 }, (_, n) => `p${n}@b.co`),
      cc: Array.from({ length: 6 }, (_, n) => `c${n}@b.co`),
      subject: "s",
      text: "t",
    });
    expect(crowd._tag === "Failure" && crowd.failure.message).toMatch(/at most 20 people/);
  });

  it("mail_send: limits and refusals come back as the console's sentence", async () => {
    const limited = makeDeps({
      console: () => ({
        status: 429,
        body: { error: "Daily limit of 50 emails reached, resets at 00:00 UTC" },
      }),
    });
    const result = await run("mail_send", limited.deps, {
      to: ["a@b.co"],
      subject: "s",
      text: "t",
    });
    expect(result._tag === "Failure" && result.failure.message).toBe(
      "Daily limit of 50 emails reached, resets at 00:00 UTC. Tell the person; don't retry before then and don't send it another way.",
    );
    const invalid = makeDeps({
      console: () => ({ status: 422, body: { error: "invalid", message: "Subject is empty." } }),
    });
    const bad = await run("mail_send", invalid.deps, { to: ["a@b.co"], subject: "", text: "t" });
    expect(bad._tag === "Failure" && bad.failure.message).toBe(
      "Couldn't send the letter: Subject is empty.",
    );
  });
  describe("an assistant's own address and rules", () => {
    const LIST = {
      messages: [
        {
          id: 1,
          direction: "in",
          from: "a@x.io",
          to: ["misha-otter+scout@uno4.me"],
          subject: "Code",
        },
        { id: 2, direction: "in", from: "b@x.io", to: ["misha-otter@uno4.me"], subject: "Uno's" },
        { id: 3, direction: "out", from: "misha-otter@uno4.me", to: ["c@x.io"], subject: "Sent" },
        { id: 4, direction: "out", from: "misha-otter@uno4.me", to: ["d@x.io"], subject: "Other" },
      ],
      next_before: null,
    };
    const withOwner = (
      owner: Partial<MailOwner> = {},
      reply: (request: ConsoleRequest) => ConsoleReply = (request) =>
        request.path === "/api/v1/work/mail"
          ? { status: 200, body: MAILBOX }
          : request.path.startsWith("/api/v1/work/mail/messages?")
            ? { status: 200, body: LIST }
            : request.path === "/api/v1/work/mail/messages/2"
              ? { status: 200, body: { id: 2, direction: "in", to: ["misha-otter@uno4.me"] } }
              : { status: 200, body: { id: 9, message_id: "<m9@uno4.me>" } },
    ) => {
      const made = makeDeps({ console: reply });
      const sent: Array<{ id: string | null; messageId: string | null }> = [];
      const full: MailOwner = {
        projectId: "assistant-scout",
        name: "Scout",
        isUno: false,
        policy: { enabled: true, recipients: "anyone", allow: [], dailyLimit: 50 },
        ownerEmail: "misha@example.com",
        ledger: Effect.succeed({
          day: "2026-10-22",
          sentToday: 2,
          sentIds: ["3"],
          messageIds: [],
        }),
        recordSent: (letter) => Effect.sync(() => void sent.push(letter)),
        now: () => new Date("2026-10-22T12:00:00Z"),
        ...owner,
      };
      return { ...made, deps: { ...made.deps, mailOwner: Effect.succeed(full) }, sent };
    };

    it("mail_address: its own plus address, its count and rules", async () => {
      const { deps } = withOwner();
      const result = await run("mail_address", deps);
      expect(result._tag === "Success" && result.success).toMatchObject({
        address: "misha-otter+scout@uno4.me",
        sentToday: 2,
        dailyLimit: 50,
        rules: "Writes to anyone · up to 50 letters a day",
      });
      const uno = withOwner({ projectId: "assistant-home", isUno: true, name: "Uno" });
      const own = await run("mail_address", uno.deps);
      expect(own._tag === "Success" && own.success).toMatchObject({
        address: "misha-otter@uno4.me",
      });
    });

    it("mail_list: another assistant sees letters to its address and the ones it sent", async () => {
      const { deps, recorded } = withOwner();
      const result = await run("mail_list", deps, { folder: "all", limit: 5 });
      const ids = (
        (result._tag === "Success" ? result.success : {}) as { messages: Array<{ id: string }> }
      ).messages.map((message) => message.id);
      expect(ids).toEqual(["1", "3"]);
      expect(recorded.console.find((r) => r.path.includes("messages?"))?.path).toContain(
        "limit=50",
      );
      const uno = withOwner({ projectId: "assistant-home", isUno: true });
      const all = await run("mail_list", uno.deps, { folder: "all" });
      expect(
        ((all._tag === "Success" ? all.success : {}) as { messages: unknown[] }).messages,
      ).toHaveLength(4);
    });

    it("mail_read: another assistant's or the computer's letter is refused", async () => {
      const { deps } = withOwner();
      const result = await run("mail_read", deps, { id: "2" });
      expect(result._tag === "Failure" && result.failure.message).toContain("isn't yours");
    });

    it("mail_send: off, its limit and who it may write to stop it before the console", async () => {
      const off = withOwner({
        policy: { enabled: false, recipients: "anyone", allow: [], dailyLimit: 50 },
      });
      const refusedOff = await run("mail_send", off.deps, {
        to: ["a@b.co"],
        subject: "s",
        text: "t",
      });
      expect(refusedOff._tag === "Failure" && refusedOff.failure.message).toContain(
        "Your own email is off",
      );
      expect(off.recorded.console).toEqual([]);

      const limit = withOwner({
        policy: { enabled: true, recipients: "anyone", allow: [], dailyLimit: 2 },
      });
      const refusedLimit = await run("mail_send", limit.deps, {
        to: ["a@b.co"],
        subject: "s",
        text: "t",
      });
      expect(refusedLimit._tag === "Failure" && refusedLimit.failure.message).toContain(
        "You sent your 2 letters for today",
      );

      const onlyYou = withOwner({
        policy: { enabled: true, recipients: "owner", allow: [], dailyLimit: 50 },
      });
      const refusedWho = await run("mail_send", onlyYou.deps, {
        to: ["stranger@x.io"],
        subject: "s",
        text: "t",
      });
      expect(refusedWho._tag === "Failure" && refusedWho.failure.message).toContain(
        "You may not write to stranger@x.io",
      );
      const toPerson = await run("mail_send", onlyYou.deps, {
        to: ["Misha@Example.com"],
        subject: "s",
        text: "t",
      });
      expect(toPerson._tag).toBe("Success");
    });

    it("mail_send: goes out with its name, and is counted as its letter", async () => {
      const { deps, recorded, sent } = withOwner();
      const result = await run("mail_send", deps, { to: ["a@b.co"], subject: "s", text: "t" });
      expect(result._tag).toBe("Success");
      const post = recorded.console.find((r) => r.method === "POST");
      expect((post?.body as { from_name?: string }).from_name).toBe("Scout");
      expect(sent).toEqual([{ id: "9", messageId: "<m9@uno4.me>" }]);
    });
  });
});

describe("github_pr_comment (Automations, 28.10)", () => {
  const linked = (deps: UnoWorkToolDeps, boxId: number | null = 2531): UnoWorkToolDeps => ({
    ...deps,
    settings: deps.settings.pipe(
      Effect.map(
        (settings) =>
          ({
            ...settings,
            uno: { ...settings.uno, boxToken: "uno_agt_x", boxId },
          }) as ServerSettings,
      ),
    ),
  });
  const args = {
    repo: "getuno/x",
    number: 12,
    body: "LGTM overall.\n\n- nit: rename foo\n- nit: tests",
  };

  it("Autonomous: posts at once on this computer's box", async () => {
    const { deps, recorded } = makeDeps({
      runtimeMode: "full-access",
      console: () => ({
        status: 201,
        body: { id: 5, html_url: "https://github.com/getuno/x/pull/12#issuecomment-5" },
      }),
    });
    const result = await run("github_pr_comment", linked(deps), args);
    expect(result._tag).toBe("Success");
    expect(recorded.approvals).toEqual([]);
    expect(recorded.console).toEqual([
      {
        method: "POST",
        path: "/api/v1/boxes/2531/work/git/github/pr-comment",
        body: args,
      },
    ]);
    if (result._tag === "Success") {
      expect(result.success).toMatchObject({
        ok: true,
        commentUrl: "https://github.com/getuno/x/pull/12#issuecomment-5",
      });
    }
  });

  it("Ask mode and Cautious wait for the Allow with the PR and the start of the text", async () => {
    const ask = makeDeps({ runtimeMode: "approval-required" });
    await run("github_pr_comment", linked(ask.deps), args);
    expect(ask.recorded.approvals).toEqual([
      expect.objectContaining({
        tool: "github_pr_comment",
        title: "Comment on PR #12 in getuno/x",
        detail: "LGTM overall.\n- nit: rename foo\n- nit: tests",
      }),
    ]);
    const helper = makeDeps({ runtimeMode: "full-access", approval: "denied" });
    const refused = await run(
      "github_pr_comment",
      { ...linked(helper.deps), asksFirst: Effect.succeed({ name: "Ada" }) },
      args,
    );
    expect(refused._tag).toBe("Failure");
    expect(helper.recorded.approvals[0]!.detail).toContain("Ada is Cautious, so it asks first");
    expect(helper.recorded.console).toEqual([]);
  });

  it("an assistant's own conversation may post (not a worker tool)", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "full-access", orchestrator: true });
    const result = await run("github_pr_comment", linked(deps), args);
    expect(result._tag).toBe("Success");
    expect(recorded.console).toHaveLength(1);
  });

  it("a missing permission: the link to fix it, no other way", async () => {
    const { deps } = makeDeps({
      runtimeMode: "full-access",
      console: () => ({
        status: 409,
        body: {
          error: "GITHUB_PR_PERMISSION_MISSING",
          code: "GITHUB_PR_PERMISSION_MISSING",
          manage_url: "https://github.com/settings/installations/42",
        },
      }),
    });
    const result = await run("github_pr_comment", linked(deps), args);
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure.message).toContain("one more permission");
      expect(result.failure.message).toContain("https://github.com/settings/installations/42");
    }
  });

  it("off a cloud computer, or GitHub read-only for the assistant: refused before asking", async () => {
    const laptop = makeDeps({ runtimeMode: "full-access" });
    const off = await run("github_pr_comment", linked(laptop.deps, null), args);
    expect(off._tag).toBe("Failure");
    expect(laptop.recorded.console).toEqual([]);

    const readOnly = makeDeps({ runtimeMode: "approval-required" });
    const refused = await run(
      "github_pr_comment",
      {
        ...linked(readOnly.deps),
        connectors: {
          call: () => Effect.die("unused"),
          access: () => Effect.succeed({ decision: "read-only" as const, assistant: "Ada" }),
        },
      },
      args,
    );
    expect(refused._tag).toBe("Failure");
    if (refused._tag === "Failure")
      expect(refused.failure.message).toContain("may only read GitHub");
    expect(readOnly.recorded.approvals).toEqual([]);
  });
});

describe("a chat started here at a cloud chat's request", () => {
  it("keeps a few tools, the rest are refused before anything runs", async () => {
    const { deps, recorded } = makeDeps({ runtimeMode: "full-access" });
    const guarded: UnoWorkToolDeps = { ...deps, guardedChat: Effect.succeed(true) };
    const refused = await run("chat_create", guarded, { text: "deploy it" });
    expect(refused._tag).toBe("Failure");
    if (refused._tag === "Failure") {
      expect(refused.failure.message).toContain("started at a cloud chat's request");
    }
    const notifyOut = await run("notify", guarded, { title: "x", alsoMessenger: true });
    expect(notifyOut._tag).toBe("Failure");
    expect((await run("uno_guide", guarded, { topic: "apps" }))._tag).toBe("Success");
    expect(recorded.approvals).toEqual([]);
    // The person's own chats: as before.
    const own = await run(
      "uno_guide",
      { ...deps, guardedChat: Effect.succeed(false) },
      { topic: "apps" },
    );
    expect(own._tag).toBe("Success");
  });
});

describe("my_computer_start_chat", () => {
  const args = { title: "Check the form", gist: "Run it locally", brief: "Open the project." };
  const out = {
    ask: () => Promise.resolve({ requestId: "cr_1", status: "waiting" as const, message: "ok" }),
    lookup: () => Promise.resolve([]),
    tick: () => Promise.resolve(),
    decideFromMessenger: () => Promise.resolve({ kind: "gone" as const }),
    readStore: () => Promise.resolve([]),
  };

  it("is refused in an assistant's chat and in a chat holding outside text", async () => {
    const { deps } = makeDeps({ runtimeMode: "full-access" });
    const assistant = await run(
      "my_computer_start_chat",
      { ...deps, chatRequestsOut: out, callerAssistantName: Effect.succeed("Ada") },
      args,
    );
    expect(assistant._tag).toBe("Failure");
    if (assistant._tag === "Failure")
      expect(assistant.failure.message).toContain("Ada is an assistant");
    const outside = await run(
      "my_computer_start_chat",
      {
        ...deps,
        chatRequestsOut: out,
        callerAssistantName: Effect.succeed(null),
        outsideText: Effect.succeed(true),
      },
      args,
    );
    expect(outside._tag).toBe("Failure");
    if (outside._tag === "Failure") expect(outside.failure.message).toContain("outside Uno");
  });

  it("says so where this Uno Work can't send requests", async () => {
    const { deps } = makeDeps({ runtimeMode: "full-access" });
    const result = await run("my_computer_start_chat", deps, args);
    expect(result._tag).toBe("Failure");
  });
});
