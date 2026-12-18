import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { EnvironmentId } from "@t3tools/contracts";

import { resetWorkspaceUiStoreForTests, useWorkspaceUiStore } from "../../uno2/workspaceUiStore";
import { makeBotDocFile, makeFilesTabFile, type PreviewFile } from "./PreviewPaneContext";
import { type PinnableApp, pinTargetOfPreviewFile } from "./previewPinTarget";

const flags = vi.hoisted(() => ({ unoWorkV2: true }));

vi.mock("../../hooks/useFeatureFlags", () => ({
  useFeatureFlag: (key: string) => (key === "unoWorkV2" ? flags.unoWorkV2 : false),
}));

const APPS: PinnableApp[] = [
  { appId: "notes", environmentId: "env-1", url: "https://notes.box-12.uno4.me/" },
  { appId: "stopped", environmentId: "env-1", url: null },
];

vi.mock("../../blocks/catalog", () => ({
  usePinnableApps: () => APPS,
}));

const { PreviewPinButton } = await import("./PreviewPinButton");

const ENV = "env-1" as EnvironmentId;

const DOC = makeBotDocFile({
  id: "doc_launch_plan",
  bot_id: "cooper",
  title: "Launch Plan.md",
  kind: "markdown",
  content: "# Plan",
  version: 2,
  updated_by: "bot",
  created_at: "2026-12-13T10:00:00Z",
  updated_at: "2026-12-13T10:00:00Z",
} as Parameters<typeof makeBotDocFile>[0]);

const FILE: PreviewFile = {
  id: "file:/srv/app/README.md",
  name: "README.md",
  kind: "md",
  content: "",
  path: "/srv/app/README.md",
  environmentId: ENV,
};

const tab = (file: Partial<PreviewFile> & Pick<PreviewFile, "kind">): PreviewFile => ({
  id: "t",
  name: "Tab",
  content: "",
  ...file,
});

describe("pinTargetOfPreviewFile", () => {
  it("pins a bot's doc by bot and doc id", () => {
    expect(pinTargetOfPreviewFile(DOC)).toEqual({
      kind: "doc",
      bot_id: "cooper",
      doc_id: "doc_launch_plan",
      label: "Launch Plan.md",
    });
  });

  it("pins a computer's file with its computer", () => {
    expect(pinTargetOfPreviewFile(FILE)).toEqual({
      kind: "file",
      path: "/srv/app/README.md",
      label: "README.md",
      env_id: ENV,
    });
  });

  it("pins an app tab as the connected app, else as a site", () => {
    expect(
      pinTargetOfPreviewFile(
        tab({ kind: "app", name: "Notes", url: "https://notes.box-12.uno4.me/x" }),
        APPS,
      ),
    ).toEqual({
      kind: "app",
      app_id: "notes",
      env_id: "env-1",
      url: "https://notes.box-12.uno4.me/x",
      label: "Notes",
    });
    expect(
      pinTargetOfPreviewFile(tab({ kind: "app", name: "Demo", url: "/apps/demo" }), APPS),
    ).toEqual({ kind: "app", url: "/apps/demo", label: "Demo" });
    expect(
      pinTargetOfPreviewFile(tab({ kind: "app", name: "Shop", url: "https://shop.example" }), APPS),
    ).toEqual({ kind: "site", url: "https://shop.example", label: "Shop" });
    expect(
      pinTargetOfPreviewFile(tab({ kind: "app", url: "javascript:alert(1)" }), APPS),
    ).toBeNull();
  });

  it("pins browser tabs on http(s) as sites", () => {
    expect(
      pinTargetOfPreviewFile(tab({ kind: "browser", name: "Uno", url: "https://uno.place" })),
    ).toEqual({ kind: "site", url: "https://uno.place", label: "Uno" });
    expect(
      pinTargetOfPreviewFile(tab({ kind: "live-browser", name: "", url: "https://x.dev" })),
    ).toMatchObject({ kind: "site", label: "https://x.dev" });
    expect(pinTargetOfPreviewFile(tab({ kind: "browser", url: "about:blank" }))).toBeNull();
  });

  it("pins nothing for internal tabs", () => {
    expect(pinTargetOfPreviewFile(makeFilesTabFile(ENV))).toBeNull();
    expect(pinTargetOfPreviewFile(tab({ kind: "tasks" }))).toBeNull();
    expect(pinTargetOfPreviewFile(tab({ kind: "plugin-panel", path: "/x" }))).toBeNull();
    expect(pinTargetOfPreviewFile(tab({ kind: "md" }))).toBeNull();
  });
});

describe("PreviewPinButton", () => {
  const initialUi = useWorkspaceUiStore.getInitialState().ui;
  const setPins = (items: NonNullable<typeof initialUi.pinned_items>) => {
    // Server rendering reads the store's initial state.
    Object.assign(useWorkspaceUiStore.getInitialState(), {
      ui: { ...initialUi, pinned_items: items },
    });
    resetWorkspaceUiStoreForTests();
  };

  afterEach(() => {
    flags.unoWorkV2 = true;
    Object.assign(useWorkspaceUiStore.getInitialState(), { ui: initialUi });
    resetWorkspaceUiStoreForTests();
  });

  it("offers a quiet Pin for pinnable tabs in Work 2.0 only", () => {
    const out = renderToStaticMarkup(<PreviewPinButton file={FILE} />);
    expect(out).toContain('data-testid="preview-pin-toggle"');
    expect(out).toContain('aria-pressed="false"');
    expect(out).toContain('aria-label="Pin to sidebar"');
    expect(out).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);

    expect(renderToStaticMarkup(<PreviewPinButton file={makeFilesTabFile(ENV)} />)).toBe("");
    flags.unoWorkV2 = false;
    expect(renderToStaticMarkup(<PreviewPinButton file={FILE} />)).toBe("");
  });

  it("is filled while the tab is pinned", () => {
    setPins([
      {
        id: "p1",
        kind: "doc",
        label: "Launch Plan.md",
        bot_id: "cooper",
        doc_id: "doc_launch_plan",
        created_at: "x",
      },
    ]);
    const out = renderToStaticMarkup(<PreviewPinButton file={DOC} />);
    expect(out).toContain('aria-pressed="true"');
    expect(out).toContain('aria-label="Unpin from sidebar"');
    expect(out).toContain("fill-current");
    expect(renderToStaticMarkup(<PreviewPinButton file={FILE} />)).toContain(
      'aria-pressed="false"',
    );
  });
});
