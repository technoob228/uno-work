import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  APP_NAV_GROUP_HEADING,
  activeSettingsNavPath,
  buildSettingsNavGroups,
  isSimpleSettingsPath,
  isV2UnifiedSettingsPath,
  machineNavGroupHeading,
  V2_SETTINGS_NAV_ENTRIES,
} from "./settingsNavGroups.ts";

const BOX = { environmentId: "env-box" as EnvironmentId, label: "Office box" };
const allFlagsOn = () => true;
/** Uno Work 1.x: every flag on but Uno Work 2.0. */
const v1FlagsOn = (flag: string | undefined) => flag !== "unoWorkV2";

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
      isFlagEnabled: v1FlagsOn,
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
      isFlagEnabled: v1FlagsOn,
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
      isFlagEnabled: v1FlagsOn,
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
      isFlagEnabled: v1FlagsOn,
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
      isFlagEnabled: v1FlagsOn,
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

describe("settings nav with Uno Work 2.0 (five flat pages)", () => {
  const build = (mode: "simple" | "developer" | "classic", machine = BOX) =>
    buildSettingsNavGroups({ isWebApp: false, isFlagEnabled: allFlagsOn, machine, mode });

  it("is exactly six flat items, in one group without a heading", () => {
    const groups = build("simple");
    expect(groups).toHaveLength(1);
    expect(groups[0]!.heading).toBe("");
    expect(groups[0]!.entries.map((entry) => [entry.label, entry.to])).toEqual([
      ["Account", "/settings/account"],
      ["AI", "/settings/ai"],
      ["Computers", "/settings/computers"],
      ["Network", "/settings/network"],
      ["Connectors", "/settings/connectors"],
      ["App", "/settings/app/general"],
    ]);
    expect(V2_SETTINGS_NAV_ENTRIES).toHaveLength(6);
  });

  it("never leaves Settings", () => {
    for (const mode of ["simple", "developer"] as const) {
      const listed = build(mode).flatMap((group) => group.entries.map((entry) => entry.to));
      expect(listed.every((path) => path.startsWith("/settings/"))).toBe(true);
    }
  });

  it("adds ONE Advanced entry with Dev mode, not the raw pages", () => {
    const groups = build("developer");
    expect(groups).toHaveLength(1);
    const entries = groups[0]!.entries;
    expect(entries).toHaveLength(7);
    expect(entries.at(-1)).toMatchObject({ label: "Advanced", to: "/settings/developer" });
    expect(entries.some((entry) => entry.to.startsWith("/settings/environment/"))).toBe(false);
  });

  it("keeps the Developer page's list of raw pages, without assistants", () => {
    const groups = build("classic");
    expect(groups.map((group) => group.kind)).toEqual(["app", "machine"]);
    const listed = groups.flatMap((group) => group.entries.map((entry) => entry.to));
    expect(listed).toContain("/settings/app/labs");
    expect(listed).toContain("/settings/environment/env-box/diagnostics");
    expect(listed.some((path) => path.endsWith("/assistants"))).toBe(false);
  });

  it("lights the page every old path folds into", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["/settings/account", "/settings/account"],
      ["/settings/ai", "/settings/ai"],
      ["/settings/skills", "/settings/ai"],
      ["/settings/environment/e/providers", "/settings/ai"],
      ["/settings/environment/e/harnesses", "/settings/ai"],
      ["/settings/computers", "/settings/computers"],
      ["/settings/computer", "/settings/computers"],
      ["/settings/workspace", "/settings/computers"],
      ["/settings/my-computer", "/settings/computers"],
      ["/settings/projects", "/settings/computers"],
      ["/settings/security", "/settings/computers"],
      ["/settings/computer-access", "/settings/computers"],
      ["/settings/archived", "/settings/computers"],
      ["/settings/environment/e/archived", "/settings/computers"],
      ["/settings/environment/e/general", "/settings/computers"],
      ["/settings/environment/e/projects", "/settings/computers"],
      ["/settings/network", "/settings/network"],
      ["/settings/connectors", "/settings/connectors"],
      ["/settings/app/general", "/settings/app/general"],
      ["/settings/general", "/settings/app/general"],
      ["/settings/keyboard", "/settings/app/general"],
      ["/settings/app/browser", "/settings/app/general"],
      ["/settings/browser", "/settings/app/general"],
      ["/settings/developer", "/settings/developer"],
      ["/settings/app/labs", "/settings/developer"],
      ["/settings/app/connections", "/settings/developer"],
      ["/settings/app/phone", "/settings/developer"],
      ["/settings/vault", "/settings/developer"],
      ["/settings/extensions", "/settings/app/general"],
      ["/settings/environment/e/diagnostics", "/settings/developer"],
      ["/settings/environment/e/apps", "/settings/developer"],
      ["/settings/environment/e/source-control", "/settings/developer"],
      ["/settings/environment/e/worktrees", "/settings/developer"],
    ];
    for (const [path, active] of cases) {
      for (const devMode of [false, true]) {
        expect(activeSettingsNavPath(path, devMode, true), path).toBe(active);
      }
    }
  });

  it("knows the five unified pages", () => {
    for (const entry of V2_SETTINGS_NAV_ENTRIES) {
      expect(isV2UnifiedSettingsPath(entry.to)).toBe(true);
    }
    expect(isV2UnifiedSettingsPath("/settings/developer")).toBe(false);
    expect(isV2UnifiedSettingsPath("/settings/computer")).toBe(false);
  });
});
