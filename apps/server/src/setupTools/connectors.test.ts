import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { RuntimeMode } from "@t3tools/contracts";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { handleMcpMessage } from "../mcp/mcpJsonRpc.ts";
import {
  buildUnoWorkMcpServer,
  connectorMcpTool,
  connectorToolLevel,
  UNO_WORK_MCP_SERVER,
  type UnoWorkToolDeps,
} from "../unoWork/tools.ts";
import {
  ConnectorsError,
  type ConnectorTool,
  connectorCredentialsFrom,
  makeConnectorsClient,
  type ConnectorCredentials,
} from "./connectors.ts";

const CONSOLE_LIST = {
  connectors: [
    {
      provider: "google-drive",
      name: "Google Drive",
      description: "Read your files and save new ones.",
      available: true,
      connected: true,
      account: "mikhail@uno4.dev",
      connected_at: "2026-09-25T09:00:00Z",
      tools: [
        {
          name: "gdrive_search",
          description: "Search files.",
          input_schema: { type: "object", properties: { query: { type: "string" } } },
        },
        {
          name: "gdrive_create",
          description: "Create a file.",
          input_schema: { type: "object", properties: { name: { type: "string" } } },
        },
      ],
    },
    {
      provider: "notion",
      name: "Notion",
      description: "Pages and databases.",
      available: true,
      connected: false,
      account: null,
      connected_at: null,
      tools: [{ name: "notion_search", description: "Search.", input_schema: { type: "object" } }],
    },
    { provider: "../evil", name: "x", tools: [] },
  ],
};

interface Call {
  readonly method: string;
  readonly url: string;
  readonly auth: string | null;
  readonly body: unknown;
}

function fakeConsole(
  handler: (call: Call) => { status: number; body?: unknown } = () => ({
    status: 200,
    body: CONSOLE_LIST,
  }),
) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      auth: new Headers(init?.headers).get("authorization"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const reply = handler(call);
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function client(
  options: {
    credentials?: ConnectorCredentials | null;
    handler?: (call: Call) => { status: number; body?: unknown };
  } = {},
) {
  let clock = 1_000;
  const console = fakeConsole(options.handler);
  const connectors = makeConnectorsClient({
    credentials: async () =>
      options.credentials === undefined
        ? { boxToken: "uno_agt_machine", boxId: 42 }
        : options.credentials,
    baseUrl: () => "https://console.test",
    fetch: console.fetchImpl,
    now: () => clock,
  });
  return {
    connectors,
    calls: console.calls,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("connectors client", () => {
  it("maps the console list to the Setup shape", async () => {
    const { connectors, calls } = client();
    const list = await connectors.list();
    expect(list).toEqual({
      available: true,
      reason: null,
      connectors: [
        {
          provider: "google-drive",
          name: "Google Drive",
          description: "Read your files and save new ones.",
          available: true,
          connected: true,
          account: "mikhail@uno4.dev",
          connectedAt: "2026-09-25T09:00:00Z",
          needsReconnect: false,
          toolCount: 2,
        },
        {
          provider: "notion",
          name: "Notion",
          description: "Pages and databases.",
          available: true,
          connected: false,
          account: null,
          connectedAt: null,
          needsReconnect: false,
          toolCount: 1,
        },
      ],
    });
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: "https://console.test/api/v1/boxes/42/work/connectors",
      auth: "Bearer uno_agt_machine",
    });
  });

  it("says sign_in_required without a machine token or an account key, and start refuses with 409", async () => {
    const { connectors, calls } = client({ credentials: null });
    expect(await connectors.list()).toEqual({
      available: false,
      reason: "sign_in_required",
      connectors: [],
    });
    await expect(connectors.start("notion")).rejects.toMatchObject({
      status: 409,
      code: "sign_in_required",
    });
    expect(await connectors.tools()).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("passes an expired grant on as needsReconnect", async () => {
    const { connectors } = client({
      handler: () => ({
        status: 200,
        body: {
          connectors: [{ ...CONSOLE_LIST.connectors[0], needs_reconnect: true }],
        },
      }),
    });
    const list = await connectors.list();
    expect(list.connectors[0]).toMatchObject({ connected: true, needsReconnect: true });
  });

  it("a Mac with the account key uses the account routes, without a box", async () => {
    const { connectors, calls } = client({
      credentials: { kind: "account", accountKey: "uno_usr_mac" },
      handler: (call) =>
        call.url.endsWith("/start")
          ? { status: 200, body: { authorize_url: "https://console.test/o?state=1" } }
          : call.url.endsWith("/call")
            ? { status: 200, body: { content: [{ type: "text", text: "ok" }] } }
            : call.method === "DELETE"
              ? { status: 204 }
              : { status: 200, body: CONSOLE_LIST },
    });
    expect((await connectors.list()).available).toBe(true);
    expect(await connectors.start("notion")).toEqual({
      authorizeUrl: "https://console.test/o?state=1",
    });
    expect(
      await connectors.call({ provider: "notion", tool: "notion_search", arguments: {} }),
    ).toEqual({ content: [{ type: "text", text: "ok" }], isError: false });
    await connectors.remove("notion");
    expect(calls.map((call) => `${call.method} ${call.url} ${call.auth}`)).toEqual([
      "GET https://console.test/api/v1/work/connectors Bearer uno_usr_mac",
      "POST https://console.test/api/v1/work/connectors/notion/start Bearer uno_usr_mac",
      "POST https://console.test/api/v1/work/connectors/notion/call Bearer uno_usr_mac",
      "DELETE https://console.test/api/v1/work/connectors/notion Bearer uno_usr_mac",
    ]);
  });

  it("an older console without the account routes: console_outdated, not 'disconnected'", async () => {
    const { connectors } = client({
      credentials: { kind: "account", accountKey: "uno_usr_mac" },
      handler: () => ({ status: 404, body: { error: "NOT_FOUND" } }),
    });
    expect(await connectors.list()).toEqual({
      available: false,
      reason: "console_outdated",
      connectors: [],
    });
    await expect(connectors.start("notion")).rejects.toMatchObject({
      status: 503,
      code: "console_outdated",
    });
    const result = await connectors.call({
      provider: "notion",
      tool: "notion_search",
      arguments: {},
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/needs an update/);
    expect(await connectors.tools()).toEqual([]);
  });

  it("doesn't serve one account's cached list to another", async () => {
    let creds: ConnectorCredentials = { kind: "account", accountKey: "uno_usr_first111" };
    let served = 0;
    const connectors = makeConnectorsClient({
      credentials: async () => creds,
      baseUrl: () => "https://console.test",
      fetch: (async () => {
        served += 1;
        return new Response(JSON.stringify(CONSOLE_LIST), { status: 200 });
      }) as unknown as typeof fetch,
      now: () => 1_000,
    });
    await connectors.list();
    await connectors.list();
    expect(served).toBe(1);
    creds = { kind: "account", accountKey: "uno_usr_second22" };
    await connectors.list();
    expect(served).toBe(2);
  });

  it("caches the list for 30 s and drops the cache on start / delete", async () => {
    const { connectors, calls, advance } = client({
      handler: (call) =>
        call.url.endsWith("/start")
          ? { status: 200, body: { authorize_url: "https://accounts.test/o?x=1" } }
          : call.method === "DELETE"
            ? { status: 204 }
            : { status: 200, body: CONSOLE_LIST },
    });
    await connectors.list();
    await connectors.list();
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(1);
    advance(31_000);
    await connectors.list();
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(2);

    expect(await connectors.start("notion")).toEqual({
      authorizeUrl: "https://accounts.test/o?x=1",
    });
    await connectors.list();
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(3);

    await connectors.remove("notion");
    expect(calls.at(-1)).toMatchObject({
      method: "DELETE",
      url: "https://console.test/api/v1/boxes/42/work/connectors/notion",
    });
    await connectors.list();
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(4);
  });

  it("reports a connector the console can't offer as 503 connector_not_configured", async () => {
    const { connectors } = client({
      handler: () => ({ status: 503, body: { code: "CONNECTOR_NOT_CONFIGURED" } }),
    });
    const error = await connectors.start("github").catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ConnectorsError);
    expect(error).toMatchObject({ status: 503, code: "connector_not_configured" });
  });

  it("reports an unreachable console as available:false", async () => {
    const { connectors } = client({ handler: () => ({ status: 500 }) });
    expect(await connectors.list()).toMatchObject({
      available: false,
      reason: "console_unreachable",
    });
  });

  it("offers only connected providers' tools and forwards calls with the machine token", async () => {
    const { connectors, calls } = client({
      handler: (call) =>
        call.url.endsWith("/call")
          ? {
              status: 200,
              body: { content: [{ type: "text", text: "3 files found" }], is_error: false },
            }
          : { status: 200, body: CONSOLE_LIST },
    });
    const tools = await connectors.tools();
    expect(tools.map((tool) => tool.name)).toEqual(["gdrive_search", "gdrive_create"]);
    expect(tools[0]).toMatchObject({ provider: "google-drive", providerName: "Google Drive" });

    const result = await connectors.call({
      provider: "google-drive",
      tool: "gdrive_search",
      arguments: { query: "brand" },
    });
    expect(result).toEqual({
      content: [{ type: "text", text: "3 files found" }],
      isError: false,
    });
    expect(calls.at(-1)).toMatchObject({
      method: "POST",
      url: "https://console.test/api/v1/boxes/42/work/connectors/google-drive/call",
      auth: "Bearer uno_agt_machine",
      body: { tool: "gdrive_search", arguments: { query: "brand" } },
    });
  });

  it("refreshes the tool list at most every 60 s", async () => {
    const { connectors, calls, advance } = client();
    await connectors.tools();
    advance(45_000);
    await connectors.tools();
    expect(calls).toHaveLength(1);
    advance(20_000);
    await connectors.tools();
    expect(calls).toHaveLength(2);
  });
});

describe("connector tools in the uno-work MCP server", () => {
  function mcpDeps(
    connectors: ReturnType<typeof client>["connectors"],
    runtimeMode: RuntimeMode,
    approval: "approved" | "denied" = "approved",
  ) {
    const approvals: string[] = [];
    const deps = {
      caller: { threadId: "t-1", threadTitle: "Chat", runtimeMode, cwd: undefined },
      requestApproval: (input: { title: string }) =>
        Effect.sync(() => {
          approvals.push(input.title);
          return approval;
        }),
      connectors: {
        call: (input: Parameters<typeof connectors.call>[0]) =>
          Effect.promise(() => connectors.call(input)),
      },
    } as unknown as UnoWorkToolDeps;
    return { deps, approvals };
  }

  const setup = async () => {
    const context = client({
      handler: (call) =>
        call.url.endsWith("/call")
          ? {
              status: 200,
              body:
                (call.body as { tool: string }).tool === "gdrive_create"
                  ? { content: [{ type: "text", text: "Created brief.md" }], is_error: false }
                  : { content: [{ type: "text", text: "quota exceeded" }], is_error: true },
            }
          : { status: 200, body: CONSOLE_LIST },
    });
    const server = buildUnoWorkMcpServer(await context.connectors.tools());
    return { ...context, server };
  };

  it("lists connected tools next to the built-in ones, with the console's schema", async () => {
    const { server } = await setup();
    const outcome = await Effect.runPromise(
      handleMcpMessage(server, undefined as unknown as UnoWorkToolDeps, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      }),
    );
    const tools = (outcome as { body: { result: { tools: Array<Record<string, unknown>> } } }).body
      .result.tools;
    const names = tools.map((tool) => tool.name);
    expect(names).toContain("computer_status");
    expect(names).toContain("gdrive_search");
    expect(names).not.toContain("notion_search");
    expect(tools.find((tool) => tool.name === "gdrive_search")).toMatchObject({
      inputSchema: { type: "object", properties: { query: { type: "string" } } },
      annotations: { readOnlyHint: true },
    });
    expect(buildUnoWorkMcpServer([])).toBe(UNO_WORK_MCP_SERVER);
  });

  it("asks before a write tool in Ask mode, forwards it, and returns the console's content", async () => {
    const { server, connectors, calls } = await setup();
    const { deps, approvals } = mcpDeps(connectors, "approval-required");
    const outcome = await Effect.runPromise(
      handleMcpMessage(server, deps, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "gdrive_create", arguments: { name: "brief.md" } },
      }),
    );
    expect(approvals).toEqual(["Google Drive: gdrive_create"]);
    expect((outcome as { body: { result: unknown } }).body.result).toEqual({
      content: [{ type: "text", text: "Created brief.md" }],
      isError: false,
    });
    expect(calls.at(-1)?.body).toEqual({ tool: "gdrive_create", arguments: { name: "brief.md" } });
  });

  it("runs reads without asking and passes the console's is_error through", async () => {
    const { server, connectors } = await setup();
    const { deps, approvals } = mcpDeps(connectors, "approval-required");
    const outcome = await Effect.runPromise(
      handleMcpMessage(server, deps, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "gdrive_search", arguments: { query: "x" } },
      }),
    );
    expect(approvals).toEqual([]);
    expect((outcome as { body: { result: unknown } }).body.result).toEqual({
      content: [{ type: "text", text: "quota exceeded" }],
      isError: true,
    });
  });

  it("doesn't call the console when the person declines", async () => {
    const { server, connectors, calls } = await setup();
    const { deps } = mcpDeps(connectors, "approval-required", "denied");
    const before = calls.length;
    const outcome = await Effect.runPromise(
      handleMcpMessage(server, deps, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "gdrive_create", arguments: { name: "x" } },
      }),
    );
    expect((outcome as { body: { result: { isError: boolean } } }).body.result.isError).toBe(true);
    expect(calls.length).toBe(before);
  });

  it("classifies write tools as changes", () => {
    for (const name of [
      "gdrive_create",
      "gdrive_append",
      "gdrive_update",
      "gmail_create_draft",
      "notion_append",
      "notion_create_page",
      "github_create_issue",
      "calendar_create_event",
    ]) {
      expect(connectorToolLevel(name), name).toBe("change");
    }
    for (const name of ["gdrive_search", "gdrive_read", "gmail_search", "calendar_list_events"]) {
      expect(connectorToolLevel(name), name).toBe("safe");
    }
  });
});

describe("content_file: a long document sent from a file", () => {
  const SCHEMA = {
    type: "object",
    properties: {
      name: { type: "string" },
      content: { type: "string", description: "The document." },
    },
    required: ["name", "content"],
  };
  const TOOL: ConnectorTool = {
    name: "gdrive_create",
    description: "Create a Google Doc.",
    inputSchema: SCHEMA,
    provider: "google-drive",
    providerName: "Google Drive",
  };
  let home = "";

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), "content-file-"));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  function run(
    args: Record<string, unknown>,
    options: {
      runtimeMode?: RuntimeMode;
      cwd?: string;
      boundary?: { roots: string[]; name: string };
    } = {},
  ) {
    const sent: Array<Record<string, unknown>> = [];
    const approvals: Array<{ title: string; detail?: string }> = [];
    const deps = {
      home,
      caller: {
        threadId: "t-1",
        threadTitle: "Chat",
        runtimeMode: options.runtimeMode ?? "full-access",
        cwd: options.cwd,
        boundary: options.boundary ?? null,
      },
      requestApproval: (input: { title: string; detail?: string }) =>
        Effect.sync(() => {
          approvals.push({ title: input.title, ...(input.detail ? { detail: input.detail } : {}) });
          return "approved" as const;
        }),
      connectors: {
        call: (input: { arguments: Record<string, unknown> }) =>
          Effect.sync(() => {
            sent.push(input.arguments);
            return { content: [{ type: "text", text: "Created" }], isError: false };
          }),
      },
    } as unknown as UnoWorkToolDeps;
    return Effect.runPromise(
      connectorMcpTool(TOOL)
        .run(deps, args)
        .pipe(
          Effect.match({
            onFailure: (error) => ({ ok: false, error: error.message, sent, approvals }),
            onSuccess: () => ({ ok: true, error: null, sent, approvals }),
          }),
        ),
    );
  }

  it("offers content_file and no longer requires content, without touching the console's schema", () => {
    const schema = connectorMcpTool(TOOL).inputSchema as typeof SCHEMA & {
      properties: Record<string, { type: string; description?: string }>;
    };
    expect(schema.properties.content).toEqual(SCHEMA.properties.content);
    expect(schema.properties.content_file).toMatchObject({ type: "string" });
    expect(schema.properties.content_file?.description).toMatch(/write the file in parts first/);
    expect(schema.required).toEqual(["name"]);
    expect(SCHEMA.required).toEqual(["name", "content"]);
    expect(SCHEMA.properties).not.toHaveProperty("content_file");
    // A tool without a string `content` keeps its schema as it is.
    const search = { type: "object", properties: { query: { type: "string" } } };
    expect(
      connectorMcpTool({ ...TOOL, name: "gdrive_search", inputSchema: search }).inputSchema,
    ).toBe(search);
  });

  it("reads the file (relative to home) and sends it as content", async () => {
    mkdirSync(path.join(home, "Documents"));
    writeFileSync(path.join(home, "Documents", "report.md"), "# Report\n\nПривет, мир.\n");
    const result = await run({ name: "Report", content_file: "Documents/report.md" });
    expect(result.ok).toBe(true);
    expect(result.sent).toEqual([{ name: "Report", content: "# Report\n\nПривет, мир.\n" }]);
    const viaTilde = await run({ name: "Report", content_file: "~/Documents/report.md" });
    expect(viaTilde.sent[0]?.content).toBe("# Report\n\nПривет, мир.\n");
  });

  it("passes content as before when no file is given", async () => {
    const result = await run({ name: "Note", content: "short" });
    expect(result.sent).toEqual([{ name: "Note", content: "short" }]);
  });

  it("refuses content and content_file together, and neither", async () => {
    writeFileSync(path.join(home, "a.md"), "text");
    const both = await run({ name: "x", content: "inline", content_file: "a.md" });
    expect(both.ok).toBe(false);
    expect(both.error).toMatch(/either content or content_file, not both/);
    expect(both.sent).toEqual([]);
    const neither = await run({ name: "x" });
    expect(neither.error).toMatch(/Pass the document as content, or as content_file/);
    expect(neither.sent).toEqual([]);
  });

  it("refuses a missing, empty, too big or non-text file", async () => {
    const missing = await run({ name: "x", content_file: "nope.md" });
    expect(missing.error).toMatch(/There is no file ~\/nope\.md/);
    writeFileSync(path.join(home, "empty.md"), "");
    expect((await run({ name: "x", content_file: "empty.md" })).error).toMatch(/is empty/);
    writeFileSync(path.join(home, "big.md"), Buffer.alloc(5 * 1024 * 1024 + 1, 97));
    const big = await run({ name: "x", content_file: "big.md" });
    expect(big.error).toMatch(/big\.md is 5\.0 MB; a connected app takes up to 5\.0 MB/);
    writeFileSync(path.join(home, "photo.md"), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]));
    expect((await run({ name: "x", content_file: "photo.md" })).error).toMatch(/not UTF-8 text/);
    mkdirSync(path.join(home, "folder"));
    expect((await run({ name: "x", content_file: "folder" })).error).toMatch(/is not a file/);
    expect([missing, big].every((result) => result.sent.length === 0)).toBe(true);
  });

  it("refuses files outside a sandboxed assistant's projects, even through a link", async () => {
    mkdirSync(path.join(home, "projects", "site"), { recursive: true });
    writeFileSync(path.join(home, "private.md"), "diary");
    writeFileSync(path.join(home, "projects", "site", "doc.md"), "ok");
    symlinkSync(path.join(home, "private.md"), path.join(home, "projects", "site", "link.md"));
    const boundary = { roots: [path.join(home, "projects", "site")], name: "Helper" };
    const outside = await run({ name: "x", content_file: "~/private.md" }, { boundary });
    expect(outside.error).toMatch(/Helper works only in its projects/);
    const linked = await run({ name: "x", content_file: "~/projects/site/link.md" }, { boundary });
    expect(linked.error).toMatch(/Helper works only in its projects/);
    const inside = await run({ name: "x", content_file: "~/projects/site/doc.md" }, { boundary });
    expect(inside.sent).toEqual([{ name: "x", content: "ok" }]);
  });

  it("refuses hidden and key files, but not a chat copy that lives in a hidden folder", async () => {
    writeFileSync(path.join(home, ".env"), "API_KEY=secret");
    mkdirSync(path.join(home, ".ssh"));
    writeFileSync(path.join(home, ".ssh", "config"), "Host x");
    writeFileSync(path.join(home, "credentials.json"), "{}");
    for (const file of [".env", ".ssh/config", "credentials.json"]) {
      const result = await run({ name: "x", content_file: file });
      expect(result.error, file).toMatch(/can't be sent to a connected app/);
      expect(result.sent, file).toEqual([]);
    }
    const chatCopy = path.join(home, ".t3", "worktrees", "chat-1");
    mkdirSync(chatCopy, { recursive: true });
    writeFileSync(path.join(chatCopy, "draft.md"), "draft");
    const fromCopy = await run({ name: "x", content_file: "draft.md" }, { cwd: chatCopy });
    expect(fromCopy.sent).toEqual([{ name: "x", content: "draft" }]);
  });

  it("the approval card shows the file's name and size, not the document", async () => {
    writeFileSync(path.join(home, "report.md"), "x".repeat(2048));
    const result = await run(
      { name: "Report", content_file: "report.md" },
      { runtimeMode: "approval-required" },
    );
    expect(result.approvals).toEqual([
      {
        title: "Google Drive: gdrive_create",
        detail: '{"name":"Report"} · content from report.md (2 KB)',
      },
    ]);
    expect(result.sent).toEqual([{ name: "Report", content: "x".repeat(2048) }]);
  });
});

describe("connectorCredentialsFrom", () => {
  it("a cloud computer: the machine token, even with an account key next to it", () => {
    expect(
      connectorCredentialsFrom({ boxToken: " uno_agt_x ", boxId: 2531, apiKey: "uno_usr_y" }),
    ).toEqual({ kind: "machine", boxToken: "uno_agt_x", boxId: 2531 });
  });

  it("a Mac: the account key the person pasted", () => {
    expect(
      connectorCredentialsFrom({ boxToken: undefined, boxId: null, apiKey: "uno_usr_y" }),
    ).toEqual({ kind: "account", accountKey: "uno_usr_y" });
    // A token without its box id is not a machine: the key decides.
    expect(
      connectorCredentialsFrom({ boxToken: "uno_agt_x", boxId: null, apiKey: "legacykey" }),
    ).toEqual({ kind: "account", accountKey: "legacykey" });
  });

  it("a gateway-only key or nothing: none (Sign in to Uno)", () => {
    expect(
      connectorCredentialsFrom({ boxToken: "", boxId: null, apiKey: "unollm_abc" }),
    ).toBeNull();
    expect(connectorCredentialsFrom({ boxToken: null, boxId: null, apiKey: "  " })).toBeNull();
    expect(
      connectorCredentialsFrom({ boxToken: undefined, boxId: undefined, apiKey: undefined }),
    ).toBeNull();
  });
});

describe("multi-account connector forwarding", () => {
  it("forwards connector_id and account_label on POST .../start", async () => {
    const { connectors, calls } = client({
      credentials: { kind: "account", accountKey: "uno_usr_acc" },
      handler: () => ({ status: 200, body: { authorize_url: "https://auth.example/oauth" } }),
    });

    const res = await connectors.start("gmail", { connectorId: 17, accountLabel: "Work Gmail" });
    expect(res).toEqual({ authorizeUrl: "https://auth.example/oauth" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: "POST",
      url: "https://console.test/api/v1/work/connectors/gmail/start",
      auth: "Bearer uno_usr_acc",
      body: { connector_id: 17, account_label: "Work Gmail" },
    });
  });

  it("forwards PATCH .../by-id/:id and DELETE .../by-id/:id cleanly", async () => {
    const { connectors, calls } = client({
      credentials: { kind: "account", accountKey: "uno_usr_acc" },
      handler: (call) => {
        if (call.method === "PATCH") {
          return {
            status: 200,
            body: { id: 17, provider: "gmail", account_label: "Primary", is_default: true },
          };
        }
        return { status: 204 };
      },
    });

    const updated = await connectors.updateById(17, { accountLabel: "Primary", isDefault: true });
    expect(updated).toEqual({
      id: 17,
      provider: "gmail",
      account_label: "Primary",
      is_default: true,
    });
    await connectors.removeById(17);

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "PATCH https://console.test/api/v1/work/connectors/by-id/17",
      "DELETE https://console.test/api/v1/work/connectors/by-id/17",
    ]);
    expect(calls[0]?.body).toEqual({ account_label: "Primary", is_default: true });
  });

  it("forwards connector_id, account_key, and account query params on DELETE .../:provider", async () => {
    const { connectors, calls } = client({
      credentials: { kind: "account", accountKey: "uno_usr_acc" },
      handler: () => ({ status: 204 }),
    });

    await connectors.remove("gmail", {
      connectorId: 17,
      accountKey: "work@uno.place",
      account: "work@uno.place",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("DELETE");
    expect(calls[0]?.url).toBe(
      "https://console.test/api/v1/work/connectors/gmail?connector_id=17&account_key=work%40uno.place&account=work%40uno.place",
    );
  });

  it("preserves optional multi-account fields from GET /work/connectors", async () => {
    const { connectors } = client({
      credentials: { kind: "account", accountKey: "uno_usr_acc" },
      handler: () => ({
        status: 200,
        body: {
          connectors: [
            {
              id: 21,
              provider: "gmail",
              name: "Gmail",
              description: "Mail & Calendar",
              available: true,
              connected: true,
              account: "work@uno.place",
              account_key: "work@uno.place",
              account_email: "work@uno.place",
              account_label: "Work",
              is_default: true,
              connected_at: "2026-12-16T10:00:00Z",
              needs_reconnect: false,
              tools: [],
            },
          ],
        },
      }),
    });

    const list = await connectors.list({ force: true });
    expect(list.connectors[0]).toMatchObject({
      id: 21,
      provider: "gmail",
      accountKey: "work@uno.place",
      accountEmail: "work@uno.place",
      accountLabel: "Work",
      isDefault: true,
    });
  });
});
