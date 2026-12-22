import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { buildQuestion, type InterviewFindings } from "../../../uno2/onboarding/magic/interview";
import { botKeyLabel, MagicOnboardingView, type MagicOnboardingViewProps } from "./MagicOnboardingView";
import type { MagicStep } from "./useMagicOnboarding";

const SIDE_STRIPE_RE = /border-l-[2-9]|border-s-[2-9]|border-r-[2-9]|shadow-\[inset/;
const CYRILLIC_RE = /[А-Яа-яЁё]/;
const JARGON_RE = /\bmachine|\bnode\b|\bCU\b|inventory|handover|\bdeal|this computer|this mac/i;

const findings: InterviewFindings = {
  projects: [
    { id: "a", name: "uno-work-app", recentChats: 41 },
    { id: "b", name: "fishcode", recentChats: 18 },
  ],
  signedInAgents: ["claude"],
  connectedFamilies: new Set(),
  telegramLinked: true,
  skipsPermissionPrompts: true,
  inProgress: { total: 9, waiting: 2 },
};

const noop = () => undefined;

function props(over: Partial<MagicOnboardingViewProps> = {}): MagicOnboardingViewProps {
  const q = buildQuestion("focus", findings);
  return {
    step: "hello",
    feed: [
      { id: "projects", label: "4 projects" },
      { id: "skills", label: "23 skills" },
    ],
    progress: { done: 1, total: 4 },
    question: q && q !== "pending" ? q : null,
    pickDeals: [{ id: "d1", title: "Release check", detail: "Waiting for your answer", included: true }],
    facts: ["Ship from release branches; never push to main"],
    rows: [
      { id: "rules", title: "Your rules from Claude Code", detail: "Every bot follows them · nothing overwritten", ready: true },
      { id: "connections", title: "GitHub and Linear", detail: "Connect in one tap", ready: true, connect: [{ provider: "github", label: "GitHub" }] },
      { id: "work", title: "Work in progress", detail: "Sorting…", ready: false },
    ],
    enabledRows: new Set(["rules", "connections", "work"]),
    summaryReady: true,
    summon: { keyLabel: "Right ⌥", needsPermission: false, shown: false },
    bots: [
      { id: "b1", name: "Uno", keyLabel: "⌃1" },
      { id: "b2", name: "Work app", keyLabel: "⌃2" },
    ],
    litBotId: null,
    applying: false,
    applyError: null,
    onStart: noop,
    onSkip: noop,
    onSkipQuestions: noop,
    onAnswer: noop,
    onToggleDeal: noop,
    onDonePicking: noop,
    onToggleRow: noop,
    onConnect: noop,
    onKeepNothing: noop,
    onConfirm: noop,
    onSummonLater: noop,
    onOpenKeyPermission: noop,
    onPickBot: noop,
    onRetryApply: noop,
    ...over,
  };
}

function render(p: MagicOnboardingViewProps): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MagicOnboardingView {...p} />
    </QueryClientProvider>,
  );
}

function visibleText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/ ([.,])/g, "$1")
    .trim();
}

const STEPS: readonly MagicStep[] = ["hello", "interview", "pick", "summary", "key_summon", "key_bots"];

describe("MagicOnboardingView", () => {
  it.each(STEPS)("%s: English, no jargon, no side stripes, light on words", (step) => {
    const html = render(props({ step }));
    const text = visibleText(html);
    expect(html).toContain(`data-step="${step}"`);
    expect(text).not.toMatch(CYRILLIC_RE);
    expect(text).not.toMatch(JARGON_RE);
    expect(html).not.toMatch(SIDE_STRIPE_RE);
    // One thought per screen: the whole screen stays short.
    expect(text.split(" ").length).toBeLessThanOrEqual(60);
  });

  it("hello: one primary action and a way out", () => {
    const html = render(props());
    expect(html).toContain('data-testid="magic-start"');
    expect(html).toContain('data-testid="magic-skip"');
    expect(html).not.toContain('data-testid="magic-feed"');
  });

  it("interview: recommended option first, evidence-free focus question, dots and feed", () => {
    const html = render(props({ step: "interview" }));
    expect(html).toContain("Which one matters most this week?");
    expect(html.indexOf("uno-work-app")).toBeLessThan(html.indexOf("fishcode"));
    expect(html).toContain('data-recommended="true"');
    expect(html).toContain('data-testid="magic-progress"');
    expect(html).toContain("23 skills");
  });

  it("interview: shows a calm waiting line instead of a spinner", () => {
    const html = render(props({ step: "interview", question: null }));
    expect(html).toContain('data-testid="magic-waiting"');
    expect(html).not.toMatch(/animate-spin/);
  });

  it("summary: facts, switches, connect, reading rows without a switch", () => {
    const html = render(props({ step: "summary" }));
    expect(html).toContain("Here’s what I’m bringing over.");
    expect(html).toContain('data-testid="magic-facts"');
    expect(html).toContain('data-testid="magic-row-switch-rules"');
    expect(html).not.toContain('data-testid="magic-row-switch-work"');
    expect(html).toContain('data-testid="magic-connect-github"');
    expect(html).toContain('data-testid="magic-keep-nothing"');
  });

  it("summary: names the person's computer and its folders, with a way to take it off", () => {
    const html = render(
      props({
        step: "summary",
        ownComputers: {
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
        },
      }),
    );
    expect(html).toContain('data-testid="own-computer-12"');
    expect(html).toContain("MacBook");
    expect(html).toContain("~/projects");
  });

  it("summary: Continue when everything is off; disabled until ready", () => {
    const off = render(props({ step: "summary", enabledRows: new Set() }));
    expect(visibleText(off)).toContain("Continue");
    expect(off).not.toContain('data-testid="magic-keep-nothing"');
    const notReady = render(props({ step: "summary", summaryReady: false }));
    expect(notReady).toMatch(/data-testid="magic-confirm"[^>]*disabled|disabled[^>]*data-testid="magic-confirm"/);
  });

  it("summon lesson: asks to press, then confirms what happened", () => {
    const before = render(props({ step: "key_summon" }));
    expect(visibleText(before)).toContain("Press Right ⌥.");
    const after = render(
      props({ step: "key_summon", summon: { keyLabel: "Right ⌥", needsPermission: false, shown: true } }),
    );
    expect(visibleText(after)).toContain("That’s Uno — one key away, from any app.");
    expect(after).toContain('data-pressed="true"');
    const perm = render(
      props({ step: "key_summon", summon: { keyLabel: "Right ⌥", needsPermission: true, shown: false } }),
    );
    expect(perm).toContain('data-testid="magic-key-permission"');
  });

  it("bots lesson: ⌃1 on the main bot, lit on press, error with retry", () => {
    const html = render(props({ step: "key_bots", litBotId: "b1" }));
    expect(visibleText(html)).toContain("Each bot has its own key. Try ⌃1.");
    expect(html).toContain('data-lit="true"');
    const err = render(props({ step: "key_bots", applyError: "Couldn’t reach your bots." }));
    expect(err).toContain('data-testid="magic-apply-retry"');
    const busy = render(props({ step: "key_bots", applying: true }));
    expect(busy).toContain('data-testid="magic-applying"');
  });

  it("labels bot keys per platform", () => {
    expect(botKeyLabel(0, true)).toBe("⌃1");
    expect(botKeyLabel(2, false)).toBe("Ctrl+3");
  });
});
