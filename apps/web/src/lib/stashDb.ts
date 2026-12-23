/**
 * Where set-aside messages and unsent draft files live: IndexedDB in this
 * browser or app, because they can hold pictures and files (localStorage would
 * run out). Without IndexedDB (private window, tests) they last until the page
 * closes.
 */
const DB_NAME = "uno-work-stash";
const DB_VERSION = 2;
const STORE = "stash";
const DRAFT_FILES_STORE = "draft-files";

export const MAX_DRAFT_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_DRAFT_FILES_TOTAL_BYTES = 200 * 1024 * 1024;
export const DRAFT_FILE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export type DraftFileKind = "file" | "answer" | "image";

export interface StoredDraftFile {
  readonly key: string;
  readonly account: string;
  readonly environmentId: string;
  readonly chatKey: string;
  readonly kind: DraftFileKind;
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly file: File;
  readonly updatedAt: number;
  readonly requestId?: string;
  readonly panelContext?: unknown;
}

export function draftFileStorageKey(
  account: string,
  chatKey: string,
  kind: DraftFileKind,
  id: string,
): string {
  return `${account}\u0000${chatKey}\u0000${kind}\u0000${id}`;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(DRAFT_FILES_STORE)) {
        db.createObjectStore(DRAFT_FILES_STORE, { keyPath: "key" });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Release the handle if another tab upgrades the database.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("Couldn't open the stash."));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  if (typeof indexedDB === "undefined") return null;
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("Stash request failed."));
    });
  } finally {
    db.close();
  }
}

export async function readStash<T>(): Promise<T[]> {
  return (await withStore<T[]>("readonly", (store) => store.getAll())) ?? [];
}

export async function writeStashEntry<T extends { readonly id: string }>(entry: T): Promise<void> {
  await withStore("readwrite", (store) => store.put(entry));
}

export async function deleteStashEntry(id: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(id));
}

function effectiveFileBytes(entry: { readonly sizeBytes: number; readonly file?: File }): number {
  return Math.max(entry.sizeBytes, entry.file?.size ?? 0);
}

function isStoredDraftFile(value: unknown): value is StoredDraftFile {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Partial<StoredDraftFile>;
  return (
    typeof record.key === "string" &&
    typeof record.account === "string" &&
    typeof record.environmentId === "string" &&
    typeof record.chatKey === "string" &&
    (record.kind === "file" || record.kind === "answer" || record.kind === "image") &&
    typeof record.id === "string" &&
    typeof record.name === "string" &&
    typeof record.mimeType === "string" &&
    typeof record.sizeBytes === "number" &&
    typeof record.updatedAt === "number" &&
    record.file !== undefined &&
    record.file !== null
  );
}

/**
 * Stores one unsent draft file atomically inside a single readwrite transaction
 * so two open tabs cannot exceed the 200 MB cap or overwrite each other.
 * Returns false on limit exceeded, unavailable storage, or quota errors.
 */
export async function putDraftFile(entry: StoredDraftFile, now = Date.now()): Promise<boolean> {
  const bytes = effectiveFileBytes(entry);
  if (bytes > MAX_DRAFT_FILE_BYTES) return false;
  if (typeof indexedDB === "undefined") return false;
  let db: IDBDatabase;
  try {
    db = await open();
  } catch {
    return false;
  }
  try {
    return await new Promise<boolean>((resolve) => {
      let accepted = false;
      let settled = false;
      const finish = (value: boolean) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      try {
        const transaction = db.transaction(DRAFT_FILES_STORE, "readwrite");
        const store = transaction.objectStore(DRAFT_FILES_STORE);
        transaction.addEventListener("complete", () => finish(accepted));
        transaction.addEventListener("error", () => finish(false));
        transaction.addEventListener("abort", () => finish(false));

        const listReq = store.getAll();
        listReq.addEventListener("error", () => finish(false));
        listReq.addEventListener("success", () => {
          const cutoff = now - DRAFT_FILE_TTL_MS;
          const records = Array.isArray(listReq.result) ? listReq.result : [];
          let usedBytes = 0;
          for (const raw of records) {
            if (!isStoredDraftFile(raw)) continue;
            if (raw.updatedAt < cutoff) {
              store.delete(raw.key);
              continue;
            }
            if (raw.key !== entry.key) {
              usedBytes += effectiveFileBytes(raw);
            }
          }
          if (usedBytes + bytes > MAX_DRAFT_FILES_TOTAL_BYTES) {
            accepted = false;
            return;
          }
          accepted = true;
          const putReq = store.put({ ...entry, sizeBytes: bytes });
          putReq.addEventListener("error", () => finish(false));
        });
      } catch {
        finish(false);
      }
    });
  } finally {
    db.close();
  }
}

/** Reads non-expired draft files for one account and prunes stale entries. */
export async function readDraftFilesForAccount(
  account: string,
  now = Date.now(),
): Promise<StoredDraftFile[]> {
  if (typeof indexedDB === "undefined") return [];
  let db: IDBDatabase;
  try {
    db = await open();
  } catch {
    return [];
  }
  try {
    return await new Promise<StoredDraftFile[]>((resolve) => {
      let settled = false;
      const finish = (value: StoredDraftFile[]) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      try {
        const transaction = db.transaction(DRAFT_FILES_STORE, "readwrite");
        const store = transaction.objectStore(DRAFT_FILES_STORE);
        const kept: StoredDraftFile[] = [];
        transaction.addEventListener("complete", () =>
          finish(kept.toSorted((a, b) => a.updatedAt - b.updatedAt)),
        );
        transaction.addEventListener("error", () => finish([]));
        transaction.addEventListener("abort", () => finish([]));

        const listReq = store.getAll();
        listReq.addEventListener("error", () => finish([]));
        listReq.addEventListener("success", () => {
          const cutoff = now - DRAFT_FILE_TTL_MS;
          const records = Array.isArray(listReq.result) ? listReq.result : [];
          for (const raw of records) {
            if (!isStoredDraftFile(raw)) continue;
            if (raw.updatedAt < cutoff) {
              store.delete(raw.key);
              continue;
            }
            if (raw.account === account) kept.push(raw);
          }
        });
      } catch {
        finish([]);
      }
    });
  } finally {
    db.close();
  }
}

async function runDraftFilesWrite(action: (store: IDBObjectStore) => void): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  let db: IDBDatabase;
  try {
    db = await open();
  } catch {
    return;
  }
  try {
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        const transaction = db.transaction(DRAFT_FILES_STORE, "readwrite");
        const store = transaction.objectStore(DRAFT_FILES_STORE);
        transaction.addEventListener("complete", finish);
        transaction.addEventListener("error", finish);
        transaction.addEventListener("abort", finish);
        action(store);
      } catch {
        finish();
      }
    });
  } finally {
    db.close();
  }
}

export async function deleteDraftFile(key: string): Promise<void> {
  await runDraftFilesWrite((store) => {
    store.delete(key);
  });
}

export async function deleteDraftFiles(keys: ReadonlyArray<string>): Promise<void> {
  if (keys.length === 0) return;
  await runDraftFilesWrite((store) => {
    for (const key of keys) store.delete(key);
  });
}

export async function deleteDraftFilesForChat(
  account: string,
  chatKey: string,
  options?: { readonly beforeOrAt?: number },
): Promise<void> {
  await runDraftFilesWrite((store) => {
    const listReq = store.getAll();
    listReq.addEventListener("success", () => {
      const records = Array.isArray(listReq.result) ? listReq.result : [];
      for (const raw of records) {
        if (!isStoredDraftFile(raw)) continue;
        if (raw.account !== account || raw.chatKey !== chatKey) continue;
        if (options?.beforeOrAt !== undefined && raw.updatedAt > options.beforeOrAt) continue;
        store.delete(raw.key);
      }
    });
  });
}

export async function deleteDraftFilesForAccount(account: string): Promise<void> {
  await runDraftFilesWrite((store) => {
    const listReq = store.getAll();
    listReq.addEventListener("success", () => {
      const records = Array.isArray(listReq.result) ? listReq.result : [];
      for (const raw of records) {
        if (!isStoredDraftFile(raw)) continue;
        if (raw.account === account) store.delete(raw.key);
      }
    });
  });
}
