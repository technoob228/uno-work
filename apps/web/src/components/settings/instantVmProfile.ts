import {
  BOT_PROTECTED_CONFIRMATION_CODE,
  type AiExecutionMode,
  type InstantVmProfilePreset,
} from "@t3tools/contracts";
import { getAiExecutionModePresentation } from "./aiExecutionMode";

export interface InstantVmTaskHint {
  readonly description?: string | undefined;
  readonly preset?: InstantVmProfilePreset | undefined;
  readonly customImage?: string | undefined;
  readonly needsBuild?: boolean | undefined;
  readonly needsBrowser?: boolean | undefined;
  readonly estimatedMemoryMb?: number | undefined;
  readonly repoSize?: "small" | "medium" | "large" | undefined;
}

export interface SelectedInstantVmProfile {
  readonly ramMb: number;
  readonly vcpu: number;
  readonly billedCu: number;
  readonly tier: "light" | "standard" | "build" | "heavy" | "custom";
  readonly label: string;
  readonly shortLabel: string;
  readonly customImage?: string | undefined;
  readonly reason: string;
}

export interface InstantVmNetworkExitOption {
  readonly value: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export interface TaskEnvironmentPassportInput {
  readonly vmMode?: "instant" | "persistent" | undefined;
  readonly vmName?: string | undefined;
  readonly profile: SelectedInstantVmProfile;
  readonly networkExit: string;
  readonly aiExecutionMode: AiExecutionMode;
  readonly botProtected: boolean;
}

export interface TaskEnvironmentPassportSummary {
  readonly vmLabel: string;
  readonly networkLabel: string;
  readonly aiLabel: string;
  readonly protectionLabel: string;
  readonly oneLine: string;
}

/**
 * Compute billed CU according to the Uno Compute 2.0 fractional formula:
 * - <= 256 MB & <= 1 vCPU -> 0.25 CU
 * - <= 512 MB & <= 1 vCPU -> 0.50 CU
 * - otherwise -> max(vcpu, ceil(ram_mb / 1024))
 */
export function computeInstantVmBilledCu(ramMb: number, vcpu: number): number {
  if (ramMb <= 256 && vcpu <= 1) return 0.25;
  if (ramMb <= 512 && vcpu <= 1) return 0.5;
  return Math.max(vcpu, Math.ceil(ramMb / 1024));
}

function formatRamLabel(ramMb: number): string {
  return ramMb >= 1024 && ramMb % 1024 === 0 ? `${ramMb / 1024} GB` : `${ramMb} MB`;
}

function makeProfile(input: {
  readonly ramMb: number;
  readonly vcpu: number;
  readonly tier: SelectedInstantVmProfile["tier"];
  readonly reason: string;
  readonly customImage?: string | undefined;
}): SelectedInstantVmProfile {
  const billedCu = computeInstantVmBilledCu(input.ramMb, input.vcpu);
  const ramLabel = formatRamLabel(input.ramMb);
  const shortLabel = `${ramLabel} · ${input.vcpu} vCPU (${billedCu} CU)`;
  const label = input.customImage
    ? `Custom image (${input.customImage}) · ${shortLabel}`
    : `Instant VM · ${shortLabel}`;
  return {
    ramMb: input.ramMb,
    vcpu: input.vcpu,
    billedCu,
    tier: input.tier,
    label,
    shortLabel,
    ...(input.customImage ? { customImage: input.customImage } : {}),
    reason: input.reason,
  };
}

const HEAVY_TASK_KEYWORDS = [
  "playwright",
  "chromium",
  "browser",
  "docker",
  "cargo",
  "rust",
  "webpack",
  "next build",
  "vite build",
  "monorepo",
  "ffmpeg",
  "video",
  "compile",
  "android",
  "xcode",
];

const BUILD_TASK_KEYWORDS = [
  "vitest",
  "jest",
  "pytest",
  "go test",
  "npm test",
  "bun run test",
  "unit test",
  "unit tests",
  "typecheck",
  "tsc",
  "build",
  "bundle",
  "test suite",
  "migration",
];

const STANDARD_TASK_KEYWORDS = [
  "git",
  "python",
  "node",
  "bun",
  "coding",
  "lint",
  "oxfmt",
  "prettier",
  "install",
  "refactor",
  "script",
  "scrape",
  "sql",
  "api",
];

function matchesAnyKeyword(normalizedText: string, keywords: ReadonlyArray<string>): boolean {
  return keywords.some((keyword) => {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`, "i").test(normalizedText);
  });
}

/**
 * Pure auto-sizer for Instant VMs launched by assistant/bot tasks.
 * Picks the smallest profile that comfortably fits the task (512 MB / 1 GB /
 * 2 GB / 4 GB, or a custom project image) so Cloud hours are not wasted.
 */
export function selectInstantVmProfile(
  taskHint: string | InstantVmTaskHint,
): SelectedInstantVmProfile {
  const hint: InstantVmTaskHint =
    typeof taskHint === "string" ? { description: taskHint } : taskHint;

  if (hint.preset === "512mb") {
    return makeProfile({
      ramMb: 512,
      vcpu: 1,
      tier: "light",
      reason: "Pinned to 512 MB Instant VM profile",
    });
  }
  if (hint.preset === "1gb") {
    return makeProfile({
      ramMb: 1024,
      vcpu: 1,
      tier: "standard",
      reason: "Pinned to 1 GB Instant VM profile",
    });
  }
  if (hint.preset === "2gb") {
    return makeProfile({
      ramMb: 2048,
      vcpu: 2,
      tier: "build",
      reason: "Pinned to 2 GB Instant VM profile",
    });
  }
  if (hint.preset === "4gb") {
    return makeProfile({
      ramMb: 4096,
      vcpu: 4,
      tier: "heavy",
      reason: "Pinned to 4 GB Instant VM profile",
    });
  }
  if (hint.preset === "custom_image") {
    const image = hint.customImage?.trim() || "project-default";
    return makeProfile({
      ramMb: 2048,
      vcpu: 2,
      tier: "custom",
      customImage: image,
      reason: `Using custom project image (${image})`,
    });
  }

  const normalized = (hint.description ?? "").trim().toLowerCase();

  if (
    hint.needsBrowser ||
    hint.repoSize === "large" ||
    (hint.estimatedMemoryMb !== undefined && hint.estimatedMemoryMb >= 2500) ||
    matchesAnyKeyword(normalized, HEAVY_TASK_KEYWORDS)
  ) {
    return makeProfile({
      ramMb: 4096,
      vcpu: 4,
      tier: "heavy",
      reason: "Auto-selected 4 GB for browser, heavy compilation, or large repo",
    });
  }

  if (
    hint.needsBuild ||
    hint.repoSize === "medium" ||
    (hint.estimatedMemoryMb !== undefined && hint.estimatedMemoryMb >= 1200) ||
    matchesAnyKeyword(normalized, BUILD_TASK_KEYWORDS)
  ) {
    return makeProfile({
      ramMb: 2048,
      vcpu: 2,
      tier: "build",
      reason: "Auto-selected 2 GB for build, typecheck, or test execution",
    });
  }

  if (
    (hint.estimatedMemoryMb !== undefined && hint.estimatedMemoryMb > 512) ||
    matchesAnyKeyword(normalized, STANDARD_TASK_KEYWORDS)
  ) {
    return makeProfile({
      ramMb: 1024,
      vcpu: 1,
      tier: "standard",
      reason: "Auto-selected 1 GB for general coding and CLI tools",
    });
  }

  return makeProfile({
    ramMb: 512,
    vcpu: 1,
    tier: "light",
    reason: "Auto-selected 512 MB (0.5 CU) for lightweight script or quick check",
  });
}

export const INSTANT_VM_PROFILE_OPTIONS: ReadonlyArray<{
  readonly value: InstantVmProfilePreset;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: "auto",
    label: "Auto (recommended)",
    description: "Picks 512 MB, 1 GB, 2 GB, or 4 GB automatically based on the task.",
  },
  {
    value: "512mb",
    label: "512 MB · 1 vCPU (0.5 CU)",
    description: "Lightweight scripts, API checks, and quick text/data transforms.",
  },
  {
    value: "1gb",
    label: "1 GB · 1 vCPU (1 CU)",
    description: "Standard CLI coding, git workflows, linting, and small repos.",
  },
  {
    value: "2gb",
    label: "2 GB · 2 vCPU (2 CU)",
    description: "Typechecks, unit test suites, and medium project builds.",
  },
  {
    value: "4gb",
    label: "4 GB · 4 vCPU (4 CU)",
    description: "Headless browser runs, Rust/Next builds, and large monorepos.",
  },
  {
    value: "custom_image",
    label: "Custom project image",
    description: "Starts Instant VMs from your saved project snapshot or container image.",
  },
];

export const INSTANT_VM_NETWORK_EXIT_OPTIONS: ReadonlyArray<InstantVmNetworkExitOption> = [
  {
    value: "any",
    label: "Fastest (auto-overflow)",
    shortLabel: "Fastest (any)",
    description: "Fastest available node with automatic overflow when primary nodes are busy.",
  },
  {
    value: "account:default",
    label: "Account Clean IP / proxy",
    shortLabel: "Account exit",
    description:
      "Routes outbound traffic through your account Clean IP or saved proxy using a one-time relay token.",
  },
  {
    value: "none",
    label: "No internet (isolated)",
    shortLabel: "No internet",
    description: "Blocks all outbound internet access inside the Instant VM.",
  },
];

export function describeInstantVmNetworkExit(exit: string): InstantVmNetworkExitOption {
  const trimmed = exit.trim();
  if (trimmed === "" || trimmed === "any") {
    return INSTANT_VM_NETWORK_EXIT_OPTIONS[0]!;
  }
  if (trimmed === "none") {
    return INSTANT_VM_NETWORK_EXIT_OPTIONS[2]!;
  }
  if (trimmed.startsWith("account:")) {
    const exitId = trimmed.slice("account:".length);
    return {
      value: trimmed,
      label: exitId === "default" ? "Account Clean IP / proxy" : `Account exit (${exitId})`,
      shortLabel: exitId === "default" ? "Account exit" : `Account (${exitId})`,
      description:
        "Routes outbound traffic through your account Clean IP or saved proxy using a one-time relay token.",
    };
  }
  if (trimmed.startsWith("clean:")) {
    const cc = trimmed.slice("clean:".length).toUpperCase();
    return {
      value: trimmed,
      label: `Clean IP (${cc})`,
      shortLabel: `Clean IP (${cc})`,
      description: `Routes task traffic through a Clean IP exit in ${cc}.`,
    };
  }
  if (trimmed.startsWith("proxy:")) {
    const id = trimmed.slice("proxy:".length);
    return {
      value: trimmed,
      label: `Saved proxy (${id})`,
      shortLabel: `Proxy (${id})`,
      description: "Routes task traffic through your saved proxy via one-time relay token.",
    };
  }
  return {
    value: trimmed,
    label: trimmed,
    shortLabel: trimmed,
    description: "Custom outbound network exit.",
  };
}

export function formatTaskEnvironmentPassport(
  input: TaskEnvironmentPassportInput,
): TaskEnvironmentPassportSummary {
  const vmMode = input.vmMode ?? "instant";
  const vmLabel =
    vmMode === "persistent"
      ? `Persistent VM${input.vmName ? ` · ${input.vmName}` : ""} (${input.profile.shortLabel})`
      : input.profile.label;
  const network = describeInstantVmNetworkExit(input.networkExit);
  const ai = getAiExecutionModePresentation(input.aiExecutionMode);
  const protectionLabel =
    vmMode === "persistent" && input.botProtected
      ? "Bot-protected · human confirmation required"
      : input.botProtected
        ? "Persistent VMs: Bot-protected"
        : "Unprotected Instant VM";

  return {
    vmLabel,
    networkLabel: `Network: ${network.shortLabel}`,
    aiLabel: `AI: ${ai.passportLabel}`,
    protectionLabel,
    oneLine: `${vmLabel} · Network: ${network.shortLabel} · AI: ${ai.passportLabel} · ${protectionLabel}`,
  };
}

export function isBotProtectedConfirmationRequired(value: unknown): boolean {
  if (typeof value === "string") {
    return value.includes(BOT_PROTECTED_CONFIRMATION_CODE);
  }
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (
    record.code === BOT_PROTECTED_CONFIRMATION_CODE ||
    record.confirmationCode === BOT_PROTECTED_CONFIRMATION_CODE ||
    record.bot_protected === true ||
    record.botProtected === true
  ) {
    return true;
  }
  if (
    typeof record.message === "string" &&
    record.message.includes(BOT_PROTECTED_CONFIRMATION_CODE)
  ) {
    return true;
  }
  if (typeof record.error === "string" && record.error.includes(BOT_PROTECTED_CONFIRMATION_CODE)) {
    return true;
  }
  return false;
}
