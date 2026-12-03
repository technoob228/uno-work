/**
 * SLH-DSA-SHA2-128s signature verification (FIPS 205) — verification only.
 *
 * Why it is here: Uno Work checks its own signature on an update before
 * installing it (see `./manifest.ts`). The signature is hash-based on purpose:
 * it holds as long as SHA-256 holds, and does not depend on RSA, elliptic
 * curves or lattices. Verification is nothing but SHA-256 calls, so it is
 * written against `node:crypto` with no dependency: the same file runs in the
 * Electron main process, in the server and in release scripts.
 *
 * Signing never happens in this repository: the private key lives on the
 * release machine and signs with `uno-release-sign` (fishcode, cloudflare/circl).
 * `slhDsaVerify.test.ts` checks this code against signatures made by circl.
 *
 * Pure SLH-DSA with a context string (FIPS 205 §10.2, Algorithm 24), not the
 * pre-hash variant. Parameter set SLH-DSA-SHA2-128s: n=16, h=63, d=7, h'=9,
 * a=12, k=14, lg_w=4, m=30; public key 32 bytes, signature 7856 bytes.
 */
import { createHash, timingSafeEqual } from "node:crypto";

const N = 16;
const H = 63;
const D = 7;
const H_PRIME = 9; // h / d
const A = 12;
const K = 14;
const LG_W = 4;
const W = 16;
const M = 30;
const LEN1 = 32; // 8n / lg_w
const LEN2 = 3;
const LEN = LEN1 + LEN2;

export const SLH_DSA_SHA2_128S_PUBLIC_KEY_BYTES = 2 * N;
export const SLH_DSA_SHA2_128S_SIGNATURE_BYTES = (1 + K * (1 + A) + H + D * LEN) * N;

const FORS_SIG_BYTES = K * (1 + A) * N;
const XMSS_SIG_BYTES = (H_PRIME + LEN) * N;

// Address types (FIPS 205 §4.2).
const WOTS_HASH = 0;
const WOTS_PK = 1;
const TREE = 2;
const FORS_TREE = 3;
const FORS_ROOTS = 4;

/**
 * ADRS — 32 bytes: layer (4) | tree (12) | type (4) | three 4-byte words.
 * The words are key pair | chain or tree height | hash or tree index.
 */
class Address {
  readonly bytes = Buffer.alloc(32);

  copy(): Address {
    const next = new Address();
    this.bytes.copy(next.bytes);
    return next;
  }
  setLayer(layer: number): void {
    this.bytes.writeUInt32BE(layer, 0);
  }
  setTree(tree: bigint): void {
    this.bytes.writeUInt32BE(0, 4);
    this.bytes.writeBigUInt64BE(tree, 8);
  }
  setTypeAndClear(type: number): void {
    this.bytes.writeUInt32BE(type, 16);
    this.bytes.fill(0, 20, 32);
  }
  setKeyPair(keyPair: number): void {
    this.bytes.writeUInt32BE(keyPair, 20);
  }
  getKeyPair(): number {
    return this.bytes.readUInt32BE(20);
  }
  /** Chain address (WOTS) and tree height (XMSS, FORS) share a word. */
  setChainOrHeight(value: number): void {
    this.bytes.writeUInt32BE(value, 24);
  }
  /** Hash address (WOTS) and tree index (XMSS, FORS) share a word. */
  setHashOrIndex(value: number): void {
    this.bytes.writeUInt32BE(value, 28);
  }
  getIndex(): number {
    return this.bytes.readUInt32BE(28);
  }
  /** ADRSc for the SHA2 instantiation: 22 bytes (FIPS 205 §11.2). */
  compressed(): Buffer {
    return Buffer.concat([
      this.bytes.subarray(3, 4),
      this.bytes.subarray(8, 16),
      this.bytes.subarray(19, 20),
      this.bytes.subarray(20, 32),
    ]);
  }
}

const ZERO_PAD = Buffer.alloc(64 - N);

/** F, H and T_l of the SHA2 category-1 instantiation: one function, any input length. */
function tweakHash(pkSeed: Buffer, adrs: Address, ...parts: readonly Buffer[]): Buffer {
  const hash = createHash("sha256").update(pkSeed).update(ZERO_PAD).update(adrs.compressed());
  for (const part of parts) hash.update(part);
  return hash.digest().subarray(0, N);
}

/** H_msg = MGF1-SHA-256(R ‖ PK.seed ‖ SHA-256(R ‖ PK.seed ‖ PK.root ‖ M), m). */
function hashMessage(r: Buffer, pkSeed: Buffer, pkRoot: Buffer, message: Buffer): Buffer {
  const inner = createHash("sha256")
    .update(r)
    .update(pkSeed)
    .update(pkRoot)
    .update(message)
    .digest();
  const seed = Buffer.concat([r, pkSeed, inner]);
  const blocks: Buffer[] = [];
  for (let counter = 0, length = 0; length < M; counter += 1, length += 32) {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(counter, 0);
    blocks.push(createHash("sha256").update(seed).update(c).digest());
  }
  return Buffer.concat(blocks).subarray(0, M);
}

/** base_2b (Algorithm 4): `count` values of `bits` bits each, big-endian. */
function base2b(input: Buffer, bits: number, count: number): number[] {
  const out: number[] = [];
  let position = 0;
  let have = 0;
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    while (have < bits) {
      // Only the low `have + 8` bits matter: keep the accumulator small.
      total = ((total & 0xffff) << 8) | input[position]!;
      position += 1;
      have += 8;
    }
    have -= bits;
    out.push((total >>> have) & ((1 << bits) - 1));
  }
  return out;
}

/** One step up a Merkle tree: the node at `adrs` index, its sibling from the auth path. */
function climb(
  pkSeed: Buffer,
  adrs: Address,
  node: Buffer,
  authPath: Buffer,
  leafIndex: number,
  height: number,
): Buffer {
  let current = node;
  for (let level = 0; level < height; level += 1) {
    const sibling = authPath.subarray(level * N, (level + 1) * N);
    adrs.setChainOrHeight(level + 1);
    if (((leafIndex >>> level) & 1) === 0) {
      adrs.setHashOrIndex(adrs.getIndex() / 2);
      current = tweakHash(pkSeed, adrs, current, sibling);
    } else {
      adrs.setHashOrIndex((adrs.getIndex() - 1) / 2);
      current = tweakHash(pkSeed, adrs, sibling, current);
    }
  }
  return current;
}

/** fors_pkFromSig (Algorithm 17). */
function forsPublicKeyFromSignature(
  forsSignature: Buffer,
  messageDigest: Buffer,
  pkSeed: Buffer,
  adrs: Address,
): Buffer {
  const indices = base2b(messageDigest, A, K);
  const roots: Buffer[] = [];
  for (let i = 0; i < K; i += 1) {
    const offset = i * (A + 1) * N;
    const secret = forsSignature.subarray(offset, offset + N);
    const authPath = forsSignature.subarray(offset + N, offset + (A + 1) * N);
    adrs.setChainOrHeight(0);
    adrs.setHashOrIndex(i * (1 << A) + indices[i]!);
    const leaf = tweakHash(pkSeed, adrs, secret);
    roots.push(climb(pkSeed, adrs, leaf, authPath, indices[i]!, A));
  }
  const rootsAdrs = adrs.copy();
  rootsAdrs.setTypeAndClear(FORS_ROOTS);
  rootsAdrs.setKeyPair(adrs.getKeyPair());
  return tweakHash(pkSeed, rootsAdrs, ...roots);
}

/** wots_pkFromSig (Algorithm 8). */
function wotsPublicKeyFromSignature(
  wotsSignature: Buffer,
  message: Buffer,
  pkSeed: Buffer,
  adrs: Address,
): Buffer {
  const digits = base2b(message, LG_W, LEN1);
  let checksum = 0;
  for (const digit of digits) checksum += W - 1 - digit;
  // len2 · lg_w = 12 bits: shift left so they fill the top of two bytes.
  checksum <<= (8 - ((LEN2 * LG_W) % 8)) % 8;
  const checksumBytes = Buffer.from([(checksum >>> 8) & 0xff, checksum & 0xff]);
  digits.push(...base2b(checksumBytes, LG_W, LEN2));

  const chains: Buffer[] = [];
  for (let i = 0; i < LEN; i += 1) {
    adrs.setChainOrHeight(i);
    let value: Buffer = wotsSignature.subarray(i * N, (i + 1) * N);
    // chain (Algorithm 5): from the signed digit up to w − 1.
    for (let step = digits[i]!; step < W - 1; step += 1) {
      adrs.setHashOrIndex(step);
      value = tweakHash(pkSeed, adrs, value);
    }
    chains.push(value);
  }
  const pkAdrs = adrs.copy();
  pkAdrs.setTypeAndClear(WOTS_PK);
  pkAdrs.setKeyPair(adrs.getKeyPair());
  return tweakHash(pkSeed, pkAdrs, ...chains);
}

/** xmss_pkFromSig (Algorithm 11). */
function xmssRootFromSignature(
  leafIndex: number,
  xmssSignature: Buffer,
  message: Buffer,
  pkSeed: Buffer,
  adrs: Address,
): Buffer {
  adrs.setTypeAndClear(WOTS_HASH);
  adrs.setKeyPair(leafIndex);
  const leaf = wotsPublicKeyFromSignature(
    xmssSignature.subarray(0, LEN * N),
    message,
    pkSeed,
    adrs,
  );
  adrs.setTypeAndClear(TREE);
  adrs.setHashOrIndex(leafIndex);
  return climb(pkSeed, adrs, leaf, xmssSignature.subarray(LEN * N), leafIndex, H_PRIME);
}

/**
 * slh_verify (FIPS 205 Algorithm 24): true only when `signature` is a valid
 * SLH-DSA-SHA2-128s signature of `message` under `publicKey` with `context`.
 * Never throws: a key, signature or context of the wrong size is `false`.
 */
export function slhDsaSha2128sVerify(input: {
  readonly publicKey: Uint8Array;
  readonly message: Uint8Array;
  readonly signature: Uint8Array;
  readonly context: Uint8Array;
}): boolean {
  const { publicKey, message, signature, context } = input;
  if (
    publicKey.length !== SLH_DSA_SHA2_128S_PUBLIC_KEY_BYTES ||
    signature.length !== SLH_DSA_SHA2_128S_SIGNATURE_BYTES ||
    context.length > 255
  ) {
    return false;
  }
  const pk = Buffer.from(publicKey);
  const sig = Buffer.from(signature);
  const pkSeed = pk.subarray(0, N);
  const pkRoot = pk.subarray(N);
  // M' = 0 ‖ |ctx| ‖ ctx ‖ M — the "pure" variant.
  const prefixed = Buffer.concat([Buffer.from([0, context.length]), context, message]);

  const r = sig.subarray(0, N);
  const forsSignature = sig.subarray(N, N + FORS_SIG_BYTES);
  const hypertreeSignature = sig.subarray(N + FORS_SIG_BYTES);

  const digest = hashMessage(r, pkSeed, pkRoot, prefixed);
  const messageDigest = digest.subarray(0, 21); // ⌈k·a / 8⌉
  // 7 bytes → the low h − h' = 54 bits; 2 bytes → the low h' = 9 bits.
  let treeIndex =
    BigInt(`0x${digest.subarray(21, 28).toString("hex")}`) & ((1n << BigInt(H - H_PRIME)) - 1n);
  let leafIndex = digest.readUInt16BE(28) & ((1 << H_PRIME) - 1);

  const forsAdrs = new Address();
  forsAdrs.setTree(treeIndex);
  forsAdrs.setTypeAndClear(FORS_TREE);
  forsAdrs.setKeyPair(leafIndex);
  let node = forsPublicKeyFromSignature(forsSignature, messageDigest, pkSeed, forsAdrs);

  // ht_verify (Algorithm 13): d XMSS trees, each signs the root of the one below.
  for (let layer = 0; layer < D; layer += 1) {
    if (layer > 0) {
      leafIndex = Number(treeIndex & BigInt((1 << H_PRIME) - 1));
      treeIndex >>= BigInt(H_PRIME);
    }
    const adrs = new Address();
    adrs.setLayer(layer);
    adrs.setTree(treeIndex);
    node = xmssRootFromSignature(
      leafIndex,
      hypertreeSignature.subarray(layer * XMSS_SIG_BYTES, (layer + 1) * XMSS_SIG_BYTES),
      node,
      pkSeed,
      adrs,
    );
  }
  return timingSafeEqual(node, pkRoot);
}
