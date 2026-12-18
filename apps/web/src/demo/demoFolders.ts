/**
 * A computer's folders in the mock: what the Files page lists (`files.list`)
 * and what the folder picker browses (`filesystem.browse`) — the seeded tree
 * of demoFiles.ts, else the home folder, `projects/` and the computer's
 * projects. Moved out of demoBoot.ts (share-people, 18.12) to keep it under
 * the 2000-line limit; same answers as before.
 */
import { WS_METHODS } from "@t3tools/contracts";

import { demoFolderEntries } from "./demoFiles";
import type { DemoMachine } from "./heavyFixtures";
import type { NormalizedWsRpcRequestBody } from "./rpcHarness";

type DemoProject = Record<string, unknown>;

function filesListFor(
  machine: DemoMachine,
  path: string | undefined,
  allProjects: ReadonlyArray<DemoProject>,
) {
  const root = machine.home;
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const folder = (name: string, base: string) => ({
    name,
    path: `${base}/${name}`,
    kind: "directory",
    size: 0,
    modifiedAt: at,
    hidden: false,
    isSymlink: false,
  });
  const current = path && path !== "~" ? path.replace(/^~/, root) : root;
  const projects = allProjects.filter((p) => p.workspaceRoot !== root && p.title !== "Uno");
  const entries =
    demoFolderEntries(machine, current) ??
    (current === root
      ? [folder("projects", root), folder("Documents", root), folder("Downloads", root)]
      : current === `${root}/projects`
        ? projects.map((p) => folder(String(p.title), `${root}/projects`))
        : []);
  return {
    path: current,
    rootPath: root,
    parentPath: current === root ? null : current.replace(/\/[^/]+$/, ""),
    entries,
  };
}

function browse(
  machine: DemoMachine,
  body: NormalizedWsRpcRequestBody,
  allProjects: ReadonlyArray<DemoProject>,
) {
  const partial = typeof body.partialPath === "string" ? body.partialPath : "~";
  const base = partial.startsWith("~") ? machine.home + partial.slice(1) : partial;
  const parentPath = base.endsWith("/") ? base : `${base}/`;
  const projects = allProjects.filter((p) => p.title !== "Home folder" && p.title !== "Uno");
  return {
    parentPath,
    entries:
      parentPath === `${machine.home}/`
        ? [
            { name: "projects", fullPath: `${machine.home}/projects`, kind: "directory" },
            { name: "Documents", fullPath: `${machine.home}/Documents`, kind: "directory" },
          ]
        : parentPath === `${machine.home}/projects/`
          ? projects.map((p) => ({
              name: String(p.title),
              fullPath: String(p.workspaceRoot),
              kind: "directory",
            }))
          : [],
  };
}

/** `files.list` / `filesystem.browse`; undefined: not these. */
export function answerFolderRpc(
  machine: DemoMachine,
  body: NormalizedWsRpcRequestBody,
  projects: ReadonlyArray<DemoProject>,
): unknown {
  switch (body._tag) {
    case WS_METHODS.filesList:
      return filesListFor(machine, typeof body.path === "string" ? body.path : undefined, projects);
    case WS_METHODS.filesystemBrowse:
      return browse(machine, body, projects);
    default:
      return undefined;
  }
}
