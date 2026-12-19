import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";

const syncSleepView = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(syncSleepView, 0, 0, ms);
}

function sleepAsync(ms) {
  return new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
  });
}

export function listAllProcesses() {
  if (process.platform === "win32") {
    try {
      const output = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress",
        ],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          maxBuffer: 16 * 1024 * 1024,
          timeout: 10_000,
        },
      ).trim();
      if (!output) return [];
      const parsed = JSON.parse(output);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      return items
        .filter((item) => item && typeof item.ProcessId === "number")
        .map((item) => ({
          pid: item.ProcessId,
          ppid: typeof item.ParentProcessId === "number" ? item.ParentProcessId : 0,
          args: typeof item.CommandLine === "string" ? item.CommandLine : "",
        }));
    } catch {
      return [];
    }
  }
  try {
    const output = execFileSync("ps", ["-eo", "pid=,ppid=,args="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    });
    const rows = [];
    for (const line of output.split("\n")) {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      if (!match) continue;
      rows.push({
        pid: Number.parseInt(match[1], 10),
        ppid: Number.parseInt(match[2], 10),
        args: match[3],
      });
    }
    return rows;
  } catch {
    return [];
  }
}

export function listDescendantProcesses(rootPid) {
  if (!Number.isInteger(rootPid) || rootPid <= 0) {
    return [];
  }
  const all = listAllProcesses();
  const childrenByPpid = new Map();
  for (const row of all) {
    let list = childrenByPpid.get(row.ppid);
    if (!list) {
      list = [];
      childrenByPpid.set(row.ppid, list);
    }
    list.push(row);
  }
  const descendants = [];
  const queue = [rootPid];
  const seen = new Set([rootPid]);
  while (queue.length > 0) {
    const current = queue.shift();
    const children = childrenByPpid.get(current) ?? [];
    for (const child of children) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      descendants.push(child);
      queue.push(child.pid);
    }
  }
  return descendants;
}

export function inspectChildProcesses(electronPid) {
  const descendants = listDescendantProcesses(electronPid);
  const normalizeArgs = (args) => args.replaceAll("\\", "/");
  const releaseServers = descendants.filter((proc) =>
    normalizeArgs(proc.args).includes("apps/server/dist/bin.mjs"),
  );
  const uno2Servers = descendants.filter((proc) =>
    normalizeArgs(proc.args).includes("apps/server2/dist/bin.mjs"),
  );
  const hotkeyHelpers = descendants.filter((proc) =>
    normalizeArgs(proc.args).includes("uno-hotkey-helper"),
  );
  const renderers = descendants.filter((proc) => proc.args.includes("--type=renderer"));
  return { descendants, releaseServers, uno2Servers, hotkeyHelpers, renderers };
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function forceKillProcessTree(rootPid) {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return;
  if (process.platform === "win32") {
    const descendants = listDescendantProcesses(rootPid).map((proc) => proc.pid);
    try {
      execFileSync("taskkill", ["/PID", String(rootPid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 10_000,
      });
    } catch {
      // Already exited.
    }
    for (const pid of descendants) {
      if (!isPidAlive(pid)) continue;
      try {
        execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          timeout: 10_000,
        });
      } catch {
        // Already exited.
      }
    }
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline && [rootPid, ...descendants].some((pid) => isPidAlive(pid))) {
      sleepSync(100);
    }
    return;
  }
  const pids = [...listDescendantProcesses(rootPid).map((proc) => proc.pid), rootPid];
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already exited.
    }
  }
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline && pids.some((pid) => isPidAlive(pid))) {
    sleepSync(100);
  }
  for (const pid of pids) {
    if (!isPidAlive(pid)) continue;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
}

/**
 * Sends SIGKILL immediately (never SIGTERM) to the main Electron process and
 * every descendant so clean shutdown handlers (`will-quit`, `SIGTERM`) cannot
 * run — reproducing a crash or forced termination.
 */
export function hardKillProcessTree(rootPid) {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return;
  if (process.platform === "win32") {
    forceKillProcessTree(rootPid);
    return;
  }
  const pids = [rootPid, ...listDescendantProcesses(rootPid).map((proc) => proc.pid)];
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline && pids.some((pid) => isPidAlive(pid))) {
    sleepSync(50);
  }
}

/**
 * Cleanly stops an Electron main process via SIGTERM (or WM_CLOSE on Windows)
 * so `main.ts`'s shutdown handler clears `uno2-starting` and stops its backend
 * child, escalating to `forceKillProcessTree` only if it fails to exit in time.
 */
export async function gracefulStopRelaunchedProcess(rootPid, activeRelaunchedPids) {
  activeRelaunchedPids?.delete(rootPid);
  if (!isPidAlive(rootPid)) return;
  if (process.platform === "win32") {
    const startedAt = Date.now();
    const deadline = startedAt + 10_000;
    while (Date.now() < deadline && isPidAlive(rootPid)) {
      try {
        execFileSync("taskkill", ["/PID", String(rootPid)], {
          stdio: "ignore",
          timeout: 5_000,
        });
      } catch {
        // Window may not be ready yet or process already exited.
      }
      await sleepAsync(400);
    }
    const childDeadline = Date.now() + 2_000;
    while (Date.now() < childDeadline && listDescendantProcesses(rootPid).length > 0) {
      await sleepAsync(200);
    }
    if (isPidAlive(rootPid) || listDescendantProcesses(rootPid).length > 0) {
      console.warn(
        `[uno2-electron-e2e] gracefulStopRelaunchedProcess: pid=${rootPid} did not exit cleanly on WM_CLOSE after ${Date.now() - startedAt}ms; escalating to forceKillProcessTree`,
      );
      forceKillProcessTree(rootPid);
    } else {
      console.log(
        `[uno2-electron-e2e] gracefulStopRelaunchedProcess: pid=${rootPid} exited cleanly on WM_CLOSE in ${Date.now() - startedAt}ms`,
      );
    }
    return;
  }
  try {
    process.kill(rootPid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline && isPidAlive(rootPid)) {
    await sleepAsync(150);
  }
  if (isPidAlive(rootPid) || listDescendantProcesses(rootPid).length > 0) {
    forceKillProcessTree(rootPid);
  }
}

export function sweepOrphanedE2EProcesses(markers = ["uno2e2e-", "broken-packaged-"]) {
  const selfPid = process.pid;
  const all = listAllProcesses();
  for (const proc of all) {
    if (proc.pid === selfPid) continue;
    const normalized = proc.args.replaceAll("\\", "/");
    if (markers.some((m) => normalized.includes(m))) {
      forceKillProcessTree(proc.pid);
    }
  }
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function toPosixPath(value) {
  return value.replaceAll("\\", "/");
}

export function parsePackagedExecutableArg(argv, env = process.env) {
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--executable-path" && argv[i + 1]) return argv[i + 1];
    if (arg.startsWith("--executable-path=")) return arg.slice("--executable-path=".length);
  }
  return env.UNO2_E2E_EXECUTABLE_PATH?.trim() || null;
}

export function createTempBrokenServer2AppRoot(repoRoot, tempRoot, { drainFd3 }) {
  const appRoot = join(tempRoot, drainFd3 ? "broken-app-root-after-fd3" : "broken-app-root-no-fd3");
  mkdirSync(join(appRoot, "apps", "desktop"), { recursive: true });
  mkdirSync(join(appRoot, "apps", "server2", "dist"), { recursive: true });

  symlinkSync(join(repoRoot, "package.json"), join(appRoot, "package.json"));
  symlinkSync(join(repoRoot, "node_modules"), join(appRoot, "node_modules"));
  symlinkSync(join(repoRoot, "apps", "server"), join(appRoot, "apps", "server"));
  symlinkSync(join(repoRoot, "apps", "web"), join(appRoot, "apps", "web"));
  if (existsSync(join(repoRoot, "packages"))) {
    symlinkSync(join(repoRoot, "packages"), join(appRoot, "packages"));
  }

  cpSync(
    join(repoRoot, "apps/desktop/dist-electron"),
    join(appRoot, "apps/desktop/dist-electron"),
    { recursive: true },
  );
  cpSync(join(repoRoot, "apps/desktop/package.json"), join(appRoot, "apps/desktop/package.json"));
  if (existsSync(join(repoRoot, "apps/desktop/node_modules"))) {
    symlinkSync(
      join(repoRoot, "apps/desktop/node_modules"),
      join(appRoot, "apps/desktop/node_modules"),
    );
  }
  if (existsSync(join(repoRoot, "apps/desktop/resources"))) {
    symlinkSync(join(repoRoot, "apps/desktop/resources"), join(appRoot, "apps/desktop/resources"));
  }
  symlinkSync(
    join(repoRoot, "apps/server2/dist/client"),
    join(appRoot, "apps/server2/dist/client"),
  );

  const stubSource = drainFd3
    ? [
        'import { readFileSync } from "node:fs";',
        'try { readFileSync(3, "utf8"); } catch {}',
        'console.error("E2E simulated server2 failure AFTER reading fd 3");',
        "setTimeout(() => process.exit(1), 200);",
        "",
      ].join("\n")
    : [
        'console.error("E2E simulated server2 failure BEFORE reading fd 3");',
        "setTimeout(() => process.exit(1), 400);",
        "",
      ].join("\n");

  writeFileSync(join(appRoot, "apps/server2/dist/bin.mjs"), stubSource, "utf8");
  return join(appRoot, "apps/desktop/dist-electron/main.cjs");
}

/**
 * Resolves the packaged app bundle root, Resources directory, `app.asar`,
 * `app.asar.unpacked`, and relative executable path from the binary path.
 */
export function resolvePackagedAppLayout(rawExecutablePath) {
  const executablePath = resolve(rawExecutablePath);
  if (!existsSync(executablePath)) {
    throw new Error(`Packaged executable not found: ${executablePath}`);
  }

  let bundleDir;
  let resourcesDir;
  if (process.platform === "darwin") {
    let cursor = dirname(executablePath);
    while (cursor !== dirname(cursor) && !cursor.endsWith(".app")) {
      cursor = dirname(cursor);
    }
    if (!cursor.endsWith(".app")) {
      throw new Error(`Could not locate .app bundle root for macOS executable: ${executablePath}`);
    }
    bundleDir = cursor;
    resourcesDir = join(bundleDir, "Contents", "Resources");
  } else {
    bundleDir = dirname(executablePath);
    resourcesDir = join(bundleDir, "resources");
  }

  const asarPath = join(resourcesDir, "app.asar");
  const asarUnpackedDir = join(resourcesDir, "app.asar.unpacked");
  if (!existsSync(asarPath)) {
    throw new Error(`Packaged app.asar not found at ${asarPath} (from ${executablePath})`);
  }

  return {
    executablePath,
    executableRelPath: relative(bundleDir, executablePath),
    bundleDir,
    resourcesDir,
    asarPath,
    asarRelPath: relative(bundleDir, asarPath),
    asarUnpackedDir,
  };
}

export function readAsarArchive(asarPath) {
  const fd = openSync(asarPath, "r");
  try {
    const prefix = Buffer.alloc(16);
    const bytesRead = readSync(fd, prefix, 0, 16, 0);
    assert.equal(bytesRead, 16, `Truncated asar header in ${asarPath}`);
    const headerPickleSize = prefix.readUInt32LE(4);
    const jsonByteLength = prefix.readUInt32LE(12);
    const jsonBuf = Buffer.alloc(jsonByteLength);
    const jsonRead = readSync(fd, jsonBuf, 0, jsonByteLength, 16);
    assert.equal(jsonRead, jsonByteLength, `Truncated asar JSON header in ${asarPath}`);
    const header = JSON.parse(jsonBuf.toString("utf8"));
    return {
      header,
      headerPickleSize,
      jsonByteLength,
      dataOffset: 8 + headerPickleSize,
      jsonBuf,
    };
  } finally {
    closeSync(fd);
  }
}

export function collectAsarFiles(header) {
  const files = new Map();
  function walk(node, prefix) {
    if (!node || typeof node !== "object") return;
    if (node.files && typeof node.files === "object") {
      for (const [name, child] of Object.entries(node.files)) {
        const nextPath = prefix ? `${prefix}/${name}` : name;
        walk(child, nextPath);
      }
      return;
    }
    if (typeof node.size === "number") {
      files.set(prefix, node);
    }
  }
  walk(header, "");
  return files;
}

export function readAsarFile(asarPath, asarInfo, relPath) {
  const normalized = toPosixPath(relPath).replace(/^\/+/, "");
  const parts = normalized.split("/").filter(Boolean);
  let cursor = asarInfo.header;
  for (const part of parts) {
    cursor = cursor?.files?.[part];
    if (!cursor) {
      throw new Error(`File not found in ${asarPath}: ${normalized}`);
    }
  }
  if (cursor.unpacked) {
    return readFileSync(join(`${asarPath}.unpacked`, normalized));
  }
  const offset = Number(cursor.offset);
  assert.ok(Number.isFinite(offset) && offset >= 0, `Invalid asar offset for ${normalized}`);
  const size = Number(cursor.size);
  const out = Buffer.alloc(size);
  const fd = openSync(asarPath, "r");
  try {
    const read = readSync(fd, out, 0, size, asarInfo.dataOffset + offset);
    assert.equal(read, size, `Short read for ${normalized} in ${asarPath}`);
  } finally {
    closeSync(fd);
  }
  return out;
}

function collectDiskFiles(rootDir, currentDir = rootDir, acc = []) {
  if (!existsSync(currentDir)) return acc;
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectDiskFiles(rootDir, fullPath, acc);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      acc.push(toPosixPath(relative(rootDir, fullPath)));
    }
  }
  return acc;
}

function computeDirectoryBytes(rootDir) {
  if (!existsSync(rootDir)) return 0;
  let total = 0;
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = join(rootDir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      total += computeDirectoryBytes(fullPath);
    } else if (entry.isFile()) {
      total += statSync(fullPath).size;
    }
  }
  return total;
}

function extractReferencedLocalAssets(indexHtml) {
  const refs = [...indexHtml.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)]
    .map((match) => match[1])
    .filter((value) => typeof value === "string");
  const localAssets = [];
  for (const ref of refs) {
    const normalizedRef = ref.split("#")[0]?.split("?")[0] ?? "";
    if (!normalizedRef) continue;
    if (normalizedRef.startsWith("http://") || normalizedRef.startsWith("https://")) continue;
    if (normalizedRef.startsWith("data:") || normalizedRef.startsWith("mailto:")) continue;
    if (!extname(normalizedRef)) continue;
    localAssets.push(normalizedRef.replace(/^\/+/, ""));
  }
  return [...new Set(localAssets)];
}

export function detectPackagedFlavor(layout) {
  const asarInfo = readAsarArchive(layout.asarPath);
  const pkg = JSON.parse(readAsarFile(layout.asarPath, asarInfo, "package.json").toString("utf8"));
  return pkg?.unoWorkFlavor === "stage" ? "stage" : "release";
}

/**
 * Inspects `app.asar` and `app.asar.unpacked` for release/stage parity:
 * - expected flavor and entry point in package.json
 * - zero `apps/server2/dist/**\/*.map` files
 * - release server (`apps/server/dist/bin.mjs`), client (`index.html`), and
 *   every asset referenced by `index.html` are present and non-empty
 * - Uno 2.0 server & client files are present
 * - native binaries are unpacked properly for the current platform
 */
export function verifyPackagedAppContents(layout, { expectedFlavor } = {}) {
  const asarInfo = readAsarArchive(layout.asarPath);
  const asarFiles = collectAsarFiles(asarInfo.header);
  const unpackedFiles = collectDiskFiles(layout.asarUnpackedDir);

  const pkgRaw = readAsarFile(layout.asarPath, asarInfo, "package.json").toString("utf8");
  const pkg = JSON.parse(pkgRaw);
  const actualFlavor = pkg?.unoWorkFlavor === "stage" ? "stage" : "release";
  assert.equal(
    pkg?.main,
    "apps/desktop/dist-electron/main.cjs",
    `Unexpected packaged package.json main: ${String(pkg?.main)}`,
  );
  if (expectedFlavor) {
    assert.equal(
      actualFlavor,
      expectedFlavor,
      `Expected packaged flavor=${expectedFlavor}, got ${actualFlavor}`,
    );
  }

  // 1. No server2 sourcemaps anywhere in app.asar or app.asar.unpacked.
  const server2MapFiles = [];
  for (const filePath of asarFiles.keys()) {
    if (filePath.startsWith("apps/server2/dist/") && filePath.endsWith(".map")) {
      server2MapFiles.push(`app.asar:${filePath}`);
    }
  }
  for (const filePath of unpackedFiles) {
    if (filePath.startsWith("apps/server2/dist/") && filePath.endsWith(".map")) {
      server2MapFiles.push(`app.asar.unpacked:${filePath}`);
    }
  }
  assert.equal(
    server2MapFiles.length,
    0,
    `Found forbidden apps/server2/dist/**/*.map files in packaged app: ${server2MapFiles.join(", ")}`,
  );

  // 2. Classic release server + desktop entry points (0.0.213 parity).
  const requiredFiles = [
    "apps/desktop/dist-electron/main.cjs",
    "apps/desktop/dist-electron/preload.cjs",
    "apps/server/dist/bin.mjs",
    "apps/server/dist/client/index.html",
    "apps/server2/dist/bin.mjs",
    "apps/server2/dist/client/index.html",
  ];
  for (const rel of requiredFiles) {
    const entry = asarFiles.get(rel);
    assert.ok(entry && entry.size > 0, `Missing or empty required packaged file: ${rel}`);
  }

  // 3. Every asset referenced by classic client index.html must exist in app.asar.
  const classicIndexHtml = readAsarFile(
    layout.asarPath,
    asarInfo,
    "apps/server/dist/client/index.html",
  ).toString("utf8");
  const classicAssets = extractReferencedLocalAssets(classicIndexHtml);
  assert.ok(
    classicAssets.length > 0,
    "Classic apps/server/dist/client/index.html referenced zero local assets",
  );
  assert.ok(
    classicAssets.some((ref) => ref.startsWith("assets/") && ref.endsWith(".js")),
    `Classic index.html missing /assets/*.js bundle reference: ${classicAssets.join(", ")}`,
  );
  const missingClassicAssets = [];
  for (const assetRel of classicAssets) {
    const fullRel = `apps/server/dist/client/${assetRel}`;
    const entry = asarFiles.get(fullRel);
    if (!entry || entry.size <= 0) {
      missingClassicAssets.push(fullRel);
    }
  }
  assert.equal(
    missingClassicAssets.length,
    0,
    `Missing classic client assets in app.asar: ${missingClassicAssets.join(", ")}`,
  );

  // 4. Every asset referenced by Uno 2.0 client index.html must exist in app.asar.
  const uno2IndexHtml = readAsarFile(
    layout.asarPath,
    asarInfo,
    "apps/server2/dist/client/index.html",
  ).toString("utf8");
  const uno2Assets = extractReferencedLocalAssets(uno2IndexHtml);
  assert.ok(
    uno2Assets.some((ref) => ref.startsWith("assets2/") && ref.endsWith(".js")),
    `Uno 2.0 index.html missing /assets2/*.js bundle reference: ${uno2Assets.join(", ")}`,
  );
  const missingUno2Assets = [];
  for (const assetRel of uno2Assets) {
    const fullRel = `apps/server2/dist/client/${assetRel}`;
    const entry = asarFiles.get(fullRel);
    if (!entry || entry.size <= 0) {
      missingUno2Assets.push(fullRel);
    }
  }
  assert.equal(
    missingUno2Assets.length,
    0,
    `Missing Uno 2.0 client assets in app.asar: ${missingUno2Assets.join(", ")}`,
  );

  // 5. Native binaries unpacked properly.
  if (process.platform === "darwin") {
    const hotkeyUnpacked = join(
      layout.asarUnpackedDir,
      "apps/desktop/dist-electron/native/uno-hotkey-helper",
    );
    assert.ok(
      existsSync(hotkeyUnpacked),
      `Missing unpacked macOS hotkey helper: ${hotkeyUnpacked}`,
    );
    const mode = statSync(hotkeyUnpacked).mode;
    assert.ok(
      (mode & 0o111) !== 0,
      `Unpacked macOS hotkey helper is not executable: ${hotkeyUnpacked}`,
    );
  }

  const expectedNativePrefix =
    process.platform === "darwin" ? "darwin-" : process.platform === "win32" ? "win32-" : "linux-";
  for (const nativeBase of ["apps/server/dist/native", "apps/server2/dist/native"]) {
    const nativeDir = join(layout.asarUnpackedDir, nativeBase);
    if (!existsSync(nativeDir)) continue;
    for (const entry of readdirSync(nativeDir)) {
      assert.ok(
        entry.startsWith(expectedNativePrefix),
        `Unexpected foreign native directory ${nativeBase}/${entry} on ${process.platform}`,
      );
    }
  }

  const classicServerFilesCount = [...asarFiles.keys()].filter((p) =>
    p.startsWith("apps/server/dist/"),
  ).length;
  const uno2ServerFilesCount = [...asarFiles.keys()].filter((p) =>
    p.startsWith("apps/server2/dist/"),
  ).length;

  return {
    flavor: actualFlavor,
    version: pkg?.version ?? null,
    commitHash: pkg?.t3codeCommitHash ?? null,
    bundleBytes: computeDirectoryBytes(layout.bundleDir),
    asarBytes: statSync(layout.asarPath).size,
    asarUnpackedBytes: computeDirectoryBytes(layout.asarUnpackedDir),
    totalAsarFiles: asarFiles.size,
    unpackedFilesCount: unpackedFiles.length,
    classicServerFilesCount,
    uno2ServerFilesCount,
    classicAssetsVerified: classicAssets.length,
    uno2AssetsVerified: uno2Assets.length,
    server2MapFilesCount: server2MapFiles.length,
    dependencyCount: Object.keys(pkg?.dependencies ?? {}).length,
  };
}

/**
 * Clones the packaged app into `tempRoot` and patches `apps/server2/dist/bin.mjs`
 * in-place inside the cloned `app.asar` (updating SHA-256 integrity hashes and
 * re-signing ad-hoc on macOS) so scenarios `d1`/`d2` test real packaged recovery.
 */
export function createBrokenServer2PackagedCopy({ tempRoot, layout, drainFd3 }) {
  const suffix = drainFd3 ? "broken-packaged-after-fd3" : "broken-packaged-before-fd3";
  const copiedBundleDir =
    process.platform === "darwin" ? join(tempRoot, `${suffix}.app`) : join(tempRoot, suffix);

  if (process.platform === "darwin") {
    try {
      execFileSync("cp", ["-cR", layout.bundleDir, copiedBundleDir], { stdio: "pipe" });
    } catch {
      execFileSync("cp", ["-R", layout.bundleDir, copiedBundleDir], { stdio: "pipe" });
    }
  } else if (process.platform === "win32") {
    cpSync(layout.bundleDir, copiedBundleDir, { recursive: true });
  } else {
    execFileSync("cp", ["-a", layout.bundleDir, copiedBundleDir], { stdio: "pipe" });
  }

  const copiedAsarPath = join(copiedBundleDir, layout.asarRelPath);
  const copiedExecutablePath = join(copiedBundleDir, layout.executableRelPath);
  assert.ok(existsSync(copiedAsarPath), `Cloned app.asar missing at ${copiedAsarPath}`);
  assert.ok(
    existsSync(copiedExecutablePath),
    `Cloned executable missing at ${copiedExecutablePath}`,
  );

  const stubSource = drainFd3
    ? [
        'import { readFileSync } from "node:fs";',
        'try { readFileSync(3, "utf8"); } catch {}',
        'console.error("E2E simulated server2 failure AFTER reading fd 3");',
        "setTimeout(() => process.exit(1), 200);",
        "",
      ].join("\n")
    : [
        'console.error("E2E simulated server2 failure BEFORE reading fd 3");',
        "setTimeout(() => process.exit(1), 400);",
        "",
      ].join("\n");

  const asarInfo = readAsarArchive(copiedAsarPath);
  const oldHeaderHash = sha256Hex(asarInfo.jsonBuf);
  const entry = asarInfo.header?.files?.apps?.files?.server2?.files?.dist?.files?.["bin.mjs"];
  assert.ok(entry && typeof entry.size === "number", "Missing apps/server2/dist/bin.mjs in asar");

  if (entry.unpacked) {
    writeFileSync(join(`${copiedAsarPath}.unpacked`, "apps/server2/dist/bin.mjs"), stubSource);
  } else {
    const stubBuf = Buffer.from(stubSource, "utf8");
    assert.ok(
      stubBuf.length <= entry.size,
      `Stub (${stubBuf.length}B) larger than packaged server2/dist/bin.mjs (${entry.size}B)`,
    );
    const padBytes = entry.size - stubBuf.length;
    const paddedBuf =
      padBytes === 0 ? stubBuf : Buffer.concat([stubBuf, Buffer.alloc(padBytes, 0x20 /* space */)]);
    assert.equal(paddedBuf.length, entry.size);

    const fileOffset = asarInfo.dataOffset + Number(entry.offset);
    const fd = openSync(copiedAsarPath, "r+");
    try {
      const written = writeSync(fd, paddedBuf, 0, paddedBuf.length, fileOffset);
      assert.equal(written, paddedBuf.length, "Short write patching server2/dist/bin.mjs in asar");

      if (entry.integrity && entry.integrity.algorithm === "SHA256") {
        const blockSize = Number(entry.integrity.blockSize) || 4 * 1024 * 1024;
        const nextBlocks = [];
        for (let off = 0; off < paddedBuf.length; off += blockSize) {
          nextBlocks.push(
            sha256Hex(paddedBuf.subarray(off, Math.min(off + blockSize, paddedBuf.length))),
          );
        }
        assert.equal(
          nextBlocks.length,
          entry.integrity.blocks.length,
          "Patched asar block count mismatch",
        );
        entry.integrity.hash = sha256Hex(paddedBuf);
        entry.integrity.blocks = nextBlocks;

        const nextJsonBuf = Buffer.from(JSON.stringify(asarInfo.header), "utf8");
        assert.equal(
          nextJsonBuf.length,
          asarInfo.jsonBuf.length,
          "Patched asar JSON header length changed unexpectedly",
        );
        const headerWritten = writeSync(fd, nextJsonBuf, 0, nextJsonBuf.length, 16);
        assert.equal(headerWritten, nextJsonBuf.length, "Short write updating asar header");

        if (process.platform === "darwin") {
          const newHeaderHash = sha256Hex(nextJsonBuf);
          const infoPlistPath = join(copiedBundleDir, "Contents", "Info.plist");
          if (existsSync(infoPlistPath)) {
            const plistXml = execFileSync(
              "plutil",
              ["-convert", "xml1", "-o", "-", infoPlistPath],
              {
                encoding: "utf8",
              },
            );
            if (plistXml.includes(oldHeaderHash)) {
              writeFileSync(
                infoPlistPath,
                plistXml.replaceAll(oldHeaderHash, newHeaderHash),
                "utf8",
              );
            }
          }
        }
      }
    } finally {
      closeSync(fd);
    }
  }

  if (process.platform === "darwin") {
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", copiedBundleDir], {
      stdio: "pipe",
    });
  }

  return copiedExecutablePath;
}

async function assertServerHealthOk(port) {
  const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
    signal: AbortSignal.timeout(5_000),
  });
  const body = await res.text().catch(() => "");
  assert.equal(
    res.status,
    200,
    `Expected GET http://127.0.0.1:${port}/api/health to return 200, got ${res.status}: ${body}`,
  );
}

async function withStepTimeout(label, promise, timeoutMs = 15_000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out after ${timeoutMs}ms: ${label}`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function collectMacSecurityNotes() {
  if (process.platform !== "darwin") return [];
  try {
    const out = execFileSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8" });
    const interesting = out
      .split("\n")
      .filter((line) => /SecurityAgent|Uno Work|Keychain|t3code/i.test(line))
      .map((line) => line.trim())
      .slice(0, 20);
    return interesting.length > 0
      ? [`macOS relevant processes:\n  ${interesting.join("\n  ")}`]
      : [];
  } catch {
    return [];
  }
}

/**
 * Full packaged release smoke scenario:
 * 1. Inspects `app.asar` & `app.asar.unpacked` (no server2 *.map, 0.0.213 classic parity).
 * 2. Clean launch #1: main window opens with classic UI, `/api/health` 200,
 *    release server running from `app.asar`, no server2/hotkey/summon.
 * 3. Clean `app.quit()` with exit code 0 and server child terminated.
 * 4. Relaunch #2 on the same `T3CODE_HOME`: opens cleanly again, `/api/health` 200,
 *    clean `app.quit()` with exit code 0.
 */
export async function runPackagedReleaseSmokeScenario(deps) {
  const {
    packagedLayout,
    logDir,
    createIsolatedWorkspace,
    pickFreePort,
    launchDesktopApp,
    waitForMainWindowReady,
    assertBackendProcesses,
    expectSummonHandlersDisabled,
    waitForProcessExit,
    waitForCondition,
    isPidAlive,
    dumpFailureDiagnostics,
    processExitTimeoutMs,
  } = deps;

  assert.ok(
    packagedLayout,
    "Scenario `p-release` requires UNO2_E2E_EXECUTABLE_PATH / --executable-path.",
  );

  const audit = verifyPackagedAppContents(packagedLayout, { expectedFlavor: "release" });
  console.log("[uno2-electron-e2e] (p-release) package audit PASSED:", JSON.stringify(audit));
  if (logDir) {
    writeFileSync(
      join(logDir, "packaged-release-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
      "utf8",
    );
  }

  const useMacMockKeychain =
    process.platform === "darwin" && process.env.UNO2_E2E_MAC_MOCK_KEYCHAIN === "1";
  const extraArgs = useMacMockKeychain ? ["--use-mock-keychain"] : [];
  console.log(
    `[uno2-electron-e2e] (p-release) launch options: extraArgs=${JSON.stringify(extraArgs)}`,
  );

  const workspace = createIsolatedWorkspace("p-release");
  const port1 = await pickFreePort();
  const port2 = await pickFreePort();
  let handle1 = null;
  let handle2 = null;

  try {
    // Launch #1: clean start of packaged release app.
    console.log(`[uno2-electron-e2e] (p-release) step 1: launching #1 on port ${port1}...`);
    handle1 = await launchDesktopApp({
      workspace,
      port: port1,
      flavor: "release",
      allowUno2: false,
      extraArgs,
    });
    console.log(
      `[uno2-electron-e2e] (p-release) step 2: waiting for main window #1 (pid=${handle1.pid})...`,
    );
    const page1 = await waitForMainWindowReady(handle1, { expectedBundle: "classic" });
    console.log("[uno2-electron-e2e] (p-release) step 3: checking /api/health #1...");
    await assertServerHealthOk(port1);

    console.log(
      "[uno2-electron-e2e] (p-release) step 4: checking uno2.getState & getEligibility #1...",
    );
    const state1 = await withStepTimeout(
      "uno2.getState() #1",
      page1.evaluate(() => window.desktopBridge.uno2.getState()),
    );
    assert.deepEqual(
      state1,
      { enabled: false, restartRequired: false, lastError: null },
      `Expected clean classic state on release launch #1, got: ${JSON.stringify(state1)}`,
    );
    const eligible1 = await withStepTimeout(
      "uno2.getEligibility() #1",
      page1.evaluate(() => window.desktopBridge.uno2.getEligibility()),
    );
    assert.equal(eligible1, false, "Expected getEligibility() === false on unsigned-in release");

    const procs1 = await assertBackendProcesses(handle1.pid, { release: 1, uno2: 0, hotkey: 0 });
    assert.ok(
      procs1.releaseServers[0]?.args.includes("app.asar"),
      `Expected release server to run from app.asar, got args: ${procs1.releaseServers[0]?.args}`,
    );
    assert.equal(handle1.electronApp.windows().length, 1, "Expected 1 window on release launch #1");
    await expectSummonHandlersDisabled(page1);

    const serverPid1 = procs1.releaseServers[0].pid;
    console.log(
      `[uno2-electron-e2e] (p-release) step 5: calling app.quit() #1 (serverPid=${serverPid1})...`,
    );
    await withStepTimeout(
      "app.quit() #1",
      handle1.electronApp.evaluate(({ app }) => {
        setTimeout(() => app.quit(), 0);
      }),
    );
    const exit1 = await waitForProcessExit(handle1, processExitTimeoutMs);
    assert.equal(
      exit1.exitCode,
      0,
      `Expected clean quit exitCode=0 on release launch #1, got code=${exit1.exitCode} signal=${exit1.signalCode}`,
    );
    assert.equal(exit1.signalCode, null, "Expected signalCode=null on release launch #1 quit");
    handle1 = null;

    await waitForCondition(
      `release server child pid=${serverPid1} exit after launch #1 quit`,
      () => !isPidAlive(serverPid1),
      8_000,
      150,
    );

    // Launch #2: repeat start on the same T3CODE_HOME.
    console.log(`[uno2-electron-e2e] (p-release) step 6: launching #2 on port ${port2}...`);
    handle2 = await launchDesktopApp({
      workspace,
      port: port2,
      flavor: "release",
      allowUno2: false,
      extraArgs,
    });
    console.log(
      `[uno2-electron-e2e] (p-release) step 7: waiting for main window #2 (pid=${handle2.pid})...`,
    );
    const page2 = await waitForMainWindowReady(handle2, { expectedBundle: "classic" });
    await assertServerHealthOk(port2);

    const state2 = await withStepTimeout(
      "uno2.getState() #2",
      page2.evaluate(() => window.desktopBridge.uno2.getState()),
    );
    assert.deepEqual(
      state2,
      { enabled: false, restartRequired: false, lastError: null },
      `Expected clean classic state on release launch #2, got: ${JSON.stringify(state2)}`,
    );
    const procs2 = await assertBackendProcesses(handle2.pid, { release: 1, uno2: 0, hotkey: 0 });
    assert.ok(
      procs2.releaseServers[0]?.args.includes("app.asar"),
      `Expected release server #2 to run from app.asar, got args: ${procs2.releaseServers[0]?.args}`,
    );
    assert.equal(handle2.electronApp.windows().length, 1, "Expected 1 window on release launch #2");
    await expectSummonHandlersDisabled(page2);

    const serverPid2 = procs2.releaseServers[0].pid;
    console.log(
      `[uno2-electron-e2e] (p-release) step 8: calling app.quit() #2 (serverPid=${serverPid2})...`,
    );
    await withStepTimeout(
      "app.quit() #2",
      handle2.electronApp.evaluate(({ app }) => {
        setTimeout(() => app.quit(), 0);
      }),
    );
    const exit2 = await waitForProcessExit(handle2, processExitTimeoutMs);
    assert.equal(
      exit2.exitCode,
      0,
      `Expected clean quit exitCode=0 on release launch #2, got code=${exit2.exitCode} signal=${exit2.signalCode}`,
    );
    assert.equal(exit2.signalCode, null, "Expected signalCode=null on release launch #2 quit");
    handle2 = null;

    await waitForCondition(
      `release server child pid=${serverPid2} exit after launch #2 quit`,
      () => !isPidAlive(serverPid2),
      8_000,
      150,
    );
  } catch (error) {
    await dumpFailureDiagnostics(
      "p-release",
      [handle1, handle2],
      workspace,
      collectMacSecurityNotes(),
    );
    throw error;
  } finally {
    await handle1?.close();
    await handle2?.close();
    workspace.cleanup();
  }
}
