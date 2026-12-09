import * as fsp from "node:fs/promises";
import * as os from "node:os";

import { Effect, FileSystem, Layer, Path } from "effect";

import {
  ProjectFaviconResolver,
  type ProjectFaviconResolverShape,
} from "../Services/ProjectFaviconResolver.ts";

// The project's own choice (a person or an agent put it there): wins over
// anything found by looking around.
const EXPLICIT_ICON_CANDIDATES = [
  ".uno/icon.svg",
  ".uno/icon.png",
  ".uno/icon.webp",
  ".uno/icon.jpg",
  ".uno/icon.ico",
] as const;

// Well-known favicon paths checked in order.
const FAVICON_CANDIDATES = [
  "favicon.svg",
  "favicon.ico",
  "favicon.png",
  "public/favicon.svg",
  "public/favicon.ico",
  "public/favicon.png",
  "static/favicon.svg",
  "static/favicon.ico",
  "static/favicon.png",
  "app/favicon.ico",
  "app/favicon.png",
  "app/icon.svg",
  "app/icon.png",
  "app/icon.ico",
  "src/favicon.ico",
  "src/favicon.svg",
  "src/app/favicon.ico",
  "src/app/icon.svg",
  "src/app/icon.png",
  "assets/icon.svg",
  "assets/icon.png",
  "assets/logo.svg",
  "assets/logo.png",
  ".idea/icon.svg",
] as const;

// Most projects keep their icon deeper than the root: a site in `landing/`,
// an app in `apps/web/public/`, a desktop app in `src-tauri/icons/`. When the
// root has none, the folders below are looked through level by level for
// these names (best first); the first level that has one wins.
const NESTED_ICON_NAMES = [
  "favicon.svg",
  "favicon.png",
  "favicon.ico",
  "apple-touch-icon.png",
  "icon.svg",
  "icon.png",
  "logo.svg",
  "logo.png",
] as const;
const NESTED_ICON_RANK: ReadonlyMap<string, number> = new Map(
  NESTED_ICON_NAMES.map((name, index) => [name, index]),
);
const NESTED_SCAN_MAX_DEPTH = 3;
// Folders read per lookup: keeps a huge project (or a slow disk) cheap.
const NESTED_SCAN_MAX_DIRECTORIES = 200;
// A "logo.png" can be a full-size picture: not an icon for a 14 px slot.
const NESTED_ICON_MAX_BYTES = 1024 * 1024;
// Dependencies, build output and other copies of the code: their icons are
// not the project's. Hidden folders are skipped too.
const NESTED_SCAN_SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  "node_modules",
  "bower_components",
  "vendor",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  "tmp",
  "temp",
  "venv",
  "env",
  "__pycache__",
  "site-packages",
  "Pods",
  "DerivedData",
  "wt",
  "worktrees",
]);

// Files that may contain a <link rel="icon"> or icon metadata declaration.
const ICON_SOURCE_FILES = [
  "index.html",
  "public/index.html",
  "app/routes/__root.tsx",
  "src/routes/__root.tsx",
  "app/root.tsx",
  "src/root.tsx",
  "src/index.html",
] as const;

// Matches <link ...> tags or object-like icon metadata where rel/href can appear in any order.
const LINK_ICON_HTML_RE =
  /<link\b(?=[^>]*\brel=["'](?:icon|shortcut icon)["'])(?=[^>]*\bhref=["']([^"'?]+))[^>]*>/i;
const LINK_ICON_OBJ_RE =
  /(?=[^}]*\brel\s*:\s*["'](?:icon|shortcut icon)["'])(?=[^}]*\bhref\s*:\s*["']([^"'?]+))[^}]*/i;

// The same order on every computer, whatever its locale.
const comparePaths = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function extractIconHref(source: string): string | null {
  const htmlMatch = source.match(LINK_ICON_HTML_RE);
  if (htmlMatch?.[1]) return htmlMatch[1];
  const objMatch = source.match(LINK_ICON_OBJ_RE);
  if (objMatch?.[1]) return objMatch[1];
  return null;
}

export const makeProjectFaviconResolver = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const resolveIconHref = (projectCwd: string, href: string): string[] => {
    const clean = href.replace(/^\//, "");
    return [path.join(projectCwd, "public", clean), path.join(projectCwd, clean)];
  };

  const isPathWithinProject = (projectCwd: string, candidatePath: string): boolean => {
    const relative = path.relative(path.resolve(projectCwd), path.resolve(candidatePath));
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  };

  const findExistingFile = Effect.fn("ProjectFaviconResolver.findExistingFile")(function* (
    projectCwd: string,
    candidates: ReadonlyArray<string>,
  ): Effect.fn.Return<string | null> {
    for (const candidate of candidates) {
      if (!isPathWithinProject(projectCwd, candidate)) {
        continue;
      }
      const stats = yield* fileSystem
        .stat(candidate)
        .pipe(Effect.catch(() => Effect.succeed(null)));
      if (stats?.type === "File") {
        return candidate;
      }
    }
    return null;
  });

  const listDirectory = (directory: string) =>
    Effect.tryPromise(() => fsp.readdir(directory, { withFileTypes: true })).pipe(
      Effect.catch(() => Effect.succeed([])),
    );

  // A home folder (or the disk root) holds other projects, not its own icon:
  // looking below it would show some unrelated project's favicon.
  const isContainerOfProjects = (cwd: string): boolean => {
    const resolved = path.resolve(cwd);
    return resolved === path.resolve(os.homedir()) || resolved === path.parse(resolved).root;
  };

  const findNestedIcon = Effect.fn("ProjectFaviconResolver.findNestedIcon")(function* (
    cwd: string,
  ): Effect.fn.Return<string | null> {
    if (isContainerOfProjects(cwd)) {
      return null;
    }
    let directoriesLeft = NESTED_SCAN_MAX_DIRECTORIES;
    let level: string[] = [cwd];
    // Symlinks are neither followed nor taken (a Dirent reports them as
    // neither file nor directory), so the lookup never leaves the project.
    for (let depth = 0; depth <= NESTED_SCAN_MAX_DEPTH && level.length > 0; depth += 1) {
      const found: Array<{ readonly rank: number; readonly filePath: string }> = [];
      const nextLevel: string[] = [];
      for (const directory of level) {
        if (directoriesLeft <= 0) {
          break;
        }
        directoriesLeft -= 1;
        const entries = yield* listDirectory(directory);
        for (const entry of entries) {
          if (entry.isDirectory()) {
            if (!entry.name.startsWith(".") && !NESTED_SCAN_SKIPPED_DIRECTORIES.has(entry.name)) {
              nextLevel.push(path.join(directory, entry.name));
            }
            continue;
          }
          // The root's own files were checked by name already.
          const rank = depth > 0 && entry.isFile() ? NESTED_ICON_RANK.get(entry.name) : undefined;
          if (rank !== undefined) {
            found.push({ rank, filePath: path.join(directory, entry.name) });
          }
        }
      }
      found.sort((a, b) => a.rank - b.rank || comparePaths(a.filePath, b.filePath));
      for (const candidate of found) {
        const stats = yield* fileSystem
          .stat(candidate.filePath)
          .pipe(Effect.catch(() => Effect.succeed(null)));
        if (stats?.type === "File" && Number(stats.size) <= NESTED_ICON_MAX_BYTES) {
          return candidate.filePath;
        }
      }
      level = nextLevel.toSorted(comparePaths);
    }
    return null;
  });

  const resolvePath: ProjectFaviconResolverShape["resolvePath"] = Effect.fn(
    "ProjectFaviconResolver.resolvePath",
  )(function* (cwd: string): Effect.fn.Return<string | null> {
    for (const candidate of [...EXPLICIT_ICON_CANDIDATES, ...FAVICON_CANDIDATES]) {
      const resolved = path.join(cwd, candidate);
      const existing = yield* findExistingFile(cwd, [resolved]);
      if (existing) {
        return existing;
      }
    }

    for (const sourceFile of ICON_SOURCE_FILES) {
      const sourcePath = path.join(cwd, sourceFile);
      const source = yield* fileSystem
        .readFileString(sourcePath)
        .pipe(Effect.catch(() => Effect.succeed(null)));
      if (!source) {
        continue;
      }
      const href = extractIconHref(source);
      if (!href) {
        continue;
      }
      const existing = yield* findExistingFile(cwd, resolveIconHref(cwd, href));
      if (existing) {
        return existing;
      }
    }

    return yield* findNestedIcon(cwd);
  });

  return {
    resolvePath,
  } satisfies ProjectFaviconResolverShape;
});

export const ProjectFaviconResolverLive = Layer.effect(
  ProjectFaviconResolver,
  makeProjectFaviconResolver,
);
