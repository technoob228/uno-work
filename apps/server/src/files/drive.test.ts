import { describe, expect, it } from "vitest";

import { ControlPlaneHttpError } from "../workspaceRegistry/unoCloudParse.ts";
import type { CloudDeps } from "./cloudStorage.ts";
import {
  describeDriveError,
  driveBotConnect,
  driveRecent,
  driveSearch,
  driveShareCreate,
  driveShareRevoke,
  driveShareSetAccess,
  driveState,
  driveTelegramLink,
} from "./drive.ts";

function fakeConsole(routes: Record<string, (init?: RequestInit) => unknown>) {
  const calls: string[] = [];
  const deps: CloudDeps = {
    token: "machine-token",
    fetchJson: async (token, path, init) => {
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (token !== "machine-token") throw new ControlPlaneHttpError(401, "401: nope");
      const route = routes[`${init?.method ?? "GET"} ${path}`];
      if (!route) throw new ControlPlaneHttpError(404, "404 page not found");
      return route(init);
    },
  };
  return { deps, calls };
}

describe("Uno Drive client", () => {
  it("leaves older copies (.versions) and git projects (.uno-git) out of recent files and search", async () => {
    const { deps } = fakeConsole({
      "GET /api/v1/drive/recent?limit=30": () => ({
        files: [
          { key: "Reports/q3.pdf", size: 10 },
          { key: "Reports/.versions/q3.pdf/2026-10-16T09-00-00-000Z.pdf", size: 9 },
          { key: ".uno-git/notes/refs.json", size: 300 },
          { key: ".uno-git/notes/bundles/2026-10-16T09-00-00-000Z-ab12cd.bundle", size: 900 },
        ],
      }),
    });
    const recent = await driveRecent(deps, {});
    expect(recent.files.map((file) => file.key)).toEqual(["Reports/q3.pdf"]);
  });

  it("reads the console's state", async () => {
    const { deps } = fakeConsole({
      "GET /api/v1/drive": () => ({
        bucket_id: 12,
        bucket_name: "drive",
        used_bytes: 2048,
        quota_bytes: 25 * 1024 ** 3,
        telegram: {
          shared_bot: "get_uno_bot",
          shared_bot_ready: true,
          own_bot: { id: 3, username: "my_bot", connected_at: "2026-09-25T00:00:00Z" },
          own_bots_available: true,
          links: [
            {
              id: 1,
              bot_id: 0,
              chat_id: 5,
              telegram_user_id: 5,
              telegram_username: "misha",
              created_at: "2026-09-25T00:00:00Z",
            },
          ],
          download_limit_bytes: 20971520,
        },
      }),
    });
    const state = await driveState(deps);
    expect(state.available).toBe(true);
    expect(state.bucketId).toBe(12);
    expect(state.telegram.ownBot).toEqual({ id: 3, username: "my_bot" });
    expect(state.telegram.chats).toEqual([
      { id: 1, botId: 0, username: "misha", linkedAt: "2026-09-25T00:00:00Z" },
    ]);
  });

  it("searches, and skips the call for an empty query", async () => {
    const { deps, calls } = fakeConsole({
      "GET /api/v1/drive/search?q=%D0%B4%D0%BE%D0%B3%D0%BE%D0%B2%D0%BE%D1%80&limit=50&smart=1":
        () => ({
          files: [
            {
              key: "Telegram/2026-09/договор.pdf",
              name: "договор.pdf",
              size: 10,
              last_modified: "2026-09-25T00:00:00Z",
            },
          ],
          smart: true,
        }),
    });
    expect(await driveSearch(deps, { query: "  " })).toEqual({ files: [], smart: false });
    const result = await driveSearch(deps, { query: "договор", smart: true });
    expect(result.smart).toBe(true);
    expect(result.files[0]).toMatchObject({ key: "Telegram/2026-09/договор.pdf", size: 10 });
    expect(calls).toHaveLength(1);
  });

  it("creates share links and Telegram links", async () => {
    const { deps } = fakeConsole({
      "POST /api/v1/drive/shares": (init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body).toEqual({ key: "a.pdf", expires_in_hours: 24, via: "agent" });
        return {
          id: 9,
          key: "a.pdf",
          url: "https://console.uno4.dev/api/v1/drive/d/tok",
          expires_at: "2026-09-26T00:00:00Z",
          downloads: 0,
          created_via: "agent",
        };
      },
      "POST /api/v1/drive/telegram/link": () => ({
        url: "https://t.me/get_uno_bot?start=drive_abc",
        expires_at: "2026-09-25T00:15:00Z",
      }),
      "DELETE /api/v1/drive/shares/9": () => ({ ok: true }),
    });
    const share = await driveShareCreate(deps, { key: "a.pdf", expiresInHours: 24, via: "agent" });
    expect(share.url).toBe("https://console.uno4.dev/api/v1/drive/d/tok");
    expect((await driveTelegramLink(deps, {})).url).toContain("start=drive_");
    expect(await driveShareRevoke(deps, 9)).toEqual({ ok: true });
  });

  it("makes password links and refuses an open one from an older console", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const consoleAnswer = (hasPassword: boolean) =>
      fakeConsole({
        "POST /api/v1/drive/shares": (init) => {
          bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return {
            id: 9,
            key: "a.pdf",
            url: "https://console.uno4.dev/api/v1/drive/d/tok",
            has_password: hasPassword,
          };
        },
      }).deps;
    const share = await driveShareCreate(consoleAnswer(true), {
      key: "a.pdf",
      password: "brave-otter-42",
    });
    expect(share.hasPassword).toBe(true);
    expect(bodies[0]).toMatchObject({ key: "a.pdf", password: "brave-otter-42" });
    await expect(
      driveShareCreate(consoleAnswer(false), { key: "a.pdf", password: "brave-otter-42" }),
    ).rejects.toThrow("can't protect");
    await expect(
      driveShareCreate(consoleAnswer(true), { key: "a.pdf", password: "abc" }),
    ).rejects.toThrow("4 to 72");
    expect(bodies).toHaveLength(2);
    const open = await driveShareCreate(consoleAnswer(false), { key: "a.pdf" });
    expect(open.hasPassword).toBe(false);
    expect(bodies[2]).not.toHaveProperty("password");
  });

  it("links for listed people: sends them, and refuses an open link from an older console", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const consoleAnswer = (people: boolean) =>
      fakeConsole({
        "POST /api/v1/drive/shares": (init) => {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          bodies.push(body);
          return {
            id: 9,
            key: "a.pdf",
            url: "https://console.uno4.dev/api/v1/drive/d/tok",
            ...(people
              ? { access: "people", emails: body["emails"], domains: body["domains"] }
              : {}),
          };
        },
        "PUT /api/v1/drive/shares/9/access": (init) => ({
          id: 9,
          key: "a.pdf",
          access: "people",
          ...(JSON.parse(String(init?.body)) as Record<string, unknown>),
        }),
      }).deps;
    const share = await driveShareCreate(consoleAnswer(true), {
      key: "a.pdf",
      emails: ["Ana@Acme.com"],
      domains: ["@beta.io"],
    });
    expect(bodies[0]).toMatchObject({ emails: ["ana@acme.com"], domains: ["beta.io"] });
    expect(share).toMatchObject({
      access: "people",
      emails: ["ana@acme.com"],
      domains: ["beta.io"],
    });
    await expect(
      driveShareCreate(consoleAnswer(false), { key: "a.pdf", emails: ["ana@acme.com"] }),
    ).rejects.toThrow("can't limit");
    await expect(
      driveShareCreate(consoleAnswer(true), { key: "a.pdf", domains: ["gmail.com"] }),
    ).rejects.toThrow("public mail service");
    await expect(
      driveShareCreate(consoleAnswer(true), {
        key: "a.pdf",
        password: "brave-otter-42",
        emails: ["ana@acme.com"],
      }),
    ).rejects.toThrow("not both");
    expect(bodies).toHaveLength(2);
    const changed = await driveShareSetAccess(consoleAnswer(true), {
      id: 9,
      emails: [],
      domains: ["acme.com"],
    });
    expect(changed).toMatchObject({ access: "people", domains: ["acme.com"] });
  });

  it("explains console refusals in words", async () => {
    const { deps } = fakeConsole({
      "PUT /api/v1/drive/telegram/bot": () => {
        throw new ControlPlaneHttpError(
          400,
          '400: {"detail":"Telegram didn\'t accept this token. Copy it again from @BotFather.","error":"INVALID_BOT_TOKEN"}',
        );
      },
    });
    await expect(driveBotConnect(deps, "123:x")).rejects.toThrow("Copy it again from @BotFather");
    expect(describeDriveError(new ControlPlaneHttpError(404, "404 page not found"))).toContain(
      "isn't available on this Uno console",
    );
    expect(
      describeDriveError(new ControlPlaneHttpError(402, '402: {"error":"STORAGE_QUOTA_EXCEEDED"}')),
    ).toContain("full");
  });
});
