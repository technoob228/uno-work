import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { SetupConnector } from "../../lib/setupApi";
import type { BotProfile, ConnectedComputer } from "../../uno2/types";
import { newGrantLanded } from "../../uno2/connectorSignInWatch";
import { connectorName, parseWorkConnectors, uno2QueryKeys } from "../../uno2/useUno2Data";
import {
  canAddAnotherAccount,
  connectorAccountCaption,
  isDefaultAccountRow,
} from "../setup/multiAccountConnectors.logic";
import { MacBotPolicySection } from "../settings/MacBotPolicySection";
import { MacBotSafetySummary } from "../settings/MacBotSafetySummary";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...props }: Record<string, unknown>) => (
    <a {...props}>{children as React.ReactNode}</a>
  ),
  useNavigate: () => () => Promise.resolve(),
}));

const mockVisibleComputers: ConnectedComputer[] = [
  {
    id: "env-box-142",
    name: "uno-work",
    kind: "cloud_vm",
    status: "online",
    protocol: "hand_protocol_v1",
    serverVersion: "0.0.210",
    detail: "Cloud",
    capabilities: ["exec", "files"],
    environmentId: "env-box-142",
    boxId: 142,
    source: "daemon",
  },
  {
    id: "env-mac-air",
    name: "Mikhail’s MacBook Air",
    kind: "mac",
    status: "online",
    protocol: "hand_protocol_v1",
    serverVersion: "0.0.210",
    detail: "Connected",
    capabilities: ["exec", "files", "local-gpu"],
    environmentId: "env-mac-air",
    boxId: null,
    aliasIds: ["10"],
    helperComputerId: "10",
    connectedViaHelper: true,
    source: "daemon",
  },
];

vi.mock("../../uno2/baseHosts", () => ({
  useVisibleComputers: () => mockVisibleComputers,
}));

const {
  BotComputersSection,
  BotConnectorsSection,
  buildBotConnectorChoices,
  connectorGrantsByAccount,
  isBotConnectorChoiceEnabled,
  wholeAppGrants,
  toggleBotConnectorChoice,
} = await import("./BotSettingsChoices");

const BASE_BOT: BotProfile = {
  id: "scout",
  name: "Scout",
  emoji: "🧭",
  role: "Tech Lead",
  projects: ["uno-project"],
  allowed_computers: ["*"],
  connectors: ["gmail:work@uno.place"],
  model_roles: { voice: "voice", worker: "coder", distill: "distill" },
  engine: "fluid",
  created_at: "2026-12-16T00:00:00Z",
  updated_at: "2026-12-16T00:00:00Z",
};

describe("Wave 2B: Multi-account connectors logic & backwards-compatibility", () => {
  it("parses both multi-account rows (migration 327) and legacy single-account rows cleanly", () => {
    const multi = parseWorkConnectors({
      connectors: [
        {
          id: 1,
          provider: "gmail",
          name: "Gmail & Calendar",
          connected: true,
          account: "work@uno.place",
          account_key: "work",
          display_label: "Work",
          is_default: true,
        },
        {
          id: 2,
          provider: "gmail",
          connected: true,
          account_label: "personal@gmail.com",
          is_default: false,
        },
      ],
    });
    expect(multi).toHaveLength(2);
    expect(multi[0]).toMatchObject({
      id: 1,
      provider: "gmail",
      account: "work@uno.place",
      accountKey: "work",
      label: "Work",
      isDefault: true,
    });
    expect(multi[1]).toMatchObject({
      id: 2,
      provider: "gmail",
      account: "personal@gmail.com",
      isDefault: false,
    });

    // Legacy pre-migration single-account payload (no id, account_key, label, is_default)
    const legacy = parseWorkConnectors([
      { provider: "notion", connected: true, account: "UNO Workspace" },
    ]);
    expect(legacy).toEqual([
      {
        provider: "notion",
        name: "Notion",
        connected: true,
        account: "UNO Workspace",
      },
    ]);

    expect(connectorName("gmail")).toBe("Gmail & Calendar");
    expect(connectorName("gmail:work@uno.place")).toBe("Gmail & Calendar (work@uno.place)");
  });

  it("handles multi-account Settings → Connectors helpers (Add account, default badge, OAuth landing)", () => {
    const gmailOne: SetupConnector = {
      id: 1,
      provider: "gmail",
      name: "Gmail & Calendar",
      description: "",
      available: true,
      connected: true,
      account: "work@uno.place",
      label: "Work",
      isDefault: true,
      connectedAt: "2026-12-16T00:00:00Z",
      toolCount: 4,
    };
    const gmailTwo: SetupConnector = {
      ...gmailOne,
      id: 2,
      account: "personal@gmail.com",
      label: null,
      isDefault: false,
    };

    expect(canAddAnotherAccount("gmail", [gmailOne])).toBe(true);
    expect(canAddAnotherAccount("google-drive", [{ ...gmailOne, provider: "google-drive" }])).toBe(
      true,
    );
    expect(canAddAnotherAccount("notion", [{ ...gmailOne, provider: "notion" }])).toBe(true);
    expect(canAddAnotherAccount("github", [{ ...gmailOne, provider: "github" }])).toBe(false);
    expect(canAddAnotherAccount("gmail", [{ ...gmailOne, connected: false }])).toBe(false);

    expect(connectorAccountCaption(gmailOne)).toBe("Work · work@uno.place");
    expect(connectorAccountCaption(gmailTwo)).toBe("personal@gmail.com");

    expect(isDefaultAccountRow([gmailOne, gmailTwo], gmailOne, 0)).toBe(true);
    expect(isDefaultAccountRow([gmailOne, gmailTwo], gmailTwo, 1)).toBe(false);

    // Adding a second account does NOT short-circuit immediately while count === 1
    expect(newGrantLanded([gmailOne], [gmailOne], "gmail")).toBe(false);
    expect(newGrantLanded([gmailOne], [gmailOne, gmailTwo], "gmail")).toBe(true);
  });

  it("ticks every account a bot can read and keeps the ticks that are left", () => {
    const choices = buildBotConnectorChoices(
      [
        {
          id: 1,
          provider: "gmail",
          name: "Gmail & Calendar",
          connected: true,
          account: "work@uno.place",
          label: "Work",
          isDefault: true,
        },
        {
          id: 2,
          provider: "gmail",
          name: "Gmail & Calendar",
          connected: true,
          account: "personal@gmail.com",
          isDefault: false,
        },
      ],
      [],
      ["gmail"],
    );
    const work = choices.find((c) => c.key === "gmail:work@uno.place")!;
    const personal = choices.find((c) => c.key === "gmail:personal@gmail.com")!;
    expect(work.multiAccount).toBe(true);
    expect(work.isDefault).toBe(true);
    expect(personal.isDefault).toBe(false);

    // Setup writes both accounts out, so the ticks and the bot agree.
    expect(connectorGrantsByAccount(["gmail", "github"], choices)).toEqual([
      "gmail:work@uno.place",
      "gmail:personal@gmail.com",
      "github",
    ]);

    // Bare "gmail" opens every account in the bot's engine, so every account is ticked.
    const whole = new Set(["gmail"]);
    expect(isBotConnectorChoiceEnabled(whole, work)).toBe(true);
    expect(isBotConnectorChoiceEnabled(whole, personal)).toBe(true);
    expect(wholeAppGrants(whole, choices)).toEqual(["Gmail"]);
    const byAddress = new Set(["gmail:work@uno.place"]);
    expect(isBotConnectorChoiceEnabled(byAddress, work)).toBe(true);
    expect(isBotConnectorChoiceEnabled(byAddress, personal)).toBe(false);
    expect(wholeAppGrants(byAddress, choices)).toEqual([]);

    // Unticking one leaves the others, by address: what the screen shows is what is saved.
    expect(toggleBotConnectorChoice(["gmail"], choices, personal, false)).toEqual([
      "gmail:work@uno.place",
    ]);
    expect(toggleBotConnectorChoice(["gmail"], choices, work, false)).toEqual([
      "gmail:personal@gmail.com",
    ]);
    // Turning personal OFF leaves ONLY work Gmail
    expect(
      toggleBotConnectorChoice(
        ["gmail:work@uno.place", "gmail:personal@gmail.com"],
        choices,
        personal,
        false,
      ),
    ).toEqual(["gmail:work@uno.place"]);
  });

  it("shows the one account left as the bot has it: by its address", () => {
    const gmail = {
      id: 1,
      provider: "gmail",
      name: "Gmail & Calendar",
      connected: true,
      account: "Work@uno.place",
    };
    const keys = (bot: readonly string[]) =>
      buildBotConnectorChoices([gmail], [], bot)
        .filter((choice) => choice.connected && choice.provider === "gmail")
        .map((choice) => choice.key);
    expect(keys(["gmail:work@uno.place"])).toEqual(["gmail:work@uno.place"]);
    expect(keys(["gmail"])).toEqual(["gmail"]);
    expect(keys([])).toEqual(["gmail"]);
  });
});

describe("Wave 2B: UI rendering (Bot Settings Mac Opt-In, Per-Account Connectors & Safety Summary)", () => {
  it("renders personal Mac opt-in checkbox (OFF by default under *), Cloud-First helper, and no Coming soon", () => {
    const qc = new QueryClient();
    const htmlOff = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <BotComputersSection bot={BASE_BOT} />
      </QueryClientProvider>,
    );
    expect(htmlOff).not.toContain("Coming soon for bots");
    expect(htmlOff).toContain('data-testid="bot-run-on-personal-mac"');
    expect(htmlOff).toContain('data-testid="bot-run-on-env-mac-air"');
    expect(htmlOff).toContain("Routine tasks always run in Uno cloud");
    expect(htmlOff).toContain('aria-checked="false"');
    expect(htmlOff).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);

    // Explicit opt-in renders checked
    const htmlOn = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <BotComputersSection bot={{ ...BASE_BOT, allowed_computers: ["*", "computer:10"] }} />
      </QueryClientProvider>,
    );
    expect(htmlOn).toContain('aria-checked="true"');
  });

  it("renders per-account connector checkboxes with Read+Draft subtitle and zero side stripes", () => {
    const qc = new QueryClient();
    qc.setQueryData(uno2QueryKeys.workConnectors, [
      {
        id: 1,
        provider: "gmail",
        name: "Gmail & Calendar",
        connected: true,
        account: "work@uno.place",
        label: "Work",
        isDefault: true,
      },
      {
        id: 2,
        provider: "gmail",
        name: "Gmail & Calendar",
        connected: true,
        account: "personal@gmail.com",
        isDefault: false,
      },
    ]);
    const html = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <BotConnectorsSection bot={BASE_BOT} />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="bot-connectors-read-draft-hint"');
    expect(html).toContain("Read and drafts by default");
    expect(html).toContain('data-testid="bot-can-use-gmail:work@uno.place"');
    expect(html).toContain('data-testid="bot-can-use-gmail:personal@gmail.com"');
    expect(html).toContain("Default");
    // Each account by address: nothing to say about the ones added later.
    expect(html).not.toContain('data-testid="bot-connectors-whole-app"');
    const whole = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <BotConnectorsSection bot={{ ...BASE_BOT, connectors: ["gmail"] }} />
      </QueryClientProvider>,
    );
    expect(whole).toContain('data-testid="bot-connectors-whole-app"');
    expect(whole.match(/aria-checked="true"/g)).toHaveLength(2);
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);
  });

  it("renders MacBotSafetySummary clearly listing Keychain, SSH keys, .env and Docker always blocked", () => {
    const html = renderToStaticMarkup(<MacBotSafetySummary />);
    expect(html).toContain("Keychain");
    expect(html).toContain("SSH keys");
    expect(html).toContain(".env");
    expect(html).toContain("Docker");
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);
  });

  it("renders MacBotPolicySection with toggle, allowed folders, localPolicy blocks, and zero side stripes", () => {
    const qc = new QueryClient();
    const html = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MacBotPolicySection
          record={{
            id: "10",
            name: "Mikhail’s MacBook Air",
            online: true,
            botExecEnabled: true,
            botAllowedFolders: ["~/uno-project"],
            localPolicy: { alwaysBlocked: ["keychain", "~/.aws"] },
          }}
          label="Mikhail’s MacBook Air"
        />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="mac-bot-policy-section"');
    expect(html).toContain('data-testid="mac-bot-exec-toggle-10"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain("~/uno-project");
    expect(html).toContain("Open the whole home folder");
    expect(html).toContain("not limited to these folders");
    expect(html).not.toContain("Everything outside requires confirmation");
    expect(html).toContain("~/.aws");
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);

    // When ~ is enabled, renders "Whole home folder" in words and hides the quick-open button.
    const wholeHtml = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MacBotPolicySection
          record={{
            id: "10",
            name: "Mikhail’s MacBook Air",
            online: true,
            botExecEnabled: true,
            botAllowedFolders: ["~"],
            localPolicy: { alwaysBlocked: ["keychain", "~/.aws"] },
          }}
          label="Mikhail’s MacBook Air"
        />
      </QueryClientProvider>,
    );
    expect(wholeHtml).toContain("Whole home folder");
    expect(wholeHtml).not.toContain("Open the whole home folder");
    expect(wholeHtml).not.toContain('title="~"');
  });
});
