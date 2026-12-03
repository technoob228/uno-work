import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as Path from "node:path";

import {
  RELEASE_MANIFEST_FILE,
  RELEASE_MANIFEST_SIGNATURE_FILE,
  type ReleaseSignatureMode,
} from "@t3tools/shared/releaseSignature";
import { describe, expect, it } from "vitest";

import {
  UpdateSignatureCheck,
  fileReleaseFloorStore,
  releaseAssetBaseUrl,
  sha512OfFile,
  updateFeedFromConfig,
  updateFileName,
  type FetchLike,
} from "./updateSignature.ts";

// The manifest signed by the release tool with a throwaway key (shared package).
const fixture = JSON.parse(
  readFileSync(
    new URL("../../../packages/shared/src/releaseSignature/manifestFixture.json", import.meta.url),
    "utf8",
  ),
) as { publicKey: string; manifest: string; signature: string };
const manifest = JSON.parse(fixture.manifest) as {
  version: string;
  files: { name: string; sha512: string; size: number }[];
};
const zip = manifest.files.find((file) => file.name.endsWith(".zip"))!;
const BASE = "https://github.com/acme/uno-work/releases/download/v0.0.201/";

function server(files: Record<string, string | number>): { fetch: FetchLike; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    fetch: async (url) => {
      asked.push(url);
      const body = files[url];
      if (body === undefined) return response(404, "");
      if (typeof body === "number") return response(body, "");
      return response(200, body);
    },
  };
}

function response(status: number, body: string) {
  const bytes = Buffer.from(body, "utf8");
  return {
    status,
    headers: { get: (name: string) => (name === "content-length" ? String(bytes.length) : null) },
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  };
}

const signedRelease = {
  [BASE + RELEASE_MANIFEST_FILE]: fixture.manifest,
  [BASE + RELEASE_MANIFEST_SIGNATURE_FILE]: `${fixture.signature}\n`,
};

function check(
  mode: ReleaseSignatureMode,
  files: Record<string, string | number>,
  installed: {
    version?: string;
    floor?: ReturnType<typeof fileReleaseFloorStore>;
    publicKeys?: string[];
  } = {},
) {
  const logs: string[] = [];
  const { fetch, asked } = server(files);
  const instance = new UpdateSignatureCheck({
    mode,
    installedVersion: installed.version ?? "0.0.200",
    ...(installed.floor ? { floor: installed.floor } : {}),
    feed: { provider: "github", owner: "acme", repo: "uno-work" },
    fetch,
    log: (level, message) => logs.push(`${level}: ${message}`),
    publicKeys: installed.publicKeys ?? [fixture.publicKey],
    hashFile: async (path) => {
      const name = Path.basename(path);
      const listed = manifest.files.find((file) => file.name === name);
      return path.includes("tampered") || !listed
        ? { sha512: zip.sha512.replace(/^./, "A"), size: 1 }
        : { sha512: listed.sha512, size: listed.size };
    },
  });
  return { instance, logs, asked };
}

const offered = {
  version: "0.0.201",
  tag: "v0.0.201",
  files: [{ url: zip.name, sha512: zip.sha512 }],
};

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("feed and file names", () => {
  it("finds the release folder", () => {
    const github = updateFeedFromConfig(
      { provider: "github", owner: "acme", repo: "uno-work" },
      null,
    );
    expect(github).toEqual({ provider: "github", owner: "acme", repo: "uno-work" });
    expect(releaseAssetBaseUrl(github!, { version: "0.0.201" })).toBe(BASE);
    expect(
      releaseAssetBaseUrl(github!, {
        version: "0.0.202-nightly.1",
        tag: "nightly-v0.0.202-nightly.1",
      }),
    ).toBe("https://github.com/acme/uno-work/releases/download/nightly-v0.0.202-nightly.1/");
    const mock = updateFeedFromConfig(
      { provider: "github", owner: "a", repo: "b" },
      "http://localhost:3000/",
    );
    expect(releaseAssetBaseUrl(mock!, { version: "1" })).toBe("http://localhost:3000/");
    expect(updateFeedFromConfig(null, null)).toBeNull();
    expect(updateFeedFromConfig({ provider: "github" }, null)).toBeNull();
  });

  it("reads the file name out of a feed URL", () => {
    expect(updateFileName("Uno-Work-0.0.201-arm64.zip")).toBe("Uno-Work-0.0.201-arm64.zip");
    expect(updateFileName("https://host/a/b/Uno%20Work-1.zip?x=1#y")).toBe("Uno Work-1.zip");
  });
});

describe("UpdateSignatureCheck", () => {
  it("confirms a signed release and the downloaded file", async () => {
    for (const mode of ["report", "enforce"] as const) {
      const { instance, logs } = check(mode, signedRelease);
      instance.onUpdateAvailable(offered);
      expect(await instance.mayDownload("0.0.201")).toEqual({ allowed: true, detail: "" });
      instance.onUpdateDownloaded({
        version: "0.0.201",
        downloadedFile: `/cache/pending/${zip.name}`,
      });
      expect((await instance.mayInstall("0.0.201")).allowed).toBe(true);
      await settle();
      expect(logs).toEqual([
        "info: Release signature: update 0.0.201 is signed by Uno.",
        "info: Release signature: downloaded update 0.0.201 is signed by Uno.",
      ]);
    }
  });

  const refused: Record<
    string,
    { files: Record<string, string | number>; says: string; info?: typeof offered }
  > = {
    "a release with no signed manifest": { files: {}, says: "unsigned" },
    "a manifest without a signature": {
      files: { [BASE + RELEASE_MANIFEST_FILE]: fixture.manifest },
      says: "unsigned",
    },
    "a changed manifest": {
      files: {
        ...signedRelease,
        [BASE + RELEASE_MANIFEST_FILE]: fixture.manifest.replace(
          zip.sha512,
          zip.sha512.replace(/^./, "B"),
        ),
      },
      says: "bad-signature",
    },
    "a server error": {
      files: { ...signedRelease, [BASE + RELEASE_MANIFEST_SIGNATURE_FILE]: 500 },
      says: "unavailable",
    },
    "an update the manifest does not list": {
      files: signedRelease,
      says: "mismatch",
      info: { ...offered, files: [{ url: zip.name, sha512: zip.sha512.replace(/^./, "C") }] },
    },
    "a signed manifest of another version": {
      files: {
        "https://github.com/acme/uno-work/releases/download/v0.0.202/uno-work-release.json":
          fixture.manifest,
        "https://github.com/acme/uno-work/releases/download/v0.0.202/uno-work-release.json.slhdsa-sha2-128s.sig":
          fixture.signature,
      },
      says: "mismatch",
      info: { ...offered, version: "0.0.202", tag: "v0.0.202" },
    },
  };

  for (const [name, c] of Object.entries(refused)) {
    it(`report mode says so and does not block: ${name}`, async () => {
      const info = c.info ?? offered;
      const { instance, logs } = check("report", c.files);
      instance.onUpdateAvailable(info);
      expect((await instance.mayDownload(info.version)).allowed).toBe(true);
      instance.onUpdateDownloaded({ version: info.version, downloadedFile: `/cache/${zip.name}` });
      expect((await instance.mayInstall(info.version)).allowed).toBe(true);
      await settle();
      expect(logs[0]).toContain(`is not confirmed (${c.says}:`);
      expect(logs[0]).toContain("report mode, not blocking");
    });

    it(`enforce mode stops the download: ${name}`, async () => {
      const info = c.info ?? offered;
      const { instance } = check("enforce", c.files);
      instance.onUpdateAvailable(info);
      const download = await instance.mayDownload(info.version);
      expect(download.allowed).toBe(false);
      expect(download.detail).toContain("could not be confirmed as coming from Uno");
      instance.onUpdateDownloaded({ version: info.version, downloadedFile: `/cache/${zip.name}` });
      expect((await instance.mayInstall(info.version)).allowed).toBe(false);
    });
  }

  it("enforce mode stops the install when the downloaded file is not the signed one", async () => {
    const { instance, logs } = check("enforce", signedRelease);
    instance.onUpdateAvailable(offered);
    expect((await instance.mayDownload("0.0.201")).allowed).toBe(true);
    instance.onUpdateDownloaded({
      version: "0.0.201",
      downloadedFile: `/cache/tampered/${zip.name}`,
    });
    expect((await instance.mayInstall("0.0.201")).allowed).toBe(false);
    await settle();
    expect(logs.at(-1)).toContain("it will not be installed");
  });

  it("enforce mode does not take 'not checked' for 'fine'", async () => {
    const { instance } = check("enforce", signedRelease);
    expect((await instance.mayDownload("0.0.201")).allowed).toBe(false);
    instance.onUpdateAvailable(offered);
    // Another version than the one that was checked.
    expect((await instance.mayDownload("0.0.999")).allowed).toBe(false);
    // Checked, but nothing was downloaded yet.
    expect((await instance.mayInstall("0.0.201")).allowed).toBe(false);
  });

  it("a build without a release key says so and asks nothing", async () => {
    const logs: string[] = [];
    const { fetch, asked } = server(signedRelease);
    const instance = new UpdateSignatureCheck({
      mode: "report",
      feed: { provider: "github", owner: "acme", repo: "uno-work" },
      fetch,
      log: (level, message) => logs.push(`${level}: ${message}`),
      publicKeys: [],
      installedVersion: "0.0.200",
    });
    instance.onUpdateAvailable(offered);
    expect((await instance.mayDownload("0.0.201")).allowed).toBe(true);
    await settle();
    expect(asked).toEqual([]);
    expect(logs[0]).toContain("is not confirmed (no-key:");
  });

  it("off mode asks nothing", async () => {
    const { instance, logs, asked } = check("off", signedRelease);
    instance.onUpdateAvailable(offered);
    instance.onUpdateDownloaded({ version: "0.0.201", downloadedFile: `/cache/${zip.name}` });
    expect((await instance.mayInstall("0.0.201")).allowed).toBe(true);
    await settle();
    expect(asked).toEqual([]);
    expect(logs).toEqual([]);
  });
});

// The same release signed with `minVersion: 0.0.199` (another throwaway key).
const withdrawing = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/src/releaseSignature/manifestWithdrawFixture.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { publicKey: string; manifest: string; signature: string };
const withdrawingRelease = {
  [BASE + RELEASE_MANIFEST_FILE]: withdrawing.manifest,
  [BASE + RELEASE_MANIFEST_SIGNATURE_FILE]: `${withdrawing.signature}\n`,
};

describe("no way back to an older or withdrawn release", () => {
  const floorFile = () =>
    Path.join(mkdtempSync(Path.join(tmpdir(), "uno-update-floor-")), "update-release-floor.json");

  it("a signed release older than the app: reported, and stopped only in enforce mode", async () => {
    const report = check("report", signedRelease, { version: "0.0.205" });
    report.instance.onUpdateAvailable(offered);
    expect((await report.instance.mayDownload("0.0.201")).allowed).toBe(true);
    await settle();
    expect(report.logs[0]).toContain("is not confirmed (rollback:");
    expect(report.logs[0]).toContain("older than the installed 0.0.205");
    expect(report.logs[0]).toContain("report mode, not blocking");

    const enforce = check("enforce", signedRelease, { version: "0.0.205" });
    enforce.instance.onUpdateAvailable(offered);
    const verdict = await enforce.instance.mayDownload("0.0.201");
    expect(verdict.allowed).toBe(false);
    expect(verdict.detail).toContain("older than the installed 0.0.205");
    // Nothing was confirmed, so nothing may be installed either.
    enforce.instance.onUpdateDownloaded({
      version: "0.0.201",
      downloadedFile: `/cache/pending/${zip.name}`,
    });
    expect((await enforce.instance.mayInstall("0.0.201")).allowed).toBe(false);
  });

  it("where the updater itself goes down a version, an older release passes", async () => {
    const { instance, logs } = check("enforce", signedRelease, { version: "0.0.202-nightly.3" });
    instance.onUpdateAvailable({ ...offered, downgradeAllowed: true });
    expect((await instance.mayDownload("0.0.201")).allowed).toBe(true);
    await settle();
    expect(logs[0]).toContain("is signed by Uno");
  });

  it("remembers what a signed manifest withdraws and refuses it later", async () => {
    const path = floorFile();
    const floor = fileReleaseFloorStore(path);
    expect(await floor.read()).toBeNull();

    // 0.0.201 says: nothing below 0.0.199 any more.
    const first = check("enforce", withdrawingRelease, {
      version: "0.0.150",
      floor,
      publicKeys: [withdrawing.publicKey],
    });
    first.instance.onUpdateAvailable(offered);
    expect((await first.instance.mayDownload("0.0.201")).allowed).toBe(true);
    expect(await floor.read()).toBe("0.0.199");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ minVersion: "0.0.199" });

    // A manifest that withdraws nothing does not lower the floor.
    const second = check("enforce", signedRelease, { version: "0.0.150", floor });
    second.instance.onUpdateAvailable(offered);
    expect((await second.instance.mayDownload("0.0.201")).allowed).toBe(true);
    expect(await floor.read()).toBe("0.0.199");

    // Later the app is offered a signed release from below the floor.
    await floor.write("0.0.250");
    const third = check("enforce", signedRelease, { version: "0.0.150", floor });
    third.instance.onUpdateAvailable(offered);
    const verdict = await third.instance.mayDownload("0.0.201");
    expect(verdict.allowed).toBe(false);
    expect(verdict.detail).toContain("withdrawn");
    // Even where the updater may go down a version.
    const fourth = check("enforce", signedRelease, { version: "0.0.300", floor });
    fourth.instance.onUpdateAvailable({ ...offered, downgradeAllowed: true });
    expect((await fourth.instance.mayDownload("0.0.201")).allowed).toBe(false);
  });

  it("an unsigned manifest withdraws nothing", async () => {
    const floor = fileReleaseFloorStore(floorFile());
    // Signed by a key this build does not have.
    const { instance } = check("report", withdrawingRelease, { version: "0.0.150", floor });
    instance.onUpdateAvailable(offered);
    await instance.mayDownload("0.0.201");
    await settle();
    expect(await floor.read()).toBeNull();
  });

  it("a damaged record of withdrawn releases stops the update instead of being forgotten", async () => {
    const path = floorFile();
    writeFileSync(path, "{}");
    const floor = fileReleaseFloorStore(path);
    await expect(floor.read()).rejects.toThrow(/does not hold a version/);
    const { instance, logs } = check("enforce", signedRelease, { version: "0.0.150", floor });
    instance.onUpdateAvailable(offered);
    const verdict = await instance.mayDownload("0.0.201");
    expect(verdict.allowed).toBe(false);
    expect(verdict.detail).toContain("record of withdrawn releases");
    await settle();
    expect(logs[0]).toContain("rollback");
  });
});

describe("sha512OfFile", () => {
  it("hashes like electron-updater's latest.yml (base64)", async () => {
    const dir = mkdtempSync(Path.join(tmpdir(), "uno-update-sig-"));
    const path = Path.join(dir, zip.name);
    // The fixture's files are "payload of <name>".
    writeFileSync(path, `payload of ${zip.name}`);
    expect(await sha512OfFile(path)).toEqual({ sha512: zip.sha512, size: zip.size });
  });
});
