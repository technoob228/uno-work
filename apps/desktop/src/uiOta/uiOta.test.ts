import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  checkCachedUiVersion,
  chooseUiRoot,
  installUiVersion,
  markUiVersionBad,
  pruneUiCache,
  readUiOtaState,
  recordActiveUiVersion,
  writeUiOtaState,
} from "./cache.ts";
import {
  acceptNewUiManifest,
  compareDottedVersions,
  isSafeManifestPath,
  parseUiManifest,
  sha256Hex,
  UI_MANIFEST_CONTEXT,
  type UiKeySet,
  type UiPublicKeys,
  type UiSignatures,
  verifyUiManifestSignatures,
} from "./manifest.ts";
import vector from "./fixtures/uiOtaVector.json" with { type: "json" };

const enc = new TextEncoder();

interface TestSigner {
  readonly pub: UiKeySet;
  sign(manifest: Uint8Array): UiSignatures;
}

function makeSigner(): TestSigner {
  const sl = slh_dsa_sha2_128s.keygen();
  const ed = Crypto.generateKeyPairSync("ed25519");
  const edRaw = Buffer.from(ed.publicKey.export({ format: "jwk" }).x as string, "base64url");
  return {
    pub: {
      slhdsa: Buffer.from(sl.publicKey).toString("base64"),
      ed25519: edRaw.toString("base64"),
    },
    sign(manifest) {
      const slSig = slh_dsa_sha2_128s.sign(manifest, sl.secretKey, {
        context: enc.encode(UI_MANIFEST_CONTEXT),
      });
      const msg = Buffer.concat([Buffer.from(`${UI_MANIFEST_CONTEXT}\n`), Buffer.from(manifest)]);
      return {
        slhdsa: Buffer.from(slSig).toString("base64"),
        ed25519: Crypto.sign(null, msg, ed.privateKey).toString("base64"),
      };
    },
  };
}

const ENV = { shellVersion: "0.0.217", serverVersion: "0.0.217" };
const NOW = new Date("2026-12-21T12:00:00Z");

function manifestFor(
  files: Record<string, string>,
  over: Partial<Record<string, unknown>> = {},
): Uint8Array {
  const m = {
    format: "uno-ui-manifest/1",
    app: "work2",
    version: "2026.12.21.1",
    serial: 20261221120000,
    min_serial: 20261221000000,
    not_after: "2027-03-21T00:00:00Z",
    built_from: "test",
    requires: { shell_min: "0.0.217", server_min: "0.0.217" },
    entry: "index.html",
    files: Object.entries(files).map(([path, body]) => ({
      path,
      sha256: sha256Hex(enc.encode(body)),
      size: enc.encode(body).length,
    })),
    ...over,
  };
  return enc.encode(`${JSON.stringify(m, null, 2)}\n`);
}

let primary: TestSigner;
let reserve: TestSigner;
let stranger: TestSigner;
let keys: UiPublicKeys;

beforeAll(() => {
  primary = makeSigner();
  reserve = makeSigner();
  stranger = makeSigner();
  keys = { primary: primary.pub, reserve: reserve.pub };
}, 60_000);

const tmpDirs: string[] = [];
function tmp(): string {
  const d = FS.mkdtempSync(Path.join(OS.tmpdir(), "ui-ota-"));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of tmpDirs.splice(0)) FS.rmSync(d, { recursive: true, force: true });
});

describe("signatures", () => {
  it("accepts the vector signed by the server's Go code (fishcode uno-ui-sign)", () => {
    const manifest = new Uint8Array(Buffer.from(vector.manifest_b64, "base64"));
    expect(() => verifyUiManifestSignatures(vector.pubkeys, manifest, vector.sigs)).not.toThrow();
    expect(parseUiManifest(manifest).version).toBe("test.vector.1");
    const tampered = new Uint8Array(manifest);
    tampered[10] = (tampered[10] ?? 0) ^ 1;
    expect(() => verifyUiManifestSignatures(vector.pubkeys, tampered, vector.sigs)).toThrow(
      /not signed/,
    );
  });

  it("needs both signatures from one key set", () => {
    const m = manifestFor({ "index.html": "<html>" });
    const a = primary.sign(m);
    const b = reserve.sign(m);
    expect(() => verifyUiManifestSignatures(keys, m, a)).not.toThrow();
    expect(() => verifyUiManifestSignatures(keys, m, b)).not.toThrow();
    const bad: Array<[string, UiSignatures]> = [
      ["mixed sets", { slhdsa: a.slhdsa, ed25519: b.ed25519 }],
      ["only SLH-DSA", { slhdsa: a.slhdsa, ed25519: "" }],
      ["only Ed25519", { slhdsa: "", ed25519: a.ed25519 }],
      ["swapped", { slhdsa: a.ed25519, ed25519: a.slhdsa }],
      ["stranger", stranger.sign(m)],
      ["garbage", { slhdsa: "!!!", ed25519: "%%%" }],
    ];
    for (const [name, sigs] of bad) {
      expect(() => verifyUiManifestSignatures(keys, m, sigs), name).toThrow();
    }
    const changed = new Uint8Array([...m, 10]);
    expect(() => verifyUiManifestSignatures(keys, changed, a)).toThrow();
  });

  it("reports a damaged built-in key as a key problem", () => {
    const m = manifestFor({ "index.html": "<html>" });
    expect(() =>
      verifyUiManifestSignatures(
        { primary: { slhdsa: "AAAA", ed25519: "AAAA" }, reserve: { slhdsa: "", ed25519: "" } },
        m,
        primary.sign(m),
      ),
    ).toThrow(/damaged/);
  });
});

describe("manifest", () => {
  it("rejects unsafe paths, duplicates, bad hashes and a missing entry", () => {
    expect(isSafeManifestPath("assets2/a-1.js")).toBe(true);
    for (const p of ["", "/etc/passwd", "a/../b", "./a", "a//b", "a/", ".env", "a\\b", "a\0b"]) {
      expect(isSafeManifestPath(p), p).toBe(false);
    }
    const ok = JSON.parse(new TextDecoder().decode(manifestFor({ "index.html": "x" })));
    const variants: Array<[string, unknown]> = [
      ["traversal", { ...ok, files: [{ ...ok.files[0], path: "../x" }] }],
      ["duplicate", { ...ok, files: [ok.files[0], ok.files[0]] }],
      ["short hash", { ...ok, files: [{ ...ok.files[0], sha256: "abc" }] }],
      ["entry missing", { ...ok, entry: "other.html" }],
      ["floor above serial", { ...ok, min_serial: ok.serial + 1 }],
      ["other format", { ...ok, format: "uno-ui-manifest/2" }],
    ];
    for (const [name, m] of variants) {
      expect(() => parseUiManifest(enc.encode(JSON.stringify(m))), name).toThrow();
    }
  });

  it("refuses new manifests below the floor, expired or incompatible", () => {
    const m = manifestFor({ "index.html": "x" });
    const sigs = primary.sign(m);
    const base = { keys, manifestBytes: m, sigs, floorSerial: 0, env: ENV, now: NOW };
    expect(acceptNewUiManifest(base).serial).toBe(20261221120000);
    expect(() => acceptNewUiManifest({ ...base, floorSerial: 20261222000000 })).toThrow(/floor/);
    expect(() => acceptNewUiManifest({ ...base, now: new Date("2027-04-01T00:00:00Z") })).toThrow(
      /expired/,
    );
    expect(() =>
      acceptNewUiManifest({ ...base, env: { ...ENV, shellVersion: "0.0.216" } }),
    ).toThrow(/shell/);
    expect(compareDottedVersions("0.0.217", "0.0.99")).toBe(1);
  });
});

describe("cache", () => {
  const files = { "index.html": "<html>v2</html>", "assets2/main.js": "console.log(2)" };

  function blobServer(content: Record<string, string>) {
    const byHash = new Map(Object.values(content).map((b) => [sha256Hex(enc.encode(b)), b]));
    const calls: string[] = [];
    return {
      calls,
      fetchBlob: async (sha: string) => {
        calls.push(sha);
        const body = byHash.get(sha);
        if (body === undefined) throw new Error("404");
        return enc.encode(body);
      },
    };
  }

  function builtin(serial: number): string {
    const d = tmp();
    FS.writeFileSync(Path.join(d, "index.html"), "<html>builtin</html>");
    FS.writeFileSync(Path.join(d, "manifest.json"), JSON.stringify({ serial }));
    return d;
  }

  async function install(root: string, m = manifestFor(files), content = files) {
    return installUiVersion({
      root,
      keys,
      manifestBytes: m,
      sigs: primary.sign(m),
      env: ENV,
      now: NOW,
      fetchBlob: blobServer(content).fetchBlob,
    });
  }

  it("installs, then chooses the verified cached version over an older built-in", async () => {
    const root = tmp();
    await install(root);
    expect(readUiOtaState(root).floorSerial).toBe(20261221000000);
    const choice = chooseUiRoot({
      root,
      builtinDir: builtin(20261201000000),
      keys,
      env: ENV,
      safeMode: false,
    });
    expect(choice.source).toBe("cache");
    expect(FS.readFileSync(Path.join(choice.dir, "index.html"), "utf8")).toBe("<html>v2</html>");
  });

  it("falls back to built-in when a cached file is tampered with", async () => {
    const root = tmp();
    const m = await install(root);
    const dir = Path.join(root, "versions", String(m.serial));
    FS.writeFileSync(Path.join(dir, "assets2/main.js"), "steal()");
    const choice = chooseUiRoot({ root, builtinDir: builtin(0), keys, env: ENV, safeMode: false });
    expect(choice.source).toBe("builtin");
    expect(choice.skipped.join()).toMatch(/does not match/);
  });

  it("falls back when the cached manifest or its signature is replaced", async () => {
    const root = tmp();
    const m = await install(root);
    const dir = Path.join(root, "versions", String(m.serial));
    // Another manifest listing a planted file, even with a stranger's signature.
    const planted = { ...files, "assets2/main.js": "steal()" };
    const other = manifestFor(planted);
    FS.writeFileSync(Path.join(dir, "assets2/main.js"), "steal()");
    FS.writeFileSync(Path.join(dir, "manifest.json"), other);
    FS.writeFileSync(Path.join(dir, "signatures.json"), JSON.stringify(stranger.sign(other)));
    const choice = chooseUiRoot({ root, builtinDir: builtin(0), keys, env: ENV, safeMode: false });
    expect(choice.source).toBe("builtin");
    expect(choice.skipped.join()).toMatch(/not the one verified/);
    const full = checkCachedUiVersion({
      root,
      serial: m.serial,
      keys,
      state: readUiOtaState(root),
      env: ENV,
    });
    expect(full.ok).toBe(false);
  });

  it("safe mode, a newer built-in, bad marks and the floor all win over the cache", async () => {
    const root = tmp();
    const m = await install(root);
    const args = { root, keys, env: ENV };
    expect(chooseUiRoot({ ...args, builtinDir: builtin(0), safeMode: true }).source).toBe(
      "builtin",
    );
    expect(
      chooseUiRoot({ ...args, builtinDir: builtin(m.serial + 1), safeMode: false }).source,
    ).toBe("builtin");
    writeUiOtaState(root, markUiVersionBad(readUiOtaState(root), m.serial));
    expect(chooseUiRoot({ ...args, builtinDir: builtin(0), safeMode: false }).source).toBe(
      "builtin",
    );
    writeUiOtaState(root, { floorSerial: m.serial + 1, bad: [] });
    expect(chooseUiRoot({ ...args, builtinDir: builtin(0), safeMode: false }).source).toBe(
      "builtin",
    );
  });

  it("does not download anything when the manifest is not trusted", async () => {
    const root = tmp();
    const m = manifestFor(files);
    const server = blobServer(files);
    await expect(
      installUiVersion({
        root,
        keys,
        manifestBytes: m,
        sigs: stranger.sign(m),
        env: ENV,
        now: NOW,
        fetchBlob: server.fetchBlob,
      }),
    ).rejects.toThrow(/not signed/);
    expect(server.calls).toHaveLength(0);
    expect(FS.existsSync(Path.join(root, "versions"))).toBe(false);
  });

  it("rejects a blob with the wrong content and leaves no partial version", async () => {
    const root = tmp();
    const m = manifestFor(files);
    await expect(
      installUiVersion({
        root,
        keys,
        manifestBytes: m,
        sigs: primary.sign(m),
        env: ENV,
        now: NOW,
        fetchBlob: async (_sha, size) => new Uint8Array(size),
      }),
    ).rejects.toThrow(/wrong content/);
    expect(FS.existsSync(Path.join(root, "versions"))).toBe(false);
    expect(FS.readdirSync(root).filter((n) => n.startsWith("staging-"))).toHaveLength(0);
  });

  it("reuses identical files from a cached version instead of downloading", async () => {
    const root = tmp();
    await install(root);
    const next = { ...files, "index.html": "<html>v3</html>" };
    const m3 = manifestFor(next, { serial: 20261222000000, version: "2026.12.22.1" });
    const server = blobServer(next);
    await installUiVersion({
      root,
      keys,
      manifestBytes: m3,
      sigs: primary.sign(m3),
      env: ENV,
      now: NOW,
      fetchBlob: server.fetchBlob,
    });
    expect(server.calls).toEqual([sha256Hex(enc.encode("<html>v3</html>"))]);
    const check = checkCachedUiVersion({
      root,
      serial: 20261222000000,
      keys,
      state: readUiOtaState(root),
      env: ENV,
    });
    expect(check.ok).toBe(true);
  });

  it("prunes old versions but keeps active and previous", async () => {
    const root = tmp();
    for (const [i, serial] of [20261221000001, 20261221000002, 20261221000003].entries()) {
      const m = manifestFor({ "index.html": `v${i}` }, { serial, min_serial: 0 });
      await installUiVersion({
        root,
        keys,
        manifestBytes: m,
        sigs: primary.sign(m),
        env: ENV,
        now: NOW,
        fetchBlob: blobServer({ "index.html": `v${i}` }).fetchBlob,
      });
    }
    recordActiveUiVersion(root, 20261221000001);
    recordActiveUiVersion(root, 20261221000002);
    pruneUiCache(root, 1);
    expect(FS.readdirSync(Path.join(root, "versions")).toSorted()).toEqual([
      "20261221000001",
      "20261221000002",
      "20261221000003",
    ]);
    recordActiveUiVersion(root, 20261221000003);
    pruneUiCache(root, 1);
    expect(FS.readdirSync(Path.join(root, "versions")).toSorted()).toEqual([
      "20261221000002",
      "20261221000003",
    ]);
  });
});
