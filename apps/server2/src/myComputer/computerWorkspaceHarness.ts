/**
 * How each harness is set up for a chat whose project is on the person's own
 * computer ("brain in the cloud"): its own shell and file tools off, the
 * `workspace_*` tools of uno-work (`workspaceTools.ts`) in their place, and a
 * note in its instructions saying where the project is.
 *
 * - Claude Code: `disallowedTools` removes the built-ins from the model's
 *   context; `toolAliases` sends a stray `Bash`/`Read`/… (a skill that names
 *   them) to the workspace tool instead of failing.
 * - Hermes: its `terminal`, `file` and `code_execution` toolsets off (Hermes
 *   0.21 `agent.disabled_toolsets`, subtracted last), `delegation` and
 *   `cronjob` too: they start agents with the default toolsets here.
 * - Codex: disables `features.shell_tool` and `features.unified_exec`, pins
 *   `sandbox: "read-only"` and `approvalPolicy: "on-request"`, and declines
 *   local `commandExecution`/`fileChange` approval requests so built-in
 *   shell and `apply_patch` cannot touch this computer; all work runs via
 *   `uno-work`'s `workspace_*` MCP tools.
 * - OpenCode / Uno Code: denies all local shell/file permissions (even in
 *   `full-access`) while keeping `uno-work_*` MCP tools allowed, and passes
 *   the workspace instructions via `system`.
 * - ACP harnesses (Antigravity, Gemini CLI): stays in `default` permission
 *   mode, auto-approves `uno-work` MCP tools (whose own trust gate asks the
 *   person), declines built-in local shell/file permission requests, and
 *   injects the workspace instructions.
 *
 * @module myComputer/computerWorkspaceHarness
 */
import type * as EffectAcpSchema from "effect-acp/schema";

import { UNO_WORK_MCP_SERVER_NAME } from "../unoWork/constants.ts";
import type { ComputerWorkspacePlan } from "../provider/Services/ComputerWorkspacePolicy.ts";
import { workspacePromptNote } from "./workspaceTools.ts";

/** Claude Code's tools that touch this computer's shell or files. */
export const CLAUDE_LOCAL_TOOLS: ReadonlyArray<string> = [
  "Bash",
  "BashOutput",
  "KillShell",
  "KillBash",
  "Monitor",
  "PowerShell",
  "Read",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "NotebookRead",
  "Glob",
  "Grep",
  "LS",
];

const claudeTool = (name: string) => `mcp__${UNO_WORK_MCP_SERVER_NAME}__${name}`;

export const CLAUDE_WORKSPACE_ALIASES: Readonly<Record<string, string>> = {
  Bash: claudeTool("workspace_bash"),
  Read: claudeTool("workspace_read"),
  Write: claudeTool("workspace_write"),
  Edit: claudeTool("workspace_edit"),
  Glob: claudeTool("workspace_glob"),
  Grep: claudeTool("workspace_grep"),
  LS: claudeTool("workspace_ls"),
};

export function claudeWorkspaceOptions(plan: ComputerWorkspacePlan): {
  readonly disallowedTools: Array<string>;
  readonly toolAliases: Record<string, string>;
  readonly note: string;
} {
  return {
    disallowedTools: [...CLAUDE_LOCAL_TOOLS],
    toolAliases: { ...CLAUDE_WORKSPACE_ALIASES },
    note: workspacePromptNote(plan, `mcp__${UNO_WORK_MCP_SERVER_NAME}__`),
  };
}

/** Hermes toolsets that act on this computer. */
export const HERMES_LOCAL_TOOLSETS: ReadonlyArray<string> = [
  "terminal",
  "file",
  "code_execution",
  "delegation",
  "cronjob",
];

export function hermesWorkspaceOptions(plan: ComputerWorkspacePlan): {
  readonly disabledToolsets: ReadonlyArray<string>;
  readonly note: string;
} {
  return { disabledToolsets: HERMES_LOCAL_TOOLSETS, note: workspacePromptNote(plan, "") };
}

/** Codex `-c` overrides that disable local shell tools in favour of `workspace_*`. */
export const CODEX_WORKSPACE_EXTRA_ARGS: ReadonlyArray<string> = [
  "-c",
  "features.shell_tool=false",
  "-c",
  "features.unified_exec=false",
];

export function codexWorkspaceOptions(plan: ComputerWorkspacePlan): {
  readonly extraArgs: ReadonlyArray<string>;
  readonly note: string;
} {
  return {
    extraArgs: CODEX_WORKSPACE_EXTRA_ARGS,
    note: [
      workspacePromptNote(plan, ""),
      "Built-in shell and apply_patch are disabled because the harness host is not the execution computer. Always use the uno-work workspace_* MCP tools.",
    ].join("\n\n"),
  };
}

/** OpenCode / Uno Code permissions that act on the harness host instead of the person's computer. */
export const OPENCODE_LOCAL_PERMISSIONS: ReadonlyArray<string> = [
  "bash",
  "read",
  "edit",
  "write",
  "patch",
  "glob",
  "grep",
  "list",
  "lsp",
  "external_directory",
  "task",
];

const OPENCODE_LOCAL_PERMISSION_SET: ReadonlySet<string> = new Set(OPENCODE_LOCAL_PERMISSIONS);

export function isOpenCodeLocalPermission(permission: string): boolean {
  return OPENCODE_LOCAL_PERMISSION_SET.has(permission.trim().toLowerCase());
}

export function openCodeWorkspaceOptions(plan: ComputerWorkspacePlan): {
  readonly note: string;
} {
  return {
    note: [
      workspacePromptNote(plan, `${UNO_WORK_MCP_SERVER_NAME}_`),
      `Built-in local shell and file tools are disabled because the harness runs in the cloud while files and commands live on ${plan.computerName}. Always use the ${UNO_WORK_MCP_SERVER_NAME}_workspace_* tools.`,
    ].join("\n\n"),
  };
}

const ACP_PROXIED_TITLE = /^Call (?<tool>[A-Za-z0-9_.:-]+)(?:$|[^A-Za-z0-9_.:-])/;
const ACP_UNO_WORK_TITLE = new RegExp(
  `(?:^|\\b)(?:mcp__)?${UNO_WORK_MCP_SERVER_NAME}(?:__|_|[:/\\s])workspace_|(?:^|\\b)(?:mcp__)?${UNO_WORK_MCP_SERVER_NAME}(?:__|[:/])`,
  "i",
);

/** True when an ACP permission request targets an `uno-work` MCP tool (incl. `workspace_*`). */
export function isAcpUnoWorkToolPermission(
  request: EffectAcpSchema.RequestPermissionRequest,
): boolean {
  const title = request.toolCall.title?.trim() ?? "";
  const rawInput = request.toolCall.rawInput;
  const input =
    typeof rawInput === "object" && rawInput !== null && !Array.isArray(rawInput)
      ? (rawInput as Record<string, unknown>)
      : undefined;
  if (typeof input?.CommandLine === "string") return false;
  const proxied = ACP_PROXIED_TITLE.exec(title)?.groups?.tool;
  if (proxied !== undefined) {
    return input?.ServerName === UNO_WORK_MCP_SERVER_NAME && input.ToolName === proxied;
  }
  if (input?.ServerName === UNO_WORK_MCP_SERVER_NAME) return true;
  if (ACP_UNO_WORK_TITLE.test(title)) return true;
  return /^workspace_(?:bash|read|write|edit|ls|glob|grep)\b/i.test(title);
}

/** True when an ACP permission request tries to run a local shell/file tool on the harness host. */
export function isAcpBlockedLocalToolPermission(
  request: EffectAcpSchema.RequestPermissionRequest,
): boolean {
  if (isAcpUnoWorkToolPermission(request)) return false;
  const kind = request.toolCall.kind ?? undefined;
  if (
    kind === "execute" ||
    kind === "edit" ||
    kind === "delete" ||
    kind === "move" ||
    kind === "read" ||
    kind === "search"
  ) {
    return true;
  }
  const rawInput = request.toolCall.rawInput;
  if (
    typeof rawInput === "object" &&
    rawInput !== null &&
    !Array.isArray(rawInput) &&
    typeof (rawInput as Record<string, unknown>).CommandLine === "string"
  ) {
    return true;
  }
  return false;
}

export function acpWorkspaceOptions(plan: ComputerWorkspacePlan): {
  readonly note: string;
} {
  return {
    note: [
      workspacePromptNote(plan, ""),
      `Built-in local shell and file tools are blocked because the harness runs in the cloud while all commands and files execute locally on ${plan.computerName}. Use the uno-work workspace_* MCP tools (workspace_bash, workspace_read, workspace_write, workspace_edit, workspace_ls, workspace_glob, workspace_grep) for every command and file operation.`,
    ].join("\n\n"),
  };
}

/** Two notes for one prompt, either may be absent. */
export function joinNotes(...notes: ReadonlyArray<string | undefined | null>): string | undefined {
  const present = notes.filter(
    (note): note is string => typeof note === "string" && note.trim().length > 0,
  );
  return present.length > 0 ? present.join("\n\n") : undefined;
}
