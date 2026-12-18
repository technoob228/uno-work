/**
 * `/files?path=<folder>&file=<file>` — the folder being browsed and, when set,
 * the file open on top of it. Both absolute paths on the computer. Links from
 * elsewhere (the home screen, "This computer") can open a folder or a file
 * directly: `/files?file=/home/unowork/Documents/report.docx`. `computer` is
 * the computer picked in the location menu; without it Files follows the app's.
 */
export interface FilesRouteSearch {
  readonly path?: string;
  readonly file?: string;
  /** "1" = the Cloud storage location (the account's S3 buckets). */
  readonly cloud?: "1";
  readonly bucket?: number;
  /** Folder inside the bucket, ending in "/". */
  readonly prefix?: string;
  /** Environment id of the computer picked in Files. */
  readonly computer?: string;
  /** Work 2.0 Files: the place in the left column (files2/finderModel). */
  readonly place?: "projects" | "drive" | "docs" | "recents" | "shared" | "computer";
  /** Work 2.0 Files: the open project (its logical key). */
  readonly project?: string;
  /** Work 2.0 Files: the bot whose docs are open. */
  readonly bot?: string;
}

const PLACES = new Set(["projects", "drive", "docs", "recents", "shared", "computer"]);

function shortString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length < 1024 ? value : undefined;
}

/** The Work 2.0 parts of the search: where in Files 2.0 the link points. */
function placeParams(
  search: Record<string, unknown>,
): Pick<FilesRouteSearch, "place" | "project" | "bot"> {
  const place = search["place"];
  if (typeof place !== "string" || !PLACES.has(place)) return {};
  const project = shortString(search["project"]);
  const bot = shortString(search["bot"]);
  return {
    place: place as NonNullable<FilesRouteSearch["place"]>,
    ...(project ? { project } : {}),
    ...(bot ? { bot } : {}),
  };
}

function pathParam(value: unknown): string | undefined {
  return typeof value === "string" && value.startsWith("/") && value.length < 4096
    ? value
    : undefined;
}

export function parseFilesRouteSearch(search: Record<string, unknown>): FilesRouteSearch {
  const computer =
    typeof search["computer"] === "string" && search["computer"]
      ? { computer: search["computer"] }
      : {};
  const v2 = placeParams(search);
  if (v2.place === "drive") {
    const prefix = typeof search["prefix"] === "string" ? search["prefix"] : "";
    return {
      ...v2,
      ...(prefix && prefix.endsWith("/") && !prefix.includes("..") ? { prefix } : {}),
    };
  }
  if (search["cloud"] === "1" || search["cloud"] === 1 || search["cloud"] === true) {
    const bucket = Number(search["bucket"]);
    const prefix = typeof search["prefix"] === "string" ? search["prefix"] : "";
    return {
      cloud: "1",
      ...computer,
      ...(Number.isInteger(bucket) && bucket > 0 ? { bucket } : {}),
      ...(prefix && prefix.endsWith("/") && !prefix.includes("..") ? { prefix } : {}),
    };
  }
  const path = pathParam(search["path"]);
  const file = pathParam(search["file"]);
  return { ...v2, ...computer, ...(path ? { path } : {}), ...(file ? { file } : {}) };
}
