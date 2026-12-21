/**
 * Interface over the air: on-disk cache of verified UI versions and the
 * startup choice between a cached version and the one built into the app.
 *
 * Layout under `<root>` (the app's data dir + `/ui-ota`):
 *   state.json                 { floorSerial, bad[], active?, previous? }
 *   versions/<serial>/         the files + manifest.json + signatures.json
 *   staging-<serial>-<rand>/   download in progress (removed on failure/start)
 *
 * A cached version is used only if, at THIS launch: both signatures verify,
 * the manifest parses, serial >= floor, it is not marked bad, it runs on this
 * shell and daemon, and every listed file has the listed size and SHA-256.
 * Otherwise the built-in UI is used. Nothing here shows UI to the person.
 */
import * as FS from "node:fs";
import * as Path from "node:path";
import * as Crypto from "node:crypto";

import {
  acceptNewUiManifest,
  incompatibilityReason,
  parseUiManifest,
  sha256Hex,
  type UiManifest,
  type UiPublicKeys,
  type UiRuntimeEnvironment,
  type UiSignatures,
  UiOtaError,
  verifyUiManifestSignatures,
} from "./manifest.ts";

export interface UiOtaState {
  readonly floorSerial: number;
  readonly bad: ReadonlyArray<number>;
  /**
   * serial → "<manifest sha256>:<key set fingerprint>" of the manifest bytes
   * whose signatures were verified at install. A shell with other keys
   * (revoked key) does not trust these records.
   */
  readonly verified?: Readonly<Record<string, string>>;
  /** Versions that already mounted once; only unproven versions can be marked bad. */
  readonly proven?: ReadonlyArray<number>;
  /** Consecutive failed loads of an unproven version. */
  readonly failStreak?: { readonly serial: number; readonly count: number };
  readonly active?: number;
  readonly previous?: number;
}

const EMPTY_STATE: UiOtaState = { floorSerial: 0, bad: [] };
const SERIAL_DIR_RE = /^\d{14}$/;

export function readUiOtaState(root: string): UiOtaState {
  try {
    const raw = JSON.parse(FS.readFileSync(Path.join(root, "state.json"), "utf8")) as Record<
      string,
      unknown
    >;
    const num = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : undefined);
    return {
      floorSerial: num(raw.floorSerial) ?? 0,
      bad: Array.isArray(raw.bad) ? raw.bad.filter((x): x is number => num(x) !== undefined) : [],
      ...(raw.verified && typeof raw.verified === "object" && !Array.isArray(raw.verified)
        ? {
            verified: Object.fromEntries(
              Object.entries(raw.verified as Record<string, unknown>).filter(
                (e): e is [string, string] => typeof e[1] === "string",
              ),
            ),
          }
        : {}),
      ...(num(raw.active) !== undefined ? { active: num(raw.active) as number } : {}),
      ...(num(raw.previous) !== undefined ? { previous: num(raw.previous) as number } : {}),
      ...(Array.isArray(raw.proven)
        ? { proven: raw.proven.filter((x): x is number => num(x) !== undefined).slice(-20) }
        : {}),
      ...parseFailStreak(raw.failStreak, num),
    };
  } catch {
    return EMPTY_STATE;
  }
}

function parseFailStreak(
  value: unknown,
  num: (v: unknown) => number | undefined,
): { failStreak?: { serial: number; count: number } } {
  if (!value || typeof value !== "object") return {};
  const v = value as Record<string, unknown>;
  const serial = num(v.serial);
  const count = num(v.count);
  return serial !== undefined && count !== undefined ? { failStreak: { serial, count } } : {};
}

/** Never throws: a full disk must not stop the app (the choice falls back to built-in). */
export function writeUiOtaState(root: string, state: UiOtaState): boolean {
  try {
    writeUiOtaStateStrict(root, state);
    return true;
  } catch {
    return false;
  }
}

function writeUiOtaStateStrict(root: string, state: UiOtaState): void {
  FS.mkdirSync(root, { recursive: true });
  const tmp = Path.join(root, `state.json.${process.pid}.${Crypto.randomUUID()}`);
  FS.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  FS.renameSync(tmp, Path.join(root, "state.json"));
}

/** The floor only goes up. */
export function raiseFloor(state: UiOtaState, minSerial: number): UiOtaState {
  return minSerial > state.floorSerial ? { ...state, floorSerial: minSerial } : state;
}

export function markUiVersionBad(state: UiOtaState, serial: number): UiOtaState {
  if (state.bad.includes(serial)) return state;
  const bad = [...state.bad, serial].slice(-50);
  const next: UiOtaState = { ...state, bad };
  if (state.active === serial) {
    const { active: _drop, ...rest } = next;
    return rest;
  }
  return next;
}

export function uiKeysFingerprint(keys: UiPublicKeys): string {
  return Crypto.createHash("sha256")
    .update(JSON.stringify([keys.primary, keys.reserve]))
    .digest("hex")
    .slice(0, 16);
}

function verifiedRecord(manifestBytes: Uint8Array, keys: UiPublicKeys): string {
  return `${sha256Hex(manifestBytes)}:${uiKeysFingerprint(keys)}`;
}

function withVerified(root: string, state: UiOtaState, serial: number, record: string): UiOtaState {
  return {
    ...state,
    verified: { ...pruneVerified(state.verified, root), [String(serial)]: record },
  };
}

export function versionDir(root: string, serial: number): string {
  return Path.join(root, "versions", String(serial));
}

function readFileWithin(dir: string, rel: string): Buffer {
  const full = Path.resolve(dir, ...rel.split("/"));
  if (!full.startsWith(`${Path.resolve(dir)}${Path.sep}`)) {
    throw new UiOtaError("file-mismatch", `path escapes the version dir: ${rel}`);
  }
  const st = FS.lstatSync(full);
  if (!st.isFile()) throw new UiOtaError("file-mismatch", `${rel} is not a regular file`);
  return FS.readFileSync(full);
}

export type CachedVersionCheck =
  | { readonly ok: true; readonly manifest: UiManifest; readonly dir: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Re-check of one cached version before use. At launch (`verifySignatures:
 * false`) the signatures are NOT re-run (SLH-DSA in JS costs ~0.4 s): instead
 * the manifest bytes must be exactly the ones verified at install (hash kept in
 * state). Every file is hashed every time.
 */
export function checkCachedUiVersion(input: {
  readonly root: string;
  readonly serial: number;
  readonly keys: UiPublicKeys;
  readonly state: UiOtaState;
  readonly env: UiRuntimeEnvironment;
  readonly verifySignatures?: boolean;
}): CachedVersionCheck {
  const dir = versionDir(input.root, input.serial);
  try {
    if (input.state.bad.includes(input.serial)) return { ok: false, reason: "marked bad" };
    const manifestBytes = new Uint8Array(FS.readFileSync(Path.join(dir, "manifest.json")));
    if (input.verifySignatures ?? true) {
      const sigs = JSON.parse(
        FS.readFileSync(Path.join(dir, "signatures.json"), "utf8"),
      ) as UiSignatures;
      verifyUiManifestSignatures(input.keys, manifestBytes, {
        slhdsa: String(sigs.slhdsa ?? ""),
        ed25519: String(sigs.ed25519 ?? ""),
      });
    } else if (
      input.state.verified?.[String(input.serial)] !== verifiedRecord(manifestBytes, input.keys)
    ) {
      return { ok: false, reason: "manifest is not the one verified at install" };
    }
    const manifest = parseUiManifest(manifestBytes);
    if (manifest.serial !== input.serial) return { ok: false, reason: "serial does not match dir" };
    if (manifest.serial < input.state.floorSerial) return { ok: false, reason: "below floor" };
    const why = incompatibilityReason(manifest, input.env);
    if (why) return { ok: false, reason: why };
    for (const file of manifest.files) {
      const data = readFileWithin(dir, file.path);
      if (data.length !== file.size || sha256Hex(data) !== file.sha256) {
        return { ok: false, reason: `${file.path} does not match the manifest` };
      }
    }
    return { ok: true, manifest, dir };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Serial of the UI built into the app (its unsigned manifest.json), 0 if absent. */
export function readBuiltinUiSerial(builtinDir: string): number {
  try {
    const raw = JSON.parse(FS.readFileSync(Path.join(builtinDir, "manifest.json"), "utf8")) as {
      serial?: unknown;
    };
    return typeof raw.serial === "number" && Number.isSafeInteger(raw.serial) ? raw.serial : 0;
  } catch {
    return 0;
  }
}

export interface UiRootChoice {
  readonly source: "builtin" | "cache";
  readonly dir: string;
  readonly serial: number;
  readonly version?: string;
  /** Why a cached version was skipped (log only). */
  readonly skipped: ReadonlyArray<string>;
}

/**
 * Startup choice. Safe mode → built-in. Otherwise the newest cached version
 * that passes `checkCachedUiVersion` and is newer than the built-in one.
 */
export function chooseUiRoot(input: {
  readonly root: string;
  readonly builtinDir: string;
  readonly keys: UiPublicKeys;
  readonly env: UiRuntimeEnvironment;
  readonly safeMode: boolean;
}): UiRootChoice {
  const builtinSerial = readBuiltinUiSerial(input.builtinDir);
  const builtin: UiRootChoice = {
    source: "builtin",
    dir: input.builtinDir,
    serial: builtinSerial,
    skipped: [],
  };
  if (input.safeMode) return { ...builtin, skipped: ["safe mode"] };
  const state = readUiOtaState(input.root);
  const skipped: string[] = [];
  let serials: number[] = [];
  try {
    serials = FS.readdirSync(Path.join(input.root, "versions"))
      .filter((n) => SERIAL_DIR_RE.test(n))
      .map(Number)
      .toSorted((a, b) => b - a);
  } catch {
    return builtin;
  }
  for (const serial of serials) {
    if (serial <= builtinSerial) {
      skipped.push(`${serial}: not newer than built-in ${builtinSerial}`);
      continue;
    }
    const check = checkCachedUiVersion({
      root: input.root,
      serial,
      keys: input.keys,
      state,
      env: input.env,
      verifySignatures: false,
    });
    if (check.ok) {
      return {
        source: "cache",
        dir: check.dir,
        serial,
        version: check.manifest.version,
        skipped,
      };
    }
    skipped.push(`${serial}: ${check.reason}`);
  }
  return { ...builtin, skipped };
}

export type FetchBlob = (sha256: string, expectedSize: number) => Promise<Uint8Array>;

/**
 * Install a new version: every check of `acceptNewUiManifest` BEFORE any
 * download, then each missing file by hash (reusing identical files from other
 * cached versions), each verified, into a staging dir that is renamed into
 * place only when complete. Returns the installed manifest.
 */
export async function installUiVersion(input: {
  readonly root: string;
  readonly keys: UiPublicKeys;
  readonly manifestBytes: Uint8Array;
  readonly sigs: UiSignatures;
  readonly env: UiRuntimeEnvironment;
  readonly now: Date;
  readonly fetchBlob: FetchBlob;
}): Promise<UiManifest> {
  const state = readUiOtaState(input.root);
  const manifest = acceptNewUiManifest({
    keys: input.keys,
    manifestBytes: input.manifestBytes,
    sigs: input.sigs,
    floorSerial: state.floorSerial,
    env: input.env,
    now: input.now,
  });
  if (state.bad.includes(manifest.serial)) {
    throw new UiOtaError(
      "manifest-invalid",
      `UI ${manifest.version} is marked bad on this computer`,
    );
  }
  const finalDir = versionDir(input.root, manifest.serial);
  if (FS.existsSync(finalDir)) {
    const check = checkCachedUiVersion({
      root: input.root,
      serial: manifest.serial,
      keys: input.keys,
      state,
      env: input.env,
    });
    if (check.ok) {
      // Survived a crash between rename and the state write: record it now.
      const st = raiseFloor(readUiOtaState(input.root), manifest.min_serial);
      writeUiOtaState(
        input.root,
        withVerified(
          input.root,
          st,
          manifest.serial,
          verifiedRecord(input.manifestBytes, input.keys),
        ),
      );
      return manifest;
    }
    FS.rmSync(finalDir, { recursive: true, force: true });
  }
  const known = indexCachedFiles(input.root);
  const staging = Path.join(input.root, `staging-${manifest.serial}-${Crypto.randomUUID()}`);
  FS.mkdirSync(staging, { recursive: true });
  try {
    for (const file of manifest.files) {
      let data: Uint8Array | null = null;
      const local = known.get(file.sha256);
      if (local) {
        try {
          const buf = FS.readFileSync(local);
          if (buf.length === file.size && sha256Hex(buf) === file.sha256) data = buf;
        } catch {
          data = null;
        }
      }
      if (!data) {
        data = await input.fetchBlob(file.sha256, file.size);
        if (data.length !== file.size || sha256Hex(data) !== file.sha256) {
          throw new UiOtaError("file-mismatch", `${file.path} downloaded with the wrong content`);
        }
      }
      const target = Path.join(staging, ...file.path.split("/"));
      FS.mkdirSync(Path.dirname(target), { recursive: true });
      FS.writeFileSync(target, data);
    }
    FS.writeFileSync(Path.join(staging, "manifest.json"), input.manifestBytes);
    FS.writeFileSync(Path.join(staging, "signatures.json"), `${JSON.stringify(input.sigs)}\n`);
    FS.mkdirSync(Path.dirname(finalDir), { recursive: true });
    FS.renameSync(staging, finalDir);
  } catch (error) {
    FS.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  const after = raiseFloor(readUiOtaState(input.root), manifest.min_serial);
  if (
    !writeUiOtaState(
      input.root,
      withVerified(
        input.root,
        after,
        manifest.serial,
        verifiedRecord(input.manifestBytes, input.keys),
      ),
    )
  ) {
    throw new UiOtaError("download-failed", "could not record the verified UI version");
  }
  return manifest;
}

function pruneVerified(
  verified: Readonly<Record<string, string>> | undefined,
  root: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [serial, hash] of Object.entries(verified ?? {})) {
    if (FS.existsSync(versionDir(root, Number(serial)))) out[serial] = hash;
  }
  return out;
}

function indexCachedFiles(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const versionsDir = Path.join(root, "versions");
  let serials: string[] = [];
  try {
    serials = FS.readdirSync(versionsDir).filter((n) => SERIAL_DIR_RE.test(n));
  } catch {
    return out;
  }
  for (const s of serials) {
    try {
      const m = parseUiManifest(
        new Uint8Array(FS.readFileSync(Path.join(versionsDir, s, "manifest.json"))),
      );
      for (const f of m.files) out.set(f.sha256, Path.join(versionsDir, s, ...f.path.split("/")));
    } catch {
      // a broken version is simply not reused
    }
  }
  return out;
}

/** Record which version this launch uses; remember the previous good one. */
export function recordActiveUiVersion(root: string, serial: number | undefined): void {
  const state = readUiOtaState(root);
  if (state.active === serial) return;
  const { active: _a, previous: _p, ...rest } = state;
  writeUiOtaState(root, {
    ...rest,
    ...(serial !== undefined ? { active: serial } : {}),
    ...(state.active !== undefined ? { previous: state.active } : {}),
  });
}

/**
 * Remove staging leftovers and versions other than the newest `keep` good
 * ones plus the active and previous. Never throws.
 */
export function pruneUiCache(root: string, keep = 2): void {
  try {
    for (const name of FS.readdirSync(root)) {
      if (name.startsWith("staging-"))
        FS.rmSync(Path.join(root, name), { recursive: true, force: true });
    }
    const state = readUiOtaState(root);
    const versionsDir = Path.join(root, "versions");
    const serials = FS.readdirSync(versionsDir)
      .filter((n) => SERIAL_DIR_RE.test(n))
      .map(Number)
      .toSorted((a, b) => b - a);
    const keepSet = new Set<number>(serials.filter((s) => !state.bad.includes(s)).slice(0, keep));
    if (state.active !== undefined) keepSet.add(state.active);
    if (state.previous !== undefined) keepSet.add(state.previous);
    for (const s of serials) {
      if (!keepSet.has(s))
        FS.rmSync(Path.join(versionsDir, String(s)), { recursive: true, force: true });
    }
  } catch {
    // best effort
  }
}

/**
 * `<root>/current` → the cached UI dir the daemon serves. `null` (the built-in
 * UI) removes the pointer: the daemon then serves its own built-in copy. The
 * built-in UI is never a link target — in a packaged app it sits inside
 * app.asar, which the OS cannot follow (only Electron's fs can read it).
 * Swapped atomically (new link + rename); on Windows a junction (no admin
 * rights needed).
 */
export function pointUiCurrent(root: string, targetDir: string | null): string {
  FS.mkdirSync(root, { recursive: true });
  const link = Path.join(root, "current");
  if (targetDir === null) {
    removeUiPointer(link);
    return link;
  }
  const tmp = Path.join(root, `current.new-${Crypto.randomUUID()}`);
  FS.symlinkSync(Path.resolve(targetDir), tmp, process.platform === "win32" ? "junction" : "dir");
  try {
    FS.renameSync(tmp, link);
  } catch {
    // Windows: rename over an existing junction fails — swap in two steps.
    removeUiPointer(link);
    FS.renameSync(tmp, link);
  }
  return link;
}

/** Removes the link itself, never the version it points to (Windows junctions too). */
function removeUiPointer(link: string): void {
  try {
    FS.unlinkSync(link);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    // Windows reports a junction as a directory: rmdir drops the junction only.
    FS.rmdirSync(link);
  }
}

/** The pointer target for a choice: a cached version dir, or null for the built-in UI. */
export function uiPointerTarget(choice: {
  readonly source: string;
  readonly dir: string;
}): string | null {
  return choice.source === "cache" ? choice.dir : null;
}

/**
 * Is the page that just mounted the build in `dir`? `entrySrc` is the src of
 * the page's module script (hashed per build). Unknown (no src, unreadable
 * index.html) counts as yes; a different build counts as no.
 */
export function pageIsFromUiDir(dir: string, entrySrc: string): boolean {
  if (!entrySrc) return true;
  try {
    return FS.readFileSync(Path.join(dir, "index.html"), "utf8").includes(entrySrc);
  } catch {
    return true;
  }
}

export function uiCurrentTarget(root: string): string | null {
  try {
    return FS.readlinkSync(Path.join(root, "current"));
  } catch {
    return null;
  }
}

export type UiLoadVerdict = "proven" | "retry" | "bad" | "ignored";

/**
 * One load of the main window finished. Only versions that never mounted can
 * be condemned, and only after two failed loads in a row.
 */
export function recordUiLoad(root: string, serial: number, mounted: boolean): UiLoadVerdict {
  const state = readUiOtaState(root);
  const proven = state.proven ?? [];
  if (mounted) {
    if (!proven.includes(serial) || state.failStreak) {
      const { failStreak: _f, ...rest } = state;
      writeUiOtaState(root, {
        ...rest,
        proven: [...proven.filter((s) => s !== serial), serial].slice(-20),
      });
    }
    return "proven";
  }
  if (proven.includes(serial)) return "ignored";
  const count = state.failStreak?.serial === serial ? state.failStreak.count + 1 : 1;
  if (count >= 2) {
    const { failStreak: _f, ...rest } = markUiVersionBad(state, serial);
    writeUiOtaState(root, rest);
    return "bad";
  }
  writeUiOtaState(root, { ...state, failStreak: { serial, count } });
  return "retry";
}
