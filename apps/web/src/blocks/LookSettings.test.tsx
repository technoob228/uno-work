/**
 * Settings → App → Appearance and the look on the page
 * (WORKSPACE_CUSTOMIZATION_SPEC.md): the controls, `<style id="uno-look">`,
 * chat pages and app widgets wearing the account's accent and mode.
 */
import type { HtmlRenderTheme } from "@t3tools/shared/htmlRender";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const theme = vi.hoisted(() => ({
  theme: "system" as "light" | "dark" | "system",
  resolvedTheme: "light" as "light" | "dark",
  setTheme: vi.fn(),
}));
const flags = vi.hoisted(() => ({ unoWorkV2: true }));
const navigate = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("../hooks/useFeatureFlags", () => ({
  useFeatureFlag: (key: string) => (key === "unoWorkV2" ? flags.unoWorkV2 : false),
}));
vi.mock("../hooks/useTheme", () => ({
  useTheme: () => theme,
  syncBrowserChromeTheme: vi.fn(),
}));

const { applyLookToDocument, LOOK_STYLE_ID, LookSection, lookDiffersFromDefault, parseHexInput } =
  await import("./LookSettings");
const { htmlRenderThemeFor, useHtmlRenderTheme } = await import("../hooks/useHtmlRenderTheme");
const { themedWidgetSource } = await import("../components/computer/home/homeAppWidget.logic");
const {
  accentPrimaryColors,
  appendUnoThemeParams,
  contrastForegroundForHex,
  DEFAULT_WORKSPACE_LOOK,
  WORKSPACE_ACCENTS,
} = await import("../uno2/workspaceUiModel");
const { resetWorkspaceUiStoreForTests, useWorkspaceUiStore } =
  await import("../uno2/workspaceUiStore");

type Look = typeof DEFAULT_WORKSPACE_LOOK;

// Server rendering reads a zustand store's initial state object, so a test's
// look goes there as well (and is put back after each test).
const INITIAL_UI = useWorkspaceUiStore.getInitialState().ui;

function setLookInStore(look: Partial<Look>) {
  const { ui } = useWorkspaceUiStore.getState();
  const next = { ...ui, look: { ...ui.look, ...look } };
  Object.assign(useWorkspaceUiStore.getInitialState(), { ui: next });
  useWorkspaceUiStore.setState({ ui: next });
}

/** No colored side stripe on a card, row or message (Misha, 10.11). */
function expectNoSideStripe(html: string) {
  expect(html).not.toMatch(/border-l-(?:2|4|8|\[)/);
  expect(html).not.toMatch(/border-left\s*:/);
  expect(html).not.toMatch(/inset_?\d+px_0_0/);
  expect(html).not.toMatch(/inset \d+px 0 0/);
}

beforeEach(() => {
  resetWorkspaceUiStoreForTests();
  theme.theme = "system";
  theme.resolvedTheme = "light";
  theme.setTheme.mockReset();
  flags.unoWorkV2 = true;
});

afterEach(() => {
  Object.assign(useWorkspaceUiStore.getInitialState(), { ui: INITIAL_UI });
  resetWorkspaceUiStoreForTests();
});

describe("LookSection", () => {
  it("shows mode, the seven accents with a custom #HEX, sidebar, density, text size and the sidebar link", () => {
    const html = renderToStaticMarkup(<LookSection />);

    // Mode: three picture cards, this device only.
    for (const mode of ["light", "dark", "system"]) {
      expect(html).toContain(`data-testid="look-mode-${mode}"`);
    }
    expect(html).toContain(">Light<");
    expect(html).toContain(">Dark<");
    expect(html).toContain(">System<");
    expect(html).toContain("This device only");

    // Accent: the seven calm presets, indigo chosen by default, plus a custom colour.
    expect(WORKSPACE_ACCENTS.map((accent) => accent.label)).toEqual([
      "Indigo",
      "Graphite",
      "Emerald",
      "Amber",
      "Rose",
      "Sky",
      "Violet",
    ]);
    for (const accent of WORKSPACE_ACCENTS) {
      expect(html).toContain(`data-testid="look-accent-${accent.id}"`);
      expect(html).toContain(`aria-label="${accent.label}"`);
    }
    expect(html).toMatch(/aria-checked="true"[^>]*data-testid="look-accent-indigo"/);
    expect(html).toContain('type="color"');
    expect(html).toContain('aria-label="Custom accent hex"');
    expect(html).toContain('placeholder="#2563EB"');
    expect(html).toContain('maxLength="7"');

    // Sidebar, density, text size.
    expect(html).toContain('data-testid="look-sidebar"');
    expect(html).toContain(">Plain<");
    expect(html).toContain(">Tinted<");
    expect(html).toContain('data-testid="look-density"');
    expect(html).toContain(">Normal<");
    expect(html).toContain(">Compact<");
    expect(html).toContain('data-testid="look-text-size"');
    expect(html.match(/>Aa</g)).toHaveLength(3);

    // The way into the sidebar's edit mode, and one short sync note.
    expect(html).toContain('data-testid="look-customize-sidebar"');
    expect(html).toContain("Customize sidebar blocks →");
    expect(html).toContain("Reorder, hide, or pin apps and bot docs.");
    expect(html).toContain(
      "Accent, sidebar surface, density, text size and custom CSS sync across your devices",
    );
    expect(html).toContain('data-testid="look-custom-css"');

    // The default look: nothing to reset. Calm: no emoji chrome, no side stripes.
    expect(html).not.toContain('data-testid="look-reset"');
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
    expectNoSideStripe(html);
  });

  it("shows the custom #HEX as chosen, with no preset ticked", () => {
    setLookInStore({ accent: "#2563EB" });
    const html = renderToStaticMarkup(<LookSection />);
    expect(html).toContain('value="#2563EB"');
    expect(html).toContain('value="#2563eb"'); // the native picker wants lowercase
    expect(html).not.toMatch(/aria-checked="true"[^>]*data-testid="look-accent-/);
    expect(html).toMatch(/background:#2563EB/i);
    expect(html).toContain('data-testid="look-reset"');
  });

  it("offers Reset look when the look or the mode is not the default", () => {
    expect(renderToStaticMarkup(<LookSection />)).not.toContain("Reset look");

    theme.theme = "dark";
    expect(renderToStaticMarkup(<LookSection />)).toContain("Reset look");

    theme.theme = "system";
    setLookInStore({ density: "compact" });
    expect(renderToStaticMarkup(<LookSection />)).toContain("Reset look");

    expect(lookDiffersFromDefault(DEFAULT_WORKSPACE_LOOK)).toBe(false);
    expect(lookDiffersFromDefault({ ...DEFAULT_WORKSPACE_LOOK, text_size: "l" })).toBe(true);
  });

  it("reads a custom accent strictly as #RRGGBB", () => {
    expect(parseHexInput("#2563eb")).toEqual({ kind: "hex", hex: "#2563EB" });
    expect(parseHexInput("2563EB")).toEqual({ kind: "hex", hex: "#2563EB" });
    expect(parseHexInput("  #2563EB ")).toEqual({ kind: "hex", hex: "#2563EB" });
    expect(parseHexInput("")).toEqual({ kind: "empty" });
    expect(parseHexInput("   ")).toEqual({ kind: "empty" });
    for (const bad of ["#25", "#2563EG", "#2563EB0", "red", "rgb(0,0,0)", "var(--x)"]) {
      expect(parseHexInput(bad), bad).toEqual({ kind: "invalid" });
    }
  });
});

describe("LookApplier → the page", () => {
  function fakeDocument() {
    const nodes = new Map<string, HTMLStyleElement>();
    const appended: HTMLStyleElement[] = [];
    const doc = {
      head: {
        append: (node: HTMLStyleElement) => {
          appended.push(node);
          nodes.set(node.id, node);
        },
      },
      documentElement: { dataset: {} as DOMStringMap },
      getElementById: (id: string) => nodes.get(id) ?? null,
      createElement: () => {
        const node = {
          id: "",
          textContent: "",
          remove: () => nodes.delete(node.id),
        };
        return node as unknown as HTMLStyleElement;
      },
    };
    return { doc, appended, nodes };
  }

  it("injects <style id=uno-look> with a custom #HEX and sets density and sidebar on <html>", () => {
    const { doc, appended } = fakeDocument();
    applyLookToDocument(doc, {
      accent: "#2563EB",
      sidebar: "tinted",
      density: "compact",
      text_size: "l",
    });
    expect(appended).toHaveLength(1);
    const style = doc.getElementById(LOOK_STYLE_ID)!;
    expect(style.id).toBe("uno-look");
    const fg = contrastForegroundForHex("#2563EB");
    expect(style.textContent).toContain(
      `:root{--primary:#2563EB;--ring:#2563EB;--primary-foreground:${fg};}`,
    );
    expect(style.textContent).toContain(":root.dark{--primary:#2563EB;");
    expect(style.textContent).toContain(
      "--sidebar:color-mix(in srgb, oklch(98.5% 0 0) 93%, #2563EB)",
    );
    expect(style.textContent).toContain("html{font-size:17.5px;}");
    expect(doc.documentElement.dataset["unoDensity"]).toBe("compact");
    expect(doc.documentElement.dataset["unoSidebar"]).toBe("tinted");
  });

  it("restyles the same tag on change and takes everything off for the classic app", () => {
    const { doc, appended } = fakeDocument();
    applyLookToDocument(doc, { ...DEFAULT_WORKSPACE_LOOK, accent: "indigo" });
    applyLookToDocument(doc, { ...DEFAULT_WORKSPACE_LOOK, accent: "emerald" });
    expect(appended).toHaveLength(1);
    const emerald = WORKSPACE_ACCENTS.find((accent) => accent.id === "emerald")!;
    expect(doc.getElementById(LOOK_STYLE_ID)!.textContent).toContain(emerald.lightPrimary);
    expect(doc.documentElement.dataset["unoDensity"]).toBe("normal");
    expect(doc.documentElement.dataset["unoSidebar"]).toBe("plain");

    applyLookToDocument(doc, null);
    expect(doc.getElementById(LOOK_STYLE_ID)).toBeNull();
    expect(doc.documentElement.dataset["unoDensity"]).toBeUndefined();
    expect(doc.documentElement.dataset["unoSidebar"]).toBeUndefined();
  });
});

describe("chat pages wear the look (useHtmlRenderTheme)", () => {
  function renderTheme(): HtmlRenderTheme {
    let captured: HtmlRenderTheme | null = null;
    function Probe() {
      captured = useHtmlRenderTheme();
      return null;
    }
    renderToStaticMarkup(<Probe />);
    return captured!;
  }

  it("passes a custom #HEX accent and the mode into the page's theme", () => {
    setLookInStore({ accent: "#2563EB" });
    theme.resolvedTheme = "dark";
    const result = renderTheme();
    const fg = contrastForegroundForHex("#2563EB");
    expect(result.appearance).toBe("dark");
    expect(result.variables["--primary"]).toBe("#2563EB");
    expect(result.variables["--accent"]).toBe("#2563EB");
    expect(result.variables["--ring"]).toBe("#2563EB");
    expect(result.variables["--primary-foreground"]).toBe(fg);
    expect(result.variables["--accent-foreground"]).toBe(fg);
  });

  it("follows a preset's own light and dark tones", () => {
    const indigo = WORKSPACE_ACCENTS.find((accent) => accent.id === "indigo")!;
    setLookInStore({ accent: "indigo" });
    expect(renderTheme().variables["--primary"]).toBe(indigo.lightPrimary);
    theme.resolvedTheme = "dark";
    const dark = renderTheme();
    expect(dark.appearance).toBe("dark");
    expect(dark.variables["--primary"]).toBe(indigo.darkPrimary);
    expect(accentPrimaryColors("indigo", "dark")).toEqual({
      primary: indigo.darkPrimary,
      foreground: "#111111",
    });
  });

  it("keeps the app's own tokens in the classic app", () => {
    setLookInStore({ accent: "#2563EB" });
    flags.unoWorkV2 = false;
    const result = renderTheme();
    expect(result.variables["--primary"]).not.toBe("#2563EB");
    expect(result).toEqual(htmlRenderThemeFor("light", null));
  });
});

describe("app widgets wear the look (appendUnoThemeParams)", () => {
  it("adds uno-theme and uno-accent without touching other params or the hash", () => {
    const url = appendUnoThemeParams(
      "https://app.example.com/widget?a=1&b=two#top",
      "dark",
      "#2563eb",
    );
    const parsed = new URL(url);
    expect(parsed.searchParams.get("a")).toBe("1");
    expect(parsed.searchParams.get("b")).toBe("two");
    expect(parsed.searchParams.get("uno-theme")).toBe("dark");
    expect(parsed.searchParams.get("uno-accent")).toBe("#2563EB");
    expect(parsed.hash).toBe("#top");
    expect(url).toContain("uno-accent=%232563EB");
  });

  it("replaces earlier values instead of repeating them, and drops the accent for the default", () => {
    const once = appendUnoThemeParams("https://x.test/w", "light", "#2563EB");
    const twice = appendUnoThemeParams(once, "dark", null);
    const parsed = new URL(twice);
    expect(parsed.searchParams.getAll("uno-theme")).toEqual(["dark"]);
    expect(parsed.searchParams.has("uno-accent")).toBe(false);
  });

  it("handles app paths and leaves what isn't a URL alone", () => {
    expect(appendUnoThemeParams("/widget?x=1", "light", "#13805E")).toBe(
      "/widget?x=1&uno-theme=light&uno-accent=%2313805E",
    );
    expect(appendUnoThemeParams("not a url", "light", null)).toBe("not a url");
    expect(appendUnoThemeParams("//evil.test/w", "light", null)).toBe("//evil.test/w");
    // A junk accent never reaches the widget.
    expect(
      new URL(appendUnoThemeParams("https://x.test/", "light", "red")).searchParams.has(
        "uno-accent",
      ),
    ).toBe(false);
  });

  it("themes a port widget's own address (inside the one-time link's next), not the link", () => {
    const port = themedWidgetSource(
      { kind: "port", localUrl: "http://localhost:8471/widget?view=mini" },
      "dark",
      "#2563EB",
    );
    expect(port).toEqual({
      kind: "port",
      localUrl: "http://localhost:8471/widget?view=mini&uno-theme=dark&uno-accent=%232563EB",
    });
    const direct = themedWidgetSource(
      { kind: "direct", url: "https://app.example.com/widget" },
      "light",
      "indigo",
    );
    // The default accent: the widget keeps its own colours, only the mode is passed.
    expect(direct).toEqual({
      kind: "direct",
      url: "https://app.example.com/widget?uno-theme=light",
    });
    // The classic app (no look): unchanged.
    const plain = { kind: "direct", url: "https://app.example.com/widget" } as const;
    expect(themedWidgetSource(plain, "dark", null)).toBe(plain);
    const none = { kind: "none", why: "stopped" } as const;
    expect(themedWidgetSource(none, "dark", "#2563EB")).toBe(none);
  });
});
