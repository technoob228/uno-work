/**
 * Crash-proof two-tier local draft journal for in-app document editing.
 *
 * Layer 1 (synchronous): `localStorage` mirror for drafts up to 100 KB so
 * `pagehide`, `visibilitychange`, tab switches, and sudden reloads capture
 * keystrokes synchronously before the tab can unload.
 *
 * Layer 2 (async): IndexedDB (`uno-work-drafts-v1`) for drafts of any size
 * up to 10 MB. Confirmed saves prune both layers automatically.
 */
import { ownStorage } from "../uno2/ownStorage";
import { samplesOnly } from "../uno2/sampleData";

export const DRAFT_STORAGE_PREFIX = "uno:draft:v1:";
export const SYNC_MIRROR_MAX_CHARS = 100_000;
export const IDB_MAX_CHARS = 10 * 1024 * 1024;
const IDB_NAME = "uno-work-drafts-v1";
const IDB_STORE = "drafts";
const IDB_VERSION = 1;
const MAX_LOCAL_MIRRORS = 24;
const DEFAULT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export interface DraftRecord {
  readonly docId: string;
  readonly content: string;
  readonly updatedAt: number;
  readonly baseSha256?: string | null;
  readonly baseMtimeMs?: number | null;
  readonly baseVersion?: number | null;
  readonly baseContentHash?: string | null;
  readonly baseContent?: string | null;
}

/** Canonical buffer & draft key for a computer filesystem document. */
export function fsDocId(environmentId: string, path: string): string {
  return `${environmentId}::${path}`;
}

const BOT_DOC_PREFIX = "botDoc::";

/** Canonical buffer & draft key for a BotDoc. */
export function botDocId(botId: string, docId: string): string {
  return `${BOT_DOC_PREFIX}${botId}::${docId}`;
}

/** `?demo=1`: a doc of a sample bot; its draft lives as long as the tab. */
function isSampleDoc(docId: string): boolean {
  return samplesOnly() && docId.startsWith(BOT_DOC_PREFIX);
}

/** Fast deterministic 64-bit content fingerprint (FNV-1a dual-lane + length). */
export function fastContentHash(content: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${content.length.toString(36)}:${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/** Async SHA-256 hex digest with deterministic fallback when SubtleCrypto is absent. */
export async function sha256Hex(content: string): Promise<string> {
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const data = new TextEncoder().encode(content);
      const digest = await crypto.subtle.digest("SHA-256", data);
      const bytes = new Uint8Array(digest);
      let hex = "";
      for (let i = 0; i < bytes.length; i += 1) {
        hex += bytes[i]!.toString(16).padStart(2, "0");
      }
      return hex;
    }
  } catch {
    // Fall through to deterministic hash.
  }
  return fastContentHash(content);
}

function getLocalStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

/** A file's draft is the person's own in any tab; a bot doc's goes with its bot. */
function storageOf(docId: string): Storage | null {
  return docId.startsWith(BOT_DOC_PREFIX) ? ownStorage() : getLocalStorage();
}

function storageKey(docId: string): string {
  return `${DRAFT_STORAGE_PREFIX}${docId}`;
}

function parseDraftRecord(raw: string | null): DraftRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.docId !== "string" ||
      typeof obj.content !== "string" ||
      typeof obj.updatedAt !== "number"
    ) {
      return null;
    }
    return {
      docId: obj.docId,
      content: obj.content,
      updatedAt: obj.updatedAt,
      ...(typeof obj.baseSha256 === "string" || obj.baseSha256 === null
        ? { baseSha256: obj.baseSha256 }
        : {}),
      ...(typeof obj.baseMtimeMs === "number" || obj.baseMtimeMs === null
        ? { baseMtimeMs: obj.baseMtimeMs }
        : {}),
      ...(typeof obj.baseVersion === "number" || obj.baseVersion === null
        ? { baseVersion: obj.baseVersion }
        : {}),
      ...(typeof obj.baseContentHash === "string" || obj.baseContentHash === null
        ? { baseContentHash: obj.baseContentHash }
        : {}),
      ...(typeof obj.baseContent === "string" || obj.baseContent === null
        ? { baseContent: obj.baseContent }
        : {}),
    };
  } catch {
    return null;
  }
}

function listLocalDraftEntries(storage: Storage): Array<{ key: string; record: DraftRecord }> {
  const entries: Array<{ key: string; record: DraftRecord }> = [];
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key || !key.startsWith(DRAFT_STORAGE_PREFIX)) continue;
      const record = parseDraftRecord(storage.getItem(key));
      if (record) entries.push({ key, record });
    }
  } catch {
    // Ignore storage enumeration errors.
  }
  return entries;
}

function evictOldestLocalMirrors(storage: Storage, keepCount: number, excludeKey?: string): void {
  const entries = listLocalDraftEntries(storage)
    .filter((entry) => entry.key !== excludeKey)
    .toSorted((a, b) => a.record.updatedAt - b.record.updatedAt);
  const removeCount = Math.max(0, entries.length - keepCount);
  for (let i = 0; i < removeCount; i += 1) {
    try {
      storage.removeItem(entries[i]!.key);
    } catch {
      // Ignore individual eviction failures.
    }
  }
}

function compactRecordForLocal(record: DraftRecord): DraftRecord {
  // Keep sync mirror lean: store hash instead of duplicating large baseContent if combined exceeds limit.
  const includeBaseContent =
    typeof record.baseContent === "string" &&
    record.baseContent.length + record.content.length <= SYNC_MIRROR_MAX_CHARS;
  return {
    docId: record.docId,
    content: record.content,
    updatedAt: record.updatedAt,
    baseSha256: record.baseSha256 ?? null,
    baseMtimeMs: record.baseMtimeMs ?? null,
    baseVersion: record.baseVersion ?? null,
    baseContentHash:
      record.baseContentHash ??
      (typeof record.baseContent === "string" ? fastContentHash(record.baseContent) : null),
    ...(includeBaseContent ? { baseContent: record.baseContent } : {}),
  };
}

/**
 * Synchronous crash mirror in `localStorage` for drafts <= 100 KB.
 * Returns true if the draft was synchronously persisted to localStorage.
 */
export function writeDraftSync(record: DraftRecord): boolean {
  const storage = storageOf(record.docId);
  if (!storage) return false;
  const key = storageKey(record.docId);
  if (record.content.length > SYNC_MIRROR_MAX_CHARS) {
    // Remove stale small mirror so it can never shadow a newer large IndexedDB draft.
    try {
      storage.removeItem(key);
    } catch {
      // Ignore removal errors.
    }
    return false;
  }
  const serialized = JSON.stringify(compactRecordForLocal(record));
  try {
    storage.setItem(key, serialized);
    const existing = listLocalDraftEntries(storage);
    if (existing.length > MAX_LOCAL_MIRRORS) {
      evictOldestLocalMirrors(storage, MAX_LOCAL_MIRRORS, key);
    }
    return true;
  } catch {
    // Likely QuotaExceededError: evict half of older draft mirrors and retry once.
    try {
      evictOldestLocalMirrors(storage, 4, key);
      storage.setItem(key, serialized);
      return true;
    } catch {
      return false;
    }
  }
}

/** Synchronous read from `localStorage` mirror (zero-flicker mount restore). */
export function readDraftSync(docId: string): DraftRecord | null {
  const storage = storageOf(docId);
  if (!storage) return null;
  try {
    return parseDraftRecord(storage.getItem(storageKey(docId)));
  } catch {
    return null;
  }
}

/** Synchronously removes the `localStorage` mirror for a docId. */
export function deleteDraftSync(docId: string): void {
  const storage = storageOf(docId);
  if (!storage) return;
  try {
    storage.removeItem(storageKey(docId));
  } catch {
    // Ignore removal errors.
  }
}

// ── IndexedDB Layer (for drafts up to 10 MB) ─────────────────────────────────

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(IDB_NAME, IDB_VERSION);
      request.addEventListener("upgradeneeded", () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "docId" });
        }
      });
      request.addEventListener("success", () => {
        const db = request.result;
        db.addEventListener("close", () => {
          dbPromise = null;
        });
        resolve(db);
      });
      request.addEventListener("error", () => {
        dbPromise = null;
        resolve(null);
      });
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

function idbPut(db: IDBDatabase, record: DraftRecord): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(record);
      tx.addEventListener("complete", () => resolve());
      tx.addEventListener("error", () => resolve());
      tx.addEventListener("abort", () => resolve());
    } catch {
      resolve();
    }
  });
}

function idbGet(db: IDBDatabase, docId: string): Promise<DraftRecord | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(docId);
      req.addEventListener("success", () => {
        const val = req.result as unknown;
        if (
          typeof val === "object" &&
          val !== null &&
          typeof (val as DraftRecord).docId === "string" &&
          typeof (val as DraftRecord).content === "string" &&
          typeof (val as DraftRecord).updatedAt === "number"
        ) {
          resolve(val as DraftRecord);
        } else {
          resolve(null);
        }
      });
      req.addEventListener("error", () => resolve(null));
    } catch {
      resolve(null);
    }
  });
}

function idbDelete(db: IDBDatabase, docId: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(docId);
      tx.addEventListener("complete", () => resolve());
      tx.addEventListener("error", () => resolve());
      tx.addEventListener("abort", () => resolve());
    } catch {
      resolve();
    }
  });
}

function idbGetAll(db: IDBDatabase): Promise<DraftRecord[]> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).getAll();
      req.addEventListener("success", () => {
        const items = Array.isArray(req.result) ? req.result : [];
        resolve(
          items.filter(
            (item): item is DraftRecord =>
              typeof item === "object" &&
              item !== null &&
              typeof (item as DraftRecord).docId === "string" &&
              typeof (item as DraftRecord).content === "string" &&
              typeof (item as DraftRecord).updatedAt === "number",
          ),
        );
      });
      req.addEventListener("error", () => resolve([]));
    } catch {
      resolve([]);
    }
  });
}

/** Write draft to both sync localStorage mirror (if <= 100 KB) and IndexedDB. */
export async function writeDraft(record: DraftRecord): Promise<void> {
  writeDraftSync(record);
  if (record.content.length > IDB_MAX_CHARS || isSampleDoc(record.docId)) return;
  const db = await openDraftDb();
  if (!db) return;
  const stored: DraftRecord = {
    docId: record.docId,
    content: record.content,
    updatedAt: record.updatedAt,
    baseSha256: record.baseSha256 ?? null,
    baseMtimeMs: record.baseMtimeMs ?? null,
    baseVersion: record.baseVersion ?? null,
    baseContentHash:
      record.baseContentHash ??
      (typeof record.baseContent === "string" ? fastContentHash(record.baseContent) : null),
  };
  await idbPut(db, stored);
}

/** Read the newest draft across localStorage mirror and IndexedDB. */
export async function readDraft(docId: string): Promise<DraftRecord | null> {
  const local = readDraftSync(docId);
  if (isSampleDoc(docId)) return local;
  const db = await openDraftDb();
  const idb = db ? await idbGet(db, docId) : null;
  if (!local) return idb;
  if (!idb) return local;
  return idb.updatedAt > local.updatedAt ? idb : local;
}

/** Prune draft from both localStorage mirror and IndexedDB (called on confirmed save). */
export async function deleteDraft(docId: string): Promise<void> {
  deleteDraftSync(docId);
  if (isSampleDoc(docId)) return;
  const db = await openDraftDb();
  if (!db) return;
  await idbDelete(db, docId);
}

/** Rename a draft key (e.g. when a file is renamed or moved). */
export async function moveDraft(oldDocId: string, newDocId: string): Promise<void> {
  if (oldDocId === newDocId) return;
  const existing = await readDraft(oldDocId);
  if (!existing) return;
  await writeDraft({ ...existing, docId: newDocId });
  await deleteDraft(oldDocId);
}

/** List all pending drafts across both storage layers, deduplicated by newest timestamp. */
export async function listAllDrafts(): Promise<DraftRecord[]> {
  const merged = new Map<string, DraftRecord>();
  const storage = getLocalStorage();
  if (storage) {
    for (const { record } of listLocalDraftEntries(storage)) {
      merged.set(record.docId, record);
    }
  }
  const db = await openDraftDb();
  if (db) {
    const idbRecords = await idbGetAll(db);
    for (const record of idbRecords) {
      const existing = merged.get(record.docId);
      if (!existing || record.updatedAt > existing.updatedAt) {
        merged.set(record.docId, record);
      }
    }
  }
  return Array.from(merged.values());
}

/** Remove stale drafts older than `maxAgeMs` (default 14 days). */
export async function pruneStaleDrafts(maxAgeMs = DEFAULT_MAX_AGE_MS): Promise<number> {
  const cutoff = Date.now() - maxAgeMs;
  const all = await listAllDrafts();
  let removed = 0;
  for (const record of all) {
    if (record.updatedAt < cutoff) {
      await deleteDraft(record.docId);
      removed += 1;
    }
  }
  return removed;
}

/** Test-only helper to reset the cached IndexedDB promise between tests. */
export function __resetDraftJournalForTests(): void {
  dbPromise = null;
}
