import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  SLH_DSA_PUBLIC_KEY_BYTES,
  SLH_DSA_SHA2_128F,
  SLH_DSA_SHA2_128S,
  slhDsaKeygen,
  slhDsaPublicKeyOf,
  slhDsaSign,
  slhDsaSignSync,
  slhDsaSignatureBytes,
  slhDsaVerify,
} from "./slhDsa.ts";

// Deterministic SLH-DSA-SHA2-128f signatures made by cloudflare/circl (Go,
// fishcode internal/connecthelper/frametest) with a key made for this file.
const fast = JSON.parse(
  readFileSync(new URL("./slhDsa128fVectors.json", import.meta.url), "utf8"),
) as {
  readonly context: string;
  readonly privateKey: string;
  readonly publicKey: string;
  readonly batches: ReadonlyArray<{ readonly root: string; readonly sig: string }>;
};

// SLH-DSA-SHA2-128s signatures by circl (randomized): verification only.
const small = JSON.parse(
  readFileSync(new URL("./releaseSignature/slhDsaVectors.json", import.meta.url), "utf8"),
) as {
  readonly vectors: ReadonlyArray<{
    readonly context: string;
    readonly publicKey: string;
    readonly message: string;
    readonly signature: string;
  }>;
};

const context = Buffer.from(fast.context, "utf8");
const secretKey = Buffer.from(fast.privateKey, "base64");
const publicKey = Buffer.from(fast.publicKey, "base64");

describe("SLH-DSA-SHA2-128f", () => {
  it("has the FIPS 205 sizes", () => {
    expect(slhDsaSignatureBytes(SLH_DSA_SHA2_128F)).toBe(17088);
    expect(slhDsaSignatureBytes(SLH_DSA_SHA2_128S)).toBe(7856);
    expect(SLH_DSA_PUBLIC_KEY_BYTES).toBe(32);
  });

  it("derives the same public key as circl from the secret seeds", () => {
    expect(slhDsaPublicKeyOf(secretKey).equals(publicKey)).toBe(true);
    const made = slhDsaKeygen(SLH_DSA_SHA2_128F, secretKey.subarray(0, 48));
    expect(made.publicKey.equals(publicKey)).toBe(true);
    expect(made.secretKey.equals(secretKey)).toBe(true);
  });

  it("signs byte for byte like circl (deterministic variant)", async () => {
    for (const batch of fast.batches) {
      const message = Buffer.from(batch.root, "hex");
      const expected = Buffer.from(batch.sig, "base64");
      const sync = slhDsaSignSync(SLH_DSA_SHA2_128F, {
        secretKey,
        message,
        context,
        randomized: false,
      });
      expect(sync.equals(expected)).toBe(true);
      const stepped = await slhDsaSign(SLH_DSA_SHA2_128F, {
        secretKey,
        message,
        context,
        randomized: false,
      });
      expect(stepped.equals(expected)).toBe(true);
    }
  });

  it("verifies circl's signatures and refuses anything changed", () => {
    const batch = fast.batches[0]!;
    const message = Buffer.from(batch.root, "hex");
    const signature = Buffer.from(batch.sig, "base64");
    const verify = (over: Partial<Parameters<typeof slhDsaVerify>[1]>) =>
      slhDsaVerify(SLH_DSA_SHA2_128F, { publicKey, message, signature, context, ...over });
    const flip = (bytes: Buffer, at: number) => {
      const copy = Buffer.from(bytes);
      copy[at] = copy[at]! ^ 1;
      return copy;
    };
    expect(verify({})).toBe(true);
    expect(verify({ message: flip(message, 0) })).toBe(false);
    expect(verify({ context: Buffer.from("uno-connect release SHA256SUMS v1") })).toBe(false);
    expect(verify({ publicKey: flip(publicKey, 20) })).toBe(false);
    expect(verify({ publicKey: flip(publicKey, 3) })).toBe(false);
    // The randomizer, a FORS secret, the first and the last XMSS layer.
    for (const at of [0, 16, 33 * 7 * 16 + 40, signature.length - 1]) {
      expect(verify({ signature: flip(signature, at) })).toBe(false);
    }
    expect(verify({ signature: signature.subarray(0, signature.length - 1) })).toBe(false);
    expect(verify({ signature: Buffer.alloc(0) })).toBe(false);
    expect(verify({ publicKey: Buffer.alloc(31) })).toBe(false);
    // A 128f signature is not a 128s one and the other way round.
    expect(slhDsaVerify(SLH_DSA_SHA2_128S, { publicKey, message, signature, context })).toBe(false);
  });

  it("signs with fresh randomness by default, and both kinds verify", () => {
    const pair = slhDsaKeygen(SLH_DSA_SHA2_128F);
    const message = createHash("sha256").update("a batch root").digest();
    const first = slhDsaSignSync(SLH_DSA_SHA2_128F, {
      secretKey: pair.secretKey,
      message,
      context,
    });
    const second = slhDsaSignSync(SLH_DSA_SHA2_128F, {
      secretKey: pair.secretKey,
      message,
      context,
    });
    expect(first.equals(second)).toBe(false);
    for (const signature of [first, second]) {
      expect(
        slhDsaVerify(SLH_DSA_SHA2_128F, {
          publicKey: pair.publicKey,
          message,
          signature,
          context,
        }),
      ).toBe(true);
    }
    // Another key's signature is not this key's.
    expect(slhDsaVerify(SLH_DSA_SHA2_128F, { publicKey, message, signature: first, context })).toBe(
      false,
    );
  });

  it("refuses keys and contexts of the wrong size when signing", () => {
    const message = Buffer.from("m");
    expect(() =>
      slhDsaSignSync(SLH_DSA_SHA2_128F, { secretKey: Buffer.alloc(32), message, context }),
    ).toThrow(RangeError);
    expect(() =>
      slhDsaSignSync(SLH_DSA_SHA2_128F, { secretKey, message, context: Buffer.alloc(256) }),
    ).toThrow(RangeError);
  });
});

describe("SLH-DSA-SHA2-128s in the same code", () => {
  it("verifies the release vectors made by circl", () => {
    expect(small.vectors.length).toBeGreaterThan(0);
    for (const vector of small.vectors) {
      const input = {
        publicKey: Buffer.from(vector.publicKey, "base64"),
        message: Buffer.from(vector.message, "base64"),
        signature: Buffer.from(vector.signature, "base64"),
        context: Buffer.from(vector.context, "utf8"),
      };
      expect(slhDsaVerify(SLH_DSA_SHA2_128S, input)).toBe(true);
      expect(
        slhDsaVerify(SLH_DSA_SHA2_128S, { ...input, message: Buffer.from("something else") }),
      ).toBe(false);
    }
  });
});
