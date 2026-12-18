import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createStageLocalSecretCodec } from "./stageLocalVault.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("createStageLocalSecretCodec", () => {
  it("encrypts and decrypts strings using a 0600 key file and persists across instances", () => {
    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno-stage-vault-"));
    tempDirs.push(dir);
    const keyPath = Path.join(dir, "stage-vault.key");

    const codecA = createStageLocalSecretCodec(keyPath);
    expect(codecA.isEncryptionAvailable()).toBe(true);
    const encrypted = codecA.encryptString("uno-session-token-123");
    expect(encrypted.toString("utf8")).not.toContain("uno-session-token-123");

    const mode = FS.statSync(keyPath).mode & 0o777;
    expect(mode).toBe(0o600);

    const codecB = createStageLocalSecretCodec(keyPath);
    expect(codecB.decryptString(encrypted)).toBe("uno-session-token-123");
  });

  it("rejects payloads from legacy Keychain format cleanly instead of returning garbage", () => {
    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno-stage-vault-"));
    tempDirs.push(dir);
    const codec = createStageLocalSecretCodec(Path.join(dir, "stage-vault.key"));
    expect(() => codec.decryptString(Buffer.from("v10-keychain-blob-xyz"))).toThrow();
  });
});
