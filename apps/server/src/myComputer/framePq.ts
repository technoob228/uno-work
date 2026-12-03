/**
 * The second signature on frames to the helper: SLH-DSA-SHA2-128f (FIPS 205).
 *
 * Why: since 03.12.2026 Uno assumes every asymmetric scheme except hash-based
 * signatures is broken. This computer's ed25519 public key sits in the
 * console's database and travels in pairing answers, so its private half is
 * taken as known: whoever breaks into the console, or stands between a laptop
 * and the console, could sign any request and the helper would run it on the
 * person's computer. SLH-DSA holds as long as SHA-256 does. The helper checks
 * both signatures (fishcode `internal/connecthelper/signed_pq.go`).
 *
 * There is no secret the helper and this computer share (the helper's token
 * is known to the console, not to us), so an HMAC would not do: either the
 * console could forge requests again, or the secret would have to travel
 * under TLS.
 *
 * One SLH-DSA signature in JavaScript takes about 0.1 s, too slow for a
 * signature per frame while a file is copied. So a batch of frames is signed
 * at once: the signature is over the root of a hash tree of the frames
 * waiting at that moment (leaf sha256(0x00 ‖ p), node sha256(0x01 ‖ left ‖
 * right), empty places sha256(0x02)). Each frame carries the signature, its
 * index and its path to the root, so the helper checks it on its own:
 *
 *   { v: 2, id, kid, sig, p, pq: { sig, i, path } }
 *
 * and inside `p` — `pqk`, this computer's SLH-DSA public key (a helper paired
 * before 03.12 learns it from the first such frame), and `pqRequire` when the
 * helper should from now on refuse frames without the second signature.
 *
 * @module myComputer/framePq
 */
import { createHash } from "node:crypto";

import {
  SLH_DSA_PUBLIC_KEY_BYTES,
  SLH_DSA_SECRET_KEY_BYTES,
  SLH_DSA_SHA2_128F,
  slhDsaKeygen,
  slhDsaPublicKeyOf,
  slhDsaSign,
} from "@t3tools/shared/slhDsa";

export const FRAME_PQ_ALGORITHM = SLH_DSA_SHA2_128F.name;
/** FIPS 205 context: this signature is good for frame batches and nothing else. */
export const FRAME_PQ_CONTEXT = "uno-connect frame batch v1";
/** The helper takes paths of up to 12 steps: 4096 frames in a batch. */
export const FRAME_PQ_MAX_BATCH = 4096;
/**
 * What `pq` adds to a frame at most: the signature in base64 (22 784), a
 * path of 12 hashes and the JSON around them. Kept free below the frame limit.
 */
export const FRAME_PQ_RESERVE_BYTES = 24 * 1024;

/**
 * What to do with the second signature (`UNO_WORK_HELPER_PQ`):
 * `on` — sign for helpers that check it (the default); `require` — also tell
 * them to refuse anything without it from now on (one way: a helper stays
 * strict until it is connected again); `off` — don't sign (the way back if
 * signing misbehaves; helpers already told to require it will refuse us).
 */
export type FramePqMode = "off" | "on" | "require";

export function resolveFramePqMode(value: string | undefined): FramePqMode {
  const text = (value ?? "").trim().toLowerCase();
  return text === "off" || text === "require" ? text : "on";
}

export interface PqBoxKey {
  /** base64 (standard) of the 32-byte public key: `pqk`, and what the console keeps. */
  readonly publicKey: string;
  /** 64 bytes (FIPS 205: SK.seed ‖ SK.prf ‖ PK.seed ‖ PK.root). Never leaves this computer. */
  readonly secretKey: Buffer;
}

export function createPqBoxKey(): PqBoxKey {
  const pair = slhDsaKeygen(SLH_DSA_SHA2_128F);
  return { publicKey: pair.publicKey.toString("base64"), secretKey: pair.secretKey };
}

/** The key from its stored form (base64 of 64 bytes), or null when it isn't one. */
export function pqBoxKeyFromStored(stored: unknown): PqBoxKey | null {
  if (typeof stored !== "string") return null;
  const secretKey = Buffer.from(stored, "base64");
  if (secretKey.length !== SLH_DSA_SECRET_KEY_BYTES) return null;
  const publicKey = slhDsaPublicKeyOf(secretKey);
  if (publicKey.length !== SLH_DSA_PUBLIC_KEY_BYTES) return null;
  return { publicKey: publicKey.toString("base64"), secretKey };
}

export interface FrameProof {
  /** base64 of the SLH-DSA signature over the batch root. */
  readonly sig: string;
  /** This frame's place in the batch. */
  readonly i: number;
  /** base64 hashes of the siblings on the way to the root, lowest first. */
  readonly path: readonly string[];
}

const EMPTY_LEAF = createHash("sha256")
  .update(Buffer.from([2]))
  .digest();

function leafOf(payload: string): Buffer {
  return createHash("sha256")
    .update(Buffer.from([0]))
    .update(payload, "utf8")
    .digest();
}

function nodeOf(left: Buffer, right: Buffer): Buffer {
  return createHash("sha256")
    .update(Buffer.from([1]))
    .update(left)
    .update(right)
    .digest();
}

/** The root of a batch and every frame's path. `payloads` are the `p` strings. */
export function batchTree(payloads: readonly string[]): {
  readonly root: Buffer;
  readonly paths: ReadonlyArray<readonly string[]>;
} {
  if (payloads.length === 0 || payloads.length > FRAME_PQ_MAX_BATCH) {
    throw new RangeError(`a batch is 1 to ${FRAME_PQ_MAX_BATCH} frames`);
  }
  let size = 1;
  while (size < payloads.length) size *= 2;
  let level: Buffer[] = [];
  for (let i = 0; i < size; i += 1) {
    level.push(i < payloads.length ? leafOf(payloads[i]!) : EMPTY_LEAF);
  }
  const paths: string[][] = payloads.map(() => []);
  for (let shift = 0; level.length > 1; shift += 1) {
    for (let i = 0; i < payloads.length; i += 1) {
      paths[i]!.push(level[(i >>> shift) ^ 1]!.toString("base64"));
    }
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(nodeOf(level[i]!, level[i + 1]!));
    level = next;
  }
  return { root: level[0]!, paths };
}

export type BatchSign = (root: Buffer) => Promise<Buffer>;

export interface FrameBatchSigner {
  /** The proof for one frame's `p`. Frames asked for together share a signature. */
  readonly seal: (payload: string) => Promise<FrameProof>;
}

/**
 * Signs frames in batches: the first frame starts a signature at once, the
 * ones that arrive while it is being made wait and go into the next batch
 * together. Idle, a frame costs one signature; under load (a file in chunks,
 * several commands) the cost is shared. Proofs resolve in the order asked.
 */
export function createFrameBatchSigner(input: {
  readonly key: PqBoxKey;
  /** Tests: the signature of a root. Default: SLH-DSA with `key`, off the event loop's back. */
  readonly sign?: BatchSign;
}): FrameBatchSigner {
  const sign: BatchSign =
    input.sign ??
    ((root) =>
      slhDsaSign(SLH_DSA_SHA2_128F, {
        secretKey: input.key.secretKey,
        message: root,
        context: Buffer.from(FRAME_PQ_CONTEXT, "utf8"),
      }));

  interface Waiting {
    readonly payload: string;
    readonly resolve: (proof: FrameProof) => void;
    readonly reject: (cause: unknown) => void;
  }
  let waiting: Waiting[] = [];
  let busy = false;

  const run = async (): Promise<void> => {
    busy = true;
    try {
      // Frames started in the same turn of the event loop share the first batch.
      await Promise.resolve();
      while (waiting.length > 0) {
        const batch = waiting.slice(0, FRAME_PQ_MAX_BATCH);
        waiting = waiting.slice(batch.length);
        try {
          const tree = batchTree(batch.map((entry) => entry.payload));
          const sig = (await sign(tree.root)).toString("base64");
          batch.forEach((entry, i) => entry.resolve({ sig, i, path: tree.paths[i]! }));
        } catch (cause) {
          for (const entry of batch) entry.reject(cause);
        }
      }
    } finally {
      busy = false;
    }
  };

  return {
    seal: (payload) =>
      new Promise<FrameProof>((resolve, reject) => {
        waiting.push({ payload, resolve, reject });
        if (!busy) void run();
      }),
  };
}
