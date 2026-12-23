/**
 * Which file a bot means by a name in its answer (Misha 22.12: "the file didn't
 * open right where you are, that's the problem"). A bot runs on no computer, so
 * its files are looked up in the account's cloud copy first, then on a computer
 * that is on.
 *
 * Pure: no React, no I/O.
 *
 * @module components/chat/cloudFileMention.logic
 */
import type { FileComputer } from "../../navigation/fileComputer.logic";
import type { CloudProject } from "../../uno2/projectStoreClient";
import { cloudProjectForPath, slugName } from "../files2/cloudProjects";

export interface CloudFilePlace {
  readonly ref: string;
  /** From the project's top: "/docs/a.md". */
  readonly path: string;
}

/** One answer names a file a handful of ways at most; more would only be guesses. */
const MAX_PLACES = 4;

const OUTSIDE = /^(?:\/|~\/|[A-Za-z]:[\\/])/;

/** `./docs/a.md` → `docs/a.md`; null when it climbs out of the project. */
function insideProject(mention: string): string | null {
  const parts = mention.split("/").filter((part) => part !== "" && part !== ".");
  return parts.length === 0 || parts.includes("..") ? null : parts.join("/");
}

/** The cloud project a bot's project name is (`uno-project`, `~12` for a shared one). */
function cloudProjectNamed(
  name: string,
  cloud: ReadonlyArray<CloudProject>,
): CloudProject | undefined {
  const slug = slugName(name);
  return (
    cloud.find((project) => project.ref === name) ??
    cloud.find((project) => !project.ref.startsWith("~") && project.name === slug) ??
    cloud.find((project) => project.title === name)
  );
}

/** Where in the cloud `mention` may be, most likely first. */
export function cloudFilePlaces(
  mention: string,
  cloud: ReadonlyArray<CloudProject>,
  botProjects: ReadonlyArray<string>,
): CloudFilePlace[] {
  if (mention.endsWith("/")) return [];
  if (OUTSIDE.test(mention)) {
    const place = cloudProjectForPath(mention.replaceAll("\\", "/"), cloud);
    return place && place.path !== "/" ? [place] : [];
  }
  const inside = insideProject(mention);
  if (!inside) return [];
  const places: CloudFilePlace[] = [];
  const add = (place: CloudFilePlace) => {
    if (!places.some((known) => known.ref === place.ref && known.path === place.path)) {
      places.push(place);
    }
  };
  for (const name of botProjects) {
    const project = cloudProjectNamed(name, cloud);
    if (project) add({ ref: project.ref, path: `/${inside}` });
  }
  // `aurora-shop/docs/a.md`: the project named in the path itself.
  const [first, ...rest] = inside.split("/");
  const named = first && rest.length > 0 ? cloudProjectNamed(first, cloud) : undefined;
  if (named) add({ ref: named.ref, path: `/${rest.join("/")}` });
  return places.slice(0, MAX_PLACES);
}

export interface ComputerFilePlace {
  readonly environmentId: string;
  readonly path: string;
}

const baseName = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";

/** The same file on the computers that are on, by the folders of their projects. */
export function computerFilePlaces(
  mention: string,
  computers: ReadonlyArray<FileComputer>,
  botProjects: ReadonlyArray<string>,
): ComputerFilePlace[] {
  if (mention.endsWith("/") || OUTSIDE.test(mention)) return [];
  const inside = insideProject(mention);
  // A bare name alone says too little to go asking computers.
  if (!inside?.includes("/")) return [];
  const [first, ...rest] = inside.split("/");
  const names = new Set(botProjects.map((name) => slugName(name)));
  const places: ComputerFilePlace[] = [];
  for (const computer of computers) {
    if (!computer.reachable) continue;
    for (const root of computer.roots) {
      const slug = slugName(baseName(root));
      if (!slug) continue;
      const top = root.replace(/[\\/]+$/, "");
      if (slug === slugName(first ?? "")) {
        places.push({ environmentId: computer.environmentId, path: `${top}/${rest.join("/")}` });
      } else if (names.has(slug)) {
        places.push({ environmentId: computer.environmentId, path: `${top}/${inside}` });
      }
    }
  }
  return places.slice(0, MAX_PLACES);
}
