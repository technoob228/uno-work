import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";

import { readBrowserClientSettings, writeBrowserClientSettings } from "./clientPersistenceStorage";
import { reconcileViewState, VIEW_STATE_KEYS } from "./viewStatePersistence";

const load = vi.hoisted(() => ({ failures: 0 }));

// Hoisted: a mock registered between module resets does not always take.
vi.mock("./localApi", () => ({
  ensureLocalApi: () => ({
    persistence: {
      getClientSettings: async () => {
        if (load.failures-- > 0) throw new Error("storage is busy");
        return readBrowserClientSettings();
      },
      setClientSettings: async (value: never) => writeBrowserClientSettings(value),
    },
  }),
}));

const PROJECTS = "uno-work:sidebar:project-filter";
const FOLDS = "uno-work:sidebar:folded-projects";
const SETTINGS = "t3code:client-settings:v1";

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => void store.set(key, value),
    removeItem: (key) => void store.delete(key),
    clear: () => store.clear(),
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

it("a full storage keeps the other settings loading", () => {
  const storage = {
    getItem: () => null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => {},
  };
  const saved = { "uno-work:sidebar:project-filter": '["landing"]' };
  expect(reconcileViewState(saved, storage)).toEqual({ next: saved, changed: false, restored: [] });
});

describe("view state across updates", () => {
  it("covers the filters and folds", () => {
    expect(VIEW_STATE_KEYS).toContain(PROJECTS);
    expect(VIEW_STATE_KEYS).toContain(FOLDS);
  });

  it("puts saved values back into an empty storage (the app moved to another port)", () => {
    const storage = memoryStorage();
    const result = reconcileViewState({ [PROJECTS]: '["a"]' }, storage);
    expect(storage.getItem(PROJECTS)).toBe('["a"]');
    expect(result).toMatchObject({ changed: false, restored: [PROJECTS] });
  });

  it("adopts what only storage has (saved before the copy existed)", () => {
    const result = reconcileViewState({}, memoryStorage({ [FOLDS]: '["x"]' }));
    expect(result.next).toEqual({ [FOLDS]: '["x"]' });
    expect(result.changed).toBe(true);
  });

  it("keeps a cleared filter cleared", () => {
    const storage = memoryStorage({ [PROJECTS]: '["stale"]' });
    reconcileViewState({ [PROJECTS]: "null" }, storage);
    expect(storage.getItem(PROJECTS)).toBeNull();
  });

  it("lets a choice made before loading win over the saved one", () => {
    const storage = memoryStorage({ [PROJECTS]: '["new"]' });
    const result = reconcileViewState({ [PROJECTS]: '["old"]' }, storage, new Set([PROJECTS]));
    expect(storage.getItem(PROJECTS)).toBe('["new"]');
    expect(result.next[PROJECTS]).toBe('["new"]');
  });
});

describe("client settings across updates", () => {
  let storage: Storage;
  let window_: EventTarget & { localStorage: Storage };

  beforeEach(() => {
    vi.resetModules();
    storage = memoryStorage();
    window_ = Object.assign(new EventTarget(), { localStorage: storage });
    vi.stubGlobal("window", window_);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const stored = () => JSON.parse(storage.getItem(SETTINGS) ?? "{}") as Record<string, unknown>;

  it("adds new fields on top of an older save and keeps the rest", async () => {
    storage.setItem(SETTINGS, JSON.stringify({ sidebarThreadSortOrder: "created_at" }));
    storage.setItem(PROJECTS, '["a"]');
    const settings = await import("./hooks/useSettings");
    await settings.ensureClientSettingsHydrated();
    expect(settings.getClientSettings().sidebarThreadSortOrder).toBe("created_at");
    expect(stored().sidebarThreadSortOrder).toBe("created_at");
    expect(stored().sidebarViewState).toEqual({ [PROJECTS]: '["a"]' });
  });

  it("one unreadable value does not reset the others; unknown ones are kept", async () => {
    storage.setItem(
      SETTINGS,
      JSON.stringify({
        sidebarThreadSortOrder: "something_newer",
        sidebarProjectSortOrder: "manual",
        fromANewerVersion: 1,
      }),
    );
    const settings = await import("./hooks/useSettings");
    await settings.ensureClientSettingsHydrated();
    expect(settings.getClientSettings().sidebarProjectSortOrder).toBe("manual");
    expect(settings.getClientSettings().sidebarThreadSortOrder).toBe(
      DEFAULT_CLIENT_SETTINGS.sidebarThreadSortOrder,
    );
    expect(stored().fromANewerVersion).toBe(1);
  });

  it("settings that failed to load are not overwritten", async () => {
    storage.setItem(SETTINGS, JSON.stringify({ sidebarProjectSortOrder: "manual" }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const settings = await import("./hooks/useSettings");
    load.failures = 1;
    await settings.ensureClientSettingsHydrated();
    expect(stored()).toEqual({ sidebarProjectSortOrder: "manual" });
    // The next change loads first, then writes on top.
    settings.updateClientSettings({ sidebarHideWorkingChats: true });
    await settings.ensureClientSettingsHydrated();
    expect(stored()).toMatchObject({
      sidebarProjectSortOrder: "manual",
      sidebarHideWorkingChats: true,
    });
  });

  it("a change made before loading does not save defaults over the rest", async () => {
    storage.setItem(SETTINGS, JSON.stringify({ sidebarProjectSortOrder: "manual" }));
    const settings = await import("./hooks/useSettings");
    settings.updateClientSettings({ sidebarHideWorkingChats: true });
    await settings.ensureClientSettingsHydrated();
    expect(stored().sidebarProjectSortOrder).toBe("manual");
    expect(stored().sidebarHideWorkingChats).toBe(true);
  });
});
