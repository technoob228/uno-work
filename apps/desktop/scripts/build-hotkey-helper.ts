#!/usr/bin/env node
/**
 * Build step: compiles the macOS hotkey helper into
 * `dist-electron/native/uno-hotkey-helper` (arm64 + x86_64), so customers never
 * need developer tools on their Mac. Cached by source hash.
 *
 * Off macOS, or without developer tools, it skips with a warning; set
 * `UNO_REQUIRE_HOTKEY_HELPER=1` (release builds) to fail instead.
 */
import * as FS from "node:fs";
import * as Path from "node:path";
import { fileURLToPath } from "node:url";

import {
  compileHotkeyHelper,
  findSwiftToolchain,
  HOTKEY_HELPER_BINARY_NAME,
  HOTKEY_HELPER_SOURCE_NAME,
  hotkeyHelperSourceHash,
} from "../src/hotkeyHelperToolchain.ts";

const desktopDir = Path.resolve(Path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = Path.join(desktopDir, "src/native", HOTKEY_HELPER_SOURCE_NAME);
const outputPath = Path.join(desktopDir, "dist-electron/native", HOTKEY_HELPER_BINARY_NAME);
const cacheDir = Path.join(desktopDir, "node_modules/.cache/uno-hotkey-helper");
const required = process.env.UNO_REQUIRE_HOTKEY_HELPER === "1";

function skip(reason: string): void {
  const message = `[hotkey-helper] ${reason}`;
  if (required) {
    console.error(`${message} — required for this build (UNO_REQUIRE_HOTKEY_HELPER=1).`);
    process.exit(1);
  }
  console.warn(`${message} — skipped; the app compiles it on first launch in dev only.`);
}

async function main(): Promise<void> {
  if (process.platform !== "darwin") {
    skip("not macOS");
    return;
  }
  const toolchain = findSwiftToolchain();
  if (!toolchain) {
    skip("Xcode command line tools not found");
    return;
  }
  const source = FS.readFileSync(sourcePath, "utf8");
  const hash = hotkeyHelperSourceHash(source);
  const cachedBinary = Path.join(cacheDir, `${HOTKEY_HELPER_BINARY_NAME}-${hash}`);
  if (!FS.existsSync(cachedBinary)) {
    console.info("[hotkey-helper] compiling universal binary…");
    await compileHotkeyHelper({
      sourcePath,
      outputPath: cachedBinary,
      archs: ["arm64", "x86_64"],
      developerDir: toolchain.developerDir,
    });
  }
  FS.mkdirSync(Path.dirname(outputPath), { recursive: true });
  FS.copyFileSync(cachedBinary, outputPath);
  FS.chmodSync(outputPath, 0o755);
  console.info(`[hotkey-helper] ${Path.relative(desktopDir, outputPath)} (${hash})`);
}

main().catch((error: unknown) => {
  console.error("[hotkey-helper] build failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
