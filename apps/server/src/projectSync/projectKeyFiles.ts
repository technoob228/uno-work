/**
 * Key files of a project besides `.env` (`.env.local`, `.env.production`…):
 * nothing in them ever travels, and the list of keys says so.
 *
 * @module projectSync/projectKeyFiles
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { sendableKeys } from "./projectKeyChoice.ts";

const TEMPLATE = /^\.env\.(example|sample|template|dist)$/;
const MAX_FILES = 10;
/** A key file is small; anything bigger is something else with that name. */
const MAX_BYTES = 1024 * 1024;

export async function otherKeyFiles(
  dir: string,
): Promise<ReadonlyArray<{ readonly file: string; readonly keys: number }>> {
  const names = (await readdir(dir).catch(() => []))
    .filter((name) => name.startsWith(".env.") && !TEMPLATE.test(name))
    .toSorted()
    .slice(0, MAX_FILES);
  const files = await Promise.all(
    names.map(async (file) => {
      const info = await stat(path.join(dir, file)).catch(() => null);
      if (!info?.isFile() || info.size > MAX_BYTES) return { file, keys: 0 };
      const text = await readFile(path.join(dir, file), "utf8").catch(() => "");
      return { file, keys: sendableKeys(text).length };
    }),
  );
  return files.filter((one) => one.keys > 0);
}
