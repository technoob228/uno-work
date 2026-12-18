import type { EnvironmentId } from "@t3tools/contracts";

import { botDocId, fsDocId } from "../../documentBuffer/draftJournal";
import type { PreviewFile, PreviewFileKind } from "./PreviewPaneContext";

/**
 * Computes `absolutePath` relative to `projectCwd`, strictly enforcing a path
 * separator boundary so `/home/user/app-2/f.md` NEVER matches `/home/user/app`.
 */
export function computeRelativePath(absolutePath: string, projectCwd: string): string | null {
  const normalizedCwd = projectCwd.replace(/[\\/]+$/, "");
  if (normalizedCwd.length === 0) {
    if (projectCwd === "/" && absolutePath.startsWith("/")) {
      return absolutePath.slice(1);
    }
    return null;
  }
  if (absolutePath === normalizedCwd) return "";
  if (!absolutePath.startsWith(normalizedCwd)) return null;
  const boundary = absolutePath[normalizedCwd.length];
  if (boundary !== "/" && boundary !== "\\") return null;
  return absolutePath.slice(normalizedCwd.length + 1).replace(/^[\\/]+/, "");
}

export function resolveWriteTarget(
  file: Pick<PreviewFile, "path" | "projectCwd">,
): { cwd: string; relativePath: string } | null {
  if (!file.path) return null;
  if (file.projectCwd) {
    const rel = computeRelativePath(file.path, file.projectCwd);
    if (rel !== null && rel.length > 0) return { cwd: file.projectCwd, relativePath: rel };
  }
  const match = file.path.match(/^(.*)[\\/]([^\\/]+)$/);
  if (!match) return null;
  const [, parentDir, basename] = match;
  if (!basename) return null;
  const cwd = parentDir === "" ? "/" : parentDir;
  if (!cwd) return null;
  return { cwd, relativePath: basename };
}

/**
 * Resolves a relative Markdown link against `baseAbsolutePath`, safely decoding
 * percent-encoded characters (spaces, Cyrillic) and preserving `#` inside filenames
 * such as `C#.md` unless `#` starts an explicit fragment after an extension.
 */
export function resolveRelativeFilePath(baseAbsolutePath: string, href: string): string | null {
  const parentMatch = baseAbsolutePath.match(/^(.*)[\\/][^\\/]+$/);
  if (!parentMatch) return null;
  const baseDir = parentMatch[1] ?? "";
  let cleanHref = href.split("?")[0] ?? "";
  // Only strip `#anchor` when `#` follows a slash/extension or starts the link, not inside `C#.md`.
  const hashIdx = cleanHref.indexOf("#");
  if (hashIdx === 0) return null;
  if (hashIdx > 0) {
    const beforeHash = cleanHref.slice(0, hashIdx);
    const afterHash = cleanHref.slice(hashIdx + 1);
    // Keep `#` when it is part of a filename before the extension (e.g. `C#.md`, `draft #2.md`).
    const isFilenameHash =
      !/\.[a-z0-9]{1,8}$/i.test(beforeHash) && /\.[a-z0-9]{1,8}$/i.test(afterHash);
    if (!isFilenameHash) {
      cleanHref = beforeHash;
    }
  }
  if (!cleanHref) return null;
  try {
    cleanHref = decodeURIComponent(cleanHref);
  } catch {
    // Keep raw href when percent sequences are malformed.
  }
  const segments = `${baseDir}/${cleanHref}`.split(/[\\/]+/);
  const resolved: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      resolved.pop();
      continue;
    }
    resolved.push(seg);
  }
  if (resolved.length === 0) return null;
  return (baseAbsolutePath.startsWith("/") ? "/" : "") + resolved.join("/");
}

/**
 * Sniffs decoded UTF-8 text for NUL bytes or heavy control-character density so
 * binary files misopened as text are never silently corrupted on edit/save.
 */
export function isLikelyBinaryContent(text: string): boolean {
  const sampleLen = Math.min(text.length, 8_192);
  if (sampleLen === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0) return true;
    if (code < 32 && code !== 9 && code !== 10 && code !== 13 && code !== 12) {
      suspicious += 1;
    }
  }
  return suspicious / sampleLen > 0.1;
}

/** Canonical `DocumentBufferStore` key for a PreviewFile tab, or null for non-document tabs. */
export function previewFileDocId(
  file: Pick<PreviewFile, "botDoc" | "path" | "environmentId">,
  fallbackEnvId: EnvironmentId | null,
): string | null {
  if (file.botDoc) {
    return botDocId(file.botDoc.botId, file.botDoc.docId);
  }
  const env = file.environmentId ?? fallbackEnvId ?? null;
  if (file.path && env) {
    return fsDocId(env, file.path);
  }
  return null;
}

export function parseDelimitedRows(input: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let current: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"' && input[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      current.push(field);
      field = "";
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i += 1;
      current.push(field);
      rows.push(current);
      current = [];
      field = "";
      continue;
    }
    field += ch;
  }
  if (field.length > 0 || current.length > 0) {
    current.push(field);
    rows.push(current);
  }
  return rows.filter((row) => row.length > 1 || (row[0] ?? "").length > 0);
}

export function serializeDelimitedRows(
  rows: ReadonlyArray<ReadonlyArray<string>>,
  delimiter: string,
): string {
  const lines = rows.map((row) =>
    row
      .map((cell) => {
        if (cell.includes('"') || cell.includes(delimiter) || /[\r\n]/.test(cell)) {
          return `"${cell.replaceAll('"', '""')}"`;
        }
        return cell;
      })
      .join(delimiter),
  );
  return lines.join("\n") + "\n";
}

export function spreadsheetColumnLabel(index: number): string {
  let value = index + 1;
  let label = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    label = String.fromCharCode(65 + remainder) + label;
    value = Math.floor((value - 1) / 26);
  }
  return label;
}

export function delimiterForFileName(name: string): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return ext === "tsv" ? "\t" : ",";
}

/** Panel tabs that are not a file: nothing to download there. */
const NOT_A_FILE_KINDS: ReadonlySet<PreviewFile["kind"]> = new Set([
  "browser",
  "live-browser",
  "plugin-panel",
  "app",
  "tasks",
  "files",
]);

/** Where the Download button of a panel tab takes the bytes from. */
export type PreviewDownloadSource =
  /** A file of a computer: read from there (any size the Files raw route serves). */
  | { readonly kind: "computer"; readonly path: string; readonly environmentId: EnvironmentId }
  /** Bytes the app already holds (a picture pinned from a chat, an attachment preview). */
  | { readonly kind: "blob"; readonly blobUrl: string }
  /** Text the tab was opened with (a snippet from a chat). */
  | { readonly kind: "content"; readonly content: string };

/**
 * What the tab's Download button saves, or null when the tab has no file
 * (browser, app, plugin panel, tasks) or nothing to save — then the button
 * isn't shown. Every file kind the panel shows (picture, PDF, Word, Excel,
 * Markdown, code, CSV, a web page…) gets one: Katya 15.10.
 */
export function previewDownloadSource(
  file: Pick<PreviewFile, "kind" | "path" | "blobUrl" | "content" | "environmentId">,
  fallbackEnvironmentId: EnvironmentId | null,
): PreviewDownloadSource | null {
  if (NOT_A_FILE_KINDS.has(file.kind)) return null;
  const environmentId = file.environmentId ?? fallbackEnvironmentId;
  if (file.path && environmentId) {
    return { kind: "computer", path: file.path, environmentId };
  }
  if (file.blobUrl) return { kind: "blob", blobUrl: file.blobUrl };
  if (file.content.length > 0) return { kind: "content", content: file.content };
  return null;
}

/** Kinds the panel can edit natively in place (including JSON, Mermaid, SVG, UTF-8 unknown). */
export const KIND_EDITABLE: ReadonlySet<PreviewFileKind> = new Set<PreviewFileKind>([
  "md",
  "html",
  "text",
  "csv",
  "json",
  "mermaid",
  "svg",
  "unknown",
  "xlsx",
]);

/** UTF-8 text-like kinds that open directly in the Google Docs-style native editor. */
export const NATIVE_TEXT_EDITABLE_KINDS: ReadonlySet<PreviewFileKind> = new Set<PreviewFileKind>([
  "md",
  "html",
  "text",
  "json",
  "mermaid",
  "svg",
  "unknown",
]);

/**
 * Whether the panel offers native editing for a tab. A bot's cloud doc edits without a
 * computer (it saves to the bot service); a computer's file needs a computer and a write target.
 */
export function canEditFile(file: PreviewFile, fallbackEnvId: EnvironmentId | null): boolean {
  if (!KIND_EDITABLE.has(file.kind)) return false;
  if (file.botDoc) return true;
  if (!file.path) return false;
  const env = file.environmentId ?? fallbackEnvId ?? null;
  if (!env) return false;
  return resolveWriteTarget(file) !== null;
}
