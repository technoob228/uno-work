import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { onboardingProjectSelectionKey } from "../../../uno2/onboarding/onboardingContract";
import { UNO_AI_STATE_LINE } from "../../../uno2/onboarding/canon/canonFlow";
import { botReason, extensionReason } from "../../../uno2/onboarding/teamDesign";
import { CanonBotDetails, CanonExtensionDetails } from "./CanonBotDetails";
import { CanonComputersStep } from "./CanonComputersStep";
import { CanonSetupStep } from "./CanonSetupStep";
import { CANON_FIXTURE_SCREENS, canonFixture } from "./canonFixtures";
import { CanonOnboardingView } from "./CanonOnboardingView";
import { CanonTeamStep } from "./CanonTeamStep";

vi.mock("../../uno2/AddAISourceDialog", () => ({ AddAISourceDialog: () => null }));

const SIDE_STRIPE_RE = /border-l-[2-9]|border-s-[2-9]|border-r-[2-9]|shadow-\[inset/;
const CYRILLIC_RE = /[Ѐ-ӿ]/;

function render(node: ReactNode): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const screen = (name: Parameters<typeof canonFixture>[0], desktop = false) =>
  render(<CanonOnboardingView {...canonFixture(name, { desktop, advanced: null })} />);

const noop = () => undefined;

/** What a press on a bot opens: the dialog itself draws only in a browser. */
function details(name: "review" | "review-rerun", botId: string): string {
  const review = canonFixture(name, { desktop: false, advanced: null }).review!;
  const projectName = (slug: string) => slug;
  const bot = review.proposal.bots.find((one) => one.temp_id === botId);
  if (bot) {
    return render(
      <CanonBotDetails
        bot={bot}
        override={review.selections.bots[botId]!}
        reason={botReason(bot, review.manifests)}
        projectName={projectName}
        computerName={(hand) => review.computerLabels[hand] ?? "Your computer"}
        connectorAccounts={review.connectorAccounts}
        accountSetup={review.accountSetup}
        aiPlans={review.aiPlans}
        modelsLoading={false}
        showShortcut={false}
        shortcutTaken={false}
        onUpdate={noop}
        onPickModel={noop}
      />,
    );
  }
  const extension = review.proposal.bot_extensions!.find((one) => one.bot_id === botId)!;
  return render(
    <CanonExtensionDetails
      extension={extension}
      projects={extension.projects}
      reason={extensionReason(extension, review.manifests)}
      projectName={projectName}
      onChange={noop}
    />,
  );
}

describe("canonical setup screens", () => {
  it.each(CANON_FIXTURE_SCREENS)("%s renders in English with no side stripes", (name) => {
    const html = screen(name);
    expect(html).not.toMatch(SIDE_STRIPE_RE);
    expect(html).not.toMatch(CYRILLIC_RE);
    expect(html).toContain("Uno Work");
    // One thought on the screen: one title, and at most one button that goes on.
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html.match(/data-testid="canon-(continue|launch|keys-next)"/g) ?? []).toSatisfy(
      (buttons: readonly string[]) => buttons.length <= 1,
    );
  });

  it("starts with a hello by name, with nothing to count yet", () => {
    const html = screen("hello");
    expect(html).toContain("Hello, Alex.");
    expect(html).toContain("Get started");
    expect(html).toMatch(/inert[^>]*data-testid="canon-stepper"|data-testid="canon-stepper"[^>]*inert/);
    expect(html).not.toContain('data-testid="canon-back"');
  });

  it("clears the traffic lights in the desktop app only", () => {
    expect(screen("ai", true)).toContain("pl-[88px]");
    expect(screen("ai", false)).not.toContain("pl-[88px]");
    // Windows and Linux draw theirs on the right, over Close.
    expect(screen("ai", true)).toContain("wco:pr-[calc(100vw-env(titlebar-area-width)");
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

  it("without a plan, step 1 leads to the plans; with one, it doesn't", () => {
    const fixture = canonFixture("ai", { desktop: false, advanced: null });
    const html = render(
      <CanonOnboardingView
        {...fixture}
        ai={{ ...fixture.ai, unoAi: { state: "none", line: UNO_AI_STATE_LINE.none } }}
      />,
    );
    expect(html).toContain('data-testid="canon-ai-uno-plans"');
    expect(html).toContain("Not in your plan");
    expect(screen("ai")).not.toContain("See plans");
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

  it("nobody signed in to Uno: the way on is to sign in, not Try again", () => {
    const { setup } = canonFixture("setup-error", { desktop: true, advanced: null });
    const html = render(
      <CanonSetupStep {...setup} signIn={{ onSignIn: () => undefined, busy: false }} />,
    );
    expect(html).toContain('data-testid="canon-sign-in"');
    expect(html).toContain("Your bots live in your Uno account.");
    expect(html).not.toContain('data-testid="canon-retry"');
    const waiting = render(
      <CanonSetupStep {...setup} signIn={{ onSignIn: () => undefined, busy: true }} />,
    );
    expect(waiting).toContain("Waiting for the browser…");
  });

  it("while the space is set up: calm first, then questions from the person's own work", () => {
    expect(screen("setup-intro")).toContain("Setting up your space.");
    expect(screen("setup-intro")).not.toContain("canon-answer-");

    const focus = screen("setup-focus");
    expect(focus).toContain("What comes first this week?");
    expect(focus).toContain("storefront");
    expect(focus).toContain("41 chats");
    expect(screen("setup-first")).toContain("Finish the new checkout page");
    expect(screen("setup-connect")).toContain("You ran Codex 38 times this month.");
    expect(screen("setup-goal")).toContain('data-testid="canon-answer-text"');
    // Every one of them can be skipped, and what goes on meanwhile is one quiet line.
    for (const name of ["setup-focus", "setup-first", "setup-connect", "setup-goal"] as const) {
      expect(screen(name)).toContain('data-testid="canon-answer-skip"');
      expect(screen(name)).toContain('data-testid="canon-finds"');
    }
  });

  it("the bots come up by themselves; the button is there when they wait for the person", () => {
    expect(screen("setup-ready")).toContain("Your space is ready.");
    expect(screen("setup-ready")).not.toContain('data-testid="canon-continue"');
    const props = canonFixture("setup-ready", { desktop: false, advanced: null });
    const back = render(
      <CanonOnboardingView {...props} setup={{ ...props.setup, goesOn: false }} />,
    );
    expect(back).toContain('data-testid="canon-continue"');
    // Ready before the last answer: the person may go on without finishing the questions.
    const asking = canonFixture("setup-morning", { desktop: false, advanced: null });
    const early = render(
      <CanonOnboardingView {...asking} gate={{ aiReady: true, proposalReady: true }} />,
    );
    expect(early).toContain("Meet your bots");
    expect(early).toContain("Your bots are ready.");
  });

  it("meet your bots: a face, a name and one line; the settings are behind it", () => {
    const html = screen("review", true);
    expect(html).toContain("Meet your bots.");
    expect(html).toContain('data-testid="team-bot-bot-storefront"');
    expect(html).not.toMatch(/team-model-|team-project-|role="switch"/);
    // The keys are the last screen's lesson, not one more thing to read here.
    expect(html).not.toContain("⌥1");
  });

  it("review starts every bot on the person's own subscription", () => {
    const html = details("review", "bot-storefront");
    expect(html).toContain('data-testid="team-model-');
    expect(html).toContain("Claude Max 20x");
    expect(html).not.toContain("team-model-loading-");
  });

  it("each bot says why this person gets it, what it sees and what it can use", () => {
    const html = details("review", "bot-storefront");
    expect(html).toContain("21 chats in 2 weeks. Latest: “Finish the new checkout page”, “Speed up product search”.");
    expect(html).toContain('data-testid="team-project-bot-storefront-storefront"');
    expect(html).toContain('data-testid="team-app-bot-storefront-github"');
    expect(html).not.toMatch(/GitHub · /);
    // Its own computer by name; the temporary ones are never listed.
    expect(html).toContain('data-testid="team-computer-bot-storefront-computer:mac"');
    expect(html).toContain("MacBook Pro");

    const main = canonFixture("review", { desktop: false, advanced: null }).review!;
    const uno = details("review", main.proposal.bots.find((bot) => bot.is_main)!.temp_id);
    // Two accounts of one app: the bot gets both, and the chip says so.
    const mail = main.proposal.bots.find((bot) => bot.connectors.includes("gmail"))!;
    const withMail = details("review", mail.temp_id);
    expect(withMail).toContain("Gmail &amp; Calendar · 2 accounts");
    expect(withMail).toContain('title="alex@acme.com, alex.home@example.com"');
    for (const one of [html, uno, withMail, screen("review")]) {
      expect(one).not.toMatch(/ephemeral|temporary/i);
      // No stock roles, no plumbing words.
      expect(one).not.toMatch(/Engineer|Analyst|specialist|sync skipped|\.env|VMs?\b|Unigit/i);
    }
  });

  it("names the person's computer and its folders before the bots are made", () => {
    const review = canonFixture("review", { desktop: false, advanced: null }).review!;
    const html = render(
      <CanonTeamStep
        {...review}
        ownComputers={{
          computers: [
            {
              id: "12",
              name: "MacBook",
              botExecEnabled: true,
              botAllowedFolders: ["~/projects"],
              localPolicy: null,
            },
          ],
          off: new Set<string>(),
          setOff: () => undefined,
        }}
      />,
    );
    expect(html).toContain('data-testid="own-computer-12"');
    expect(html).toContain("MacBook");
    expect(html).toContain("~/projects");
  });

  it("setup opened again gives the person's bots more projects instead of a second team", () => {
    const html = screen("review-rerun");
    // Growth already has a neighbour of growth-site; the small app goes to the main bot.
    expect(html).toContain("Also sees growth-site");
    expect(html).toContain("Also sees mobile-app");
    expect(html).toContain("Shop stays as it is.");
    // Shop already covers storefront; Uno is theirs.
    expect(html).not.toContain('data-testid="team-bot-bot-storefront"');
    expect(html).not.toContain('data-testid="team-bot-uno-main"');
    expect(html).not.toContain('data-testid="team-bot-bot-growth-site"');
    expect(html).toContain('data-testid="team-bot-bot-billing-api"');

    const growth = details("review-rerun", "bot-growth");
    expect(growth).toContain('data-testid="team-extend-bot-growth-growth-site"');
    expect(growth).toContain("next to growth-blog");
    const uno = details("review-rerun", "bot-uno");
    expect(uno).toContain('data-testid="team-extend-bot-uno-mobile-app"');
    expect(uno).toContain("too few for a bot of its own");
  });

  it("the last screen says what Start does: what moves, what stays, the keys, how bots live", () => {
    const html = screen("start");
    expect(html).toContain("4 projects go to your private Uno cloud");
    expect(html).toContain('data-testid="team-cloud-billing-api"');
    expect(html).toMatch(/aria-pressed="false"[^>]*data-testid="team-cloud-old-notes"/);
    expect(html).toContain("One project stays only on your computer.");
    // Honest: the files leave without keys; the keys go to the vault and into .env on the
    // person's other computers, where nothing asks before a bot uses them.
    expect(html).toContain("to your private Uno vault and your other computers");
    expect(html).toContain("use them without asking.");
    expect(html).not.toContain("Bots ask before");
    expect(html.match(/Bots are always on/g)).toHaveLength(1);
    expect(html).toContain("They work on your computer while it’s on.");
    expect(html).toContain('data-testid="canon-launch"');
  });

  it("Start names how many keys go, only of the projects that go", () => {
    const props = canonFixture("start", { desktop: false, advanced: null });
    const keys = ["DATABASE_URL", "STRIPE_SECRET_KEY"].map((name) => ({
      name,
      choice: "new" as const,
    }));
    const keyOf = (slug: string) =>
      onboardingProjectSelectionKey(
        props.start!.proposal.projects.find((project) => project.slug === slug)!,
      );
    const html = render(
      <CanonOnboardingView
        {...props}
        start={{
          ...props.start!,
          keys: {
            ...props.start!.keys,
            projects: [
              { key: keyOf("billing-api"), title: "billing-api", look: { keys, stay: [] } },
              { key: keyOf("old-notes"), title: "old-notes", look: { keys, stay: [] } },
            ],
            draft: { later: false, ticks: { [keyOf("billing-api")]: { STRIPE_SECRET_KEY: false } } },
          },
        }}
      />,
    );
    expect(html).toContain("Keys: 1 of 2");
  });

  it("after a Start that was cut short, it doesn't say that nothing has changed", () => {
    const props = canonFixture("start", { desktop: false, advanced: null });
    expect(screen("start")).toContain("Nothing has changed yet");
    const html = render(
      <CanonOnboardingView {...props} start={{ ...props.start!, startTried: true }} />,
    );
    expect(html).not.toContain("Nothing has changed yet");
    expect(html).toContain("nothing is added twice");
  });

  it("while it starts there is nothing to press but Later", () => {
    const html = screen("starting");
    expect(html).toContain("Putting it all in place.");
    expect(html).not.toMatch(/data-testid="canon-(launch|continue|back)"/);
  });

  it("ends with the keys: the bots' own, then the one that calls Uno", () => {
    const keys = screen("keys-bots", true);
    expect(keys).toContain("Every bot has its key.");
    expect(keys).toContain("Press it in any app and talk. Try ⌥1.");
    // In a browser a bot's number opens its chat, and only in this window.
    expect(screen("keys-bots")).toMatch(/Try ⌃1\. It opens /);
    expect(screen("keys-bots")).not.toContain("any app");

    expect(screen("keys-summon", true)).toContain("Press Right ⌥ and talk.");
    expect(screen("keys-summon", true)).not.toContain("canon-key-permission");
    const asks = screen("keys-permission", true);
    expect(asks).toContain('data-testid="canon-key-permission"');
    // The key is nobody's duty: the way on is always there.
    expect(asks).toContain('data-testid="canon-keys-next"');
    expect(asks).not.toContain('data-testid="canon-later"');
  });
});
