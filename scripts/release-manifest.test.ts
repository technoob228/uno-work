import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as Path from "node:path";

import { assert, describe, it } from "@effect/vitest";

import { buildManifest, feedEntries, verifyFolder } from "./release-manifest.ts";

// The manifest signed by the release tool with a throwaway key; its files are
// "payload of <name>".
const fixture = JSON.parse(
  readFileSync(
    new URL("../packages/shared/src/releaseSignature/manifestFixture.json", import.meta.url),
    "utf8",
  ),
) as { publicKey: string; manifest: string; signature: string };
const listed = (JSON.parse(fixture.manifest) as { files: { name: string; sha512: string }[] })
  .files;

function releaseFolder(): string {
  const dir = mkdtempSync(Path.join(tmpdir(), "uno-release-manifest-"));
  for (const file of listed) writeFileSync(Path.join(dir, file.name), `payload of ${file.name}`);
  const zip = listed.find((file) => file.name.endsWith(".zip"))!;
  writeFileSync(
    Path.join(dir, "latest-mac.yml"),
    `version: 0.0.201\nfiles:\n  - url: ${zip.name}\n    sha512: ${zip.sha512}\n    size: 1\npath: ${zip.name}\nsha512: ${zip.sha512}\n`,
  );
  writeFileSync(Path.join(dir, "notes.txt"), "not a payload");
  return dir;
}

async function fails(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

describe("release-manifest", () => {
  it("reads url/sha512 pairs of a feed file", () => {
    assert.deepStrictEqual(
      feedEntries(
        "version: 1\nfiles:\n  - url: a.zip\n    sha512: AAA\n    size: 3\n  - url: 'b c.dmg'\n    sha512: BBB\npath: a.zip\nsha512: AAA\n",
      ),
      [
        { name: "a.zip", sha512: "AAA" },
        { name: "b c.dmg", sha512: "BBB" },
      ],
    );
  });

  it("--min-version: the manifest withdraws older releases, and only sensible ones", async () => {
    const withdrawing = JSON.parse(
      readFileSync(
        new URL(
          "../packages/shared/src/releaseSignature/manifestWithdrawFixture.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { publicKey: string; manifest: string; signature: string };
    const dir = releaseFolder();
    assert.strictEqual(await buildManifest(dir, "0.0.201", "0.0.199"), withdrawing.manifest);
    writeFileSync(
      Path.join(dir, "uno-work-release.json.slhdsa-sha2-128s.sig"),
      withdrawing.signature,
    );
    assert.include(
      await verifyFolder(dir, [withdrawing.publicKey]),
      "ok: 0.0.201 (withdraws releases below 0.0.199), 4 of 4",
    );
    // A release cannot withdraw itself or name something that is not a version.
    assert.include(await fails(() => buildManifest(dir, "0.0.201", "0.0.202")), "bad minVersion");
    assert.include(await fails(() => buildManifest(dir, "0.0.201", "soon")), "bad minVersion");
  });

  it("builds exactly the bytes the release tool signed, and the app's check passes", async () => {
    const dir = releaseFolder();
    assert.strictEqual(await buildManifest(dir, "0.0.201"), fixture.manifest);
    writeFileSync(Path.join(dir, "uno-work-release.json.slhdsa-sha2-128s.sig"), fixture.signature);
    const report = await verifyFolder(dir, [fixture.publicKey]);
    assert.include(report, "ok: 0.0.201, 4 of 4");
  });

  it("does not build a manifest that disagrees with the updater's feed", async () => {
    const dir = releaseFolder();
    writeFileSync(Path.join(dir, "latest.yml"), "files:\n  - url: missing.exe\n    sha512: AAA\n");
    assert.include(await fails(() => buildManifest(dir, "0.0.201")), "missing.exe");
    const other = releaseFolder();
    writeFileSync(Path.join(other, listed[0]!.name), "rebuilt after the feed was written");
    writeFileSync(
      Path.join(other, "latest.yml"),
      `files:\n  - url: ${listed[0]!.name}\n    sha512: ${listed[0]!.sha512}\n`,
    );
    assert.include(await fails(() => buildManifest(other, "0.0.201")), "another sha512");
  });

  it("verify refuses what the app would refuse", async () => {
    const unsigned = releaseFolder();
    await buildManifest(unsigned, "0.0.201");
    assert.include(await fails(() => verifyFolder(unsigned, [fixture.publicKey])), "unsigned");

    const noKey = releaseFolder();
    await buildManifest(noKey, "0.0.201");
    writeFileSync(
      Path.join(noKey, "uno-work-release.json.slhdsa-sha2-128s.sig"),
      fixture.signature,
    );
    assert.include(await fails(() => verifyFolder(noKey, [])), "no-key");

    const swapped = releaseFolder();
    await buildManifest(swapped, "0.0.201");
    writeFileSync(
      Path.join(swapped, "uno-work-release.json.slhdsa-sha2-128s.sig"),
      fixture.signature,
    );
    writeFileSync(Path.join(swapped, listed[1]!.name), "swapped after signing");
    assert.include(
      await fails(() => verifyFolder(swapped, [fixture.publicKey])),
      "differs from the signed manifest",
    );

    const otherVersion = releaseFolder();
    await buildManifest(otherVersion, "0.0.202");
    writeFileSync(
      Path.join(otherVersion, "uno-work-release.json.slhdsa-sha2-128s.sig"),
      fixture.signature,
    );
    assert.include(
      await fails(() => verifyFolder(otherVersion, [fixture.publicKey])),
      "bad-signature",
    );
  });
});
