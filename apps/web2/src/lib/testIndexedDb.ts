/**
 * Minimal in-memory IndexedDB mock for unit tests.
 * Supports version upgrades, multiple object stores, per-store transactions,
 * and injected failures (open errors, quota errors) without external packages.
 */
interface FakeStoreData {
  readonly keyPath: string;
  readonly records: Map<IDBValidKey, unknown>;
}

interface FakeDatabaseData {
  version: number;
  readonly stores: Map<string, FakeStoreData>;
}

export interface FakeIndexedDbControl {
  readonly factory: IDBFactory;
  readonly databases: Map<string, FakeDatabaseData>;
  openCalls: number;
  failOpen: Error | null;
  failPut: Error | null;
}

function makeDomStringList(names: ReadonlyArray<string>): DOMStringList {
  const list = [...names] as unknown as DOMStringList & string[];
  Object.defineProperty(list, "contains", {
    value: (name: string) => names.includes(name),
    enumerable: false,
  });
  Object.defineProperty(list, "item", {
    value: (index: number) => names[index] ?? null,
    enumerable: false,
  });
  return list;
}

class FakeRequest<T = unknown> extends EventTarget {
  result!: T;
  error: DOMException | null = null;
  readyState: IDBRequestReadyState = "pending";
  onsuccess: ((this: IDBRequest<T>, ev: Event) => unknown) | null = null;
  onerror: ((this: IDBRequest<T>, ev: Event) => unknown) | null = null;
  onupgradeneeded: ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null = null;

  succeed(value: T): void {
    this.result = value;
    this.readyState = "done";
    const ev = new Event("success");
    this.onsuccess?.call(this as unknown as IDBRequest<T>, ev);
    this.dispatchEvent(ev);
  }

  fail(error: Error): void {
    this.error =
      error instanceof DOMException ? error : new DOMException(error.message, error.name);
    this.readyState = "done";
    const ev = new Event("error");
    this.onerror?.call(this as unknown as IDBRequest<T>, ev);
    this.dispatchEvent(ev);
  }
}

class FakeTransaction extends EventTarget {
  error: DOMException | null = null;
  oncomplete: ((this: IDBTransaction, ev: Event) => unknown) | null = null;
  onerror: ((this: IDBTransaction, ev: Event) => unknown) | null = null;
  onabort: ((this: IDBTransaction, ev: Event) => unknown) | null = null;
  private pending = 0;
  private finished = false;
  private scheduled = false;
  private readonly dbData: FakeDatabaseData;
  private readonly control: FakeIndexedDbControl;

  constructor(dbData: FakeDatabaseData, control: FakeIndexedDbControl) {
    super();
    this.dbData = dbData;
    this.control = control;
  }

  private scheduleCommit(): void {
    if (this.scheduled || this.finished) return;
    this.scheduled = true;
    queueMicrotask(() => {
      if (this.finished || this.pending > 0) {
        this.scheduled = false;
        return;
      }
      this.finished = true;
      const ev = new Event("complete");
      this.oncomplete?.call(this as unknown as IDBTransaction, ev);
      this.dispatchEvent(ev);
    });
  }

  runOp<T>(fn: () => T): FakeRequest<T> {
    const req = new FakeRequest<T>();
    this.pending += 1;
    queueMicrotask(() => {
      try {
        const result = fn();
        this.pending -= 1;
        req.succeed(result);
        this.scheduleCommit();
      } catch (err) {
        this.pending -= 1;
        const error = err instanceof Error ? err : new Error(String(err));
        req.fail(error);
        this.abortWith(error);
      }
    });
    return req;
  }

  abortWith(error: Error): void {
    if (this.finished) return;
    this.finished = true;
    this.error =
      error instanceof DOMException ? error : new DOMException(error.message, error.name);
    const errEv = new Event("error");
    this.onerror?.call(this as unknown as IDBTransaction, errEv);
    this.dispatchEvent(errEv);
    const abortEv = new Event("abort");
    this.onabort?.call(this as unknown as IDBTransaction, abortEv);
    this.dispatchEvent(abortEv);
  }

  objectStore(name: string): IDBObjectStore {
    const storeData = this.dbData.stores.get(name);
    if (!storeData) {
      throw new DOMException(`Object store '${name}' not found.`, "NotFoundError");
    }
    return {
      get: (key: IDBValidKey) => this.runOp(() => storeData.records.get(key)),
      getAll: () => this.runOp(() => Array.from(storeData.records.values())),
      put: (value: unknown) =>
        this.runOp(() => {
          if (this.control.failPut) throw this.control.failPut;
          const key = (value as Record<string, IDBValidKey>)[storeData.keyPath];
          if (key === undefined) {
            throw new DOMException("Missing keyPath value.", "DataError");
          }
          storeData.records.set(key, value);
          return key;
        }),
      delete: (key: IDBValidKey) =>
        this.runOp(() => {
          storeData.records.delete(key);
          return undefined;
        }),
    } as unknown as IDBObjectStore;
  }
}

export function createFakeIndexedDb(): FakeIndexedDbControl {
  const databases = new Map<string, FakeDatabaseData>();
  const control: FakeIndexedDbControl = {
    databases,
    openCalls: 0,
    failOpen: null,
    failPut: null,
    factory: {
      open(name: string, version = 1) {
        control.openCalls += 1;
        const req = new FakeRequest<IDBDatabase>();
        queueMicrotask(() => {
          if (control.failOpen) {
            req.fail(control.failOpen);
            return;
          }
          let dbData = databases.get(name);
          const isNew = !dbData;
          if (!dbData) {
            dbData = { version: 0, stores: new Map() };
            databases.set(name, dbData);
          }
          const currentDb = dbData;
          const db = {
            name,
            get version() {
              return currentDb.version;
            },
            get objectStoreNames() {
              return makeDomStringList(Array.from(currentDb.stores.keys()));
            },
            createObjectStore(storeName: string, options?: IDBObjectStoreParameters) {
              const keyPath = typeof options?.keyPath === "string" ? options.keyPath : "id";
              if (!currentDb.stores.has(storeName)) {
                currentDb.stores.set(storeName, { keyPath, records: new Map() });
              }
              return {} as IDBObjectStore;
            },
            transaction(storeNames: string | string[]) {
              const first = Array.isArray(storeNames) ? storeNames[0]! : storeNames;
              if (!currentDb.stores.has(first)) {
                throw new DOMException(`Object store '${first}' not found.`, "NotFoundError");
              }
              return new FakeTransaction(currentDb, control) as unknown as IDBTransaction;
            },
            close() {},
            onversionchange: null,
          } as unknown as IDBDatabase;

          req.result = db;
          if (isNew || version > currentDb.version) {
            const oldVersion = currentDb.version;
            currentDb.version = version;
            const upgradeEv = new Event("upgradeneeded") as IDBVersionChangeEvent;
            Object.defineProperty(upgradeEv, "oldVersion", { value: oldVersion });
            Object.defineProperty(upgradeEv, "newVersion", { value: version });
            try {
              req.onupgradeneeded?.call(req as unknown as IDBOpenDBRequest, upgradeEv);
              req.dispatchEvent(upgradeEv);
            } catch (err) {
              req.fail(err instanceof Error ? err : new Error(String(err)));
              return;
            }
          }
          req.succeed(db);
        });
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory,
  };
  return control;
}
