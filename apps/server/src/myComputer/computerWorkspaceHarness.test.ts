import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import type * as EffectAcpSchema from "effect-acp/schema";

import {
  acpWorkspaceOptions,
  claudeWorkspaceOptions,
  CODEX_WORKSPACE_EXTRA_ARGS,
  codexWorkspaceOptions,
  hermesWorkspaceOptions,
  isAcpBlockedLocalToolPermission,
  isAcpUnoWorkToolPermission,
  isOpenCodeLocalPermission,
  OPENCODE_LOCAL_PERMISSIONS,
  openCodeWorkspaceOptions,
} from "./computerWorkspaceHarness.ts";
import { buildOpenCodePermissionRules } from "../provider/opencodeRuntime.ts";
import { buildTurnStartParams } from "../provider/Layers/CodexSessionRuntime.ts";

const PLAN = {
  computerId: "comp-1",
  computerName: "Elena's MacBook",
  path: "/Users/elena/Documents/accounting",
};

function makePermissionRequest(
  overrides: Partial<EffectAcpSchema.RequestPermissionRequest["toolCall"]>,
): EffectAcpSchema.RequestPermissionRequest {
  return {
    sessionId: "sess-1",
    options: [
      { optionId: "allow", name: "Allow once", kind: "allow_once" },
      { optionId: "reject", name: "Reject once", kind: "reject_once" },
    ],
    toolCall: {
      toolCallId: "tc-1",
      ...overrides,
    },
  };
}

describe("computerWorkspaceHarness", () => {
  it("builds Claude and Hermes workspace options", () => {
    const claude = claudeWorkspaceOptions(PLAN);
    expect(claude.disallowedTools).toContain("Bash");
    expect(claude.toolAliases.Bash).toBe("mcp__uno-work__workspace_bash");
    expect(claude.note).toContain(PLAN.computerName);

    const hermes = hermesWorkspaceOptions(PLAN);
    expect(hermes.disabledToolsets).toContain("terminal");
    expect(hermes.note).toContain(PLAN.path);
  });

  it("builds Codex workspace options and pins read-only sandbox + on-request approvals", async () => {
    const codex = codexWorkspaceOptions(PLAN);
    expect(codex.extraArgs).toEqual(CODEX_WORKSPACE_EXTRA_ARGS);
    expect(codex.extraArgs).toContain("features.shell_tool=false");
    expect(codex.extraArgs).toContain("features.unified_exec=false");
    expect(codex.note).toContain("workspace_*");

    const params = await Effect.runPromise(
      buildTurnStartParams({
        threadId: "t-1",
        runtimeMode: "full-access",
        prompt: "list invoices",
        appendDeveloperInstructions: codex.note,
        computerWorkspace: true,
      }),
    );
    expect(params.approvalPolicy).toBe("on-request");
    expect(params.sandboxPolicy).toEqual({ type: "readOnly" });
    expect(params.collaborationMode?.mode).toBe("default");
    expect(params.collaborationMode?.settings.developer_instructions).toContain(PLAN.computerName);
  });

  it("denies all local OpenCode / Uno Code tools even in full-access when computerWorkspace is active", () => {
    const rules = buildOpenCodePermissionRules("full-access", [], { computerWorkspace: true });
    for (const localPerm of OPENCODE_LOCAL_PERMISSIONS) {
      expect(isOpenCodeLocalPermission(localPerm)).toBe(true);
      const match = rules.toReversed().find((r) => r.permission === localPerm);
      expect(match?.action).toBe("deny");
    }
    const unoWorkRule = rules.toReversed().find((r) => r.permission === "uno-work_*");
    expect(unoWorkRule?.action).toBe("allow");

    const note = openCodeWorkspaceOptions(PLAN).note;
    expect(note).toContain("uno-work_workspace_*");
    expect(note).toContain(PLAN.computerName);
  });

  it("classifies ACP permission requests cleanly for Antigravity and Gemini", () => {
    const proxiedWorkspaceBash = makePermissionRequest({
      title: "Call workspace_bash",
      kind: "execute",
      rawInput: { ServerName: "uno-work", ToolName: "workspace_bash", command: "ls" },
    });
    expect(isAcpUnoWorkToolPermission(proxiedWorkspaceBash)).toBe(true);
    expect(isAcpBlockedLocalToolPermission(proxiedWorkspaceBash)).toBe(false);

    const prefixedWorkspaceEdit = makePermissionRequest({
      title: "mcp__uno-work__workspace_edit",
      kind: "edit",
      rawInput: { path: "budget.xlsx" },
    });
    expect(isAcpUnoWorkToolPermission(prefixedWorkspaceEdit)).toBe(true);
    expect(isAcpBlockedLocalToolPermission(prefixedWorkspaceEdit)).toBe(false);

    const localShell = makePermissionRequest({
      title: "Run command",
      kind: "execute",
      rawInput: { CommandLine: "rm -rf /tmp/foo" },
    });
    expect(isAcpUnoWorkToolPermission(localShell)).toBe(false);
    expect(isAcpBlockedLocalToolPermission(localShell)).toBe(true);

    const localWrite = makePermissionRequest({
      title: "Write file",
      kind: "edit",
      rawInput: { path: "/etc/hosts" },
    });
    expect(isAcpUnoWorkToolPermission(localWrite)).toBe(false);
    expect(isAcpBlockedLocalToolPermission(localWrite)).toBe(true);

    const note = acpWorkspaceOptions(PLAN).note;
    expect(note).toContain("workspace_bash");
    expect(note).toContain(PLAN.computerName);
  });
});
