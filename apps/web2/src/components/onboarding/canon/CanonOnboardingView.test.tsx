import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { CanonComputersStep } from "./CanonComputersStep";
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

  it("step 1: each subscription settles by itself, a slow answer is never a Connect button", () => {
    const { ai, ...rest } = canonFixture("ai", { desktop: false, advanced: null });
    const step = (patch: Partial<typeof ai>) =>
      render(<CanonOnboardingView {...rest} ai={{ ...ai, ...patch }} />);
    const row = (html: string, id: string) =>
      html.slice(html.indexOf(`data-testid="${id}"`)).split('data-testid="canon-ai-')[1] ?? "";

    // Claude is saved on the account: its row is final while the others wait.
    const grey = step({ waits: { chatgpt: "loading", gemini: "loading" } });
    expect(grey).toContain("Ready · In your cloud session");
    expect(grey).toContain('data-testid="canon-ai-loading-chatgpt"');
    expect(grey).toContain('data-testid="canon-ai-loading-gemini"');
    expect(grey).not.toContain("canon-ai-connect-chatgpt");

    // Silent for long: no grey, no "Connect", who is silent in the tooltip.
    const checking = step({
      sources: [
        {
          key: "on:gemini:mac",
          family: "gemini",
          title: "Antigravity",
          account: null,
          state: "local",
          line: "On MacBook Air",
        },
      ],
      waits: { claude: "checking", chatgpt: "checking", gemini: "checking" },
      checkingText: "Still checking your account",
    });
    expect(checking).not.toContain("canon-ai-loading-");
    expect(checking).not.toContain("canon-ai-connect-c");
    expect(checking).not.toContain("canon-ai-add-gemini");
    expect(checking).toContain("On MacBook Air");
    expect(checking.match(/title="Still checking your account"/g)).toHaveLength(3);

    // One of them answered: only its row changes.
    const one = step({ waits: { gemini: "checking" } });
    expect(one).toContain("canon-ai-connect-chatgpt");
    expect(row(one, "canon-ai-gemini")).toContain("Still checking");
  });

  it("step 2 shows resources and temporary computers on, with no question", () => {
    const html = screen("computers");
    expect(html).toContain("8 vCPU · 16 GB · 160 GB disk");
    expect(html).toContain("62 free compute hours left this month");
    expect(html).not.toMatch(/Use temporary|Allow temporary/);
    expect(screen("computers", true)).toContain('data-testid="canon-authorize-mac"');
  });

  it("in the browser, step 2 adds the person's own computer with one command", () => {
    const html = screen("computers-add");
    expect(html).toContain('data-testid="canon-add-computer-row"');
    expect(html).toContain("Add your computer");
    expect(html).toContain("curl -fsSL https://app.uno4.work/c/7KQ2-M9XF | sh");
    expect(html).toContain("Paste into Terminal:");
    expect(html).toContain("Copy");
    // The browser's system first, the other two a click away.
    expect(html).toMatch(/aria-selected="true"[^>]*data-testid="add-computer-os-mac"/);
    expect(html).toContain('data-testid="add-computer-os-windows"');
    expect(html).toContain('data-testid="add-computer-os-linux"');
    expect(html).toContain("Waiting for your computer…");
    // The row is the way to add: no second "Add a computer", no "No computers yet".
    expect(html).not.toContain('data-testid="canon-add-computer"');
    expect(html).not.toContain('data-testid="canon-no-computers"');
    // Closed by default elsewhere: the desktop app keeps "This Mac" in one click.
    expect(screen("computers", true)).not.toContain("canon-add-computer-row");
    expect(screen("computers", true)).toContain('data-testid="canon-add-computer"');
  });

  it("while no code can be had, the row is calm and shows no command", () => {
    const props = canonFixture("computers-add", { desktop: false, advanced: null }).computers;
    for (const state of [
      { kind: "preparing" },
      { kind: "not-ready" },
      { kind: "unavailable" },
    ] as const) {
      const html = render(
        <CanonComputersStep {...props} addComputer={{ ...props.addComputer, state }} />,
      );
      expect(html).toContain(`data-testid="add-computer-status-${state.kind}"`);
      expect(html).not.toContain('data-testid="add-computer-command"');
      expect(html).not.toContain('role="alert"');
      expect(html).not.toContain("text-destructive");
    }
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
    // It isn't listed at all: nothing was read there and nothing went wrong.
    expect(html).not.toContain("canon-read-chip");
    expect(html).not.toMatch(/Couldn’t|didn’t answer|Continue without it/);
    expect(html).toContain("Setup uses your answers and connected apps");
  });

  it("review starts every bot on the person's own subscription", () => {
    const html = screen("review");
    expect(html).toContain('data-testid="team-model-');
    expect(html).toContain("Claude Max 20x");
    expect(html).not.toContain("team-model-loading-");
  });

  it("each bot says why this person gets it, what it sees and what it can use", () => {
    const html = screen("review");
    expect(html).toContain("You had 41 chats in storefront this month.");
    expect(html).toContain("You connected Gmail &amp; Calendar.");
    expect(html).toContain('data-testid="team-project-bot-storefront-storefront"');
    expect(html).toContain('data-testid="team-app-bot-storefront-github"');
    expect(html).toContain('data-testid="team-computers-bot-storefront"');
    // No stock roles, no plumbing words.
    expect(html).not.toMatch(/Engineer|Analyst|specialist|sync skipped|\.env|VMs?\b|Unigit/i);
  });

  it("says once how bots live and that projects move to the cloud, with a way out", () => {
    const html = screen("review");
    expect(html.match(/Bots are always on/g)).toHaveLength(1);
    expect(html).toContain("move to the cloud and stay in sync");
    expect(html).toContain('data-testid="team-cloud-billing-api"');
    expect(html).toContain("Create 5 bots");
  });

  it("setup opened again keeps the person's bots and offers only new ones", () => {
    const html = screen("review-rerun");
    expect(html).toContain("You keep Uno and Shop.");
    // Shop already covers storefront; Uno is theirs.
    expect(html).not.toContain('data-testid="team-bot-bot-storefront"');
    expect(html).not.toContain('data-testid="team-bot-uno-main"');
    expect(html).toContain('data-testid="team-bot-bot-billing-api"');
    expect(html).toContain("Create 4 bots");
  });

  it("the quiz is personal only: no autonomy question", () => {
    for (const name of ["setup-running", "setup-error", "setup-done"] as const) {
      expect(screen(name)).not.toMatch(/on their own|Ask before changing/);
    }
    expect(screen("setup-running")).toContain("What matters most this week?");
    expect(screen("setup-done")).not.toMatch(/How should your bots reply|When does your day start/);
    expect(screen("setup-running")).toContain('data-testid="canon-nudge-chatgpt"');
  });
});
