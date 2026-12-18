/**
 * Builds the native macOS hotkey helper (`native/UnoHotkeyHelper.swift`).
 *
 * Used at app build time (`scripts/build-hotkey-helper.ts` → universal binary in
 * `dist-electron/native/`) and, in dev builds only, on first launch. Never runs
 * the `/usr/bin/swiftc` or `xcrun` shims before checking that developer tools are
 * installed: on a Mac without them those shims pop the "install command line
 * developer tools" dialog.
 *
 * Plain Node (no Electron imports) so the build script can use it too.
 *
 * @module hotkeyHelperToolchain
 */
import * as ChildProcess from "node:child_process";
import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(ChildProcess.execFile);

export const HOTKEY_HELPER_BINARY_NAME = "uno-hotkey-helper";
export const HOTKEY_HELPER_SOURCE_NAME = "UnoHotkeyHelper.swift";
export const HOTKEY_HELPER_MIN_MACOS = "11";

/** `xcode-select -p` then a real swiftc inside it — no shim, no install dialog. */
export function findSwiftToolchain(): { readonly developerDir: string } | null {
  if (process.platform !== "darwin") return null;
  let developerDir = "";
  try {
    developerDir = ChildProcess.execFileSync("/usr/bin/xcode-select", ["-p"], {
      encoding: "utf8",
      timeout: 3_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
  if (!developerDir) return null;
  const candidates = [
    Path.join(developerDir, "usr/bin/swiftc"),
    Path.join(developerDir, "Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc"),
  ];
  return candidates.some((candidate) => FS.existsSync(candidate)) ? { developerDir } : null;
}

export function hotkeyHelperSourceHash(source: string): string {
  return Crypto.createHash("sha256").update(source).digest("hex").slice(0, 16);
}

/**
 * Compiles the helper for the given architectures; more than one → `lipo` into a
 * universal binary. Throws with the compiler output on failure.
 */
export async function compileHotkeyHelper(input: {
  readonly sourcePath: string;
  readonly outputPath: string;
  readonly archs: readonly ("arm64" | "x86_64")[];
  readonly developerDir: string;
}): Promise<void> {
  const env = { ...process.env, DEVELOPER_DIR: input.developerDir };
  const workDir = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno-hotkey-helper-"));
  try {
    const slices: string[] = [];
    for (const arch of input.archs) {
      const slice = Path.join(workDir, `helper-${arch}`);
      await execFileAsync(
        "/usr/bin/xcrun",
        [
          "--sdk",
          "macosx",
          "swiftc",
          "-O",
          "-target",
          `${arch}-apple-macos${HOTKEY_HELPER_MIN_MACOS}`,
          "-framework",
          "AppKit",
          "-framework",
          "ApplicationServices",
          "-framework",
          "CoreGraphics",
          input.sourcePath,
          "-o",
          slice,
        ],
        { env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 },
      );
      slices.push(slice);
    }
    FS.mkdirSync(Path.dirname(input.outputPath), { recursive: true });
    const tempOut = `${input.outputPath}.${process.pid}.tmp`;
    if (slices.length === 1) {
      FS.copyFileSync(slices[0]!, tempOut);
    } else {
      await execFileAsync("/usr/bin/xcrun", ["lipo", "-create", ...slices, "-output", tempOut], {
        env,
        timeout: 60_000,
      });
    }
    FS.chmodSync(tempOut, 0o755);
    FS.renameSync(tempOut, input.outputPath);
  } finally {
    FS.rmSync(workDir, { recursive: true, force: true });
  }
}
