import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { SLH_DSA_SHA2_128F, slhDsaSign, slhDsaVerify } from "@t3tools/shared/slhDsa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  batchTree,
  createFrameBatchSigner,
  createPqBoxKey,
  FRAME_PQ_CONTEXT,
  FRAME_PQ_MAX_BATCH,
  FRAME_PQ_RESERVE_BYTES,
  pqBoxKeyFromStored,
  resolveFramePqMode,
  type FrameProof,
  type PqBoxKey,
} from "./framePq.ts";
import { loadOrCreateBoxKey, sealFrame, signFrame } from "./frameSigning.ts";

// Batches signed by the Go side (fishcode internal/connecthelper/frametest,
// cloudflare/circl) with a key made for the vectors: what the helper's own
// tests sign frames with. The same key and payloads must give the same bytes.
const vectors = JSON.parse(
  readFileSync(
    new URL("../../../../packages/shared/src/slhDsa128fVectors.json", import.meta.url),
    "utf8",
  ),
) as {
  readonly context: string;
  readonly privateKey: string;
  readonly publicKey: string;
  readonly batches: ReadonlyArray<{
    readonly payloads: readonly string[];
    readonly root: string;
    readonly sig: string;
    readonly paths: ReadonlyArray<readonly string[]>;
  }>;
};

/** The helper's check (`signed_pq.go`), written again here. */
function helperAccepts(publicKey: string, payload: string, proof: FrameProof): boolean {
  let hash = createHash("sha256")
    .update(Buffer.from([0]))
    .update(payload, "utf8")
    .digest();
  let index = proof.i;
  if (proof.path.length > 12) return false;
  for (const step of proof.path) {
    const sibling = Buffer.from(step, "base64");
    if (sibling.length !== 32) return false;
    const pair = (index & 1) === 1 ? [sibling, hash] : [hash, sibling];
    hash = createHash("sha256")
      .update(Buffer.from([1]))
      .update(pair[0]!)
      .update(pair[1]!)
      .digest();
    index >>>= 1;
  }
  if (index !== 0) return false;
  return slhDsaVerify(SLH_DSA_SHA2_128F, {
    publicKey: Buffer.from(publicKey, "base64"),
    message: hash,
    signature: Buffer.from(proof.sig, "base64"),
    context: Buffer.from(FRAME_PQ_CONTEXT, "utf8"),
  });
}

describe("the batch tree", () => {
  it("is the tree the Go side builds: the same root and paths", () => {
    expect(vectors.context).toBe(FRAME_PQ_CONTEXT);
    for (const batch of vectors.batches) {
      const tree = batchTree(batch.payloads);
      expect(tree.root.toString("hex")).toBe(batch.root);
      expect(tree.paths).toEqual(batch.paths);
    }
  });

  it("a batch of one has no path; sizes round up to a power of two", () => {
    expect(batchTree(["a"]).paths).toEqual([[]]);
    expect(batchTree(["a", "b", "c"]).paths.map((steps) => steps.length)).toEqual([2, 2, 2]);
    expect(batchTree(Array.from({ length: 9 }, (_, i) => `p${i}`)).paths[8]).toHaveLength(4);
    expect(() => batchTree([])).toThrow(RangeError);
    expect(() => batchTree(Array.from({ length: FRAME_PQ_MAX_BATCH + 1 }, () => "x"))).toThrow(
      RangeError,
    );
  });

  it("a different frame, order or neighbour gives a different root", () => {
    const root = (payloads: string[]) => batchTree(payloads).root.toString("hex");
    expect(root(["a", "b"])).not.toBe(root(["b", "a"]));
    expect(root(["a", "b"])).not.toBe(root(["a", "c"]));
    expect(root(["a"])).not.toBe(root(["a", "a"]));
  });
});

describe("the batch signer", () => {
  const vectorKey = pqBoxKeyFromStored(vectors.privateKey)!;

  it("gives the bytes the Go side gives for the same key and frames", async () => {
    expect(vectorKey.publicKey).toBe(vectors.publicKey);
    for (const batch of vectors.batches) {
      const signer = createFrameBatchSigner({
        key: vectorKey,
        sign: (root) =>
          slhDsaSign(SLH_DSA_SHA2_128F, {
            secretKey: vectorKey.secretKey,
            message: root,
            context: Buffer.from(FRAME_PQ_CONTEXT, "utf8"),
            randomized: false,
          }),
      });
      const proofs = await Promise.all(batch.payloads.map((payload) => signer.seal(payload)));
      proofs.forEach((proof, i) => {
        expect(proof).toEqual({ sig: batch.sig, i, path: batch.paths[i] });
      });
    }
  });

  it("frames asked for together share one signature; later ones wait for the next", async () => {
    const roots: string[] = [];
    let release: (() => void) | null = null;
    const signer = createFrameBatchSigner({
      key: vectorKey,
      sign: async (root) => {
        roots.push(root.toString("hex"));
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return Buffer.from(`sig-${roots.length}`);
      },
    });
    const order: string[] = [];
    const ask = (payload: string) =>
      signer.seal(payload).then((proof) => {
        order.push(payload);
        return proof;
      });
    const first = [ask("a"), ask("b")];
    await new Promise((resolve) => setImmediate(resolve));
    expect(roots).toEqual([batchTree(["a", "b"]).root.toString("hex")]);
    // These arrive while the first signature is being made.
    const second = [ask("c"), ask("d"), ask("e")];
    release!();
    const firstProofs = await Promise.all(first);
    await new Promise((resolve) => setImmediate(resolve));
    expect(roots).toHaveLength(2);
    expect(roots[1]).toBe(batchTree(["c", "d", "e"]).root.toString("hex"));
    release!();
    const secondProofs = await Promise.all(second);
    expect(order).toEqual(["a", "b", "c", "d", "e"]);
    const sig1 = Buffer.from("sig-1").toString("base64");
    expect(firstProofs.map((proof) => [proof.sig, proof.i])).toEqual([
      [sig1, 0],
      [sig1, 1],
    ]);
    expect(secondProofs.map((proof) => proof.i)).toEqual([0, 1, 2]);
  });

  it("a failed signature rejects its frames and the next batch still works", async () => {
    let fail = true;
    const signer = createFrameBatchSigner({
      key: vectorKey,
      sign: async () => {
        if (fail) throw new Error("no signature");
        return Buffer.from("ok");
      },
    });
    await expect(signer.seal("a")).rejects.toThrow("no signature");
    fail = false;
    await expect(signer.seal("b")).resolves.toMatchObject({ i: 0 });
  });

  it("with a real key: every frame of a batch passes the helper's check, nothing else does", async () => {
    const key: PqBoxKey = createPqBoxKey();
    const signer = createFrameBatchSigner({ key });
    const payloads = ['{"op":"exec","cmd":"ls"}', '{"op":"stat","path":"/tmp"}', '{"op":"kill"}'];
    const proofs = await Promise.all(payloads.map((payload) => signer.seal(payload)));
    expect(new Set(proofs.map((proof) => proof.sig)).size).toBe(1);
    expect(Buffer.byteLength(JSON.stringify({ pq: proofs[0] }))).toBeLessThan(
      FRAME_PQ_RESERVE_BYTES,
    );
    payloads.forEach((payload, i) => {
      expect(helperAccepts(key.publicKey, payload, proofs[i]!)).toBe(true);
    });
    // Another command under a real proof, a neighbour's place, another key.
    expect(helperAccepts(key.publicKey, '{"op":"exec","cmd":"rm -rf ~"}', proofs[0]!)).toBe(false);
    expect(helperAccepts(key.publicKey, payloads[0]!, { ...proofs[0]!, i: 1 })).toBe(false);
    expect(helperAccepts(key.publicKey, payloads[0]!, proofs[1]!)).toBe(false);
    expect(helperAccepts(createPqBoxKey().publicKey, payloads[0]!, proofs[0]!)).toBe(false);
    // Alone, the frame gets a signature of its own.
    const alone = await signer.seal(payloads[0]!);
    expect(alone.path).toEqual([]);
    expect(alone.sig).not.toBe(proofs[0]!.sig);
    expect(helperAccepts(key.publicKey, payloads[0]!, alone)).toBe(true);
  });

  it("the largest path still fits the room kept for it in a frame", () => {
    const proof: FrameProof = {
      sig: Buffer.alloc(17088).toString("base64"),
      i: FRAME_PQ_MAX_BATCH - 1,
      path: Array.from({ length: 12 }, () => Buffer.alloc(32).toString("base64")),
    };
    expect(Buffer.byteLength(`,"pq":${JSON.stringify(proof)}`)).toBeLessThan(
      FRAME_PQ_RESERVE_BYTES,
    );
  });
});

describe("the mode and the stored key", () => {
  it("UNO_WORK_HELPER_PQ: on unless it says off or require", () => {
    expect(resolveFramePqMode(undefined)).toBe("on");
    expect(resolveFramePqMode("")).toBe("on");
    expect(resolveFramePqMode("yes")).toBe("on");
    expect(resolveFramePqMode(" OFF ")).toBe("off");
    expect(resolveFramePqMode("require")).toBe("require");
  });

  it("reads a key only from 64 bytes of base64", () => {
    const key = createPqBoxKey();
    const again = pqBoxKeyFromStored(key.secretKey.toString("base64"))!;
    expect(again.publicKey).toBe(key.publicKey);
    expect(Buffer.from(key.publicKey, "base64")).toHaveLength(32);
    expect(pqBoxKeyFromStored("short")).toBeNull();
    expect(pqBoxKeyFromStored(undefined)).toBeNull();
    expect(pqBoxKeyFromStored(Buffer.alloc(63).toString("base64"))).toBeNull();
  });
});

describe("this computer's key file with the second key", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "frame-pq-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = () => path.join(dir, "my-computer", "box-key.json");

  it("a new key has both halves and keeps them", async () => {
    const first = await loadOrCreateBoxKey(dir, "box:7");
    expect(first.pq).not.toBeNull();
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    const again = await loadOrCreateBoxKey(dir, "box:7");
    expect(again.kid).toBe(first.kid);
    expect(again.pq!.publicKey).toBe(first.pq!.publicKey);
    // An image clone: another owner, both keys new.
    const clone = await loadOrCreateBoxKey(dir, "box:8");
    expect(clone.kid).not.toBe(first.kid);
    expect(clone.pq!.publicKey).not.toBe(first.pq!.publicKey);
  });

  it("a key from before 03.12 keeps its ed25519 half and gets the second one once", async () => {
    const made = await loadOrCreateBoxKey(dir, "box:7");
    const stored = JSON.parse(readFileSync(file(), "utf8")) as Record<string, unknown>;
    // The file as an older Uno Work wrote it.
    writeFileSync(
      file(),
      JSON.stringify({ version: 1, owner: stored.owner, privateKey: stored.privateKey }),
    );
    const upgraded = await loadOrCreateBoxKey(dir, "box:7");
    expect(upgraded.kid).toBe(made.kid);
    expect(upgraded.pq).not.toBeNull();
    expect(upgraded.pq!.publicKey).not.toBe(made.pq!.publicKey);
    const after = JSON.parse(readFileSync(file(), "utf8")) as Record<string, unknown>;
    // Version 1 on purpose: a Uno Work from before still reads its key here.
    expect(after).toMatchObject({ version: 1, owner: "box:7", privateKey: stored.privateKey });
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    const again = await loadOrCreateBoxKey(dir, "box:7");
    expect(again.pq!.publicKey).toBe(upgraded.pq!.publicKey);
  });

  it("p names the second key only for a frame that will be sealed", async () => {
    const key = await loadOrCreateBoxKey(dir, "box:1");
    const plain = signFrame({ key, id: "1", computerId: "c1", frame: { op: "info" } });
    expect(JSON.parse(plain.p)).not.toHaveProperty("pqk");
    expect(plain.pq).toBeUndefined();

    const signed = signFrame({
      key,
      id: "2",
      computerId: "c1",
      frame: { op: "exec", cmd: "ls" },
      pq: { require: false },
    });
    const inner = JSON.parse(signed.p) as Record<string, unknown>;
    expect(inner.pqk).toBe(key.pq!.publicKey);
    expect(inner).not.toHaveProperty("pqRequire");

    const strict = signFrame({
      key,
      id: "3",
      computerId: "c1",
      frame: { op: "info" },
      pq: { require: true },
    });
    expect(JSON.parse(strict.p)).toMatchObject({ pqk: key.pq!.publicKey, pqRequire: true });

    const signer = createFrameBatchSigner({ key: key.pq! });
    const sealed = sealFrame(signed, await signer.seal(signed.p));
    expect(sealed).toMatchObject({ v: 2, id: "2", kid: key.kid, sig: signed.sig, p: signed.p });
    expect(helperAccepts(key.pq!.publicKey, sealed.p, sealed.pq!)).toBe(true);
  });
});

// A fixture for the helper's own tests (fishcode
// internal/connecthelper/testdata/work-frames.json): frames exactly as this
// daemon sends them, checked there by the real helper code.
//
//   FRAME_PQ_FIXTURE_OUT=/path/work-frames.json bun x vitest run src/myComputer/framePq.test.ts
describe("a fixture for the helper's tests", () => {
  it.skipIf(!process.env.FRAME_PQ_FIXTURE_OUT)(
    "writes frames as the daemon sends them",
    async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "frame-pq-fixture-"));
      try {
        const key = await loadOrCreateBoxKey(dir, "box:7");
        const signer = createFrameBatchSigner({ key: key.pq! });
        const now = 1_764_763_200_000;
        const make = (id: string, frame: Record<string, unknown>, require: boolean) =>
          signFrame({ key, id, computerId: "7", frame, now, pq: { require } });
        const together = [
          make("1", { op: "exec", cmd: "echo привет" }, false),
          make("2", { op: "stat", path: "/tmp" }, false),
        ];
        const sealedTogether = await Promise.all(
          together.map(async (envelope) => sealFrame(envelope, await signer.seal(envelope.p))),
        );
        const strict = make("3", { op: "info" }, true);
        const sealedStrict = sealFrame(strict, await signer.seal(strict.p));
        writeFileSync(
          process.env.FRAME_PQ_FIXTURE_OUT!,
          `${JSON.stringify(
            {
              note: "Frames made by Uno Work's daemon code (apps/server/src/myComputer/framePq.test.ts) with a key made for this file.",
              computerId: 7,
              ts: now,
              key: { kid: key.kid, publicKey: key.publicKey, pqPublicKey: key.pq!.publicKey },
              frames: [...sealedTogether, sealedStrict],
            },
            null,
            1,
          )}\n`,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
