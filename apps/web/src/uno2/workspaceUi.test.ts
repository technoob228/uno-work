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
  isValidHexColor,
  lookCss,
  matchingSidebarPreset,
  MAX_WORKSPACE_BLOCKS,
  moveBlock,
  normalizeAccent,
  normalizeHexColor,
  normalizeWorkspaceUI,
  parseBotDocBlockId,
  parseWidgetBlockId,
  removeBlock,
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
    expect(types("founder")).toEqual(["needs-you", "bots", "places", "apps", "threads(hidden)"]);
    expect(types("developer")).toEqual(["places", "bots", "threads", "needs-you"]);
    expect(types("minimal")).toEqual(["bots", "places"]);
    expect(workspacePresetTemplate("default").home.map((block) => block.id)).toEqual([
      "home-needs-you",
      "home-in-progress",
      "home-widgets",
    ]);
    expect(workspacePresetTemplate("minimal").home.map((block) => block.id)).toEqual([
      "home-needs-you",
    ]);
    expect(workspacePresetTemplate("developer").look.density).toBe("compact");
    expect(workspacePresetTemplate("default").look).toEqual({
      accent: "graphite",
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
    expect(accentHexForWidgets("graphite")).toBeNull();
    expect(accentHexForWidgets("#10b981")).toBe("#10B981");
    expect(contrastForegroundForHex("#FFE066")).toBe("#111111");
    expect(contrastForegroundForHex("#1E3A8A")).toBe("#ffffff");
  });

  it("writes the look as token overrides only", () => {
    const base = createDefaultWorkspaceUI().look;
    expect(lookCss(base)).toBe(
      ":root{--primary:oklch(0.28 0.01 270);--ring:oklch(0.28 0.01 270);--primary-foreground:#ffffff;}\n" +
        ":root.dark{--primary:oklch(0.86 0.01 270);--ring:oklch(0.86 0.01 270);--primary-foreground:#111111;}",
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
      accent: "graphite",
      sidebar: "tinted",
      density: "normal",
      text_size: "m",
    });
    expect(ui.home.map((block) => block.id)).toEqual([
      "home-needs-you",
      "home-in-progress",
      "home-widgets",
    ]);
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
      sidebar: removeBlock(preset.ui.sidebar, "needs-you", "sidebar"),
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
