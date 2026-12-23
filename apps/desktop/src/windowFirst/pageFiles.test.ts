import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { isServerPath } from "@t3tools/shared/appFiles";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { answerPageRequest } from "./pageFiles.ts";

let root: string;
let bundle: string;
beforeAll(() => {
  root = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno-page-files-"));
  bundle = Path.join(root, "ui");
  FS.mkdirSync(Path.join(bundle, "onboarding"), { recursive: true });
  FS.writeFileSync(Path.join(bundle, "index.html"), "app");
  FS.writeFileSync(Path.join(bundle, "onboarding/hi.png"), "png");
  FS.writeFileSync(Path.join(root, "secret.txt"), "secret");
  FS.symlinkSync(Path.join(root, "secret.txt"), Path.join(bundle, "link.txt"));
});
afterAll(() => FS.rmSync(root, { recursive: true, force: true }));

const get = (target: string, destination?: string, method = "GET") =>
  answerPageRequest(bundle, { method, target, destination });

describe("answerPageRequest", () => {
  it("answers the app's addresses with its page and its files with themselves", async () => {
    expect((await get("/", "document"))?.body.toString()).toBe("app");
    expect((await get("/settings/ai?x=1#y"))?.body.toString()).toBe("app");
    expect((await get("/chat.with.dots/1", "document"))?.body.toString()).toBe("app");
    expect((await get("/onboarding/hi.png", "image"))?.headers["Content-Type"]).toBe("image/png");
  });

  it("works through the `current` link the shell switches on an update", async () => {
    const current = Path.join(root, "current");
    FS.symlinkSync(bundle, current);
    const answer = await answerPageRequest(current, {
      method: "GET",
      target: "/onboarding/hi.png",
      destination: undefined,
    });
    expect(answer?.status).toBe(200);
  });

  it("never reads outside the bundle, by dots, by encoding or by a link", async () => {
    for (const target of [
      "/../secret.txt",
      "/%2e%2e/secret.txt",
      "/..%2fsecret.txt",
      "/%2e%2e%2fsecret.txt",
      "//../secret.txt",
      "/link.txt",
    ]) {
      const answer = await get(target);
      expect(answer?.body.toString() ?? "", target).not.toContain("secret");
    }
  });

  it("leaves to the server what only the server can answer", async () => {
    expect(await get("/api/auth/session")).toBeNull();
    expect(await get("/.well-known/t3/environment")).toBeNull();
    expect(await get("/attachments/a.png", "image")).toBeNull();
    expect(await get("/", "document", "POST")).toBeNull();
    // A frame must not get the whole app inside itself.
    expect(await get("/something", "iframe")).toBeNull();
  });
});

/** A new server address outside this list would be answered with the app's page. */
it("knows every address of the server", { timeout: 30_000 }, () => {
  const src = new URL("../../../server/src/", import.meta.url).pathname;
  const addresses = new Set<string>();
  const constants = new Map<string, string>();
  const sources: string[] = [];
  for (const file of FS.readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
    const source = FS.readFileSync(Path.join(src, file), "utf8");
    sources.push(source);
    for (const match of source.matchAll(/const ([A-Z][A-Z0-9_]+)\s*=\s*"(\/[^"]*)"/g)) {
      constants.set(match[1]!, match[2]!);
    }
  }
  for (const source of sources) {
    for (const match of source.matchAll(
      /HttpRouter\.add\(\s*"[A-Z]+",\s*(?:"([^"]+)"|`\$\{([A-Z0-9_]+)\}|([A-Z][A-Z0-9_]+))/g,
    )) {
      const address = match[1] ?? constants.get(match[2] ?? match[3] ?? "");
      if (address && address !== "*") addresses.add(address);
    }
  }
  expect(addresses.size).toBeGreaterThan(80);
  expect([...addresses].filter((address) => !isServerPath(address))).toEqual([]);
});
