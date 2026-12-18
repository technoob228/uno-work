/**
 * "Only specific people" (18.12): the sharing tools with `emails` / `domains`,
 * `site_set_access`, and what the agent reads. The console is a fake: the
 * contract is fishcode `feat/share-people-1218`.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { FilesPublishSiteResult } from "@t3tools/contracts";
import { asksFirstCategory } from "@t3tools/shared/assistantPreset";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { readReports } from "../sites/reports.ts";
import type { ConsoleReply, ConsoleRequest } from "./consoleClient.ts";
import { outsideTextAsks } from "./policy.ts";
import {
  isWorkerTool,
  runUnoWorkTool,
  toolLevel,
  UNO_WORK_TOOLS,
  type UnoWorkTool,
  type UnoWorkToolDeps,
} from "./tools.ts";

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
          return options.console?.(request) ?? { status: 200, body: {} };
        }),
    },
  } as unknown as UnoWorkToolDeps;
  return { deps, seen, home };
}

const run = (name: string, deps: UnoWorkToolDeps, args: Record<string, unknown>) =>
  Effect.runPromise(Effect.result(runUnoWorkTool(tool(name), deps, args)));

const failureText = (result: { _tag: string }) => JSON.stringify(result);

describe("levels: a company domain or opening to all asks; addresses don't", () => {
  it("site_set_access, site_publish, report_publish, drive_share_link", () => {
    const access = tool("site_set_access");
    expect(toolLevel(access, { slug: "a", emails: ["ana@acme.com"] })).toBe("safe");
    expect(toolLevel(access, { slug: "a", domains: ["acme.com"] })).toBe("sensitive");
    expect(toolLevel(access, { slug: "a", remove: true })).toBe("sensitive");
    expect(toolLevel(tool("site_publish"), { path: "~/s", emails: ["a@b.io"] })).toBe("safe");
    expect(toolLevel(tool("site_publish"), { path: "~/s", domains: ["acme.com"] })).toBe(
      "sensitive",
    );
    expect(toolLevel(tool("report_publish"), { path: "r.md", domains: ["acme.com"] })).toBe(
      "sensitive",
    );
    expect(toolLevel(tool("drive_share_link"), { key: "a.pdf", emails: ["a@b.io"] })).toBe(
      "change",
    );
    expect(toolLevel(tool("drive_share_link"), { key: "a.pdf", domains: ["acme.com"] })).toBe(
      "sensitive",
    );
  });

  it("a stranger's text in the chat: every change of access asks; Cautious asks; workers only", () => {
    for (const name of ["site_set_access", "site_publish", "report_publish", "drive_share_link"]) {
      expect(outsideTextAsks(name), name).toBe(true);
    }
    expect(asksFirstCategory("site_set_access", {})).toBe("sites");
    expect(isWorkerTool("site_set_access", {})).toBe(true);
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

  it("hosting didn't confirm the list (an older console): says it may be open", async () => {
    const { deps } = makeDeps({
      console: () => ({ status: 200, body: { mode: "public", emails: [], domains: [] } }),
    });
    const result = await run("site_publish", deps, {
      path: "~/deck",
      slug: "deck",
      emails: ["ana@acme.com"],
    });
    expect(result._tag).toBe("Failure");
    expect(failureText(result)).toMatch(/may be open to anyone/);
    expect(failureText(result)).toMatch(/site_unpublish/);
  });

  it("the site itself confirms it when the publish answer says nothing", async () => {
    const { deps, seen } = makeDeps({
      console: () => ({
        status: 200,
        body: { mode: "people", emails: [], domains: ["acme.com"] },
      }),
    });
    const result = await run("site_publish", deps, {
      path: "~/deck",
      slug: "deck",
      domains: ["@acme.com"],
    });
    expect(result._tag).toBe("Success");
    expect(seen.console[0]).toMatchObject({ method: "GET", path: "/api/v1/deploys/deck/access" });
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
  it("puts the list and says when it replaced the password", async () => {
    const { deps, seen } = makeDeps({
      console: () => ({
        status: 200,
        body: {
          mode: "people",
          emails: ["ana@acme.com"],
          domains: ["acme.com"],
          replaced_password: true,
        },
      }),
    });
    const result = await run("site_set_access", deps, {
      slug: "deck",
      emails: ["ana@acme.com"],
      domains: ["acme.com"],
    });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(seen.console[0]).toEqual({
      method: "PUT",
      path: "/api/v1/deploys/deck/access",
      body: { emails: ["ana@acme.com"], domains: ["acme.com"] },
    });
    expect(result.success).toMatchObject({ access: "people", replacedPassword: true });
    expect(seen.approvals).toHaveLength(1);
    expect(seen.approvals[0]!.title).toContain("everyone at acme.com");
  });

  it("remove opens the site to everyone (DELETE), after the person's Allow", async () => {
    const { deps, seen } = makeDeps({ console: () => ({ status: 204, body: null }) });
    const result = await run("site_set_access", deps, { slug: "deck", remove: true });
    expect(result._tag).toBe("Success");
    expect(seen.console[0]).toMatchObject({
      method: "DELETE",
      path: "/api/v1/deploys/deck/access",
    });
    expect(seen.approvals[0]?.sensitive).toBe(true);
  });

  it("console errors come back as what to do", async () => {
    const reply =
      (error: string, status = 400) =>
      () => ({ status, body: { error } });
    const cases: Array<[string, RegExp]> = [
      ["PUBLIC_EMAIL_DOMAIN", /public mail service/],
      ["EMPTY_ACCESS", /at least one email/],
      ["ACCESS_CONFLICT", /don't go together/],
    ];
    for (const [code, text] of cases) {
      const { deps } = makeDeps({ console: reply(code) });
      const result = await run("site_set_access", deps, {
        slug: "deck",
        emails: ["ana@acme.com"],
      });
      expect(result._tag, code).toBe("Failure");
      expect(failureText(result), code).toMatch(text);
    }
  });

  it("names nobody and no remove: asks for the people, sends nothing", async () => {
    const { deps, seen } = makeDeps();
    const result = await run("site_set_access", deps, { slug: "deck" });
    expect(result._tag).toBe("Failure");
    expect(seen.console).toEqual([]);
  });
});

describe("site_set_password and site_open_link on a site for people", () => {
  it("a password on a people site: explains the order of steps", async () => {
    const { deps } = makeDeps({
      console: () => ({ status: 409, body: { error: "PEOPLE_ACCESS_ON" } }),
    });
    const result = await run("site_set_password", deps, { slug: "deck" });
    expect(result._tag).toBe("Failure");
    expect(failureText(result)).toMatch(/site_set_access with remove: true/);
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
  it("sends the list and returns who can open it", async () => {
    const { deps, seen } = makeDeps({ driveAccess: "people" });
    const result = await run("drive_share_link", deps, {
      key: "Shared/plan.pdf",
      domains: ["acme.com"],
    });
    if (result._tag !== "Success") throw new Error(failureText(result));
    expect(seen.driveShares[0]).toMatchObject({ emails: [], domains: ["acme.com"] });
    expect(result.success).toMatchObject({ access: "people", domains: ["acme.com"] });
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
  it("no password, no key link, a lasting address; publishing again keeps the people", async () => {
    const { deps, seen, home } = makeDeps({
      publishAccess: { mode: "people", emails: ["ana@acme.com"], domains: [] },
    });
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

    const again = await run("report_publish", deps, { path: "report.md" });
    expect(again._tag).toBe("Success");
    expect(seen.reports[1]).toMatchObject({
      slug: seen.reports[0]!["slug"],
      people: { emails: ["ana@acme.com"] },
    });
  });
});
