import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  RELEASE_PUBLIC_KEYS,
  checkDownloadedFile,
  checkNotRollback,
  checkOfferedUpdate,
  compareVersions,
  isUpdateAllowed,
  raisedFloor,
  parseReleaseManifest,
  resolveReleaseSignatureMode,
  serializeReleaseManifest,
  verifyReleaseManifest,
  type ReleaseManifest,
} from "./manifest.ts";

// A manifest signed by the release tool (uno-release-sign, Go/circl) with a
// throwaway key — the same path a real release takes.
const fixture = JSON.parse(
  readFileSync(new URL("./manifestFixture.json", import.meta.url), "utf8"),
) as {
  publicKey: string;
  manifest: string;
  signature: string;
  otherContextSignature: string;
};
const manifestBytes = Buffer.from(fixture.manifest, "utf8");
const keys = [fixture.publicKey];
const otherKey = Buffer.alloc(32, 7).toString("base64");

function signed(): ReleaseManifest {
  const result = verifyReleaseManifest({
    manifest: manifestBytes,
    signature: fixture.signature,
    publicKeys: keys,
  });
  if (!result.ok) throw new Error(result.detail);
  return result.value;
}

function reason(result: { ok: boolean; reason?: string }): string {
  return result.ok ? "ok" : (result.reason ?? "");
}

describe("verifyReleaseManifest", () => {
  it("accepts a manifest signed by the release tool", () => {
    const manifest = signed();
    expect(manifest.version).toBe("0.0.201");
    expect(manifest.files.map((file) => file.name)).toContain("Uno-Work-0.0.201-arm64.zip");
  });

  it("writes the manifest exactly as it was signed", () => {
    const manifest = signed();
    expect(serializeReleaseManifest(manifest.version, manifest.files.toReversed())).toBe(
      fixture.manifest,
    );
  });

  it("accepts a signature by any built-in key (while a key is being replaced)", () => {
    expect(
      verifyReleaseManifest({
        manifest: manifestBytes,
        signature: fixture.signature,
        publicKeys: [otherKey, fixture.publicKey],
      }).ok,
    ).toBe(true);
  });

  it("refuses everything that is not our signature of these bytes", () => {
    const check = (
      manifest: Uint8Array | null,
      signature: string | null,
      publicKeys: readonly string[] = keys,
    ) => reason(verifyReleaseManifest({ manifest, signature, publicKeys }));

    expect(check(manifestBytes, fixture.signature, [])).toBe("no-key");
    expect(check(null, fixture.signature)).toBe("unsigned");
    expect(check(manifestBytes, null)).toBe("unsigned");
    expect(check(manifestBytes, fixture.signature, [otherKey])).toBe("bad-signature");
    // The same key, a signature made for another product.
    expect(check(manifestBytes, fixture.otherContextSignature)).toBe("bad-signature");
    expect(check(manifestBytes, "")).toBe("bad-signature");
    expect(check(manifestBytes, "not base64!")).toBe("bad-signature");
    expect(check(manifestBytes, fixture.signature.slice(0, -8))).toBe("bad-signature");
    // An Ed25519-sized signature in the file.
    expect(check(manifestBytes, Buffer.alloc(64).toString("base64"))).toBe("bad-signature");
    // One changed byte: another version, another hash, a trailing space.
    const tampered = Buffer.from(fixture.manifest.replace("0.0.201", "0.0.202"), "utf8");
    expect(check(tampered, fixture.signature)).toBe("bad-signature");
    expect(check(Buffer.concat([manifestBytes, Buffer.from(" ")]), fixture.signature)).toBe(
      "bad-signature",
    );
    // A damaged built-in key is not a reason to accept.
    expect(check(manifestBytes, fixture.signature, ["AAAA", "not base64!"])).toBe("bad-signature");
  });

  it("is empty-keyed in this build until the release key exists", () => {
    // Until the key ceremony: every check says "no-key" and report mode changes nothing.
    if (RELEASE_PUBLIC_KEYS.length === 0) {
      expect(
        reason(verifyReleaseManifest({ manifest: manifestBytes, signature: fixture.signature })),
      ).toBe("no-key");
    } else {
      for (const key of RELEASE_PUBLIC_KEYS) {
        expect(Buffer.from(key, "base64").length).toBe(32);
      }
    }
  });
});

describe("parseReleaseManifest", () => {
  const sha512 = signed().files[0]!.sha512;
  const parse = (value: unknown) =>
    reason(parseReleaseManifest(Buffer.from(JSON.stringify(value), "utf8")));
  const good = {
    format: "uno-work-release/1",
    version: "1.0.0",
    files: [{ name: "a.zip", sha512, size: 1 }],
  };

  it("accepts the documented shape", () => {
    expect(parse(good)).toBe("ok");
  });

  it("refuses anything else", () => {
    expect(reason(parseReleaseManifest(Buffer.from("not json")))).toBe("bad-manifest");
    expect(reason(parseReleaseManifest(Buffer.alloc(0)))).toBe("bad-manifest");
    expect(parse([])).toBe("bad-manifest");
    expect(parse({ ...good, format: "uno-work-release/2" })).toBe("bad-manifest");
    expect(parse({ ...good, version: "" })).toBe("bad-manifest");
    expect(parse({ ...good, files: [] })).toBe("bad-manifest");
    for (const file of [
      { name: "../a.zip", sha512, size: 1 },
      { name: "dir/a.zip", sha512, size: 1 },
      { name: "", sha512, size: 1 },
      { name: "a.zip", sha512: "abc", size: 1 },
      { name: "a.zip", sha512, size: 0 },
      { name: "a.zip", sha512, size: 1.5 },
      { name: "a.zip", sha512 },
    ]) {
      expect(parse({ ...good, files: [file] }), JSON.stringify(file)).toBe("bad-manifest");
    }
    // The same name twice: which hash would count?
    expect(parse({ ...good, files: [good.files[0], good.files[0]] })).toBe("bad-manifest");
  });
});

describe("checkOfferedUpdate and checkDownloadedFile", () => {
  const manifest = signed();
  const zip = manifest.files.find((file) => file.name.endsWith(".zip"))!;
  const dmg = manifest.files.find((file) => file.name.endsWith(".dmg"))!;

  it("accepts the update the manifest lists", () => {
    expect(
      checkOfferedUpdate(manifest, {
        version: "0.0.201",
        files: [
          { name: zip.name, sha512: zip.sha512 },
          { name: dmg.name, sha512: dmg.sha512 },
        ],
      }).ok,
    ).toBe(true);
    expect(checkDownloadedFile(manifest, zip).ok).toBe(true);
  });

  it("refuses another version, an unlisted file or another hash", () => {
    const offered = (version: string, name: string, sha512: string) =>
      reason(checkOfferedUpdate(manifest, { version, files: [{ name, sha512 }] }));
    // A replayed manifest of an older (or simply another) release.
    expect(offered("0.0.202", zip.name, zip.sha512)).toBe("mismatch");
    expect(offered("0.0.201", "Uno-Work-0.0.201-evil.zip", zip.sha512)).toBe("mismatch");
    expect(offered("0.0.201", zip.name, dmg.sha512)).toBe("mismatch");
    expect(reason(checkOfferedUpdate(manifest, { version: "0.0.201", files: [] }))).toBe(
      "mismatch",
    );
    // One good file does not cover a bad one next to it.
    expect(
      reason(
        checkOfferedUpdate(manifest, {
          version: "0.0.201",
          files: [
            { name: zip.name, sha512: zip.sha512 },
            { name: dmg.name, sha512: zip.sha512 },
          ],
        }),
      ),
    ).toBe("mismatch");

    expect(reason(checkDownloadedFile(manifest, { ...zip, sha512: dmg.sha512 }))).toBe("mismatch");
    expect(reason(checkDownloadedFile(manifest, { ...zip, size: zip.size + 1 }))).toBe("mismatch");
    expect(reason(checkDownloadedFile(manifest, { ...zip, name: "other.zip" }))).toBe("mismatch");
  });
});

describe("modes", () => {
  it("defaults to report and lets the environment only tighten an enforcing build", () => {
    expect(resolveReleaseSignatureMode(undefined)).toBe("report");
    expect(resolveReleaseSignatureMode("enforce")).toBe("enforce");
    expect(resolveReleaseSignatureMode(" OFF ")).toBe("off");
    expect(resolveReleaseSignatureMode("nonsense")).toBe("report");
    expect(resolveReleaseSignatureMode("off", "enforce")).toBe("enforce");
    expect(resolveReleaseSignatureMode("report", "enforce")).toBe("enforce");
    expect(resolveReleaseSignatureMode(undefined, "enforce")).toBe("enforce");
  });

  it("stops an update only in enforce mode", () => {
    const bad = { ok: false, reason: "bad-signature", detail: "" } as const;
    const good = { ok: true, value: true } as const;
    for (const mode of ["report", "off"] as const) {
      expect(isUpdateAllowed(mode, bad)).toBe(true);
      expect(isUpdateAllowed(mode, null)).toBe(true);
    }
    expect(isUpdateAllowed("enforce", good)).toBe(true);
    expect(isUpdateAllowed("enforce", bad)).toBe(false);
    // Not checked yet is not "checked and fine".
    expect(isUpdateAllowed("enforce", null)).toBe(false);
  });
});

// The same files, signed with `minVersion: 0.0.199` (another throwaway key).
const withdrawing = JSON.parse(
  readFileSync(new URL("./manifestWithdrawFixture.json", import.meta.url), "utf8"),
) as { publicKey: string; manifest: string; signature: string };

describe("compareVersions", () => {
  it("orders versions the semver way", () => {
    const ordered = [
      "0.0.199",
      "0.0.200-nightly.20261201.1",
      "0.0.200-nightly.20261201.2",
      "0.0.200-nightly.20261203.1",
      "0.0.200-rc",
      "0.0.200-rc.1",
      "0.0.200",
      "0.0.201",
      "0.1.0",
      "0.10.0",
      "1.0.0",
    ];
    for (let i = 0; i < ordered.length; i += 1) {
      for (let j = 0; j < ordered.length; j += 1) {
        expect(compareVersions(ordered[i]!, ordered[j]!)).toBe(Math.sign(i - j));
      }
    }
    // Numbers are numbers, not text; a leading v and build metadata don't count.
    expect(compareVersions("0.0.9", "0.0.10")).toBe(-1);
    expect(compareVersions("v0.0.200", "0.0.200+build.5")).toBe(0);
    expect(compareVersions("1.0.0-1", "1.0.0-alpha")).toBe(-1);
  });

  it("does not guess at what is not a version", () => {
    for (const bad of ["", "dev", "1.2", "1.2.3.4", "1.2.x", "1.2.3-", "1.2.3-a..b", "latest"]) {
      expect(compareVersions(bad, "1.2.3")).toBeNull();
      expect(compareVersions("1.2.3", bad)).toBeNull();
    }
  });
});

describe("minVersion in the manifest", () => {
  it("is signed with the rest and read back", () => {
    const result = verifyReleaseManifest({
      manifest: Buffer.from(withdrawing.manifest, "utf8"),
      signature: withdrawing.signature,
      publicKeys: [withdrawing.publicKey],
    });
    expect(result).toMatchObject({
      ok: true,
      value: { version: "0.0.201", minVersion: "0.0.199" },
    });
    const value = (result as { value: ReleaseManifest }).value;
    expect(serializeReleaseManifest(value.version, value.files, value.minVersion)).toBe(
      withdrawing.manifest,
    );
    // Without it the bytes are what they were before: old signatures stay good.
    expect(serializeReleaseManifest(signed().version, signed().files)).toBe(fixture.manifest);
    expect(signed().minVersion).toBeUndefined();
  });

  it("must be a version, and not above the release itself", () => {
    const withMin = (minVersion: unknown) =>
      parseReleaseManifest(
        Buffer.from(JSON.stringify({ ...JSON.parse(fixture.manifest), minVersion }), "utf8"),
      );
    expect(withMin("0.0.201")).toMatchObject({ ok: true });
    expect(withMin("0.0.100")).toMatchObject({ ok: true });
    for (const bad of ["0.0.202", "1.0.0", "soon", "", 5, null, ["0.0.1"]]) {
      expect(withMin(bad)).toMatchObject({ ok: false, reason: "bad-manifest" });
    }
  });
});

describe("checkNotRollback", () => {
  const release = (version: string): ReleaseManifest => ({ ...signed(), version });

  it("lets through the same or a newer release", () => {
    expect(checkNotRollback(release("0.0.201"), { version: "0.0.200", floor: null }).ok).toBe(true);
    expect(checkNotRollback(release("0.0.201"), { version: "0.0.201", floor: null }).ok).toBe(true);
    expect(checkNotRollback(release("0.0.201"), { version: "0.0.200", floor: "0.0.201" }).ok).toBe(
      true,
    );
  });

  it("refuses a release older than the app", () => {
    const result = checkNotRollback(release("0.0.201"), { version: "0.0.205", floor: null });
    expect(result).toMatchObject({ ok: false, reason: "rollback" });
    expect((result as { detail: string }).detail).toContain("older than the installed 0.0.205");
    // A nightly of the next version is above this release too.
    expect(
      checkNotRollback(release("0.0.201"), { version: "0.0.202-nightly.1", floor: null }).ok,
    ).toBe(false);
  });

  it("refuses a withdrawn release even to an app that is older still", () => {
    const result = checkNotRollback(release("0.0.201"), { version: "0.0.150", floor: "0.0.210" });
    expect(result).toMatchObject({ ok: false, reason: "rollback" });
    expect((result as { detail: string }).detail).toContain("withdrawn");
  });

  it("where the app itself goes down a version, only withdrawn releases are refused", () => {
    const down = { version: "0.0.202-nightly.3", downgradeAllowed: true };
    expect(checkNotRollback(release("0.0.201"), { ...down, floor: null }).ok).toBe(true);
    expect(checkNotRollback(release("0.0.201"), { ...down, floor: "0.0.201" }).ok).toBe(true);
    expect(checkNotRollback(release("0.0.201"), { ...down, floor: "0.0.202" }).ok).toBe(false);
  });

  it("a development build has nothing to compare with; a floor it cannot read stops", () => {
    expect(checkNotRollback(release("0.0.201"), { version: "dev", floor: null }).ok).toBe(true);
    expect(checkNotRollback(release("0.0.201"), { version: "dev", floor: "0.0.300" }).ok).toBe(
      false,
    );
    expect(checkNotRollback(release("0.0.201"), { version: "0.0.1", floor: "garbage" }).ok).toBe(
      false,
    );
  });

  it("the floor only goes up", () => {
    const withMin = (minVersion?: string): ReleaseManifest => ({
      ...signed(),
      ...(minVersion === undefined ? {} : { minVersion }),
    });
    expect(raisedFloor(withMin(), null)).toBeNull();
    expect(raisedFloor(withMin(), "0.0.150")).toBe("0.0.150");
    expect(raisedFloor(withMin("0.0.199"), null)).toBe("0.0.199");
    expect(raisedFloor(withMin("0.0.199"), "0.0.150")).toBe("0.0.199");
    expect(raisedFloor(withMin("0.0.100"), "0.0.150")).toBe("0.0.150");
  });

  it("is a refusal like any other: it stops an update only in enforce mode", () => {
    const result = checkNotRollback(release("0.0.201"), { version: "0.0.205", floor: null });
    expect(isUpdateAllowed("report", result)).toBe(true);
    expect(isUpdateAllowed("enforce", result)).toBe(false);
  });
});
