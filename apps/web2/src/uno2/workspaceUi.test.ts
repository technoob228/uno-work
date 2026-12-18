import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getSharedFluidBotsClient, resetSharedFluidBotsClient } from "./fluidBotsClient";
import type { WorkspaceBlock } from "./types";
import {
  accentHexForWidgets,
  addBlock,
  applyWorkspaceUIPatch,
  botDocBlockId,
  contrastForegroundForHex,
  createDefaultWorkspaceUI,
  ensurePinnedSidebarBlock,
  findPinnedItem,
  isSafePinnedUrl,
  isSafeWorkspaceUrl,
  isValidHexColor,
  lookCss,
  matchingSidebarPreset,
  MAX_PINNED_ITEMS,
  MAX_WORKSPACE_BLOCKS,
  moveBlock,
  normalizeAccent,
  normalizeHexColor,
  normalizePinnedItem,
  normalizePinnedItems,
  normalizeWorkspaceUI,
  parseBotDocBlockId,
  parseWidgetBlockId,
  pinnedItemTargetKey,
  removeBlock,
  reorderPinned,
  restoreWorkspaceUI,
  resizeBlock,
  resolveAccentHex,
  setBlockHidden,
  sidebarWidgetHeight,
  widgetBlockId,
  workspacePresetTemplate,
} from "./workspaceUiModel";
import {
  resetWorkspaceUiStoreForTests,
  selectWorkspaceChangeBanner,
  useWorkspaceUiStore,
  WORKSPACE_UI_CACHE_KEY,
} from "./workspaceUiStore";

describe("workspaceUiModel", () => {
  it("recognizes a preset's sidebar, and a custom one as none", () => {
    expect(matchingSidebarPreset(workspacePresetTemplate("default").sidebar)).toBe("default");
    expect(matchingSidebarPreset(workspacePresetTemplate("developer").sidebar)).toBe("developer");
    const custom = workspacePresetTemplate("default").sidebar.slice(1);
    expect(matchingSidebarPreset(custom)).toBeUndefined();
  });

  it("has the four presets from the spec", () => {
    const types = (preset: Parameters<typeof workspacePresetTemplate>[0]) =>
      workspacePresetTemplate(preset).sidebar.map((block) =>
        block.hidden ? `${block.type}(hidden)` : block.type,
      );
    expect(types("default")).toEqual(["places", "bots", "threads"]);
    // Needs you is never there by default (Misha 14.12); "Add widget" brings it.
    expect(types("founder")).toEqual(["bots", "places", "apps", "threads(hidden)"]);
    expect(types("developer")).toEqual(["places", "threads", "bots"]);
    expect(types("minimal")).toEqual(["bots", "places"]);
    expect(workspacePresetTemplate("default").home.map((block) => block.id)).toEqual([
      "home-in-progress",
      "home-widgets",
    ]);
    expect(workspacePresetTemplate("minimal").home.map((block) => block.id)).toEqual([
      "home-in-progress",
    ]);
    expect(workspacePresetTemplate("developer").look.density).toBe("compact");
    expect(workspacePresetTemplate("default").look).toEqual({
      accent: "indigo",
      sidebar: "plain",
      density: "normal",
      text_size: "m",
    });
  });

  it("accepts only preset accents and strict #RRGGBB", () => {
    expect(isValidHexColor("#2563eb")).toBe(true);
    expect(normalizeHexColor("#2563eb")).toBe("#2563EB");
    expect(normalizeAccent("Indigo")).toBe("indigo");
    expect(normalizeAccent(" #10b981 ")).toBe("#10B981");
    for (const bad of [
      "#fff",
      "rgb(0,0,0)",
      "var(--x)",
      "red",
      "#2563eb;}body{display:none",
      "#12345g",
      42,
    ]) {
      expect(normalizeAccent(bad)).toBeNull();
    }
    expect(resolveAccentHex("indigo")).toMatch(/^#[0-9A-F]{6}$/);
    expect(resolveAccentHex("#10b981")).toBe("#10B981");
    expect(accentHexForWidgets("indigo")).toBeNull();
    expect(accentHexForWidgets("#10b981")).toBe("#10B981");
    expect(contrastForegroundForHex("#FFE066")).toBe("#111111");
    expect(contrastForegroundForHex("#1E3A8A")).toBe("#ffffff");
  });

  it("writes the look as token overrides only", () => {
    const base = createDefaultWorkspaceUI().look;
    expect(lookCss(base)).toBe(
      ":root{--primary:oklch(0.52 0.16 273);--ring:oklch(0.52 0.16 273);--primary-foreground:#ffffff;}\n" +
        ":root.dark{--primary:oklch(0.72 0.13 273);--ring:oklch(0.72 0.13 273);--primary-foreground:#111111;}",
    );
    const custom = lookCss({ ...base, accent: "#FFE066", sidebar: "tinted", text_size: "l" });
    expect(custom).toContain("--primary:#FFE066");
    expect(custom).toContain("--primary-foreground:#111111");
    expect(custom).toContain("color-mix(in srgb, oklch(98.5% 0 0) 93%, #FFE066)");
    expect(custom).toContain("color-mix(in srgb, #141416 88%, #FFE066)");
    expect(custom).toContain("html{font-size:17.5px;}");
    expect(lookCss({ ...base, text_size: "s" })).toContain("html{font-size:15px;}");
    expect(lookCss({ ...base, density: "compact" })).toContain("--uno-row-h:1.625rem");
    // A hostile accent never reaches the CSS.
    expect(lookCss({ ...base, accent: "red;}html{display:none" })).not.toContain("display:none");
  });

  it("round-trips widget and doc ids inside the service's id charset", () => {
    const widget = widgetBlockId("env:Mac mini", "pult/дашборд");
    expect(widget).toMatch(/^[a-zA-Z0-9_.:-]+$/);
    expect(parseWidgetBlockId(widget)).toEqual({ envId: "env:Mac mini", appId: "pult/дашборд" });
    const doc = botDocBlockId("cooper", "doc_1.md");
    expect(parseBotDocBlockId(doc)).toEqual({ botId: "cooper", docId: "doc_1.md" });
    expect(parseBotDocBlockId("doc:plan")).toEqual({ botId: null, docId: "plan" });
    expect(parseWidgetBlockId("bots")).toBeNull();
    expect(sidebarWidgetHeight("s")).toBe(112);
    expect(sidebarWidgetHeight(undefined)).toBe(196);
    expect(sidebarWidgetHeight("l")).toBe(300);
  });

  it("normalizes stored settings: valid blocks once, safe urls, no product limit below 60", () => {
    const ui = normalizeWorkspaceUI({
      version: 4,
      preset: "nope",
      sidebar: [
        { id: "places", type: "places" },
        { id: "places", type: "places" },
        { id: "x", type: "unknown" },
        { id: "v1", type: "custom-view", url: "javascript:alert(1)" },
        { id: "v2", type: "custom-view", url: "https://example.com/board" },
        ...Array.from({ length: 70 }, (_, i) => ({ id: `w${i}`, type: "widget", app_id: `a${i}` })),
      ],
      look: { accent: "url(x)", sidebar: "tinted" },
    });
    expect(ui.version).toBe(4);
    expect(ui.preset).toBeUndefined();
    expect(ui.sidebar).toHaveLength(MAX_WORKSPACE_BLOCKS);
    expect(ui.sidebar.filter((block) => block.id === "places")).toHaveLength(1);
    expect(ui.sidebar.some((block) => block.id === "v1")).toBe(false);
    expect(ui.sidebar.some((block) => block.id === "v2")).toBe(true);
    expect(ui.look).toEqual({
      accent: "indigo",
      sidebar: "tinted",
      density: "normal",
      text_size: "m",
    });
    // An untouched old default Home loses its Needs you.
    expect(ui.home.map((block) => block.id)).toEqual(["home-in-progress", "home-widgets"]);
  });

  it("keeps places in the sidebar and resizes only widgets and docs", () => {
    const list = workspacePresetTemplate("default").sidebar;
    expect(removeBlock(list, "places", "sidebar")).toBe(list);
    expect(setBlockHidden(list, "places", true, "sidebar")).toBe(list);
    expect(removeBlock(list, "bots", "sidebar").map((block) => block.id)).toEqual([
      "places",
      "threads",
    ]);
    expect(setBlockHidden(list, "threads", true, "sidebar")[2]).toMatchObject({ hidden: true });

    const widget: WorkspaceBlock = {
      id: widgetBlockId("e", "pult"),
      type: "widget",
      env_id: "e",
      app_id: "pult",
    };
    const withWidget = addBlock(list, widget, 1);
    expect(withWidget.map((block) => block.type)).toEqual(["places", "widget", "bots", "threads"]);
    expect(addBlock(withWidget, widget)).toBe(withWidget);
    expect(resizeBlock(withWidget, widget.id, "l")[1]).toMatchObject({ size: "l" });
    expect(resizeBlock(withWidget, "bots", "l")).toBe(withWidget);
    expect(moveBlock(withWidget, "threads", "places").map((block) => block.id)[0]).toBe("threads");
    expect(moveBlock(withWidget, "places", 99).at(-1)?.id).toBe("places");
  });

  it("applies a patch like the service: preset, then explicit look; layout edits drop the preset", () => {
    const base = createDefaultWorkspaceUI("2026-12-13T00:00:00Z");
    const preset = applyWorkspaceUIPatch(base, { preset: "developer", look: { accent: "sky" } });
    expect(preset.mutated).toBe(true);
    expect(preset.ui).toMatchObject({ version: 2, preset: "developer", can_undo: true });
    expect(preset.ui.look).toMatchObject({ accent: "sky", density: "compact" });
    expect(preset.changes).toEqual(["Applied developer preset", "Accent → sky"]);

    const edited = applyWorkspaceUIPatch(preset.ui, {
      sidebar: removeBlock(preset.ui.sidebar, "bots", "sidebar"),
    });
    expect(edited.ui.preset).toBeUndefined();
    expect(edited.ui.changed_by?.kind).toBe("user");

    expect(applyWorkspaceUIPatch(edited.ui, { look: { accent: "sky" } }).mutated).toBe(false);
  });
});

function fakeStorage(map: Map<string, string>) {
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe("workspaceUiStore", () => {
  const local = new Map<string, string>();
  const originalWindow = globalThis.window;

  beforeEach(() => {
    local.clear();
    Object.defineProperty(globalThis, "window", {
      value: {
        location: { search: "", hostname: "localhost" },
        localStorage: fakeStorage(local),
        sessionStorage: fakeStorage(new Map()),
      },
      configurable: true,
      writable: true,
    });
    resetSharedFluidBotsClient();
    resetWorkspaceUiStoreForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetSharedFluidBotsClient();
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
  });

  it("starts from the cache, then syncs with the service", async () => {
    local.set(
      WORKSPACE_UI_CACHE_KEY,
      JSON.stringify({
        ui: { ...createDefaultWorkspaceUI(), preset: "minimal", version: 9 },
        syncedVersion: 9,
      }),
    );
    resetWorkspaceUiStoreForTests({ keepCache: true });
    expect(useWorkspaceUiStore.getState().ui).toMatchObject({ preset: "minimal", version: 9 });
    expect(useWorkspaceUiStore.getState().status).toBe("local");

    await useWorkspaceUiStore.getState().hydrate();
    const state = useWorkspaceUiStore.getState();
    expect(state.status).toBe("synced");
    expect(state.ui.preset).toBe("default");
    expect(JSON.parse(local.get(WORKSPACE_UI_CACHE_KEY)!).syncedVersion).toBe(state.ui.version);
  });

  it("changes locally at once, syncs with PATCH, and undoes on the service", async () => {
    const store = useWorkspaceUiStore.getState();
    await store.hydrate();
    store.applyPreset("founder");
    expect(useWorkspaceUiStore.getState().ui.preset).toBe("founder");
    store.setLook({ accent: "#2563eb" });
    expect(useWorkspaceUiStore.getState().ui.look.accent).toBe("#2563EB");
    store.toggleSidebarBlockHidden("threads");
    store.removeSidebarBlock("places");
    expect(useWorkspaceUiStore.getState().ui.sidebar.some((block) => block.id === "places")).toBe(
      true,
    );
    await useWorkspaceUiStore.getState().refreshWorkspaceUI();

    const server = await getSharedFluidBotsClient().getWorkspaceUI();
    expect(server.look.accent).toBe("#2563EB");
    expect(server.sidebar.find((block) => block.id === "threads")?.hidden).toBeUndefined();
    expect(useWorkspaceUiStore.getState().ui.version).toBe(server.version);

    await useWorkspaceUiStore.getState().undo();
    expect(useWorkspaceUiStore.getState().ui.sidebar.find((b) => b.id === "threads")?.hidden).toBe(
      true,
    );
    await useWorkspaceUiStore.getState().reset();
    expect(useWorkspaceUiStore.getState().ui.preset).toBe("default");
    expect((await getSharedFluidBotsClient().getWorkspaceUI()).preset).toBe("default");
  });

  it("keeps offline changes, undoes them locally, and pushes them when the service is back", async () => {
    await useWorkspaceUiStore.getState().hydrate();
    const client = getSharedFluidBotsClient();
    const patch = vi.spyOn(client, "patchWorkspaceUI").mockRejectedValueOnce(new Error("offline"));
    useWorkspaceUiStore.getState().setLook({ sidebar: "tinted" });
    await useWorkspaceUiStore.getState().refreshWorkspaceUI();
    expect(patch).toHaveBeenCalledTimes(2);
    expect(useWorkspaceUiStore.getState()).toMatchObject({ status: "synced", unsynced: false });
    expect((await client.getWorkspaceUI()).look.sidebar).toBe("tinted");

    vi.spyOn(client, "undoWorkspaceUI").mockRejectedValueOnce(new Error("offline"));
    patch.mockRejectedValueOnce(new Error("offline"));
    useWorkspaceUiStore.getState().setLook({ density: "compact" });
    await useWorkspaceUiStore.getState().undo();
    const state = useWorkspaceUiStore.getState();
    expect(state.ui.look.density).toBe("normal");
    expect(state.status).toBe("offline");
  });

  it("shows a bot's change banner until it is closed", async () => {
    await getSharedFluidBotsClient().sendMessage("cooper", { text: "Make my sidebar tinted" });
    await useWorkspaceUiStore.getState().refreshWorkspaceUI();
    const banner = selectWorkspaceChangeBanner(useWorkspaceUiStore.getState());
    expect(banner).toMatchObject({ kind: "bot", label: "Cooper" });
    useWorkspaceUiStore.getState().dismissChangeBanner();
    expect(selectWorkspaceChangeBanner(useWorkspaceUiStore.getState())).toBeNull();
  });
});

// ── Pinned items ─────────────────────────────────────────────────────────────

const AT = "2026-12-13T10:00:00Z";

describe("pinned items (model)", () => {
  it("allows https, http and app paths for pins, but keeps custom-view urls strict", () => {
    expect(isSafePinnedUrl("https://uno.place/docs")).toBe(true);
    expect(isSafePinnedUrl("http://localhost:3000")).toBe(true);
    expect(isSafePinnedUrl("/apps/notes")).toBe(true);
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      "//evil.example",
      "https://a b",
      "https://a\\b",
      "",
    ]) {
      expect(isSafePinnedUrl(bad)).toBe(false);
    }
    expect(isSafeWorkspaceUrl("http://localhost:3000")).toBe(false);
  });

  it("normalizes each kind and rejects pins without a safe target", () => {
    expect(
      normalizePinnedItem({ kind: "folder", path: "~/projects/app///", id: "p1" }, AT),
    ).toEqual({ id: "p1", kind: "folder", label: "app", path: "~/projects/app", created_at: AT });
    expect(normalizePinnedItem({ kind: "folder", path: "/", id: "root" }, AT)?.path).toBe("/");
    expect(
      normalizePinnedItem({ kind: "site", url: "https://uno.place/changelog", id: "s" }, AT),
    ).toMatchObject({ label: "uno.place/changelog", url: "https://uno.place/changelog" });
    expect(
      normalizePinnedItem(
        { kind: "doc", bot_id: "cooper", doc_id: "doc_plan", env_id: "e", id: "d" },
        AT,
      ),
    ).toEqual({
      id: "d",
      kind: "doc",
      label: "doc_plan",
      bot_id: "cooper",
      doc_id: "doc_plan",
      created_at: AT,
    });
    expect(
      normalizePinnedItem({ kind: "app", app_id: "notes", env_id: "env-1" }, AT),
    ).toMatchObject({ kind: "app", app_id: "notes", env_id: "env-1" });
    expect(normalizePinnedItem({ kind: "file", path: "/a\u0000b" })).toBeNull();
    expect(normalizePinnedItem({ kind: "file", path: "/" + "a".repeat(600) })).toBeNull();
    expect(normalizePinnedItem({ kind: "site", url: "javascript:alert(1)" })).toBeNull();
    expect(normalizePinnedItem({ kind: "site" })).toBeNull();
    expect(normalizePinnedItem({ kind: "doc", bot_id: "cooper" })).toBeNull();
    expect(normalizePinnedItem({ kind: "app" })).toBeNull();
    expect(normalizePinnedItem({ kind: "widget", path: "/x" })).toBeNull();
    expect(normalizePinnedItem({ kind: "file", path: "/x", pinned_by: "admin" })?.pinned_by).toBe(
      undefined,
    );
  });

  it("keys targets like the service and dedupes by id and by target", () => {
    expect(pinnedItemTargetKey({ kind: "folder", path: "/srv/app/" })).toBe("folder:/srv/app");
    expect(pinnedItemTargetKey({ kind: "doc", bot_id: "cooper", doc_id: "d1" })).toBe(
      "doc:cooper:d1",
    );
    expect(pinnedItemTargetKey({ kind: "doc", doc_id: "d1" })).toBe("doc:d1");
    expect(pinnedItemTargetKey({ kind: "app", url: "/apps/x" })).toBe("app:/apps/x");
    const items = normalizePinnedItems(
      [
        { id: "a", kind: "folder", path: "/srv/app" },
        { id: "b", kind: "folder", path: "/srv/app/" },
        { id: "a", kind: "site", url: "https://uno.place" },
        { id: "c", kind: "site", url: "https://uno.place" },
        { kind: "site", url: "javascript:void 0" },
      ],
      AT,
    );
    expect(items.map((item) => item.id)).toEqual(["a", "c"]);
    const many = Array.from({ length: 60 }, (_, i) => ({ kind: "file", path: `/f${i}.md` }));
    expect(normalizePinnedItems(many)).toHaveLength(MAX_PINNED_ITEMS);
    expect(findPinnedItem(items, { kind: "folder", path: "/srv/app/" })?.id).toBe("a");
    expect(findPinnedItem(items, { kind: "file", path: "/srv/app" })).toBeUndefined();
  });

  it("surfaces the Pinned block: after places, else before threads, unhiding it", () => {
    const ids = (list: readonly WorkspaceBlock[]) =>
      list.map((block) => (block.hidden ? `${block.id}(hidden)` : block.id));
    const tpl = workspacePresetTemplate("default").sidebar;
    expect(ids(ensurePinnedSidebarBlock(tpl))).toEqual(["places", "pinned", "bots", "threads"]);
    const noPlaces = tpl.filter((block) => block.type !== "places");
    expect(ids(ensurePinnedSidebarBlock(noPlaces))).toEqual(["bots", "pinned", "threads"]);
    expect(ids(ensurePinnedSidebarBlock([{ id: "bots", type: "bots" }]))).toEqual([
      "bots",
      "pinned",
    ]);
    const hidden: WorkspaceBlock[] = [...tpl, { id: "pinned", type: "pinned", hidden: true }];
    expect(ids(ensurePinnedSidebarBlock(hidden)).at(-1)).toBe("pinned");
    const shown = ensurePinnedSidebarBlock(tpl);
    expect(ensurePinnedSidebarBlock(shown)).toBe(shown);
  });

  it("applies pin_item / unpin_item_id / pinned_items like the service", () => {
    const base = createDefaultWorkspaceUI(AT);
    const pinned = applyWorkspaceUIPatch(
      base,
      { pin_item: { kind: "site", url: "https://uno.place", id: "s1", pinned_by: "user" } },
      AT,
    );
    expect(pinned.mutated).toBe(true);
    expect(pinned.ui.pinned_items).toEqual([
      {
        id: "s1",
        kind: "site",
        label: "uno.place",
        url: "https://uno.place",
        pinned_by: "user",
        created_at: AT,
      },
    ]);
    expect(pinned.ui.sidebar.map((block) => block.id)).toEqual([
      "places",
      "pinned",
      "bots",
      "threads",
    ]);
    expect(pinned.ui.preset).toBeUndefined();
    expect(pinned.changes).toEqual(['Pinned "uno.place"', "Added Pinned to sidebar"]);

    // Same target again: an update, the id and created_at kept.
    const relabeled = applyWorkspaceUIPatch(
      pinned.ui,
      { pin_item: { kind: "site", url: "https://uno.place", label: "Uno" } },
      "2026-12-14T00:00:00Z",
    );
    expect(relabeled.ui.pinned_items).toMatchObject([{ id: "s1", label: "Uno", created_at: AT }]);

    const second = applyWorkspaceUIPatch(relabeled.ui, {
      pin_item: { kind: "folder", path: "/srv/app", id: "f1" },
    });
    const reordered = applyWorkspaceUIPatch(second.ui, {
      pinned_items: reorderPinned(second.ui.pinned_items ?? [], ["f1"]),
    });
    expect(reordered.ui.pinned_items?.map((item) => item.id)).toEqual(["f1", "s1"]);

    const unpinned = applyWorkspaceUIPatch(reordered.ui, { unpin_item_id: "f1" });
    expect(unpinned.ui.pinned_items?.map((item) => item.id)).toEqual(["s1"]);
    expect(applyWorkspaceUIPatch(unpinned.ui, { unpin_item_id: "missing" }).mutated).toBe(false);
    const empty = applyWorkspaceUIPatch(unpinned.ui, { unpin_item_id: "s1" });
    expect(empty.ui.pinned_items).toBeUndefined();

    // Invalid pins change nothing; a full list stays full.
    expect(applyWorkspaceUIPatch(base, { pin_item: { kind: "site", url: "data:x" } }).mutated).toBe(
      false,
    );
    const full = normalizeWorkspaceUI({
      ...base,
      pinned_items: Array.from({ length: 50 }, (_, i) => ({ kind: "file", path: `/f${i}.md` })),
    });
    expect(
      applyWorkspaceUIPatch(full, { pin_item: { kind: "file", path: "/one-more.md" } }).mutated,
    ).toBe(false);
  });

  it("restores pins with an undo snapshot and keeps them in the normalized cache", () => {
    const base = createDefaultWorkspaceUI(AT);
    const pinned = applyWorkspaceUIPatch(base, {
      pin_item: { kind: "doc", bot_id: "cooper", doc_id: "doc_plan", id: "d1" },
    }).ui;
    const cleared = applyWorkspaceUIPatch(pinned, { unpin_item_id: "d1" }).ui;
    const restored = restoreWorkspaceUI(cleared, pinned, { canUndo: false, now: AT });
    expect(restored.pinned_items?.map((item) => item.id)).toEqual(["d1"]);
    expect(normalizeWorkspaceUI(JSON.parse(JSON.stringify(restored))).pinned_items).toHaveLength(1);
    expect(reorderPinned(pinned.pinned_items ?? [], ["d1"])).toBe(pinned.pinned_items);
  });
});

describe("pinned items (store)", () => {
  /** Waits for the queued PATCHes (a refresh runs after them on the same chain). */
  const flush = () => useWorkspaceUiStore.getState().refreshWorkspaceUI();
  const local = new Map<string, string>();
  const originalWindow = globalThis.window;

  beforeEach(() => {
    local.clear();
    Object.defineProperty(globalThis, "window", {
      value: {
        location: { search: "", hostname: "localhost" },
        localStorage: fakeStorage(local),
        sessionStorage: fakeStorage(new Map()),
      },
      configurable: true,
      writable: true,
    });
    resetSharedFluidBotsClient();
    resetWorkspaceUiStoreForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetSharedFluidBotsClient();
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
  });

  it("pins optimistically, surfaces Pinned, and sends pin_item with the same id", async () => {
    const store = useWorkspaceUiStore.getState();
    await store.hydrate();
    const patch = vi.spyOn(getSharedFluidBotsClient(), "patchWorkspaceUI");
    store.pinItem({ kind: "folder", path: "~/projects/app/", label: "app" });
    const local = useWorkspaceUiStore.getState().ui;
    const pin = local.pinned_items?.[0];
    expect(pin).toMatchObject({ kind: "folder", path: "~/projects/app", pinned_by: "user" });
    expect(local.sidebar.map((block) => block.id)).toEqual(["places", "pinned", "bots", "threads"]);
    expect(
      useWorkspaceUiStore.getState().isPinned({ kind: "folder", path: "~/projects/app" }),
    ).toBe(true);
    await flush();
    expect(patch).toHaveBeenCalledWith({
      pin_item: {
        kind: "folder",
        path: "~/projects/app/",
        label: "app",
        pinned_by: "user",
        id: pin!.id,
      },
    });
    const server = await getSharedFluidBotsClient().getWorkspaceUI();
    expect(server.pinned_items?.map((item) => item.id)).toEqual([pin!.id]);

    // Pinning the same target again reuses the pin.
    useWorkspaceUiStore.getState().pinItem({ kind: "folder", path: "~/projects/app" });
    expect(useWorkspaceUiStore.getState().ui.pinned_items).toHaveLength(1);
  });

  it("unpins, reorders (unlisted pins stay at the end) and undoes", async () => {
    const store = useWorkspaceUiStore.getState();
    await store.hydrate();
    store.pinItem({ kind: "site", url: "https://uno.place", id: "s1" });
    store.pinItem({ kind: "file", path: "/srv/notes.md", id: "f1" });
    store.pinItem({ kind: "app", app_id: "notes", id: "a1" });
    await flush();
    const patch = vi.spyOn(getSharedFluidBotsClient(), "patchWorkspaceUI");
    useWorkspaceUiStore.getState().reorderPinnedItems(["a1", "missing", "s1"]);
    const order = () => useWorkspaceUiStore.getState().ui.pinned_items?.map((item) => item.id);
    expect(order()).toEqual(["a1", "s1", "f1"]);
    await flush();
    expect(patch.mock.calls.at(-1)?.[0].pinned_items?.map((item) => item.id)).toEqual([
      "a1",
      "s1",
      "f1",
    ]);
    useWorkspaceUiStore.getState().reorderPinnedItems(["a1", "s1", "f1"]);
    await flush();
    expect(patch).toHaveBeenCalledTimes(1);

    useWorkspaceUiStore.getState().unpinItem("s1");
    expect(order()).toEqual(["a1", "f1"]);
    await flush();
    expect(patch.mock.calls.at(-1)?.[0]).toEqual({ unpin_item_id: "s1" });
    expect(
      useWorkspaceUiStore.getState().isPinned({ kind: "site", url: "https://uno.place" }),
    ).toBe(false);

    await useWorkspaceUiStore.getState().undo();
    expect(order()).toEqual(["a1", "s1", "f1"]);
    expect((await getSharedFluidBotsClient().getWorkspaceUI()).pinned_items).toHaveLength(3);
  });

  it("pushes offline pins with the whole layout when the service is back", async () => {
    await useWorkspaceUiStore.getState().hydrate();
    const client = getSharedFluidBotsClient();
    const patch = vi.spyOn(client, "patchWorkspaceUI").mockRejectedValueOnce(new Error("offline"));
    useWorkspaceUiStore.getState().pinItem({ kind: "site", url: "https://uno.place", id: "s1" });
    expect(useWorkspaceUiStore.getState().ui.pinned_items).toHaveLength(1);
    await useWorkspaceUiStore.getState().refreshWorkspaceUI();
    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch.mock.calls[1]?.[0].pinned_items?.map((item) => item.id)).toEqual(["s1"]);
    expect((await client.getWorkspaceUI()).pinned_items?.map((item) => item.id)).toEqual(["s1"]);
  });

  it("lets the demo bot pin on request", async () => {
    await getSharedFluidBotsClient().sendMessage("cooper", { text: "pin https://uno.place/docs" });
    await useWorkspaceUiStore.getState().refreshWorkspaceUI();
    expect(useWorkspaceUiStore.getState().ui.pinned_items).toMatchObject([
      { kind: "site", url: "https://uno.place/docs", pinned_by: "bot" },
    ]);
    expect(selectWorkspaceChangeBanner(useWorkspaceUiStore.getState())).toMatchObject({
      kind: "bot",
    });
  });

  it("persists bot_order and sidebar_collapsed via workspace UI and keeps them if an older server omits them", async () => {
    await useWorkspaceUiStore.getState().hydrate();
    const client = getSharedFluidBotsClient();
    const patch = vi.spyOn(client, "patchWorkspaceUI");

    useWorkspaceUiStore.getState().setBotOrder(["fusion", "alpha", "beta"]);
    useWorkspaceUiStore.getState().setSidebarCollapsed(true);
    await flush();

    expect(useWorkspaceUiStore.getState().ui.bot_order).toEqual(["fusion", "alpha", "beta"]);
    expect(useWorkspaceUiStore.getState().ui.sidebar_collapsed).toBe(true);
    expect(patch).toHaveBeenCalledWith({ bot_order: ["fusion", "alpha", "beta"] });
    expect(patch).toHaveBeenCalledWith({ sidebar_collapsed: true });

    // Even if an older backend response omits bot_order / sidebar_collapsed, local values survive refresh.
    const {
      bot_order: _b,
      sidebar_collapsed: _c,
      ...legacyServerUi
    } = useWorkspaceUiStore.getState().ui;
    vi.spyOn(client, "getWorkspaceUI").mockResolvedValueOnce({
      ...legacyServerUi,
      version: 99,
    });
    await useWorkspaceUiStore.getState().refreshWorkspaceUI();
    expect(useWorkspaceUiStore.getState().ui.bot_order).toEqual(["fusion", "alpha", "beta"]);
    expect(useWorkspaceUiStore.getState().ui.sidebar_collapsed).toBe(true);

    // When the backend (or an agent) explicitly returns them, the server wins.
    vi.spyOn(client, "getWorkspaceUI").mockResolvedValueOnce({
      ...useWorkspaceUiStore.getState().ui,
      version: 100,
      bot_order: ["beta", "alpha"],
      sidebar_collapsed: false,
    });
    await useWorkspaceUiStore.getState().refreshWorkspaceUI();
    expect(useWorkspaceUiStore.getState().ui.bot_order).toEqual(["beta", "alpha"]);
    expect(useWorkspaceUiStore.getState().ui.sidebar_collapsed).toBe(false);
  });
});
