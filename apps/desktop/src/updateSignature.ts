/**
 * Uno Work's own signature on desktop updates.
 *
 * electron-updater trusts TLS to the download host and, at install time, the
 * platform's code signature. This adds a check that depends on neither: every
 * release carries a manifest signed with our hash-based release key
 * (`@t3tools/shared/releaseSignature`), and the app compares what the updater
 * is about to install with that manifest.
 *
 * First rollout step is "report": the check runs and its result goes to the
 * log, the update goes on either way. "enforce" stops an update that is not
 * confirmed as ours. See `resolveReleaseSignatureMode`.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import * as Path from "node:path";

import {
  RELEASE_MANIFEST_FILE,
  RELEASE_MANIFEST_MAX_BYTES,
  RELEASE_MANIFEST_SIGNATURE_FILE,
  RELEASE_PUBLIC_KEYS,
  RELEASE_SIGNATURE_MAX_BYTES,
  checkDownloadedFile,
  checkNotRollback,
  checkOfferedUpdate,
  compareVersions,
  isUpdateAllowed,
  raisedFloor,
  verifyReleaseManifest,
  type ReleaseManifest,
  type ReleaseSignatureMode,
  type ReleaseSignatureResult,
} from "@t3tools/shared/releaseSignature";

const FETCH_TIMEOUT_MS = 20_000;

/** Where the updater reads releases from (app-update.yml or the mock server). */
export type UpdateFeed =
  | { readonly provider: "github"; readonly owner: string; readonly repo: string }
  | { readonly provider: "generic"; readonly url: string };

export function updateFeedFromConfig(
  config: Readonly<Record<string, string>> | null,
  mockUrl: string | null,
): UpdateFeed | null {
  if (mockUrl) return { provider: "generic", url: mockUrl };
  if (config?.provider === "github" && config.owner && config.repo) {
    return { provider: "github", owner: config.owner, repo: config.repo };
  }
  if (config?.provider === "generic" && config.url) {
    return { provider: "generic", url: config.url };
  }
  return null;
}

/** The folder of a release's files: the signed manifest lies next to the installers. */
export function releaseAssetBaseUrl(
  feed: UpdateFeed,
  release: { readonly version: string; readonly tag?: string | undefined },
): string {
  if (feed.provider === "generic") return `${feed.url.replace(/\/+$/, "")}/`;
  const tag = release.tag?.trim() || `v${release.version}`;
  return `https://github.com/${feed.owner}/${feed.repo}/releases/download/${encodeURIComponent(tag)}/`;
}

/** `Uno-Work-1.2.3-arm64.zip` out of whatever the feed calls the file. */
export function updateFileName(url: string): string {
  const withoutQuery = url.split(/[?#]/, 1)[0] ?? "";
  const last = withoutQuery.slice(withoutQuery.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

export type FetchLike = (
  url: string,
  init: { readonly signal: AbortSignal; readonly redirect: "follow" },
) => Promise<{
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

type Downloaded =
  | { readonly kind: "ok"; readonly bytes: Uint8Array }
  | { readonly kind: "missing" }
  | { readonly kind: "failed"; readonly detail: string };

async function download(fetchImpl: FetchLike, url: string, maxBytes: number): Promise<Downloaded> {
  try {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: "follow",
    });
    if (response.status === 404) return { kind: "missing" };
    if (response.status !== 200)
      return { kind: "failed", detail: `${url} answered ${response.status}` };
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > maxBytes) return { kind: "failed", detail: `${url} is larger than expected` };
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > maxBytes)
      return { kind: "failed", detail: `${url} is larger than expected` };
    return { kind: "ok", bytes };
  } catch (error) {
    return {
      kind: "failed",
      detail: `${url}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Downloads the manifest and its signature and checks the signature. */
export async function fetchVerifiedManifest(input: {
  readonly baseUrl: string;
  readonly fetch: FetchLike;
  readonly publicKeys?: readonly string[];
}): Promise<ReleaseSignatureResult<ReleaseManifest>> {
  // Nothing to check with: say so without asking the network.
  if ((input.publicKeys ?? RELEASE_PUBLIC_KEYS).length === 0) {
    return verifyReleaseManifest({ manifest: null, signature: null, publicKeys: [] });
  }
  const [manifest, signature] = await Promise.all([
    download(input.fetch, input.baseUrl + RELEASE_MANIFEST_FILE, RELEASE_MANIFEST_MAX_BYTES),
    download(
      input.fetch,
      input.baseUrl + RELEASE_MANIFEST_SIGNATURE_FILE,
      RELEASE_SIGNATURE_MAX_BYTES,
    ),
  ]);
  for (const part of [manifest, signature]) {
    if (part.kind === "failed") return { ok: false, reason: "unavailable", detail: part.detail };
  }
  return verifyReleaseManifest({
    manifest: manifest.kind === "ok" ? manifest.bytes : null,
    signature: signature.kind === "ok" ? Buffer.from(signature.bytes).toString("utf8") : null,
    ...(input.publicKeys ? { publicKeys: input.publicKeys } : {}),
  });
}

export async function sha512OfFile(path: string): Promise<{ sha512: string; size: number }> {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return { sha512: hash.digest("base64"), size: (await stat(path)).size };
}

/**
 * Where the app remembers the highest `minVersion` it has seen in a signed
 * manifest: releases below it are withdrawn and are not installed again.
 */
export interface ReleaseFloorStore {
  readonly read: () => Promise<string | null>;
  readonly write: (version: string) => Promise<void>;
}

/** The floor in a small file of the app's own data folder. */
export function fileReleaseFloorStore(path: string): ReleaseFloorStore {
  return {
    read: async () => {
      let text: string;
      try {
        text = await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      const floor = (JSON.parse(text) as { minVersion?: unknown }).minVersion;
      // A file that is there but unreadable is an error, not "no floor":
      // forgetting it silently would let withdrawn releases back in.
      if (typeof floor !== "string" || compareVersions(floor, floor) === null) {
        throw new Error(`${path} does not hold a version`);
      }
      return floor;
    },
    write: async (version) => {
      await mkdir(Path.dirname(path), { recursive: true });
      const temp = `${path}.${process.pid}.tmp`;
      await writeFile(temp, `${JSON.stringify({ minVersion: version })}\n`, { mode: 0o600 });
      await rename(temp, path);
    },
  };
}

/** What the updater says it found (electron-updater's UpdateInfo, the part we read). */
export interface OfferedUpdateInfo {
  readonly version: string;
  readonly tag?: string | undefined;
  readonly files: readonly { readonly url: string; readonly sha512: string }[];
  /**
   * The app itself asked for an older version (a switch from nightly back to
   * stable): "older than installed" is then not a rollback.
   */
  readonly downgradeAllowed?: boolean | undefined;
}

interface CheckedUpdate {
  readonly version: string;
  /** Signature and "is this the listed update" — before the download. */
  readonly offer: Promise<ReleaseSignatureResult<ReleaseManifest>>;
  /** The downloaded file against the manifest — before the install. */
  download: Promise<ReleaseSignatureResult<unknown>> | null;
}

interface UpdateSignatureOptions {
  readonly mode: ReleaseSignatureMode;
  readonly feed: UpdateFeed | null;
  readonly fetch: FetchLike;
  readonly log: (level: "info" | "warn", message: string) => void;
  readonly publicKeys?: readonly string[];
  readonly hashFile?: typeof sha512OfFile;
  /** The version of the running app: an update below it is a rollback. */
  readonly installedVersion: string;
  /** Absent: nothing is remembered between runs, only the installed version counts. */
  readonly floor?: ReleaseFloorStore;
}

/**
 * One instance per app run. `onUpdateAvailable` and `onUpdateDownloaded` are
 * called from the updater's events; `mayDownload` and `mayInstall` are asked
 * before the two steps and answer "yes" unless the mode is "enforce".
 */
export class UpdateSignatureCheck {
  private current: CheckedUpdate | null = null;

  private readonly options: UpdateSignatureOptions;

  constructor(options: UpdateSignatureOptions) {
    this.options = options;
  }

  get mode(): ReleaseSignatureMode {
    return this.options.mode;
  }

  onUpdateAvailable(info: OfferedUpdateInfo): void {
    if (this.options.mode === "off") return;
    const offer = this.checkOffer(info);
    this.current = { version: info.version, offer, download: null };
    void offer.then((result) => this.report(`update ${info.version}`, result));
  }

  private async checkOffer(
    info: OfferedUpdateInfo,
  ): Promise<ReleaseSignatureResult<ReleaseManifest>> {
    if (!this.options.feed) {
      return { ok: false, reason: "unavailable", detail: "this build has no update feed to ask" };
    }
    const verified = await fetchVerifiedManifest({
      baseUrl: releaseAssetBaseUrl(this.options.feed, info),
      fetch: this.options.fetch,
      ...(this.options.publicKeys ? { publicKeys: this.options.publicKeys } : {}),
    });
    if (!verified.ok) return verified;
    const offered = checkOfferedUpdate(verified.value, {
      version: info.version,
      files: info.files.map((file) => ({ name: updateFileName(file.url), sha512: file.sha512 })),
    });
    if (!offered.ok) return offered;
    const fresh = await this.checkRollback(verified.value, info.downgradeAllowed === true);
    return fresh.ok ? verified : fresh;
  }

  /**
   * The signed release must not be older than this app or withdrawn. What the
   * manifest withdraws is remembered first: it stays withdrawn even if this
   * update is never installed.
   */
  private async checkRollback(
    manifest: ReleaseManifest,
    downgradeAllowed: boolean,
  ): Promise<ReleaseSignatureResult<true>> {
    let floor: string | null = null;
    try {
      floor = (await this.options.floor?.read()) ?? null;
      const raised = raisedFloor(manifest, floor);
      if (raised !== null && raised !== floor) await this.options.floor?.write(raised);
    } catch (error) {
      return {
        ok: false,
        reason: "rollback",
        detail: `the record of withdrawn releases could not be used: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return checkNotRollback(manifest, {
      version: this.options.installedVersion,
      floor,
      downgradeAllowed,
    });
  }

  onUpdateDownloaded(downloaded: {
    readonly version: string;
    readonly downloadedFile: string;
  }): void {
    const current = this.current;
    if (this.options.mode === "off" || !current || current.version !== downloaded.version) return;
    const check = this.checkDownload(current, downloaded.downloadedFile);
    current.download = check;
    void check.then((result) => this.report(`downloaded update ${downloaded.version}`, result));
  }

  private async checkDownload(
    current: CheckedUpdate,
    downloadedFile: string,
  ): Promise<ReleaseSignatureResult<unknown>> {
    const offer = await current.offer;
    if (!offer.ok) return offer;
    try {
      const hashed = await (this.options.hashFile ?? sha512OfFile)(downloadedFile);
      return checkDownloadedFile(offer.value, { name: Path.basename(downloadedFile), ...hashed });
    } catch (error) {
      return {
        ok: false,
        reason: "mismatch",
        detail: `could not read the downloaded update: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  /** Before the download: is the offered update the signed one? */
  async mayDownload(version: string): Promise<{ allowed: boolean; detail: string }> {
    if (this.options.mode !== "enforce") return { allowed: true, detail: "" };
    const result = this.current?.version === version ? await this.current.offer : null;
    return this.verdict(result);
  }

  /** Before the install: is the downloaded file the signed one? */
  async mayInstall(version: string): Promise<{ allowed: boolean; detail: string }> {
    if (this.options.mode !== "enforce") return { allowed: true, detail: "" };
    return this.verdict(this.current?.version === version ? await this.current.download : null);
  }

  private verdict(result: ReleaseSignatureResult<unknown> | null) {
    const allowed = isUpdateAllowed(this.options.mode, result);
    const detail = allowed
      ? ""
      : `This update could not be confirmed as coming from Uno, so it was not installed (${
          result && !result.ok ? result.detail : "it was not checked"
        }).`;
    return { allowed, detail };
  }

  private report(what: string, result: ReleaseSignatureResult<unknown>): void {
    if (result.ok) {
      this.options.log("info", `Release signature: ${what} is signed by Uno.`);
      return;
    }
    const consequence =
      this.options.mode === "enforce" ? "it will not be installed" : "report mode, not blocking";
    this.options.log(
      "warn",
      `Release signature: ${what} is not confirmed (${result.reason}: ${result.detail}); ${consequence}.`,
    );
  }
}
