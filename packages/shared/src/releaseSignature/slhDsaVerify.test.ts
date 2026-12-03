import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  SLH_DSA_SHA2_128S_PUBLIC_KEY_BYTES,
  SLH_DSA_SHA2_128S_SIGNATURE_BYTES,
  slhDsaSha2128sVerify,
} from "./slhDsaVerify.ts";

interface Vector {
  readonly context: string;
  readonly publicKey: string;
  readonly message: string;
  readonly signature: string;
}

// Signatures made by cloudflare/circl (Go) with throwaway keys: this code and
// the signer on the release machine are two independent implementations.
const { vectors } = JSON.parse(
  readFileSync(new URL("./slhDsaVectors.json", import.meta.url), "utf8"),
) as { vectors: readonly Vector[] };

function decode(vector: Vector) {
  return {
    publicKey: Buffer.from(vector.publicKey, "base64"),
    message: Buffer.from(vector.message, "base64"),
    signature: Buffer.from(vector.signature, "base64"),
    context: Buffer.from(vector.context, "utf8"),
  };
}

function flipBit(bytes: Buffer, index: number): Buffer {
  const copy = Buffer.from(bytes);
  copy[index] = copy[index]! ^ 0x01;
  return copy;
}

describe("slhDsaSha2128sVerify", () => {
  it("has the FIPS 205 sizes of SLH-DSA-SHA2-128s", () => {
    expect(SLH_DSA_SHA2_128S_PUBLIC_KEY_BYTES).toBe(32);
    expect(SLH_DSA_SHA2_128S_SIGNATURE_BYTES).toBe(7856);
  });

  it("accepts signatures made by circl", () => {
    expect(vectors.length).toBeGreaterThanOrEqual(3);
    for (const vector of vectors) {
      expect(slhDsaSha2128sVerify(decode(vector))).toBe(true);
    }
  });

  it("refuses a signature with any part of it changed", () => {
    const base = decode(vectors[0]!);
    // One bit in every region of the signature: R, each FORS tree (secret and
    // authentication path), each XMSS layer (WOTS chains and authentication path).
    const n = 16;
    const positions = new Set<number>([0, n - 1, base.signature.length - 1]);
    const fors = 14 * 13 * n;
    for (let tree = 0; tree < 14; tree += 1) {
      positions.add(n + tree * 13 * n); // the revealed secret
      positions.add(n + tree * 13 * n + n + 5); // the first sibling
      positions.add(n + (tree + 1) * 13 * n - 1); // the last sibling
    }
    for (let layer = 0; layer < 7; layer += 1) {
      const start = n + fors + layer * 44 * n;
      positions.add(start); // the first WOTS chain
      positions.add(start + 34 * n + 3); // the last WOTS chain (checksum)
      positions.add(start + 35 * n); // the first XMSS sibling
      positions.add(start + 44 * n - 1); // the last XMSS sibling
    }
    for (const position of positions) {
      expect(
        slhDsaSha2128sVerify({ ...base, signature: flipBit(base.signature, position) }),
        `bit flipped at byte ${position}`,
      ).toBe(false);
    }
  });

  it("refuses another message, key or context", () => {
    const [first, second] = [decode(vectors[0]!), decode(vectors[1]!)];
    expect(slhDsaSha2128sVerify({ ...first, message: flipBit(first.message, 0) })).toBe(false);
    expect(
      slhDsaSha2128sVerify({ ...first, message: Buffer.concat([first.message, Buffer.from(" ")]) }),
    ).toBe(false);
    expect(slhDsaSha2128sVerify({ ...first, message: Buffer.alloc(0) })).toBe(false);
    // The seed half and the root half of the public key.
    expect(slhDsaSha2128sVerify({ ...first, publicKey: flipBit(first.publicKey, 0) })).toBe(false);
    expect(slhDsaSha2128sVerify({ ...first, publicKey: flipBit(first.publicKey, 31) })).toBe(false);
    expect(slhDsaSha2128sVerify({ ...first, publicKey: second.publicKey })).toBe(false);
    // The context separates products: a uno-connect signature is not ours.
    expect(
      slhDsaSha2128sVerify({
        ...first,
        context: Buffer.from("uno-connect release SHA256SUMS v1"),
      }),
    ).toBe(false);
    expect(slhDsaSha2128sVerify({ ...first, context: Buffer.alloc(0) })).toBe(false);
    // A valid signature of something else.
    expect(slhDsaSha2128sVerify({ ...first, signature: second.signature })).toBe(false);
  });

  it("refuses wrong sizes without throwing", () => {
    const base = decode(vectors[0]!);
    for (const signature of [
      Buffer.alloc(0),
      base.signature.subarray(0, base.signature.length - 1),
      Buffer.concat([base.signature, Buffer.from([0])]),
      Buffer.alloc(64), // an Ed25519-sized signature
      Buffer.alloc(SLH_DSA_SHA2_128S_SIGNATURE_BYTES),
    ]) {
      expect(slhDsaSha2128sVerify({ ...base, signature })).toBe(false);
    }
    for (const publicKey of [Buffer.alloc(0), base.publicKey.subarray(0, 31), Buffer.alloc(64)]) {
      expect(slhDsaSha2128sVerify({ ...base, publicKey })).toBe(false);
    }
    expect(slhDsaSha2128sVerify({ ...base, context: Buffer.alloc(256) })).toBe(false);
  });
});
