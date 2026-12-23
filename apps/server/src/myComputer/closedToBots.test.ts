import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import list from "./closed-to-bots.json" with { type: "json" };
import { closedToBots, notReadableByBots } from "./closedToBots.ts";
import { judgePath } from "./trust/pathPolicy.ts";

const HOME = "/Users/someone";
const full = (path: string) => path.replace(/^~/, HOME);

type Reads = Parameters<typeof notReadableByBots>[0];
const readable = (what: Reads, path: string) => notReadableByBots(what, full(path), HOME) === null;

describe("closedToBots", () => {
  it("the shared examples: what is closed and what stays readable", () => {
    const { closed, open, folders, chats, listed } = list.examples;
    for (const [what, shut, free] of [
      ["file", closed, open],
      ["folder", folders.closed, folders.open],
      ["chat", [...chats.closed, ...open], chats.open],
    ] as const) {
      expect([what, shut.filter((path) => readable(what, path))]).toEqual([what, []]);
      expect([what, free.filter((path) => !readable(what, path))]).toEqual([what, []]);
    }
    // The second layer holds these by itself.
    expect(listed.filter((path) => closedToBots(full(path), HOME) === null)).toEqual([]);
    expect(closed.length).toBeGreaterThan(100);
    expect(open.length).toBeGreaterThan(30);
  });

  // By custom an example lives in git and names settings without their values. A
  // value forgotten there is masked on the way out, like in any other text.
  it(".env.example is open on purpose, .env.example.local isn't", () => {
    expect(readable("file", "~/projects/a/.env.example")).toBe(true);
    expect(closedToBots(full("~/projects/a/.env.example.local"), HOME)).not.toBeNull();
  });

  it("nothing open to bots is closed to the person's own agents", () => {
    const ctx = { home: HOME, allowed: [HOME, "/Volumes"], caseInsensitive: true };
    for (const path of list.examples.open) {
      expect([path, judgePath(full(path), "read", ctx).tier]).toEqual([path, "free"]);
    }
  });

  it("a path that isn't absolute is closed", () => {
    expect(closedToBots("projects/a", HOME)).not.toBeNull();
  });

  it("normalizes NFC and NFD home and path variants consistently", () => {
    const homeNfc = "/Users/Андрей";
    const pathNfd = "/Users/Андреи\u0306/Library/Mail/message.txt";
    expect(closedToBots(pathNfd, homeNfc)).not.toBeNull();
    expect(notReadableByBots("file", pathNfd, homeNfc)).not.toBeNull();

    const homeLatinNfc = "/Users/Jos\u00e9";
    const pathLatinNfd = "/Users/Jose\u0301/Library/Messages/export.txt";
    expect(closedToBots(pathLatinNfd, homeLatinNfc)).not.toBeNull();
    expect(notReadableByBots("file", pathLatinNfd, homeLatinNfc)).not.toBeNull();
  });

  it("closes secret-named folders and everything inside them", () => {
    for (const folder of [
      "~/Documents/Пароли",
      "~/projects/a/my-secrets",
      "~/projects/a/api-keys",
      "~/projects/a/tokens",
      "~/projects/a/credentials",
    ]) {
      expect(readable("folder", folder), folder).toBe(false);
    }
    for (const file of [
      "~/Documents/Пароли/export.sh",
      "~/Documents/Пароли/README",
      "~/projects/a/my-secrets/keys.ts",
      "~/projects/a/my-secrets/package.json",
      "~/projects/a/api-keys/stripe.py",
    ]) {
      expect(readable("file", file), file).toBe(false);
    }
  });

  it("closes credential filenames while keeping ordinary code identifiers readable", () => {
    for (const closed of [
      "~/Documents/bitwarden.csv",
      "~/Documents/keepass.csv",
      "~/Documents/lastpass.csv",
      "~/Documents/логины.txt",
      "~/Documents/резервные коды.txt",
      "~/Documents/сид фраза.txt",
      "~/Documents/пинкод.txt",
      "~/Documents/env.txt",
      "~/Documents/dotenv.md",
      "~/Documents/wallet.txt",
      "~/projects/a/app_secrets.py",
      "~/projects/a/my_credentials.ts",
      "~/projects/a/prod_tokens.js",
      "~/projects/a/db_passwords.sh",
      "~/projects/a/env.sh",
      "~/projects/a/prod.sql",
    ]) {
      expect(readable("file", closed), closed).toBe(false);
    }
    for (const open of [
      "~/projects/a/src/tokenizer.ts",
      "~/projects/a/src/passwordInput.tsx",
      "~/projects/a/migrations/001_users.sql",
    ]) {
      expect(readable("file", open), open).toBe(true);
    }
  });

  it("keeps exports of password managers, files of keys and their folders closed", () => {
    for (const closed of [
      "~/Documents/KeePassXC.csv",
      "~/Documents/BitwardenExport.csv",
      "~/Documents/NordPass.csv",
      "~/Documents/vault.txt",
      "~/Documents/доступа.txt",
      "~/Documents/ключам.txt",
      "~/projects/a/private_key.py",
      "~/projects/a/ssh_key.sh",
      "~/projects/a/secrets_dev.ts",
      "~/projects/a/export_env.sh",
      "~/projects/a/env.dev.sh",
      "~/projects/a/MyPasswords/index.ts",
      "~/projects/a/keychain/export.sh",
    ]) {
      expect(readable("file", closed), closed).toBe(false);
    }
  });

  // The helper on the computer carries the same file. Changed the list: copy it to
  // the helper's repository too and put the new sum into both tests.
  it("is the list the helper has", () => {
    const file = readFileSync(new URL("./closed-to-bots.json", import.meta.url));
    expect(createHash("sha256").update(file).digest("hex")).toBe(
      "3adfa575364f5a647f503c690d3592be650814415cfc51789d73331288fbf026",
    );
  });
});
