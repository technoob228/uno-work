import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  ACCOUNT_NAV_GROUP_HEADING,
  APP_NAV_GROUP_HEADING,
  WORKSPACE_NAV_GROUP_HEADING,
  buildSettingsNavGroups,
  isNavEntryActive,
  isSimpleSettingsPath,
  machineNavGroupHeading,
} from "./settingsNavGroups.ts";

const BOX = { environmentId: "env-box" as EnvironmentId, label: "Office box" };
const allFlagsOn = () => true;

describe("buildSettingsNavGroups", () => {
  it("builds a concise 8-item sidebar grouped by scope when Dev mode is off", () => {
    const groups = buildSettingsNavGroups({
      isWebApp: false,
      isFlagEnabled: allFlagsOn,
      machine: BOX,
      mode: "simple",
    });

    expect(groups.map((group) => group.heading)).toEqual([
      ACCOUNT_NAV_GROUP_HEADING,
      WORKSPACE_NAV_GROUP_HEADING,
      APP_NAV_GROUP_HEADING,
    ]);

    expect(groups[0]!.entries.map((entry) => entry.label)).toEqual([
      "Account",
      "Connectors",
      "Security",
    ]);
    expect(groups[1]!.entries.map((entry) => entry.label)).toEqual([
      "AI Providers",
      "Assistants",
      "Computers",
    ]);
    expect(groups[2]!.entries.map((entry) => entry.label)).toEqual(["App", "Browser"]);
  });

  it("keeps Connectors and AI Providers (including Skills tab) visible when assistantsUpdate is false", () => {
    const groups = buildSettingsNavGroups({
      isWebApp: true,
      isFlagEnabled: allFlagsOn,
      machine: BOX,
      mode: "simple",
      assistantsUpdate: false,
    });

    const labels = groups.flatMap((group) => group.entries.map((entry) => entry.label));
    expect(labels).toContain("Connectors");
    expect(labels).toContain("AI Providers");
    const aiEntry = groups[1]!.entries.find((entry) => entry.label === "AI Providers")!;
    expect(isNavEntryActive(aiEntry, "/settings/skills")).toBe(true);
  });

  it("hides flagged entries when their feature flag is off", () => {
    const groups = buildSettingsNavGroups({
      isWebApp: false,
      isFlagEnabled: (flag) => flag === undefined,
      machine: BOX,
      mode: "developer",
    });

    const deviceLabels = groups[2]!.entries.map((entry) => entry.label);
    expect(deviceLabels).toEqual(["App"]);

    const devLabels = groups[3]!.entries.map((entry) => entry.label);
    expect(devLabels).not.toContain("Extensions");
  });

  it("adds only non-overlapping developer tools in Dev mode with zero duplicate routes", () => {
    const groups = buildSettingsNavGroups({
      isWebApp: false,
      isFlagEnabled: allFlagsOn,
      machine: BOX,
      mode: "developer",
    });

    expect(groups.map((group) => group.kind)).toEqual([
      "account",
      "workspace",
      "device",
      "developer",
    ]);
    expect(groups[3]!.heading).toBe("Developer · Office box");
    expect(groups[3]!.entries.map((entry) => entry.label)).toEqual([
      "Developer prefs",
      "Source Control",
      "Worktrees",
      "Remote Machines",
      "Machine & API Keys",
      "Apps SDK & AI",
      "Extensions",
      "Diagnostics",
      "Labs",
    ]);

    // Every sidebar route across all 4 groups must be unique (no duplicates).
    const allPaths = groups.flatMap((group) => group.entries.map((entry) => entry.to));
    expect(new Set(allPaths).size).toBe(allPaths.length);
  });

  it("shows app-level developer tools even before a machine is connected", () => {
    const groups = buildSettingsNavGroups({
      isWebApp: false,
      isFlagEnabled: allFlagsOn,
      machine: null,
      mode: "developer",
    });

    expect(groups[3]!.entries.map((entry) => entry.label)).toEqual([
      "Developer prefs",
      "Remote Machines",
      "Extensions",
      "Labs",
    ]);
  });

  it("highlights merged sidebar entries across all their sub-tabs", () => {
    const groups = buildSettingsNavGroups({
      isWebApp: false,
      isFlagEnabled: allFlagsOn,
      machine: BOX,
      mode: "simple",
    });

    const aiEntry = groups[1]!.entries.find((entry) => entry.label === "AI Providers")!;
    expect(isNavEntryActive(aiEntry, "/settings/ai")).toBe(true);
    expect(isNavEntryActive(aiEntry, "/settings/skills")).toBe(true);

    const computersEntry = groups[1]!.entries.find((entry) => entry.label === "Computers")!;
    expect(isNavEntryActive(computersEntry, "/settings/computer")).toBe(true);
    expect(isNavEntryActive(computersEntry, "/settings/workspace")).toBe(true);
    expect(isNavEntryActive(computersEntry, "/settings/my-computer")).toBe(true);
    expect(isNavEntryActive(computersEntry, "/settings/computer-access")).toBe(true);
    expect(isNavEntryActive(computersEntry, "/settings/projects")).toBe(true);
    expect(isNavEntryActive(computersEntry, "/settings/account")).toBe(false);

    const appEntry = groups[2]!.entries.find((entry) => entry.label === "App")!;
    expect(isNavEntryActive(appEntry, "/settings/app/general")).toBe(true);
    expect(isNavEntryActive(appEntry, "/settings/keyboard")).toBe(true);

    const browserEntry = groups[2]!.entries.find((entry) => entry.label === "Browser")!;
    expect(isNavEntryActive(browserEntry, "/settings/app/browser")).toBe(true);
    expect(isNavEntryActive(browserEntry, "/settings/vault")).toBe(true);
  });

  it("recognizes primary settings paths", () => {
    expect(isSimpleSettingsPath("/settings/account")).toBe(true);
    expect(isSimpleSettingsPath("/settings/ai")).toBe(true);
    expect(isSimpleSettingsPath("/settings/connectors")).toBe(true);
    expect(isSimpleSettingsPath("/settings/skills")).toBe(true);
    expect(isSimpleSettingsPath("/settings/app/general")).toBe(true);
    expect(isSimpleSettingsPath("/settings/my-computer")).toBe(true);
    expect(isSimpleSettingsPath("/settings/environment/env-box/diagnostics")).toBe(false);
  });

  it("names the developer group heading after the selected machine", () => {
    expect(machineNavGroupHeading("Home Mac")).toBe("Developer · Home Mac");
  });
});
