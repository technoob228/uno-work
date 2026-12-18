/**
 * App → General in parts (Work 2.0, Misha 14.12 "App — всё равно немало"):
 * notifications and the version up front (the theme lives in Appearance); the sidebar and chat
 * confirmations in their own part (folded by the App page). v1 (no `part`)
 * keeps the whole panel.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
  useRouter: () => ({ routesByPath: {} }),
}));
vi.mock("../../hooks/useFeatureFlags", () => ({
  useFeatureFlag: (key: string) => key === "unoWorkV2",
  useFeatureFlagOverrides: () => ({}),
}));
// Notifications read the browser's permission; here, a marker.
vi.mock("./NotificationsSection", () => ({
  NotificationsSection: () => <div data-testid="notifications-stub" />,
}));
vi.mock("./AppearanceLayoutSection", () => ({
  AppearanceLayoutSection: () => <div data-testid="appearance-layout-stub" />,
}));

const { GeneralSettingsPanel } = await import("./SettingsPanels");

const render = (node: ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>,
  );

describe("App → General in parts (Work 2.0)", () => {
  it("shows notifications and the version up front; theme lives in Appearance, nothing about chats", () => {
    const html = render(<GeneralSettingsPanel simple embedded part="essentials" />);
    // Night QA 18.12: one place for the theme — App → Appearance → Mode.
    expect(html).not.toContain("Theme");
    expect(html).toContain('data-testid="notifications-stub"');
    expect(html).toContain("Version");
    expect(html).toContain('data-testid="settings-update-everything"');
    expect(html).not.toContain("Hide working chats");
    expect(html).not.toContain("Archive confirmation");
    expect(html).not.toContain("Time format");
  });

  it("keeps the sidebar and chat options in their own part", () => {
    const html = render(<GeneralSettingsPanel simple embedded part="chats" />);
    for (const title of [
      "Hide working chats",
      "Time format",
      "Archive confirmation",
      "Delete confirmation",
    ]) {
      expect(html).toContain(title);
    }
    expect(html).not.toContain("Theme");
    expect(html).not.toContain('data-testid="notifications-stub"');
    expect(html).not.toContain("Version");
  });

  it("shows layout and legacy only in dev mode", () => {
    expect(render(<GeneralSettingsPanel simple embedded part="legacy" />)).toBe("");
    const html = render(<GeneralSettingsPanel embedded part="legacy" />);
    expect(html).toContain('data-testid="appearance-layout-stub"');
    expect(html).toContain("Plan mode (legacy)");
  });

  it("renders the whole panel without a part, as before", () => {
    const html = render(<GeneralSettingsPanel simple embedded />);
    for (const title of ["Theme", "Hide working chats", "Delete confirmation", "Version"]) {
      expect(html).toContain(title);
    }
    expect(html).toContain('data-testid="notifications-stub"');
    expect(html.indexOf("Theme")).toBeLessThan(html.indexOf("Hide working chats"));
    expect(html.indexOf("Delete confirmation")).toBeLessThan(html.indexOf("Version"));
  });
});
