import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { UNO_OPENCODE_VERSION } from "@t3tools/shared/agentVersions";
import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  HERMES_CLAUDE_READY_REF,
  isInstallableDriver,
  resolveInstallPlan,
  userLocalNpmPrefix,
} from "./harnessInstallCommands.ts";

const driver = (value: string) => ProviderDriverKind.make(value);

const baseContext = {
  platform: "linux" as NodeJS.Platform,
  homeDir: "/home/unowork",
  npmGlobalWritable: true,
  uvAvailable: true,
};

describe("isInstallableDriver", () => {
  it("covers every harness we ship an installer for", () => {
    for (const value of ["codex", "claudeAgent", "gemini", "opencode", "hermes", "cursor"]) {
      expect(isInstallableDriver(driver(value))).toBe(true);
    }
    expect(isInstallableDriver(driver("uno"))).toBe(false);
    expect(isInstallableDriver(driver("aider"))).toBe(false);
  });
});

describe("deploy/install.sh", () => {
  it("installs the same Hermes release as the app", () => {
    const script = readFileSync(
      fileURLToPath(new URL("../../../../../deploy/install.sh", import.meta.url)),
      "utf8",
    );
    expect(script).toContain(`UNO_WORK_HERMES_REF="${HERMES_CLAUDE_READY_REF}"`);
  });
});

describe("resolveInstallPlan", () => {
  it("installs npm harnesses into the global prefix when it is writable", () => {
    const plan = resolveInstallPlan(driver("codex"), baseContext);
    expect(plan).toEqual({
      kind: "command",
      command: "npm",
      args: ["install", "-g", "@openai/codex@latest"],
      env: {},
      display: "npm install -g @openai/codex@latest",
    });
  });

  it("falls back to a user-writable prefix when the global prefix is read-only", () => {
    const plan = resolveInstallPlan(driver("claudeAgent"), {
      ...baseContext,
      npmGlobalWritable: false,
    });
    if (plan.kind !== "command") throw new Error("expected a command plan");
    expect(plan.env.npm_config_prefix).toBe(userLocalNpmPrefix("/home/unowork"));
    expect(plan.args).toEqual(["install", "-g", "@anthropic-ai/claude-code@latest"]);
    expect(plan.display).toContain("npm_config_prefix=/home/unowork/.local");
  });

  it("maps each npm-backed driver to its package", () => {
    const packageFor = (value: string) => {
      const plan = resolveInstallPlan(driver(value), baseContext);
      return plan.kind === "command" ? plan.args.at(-1) : plan.reason;
    };
    expect(packageFor("codex")).toBe("@openai/codex@latest");
    expect(packageFor("claudeAgent")).toBe("@anthropic-ai/claude-code@latest");
    expect(packageFor("gemini")).toBe("@google/gemini-cli@latest");
    expect(packageFor("grok")).toBe("@xai-official/grok@latest");
    expect(packageFor("opencode")).toBe(`opencode-ai@${UNO_OPENCODE_VERSION}`);
  });

  it("installs an exact version instead of latest when pinned (agentAutoUpdate.ts rollback)", () => {
    const plan = resolveInstallPlan(driver("claudeAgent"), {
      ...baseContext,
      pinVersion: "2.1.321",
    });
    if (plan.kind !== "command") throw new Error("expected a command plan");
    expect(plan.args).toEqual(["install", "-g", "@anthropic-ai/claude-code@2.1.321"]);
  });

  it("lets npm 12 run Grok's postinstall, which fetches the native binary", () => {
    const plan = resolveInstallPlan(driver("grok"), { ...baseContext, npmGlobalWritable: false });
    if (plan.kind !== "command") throw new Error("expected a command plan");
    expect(plan.env).toEqual({
      npm_config_prefix: userLocalNpmPrefix("/home/unowork"),
      npm_config_allow_scripts: "@xai-official/grok",
    });
    expect(plan.display).toBe(
      "npm_config_prefix=/home/unowork/.local npm_config_allow_scripts=@xai-official/grok npm install -g @xai-official/grok@latest",
    );
  });

  it("installs the pinned Hermes that runs a Claude plan, falling back to PyPI's (15.10)", () => {
    const plan = resolveInstallPlan(driver("hermes"), baseContext);
    if (plan.kind !== "command") throw new Error("expected a command plan");
    expect(plan.command).toBe("sh");
    expect(plan.args[1]).toBe(
      "HERMES_NIX_BUILD=1 'uv' 'tool' 'install' '--force' '--python' '3.12' 'hermes-agent[acp] @ git+https://github.com/NousResearch/hermes-agent@v2026.9.24' '--with' 'mcp>=1.9,<2' || 'uv' 'tool' 'install' '--force' '--python' '3.12' 'hermes-agent[acp]' '--with' 'mcp>=1.9,<2'",
    );
  });

  it("installs hermes through uv on windows, passing the extras and mcp pin unquoted", () => {
    const plan = resolveInstallPlan(driver("hermes"), { ...baseContext, platform: "win32" });
    if (plan.kind !== "command") throw new Error("expected a command plan");
    expect(plan.command).toBe("uv");
    expect(plan.args).toEqual([
      "tool",
      "install",
      "--force",
      "--python",
      "3.12",
      "hermes-agent[acp]",
      "--with",
      "mcp>=1.9,<2",
    ]);
  });

  it("bootstraps uv with astral's user-level installer when uv is missing on unix", () => {
    const plan = resolveInstallPlan(driver("hermes"), { ...baseContext, uvAvailable: false });
    if (plan.kind !== "command") throw new Error("expected a command plan");
    expect(plan.command).toBe("sh");
    expect(plan.args[0]).toBe("-c");
    expect(plan.args[1]).toContain("https://astral.sh/uv/install.sh");
    expect(plan.args[1]).toContain(
      "|| '/home/unowork/.local/bin/uv' 'tool' 'install' '--force' '--python' '3.12' 'hermes-agent[acp]' '--with' 'mcp>=1.9,<2'",
    );
  });

  it("reports uv as missing on windows instead of guessing another installer", () => {
    const plan = resolveInstallPlan(driver("hermes"), {
      ...baseContext,
      platform: "win32",
      uvAvailable: false,
    });
    expect(plan.kind).toBe("unsupported");
    if (plan.kind === "unsupported") expect(plan.reason).toContain("uv");
  });

  it("runs the cursor installer script through bash on unix", () => {
    const plan = resolveInstallPlan(driver("cursor"), baseContext);
    if (plan.kind !== "command") throw new Error("expected a command plan");
    expect(plan.command).toBe("bash");
    expect(plan.args).toEqual(["-c", "curl https://cursor.com/install -fsS | bash"]);
  });

  it("refuses the cursor script on windows", () => {
    expect(resolveInstallPlan(driver("cursor"), { ...baseContext, platform: "win32" }).kind).toBe(
      "unsupported",
    );
  });

  it("refuses uno (bundled) and unknown drivers", () => {
    const uno = resolveInstallPlan(driver("uno"), baseContext);
    expect(uno.kind).toBe("unsupported");
    if (uno.kind === "unsupported") expect(uno.reason).toContain("ships with Uno Work");
    expect(resolveInstallPlan(driver("aider"), baseContext).kind).toBe("unsupported");
  });
});
