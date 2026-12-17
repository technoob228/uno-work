import { bytesToBase64 } from "./officeBytes";

/** Как у загрузки файлов: 3 МБ бинарных → ~4 МБ base64 на одно WS-сообщение. */
export const OFFICE_SAVE_CHUNK_BYTES = 3 * 1024 * 1024;

export interface OfficeWriteFile {
  (input: {
    cwd: string;
    relativePath: string;
    contents: string;
    encoding: "base64";
    mode?: "append";
  }): Promise<unknown>;
}

export interface OfficeAtomicSaveApi {
  readonly writeFile: OfficeWriteFile;
  readonly rename?: (input: {
    path: string;
    newName: string;
    onConflict: "replace";
  }) => Promise<unknown>;
  readonly deletePaths?: (input: { paths: string[] }) => Promise<unknown>;
}

/** Абсолютный путь файла → (каталог, имя) для projects.writeFile. */
export function splitWriteTarget(path: string): { cwd: string; relativePath: string } | null {
  const match = path.match(/^(.*)[\\/]([^\\/]+)$/);
  if (!match) return null;
  const [, parent, name] = match;
  if (!name) return null;
  return { cwd: parent === "" ? "/" : (parent ?? "/"), relativePath: name };
}

/**
 * Пишет байты документа напрямую кусками (используется напрямую тестами и как
 * fallback, когда rename-RPC недоступен).
 */
export async function writeOfficeBytes(
  writeFile: OfficeWriteFile,
  path: string,
  bytes: Uint8Array,
  chunkBytes = OFFICE_SAVE_CHUNK_BYTES,
): Promise<void> {
  const target = splitWriteTarget(path);
  if (!target) throw new Error(`Not a valid path: ${path}`);
  let offset = 0;
  do {
    const chunk = bytes.subarray(offset, offset + chunkBytes);
    await writeFile({
      cwd: target.cwd,
      relativePath: target.relativePath,
      contents: bytesToBase64(chunk),
      encoding: "base64",
      ...(offset === 0 ? {} : { mode: "append" as const }),
    });
    offset += chunk.length;
  } while (offset < bytes.length);
}

/**
 * Atomic office save: stages all chunks into a hidden temp file next to the target
 * and replaces the target via atomic `rename(2)` (cleaning up the temp file on failure)
 * so a dropped connection mid-save can never truncate a `.docx`/`.xlsx`/`.pptx`.
 */
export async function writeOfficeBytesAtomic(
  api: OfficeAtomicSaveApi,
  path: string,
  bytes: Uint8Array,
  chunkBytes = OFFICE_SAVE_CHUNK_BYTES,
): Promise<void> {
  const target = splitWriteTarget(path);
  if (!target) throw new Error(`Not a valid path: ${path}`);
  if (!api.rename) {
    await writeOfficeBytes(api.writeFile, path, bytes, chunkBytes);
    return;
  }
  const random = Math.random().toString(36).slice(2, 8);
  const stagedName = `.${target.relativePath}.uno-saving-${random}`;
  const stagedPath = target.cwd === "/" ? `/${stagedName}` : `${target.cwd}/${stagedName}`;
  try {
    await writeOfficeBytes(api.writeFile, stagedPath, bytes, chunkBytes);
    await api.rename({ path: stagedPath, newName: target.relativePath, onConflict: "replace" });
  } catch (error) {
    if (api.deletePaths) {
      await api.deletePaths({ paths: [stagedPath] }).catch(() => undefined);
    }
    throw error;
  }
}
