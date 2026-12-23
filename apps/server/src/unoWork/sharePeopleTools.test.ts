/**
 * "Only specific people" (18.12): the sharing tools with `emails` / `domains`,
 * `site_set_access`, and what the agent reads. The console is a fake: the
 * contract is fishcode `feat/share-people-1218`.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { FilesDriveShare, FilesPublishSiteResult } from "@t3tools/contracts";
import { asksFirstCategory } from "@t3tools/shared/assistantPreset";
import { driveLinksToFile, newCopyFolder } from "@t3tools/shared/sharedCopy";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  MAX_PEOPLE_REPORTS,
  MAX_REPORTS,
  readReports,
  recordReport,
  type ReportEntry,
} from "../sites/reports.ts";
import type { ConsoleReply, ConsoleRequest } from "./consoleClient.ts";
import { outsideTextAsks } from "./policy.ts";
import {
  isWorkerTool,
  runUnoWorkTool,
  toolLevel,
  UNO_WORK_MCP_SERVER,
  UNO_WORK_TOOLS,
  type UnoWorkTool,
  type UnoWorkToolDeps,
} from "./tools.ts";

/** A console with share-people and no sites: GET …/access → 404 NOT_FOUND. */
const defaultConsole = (request: ConsoleRequest): ConsoleReply =>
  request.method === "GET" && request.path.endsWith("/access")
    ? { status: 404, body: { error: "NOT_FOUND" } }
    : { status: 200, body: {} };

const view = (mode: string, emails: string[] = [], domains: string[] = []) => ({
  status: 200,
  body: { mode, emails, domains },
});

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const tool = (name: string): UnoWorkTool => {
  const found = UNO_WORK_TOOLS.find((entry) => entry.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
};

interface Seen {
  console: ConsoleRequest[];
  published: Array<Record<string, unknown>>;
  driveShares: Array<Record<string, unknown>>;
  reports: Array<Record<string, unknown>>;
  approvals: Array<{ tool: string; title: string; sensitive: boolean }>;
}

function makeDeps(
  options: {
    console?: (request: ConsoleRequest) => ConsoleReply;
    publishAccess?: FilesPublishSiteResult["access"];
    driveAccess?: "people" | "link";
  } = {},
): { deps: UnoWorkToolDeps; seen: Seen; home: string } {
  const home = mkdtempSync(path.join(os.tmpdir(), "uno-share-people-"));
  homes.push(home);
  const seen: Seen = { console: [], published: [], driveShares: [], reports: [], approvals: [] };
  const site = (slug: string): FilesPublishSiteResult => ({
    slug,
    url: `https://${slug}.uno4.me/`,
    filesCount: 1,
    sizeBytes: 10,
    ...(options.publishAccess ? { access: options.publishAccess } : {}),
  });
  const deps = {
    caller: { threadId: "thread-1", threadTitle: "Deck", runtimeMode: "full-access", cwd: home },
    home,
    manifestDir: path.join(home, ".uno", "apps"),
    pluginsDir: path.join(home, ".t3", "plugins"),
    bridge: () => Effect.succeed({ status: 200, body: {} }),
    requestApproval: (input: { tool: string; title: string; sensitive: boolean }) =>
      Effect.sync(() => {
        seen.approvals.push({ tool: input.tool, title: input.title, sensitive: input.sensitive });
        return "approved" as const;
      }),
    settings: Effect.succeed({ uno: { apiKey: "k", agentAccess: "read" } } as never),
    files: {
      publishSite: (input: Record<string, unknown>) =>
        Effect.sync(() => {
          seen.published.push(input);
          return site(typeof input["slug"] === "string" ? input["slug"] : "deck");
        }),
      driveShareCreate: (input: Record<string, unknown>) =>
        Effect.sync(() => {
          seen.driveShares.push(input);
          const people = options.driveAccess === "people";
          return {
            id: 7,
            key: String(input["key"]),
            url: "https://console.uno.place/d/abc",
            expiresAt: null,
            downloads: 0,
            createdVia: "agent",
            createdAt: null,
            hasPassword: false,
            ...(people
              ? { access: "people" as const, emails: input["emails"], domains: input["domains"] }
              : {}),
          };
        }),
    },
    reports: {
      resolveFile: (file: string) =>
        Effect.succeed({ ok: true as const, path: path.resolve(home, file) }),
      publish: (input: Record<string, unknown>) =>
        Effect.sync(() => {
          seen.reports.push(input);
          return site(String(input["slug"]));
        }),
    },
    console: {
      request: (request: ConsoleRequest) =>
        Effect.sync(() => {
          seen.console.push(request);
          return options.console?.(request) ?? defaultConsole(request);
        }),
    },
  } as unknown as UnoWorkToolDeps;
  return { deps, seen, home };
}

const run = (name: string, deps: UnoWorkToolDeps, args: Record<string, unknown>) =>
  Effect.runPromise(Effect.result(runUnoWorkTool(tool(name), deps, args)));

const failureText = (result: { _tag: string }) => JSON.stringify(result);

describe("how to share is never a second question (22.12)", () => {
  it("site_set_access: reading is safe, a list, a domain and everyone are a change", () => {
    const access = tool("site_set_access");
    expect(toolLevel(access, { slug: "a" })).toBe("safe");
    for (const args of [
      { slug: "a", emails: ["ana@acme.com"] },
      { slug: "a", remove: ["ana@acme.com", "acme.com"] },
      { slug: "a", domains: ["acme.com"] },
      { slug: "a", add: ["acme.com"] },
      { slug: "a", everyone: true },
    ]) {
      expect(toolLevel(access, args), JSON.stringify(args)).toBe("change");
    }
  });

  it("a chat in Ask mode still asks who may open it, as it asks for any change", async () => {
    for (const [name, args] of [
      ["site_set_access", { slug: "deck", everyone: true }],
      ["site_set_password", { slug: "deck", remove: true }],
      ["site_publish", { path: "~/deck", domains: ["acme.com"] }],
    ] as const) {
      const { deps, seen } = makeDeps({ console: () => view("people", ["ana@acme.com"]) });
      await run(
        name,
        { ...deps, caller: { ...deps.caller, runtimeMode: "approval-required" } },
        args,
      );
      expect(
        seen.approvals.map((approval) => approval.tool),
        name,
      ).toEqual([name]);
      expect(seen.approvals[0]!.sensitive).toBe(false);
    }
  });

  it("an Observer changes nothing: it reads who opens a site and can't change it", async () => {
    const { deps, seen } = makeDeps({ console: () => view("people", ["ana@acme.com"]) });
    const observed = { ...deps, presetRefusal: Effect.succeed("only reads") };
    expect((await run("site_set_access", observed, { slug: "deck" }))._tag).toBe("Success");
    for (const [name, args] of [
      ["site_set_access", { slug: "deck", add: ["bob@acme.com"] }],
      ["site_set_access", { slug: "deck", everyone: true }],
      ["site_publish", { path: "~/deck", domains: ["acme.com"] }],
      ["report_publish", { path: "report.md", emails: ["bob@acme.com"] }],
      ["site_set_password", { slug: "deck", remove: true }],
      ["app_share", { appId: "notes", email: "bob@acme.com" }],
      ["app_share", { appId: "notes", domain: "acme.com" }],
    ] as const) {
      const refused = await run(name, observed, args);
      expect(refused._tag, name).toBe("Failure");
      expect(failureText(refused), name).toContain("only reads");
    }
    expect(seen.console.every((request) => request.method === "GET")).toBe(true);
    expect(seen.published).toEqual([]);
  });

  it("site_publish, report_publish, drive_share_link, site_set_password", () => {
    expect(toolLevel(tool("site_publish"), { path: "~/s" })).toBe("safe");
    expect(toolLevel(tool("report_publish"), { path: "r.md" })).toBe("safe");
    expect(toolLevel(tool("site_publish"), { path: "~/s", emails: ["a@b.io"] })).toBe("change");
    expect(toolLevel(tool("report_publish"), { path: "r.md", domains: ["acme.com"] })).toBe(
      "change",
    );
    expect(toolLevel(tool("drive_share_link"), { key: "a.pdf", emails: ["a@b.io"] })).toBe(
      "change",
    );
    expect(toolLevel(tool("drive_share_link"), { key: "a.pdf", domains: ["acme.com"] })).toBe(
      "change",
    );
    const password = tool("site_set_password");
    expect(toolLevel(password, { slug: "a" })).toBe("safe");
    expect(toolLevel(password, { slug: "a", remove: true })).toBe("change");
    expect(toolLevel(password, { slug: "a", replacePeople: true })).toBe("change");
  });

  it("MCP clients see a plain publish as read-only, a change of access as neither", () => {
    const hint = (name: string) =>
      UNO_WORK_MCP_SERVER.tools.find((entry) => entry.name === name)?.annotations;
    expect(hint("site_publish")).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(hint("report_publish")).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    // Two "read-only" calls may go out at once, and the second list would win.
    for (const name of ["site_set_password", "site_set_access", "app_share"]) {
      expect(hint(name), name).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    }
    expect(hint("drive_share_link")).toMatchObject({ readOnlyHint: false });
  });

  it("a stranger's text in the chat: every change of access asks; Cautious asks; workers only", () => {
    for (const name of [
      "site_set_access",
      "site_set_password",
      "site_publish",
      "report_publish",
      "drive_share_link",
      "file_share_link",
      "app_share",
      "app_show_on_internet",
    ]) {
      expect(outsideTextAsks(name), name).toBe(true);
      expect(asksFirstCategory(name, {}), name).not.toBeNull();
    }
    expect(asksFirstCategory("site_set_access", {})).toBe("sites");
    expect(isWorkerTool("site_set_access", {})).toBe(true);
  });
});

describe("hosting must know the mode before anything goes up (old console)", () => {
  const oldConsoles: Array<[string, ConsoleReply]> = [
    // A computer's token: the route isn't on its list.
    ["machine token", { status: 403, body: { error: "WORK_MACHINE_ROUTE_RESTRICTED" } }],
    // An account key: the router's plain 404.
    ["account key", { status: 404, body: "404 page not found" }],
  ];
  for (const [who, reply] of oldConsoles) {
    it(`site_publish and report_publish refuse before uploading (${who})`, async () => {
      const { deps, seen, home } = makeDeps({ console: () => reply });
      const site = await run("site_publish", deps, { path: "~/deck", emails: ["ana@acme.com"] });
      expect(site._tag).toBe("Failure");
      expect(failureText(site)).toMatch(/can't limit sites to specific people yet/);
      writeFileSync(path.join(home, "report.md"), "# Q3");
      const report = await run("report_publish", deps, {
        path: "report.md",
        emails: ["ana@acme.com"],
      });
      expect(report._tag).toBe("Failure");
      expect(seen.published).toEqual([]);
      expect(seen.reports).toEqual([]);
      expect(await readReports(home)).toEqual([]);
    });
  }

  it("couldn't ask at all: nothing goes up either", async () => {
    const { deps, seen } = makeDeps({ console: () => ({ status: 502, body: "bad gateway" }) });
    const site = await run("site_publish", deps, { path: "~/deck", emails: ["ana@acme.com"] });
    expect(failureText(site)).toMatch(/nothing was published/);
    expect(seen.published).toEqual([]);
  });

  it("a new site hosting didn't confirm is closed at once, without asking", async () => {
    // Knows the mode on the probe, but the site comes back public.
    let published = false;
    const { deps, seen } = makeDeps({
      console: (request) => {
        if (request.method === "GET" && request.path.endsWith("/access")) {
          return published ? view("public") : { status: 404, body: { error: "NOT_FOUND" } };
        }
        // A computer may not delete sites: closed with a password nobody knows.
        if (request.method === "DELETE") return { status: 403, body: { error: "FORBIDDEN" } };
        return { status: 200, body: {} };
      },
    });
    (deps.files as { publishSite: unknown }).publishSite = ((input: Record<string, unknown>) =>
      Effect.sync(() => {
        published = true;
        seen.published.push(input);
        return { slug: "deck", url: "https://deck.uno4.me/", filesCount: 1, sizeBytes: 1 };
      })) as never;
    const result = await run("site_publish", deps, {
      path: "~/deck",
      slug: "deck",
      emails: ["ana@acme.com"],
    });
    expect(result._tag).toBe("Failure");
    expect(failureText(result)).toMatch(/closed to everyone at once/);
    const lock = seen.console.find((request) => request.path === "/api/v1/deploys/deck/password");
    expect(lock).toMatchObject({ method: "PUT" });
    const lockBody = (lock?.body ?? {}) as { password?: string };
    expect(String(lockBody.password).length).toBeGreaterThan(10);
    expect(seen.approvals).toEqual([]);
  });

  it("a report hosting didn't confirm: closed, and not written down as for people", async () => {
    let published = false;
    const { deps, home } = makeDeps({
      console: (request) => {
        if (request.method === "GET" && request.path.endsWith("/access")) {
          return published ? view("public") : { status: 404, body: { error: "NOT_FOUND" } };
        }
        return { status: 200, body: {} };
      },
    });
    const publish = deps.reports!.publish;
    (deps.reports as { publish: typeof publish }).publish = (input) =>
      publish(input).pipe(Effect.tap(() => Effect.sync(() => (published = true))));
    writeFileSync(path.join(home, "report.md"), "# Q3");
    const result = await run("report_publish", deps, {
      path: "report.md",
      emails: ["ana@acme.com"],
    });
    expect(result._tag).toBe("Failure");
    expect(failureText(result)).toMatch(/taken down at once/);
    expect((await readReports(home)).some((entry) => entry.people)).toBe(false);
  });
});

describe("site_publish with people", () => {
  it("publishes for the listed people and tells the agent who sends the link", async () => {
    const { deps, seen } = makeDeps({
      publishAccess: { mode: "people", emails: ["ana@acme.com"], domains: [] },
    });
    const result = await run("site_publish", deps, {
      path: "~/deck",
      slug: "deck",
      emails: ["Ana@Acme.com"],
    });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(seen.published[0]).toMatchObject({ accessEmails: ["ana@acme.com"], accessDomains: [] });
    expect(seen.published[0]).not.toHaveProperty("password");
    const success = result.success as Record<string, unknown>;
    expect(success).toMatchObject({ access: "people", emails: ["ana@acme.com"], domains: [] });
    expect(String(success["note"])).toMatch(/no Uno account or payment/);
    expect(String(success["note"])).toMatch(/Uno sends no invitations/);
    expect(success).not.toHaveProperty("openUrl");
    // A first publication with addresses the person named runs like a plain site.
    expect(seen.approvals).toEqual([]);
  });

  it("refuses a password together with people, and a public mail domain, before publishing", async () => {
    const { deps, seen } = makeDeps();
    const both = await run("site_publish", deps, {
      path: "~/deck",
      password: "maple-river-4821",
      emails: ["ana@acme.com"],
    });
    expect(both._tag).toBe("Failure");
    expect(failureText(both)).toMatch(/either a password or emails\/domains/);
    const gmail = await run("site_publish", deps, { path: "~/deck", domains: ["gmail.com"] });
    expect(gmail._tag).toBe("Failure");
    expect(failureText(gmail)).toMatch(/public mail service/);
    expect(seen.published).toEqual([]);
  });

  it("an existing site hosting didn't confirm: says it may be open, leaves it to the person", async () => {
    const { deps, seen } = makeDeps({ console: () => view("public") });
    const result = await run("site_publish", deps, {
      path: "~/deck",
      slug: "deck",
      emails: ["ana@acme.com"],
    });
    expect(result._tag).toBe("Failure");
    expect(failureText(result)).toMatch(/may be open to anyone/);
    expect(failureText(result)).toMatch(/site_unpublish/);
    expect(seen.console.some((request) => request.method !== "GET")).toBe(false);
  });

  it("the site itself confirms it when the publish answer says nothing", async () => {
    const { deps, seen } = makeDeps({ console: () => view("people", [], ["acme.com"]) });
    const result = await run("site_publish", deps, {
      path: "~/deck",
      slug: "deck",
      domains: ["@acme.com"],
    });
    expect(result._tag).toBe("Success");
    expect(seen.console[0]).toMatchObject({ method: "GET", path: "/api/v1/deploys/deck/access" });
  });

  it("over a password site: no question, and the result says the password is gone", async () => {
    const { deps, seen } = makeDeps({
      console: () => view("password"),
      publishAccess: { mode: "people", emails: ["ana@acme.com"], domains: [] },
    });
    const result = await run("site_publish", deps, {
      path: "~/deck",
      slug: "deck",
      emails: ["ana@acme.com"],
    });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(seen.approvals).toEqual([]);
    expect(result.success).toMatchObject({ access: "people", replacedPassword: true });
  });

  it("an open site gets its list without a question and with no password line", async () => {
    const { deps, seen } = makeDeps({
      console: () => view("public"),
      publishAccess: { mode: "people", emails: ["ana@acme.com"], domains: [] },
    });
    const result = await run("site_publish", deps, {
      path: "~/deck",
      slug: "deck",
      emails: ["ana@acme.com"],
    });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(seen.approvals).toEqual([]);
    expect(result.success).not.toHaveProperty("passwordNote");
  });

  it("the publish answer said people: a failed read of the lists never takes the new site down", async () => {
    const { deps, seen } = makeDeps({
      console: (request) =>
        request.method === "GET" && request.path.includes("zz-access-probe")
          ? { status: 404, body: { error: "NOT_FOUND" } }
          : request.method === "GET"
            ? { status: 502, body: "bad gateway" }
            : { status: 200, body: {} },
      // "people" with lists it didn't fill in.
      publishAccess: { mode: "people", emails: [], domains: [] },
    });
    const result = await run("site_publish", deps, { path: "~/deck", emails: ["ana@acme.com"] });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(result.success).toMatchObject({ access: "people", emails: ["ana@acme.com"] });
    expect(seen.console.some((r) => r.method === "DELETE")).toBe(false);
    // One read and one more try, for the lists only.
    expect(seen.console.filter((r) => r.path === "/api/v1/deploys/deck/access")).toHaveLength(2);
  });

  it("again with someone new on its list, or fewer people: no question", async () => {
    const { deps, seen } = makeDeps({
      console: () => view("people", ["ana@acme.com", "bob@acme.com"]),
      publishAccess: { mode: "people", emails: ["ana@acme.com"], domains: [] },
    });
    await run("site_publish", deps, { path: "~/deck", slug: "deck", emails: ["ana@acme.com"] });
    await run("site_publish", deps, {
      path: "~/deck",
      slug: "deck",
      emails: ["ana@acme.com", "eve@beta.io"],
    });
    expect(seen.approvals).toEqual([]);
    expect(seen.published).toHaveLength(2);
  });
});

describe("site_publish again without a list", () => {
  it("says the site still opens only for its people", async () => {
    const { deps } = makeDeps({
      publishAccess: { mode: "people", emails: [], domains: ["acme.com"] },
    });
    const result = await run("site_publish", deps, { path: "~/deck", slug: "deck" });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(String((result.success as Record<string, unknown>)["note"])).toMatch(
      /still opens only for its list of people/,
    );
  });
});

describe("site_set_access", () => {
  /** A site with a list, and what was PUT. */
  function siteWith(emails: string[], domains: string[] = [], options: { patch?: boolean } = {}) {
    const state = { emails, domains };
    const made = makeDeps({
      console: (request) => {
        if (request.method === "PUT") {
          const body = request.body as { emails: string[]; domains: string[] };
          state.emails = body.emails;
          state.domains = body.domains;
        }
        if (request.method === "PATCH") {
          // A console before PATCH: the router's plain 404.
          if (options.patch === false) return { status: 404, body: "404 page not found" };
          const body = request.body as Record<string, string[]>;
          state.emails = [...state.emails, ...body["add_emails"]!].filter(
            (email) => !body["remove_emails"]!.includes(email),
          );
          state.domains = [...state.domains, ...body["add_domains"]!].filter(
            (domain) => !body["remove_domains"]!.includes(domain),
          );
        }
        return view("people", state.emails, state.domains);
      },
    });
    const changes = () =>
      made.seen.console.filter((r) => r.method === "PUT" || r.method === "PATCH");
    return { ...made, state, puts: changes };
  }

  it("with only the slug: who opens it now, changing nothing", async () => {
    const { deps, seen } = siteWith(["ana@acme.com"], ["beta.io"]);
    const result = await run("site_set_access", deps, { slug: "deck" });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(result.success).toMatchObject({
      access: "people",
      emails: ["ana@acme.com"],
      domains: ["beta.io"],
    });
    expect(seen.console.every((request) => request.method === "GET")).toBe(true);
    expect(seen.approvals).toEqual([]);
  });

  it("add keeps everyone and doesn't ask: a new person on a site with a list", async () => {
    const { deps, seen, puts } = siteWith(["ana@acme.com", "cat@beta.io"]);
    const result = await run("site_set_access", deps, { slug: "deck", add: ["Bob@Acme.com"] });
    if (result._tag !== "Success") throw new Error(failureText(result));
    // A change hosting merges (PATCH), never the whole list.
    expect(puts()).toEqual([
      {
        method: "PATCH",
        path: "/api/v1/deploys/deck/access",
        body: {
          add_emails: ["bob@acme.com"],
          add_domains: [],
          remove_emails: [],
          remove_domains: [],
        },
      },
    ]);
    expect(result.success).toMatchObject({
      emails: ["ana@acme.com", "cat@beta.io", "bob@acme.com"],
    });
    expect(seen.approvals).toEqual([]);
  });

  it("someone already let in by the company domain: no question, and no request", async () => {
    const { deps, seen, puts } = siteWith([], ["acme.com"]);
    const result = await run("site_set_access", deps, { slug: "deck", add: ["bob@acme.com"] });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(seen.approvals).toEqual([]);
    // bob@acme.com isn't on the list by name: it is added, nobody new gets in.
    expect(puts()).toHaveLength(1);
  });

  it("remove takes people off without asking; the rest stay", async () => {
    const { deps, seen, puts } = siteWith(["ana@acme.com", "bob@acme.com"], ["beta.io"]);
    const result = await run("site_set_access", deps, {
      slug: "deck",
      remove: ["bob@acme.com", "zed@acme.com"],
    });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(puts()[0]).toMatchObject({
      method: "PATCH",
      body: { remove_emails: ["bob@acme.com", "zed@acme.com"] },
    });
    expect(result.success).toMatchObject({ emails: ["ana@acme.com"], domains: ["beta.io"] });
    expect(String((result.success as Record<string, unknown>)["note"])).toMatch(
      /zed@acme\.com wasn't on the list/,
    );
    expect(seen.approvals).toEqual([]);
  });

  it("a console without PATCH gets the whole list computed here (PUT)", async () => {
    const { deps, puts } = siteWith(["ana@acme.com", "bob@acme.com"], [], { patch: false });
    const result = await run("site_set_access", deps, { slug: "deck", remove: ["bob@acme.com"] });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(puts().map((request) => request.method)).toEqual(["PATCH", "PUT"]);
    expect(puts()[1]?.body).toEqual({ emails: ["ana@acme.com"], domains: [] });
  });

  it("removing the last one doesn't open the site: refused", async () => {
    const { deps, puts } = siteWith(["ana@acme.com"]);
    const result = await run("site_set_access", deps, { slug: "deck", remove: ["ana@acme.com"] });
    expect(result._tag).toBe("Failure");
    expect(failureText(result)).toMatch(/everyone: true/);
    expect(puts()).toEqual([]);
  });

  it("the same list again sends nothing (it would sign its guests out)", async () => {
    const { deps, puts } = siteWith(["ana@acme.com"]);
    const result = await run("site_set_access", deps, { slug: "deck", add: ["ana@acme.com"] });
    expect(result._tag).toBe("Success");
    expect(puts()).toEqual([]);
  });

  it("a whole new list on a site that has one needs replace: true", async () => {
    const { deps, puts } = siteWith(["ana@acme.com", "bob@acme.com"]);
    const refused = await run("site_set_access", deps, { slug: "deck", emails: ["bob@acme.com"] });
    expect(refused._tag).toBe("Failure");
    expect(failureText(refused)).toMatch(/use add/);
    expect(puts()).toEqual([]);
    const replaced = await run("site_set_access", deps, {
      slug: "deck",
      emails: ["bob@acme.com"],
      replace: true,
    });
    expect(replaced._tag).toBe("Success");
    expect(puts()[0]?.body).toEqual({ emails: ["bob@acme.com"], domains: [] });
  });

  it("puts a list on a site without one, and says when it replaced the password", async () => {
    const { deps, seen } = makeDeps({
      console: (request) =>
        request.method === "GET"
          ? view("password")
          : {
              status: 200,
              body: {
                mode: "people",
                emails: ["ana@acme.com"],
                domains: ["acme.com"],
                replaced_password: true,
              },
            },
    });
    const result = await run("site_set_access", deps, {
      slug: "deck",
      emails: ["ana@acme.com"],
      domains: ["acme.com"],
    });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(seen.console.at(-1)).toEqual({
      method: "PUT",
      path: "/api/v1/deploys/deck/access",
      body: { emails: ["ana@acme.com"], domains: ["acme.com"] },
    });
    expect(result.success).toMatchObject({ access: "people", replacedPassword: true });
    expect(seen.approvals).toEqual([]);
  });

  it("add on a site without a list goes as the whole list (PUT), never PATCH (review 18.12)", async () => {
    const { deps, seen } = makeDeps({
      console: (request) =>
        request.method === "GET"
          ? view("public")
          : request.method === "PATCH"
            ? { status: 409, body: { error: "PEOPLE_ACCESS_OFF" } }
            : view("people", ["bob@acme.com"]),
    });
    const result = await run("site_set_access", deps, { slug: "deck", add: ["bob@acme.com"] });
    if (result._tag !== "Success") throw new Error(failureText(result));
    const changes = seen.console.filter((r) => r.method !== "GET");
    expect(changes).toEqual([
      {
        method: "PUT",
        path: "/api/v1/deploys/deck/access",
        body: { emails: ["bob@acme.com"], domains: [] },
      },
    ]);
    // An open site → a list narrows the circle: no question.
    expect(seen.approvals).toEqual([]);
  });

  it("the list dropped between the read and the PATCH: a plain answer, nothing else sent", async () => {
    const { deps, seen } = makeDeps({
      console: (request) =>
        request.method === "PATCH"
          ? { status: 409, body: { error: "PEOPLE_ACCESS_OFF" } }
          : view("people", ["ana@acme.com", "bob@acme.com"]),
    });
    const result = await run("site_set_access", deps, { slug: "deck", remove: ["bob@acme.com"] });
    expect(result._tag).toBe("Failure");
    expect(failureText(result)).toMatch(/no longer has a list of people/);
    expect(seen.console.filter((r) => r.method === "PUT")).toEqual([]);
  });

  it("a password site switched to a list says the password is gone (review 18.12)", async () => {
    const { deps, seen } = makeDeps({
      console: (request) =>
        request.method === "GET" ? view("password") : view("people", ["ana@acme.com"]),
    });
    const result = await run("site_set_access", deps, { slug: "deck", emails: ["ana@acme.com"] });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(seen.approvals).toEqual([]);
    // The console didn't say replaced_password: the line is there anyway.
    expect(result.success).toMatchObject({ replacedPassword: true });
    expect(String((result.success as Record<string, unknown>)["passwordNote"])).toMatch(
      /password is gone/,
    );
  });

  it("a PUT answered without the mode isn't reported as done", async () => {
    const { deps } = makeDeps({
      console: (request) =>
        request.method === "GET" ? view("public") : { status: 200, body: null },
    });
    const result = await run("site_set_access", deps, { slug: "deck", emails: ["ana@acme.com"] });
    expect(result._tag).toBe("Failure");
    expect(failureText(result)).toMatch(/didn't say who can open/);
  });

  it("everyone: true opens the site to everyone (DELETE)", async () => {
    const { deps, seen } = makeDeps({ console: () => ({ status: 204, body: null }) });
    const result = await run("site_set_access", deps, { slug: "deck", everyone: true });
    expect(result._tag).toBe("Success");
    expect(seen.console[0]).toMatchObject({
      method: "DELETE",
      path: "/api/v1/deploys/deck/access",
    });
    expect(seen.approvals).toEqual([]);
  });

  it("console errors come back as what to do", async () => {
    const cases: Array<[string, RegExp]> = [
      ["PUBLIC_EMAIL_DOMAIN", /public mail service/],
      ["EMPTY_ACCESS", /at least one email/],
      ["ACCESS_CONFLICT", /don't go together/],
    ];
    for (const [code, text] of cases) {
      const { deps } = makeDeps({
        console: (request) =>
          request.method === "GET" ? view("public") : { status: 400, body: { error: code } },
      });
      const result = await run("site_set_access", deps, {
        slug: "deck",
        emails: ["ana@acme.com"],
      });
      expect(result._tag, code).toBe("Failure");
      expect(failureText(result), code).toMatch(text);
    }
  });
});

describe("site_set_password and site_open_link on a site for people", () => {
  const peopleSite = (put: () => ConsoleReply) =>
    makeDeps({
      console: (request) => (request.method === "PUT" ? put() : view("people", ["ana@acme.com"])),
    });

  it("a password on a people site: nothing changes, and it says how (replacePeople)", async () => {
    const { deps } = peopleSite(() => ({ status: 409, body: { error: "PEOPLE_ACCESS_ON" } }));
    const result = await run("site_set_password", deps, { slug: "deck" });
    expect(result._tag).toBe("Failure");
    expect(failureText(result)).toMatch(/replacePeople: true/);
    expect(failureText(result)).not.toMatch(/everyone: true|remove: true/);
  });

  it("removing a password the people site doesn't have: not an error, and never 'anyone'", async () => {
    // The console after share-people: 409.
    const refused = peopleSite(() => ({ status: 409, body: { error: "PEOPLE_ACCESS_ON" } }));
    const a = await run("site_set_password", refused.deps, { slug: "deck", remove: true });
    if (a._tag !== "Success") throw new Error(failureText(a));
    expect(a.success).toMatchObject({ access: "people" });
    expect(JSON.stringify(a.success)).not.toMatch(/Anyone can open/);
    // A console that answers ok and changes nothing.
    const quiet = peopleSite(() => ({ status: 200, body: { ok: true } }));
    const b = await run("site_set_password", quiet.deps, { slug: "deck", remove: true });
    if (b._tag !== "Success") throw new Error(failureText(b));
    expect(b.success).toMatchObject({ access: "people" });
    expect(JSON.stringify(b.success)).not.toMatch(/Anyone can open/);
  });

  it("replacePeople swaps the list for a password in one request", async () => {
    let swapped = false;
    const { deps, seen } = makeDeps({
      console: (request) => {
        if (request.path.endsWith("/password")) {
          swapped = true;
          return { status: 200, body: { ok: true } };
        }
        if (request.path.endsWith("/open-link")) {
          return { status: 200, body: { url: "https://deck.uno4.me/__open?t=k", expires_at: 9 } };
        }
        return swapped ? view("password") : view("people", ["ana@acme.com"]);
      },
    });
    const result = await run("site_set_password", deps, {
      slug: "deck",
      password: "maple-river-4821",
      replacePeople: true,
    });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(seen.console[0]).toEqual({
      method: "PUT",
      path: "/api/v1/deploys/deck/password",
      body: { password: "maple-river-4821", replace_people: true },
    });
    // Never DELETE …/access: the site isn't open for a moment.
    expect(seen.console.some((request) => request.method === "DELETE")).toBe(false);
    expect(seen.approvals).toEqual([]);
  });

  it("replacePeople on a console that can't do it yet: nothing changes, nothing opens", async () => {
    const { deps, seen } = peopleSite(() => ({ status: 409, body: { error: "PEOPLE_ACCESS_ON" } }));
    const result = await run("site_set_password", deps, { slug: "deck", replacePeople: true });
    expect(result._tag).toBe("Failure");
    expect(failureText(result)).toMatch(/can't switch a site from its list of people/);
    expect(seen.console.some((request) => request.method === "DELETE")).toBe(false);
  });

  it("no key link for a people site: give its address", async () => {
    const { deps } = makeDeps({
      console: () => ({ status: 409, body: { error: "PEOPLE_ACCESS_ON" } }),
    });
    const result = await run("site_open_link", deps, { slug: "deck" });
    expect(result._tag).toBe("Failure");
    expect(failureText(result)).toMatch(/needs no key link/);
  });
});

describe("drive_share_link with people", () => {
  it("sends the list and returns who can open it, as the console answered", async () => {
    const { deps, seen } = makeDeps({ driveAccess: "people" });
    const result = await run("drive_share_link", deps, {
      key: "Shared/plan.pdf",
      domains: ["acme.com"],
    });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(seen.driveShares[0]).toMatchObject({ emails: [], domains: ["acme.com"] });
    expect(result.success).toMatchObject({ access: "people", domains: ["acme.com"] });
  });

  /** The Drive as the tool sees it: what was copied where, and the links that work now. */
  function withDrive(shares: ReadonlyArray<Record<string, unknown>> | null = []) {
    const made = makeDeps({ driveAccess: "people" });
    const copies: Array<{ paths: ReadonlyArray<string>; prefix?: string }> = [];
    Object.assign(made.deps.files, {
      stat: ({ path: file }: { path: string }) =>
        Effect.succeed({ kind: file.endsWith("folder") ? "directory" : "file" }),
      driveState: Effect.succeed({ available: true, bucketId: 7, message: null }),
      cloudCopyToCloud: (input: { paths: ReadonlyArray<string>; prefix?: string }) =>
        Effect.sync(() => {
          copies.push(input);
          return {
            files: 1,
            bytes: 1,
            skipped: [],
            overwritten: [{ key: "Reports/plan.pdf", versionKept: true }],
          };
        }),
      driveShareList:
        shares === null ? Effect.fail({ message: "down" }) : Effect.succeed({ shares }),
    });
    Object.assign(made.deps, { environmentId: () => "env-here" });
    return { ...made, copies };
  }
  const older = (over: Record<string, unknown>) => ({
    id: 3,
    key: "Shared/plan.pdf",
    url: null,
    expiresAt: null,
    downloads: 0,
    createdVia: "app",
    createdAt: "2026-12-01T10:00:00Z",
    hasPassword: false,
    access: "link",
    ...over,
  });

  it("a file of this computer: a copy of its own for every link", async () => {
    const { deps, seen, home, copies } = withDrive();
    writeFileSync(path.join(home, "plan.pdf"), "plan");
    for (const emails of [["ana@acme.com"], ["bob@acme.com"]]) {
      const result = await run("drive_share_link", deps, { path: "~/plan.pdf", emails });
      expect(result._tag).toBe("Success");
    }
    const keys = seen.driveShares.map((share) => String(share["key"]));
    expect(new Set(keys).size).toBe(2);
    for (const [index, key] of keys.entries()) {
      expect(key).toMatch(/^Shared\/[0-9a-f]{32}\/plan\.pdf$/);
      // The folder is marked with the name: "Delete copy" is offered for this file only.
      expect(key.slice(-17, -9)).toBe(newCopyFolder("plan.pdf").slice(-8));
      expect(key).toBe(`${copies[index]!.prefix}plan.pdf`);
      const here = { path: path.join(realpathSync(home), "plan.pdf"), computer: "env-here" };
      const share = { key } as FilesDriveShare;
      expect(driveLinksToFile([share], here).sure).toEqual([share]);
    }
  });

  it("copies nothing that Files wouldn't share, and wants exactly one file", async () => {
    const { deps, seen, home, copies } = withDrive();
    mkdirSync(path.join(home, "folder"));
    mkdirSync(path.join(home, ".ssh"));
    writeFileSync(path.join(home, ".ssh", "id"), "secret");
    symlinkSync(path.join(home, ".ssh", "id"), path.join(home, "notes.txt"));
    for (const [args, says] of [
      [{ path: "~/.ssh/id" }, /Hidden files/],
      [{ path: "~/notes.txt" }, /Hidden files/],
      [{ path: "~/folder" }, /Only a file/],
      [{ path: "/etc/hosts" }, /home folder/],
      [{ path: "~/plan.pdf", key: "plan.pdf" }, /Name one file/],
      [{}, /Name one file/],
    ] as const) {
      const result = await run("drive_share_link", deps, { ...args, emails: ["ana@acme.com"] });
      expect(result._tag, JSON.stringify(args)).toBe("Failure");
      expect(failureText(result)).toMatch(says);
    }
    expect(copies).toEqual([]);
    expect(seen.driveShares).toEqual([]);
  });

  it("says which older links still open the file for others", async () => {
    const { deps } = withDrive([
      older({}),
      older({ id: 4, key: "Shared/other.pdf" }),
      older({ id: 5, access: "people", emails: ["ana@acme.com"], domains: [] }),
    ]);
    const result = await run("drive_share_link", deps, {
      key: "Shared/plan.pdf",
      emails: ["ana@acme.com"],
    });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(result.success).toMatchObject({
      olderLinks: [{ key: "Shared/plan.pdf", opensFor: "Anyone with the link" }],
      olderLinksNote: expect.stringMatching(/still work/),
    });
    const blind = await run("drive_share_link", withDrive(null).deps, {
      key: "Shared/plan.pdf",
      emails: ["ana@acme.com"],
    });
    expect(failureText(blind)).toMatch(/Couldn't check for older links/);
  });

  it("drive_save over a file people open by a link says so", async () => {
    const { deps, home } = withDrive([older({ key: "Reports/plan.pdf" })]);
    writeFileSync(path.join(home, "plan.pdf"), "plan");
    const result = await run("drive_save", deps, { paths: ["~/plan.pdf"], folder: "Reports" });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(result.success).toMatchObject({
      linksToReplaced: [{ key: "Reports/plan.pdf", opensFor: "Anyone with the link" }],
    });
  });

  it("refuses a password with people before any request", async () => {
    const { deps, seen } = makeDeps();
    const result = await run("drive_share_link", deps, {
      key: "Shared/plan.pdf",
      password: "brave-otter",
      emails: ["ana@acme.com"],
    });
    expect(result._tag).toBe("Failure");
    expect(seen.driveShares).toEqual([]);
  });
});

describe("report_publish with people", () => {
  /** Hosting that remembers each report's access, as fishcode does. */
  function hosting() {
    const access = new Map<string, { mode: string; emails: string[]; domains: string[] }>();
    const made = makeDeps({
      console: (request) => {
        const slug = /deploys\/([^/]+)\//.exec(request.path)?.[1] ?? "";
        if (request.path.endsWith("/open-link")) {
          return {
            status: 200,
            body: { url: `https://${slug}.uno4.me/__open?t=k`, expires_at: 9 },
          };
        }
        if (request.method === "GET" && request.path.endsWith("/access")) {
          const now = access.get(slug);
          return now ? { status: 200, body: now } : { status: 404, body: { error: "NOT_FOUND" } };
        }
        if (request.method === "PUT" && request.path.endsWith("/access")) {
          const body = request.body as { emails: string[]; domains: string[] };
          access.set(slug, { mode: "people", ...body });
          return { status: 200, body: access.get(slug) };
        }
        return { status: 200, body: {} };
      },
    });
    const publish = made.deps.reports!.publish;
    (made.deps.reports as { publish: typeof publish }).publish = (input) =>
      publish(input).pipe(
        Effect.map((site) => {
          const people = input.people;
          const kept = access.get(input.slug);
          // A list sent → people; a password → password; neither → hosting keeps people.
          const next = people
            ? { mode: "people", emails: [...people.emails], domains: [...people.domains] }
            : input.password
              ? { mode: "password", emails: [], domains: [] }
              : (kept ?? { mode: "public", emails: [], domains: [] });
          access.set(input.slug, next);
          return { ...site, access: next as never };
        }),
      );
    return { ...made, access };
  }

  it("no password, no key link, a lasting address; publishing again keeps the people", async () => {
    const { deps, seen, home } = hosting();
    writeFileSync(path.join(home, "report.md"), "# Q3\n\nText");
    const first = await run("report_publish", deps, {
      path: "report.md",
      emails: ["ana@acme.com"],
    });
    if (first._tag !== "Success") throw new Error(failureText(first));
    expect(seen.reports[0]).toMatchObject({ people: { emails: ["ana@acme.com"], domains: [] } });
    expect(seen.reports[0]).not.toHaveProperty("password");
    const success = first.success as Record<string, unknown>;
    expect(success).toMatchObject({ access: "people", expiresAt: null });
    expect(String(success["url"])).toMatch(/^https:\/\/r-[0-9a-z]{10}\.uno4\.me\/$/);
    // No open-link request: the people sign in themselves.
    expect(seen.console.filter((request) => request.method === "POST")).toEqual([]);
    const [entry] = await readReports(home);
    expect(entry).toMatchObject({ expiresAtMs: null, people: { emails: ["ana@acme.com"] } });

    // Again without people: no list and no password go out — hosting keeps its list.
    const again = await run("report_publish", deps, { path: "report.md" });
    if (again._tag !== "Success") throw new Error(failureText(again));
    expect(seen.reports[1]).toMatchObject({ slug: seen.reports[0]!["slug"] });
    expect(seen.reports[1]).not.toHaveProperty("people");
    expect(seen.reports[1]).not.toHaveProperty("password");
    expect(again.success).toMatchObject({ access: "people", emails: ["ana@acme.com"] });
  });

  it("someone taken off in Sites stays off when the report is published again", async () => {
    const { deps, seen, home, access } = hosting();
    writeFileSync(path.join(home, "report.md"), "# Q3");
    await run("report_publish", deps, {
      path: "report.md",
      emails: ["ana@acme.com", "bob@acme.com"],
    });
    const slug = String(seen.reports[0]!["slug"]);
    // The person removed Bob in the Sites window: this computer's list still has him.
    access.set(slug, { mode: "people", emails: ["ana@acme.com"], domains: [] });
    const again = await run("report_publish", deps, { path: "report.md" });
    if (again._tag !== "Success") throw new Error(failureText(again));
    expect(seen.reports[1]).not.toHaveProperty("people");
    expect(access.get(slug)?.emails).toEqual(["ana@acme.com"]);
    expect(again.success).toMatchObject({ emails: ["ana@acme.com"] });
    expect(seen.approvals).toEqual([]);
  });

  it("naming someone new on a report that has a list: no question", async () => {
    const { deps, seen, home, access } = hosting();
    writeFileSync(path.join(home, "report.md"), "# Q3");
    await run("report_publish", deps, { path: "report.md", emails: ["ana@acme.com"] });
    const slug = String(seen.reports[0]!["slug"]);
    expect(access.get(slug)?.mode).toBe("people");
    await run("report_publish", deps, {
      path: "report.md",
      emails: ["ana@acme.com", "bob@acme.com"],
    });
    expect(seen.approvals).toEqual([]);
    expect(access.get(slug)?.emails).toEqual(["ana@acme.com", "bob@acme.com"]);
  });

  it("a password report the person switched to people updates normally (no 409, no copy)", async () => {
    const { deps, seen, home, access } = hosting();
    writeFileSync(path.join(home, "report.md"), "# Q3");
    const first = await run("report_publish", deps, { path: "report.md" });
    if (first._tag !== "Success") throw new Error(failureText(first));
    expect(seen.reports[0]).toHaveProperty("password");
    const slug = String(seen.reports[0]!["slug"]);
    access.set(slug, { mode: "people", emails: ["ana@acme.com"], domains: [] });
    const again = await run("report_publish", deps, { path: "report.md" });
    if (again._tag !== "Success") throw new Error(failureText(again));
    expect(seen.reports[1]).toMatchObject({ slug });
    expect(seen.reports[1]).not.toHaveProperty("password");
    expect(again.success).toMatchObject({ access: "people", url: `https://${slug}.uno4.me/` });
  });

  /** `count` old reports of another chat, their key links dead (shared later or not). */
  async function oldReports(home: string, count: number, over: Partial<ReportEntry> = {}) {
    for (let index = 0; index < count; index += 1) {
      const slug = `r-o${String(index).padStart(9, "0")}`;
      await recordReport(home, {
        slug,
        threadId: "old-thread",
        title: `Old ${index}`,
        source: `/old/${index}.md`,
        url: `https://${slug}.uno4.me/?k=x`,
        expiresAtMs: 1,
        createdAtMs: 1,
        ...over,
      });
    }
  }

  it("a dead report shared later with people never gives its slug to a new report (review 18.12)", async () => {
    const { deps, seen, home, access } = hosting();
    await oldReports(home, MAX_REPORTS);
    // The oldest was shared with Bob later (site_set_access): this computer doesn't know.
    access.set("r-o000000000", { mode: "people", emails: ["bob@other.com"], domains: [] });
    access.set("r-o000000001", { mode: "password", emails: [], domains: [] });
    writeFileSync(path.join(home, "new.md"), "# New");
    const result = await run("report_publish", deps, { path: "new.md" });
    if (result._tag !== "Success") throw new Error(failureText(result));
    // Not Bob's page: the next dead slug, with a password and a key link.
    expect(seen.reports[0]).toMatchObject({ slug: "r-o000000001" });
    expect(seen.reports[0]).toHaveProperty("password");
    expect(result.success).not.toHaveProperty("emails");
    expect(access.get("r-o000000000")?.emails).toEqual(["bob@other.com"]);
    // Bob's report is kept as a page for people now.
    const bob = (await readReports(home)).find((entry) => entry.slug === "r-o000000000");
    expect(bob).toMatchObject({ expiresAtMs: null, people: { emails: ["bob@other.com"] } });
  });

  it("a dead slug hosting can't be asked about isn't reused", async () => {
    const { deps, seen, home } = hosting();
    await oldReports(home, MAX_REPORTS);
    const answer = deps.console!.request;
    (deps.console as { request: typeof answer }).request = (request) =>
      request.method === "GET" && /\/r-o\d{9}\//.test(request.path)
        ? Effect.succeed({ status: 503, body: {} })
        : answer(request);
    writeFileSync(path.join(home, "new.md"), "# New");
    const result = await run("report_publish", deps, { path: "new.md" });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(String(seen.reports[0]!["slug"])).not.toMatch(/^r-o\d{9}$/);
    expect(seen.reports[0]).not.toHaveProperty("fallbackSlug");
  });

  it("an old report from the same file in another chat is never updated in place", async () => {
    const { deps, seen, home, access } = hosting();
    await oldReports(home, 1, { source: path.join(home, "same.md"), expiresAtMs: 9e15 });
    access.set("r-o000000000", { mode: "people", emails: ["bob@other.com"], domains: [] });
    writeFileSync(path.join(home, "same.md"), "# Same");
    const result = await run("report_publish", deps, { path: "same.md" });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(seen.reports[0]!["slug"]).not.toBe("r-o000000000");
    expect(seen.reports[0]).toHaveProperty("password");
  });

  it("reports shared later count toward the cap: no way around it", async () => {
    const { deps, home, access } = hosting();
    await oldReports(home, MAX_REPORTS);
    for (let index = 0; index < MAX_PEOPLE_REPORTS; index += 1) {
      access.set(`r-o${String(index).padStart(9, "0")}`, {
        mode: "people",
        emails: ["bob@other.com"],
        domains: [],
      });
    }
    writeFileSync(path.join(home, "new.md"), "# New");
    // Each publish asks about a few dead slugs and marks those for people.
    for (let round = 0; round < MAX_PEOPLE_REPORTS; round += 1) {
      writeFileSync(path.join(home, `p${round}.md`), "# P");
      await run("report_publish", deps, { path: `p${round}.md` });
      if ((await readReports(home)).filter((e) => e.people).length >= MAX_PEOPLE_REPORTS) break;
    }
    expect((await readReports(home)).filter((e) => e.people)).toHaveLength(MAX_PEOPLE_REPORTS);
    const refused = await run("report_publish", deps, {
      path: "new.md",
      emails: ["ana@acme.com"],
    });
    expect(refused._tag).toBe("Failure");
    expect(failureText(refused)).toMatch(/reports for listed people/);
  });

  it("a new report hosting didn't confirm is taken down and leaves no line behind", async () => {
    const { deps, seen, home } = hosting();
    writeFileSync(path.join(home, "report.md"), "# Q3");
    const publish = deps.reports!.publish;
    // Hosting ignores the list (an older one) and the read-back fails.
    (deps.reports as { publish: typeof publish }).publish = (input) =>
      publish({ html: input.html, slug: input.slug }).pipe(
        Effect.map((site) => ({ ...site, access: { mode: "public" } as never })),
      );
    const result = await run("report_publish", deps, {
      path: "report.md",
      emails: ["ana@acme.com"],
    });
    expect(result._tag).toBe("Failure");
    expect(seen.console.some((request) => request.method === "DELETE")).toBe(true);
    expect(await readReports(home)).toEqual([]);
  });

  it("a people report switched to a password in Sites goes back to a key link", async () => {
    const { deps, seen, home, access } = hosting();
    writeFileSync(path.join(home, "report.md"), "# Q3");
    await run("report_publish", deps, { path: "report.md", emails: ["ana@acme.com"] });
    const slug = String(seen.reports[0]!["slug"]);
    access.set(slug, { mode: "password", emails: [], domains: [] });
    const again = await run("report_publish", deps, { path: "report.md" });
    if (again._tag !== "Success") throw new Error(failureText(again));
    expect(seen.reports[1]).toHaveProperty("password");
    expect(seen.reports[1]).not.toHaveProperty("people");
    const [entry] = await readReports(home);
    expect(entry?.people).toBeUndefined();
  });
});
