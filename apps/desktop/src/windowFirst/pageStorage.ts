/**
 * Everything the window keeps in the browser's storage, taken out of one page
 * and put into another ("the port changed", carryStorage.ts).
 *
 * `readPageStorage` and `writePageStorage` run INSIDE a page: they are sent
 * there as text, so they use nothing from this file but their arguments.
 */

/** Set while a copy is being written: a half-written one is nobody's own. */
export const UNFINISHED_KEY = "uno:window-first:carrying";

export interface PageStorage {
  /** The content as text; the same content always gives the same text. */
  readonly text: string;
  readonly empty: boolean;
  /** Records that cannot leave their page (a folder the browser was allowed to read). */
  readonly skipped: number;
  /** A copy that was not finished. */
  readonly unfinished: boolean;
}

interface StoreDump {
  readonly name: string;
  readonly keyPath: string | string[] | null;
  readonly autoIncrement: boolean;
  readonly indexes: ReadonlyArray<{
    readonly name: string;
    readonly keyPath: string | string[];
    readonly unique: boolean;
    readonly multiEntry: boolean;
  }>;
  readonly records: ReadonlyArray<readonly [unknown, unknown]>;
}

interface StorageDump {
  readonly local: ReadonlyArray<readonly [string, string]>;
  readonly databases: ReadonlyArray<{
    readonly name: string;
    readonly version: number;
    readonly stores: ReadonlyArray<StoreDump>;
  }>;
}

/** The same content without these localStorage keys, as it would be read. */
export function withoutLocal(storage: PageStorage, keys: readonly string[]): PageStorage {
  const dump = JSON.parse(storage.text) as StorageDump;
  const local = dump.local.filter(([key]) => !keys.includes(key));
  return { ...storage, text: JSON.stringify({ ...dump, local }) };
}

/* oxlint-disable unicorn/consistent-function-scoping -- sent to a page as text: everything must be inside */

export async function readPageStorage(unfinishedKey: string): Promise<PageStorage> {
  const done = <T>(request: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      request.addEventListener("success", () => resolve(request.result));
      request.addEventListener("error", () => reject(request.error));
    });
  const base64 = (bytes: Uint8Array) => {
    let binary = "";
    for (let at = 0; at < bytes.length; at += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    }
    return btoa(binary);
  };
  // JSON for what JSON knows; `{$: kind}` for the rest. Throws for what cannot be copied.
  const pack = async (value: unknown): Promise<unknown> => {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number") {
      return Number.isFinite(value) && !Object.is(value, -0)
        ? value
        : { $: "number", v: Object.is(value, -0) ? "-0" : String(value) };
    }
    if (value === undefined) return { $: "undefined" };
    if (typeof value === "bigint") return { $: "bigint", v: String(value) };
    if (Array.isArray(value)) return Promise.all(value.map(pack));
    if (value instanceof Date) return { $: "date", v: value.getTime() };
    if (value instanceof ArrayBuffer) return { $: "buffer", v: base64(new Uint8Array(value)) };
    if (ArrayBuffer.isView(value)) {
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      return { $: "view", type: value.constructor.name, v: base64(bytes) };
    }
    if (value instanceof Blob) {
      const v = base64(new Uint8Array(await value.arrayBuffer()));
      return value instanceof File
        ? { $: "file", name: value.name, type: value.type, at: value.lastModified, v }
        : { $: "blob", type: value.type, v };
    }
    if (value instanceof Map) return { $: "map", v: await pack([...value]) };
    if (value instanceof Set) return { $: "set", v: await pack([...value]) };
    if (Object.getPrototypeOf(value) !== Object.prototype) {
      throw new Error(`cannot be copied: ${Object.prototype.toString.call(value)}`);
    }
    const entries: Array<[string, unknown]> = [];
    for (const [key, inner] of Object.entries(value)) entries.push([key, await pack(inner)]);
    return Object.hasOwn(value, "$") ? { $: "object", v: entries } : Object.fromEntries(entries);
  };

  let skipped = 0;
  let empty = true;
  const local: Array<[string, string]> = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)!;
    if (key !== unfinishedKey) local.push([key, localStorage.getItem(key)!]);
  }
  local.sort(([a], [b]) => (a < b ? -1 : 1));
  if (local.length > 0) empty = false;

  const databases: Array<StorageDump["databases"][number]> = [];
  const names = (await indexedDB.databases()).map((info) => info.name!).toSorted();
  for (const name of names) {
    const db = await done(indexedDB.open(name));
    try {
      const stores: StoreDump[] = [];
      for (const storeName of Array.from(db.objectStoreNames)) {
        const store = db.transaction(storeName, "readonly").objectStore(storeName);
        const { keyPath, autoIncrement } = store;
        const indexes = Array.from(store.indexNames).map((indexName) => {
          const index = store.index(indexName);
          return {
            name: index.name,
            keyPath: index.keyPath,
            unique: index.unique,
            multiEntry: index.multiEntry,
          };
        });
        // Both asked at once: a transaction ends as soon as nobody asks it anything.
        const [keys, values] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
        const records: Array<[unknown, unknown]> = [];
        for (const [index, key] of keys.entries()) {
          try {
            records.push([await pack(key), await pack(values[index])]);
          } catch {
            skipped += 1;
          }
        }
        if (records.length > 0) empty = false;
        stores.push({ name: storeName, keyPath, autoIncrement, indexes, records });
      }
      databases.push({ name, version: db.version, stores });
    } finally {
      db.close();
    }
  }
  return {
    text: JSON.stringify({ local, databases }),
    empty,
    skipped,
    unfinished: localStorage.getItem(unfinishedKey) !== null,
  };
}

/** Replaces everything that is there. */
export async function writePageStorage(text: string, unfinishedKey: string): Promise<void> {
  const done = <T>(request: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      request.addEventListener("success", () => resolve(request.result));
      request.addEventListener("error", () => reject(request.error));
    });
  const bytes = (packed: string) => Uint8Array.from(atob(packed), (char) => char.charCodeAt(0));
  const unpack = (packed: unknown): unknown => {
    if (packed === null || typeof packed !== "object") return packed;
    if (Array.isArray(packed)) return packed.map(unpack);
    if (!("$" in packed)) {
      return Object.fromEntries(Object.entries(packed).map(([key, value]) => [key, unpack(value)]));
    }
    const {
      $: kind,
      v,
      ...more
    } = packed as {
      $: string;
      v: never;
      name: string;
      type: string;
      at: number;
    };
    switch (kind) {
      case "undefined":
        return undefined;
      case "number":
        return Number(v);
      case "bigint":
        return BigInt(v);
      case "date":
        return new Date(v);
      case "buffer":
        return bytes(v).buffer;
      case "view": {
        const { buffer } = bytes(v);
        const View = (globalThis as unknown as Record<string, new (from: ArrayBuffer) => unknown>)[
          more.type
        ]!;
        return new View(buffer);
      }
      case "blob":
        return new Blob([bytes(v)], { type: more.type });
      case "file":
        return new File([bytes(v)], more.name, { type: more.type, lastModified: more.at });
      case "map":
        return new Map(unpack(v) as Array<[unknown, unknown]>);
      case "set":
        return new Set(unpack(v) as unknown[]);
      case "object":
        return Object.fromEntries(
          (v as Array<[string, unknown]>).map(([key, value]) => [key, unpack(value)]),
        );
      default:
        throw new Error(`unknown kind of value: ${kind}`);
    }
  };

  const dump = JSON.parse(text) as StorageDump;
  localStorage.setItem(unfinishedKey, "1");
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index)!;
    if (key !== unfinishedKey) localStorage.removeItem(key);
  }
  for (const { name } of await indexedDB.databases()) await done(indexedDB.deleteDatabase(name!));

  for (const [key, value] of dump.local) localStorage.setItem(key, value);
  for (const { name, version, stores } of dump.databases) {
    const opening = indexedDB.open(name, version);
    opening.addEventListener("upgradeneeded", () => {
      for (const { name: storeName, keyPath, autoIncrement, indexes } of stores) {
        const store = opening.result.createObjectStore(storeName, { keyPath, autoIncrement });
        for (const { name: id, keyPath: path, unique, multiEntry } of indexes) {
          store.createIndex(id, path, { unique, multiEntry });
        }
      }
    });
    const db = await done(opening);
    try {
      for (const { name: storeName, keyPath, records } of stores) {
        if (records.length === 0) continue;
        const transaction = db.transaction(storeName, "readwrite");
        const written = new Promise<void>((resolve, reject) => {
          transaction.addEventListener("complete", () => resolve());
          transaction.addEventListener("abort", () => reject(transaction.error));
        });
        const store = transaction.objectStore(storeName);
        for (const [key, value] of records) {
          if (keyPath === null) store.put(unpack(value), unpack(key) as IDBValidKey);
          else store.put(unpack(value));
        }
        await written;
      }
    } finally {
      db.close();
    }
  }
  localStorage.removeItem(unfinishedKey);
}
