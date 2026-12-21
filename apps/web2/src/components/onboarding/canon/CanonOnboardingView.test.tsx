import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { CANON_FIXTURE_SCREENS, canonFixture } from "./canonFixtures";
import { CanonOnboardingView } from "./CanonOnboardingView";

vi.mock("../../uno2/AddAISourceDialog", () => ({ AddAISourceDialog: () => null }));

const SIDE_STRIPE_RE = /border-l-[2-9]|border-s-[2-9]|border-r-[2-9]|shadow-\[inset/;
const CYRILLIC_RE = /[Ѐ-ӿ]/;

function render(node: ReactNode): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const screen = (name: Parameters<typeof canonFixture>[0], desktop = false) =>
  render(<CanonOnboardingView {...canonFixture(name, { desktop, advanced: null })} />);

describe("canonical setup screens", () => {
  it.each(CANON_FIXTURE_SCREENS)("%s renders in English with no side stripes", (name) => {
    const html = screen(name);
    expect(html).not.toMatch(SIDE_STRIPE_RE);
    expect(html).not.toMatch(CYRILLIC_RE);
    expect(html).toContain("Uno Work");
  });

  it("clears the traffic lights in the desktop app only", () => {
    expect(screen("ai", true)).toContain("pl-[88px]");
    expect(screen("ai", false)).not.toContain("pl-[88px]");
  });

  it("step 1 offers each subscription with sign-in, and Uno AI from the plan", () => {
    const html = screen("ai");
    expect(html).toContain("Uno AI");
    expect(html).toContain('data-testid="canon-ai-connect-chatgpt"');
    expect(html).toContain('data-testid="canon-ai-connect-gemini"');
    expect(html).toContain("Use an API key instead");
  });

  it("step 2 shows resources and temporary computers on, with no question", () => {
    const html = screen("computers");
    expect(html).toContain("8 vCPU · 16 GB · 160 GB disk");
    expect(html).toContain("62 free compute hours left this month");
    expect(html).not.toMatch(/Use temporary|Allow temporary/);
    expect(screen("computers", true)).toContain('data-testid="canon-authorize-mac"');
  });

  it("a failed read is an error with Try again, never an empty setup", () => {
    const html = screen("setup-error");
    expect(html).toContain('data-testid="canon-setup-error"');
    expect(html).toContain('data-testid="canon-retry"');
    expect(html).toContain("Continue without it");
    expect(html).not.toMatch(/Nothing to bring over|starting fresh/);
  });

  it("a computer that can't read the setup yet is calm: no error, no warning chip", () => {
    const html = screen("setup-skipped");
    expect(html).not.toContain('data-testid="canon-setup-error"');
    expect(html).not.toContain('data-testid="canon-read-chip-failed"');
    expect(html).toContain('data-testid="canon-read-chip-skipped"');
    expect(html).not.toMatch(/Couldn’t|didn’t answer|Continue without it/);
    expect(html).toContain("Setup uses your answers and connected apps");
  });

  it("review starts every bot on the person's own subscription", () => {
    const html = screen("review");
    expect(html).toContain('data-testid="review-bot-model-');
    expect(html).toContain("Claude Max 20x");
    expect(html).not.toContain("review-bot-model-loading-");
  });

  it("the quiz is personal only: no autonomy question", () => {
    for (const name of ["setup-running", "setup-error", "setup-done"] as const) {
      expect(screen(name)).not.toMatch(/on their own|Ask before changing/);
    }
    expect(screen("setup-running")).toContain("What matters most this week?");
    expect(screen("setup-running")).toContain('data-testid="canon-nudge-chatgpt"');
  });
});
