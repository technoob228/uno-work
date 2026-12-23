import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** Outside those folders, and still about the bots: the last one, their tabs and docs, Home's hints. */
const OUTSIDE = [
  "appCommands/AppCommandRuntime.tsx",
  "clientPersistenceStorage.ts",
  "components/files2/FinderChrome.tsx",
  "components/preview/PanelTabStrip.tsx",
  "components/preview/PreviewPane.tsx",
  "components/preview/previewTabPersistence.ts",
  "components/sidebar/sidebarDState.ts",
  "devMode.ts",
  "hooks/useLocalStorage.ts",
  "hooks/useSettings.ts",
  "hooks/useTheme.ts",
  "inbox/inboxBellStore.ts",
  "lib/heldValue.ts",
  "navigation/desktopTabs.ts",
  "navigation/navStore.ts",
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|browser)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("ownStorage", () => {
  it("is the only way the 2.0 screens keep anything in the browser", () => {
    const direct = [join(SRC, "uno2"), join(SRC, "components/uno2")]
      .flatMap(sources)
      .concat(OUTSIDE.map((path) => join(SRC, path)))
      .filter((path) => !path.endsWith("/uno2/ownStorage.ts"))
      .filter((path) =>
        readFileSync(path, "utf8")
          .split("\n")
          .some(
            (line) =>
              !/^\s*(\*|\/\/|\/\*)/.test(line) &&
              /\b(?:(?:window|globalThis)\.|typeof )?(?:local|session)Storage\b(?!")/.test(line),
          ),
      )
      .map((path) => relative(SRC, path));
    // Use ownStorage(): with ?demo=1 what is done to sample bots must not stay
    // here and end up in the person's own account.
    expect(direct).toEqual([]);
  });
});
