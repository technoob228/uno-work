/**
 * SLH-DSA (FIPS 205) for the SHA2 category-1 parameter sets — key generation,
 * signing and verification, on `node:crypto` SHA-256 alone.
 *
 * Why it is here: since 03.12.2026 Uno assumes every asymmetric scheme except
 * hash-based signatures is broken. A cloud computer signs the requests it
 * sends to the helper on a person's computer (`myComputer/framePq.ts`); that
 * signature has to hold on SHA-256 only, and Node 22 has no SLH-DSA of its
 * own. Release signatures are still only *verified* in this repository
 * (`releaseSignature/slhDsaVerify.ts`); signing here is for the frames.
 *
 * Checked against cloudflare/circl (Go): the deterministic signature of the
 * same key and message is byte-for-byte the same (`slhDsa.test.ts`).
 *
 * Pure SLH-DSA with a context string (§10.2), not the pre-hash variant.
 * Only n = 16 sets: there every hash is SHA-256.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface SlhDsaParams {
  readonly name: string;
  /** Total height of the hypertree. */
  readonly h: number;
  /** Layers of XMSS trees. */
  readonly d: number;
  /** Height of one XMSS tree, h / d. */
  readonly hPrime: number;
  /** Height of one FORS tree. */
  readonly a: number;
  /** FORS trees. */
  readonly k: number;
}

export const SLH_DSA_SHA2_128S: SlhDsaParams = {
  name: "SLH-DSA-SHA2-128s",
  h: 63,
  d: 7,
  hPrime: 9,
  a: 12,
  k: 14,
};

/** Fast to sign, larger signatures: for signatures made many times a minute. */
export const SLH_DSA_SHA2_128F: SlhDsaParams = {
  name: "SLH-DSA-SHA2-128f",
  h: 66,
  d: 22,
  hPrime: 3,
  a: 6,
  k: 33,
};

const N = 16;
const W = 16;
const LG_W = 4;
const LEN1 = 32; // 8n / lg_w
const LEN2 = 3;
const LEN = LEN1 + LEN2;

export const SLH_DSA_PUBLIC_KEY_BYTES = 2 * N;
export const SLH_DSA_SECRET_KEY_BYTES = 4 * N;

export function slhDsaSignatureBytes(params: SlhDsaParams): number {
  return (1 + params.k * (1 + params.a) + params.h + params.d * LEN) * N;
}

// Address types (§4.2).
const WOTS_HASH = 0;
const WOTS_PK = 1;
const TREE = 2;
const FORS_TREE = 3;
const FORS_ROOTS = 4;
const WOTS_PRF = 5;
const FORS_PRF = 6;

/**
 * The hash input of F, H, T_l and PRF for the SHA2 category-1 sets:
 * PK.seed ‖ 48 zero bytes ‖ ADRSc (22 bytes) ‖ data. One buffer per context,
 * the address written in place: signing makes about a hundred thousand of
 * these, so nothing is allocated per hash but the digest.
 *
 * ADRSc: layer (1) | tree (8) | type (1) | key pair (4) | chain or height (4)
 * | hash or index (4).
 */
const ADRS_AT = 64;
const DATA_AT = ADRS_AT + 22;

class Hasher {
  readonly buffer: Buffer;

  constructor(pkSeed: Buffer, maxData: number) {
    this.buffer = Buffer.alloc(DATA_AT + maxData);
    pkSeed.copy(this.buffer, 0);
  }
  setLayer(layer: number): void {
    this.buffer[ADRS_AT] = layer;
  }
  setTree(tree: bigint): void {
    this.buffer.writeBigUInt64BE(tree, ADRS_AT + 1);
  }
  /** Sets the type and clears the three words after it (§4.3). */
  setType(type: number): void {
    this.buffer[ADRS_AT + 9] = type;
    this.buffer.fill(0, ADRS_AT + 10, DATA_AT);
  }
  setKeyPair(keyPair: number): void {
    this.buffer.writeUInt32BE(keyPair, ADRS_AT + 10);
  }
  /** Chain address (WOTS) and tree height (XMSS, FORS) share a word. */
  setChainOrHeight(value: number): void {
    this.buffer.writeUInt32BE(value, ADRS_AT + 14);
  }
  /** Hash address (WOTS) and tree index (XMSS, FORS) share a word. */
  setHashOrIndex(value: number): void {
    this.buffer.writeUInt32BE(value, ADRS_AT + 18);
  }
  /** Trunc_n(SHA-256(PK.seed ‖ 0… ‖ ADRSc ‖ data[0..length))). */
  digest(length: number): Buffer {
    return createHash("sha256")
      .update(this.buffer.subarray(0, DATA_AT + length))
      .digest()
      .subarray(0, N);
  }
  /** F or PRF: one n-byte input. */
  one(input: Buffer): Buffer {
    input.copy(this.buffer, DATA_AT, 0, N);
    return this.digest(N);
  }
  /** H: two n-byte inputs. */
  two(left: Buffer, right: Buffer): Buffer {
    left.copy(this.buffer, DATA_AT, 0, N);
    right.copy(this.buffer, DATA_AT + N, 0, N);
    return this.digest(2 * N);
  }
  /** T_l: many n-byte inputs. */
  many(parts: readonly Buffer[]): Buffer {
    let at = DATA_AT;
    for (const part of parts) {
      part.copy(this.buffer, at, 0, N);
      at += N;
    }
    return this.digest(parts.length * N);
  }
}

function messageDigestBytes(params: SlhDsaParams): {
  readonly md: number;
  readonly tree: number;
  readonly leaf: number;
  readonly m: number;
} {
  const md = Math.ceil((params.k * params.a) / 8);
  const tree = Math.ceil((params.h - params.hPrime) / 8);
  const leaf = Math.ceil(params.hPrime / 8);
  return { md, tree, leaf, m: md + tree + leaf };
}

/** H_msg = MGF1-SHA-256(R ‖ PK.seed ‖ SHA-256(R ‖ PK.seed ‖ PK.root ‖ M), m). */
function hashMessage(
  r: Buffer,
  pkSeed: Buffer,
  pkRoot: Buffer,
  message: Buffer,
  m: number,
): Buffer {
  const inner = createHash("sha256")
    .update(r)
    .update(pkSeed)
    .update(pkRoot)
    .update(message)
    .digest();
  const seed = Buffer.concat([r, pkSeed, inner]);
  const blocks: Buffer[] = [];
  for (let counter = 0, length = 0; length < m; counter += 1, length += 32) {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(counter, 0);
    blocks.push(createHash("sha256").update(seed).update(c).digest());
  }
  return Buffer.concat(blocks).subarray(0, m);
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

/** The 35 base-16 digits WOTS+ signs: the message and its checksum. */
function wotsDigits(message: Buffer): number[] {
  const digits = base2b(message, LG_W, LEN1);
  let checksum = 0;
  for (const digit of digits) checksum += W - 1 - digit;
  // len2 · lg_w = 12 bits: shift left so they fill the top of two bytes.
  checksum <<= (8 - ((LEN2 * LG_W) % 8)) % 8;
  digits.push(...base2b(Buffer.from([(checksum >>> 8) & 0xff, checksum & 0xff]), LG_W, LEN2));
  return digits;
}

function splitDigest(
  params: SlhDsaParams,
  digest: Buffer,
): { md: Buffer; treeIndex: bigint; leafIndex: number } {
  const sizes = messageDigestBytes(params);
  const md = digest.subarray(0, sizes.md);
  const treeBytes = digest.subarray(sizes.md, sizes.md + sizes.tree);
  const leafBytes = digest.subarray(sizes.md + sizes.tree, sizes.m);
  const treeIndex =
    BigInt(`0x${treeBytes.toString("hex")}`) & ((1n << BigInt(params.h - params.hPrime)) - 1n);
  let leaf = 0;
  for (const byte of leafBytes) leaf = (leaf << 8) | byte;
  return { md, treeIndex, leafIndex: leaf & ((1 << params.hPrime) - 1) };
}

// ── Verification ──────────────────────────────────────────────────────────

/** Up a Merkle tree from a node at height 0 with index `index` (inside `base`). */
function climb(
  hasher: Hasher,
  node: Buffer,
  authPath: Buffer,
  index: number,
  base: number,
  height: number,
): Buffer {
  let current = node;
  let at = index;
  for (let level = 0; level < height; level += 1) {
    const sibling = authPath.subarray(level * N, (level + 1) * N);
    const parent = at >>> 1;
    hasher.setChainOrHeight(level + 1);
    hasher.setHashOrIndex((base >>> (level + 1)) + parent);
    current = (at & 1) === 0 ? hasher.two(current, sibling) : hasher.two(sibling, current);
    at = parent;
  }
  return current;
}

/** fors_pkFromSig (Algorithm 17). The hasher's tree and key pair are set. */
function forsPublicKeyFromSignature(
  params: SlhDsaParams,
  hasher: Hasher,
  forsSignature: Buffer,
  md: Buffer,
  keyPair: number,
): Buffer {
  const indices = base2b(md, params.a, params.k);
  const roots: Buffer[] = [];
  const treeSize = 1 << params.a;
  hasher.setType(FORS_TREE);
  hasher.setKeyPair(keyPair);
  for (let i = 0; i < params.k; i += 1) {
    const offset = i * (params.a + 1) * N;
    const secret = forsSignature.subarray(offset, offset + N);
    const authPath = forsSignature.subarray(offset + N, offset + (params.a + 1) * N);
    hasher.setChainOrHeight(0);
    hasher.setHashOrIndex(i * treeSize + indices[i]!);
    const leaf = hasher.one(secret);
    roots.push(climb(hasher, leaf, authPath, indices[i]!, i * treeSize, params.a));
  }
  hasher.setType(FORS_ROOTS);
  hasher.setKeyPair(keyPair);
  return hasher.many(roots);
}

/** wots_pkFromSig (Algorithm 8). The hasher's layer and tree are set. */
function wotsPublicKeyFromSignature(
  hasher: Hasher,
  wotsSignature: Buffer,
  message: Buffer,
  keyPair: number,
): Buffer {
  const digits = wotsDigits(message);
  const chains: Buffer[] = [];
  hasher.setType(WOTS_HASH);
  hasher.setKeyPair(keyPair);
  for (let i = 0; i < LEN; i += 1) {
    hasher.setChainOrHeight(i);
    let value: Buffer = wotsSignature.subarray(i * N, (i + 1) * N);
    for (let step = digits[i]!; step < W - 1; step += 1) {
      hasher.setHashOrIndex(step);
      value = hasher.one(value);
    }
    chains.push(value);
  }
  hasher.setType(WOTS_PK);
  hasher.setKeyPair(keyPair);
  return hasher.many(chains);
}

/**
 * slh_verify (Algorithm 24): true only when `signature` is a valid signature
 * of `message` under `publicKey` with `context`. Never throws: a key,
 * signature or context of the wrong size is `false`.
 */
export function slhDsaVerify(
  params: SlhDsaParams,
  input: {
    readonly publicKey: Uint8Array;
    readonly message: Uint8Array;
    readonly signature: Uint8Array;
    readonly context: Uint8Array;
  },
): boolean {
  const { publicKey, message, signature, context } = input;
  if (
    publicKey.length !== SLH_DSA_PUBLIC_KEY_BYTES ||
    signature.length !== slhDsaSignatureBytes(params) ||
    context.length > 255
  ) {
    return false;
  }
  const pk = Buffer.from(publicKey);
  const sig = Buffer.from(signature);
  const pkSeed = pk.subarray(0, N);
  const pkRoot = pk.subarray(N);
  const prefixed = Buffer.concat([Buffer.from([0, context.length]), context, message]);
  const forsBytes = params.k * (1 + params.a) * N;
  const xmssBytes = (params.hPrime + LEN) * N;

  const r = sig.subarray(0, N);
  const digest = hashMessage(r, pkSeed, pkRoot, prefixed, messageDigestBytes(params).m);
  const split = splitDigest(params, digest);
  let { treeIndex, leafIndex } = split;

  const hasher = new Hasher(pkSeed, Math.max(params.k, LEN) * N);
  hasher.setLayer(0);
  hasher.setTree(treeIndex);
  let node = forsPublicKeyFromSignature(
    params,
    hasher,
    sig.subarray(N, N + forsBytes),
    split.md,
    leafIndex,
  );

  // ht_verify (Algorithm 13): d XMSS trees, each signs the root of the one below.
  const hypertree = sig.subarray(N + forsBytes);
  for (let layer = 0; layer < params.d; layer += 1) {
    if (layer > 0) {
      leafIndex = Number(treeIndex & BigInt((1 << params.hPrime) - 1));
      treeIndex >>= BigInt(params.hPrime);
    }
    const xmss = hypertree.subarray(layer * xmssBytes, (layer + 1) * xmssBytes);
    hasher.setLayer(layer);
    hasher.setTree(treeIndex);
    const leaf = wotsPublicKeyFromSignature(hasher, xmss.subarray(0, LEN * N), node, leafIndex);
    hasher.setType(TREE);
    node = climb(hasher, leaf, xmss.subarray(LEN * N), leafIndex, 0, params.hPrime);
  }
  return timingSafeEqual(node, pkRoot);
}

// ── Signing ───────────────────────────────────────────────────────────────

/**
 * A whole Merkle tree from its leaves: the root and the authentication path
 * of `leafIndex`. `base` is the index of the tree's first leaf (FORS trees
 * share one address space); the hasher's type is set by the caller.
 */
function merkle(
  hasher: Hasher,
  leaves: Buffer[],
  leafIndex: number,
  base: number,
): { root: Buffer; path: Buffer[] } {
  const path: Buffer[] = [];
  let level = leaves;
  let at = leafIndex;
  for (let height = 1; level.length > 1; height += 1) {
    path.push(level[at ^ 1]!);
    const next: Buffer[] = [];
    hasher.setChainOrHeight(height);
    for (let i = 0; i < level.length; i += 2) {
      hasher.setHashOrIndex((base >>> height) + i / 2);
      next.push(hasher.two(level[i]!, level[i + 1]!));
    }
    level = next;
    at >>>= 1;
  }
  return { root: level[0]!, path };
}

/** The secret value of WOTS+ chain `chain` of key pair `keyPair` (PRF). */
function wotsSecret(hasher: Hasher, skSeed: Buffer, keyPair: number, chain: number): Buffer {
  hasher.setType(WOTS_PRF);
  hasher.setKeyPair(keyPair);
  hasher.setChainOrHeight(chain);
  return hasher.one(skSeed);
}

/**
 * One WOTS+ key pair: its public key (the XMSS leaf) and, when `digits` is
 * given, the signature of those digits (the chain values on the way up).
 */
function wotsLeaf(
  hasher: Hasher,
  skSeed: Buffer,
  keyPair: number,
  digits: readonly number[] | null,
): { leaf: Buffer; signature: Buffer[] } {
  const secrets: Buffer[] = [];
  for (let i = 0; i < LEN; i += 1) secrets.push(wotsSecret(hasher, skSeed, keyPair, i));
  const ends: Buffer[] = [];
  const signature: Buffer[] = [];
  hasher.setType(WOTS_HASH);
  hasher.setKeyPair(keyPair);
  for (let i = 0; i < LEN; i += 1) {
    hasher.setChainOrHeight(i);
    let value = secrets[i]!;
    for (let step = 0; step < W - 1; step += 1) {
      if (digits !== null && step === digits[i]) signature.push(value);
      hasher.setHashOrIndex(step);
      value = hasher.one(value);
    }
    if (digits !== null && digits[i] === W - 1) signature.push(value);
    ends.push(value);
  }
  hasher.setType(WOTS_PK);
  hasher.setKeyPair(keyPair);
  return { leaf: hasher.many(ends), signature };
}

/**
 * xmss_sign and the tree's root in one pass (Algorithms 9–10): every WOTS+
 * key of the tree is made anyway, the one at `leafIndex` signs `message`.
 * `message` null: only the root (key generation).
 */
function xmssTree(
  params: SlhDsaParams,
  hasher: Hasher,
  skSeed: Buffer,
  message: Buffer | null,
  leafIndex: number,
): { root: Buffer; signature: Buffer[] } {
  const digits = message === null ? null : wotsDigits(message);
  const leaves: Buffer[] = [];
  let wots: Buffer[] = [];
  for (let i = 0; i < 1 << params.hPrime; i += 1) {
    const made = wotsLeaf(hasher, skSeed, i, i === leafIndex ? digits : null);
    leaves.push(made.leaf);
    if (i === leafIndex) wots = made.signature;
  }
  hasher.setType(TREE);
  const tree = merkle(hasher, leaves, leafIndex, 0);
  return { root: tree.root, signature: [...wots, ...tree.path] };
}

/** fors_sign and the FORS public key in one pass (Algorithms 16–17). */
function forsSign(
  params: SlhDsaParams,
  hasher: Hasher,
  skSeed: Buffer,
  md: Buffer,
  keyPair: number,
): { publicKey: Buffer; signature: Buffer[] } {
  const indices = base2b(md, params.a, params.k);
  const treeSize = 1 << params.a;
  const signature: Buffer[] = [];
  const roots: Buffer[] = [];
  for (let i = 0; i < params.k; i += 1) {
    const base = i * treeSize;
    const secrets: Buffer[] = [];
    hasher.setType(FORS_PRF);
    hasher.setKeyPair(keyPair);
    for (let j = 0; j < treeSize; j += 1) {
      hasher.setHashOrIndex(base + j);
      secrets.push(hasher.one(skSeed));
    }
    const leaves: Buffer[] = [];
    hasher.setType(FORS_TREE);
    hasher.setKeyPair(keyPair);
    for (let j = 0; j < treeSize; j += 1) {
      hasher.setHashOrIndex(base + j);
      leaves.push(hasher.one(secrets[j]!));
    }
    const tree = merkle(hasher, leaves, indices[i]!, base);
    signature.push(secrets[indices[i]!]!, ...tree.path);
    roots.push(tree.root);
  }
  hasher.setType(FORS_ROOTS);
  hasher.setKeyPair(keyPair);
  return { publicKey: hasher.many(roots), signature };
}

export interface SlhDsaKeyPair {
  /** PK.seed ‖ PK.root, 32 bytes. */
  readonly publicKey: Buffer;
  /** SK.seed ‖ SK.prf ‖ PK.seed ‖ PK.root, 64 bytes. */
  readonly secretKey: Buffer;
}

/**
 * slh_keygen (Algorithm 21). `seed` (3n = 48 bytes: SK.seed ‖ SK.prf ‖
 * PK.seed) is for tests; left out, it comes from the system's random source.
 */
export function slhDsaKeygen(params: SlhDsaParams, seed?: Uint8Array): SlhDsaKeyPair {
  const material = seed === undefined ? randomBytes(3 * N) : Buffer.from(seed);
  if (material.length !== 3 * N) throw new RangeError("an SLH-DSA seed is 48 bytes");
  const skSeed = material.subarray(0, N);
  const pkSeed = material.subarray(2 * N);
  const hasher = new Hasher(pkSeed, LEN * N);
  hasher.setLayer(params.d - 1);
  hasher.setTree(0n);
  const { root } = xmssTree(params, hasher, skSeed, null, -1);
  const publicKey = Buffer.concat([pkSeed, root]);
  return { publicKey, secretKey: Buffer.concat([material, root]) };
}

/** The public half of a 64-byte secret key (its last 32 bytes). */
export function slhDsaPublicKeyOf(secretKey: Uint8Array): Buffer {
  if (secretKey.length !== SLH_DSA_SECRET_KEY_BYTES) {
    throw new RangeError("an SLH-DSA secret key is 64 bytes");
  }
  return Buffer.from(secretKey.subarray(2 * N));
}

export interface SlhDsaSignInput {
  readonly secretKey: Uint8Array;
  readonly message: Uint8Array;
  readonly context: Uint8Array;
  /**
   * False: the deterministic variant (the same key and message give the same
   * bytes; what the tests compare with circl). True or absent: hedged, with
   * fresh randomness mixed in (§10.2.1, the default of the standard).
   */
  readonly randomized?: boolean;
}

/**
 * slh_sign (Algorithm 22) in steps: the generator yields between the FORS
 * part and each of the d XMSS layers, so a caller on an event loop can let
 * other work run (`slhDsaSign`), and one that doesn't care runs it through
 * (`slhDsaSignSync`).
 */
function* signSteps(params: SlhDsaParams, input: SlhDsaSignInput): Generator<void, Buffer, void> {
  const { secretKey, message, context } = input;
  if (secretKey.length !== SLH_DSA_SECRET_KEY_BYTES) {
    throw new RangeError("an SLH-DSA secret key is 64 bytes");
  }
  if (context.length > 255) throw new RangeError("an SLH-DSA context is at most 255 bytes");
  const sk = Buffer.from(secretKey);
  const skSeed = sk.subarray(0, N);
  const skPrf = sk.subarray(N, 2 * N);
  const pkSeed = sk.subarray(2 * N, 3 * N);
  const pkRoot = sk.subarray(3 * N);
  const prefixed = Buffer.concat([Buffer.from([0, context.length]), context, message]);

  // PRF_msg = Trunc_n(HMAC-SHA-256(SK.prf, opt_rand ‖ M')).
  const optRand = input.randomized === false ? pkSeed : randomBytes(N);
  const r = createHmac("sha256", skPrf).update(optRand).update(prefixed).digest().subarray(0, N);
  const digest = hashMessage(r, pkSeed, pkRoot, prefixed, messageDigestBytes(params).m);
  const split = splitDigest(params, digest);
  let { treeIndex, leafIndex } = split;

  const parts: Buffer[] = [r];
  const hasher = new Hasher(pkSeed, Math.max(params.k, LEN) * N);
  hasher.setLayer(0);
  hasher.setTree(treeIndex);
  const fors = forsSign(params, hasher, skSeed, split.md, leafIndex);
  parts.push(...fors.signature);
  yield;

  let node = fors.publicKey;
  for (let layer = 0; layer < params.d; layer += 1) {
    if (layer > 0) {
      leafIndex = Number(treeIndex & BigInt((1 << params.hPrime) - 1));
      treeIndex >>= BigInt(params.hPrime);
    }
    hasher.setLayer(layer);
    hasher.setTree(treeIndex);
    const tree = xmssTree(params, hasher, skSeed, node, leafIndex);
    parts.push(...tree.signature);
    node = tree.root;
    yield;
  }
  // A signature that does not lead to the key's own root is a bug here, never
  // something to send: the other side would refuse it anyway.
  if (!timingSafeEqual(node, pkRoot)) throw new Error("SLH-DSA signing went wrong");
  return Buffer.concat(parts);
}

export function slhDsaSignSync(params: SlhDsaParams, input: SlhDsaSignInput): Buffer {
  const steps = signSteps(params, input);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}

/**
 * The same signature without holding the event loop: between steps (a few
 * milliseconds each for the "f" sets) other callbacks get to run.
 */
export async function slhDsaSign(params: SlhDsaParams, input: SlhDsaSignInput): Promise<Buffer> {
  const steps = signSteps(params, input);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
