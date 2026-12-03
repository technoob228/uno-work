/**
 * The signed release manifest of Uno Work.
 *
 * A release carries one small JSON file that lists every installer and update
 * payload with its SHA-512, and a detached SLH-DSA signature of that file made
 * on the release machine. The app has the public key built in and checks the
 * signature before it installs an update: the update is then ours no matter
 * what TLS, the download host, or the platform's code signature say.
 *
 *   uno-work-release.json                         the manifest (these exact bytes are signed)
 *   uno-work-release.json.slhdsa-sha2-128s.sig    base64 of the 7856-byte signature
 *
 * The SHA-512 values use the encoding electron-updater uses in `latest*.yml`
 * (base64), so the two can be compared as strings.
 *
 * Design and rollout: strategy/security/WORK_UPDATE_SIGNING_2026-12-03.md in
 * the uno-workspace repository.
 */
import { slhDsaSha2128sVerify } from "./slhDsaVerify.ts";

export const RELEASE_MANIFEST_FORMAT = "uno-work-release/1";
export const RELEASE_MANIFEST_FILE = "uno-work-release.json";
export const RELEASE_MANIFEST_SIGNATURE_FILE = `${RELEASE_MANIFEST_FILE}.slhdsa-sha2-128s.sig`;
/** FIPS 205 context: a signature made for another Uno product does not verify here. */
export const RELEASE_MANIFEST_CONTEXT = "uno-work release manifest v1";
export const RELEASE_MANIFEST_MAX_BYTES = 256 * 1024;
/** base64 of 7856 bytes is 10476 characters. */
export const RELEASE_SIGNATURE_MAX_BYTES = 16 * 1024;

/**
 * Release public keys built into the app: base64 of the 32-byte
 * SLH-DSA-SHA2-128s public key. A signature by any of them is accepted (two
 * entries only while a key is being replaced).
 *
 * Empty until the release key is created on the release machine
 * (`uno-release-sign keygen`): the check then reports "no-key" and, in report
 * mode, changes nothing. Only the public half ever goes here.
 */
export const RELEASE_PUBLIC_KEYS: readonly string[] = [];

export interface ReleaseManifestFile {
  /** File name as published, no directories. */
  readonly name: string;
  /** SHA-512 of the file, base64 (as in electron-updater's latest*.yml). */
  readonly sha512: string;
  readonly size: number;
}

export interface ReleaseManifest {
  readonly format: typeof RELEASE_MANIFEST_FORMAT;
  readonly version: string;
  /**
   * Releases below this version are withdrawn: an app that has seen this
   * manifest does not install them any more (`checkNotRollback`). Absent:
   * nothing is withdrawn.
   */
  readonly minVersion?: string;
  readonly files: readonly ReleaseManifestFile[];
}

/** Why a release could not be confirmed as ours. */
export type ReleaseSignatureFailure =
  /** The app has no release key built in: nothing can be checked. */
  | "no-key"
  /** The release has no manifest or no signature file. */
  | "unsigned"
  /** The manifest or the signature could not be downloaded (network, server error). */
  | "unavailable"
  /** The signature is not by a built-in key (or is damaged). */
  | "bad-signature"
  /** Signed, but the manifest is not what this app understands. */
  | "bad-manifest"
  /** Signed manifest, but the update is not what it lists. */
  | "mismatch"
  /**
   * Signed and listed, but older than what is installed, or withdrawn: a
   * signature does not age, so an old release with a known hole is signed as
   * well as today's.
   */
  | "rollback";

export type ReleaseSignatureResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: ReleaseSignatureFailure; readonly detail: string };

function fail(reason: ReleaseSignatureFailure, detail: string) {
  return { ok: false, reason, detail } as const;
}

const SHA512_BASE64 = /^[A-Za-z0-9+/]{86}==$/;
const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._ +-]{0,199}$/;

/**
 * Versions as the app has them: `1.2.3`, `1.2.3-nightly.20261203.1`. Compared
 * the semver way: the three numbers, then a version with a pre-release part
 * is below the same version without one, and pre-release parts compare
 * piece by piece (numbers as numbers and below words). Build metadata
 * (`+…`) does not count. Null: one of the two is not such a version.
 */
const VERSION = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseVersion(text: string): { numbers: number[]; pre: string[] } | null {
  const match = VERSION.exec(text.trim());
  if (!match) return null;
  const pre = match[4] === undefined ? [] : match[4].split(".");
  if (pre.some((part) => part.length === 0)) return null;
  return { numbers: [Number(match[1]), Number(match[2]), Number(match[3])], pre };
}

export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left === null || right === null) return null;
  for (let i = 0; i < 3; i += 1) {
    if (left.numbers[i] !== right.numbers[i]) return left.numbers[i]! < right.numbers[i]! ? -1 : 1;
  }
  if (left.pre.length === 0 || right.pre.length === 0) {
    return left.pre.length === right.pre.length ? 0 : left.pre.length === 0 ? 1 : -1;
  }
  for (let i = 0; i < Math.min(left.pre.length, right.pre.length); i += 1) {
    const x = left.pre[i]!;
    const y = right.pre[i]!;
    if (x === y) continue;
    const xNumber = /^\d+$/.test(x);
    const yNumber = /^\d+$/.test(y);
    if (xNumber && yNumber) return Number(x) < Number(y) ? -1 : 1;
    if (xNumber !== yNumber) return xNumber ? -1 : 1;
    return x < y ? -1 : 1;
  }
  if (left.pre.length === right.pre.length) return 0;
  return left.pre.length < right.pre.length ? -1 : 1;
}

/** The manifest as text: files sorted by name, one trailing newline. Signed as is. */
export function serializeReleaseManifest(
  version: string,
  files: readonly ReleaseManifestFile[],
  minVersion?: string,
): string {
  const sorted = files
    .map((file) => ({ name: file.name, sha512: file.sha512, size: file.size }))
    .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return `${JSON.stringify(
    {
      format: RELEASE_MANIFEST_FORMAT,
      version,
      ...(minVersion === undefined ? {} : { minVersion }),
      files: sorted,
    },
    null,
    2,
  )}\n`;
}

/** Strict parse: anything unexpected is "bad-manifest", never a guess. */
export function parseReleaseManifest(bytes: Uint8Array): ReleaseSignatureResult<ReleaseManifest> {
  if (bytes.length === 0 || bytes.length > RELEASE_MANIFEST_MAX_BYTES) {
    return fail("bad-manifest", "the manifest is empty or too large");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    return fail("bad-manifest", "the manifest is not JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return fail("bad-manifest", "the manifest is not an object");
  }
  const { format, version, minVersion, files } = raw as Record<string, unknown>;
  if (format !== RELEASE_MANIFEST_FORMAT) {
    return fail("bad-manifest", `unknown manifest format ${JSON.stringify(format)}`);
  }
  if (typeof version !== "string" || version.length === 0 || version.length > 64) {
    return fail("bad-manifest", "the manifest has no version");
  }
  if (minVersion !== undefined) {
    // A release cannot withdraw itself, and what it withdraws must be comparable.
    const order =
      typeof minVersion === "string" && minVersion.length <= 64
        ? compareVersions(minVersion, version)
        : null;
    if (order === null || order > 0) {
      return fail("bad-manifest", `bad minVersion ${JSON.stringify(minVersion)}`);
    }
  }
  if (!Array.isArray(files) || files.length === 0 || files.length > 200) {
    return fail("bad-manifest", "the manifest lists no files");
  }
  const seen = new Set<string>();
  const parsed: ReleaseManifestFile[] = [];
  for (const entry of files) {
    if (typeof entry !== "object" || entry === null) {
      return fail("bad-manifest", "a file entry is not an object");
    }
    const { name, sha512, size } = entry as Record<string, unknown>;
    if (typeof name !== "string" || !SAFE_FILE_NAME.test(name) || seen.has(name)) {
      return fail("bad-manifest", `bad or repeated file name ${JSON.stringify(name)}`);
    }
    if (typeof sha512 !== "string" || !SHA512_BASE64.test(sha512)) {
      return fail("bad-manifest", `bad sha512 for ${name}`);
    }
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) {
      return fail("bad-manifest", `bad size for ${name}`);
    }
    seen.add(name);
    parsed.push({ name, sha512, size });
  }
  return {
    ok: true,
    value: {
      format: RELEASE_MANIFEST_FORMAT,
      version,
      ...(typeof minVersion === "string" ? { minVersion } : {}),
      files: parsed,
    },
  };
}

function decodeBase64Exact(text: string, bytes: number): Buffer | null {
  const trimmed = text.trim();
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(trimmed)) return null;
  const decoded = Buffer.from(trimmed, "base64");
  return decoded.length === bytes ? decoded : null;
}

/**
 * Checks the signature first and only then reads the manifest: unsigned bytes
 * are never parsed into anything the caller could act on.
 */
export function verifyReleaseManifest(input: {
  readonly manifest: Uint8Array | null;
  readonly signature: string | null;
  readonly publicKeys?: readonly string[];
}): ReleaseSignatureResult<ReleaseManifest> {
  const publicKeys = input.publicKeys ?? RELEASE_PUBLIC_KEYS;
  if (publicKeys.length === 0) {
    return fail("no-key", "this build has no release key built in");
  }
  if (input.manifest === null || input.signature === null) {
    return fail("unsigned", "the release has no signed manifest");
  }
  if (input.manifest.length > RELEASE_MANIFEST_MAX_BYTES) {
    return fail("bad-manifest", "the manifest is too large");
  }
  const signature = decodeBase64Exact(input.signature, 7856);
  if (signature === null) {
    return fail("bad-signature", "the signature file is damaged");
  }
  const context = Buffer.from(RELEASE_MANIFEST_CONTEXT, "utf8");
  const signedByUs = publicKeys.some((key) => {
    const publicKey = decodeBase64Exact(key, 32);
    return (
      publicKey !== null &&
      slhDsaSha2128sVerify({ publicKey, message: input.manifest!, signature, context })
    );
  });
  if (!signedByUs) {
    return fail("bad-signature", "the manifest is not signed by a release key of this build");
  }
  return parseReleaseManifest(input.manifest);
}

/** What the updater is about to download, as it read it from its own feed. */
export interface OfferedUpdate {
  readonly version: string;
  readonly files: readonly { readonly name: string; readonly sha512: string }[];
}

/**
 * The offered update must be exactly what the signed manifest lists: the same
 * version, and every file the updater may download present with the same
 * SHA-512. The updater then checks the downloaded bytes against that hash.
 */
export function checkOfferedUpdate(
  manifest: ReleaseManifest,
  offered: OfferedUpdate,
): ReleaseSignatureResult<true> {
  if (offered.version !== manifest.version) {
    return fail(
      "mismatch",
      `the update is ${offered.version}, the signed manifest is for ${manifest.version}`,
    );
  }
  if (offered.files.length === 0) {
    return fail("mismatch", "the update lists no files");
  }
  for (const file of offered.files) {
    const signed = manifest.files.find((entry) => entry.name === file.name);
    if (!signed) {
      return fail("mismatch", `${file.name} is not in the signed manifest`);
    }
    if (signed.sha512 !== file.sha512) {
      return fail("mismatch", `${file.name} differs from the signed manifest`);
    }
  }
  return { ok: true, value: true };
}

/**
 * No way back: the signed release must not be older than the app that is
 * running, nor below the highest `minVersion` this app has seen in a signed
 * manifest (`floor`).
 *
 * `downgradeAllowed`: the app itself asked for an older version (the person
 * switched from the nightly channel back to stable). Then "older than
 * installed" is fine, a withdrawn release still is not.
 */
export function checkNotRollback(
  manifest: ReleaseManifest,
  installed: {
    readonly version: string;
    readonly floor: string | null;
    readonly downgradeAllowed?: boolean;
  },
): ReleaseSignatureResult<true> {
  if (installed.floor !== null) {
    const order = compareVersions(manifest.version, installed.floor);
    if (order === null) {
      return fail("rollback", `${manifest.version} cannot be compared with ${installed.floor}`);
    }
    if (order < 0) {
      return fail(
        "rollback",
        `${manifest.version} was withdrawn: releases below ${installed.floor} are not installed any more`,
      );
    }
  }
  if (installed.downgradeAllowed !== true) {
    // A development build has no version to compare with: only the floor counts.
    const order = compareVersions(manifest.version, installed.version);
    if (order !== null && order < 0) {
      return fail(
        "rollback",
        `the update is ${manifest.version}, older than the installed ${installed.version}`,
      );
    }
  }
  return { ok: true, value: true };
}

/** The higher of the remembered floor and what this manifest withdraws. */
export function raisedFloor(manifest: ReleaseManifest, floor: string | null): string | null {
  if (manifest.minVersion === undefined) return floor;
  if (floor === null) return manifest.minVersion;
  const order = compareVersions(manifest.minVersion, floor);
  return order !== null && order > 0 ? manifest.minVersion : floor;
}

/** The file that was actually downloaded, hashed by us. */
export function checkDownloadedFile(
  manifest: ReleaseManifest,
  file: { readonly name: string; readonly sha512: string; readonly size: number },
): ReleaseSignatureResult<true> {
  const signed = manifest.files.find((entry) => entry.name === file.name);
  if (!signed) {
    return fail("mismatch", `${file.name} is not in the signed manifest`);
  }
  if (signed.sha512 !== file.sha512 || signed.size !== file.size) {
    return fail("mismatch", `the downloaded ${file.name} differs from the signed manifest`);
  }
  return { ok: true, value: true };
}

/**
 * report — check and say, never stop an update (the first rollout step);
 * enforce — an update that is not confirmed as ours is not installed;
 * off — do not check.
 */
export type ReleaseSignatureMode = "report" | "enforce" | "off";

export const DEFAULT_RELEASE_SIGNATURE_MODE: ReleaseSignatureMode = "report";

/**
 * `UNO_WORK_UPDATE_SIGNATURE` may only make the check stricter than the build
 * default or keep it: an environment variable must not be a way to switch an
 * enforcing build off.
 */
export function resolveReleaseSignatureMode(
  env: string | undefined,
  buildDefault: ReleaseSignatureMode = DEFAULT_RELEASE_SIGNATURE_MODE,
): ReleaseSignatureMode {
  const requested = env?.trim().toLowerCase();
  if (requested === "enforce") return "enforce";
  if (buildDefault === "enforce") return "enforce";
  if (requested === "report" || requested === "off") return requested;
  return buildDefault;
}

/** May the updater go on (download, install) with this check result? */
export function isUpdateAllowed(
  mode: ReleaseSignatureMode,
  result: ReleaseSignatureResult<unknown> | null,
): boolean {
  if (mode !== "enforce") return true;
  return result !== null && result.ok;
}
