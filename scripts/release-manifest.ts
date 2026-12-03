#!/usr/bin/env bun
/**
 * The signed release manifest of Uno Work (packages/shared/src/releaseSignature).
 *
 *   bun scripts/release-manifest.ts build  <dir> <version> [--min-version X]   write <dir>/uno-work-release.json
 *   bun scripts/release-manifest.ts verify <dir> [--pub KEY] check it the way the app does
 *
 * Run on the release machine over a folder with the release's files (the
 * installers, the update payloads and electron-updater's latest*.yml). Between
 * the two steps the manifest is signed with the release key, which never
 * leaves that machine and is not known to this repository:
 *
 *   uno-release-sign sign --context "uno-work release manifest v1" --pub <key built into the app> \
 *     <dir>/uno-work-release.json > <dir>/uno-work-release.json.slhdsa-sha2-128s.sig
 *
 * `--min-version X` withdraws every release below X: an app that has seen this
 * manifest never installs them again (no way back to a release with a known
 * hole). Leave it out when nothing is withdrawn.
 *
 * `build` refuses a folder whose latest*.yml names a file that is missing or
 * has another SHA-512: the app compares the updater's feed with this manifest,
 * so the two must agree before anything is signed.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import * as Path from "node:path";
import { pathToFileURL } from "node:url";

import {
  RELEASE_MANIFEST_CONTEXT,
  RELEASE_MANIFEST_FILE,
  RELEASE_MANIFEST_SIGNATURE_FILE,
  RELEASE_PUBLIC_KEYS,
  checkDownloadedFile,
  parseReleaseManifest,
  serializeReleaseManifest,
  verifyReleaseManifest,
  type ReleaseManifestFile,
} from "@t3tools/shared/releaseSignature";

/** What a user installs or the updater downloads. Feeds, blockmaps and signatures are not listed. */
const PAYLOAD = /\.(dmg|zip|exe|AppImage|deb|rpm|tar\.gz)$/;
const FEED = /^(latest|nightly)[\w-]*\.yml$/;

async function hashFile(path: string): Promise<{ sha512: string; size: number }> {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return { sha512: hash.digest("base64"), size: (await stat(path)).size };
}

async function payloads(dir: string): Promise<ReleaseManifestFile[]> {
  const names = (await readdir(dir)).filter((name) => PAYLOAD.test(name)).toSorted();
  return Promise.all(
    names.map(async (name) => ({ name, ...(await hashFile(Path.join(dir, name))) })),
  );
}

/** `url` / `sha512` pairs of an electron-updater feed file (the `files:` list). */
export function feedEntries(yml: string): { name: string; sha512: string }[] {
  const entries: { name: string; sha512: string }[] = [];
  let url: string | null = null;
  for (const line of yml.split("\n")) {
    const urlMatch = /^\s*-\s*url:\s*(.+?)\s*$/.exec(line);
    if (urlMatch?.[1]) {
      url = urlMatch[1].replace(/^['"]|['"]$/g, "");
      continue;
    }
    const shaMatch = /^\s+sha512:\s*(\S+)\s*$/.exec(line);
    if (shaMatch?.[1] && url) {
      entries.push({ name: url, sha512: shaMatch[1] });
      url = null;
    }
  }
  return entries;
}

/** Every file a feed offers must be in the manifest with the same hash. */
async function feedProblems(dir: string, files: readonly ReleaseManifestFile[]): Promise<string[]> {
  const problems: string[] = [];
  for (const feed of (await readdir(dir)).filter((name) => FEED.test(name))) {
    for (const entry of feedEntries(await readFile(Path.join(dir, feed), "utf8"))) {
      const listed = files.find((file) => file.name === entry.name);
      if (!listed) problems.push(`${feed} offers ${entry.name}, which is not in ${dir}`);
      else if (listed.sha512 !== entry.sha512) {
        problems.push(`${feed} has another sha512 for ${entry.name} than the file in ${dir}`);
      }
    }
  }
  return problems;
}

export async function buildManifest(
  dir: string,
  version: string,
  minVersion?: string,
): Promise<string> {
  const files = await payloads(dir);
  if (files.length === 0) throw new Error(`no installers or update payloads in ${dir}`);
  const problems = await feedProblems(dir, files);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const text = serializeReleaseManifest(version, files, minVersion);
  // What the app would refuse to read must not get signed.
  const readable = parseReleaseManifest(Buffer.from(text, "utf8"));
  if (!readable.ok) throw new Error(`the app would not read this manifest: ${readable.detail}`);
  await writeFile(Path.join(dir, RELEASE_MANIFEST_FILE), text);
  return text;
}

export async function verifyFolder(dir: string, publicKeys?: readonly string[]): Promise<string> {
  const read = (name: string) => readFile(Path.join(dir, name)).catch(() => null);
  const [manifestBytes, signature] = await Promise.all([
    read(RELEASE_MANIFEST_FILE),
    read(RELEASE_MANIFEST_SIGNATURE_FILE),
  ]);
  const verified = verifyReleaseManifest({
    manifest: manifestBytes,
    signature: signature?.toString("utf8") ?? null,
    ...(publicKeys ? { publicKeys } : {}),
  });
  if (!verified.ok)
    throw new Error(
      `the app would not confirm this release (${verified.reason}): ${verified.detail}`,
    );
  const present = await payloads(dir);
  for (const file of present) {
    const checked = checkDownloadedFile(verified.value, file);
    if (!checked.ok) throw new Error(checked.detail);
  }
  const problems = await feedProblems(dir, verified.value.files);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const withdraws = verified.value.minVersion
    ? ` (withdraws releases below ${verified.value.minVersion})`
    : "";
  return `ok: ${verified.value.version}${withdraws}, ${present.length} of ${verified.value.files.length} listed files are here and match, the signature verifies`;
}

async function main(argv: readonly string[]): Promise<number> {
  const [command, dir, ...rest] = argv;
  try {
    const withMin = rest.length === 3 && rest[1] === "--min-version" && rest[2];
    if (command === "build" && dir && rest[0] && (rest.length === 1 || withMin)) {
      await buildManifest(dir, rest[0], withMin || undefined);
      console.log(`wrote ${Path.join(dir, RELEASE_MANIFEST_FILE)}. Sign it on this machine:`);
      console.log(
        `  uno-release-sign sign --context "${RELEASE_MANIFEST_CONTEXT}" --pub ${RELEASE_PUBLIC_KEYS[0] ?? "<key built into the app>"} ` +
          `"${Path.join(dir, RELEASE_MANIFEST_FILE)}" > "${Path.join(dir, RELEASE_MANIFEST_SIGNATURE_FILE)}"`,
      );
      return 0;
    }
    if (
      command === "verify" &&
      dir &&
      (rest.length === 0 || (rest.length === 2 && rest[0] === "--pub"))
    ) {
      console.log(await verifyFolder(dir, rest[1] ? [rest[1]] : undefined));
      return 0;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  console.error(
    "usage: release-manifest.ts build <dir> <version> [--min-version X] | verify <dir> [--pub KEY]",
  );
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
