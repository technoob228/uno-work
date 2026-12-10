import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  APP_NAV_GROUP_HEADING,
  activeSettingsNavPath,
  buildSettingsNavGroups,
  isSimpleSettingsPath,
  machineNavGroupHeading,
} from "./settingsNavGroups.ts";

const BOX = { environmentId: "env-box" as EnvironmentId, label: "Office box" };
const allFlagsOn = () => true;

const MAIN_LABELS = [
  ["Uno account", ["Account", "Connectors", "Assistants & phone"]],
  ["AI", ["Models & agents", "Skills"]],
  [
    "Computers",
    ["All computers", "Computer settings", "Agents on my computer", "Projects", "Security"],
  ],
  ["This app", ["General", "Keyboard", "Browser", "Developer"]],
] as const;

describe("settings nav (overhaul 09.12)", () => {
  it("groups the everyday pages by what they belong to, without Dev mode", () => {
    const groups = buildSettingsNavGroups({
      isWebApp: false,
      isFlagEnabled: allFlagsOn,
      machine: BOX,
      mode: "simple",
    });
    expect(
      groups.map((group) => [group.heading, group.entries.map((entry) => entry.label)]),
    ).toEqual(MAIN_LABELS);
  });

  it("always lists Connectors, with or without Dev mode", () => {
    for (const mode of ["simple", "developer"] as const) {
      const groups = buildSettingsNavGroups({
        isWebApp: true,
        isFlagEnabled: (flag) => flag === undefined,
        machine: null,
        mode,
      });
      expect(groups[0]!.entries.map((entry) => entry.to)).toContain("/settings/connectors");
    }
  });

  it("keeps the same main groups in Dev mode and adds the developer tools after them", () => {
    const groups = buildSettingsNavGroups({
      isWebApp: false,
      isFlagEnabled: allFlagsOn,
      machine: BOX,
      mode: "developer",
    });
    expect(groups.map((group) => group.heading)).toEqual([
      "Uno account",
      "AI",
      "Computers",
      "This app",
      APP_NAV_GROUP_HEADING,
      "Machine: Office box",
    ]);
  });

  it("lists nothing twice in Dev mode", () => {
    const groups = buildSettingsNavGroups({
      isWebApp: true,
      isFlagEnabled: allFlagsOn,
      machine: BOX,
      mode: "developer",
    });
    const paths = groups.flatMap((group) => group.entries.map((entry) => entry.to));
    expect(new Set(paths).size).toBe(paths.length);
    const labels = groups
      .filter((group) => group.kind !== "machine")
      .flatMap((group) => group.entries.map((entry) => entry.label));
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("gives developer tools only what the main groups don't have", () => {
    const groups = buildSettingsNavGroups({
      isWebApp: false,
      isFlagEnabled: allFlagsOn,
      machine: BOX,
      mode: "classic",
    });
    const [tools, machine] = groups;
    expect(tools!.entries.map((entry) => entry.to)).toEqual([
      "/settings/app/connections",
      "/settings/app/phone",
      "/settings/app/labs",
      "/settings/vault",
      "/settings/extensions",
    ]);
    expect(machine!.entries.map((entry) => entry.to)).toEqual([
      "/settings/environment/env-box/general",
      "/settings/environment/env-box/providers",
      "/settings/environment/env-box/harnesses",
      "/settings/environment/env-box/assistants",
      "/settings/environment/env-box/apps",
      "/settings/environment/env-box/source-control",
      "/settings/environment/env-box/worktrees",
      "/settings/environment/env-box/diagnostics",
      "/settings/environment/env-box/archived",
    ]);
  });

  it("hides flagged entries when their flag is off", () => {
    const groups = buildSettingsNavGroups({
      isWebApp: false,
      isFlagEnabled: (flag) => flag === undefined,
      machine: BOX,
      mode: "developer",
    });
    const labels = groups.flatMap((group) => group.entries.map((entry) => entry.label));
    expect(labels).not.toContain("Browser");
    expect(labels).not.toContain("Credentials");
    expect(labels).not.toContain("Extensions");
  });

  it("shows no machine group before any machine is known", () => {
    const groups = buildSettingsNavGroups({
      isWebApp: false,
      isFlagEnabled: allFlagsOn,
      machine: null,
      mode: "developer",
    });
    expect(groups.some((group) => group.kind === "machine")).toBe(false);
  });

  it("names the machine in plain words", () => {
    expect(machineNavGroupHeading("Home Mac")).toBe("Machine: Home Mac");
  });

  it("knows its pages", () => {
    expect(isSimpleSettingsPath("/settings/ai")).toBe(true);
    expect(isSimpleSettingsPath("/settings/connectors")).toBe(true);
    expect(isSimpleSettingsPath("/settings/workspace")).toBe(true);
    expect(isSimpleSettingsPath("/settings/app/general")).toBe(true);
    expect(isSimpleSettingsPath("/settings/app/labs")).toBe(false);
  });

  it("lights the main entry a raw page belongs to without Dev mode", () => {
    expect(activeSettingsNavPath("/settings/environment/e/providers", false)).toBe("/settings/ai");
    expect(activeSettingsNavPath("/settings/environment/e/assistants", false)).toBe(
      "/settings/assistants-phone",
    );
    expect(activeSettingsNavPath("/settings/environment/e/archived", false)).toBe(
      "/settings/computer",
    );
    expect(activeSettingsNavPath("/settings/computer-access", false)).toBe("/settings/computer");
    expect(activeSettingsNavPath("/settings/environment/e/providers", true)).toBe(
      "/settings/environment/e/providers",
    );
  });
});
