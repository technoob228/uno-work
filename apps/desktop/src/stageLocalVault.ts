/**
 * Stage-only local AES-256-GCM secret storage backed by a `0600` key file
 * inside the isolated test profile directory.
 *
 * Used strictly when `DESKTOP_FLAVOR === "stage"` and
 * `UNO_WORK_STAGE_NO_KEYCHAIN === "1"` so local test rebuilds never trigger
 * macOS Keychain prompts while still encrypting tokens at rest. Production
 * builds always use Electron `safeStorage` (macOS Keychain).
 */
import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as Path from "node:path";

import type { SecretCodec } from "./unoAccount.ts";

const MAGIC = Buffer.from("UWSV1", "ascii");
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

function readOrCreateKey(keyFilePath: string): Buffer {
  try {
    const existing = FS.readFileSync(keyFilePath);
    if (existing.length === KEY_BYTES) {
      return existing;
    }
  } catch {
    // create fresh key below
  }
  const key = Crypto.randomBytes(KEY_BYTES);
  FS.mkdirSync(Path.dirname(keyFilePath), { recursive: true, mode: 0o700 });
  FS.writeFileSync(keyFilePath, key, { mode: 0o600 });
  try {
    FS.chmodSync(keyFilePath, 0o600);
  } catch {
    // best-effort on non-POSIX
  }
  return key;
}

export function createStageLocalSecretCodec(keyFilePath: string): SecretCodec {
  let cachedKey: Buffer | null = null;
  const getKey = () => {
    if (!cachedKey) {
      cachedKey = readOrCreateKey(keyFilePath);
    }
    return cachedKey;
  };

  return {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => {
      const iv = Crypto.randomBytes(IV_BYTES);
      const cipher = Crypto.createCipheriv("aes-256-gcm", getKey(), iv);
      const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([MAGIC, iv, tag, ciphertext]);
    },
    decryptString: (payload: Buffer) => {
      const minLen = MAGIC.length + IV_BYTES + TAG_BYTES;
      if (payload.length < minLen || !payload.subarray(0, MAGIC.length).equals(MAGIC)) {
        throw new Error("Encrypted payload does not match stage local vault format.");
      }
      const ivStart = MAGIC.length;
      const tagStart = ivStart + IV_BYTES;
      const dataStart = tagStart + TAG_BYTES;
      const iv = payload.subarray(ivStart, tagStart);
      const tag = payload.subarray(tagStart, dataStart);
      const ciphertext = payload.subarray(dataStart);
      const decipher = Crypto.createDecipheriv("aes-256-gcm", getKey(), iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    },
  };
}
