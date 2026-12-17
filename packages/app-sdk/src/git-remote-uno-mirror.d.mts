// Types of git-remote-uno-mirror.mjs — the file view of an `uno::<name>` project.

import type { Storage } from "./git-remote-uno.mjs";

export declare const MIRROR_INLINE_MAX: number;
export declare const MIRROR_CONCURRENCY: number;
export declare const COMPUTER_ID_ENV: string;
export declare const ADVANCE_ON_MS: number;
export declare const ADVANCE_OFF_MS: number;
export declare const ADVANCE_RETRY_MS: number;

export declare function treeKey(name: string, id: string): string;
export declare function fileKey(name: string, id: string): string;

/** One folder of the view: name, object id, git mode, size (0 for folders). */
export interface MirrorEntry {
  n: string;
  id: string;
  m: string;
  s: number;
}

export declare function rootCommitOf(state: {
  refs: Record<string, string>;
  head: string | null;
}): string | null;
export declare function treeOf(commit: string): Promise<string | null>;
export declare function changedObjects(
  root: string,
  base: string | null,
): Promise<{ trees: Map<string, MirrorEntry[]>; files: Map<string, number> }>;
export declare function writeMirror(input: {
  storage: Storage;
  name: string;
  tmpDir: string;
  commit: string;
  bases: Array<string | null | undefined>;
  isTaken?: (error: unknown) => boolean;
}): Promise<{ tree: string; trees: number; files: number; bytes: number } | null>;

export declare function advanceMemory(
  file: string | null,
  key: string,
): Promise<"on" | "off" | null>;
export declare function rememberAdvance(
  file: string | null,
  key: string,
  state: "on" | "off",
  ms: number,
): Promise<void>;
export declare function advanceAnswer(
  status: number,
  body: string,
):
  | { kind: "ok"; seq: number; forMs: number }
  | { kind: "fetch-first" }
  | { kind: "off"; forMs: number };

export declare function cloudVersionFile(
  gitDir: string,
  name: string,
  team?: number | null,
): string;
export declare function noteCloudVersion(
  file: string | null | undefined,
  cloud: { seq: number; version: string | null },
): Promise<void>;
/** The cloud's version this repository last saw or saved for a project (the engine's `cloud`). */
export declare function readCloudVersion(
  gitDir: string,
  name: string,
  team?: number | null,
): Promise<{ seq: number; version: string | null } | null>;
export declare function handId(boxId: number | null, env: NodeJS.ProcessEnv): string | null;
