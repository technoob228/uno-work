import * as Path from "node:path";

import type { FilesDriveShare } from "@t3tools/contracts";
import { driveLinksToFile, newCopyFolder } from "@t3tools/shared/sharedCopy";
import { describe, expect, it } from "vitest";

import {
  contentTypeFor,
  handleDriveShareFileIpc,
  isUploadAddress,
  shareablePathProblem,
  shareLocalFileViaDrive,
  type DriveShareFileDeps,
} from "./driveShareFile.ts";

const HOME = "/Users/misha";
const CONSOLE = "https://console.uno4.dev";
const UPLOAD = "https://console.uno4.dev/api/v1/drive/u/AbCdEfGh12345678";

function deps(overrides: Partial<DriveShareFileDeps> = {}) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const uploads: Array<{ url: string; size: number; contentType: string }> = [];
  const value: DriveShareFileDeps & { consoleUrl: string } = {
    consoleUrl: CONSOLE,
    homeDir: HOME,
    accountRequest: async (input) => {
      calls.push(input);
      if (input.path === "/api/v1/drive/upload-link") return { status: 200, body: { url: UPLOAD } };
      if (input.path === "/api/v1/drive/shares") {
        return {
          status: 201,
          body: {
            id: 7,
            key: "Shared/report.pdf",
            url: "https://console.uno4.dev/d/tok",
            expires_at: "2026-10-23T00:00:00Z",
          },
        };
      }
      return { status: 404, body: null };
    },
    revokeShare: async (id) => {
      calls.push({ method: "DELETE", path: `/api/v1/drive/shares/${id}` });
    },
    inspect: async (path) => ({ realPath: path, isFile: true, size: 1234 }),
    upload: async (input) => {
      uploads.push(input);
      return { status: 201, body: { key: "Shared/report.pdf" } };
    },
    ...overrides,
  };
  return { value, calls, uploads };
}

describe("shareablePathProblem", () => {
  it("allows ordinary files in the home folder", () => {
    expect(shareablePathProblem(Path.join(HOME, "Documents", "report.pdf"), HOME)).toBeNull();
  });

  it("refuses files outside home, hidden files and keys", () => {
    expect(shareablePathProblem("/etc/hosts", HOME)).toMatch(/home folder/);
    expect(shareablePathProblem(HOME, HOME)).toMatch(/home folder/);
    expect(shareablePathProblem(Path.join(HOME, ".ssh", "config"), HOME)).toMatch(/Hidden/);
    expect(shareablePathProblem(Path.join(HOME, "app", ".env"), HOME)).toMatch(/Hidden/);
    expect(shareablePathProblem(Path.join(HOME, "keys", "id_ed25519"), HOME)).toMatch(/key file/);
    expect(shareablePathProblem(Path.join(HOME, "certs", "server.pem"), HOME)).toMatch(/key file/);
  });
});

describe("isUploadAddress", () => {
  it("accepts only the console's upload route", () => {
    expect(isUploadAddress(UPLOAD, CONSOLE)).toBe(true);
    expect(
      isUploadAddress("https://console.uno.place/api/v1/drive/u/AbCdEfGh12345678", CONSOLE),
    ).toBe(true);
    expect(isUploadAddress("http://evil.test/api/v1/drive/u/AbCdEfGh12345678", CONSOLE)).toBe(
      false,
    );
    expect(isUploadAddress("https://console.uno4.dev/api/v1/buckets/1", CONSOLE)).toBe(false);
    expect(isUploadAddress(`${UPLOAD}?x=1`, CONSOLE)).toBe(false);
    expect(isUploadAddress(null, CONSOLE)).toBe(false);
    expect(
      isUploadAddress(
        "http://127.0.0.1:8080/api/v1/drive/u/AbCdEfGh12345678",
        "http://127.0.0.1:8080",
      ),
    ).toBe(true);
  });
});

describe("shareLocalFileViaDrive", () => {
  it("uploads a copy to Shared/ and links to it", async () => {
    const { value, calls, uploads } = deps();
    const result = await shareLocalFileViaDrive(value, {
      path: Path.join(HOME, "Documents", "report.pdf"),
      expiresInHours: 24,
    });
    expect(result).toEqual({
      ok: true,
      key: "Shared/report.pdf",
      url: "https://console.uno4.dev/d/tok",
      expiresAt: expect.stringContaining("2026-10-23"),
      id: 7,
    });
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/api/v1/drive/upload-link",
        body: { folder: expect.stringMatching(/^Shared\/[0-9a-f]{32}$/) },
      },
      {
        method: "POST",
        path: "/api/v1/drive/shares",
        body: { key: "Shared/report.pdf", expires_in_hours: 24 },
      },
    ]);
    // The folder is marked with the name: "Delete copy" is offered for this file only.
    const { folder } = calls[0]!.body as { folder: string };
    expect(folder.slice(-8)).toBe(newCopyFolder("report.pdf").slice(-8));
    expect(uploads).toEqual([
      expect.objectContaining({
        url: `${UPLOAD}?name=report.pdf`,
        size: 1234,
        contentType: "application/pdf",
      }),
    ]);
  });

  it("marks the copy with the file and its computer, so Share finds the link", async () => {
    const { value, calls } = deps();
    const path = Path.join(HOME, "Documents", "report.pdf");
    await handleDriveShareFileIpc(value, { path, computer: "my-mac" });
    const { folder } = calls[0]!.body as { folder: string };
    const share = { id: 1, key: `${folder}/report.pdf` } as FilesDriveShare;
    expect(driveLinksToFile([share], { path, computer: "my-mac" }).sure).toEqual([share]);
    expect(driveLinksToFile([share], { path, computer: "other" }).maybe).toEqual([share]);
  });

  it("puts every copy into a folder of its own, the same file again too", async () => {
    const { value, calls } = deps();
    const path = Path.join(HOME, "Documents", "report.pdf");
    await shareLocalFileViaDrive(value, { path });
    await shareLocalFileViaDrive(value, { path });
    const folders = calls
      .filter((call) => call.path === "/api/v1/drive/upload-link")
      .map((call) => (call.body as { folder: string }).folder);
    expect(folders).toHaveLength(2);
    expect(new Set(folders).size).toBe(2);
  });

  it("passes a password on and refuses a link the console didn't protect", async () => {
    const shares: Array<Record<string, unknown>> = [];
    const answer = (hasPassword: boolean) =>
      deps({
        accountRequest: async (input) => {
          if (input.path === "/api/v1/drive/upload-link") {
            return { status: 200, body: { url: UPLOAD } };
          }
          shares.push(input.body as Record<string, unknown>);
          return {
            status: 201,
            body: {
              id: 7,
              key: "Shared/report.pdf",
              url: "https://console.uno4.dev/d/tok",
              has_password: hasPassword,
            },
          };
        },
      }).value;
    const path = Path.join(HOME, "Documents", "report.pdf");
    const ok = await shareLocalFileViaDrive(answer(true), { path, password: "brave-otter-42" });
    expect(ok).toMatchObject({ ok: true, url: "https://console.uno4.dev/d/tok" });
    expect(shares[0]).toMatchObject({ key: "Shared/report.pdf", password: "brave-otter-42" });

    // An older console drops the password: no open link handed out.
    const old = await shareLocalFileViaDrive(answer(false), { path, password: "brave-otter-42" });
    expect(old).toEqual({ ok: false, error: expect.stringContaining("can't protect") });

    // No password = the body has none.
    await shareLocalFileViaDrive(answer(false), { path });
    expect(shares[2]).not.toHaveProperty("password");
  });

  it("refuses a password that doesn't fit before uploading", async () => {
    const { value, calls, uploads } = deps();
    const path = Path.join(HOME, "Documents", "report.pdf");
    for (const password of ["abc", "x".repeat(73)]) {
      expect(await shareLocalFileViaDrive(value, { path, password })).toEqual({
        ok: false,
        error: "The password must be 4 to 72 characters.",
      });
    }
    expect(calls).toEqual([]);
    expect(uploads).toEqual([]);
  });

  it("refuses before uploading anything", async () => {
    const hidden = deps();
    expect(
      await shareLocalFileViaDrive(hidden.value, { path: Path.join(HOME, ".aws", "credentials") }),
    ).toMatchObject({ ok: false });
    expect(hidden.calls).toEqual([]);

    const folder = deps({ inspect: async (path) => ({ realPath: path, isFile: false, size: 0 }) });
    expect(
      await shareLocalFileViaDrive(folder.value, { path: Path.join(HOME, "Documents") }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/folder/) });

    const big = deps({
      inspect: async (path) => ({ realPath: path, isFile: true, size: 3 * 1024 ** 3 }),
    });
    expect(
      await shareLocalFileViaDrive(big.value, { path: Path.join(HOME, "movie.mov") }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/too big/) });
    expect(big.calls).toEqual([]);

    // A symlink in home that points at a key: judged by where it really is.
    const link = deps({
      inspect: async () => ({
        realPath: Path.join(HOME, ".ssh", "id_rsa"),
        isFile: true,
        size: 10,
      }),
    });
    expect(
      await shareLocalFileViaDrive(link.value, { path: Path.join(HOME, "innocent.txt") }),
    ).toMatchObject({ ok: false });
    expect(link.calls).toEqual([]);
  });

  it("says what to do when not signed in or storage is full", async () => {
    const signedOut = deps({
      accountRequest: async () => ({ status: 401, body: { error: "NOT_SIGNED_IN" } }),
    });
    expect(
      await shareLocalFileViaDrive(signedOut.value, { path: Path.join(HOME, "a.txt") }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/Sign in/) });

    const full = deps({
      upload: async () => ({ status: 402, body: { error: "STORAGE_QUOTA_EXCEEDED" } }),
    });
    expect(
      await shareLocalFileViaDrive(full.value, { path: Path.join(HOME, "a.txt") }),
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/full/),
    });

    const weird = deps({
      accountRequest: async () => ({ status: 200, body: { url: "https://evil.test/upload" } }),
    });
    expect(
      await shareLocalFileViaDrive(weird.value, { path: Path.join(HOME, "a.txt") }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/upload address/) });
  });

  it("reads paths named from the home folder", async () => {
    const seen: string[] = [];
    const { value } = deps({
      inspect: async (path) => {
        seen.push(path);
        return { realPath: path, isFile: true, size: 5 };
      },
    });
    await shareLocalFileViaDrive(value, { path: "~/Documents/a.txt" });
    await shareLocalFileViaDrive(value, { path: "Documents/b.txt" });
    expect(seen).toEqual([
      Path.join(HOME, "Documents", "a.txt"),
      Path.join(HOME, "Documents", "b.txt"),
    ]);
  });

  it("guesses a content type hint", () => {
    expect(contentTypeFor("Deck.PPTX")).toContain("presentationml");
    expect(contentTypeFor("noext")).toBe("application/octet-stream");
  });
});

describe("handleDriveShareFileIpc (share-people)", () => {
  const path = Path.join(HOME, "Documents", "report.pdf");
  /** A console that answers the share with this access; records every call. */
  function console_(answer: Record<string, unknown>) {
    const made = deps({
      accountRequest: async (input) => {
        made.calls.push(input);
        if (input.path === "/api/v1/drive/upload-link") {
          return { status: 200, body: { url: UPLOAD } };
        }
        return {
          status: 201,
          body: {
            id: 7,
            key: "Shared/report.pdf",
            url: "https://console.uno4.dev/d/tok",
            ...answer,
          },
        };
      },
    });
    return made;
  }

  it("passes emails and domains from the window on and returns the console's access", async () => {
    const made = console_({ access: "people", emails: ["ana@acme.com"], domains: ["acme.com"] });
    const result = await handleDriveShareFileIpc(made.value, {
      path,
      expiresInHours: 24,
      emails: ["Ana@Acme.com"],
      domains: ["acme.com"],
    });
    expect(result).toEqual({
      ok: true,
      key: "Shared/report.pdf",
      url: "https://console.uno4.dev/d/tok",
      expiresAt: null,
      id: 7,
      access: "people",
      emails: ["ana@acme.com"],
      domains: ["acme.com"],
    });
    const share = made.calls.find((call) => call.path === "/api/v1/drive/shares");
    expect(share?.body).toMatchObject({
      expires_in_hours: 24,
      emails: ["ana@acme.com"],
      domains: ["acme.com"],
    });
  });

  it("revokes a link the console didn't limit to the people and says so", async () => {
    const made = console_({ access: "link" });
    const result = await handleDriveShareFileIpc(made.value, { path, emails: ["ana@acme.com"] });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("specific people") });
    expect(made.calls).toContainEqual({ method: "DELETE", path: "/api/v1/drive/shares/7" });

    // An older console says nothing about access: the same.
    const old = console_({});
    expect(await handleDriveShareFileIpc(old.value, { path, emails: ["ana@acme.com"] })).toEqual({
      ok: false,
      error: expect.stringContaining("specific people"),
    });
    expect(old.calls).toContainEqual({ method: "DELETE", path: "/api/v1/drive/shares/7" });
  });

  it("refuses unreadable lists before uploading anything", async () => {
    const made = console_({ access: "people" });
    for (const bad of [{ emails: "ana@acme.com" }, { domains: [1] }, { emails: [null] }]) {
      expect(await handleDriveShareFileIpc(made.value, { path, ...bad })).toEqual({
        ok: false,
        error: expect.stringContaining("list of people"),
      });
    }
    expect(made.calls).toEqual([]);
    expect(made.uploads).toEqual([]);
    expect(await handleDriveShareFileIpc(made.value, null)).toEqual({
      ok: false,
      error: "No file to share.",
    });
  });

  it("without people the link is as before", async () => {
    const made = console_({ access: "link" });
    const result = await handleDriveShareFileIpc(made.value, { path });
    expect(result).toMatchObject({ ok: true, access: "link" });
    expect(made.calls.some((call) => call.method === "DELETE")).toBe(false);
  });
});
