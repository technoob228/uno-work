import type { OrchestrationSession } from "@t3tools/contracts";

export function toNonEmptyProviderInput(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : undefined;
}

export function mapProviderSessionStatusToOrchestrationStatus(
  status: "connecting" | "ready" | "running" | "error" | "closed",
): OrchestrationSession["status"] {
  switch (status) {
    case "connecting":
      return "starting";
    case "running":
      return "running";
    case "error":
      return "error";
    case "closed":
      return "stopped";
    case "ready":
    default:
      return "ready";
  }
}

export function providerErrorLabel(value: string | undefined): string {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : "unknown";
}

export function providerErrorLabelFromInstanceHint(input: {
  readonly instanceId?: string | undefined;
  readonly modelSelectionInstanceId?: string | undefined;
  readonly sessionProvider?: string | undefined;
}): string {
  return providerErrorLabel(
    input.instanceId ?? input.modelSelectionInstanceId ?? input.sessionProvider,
  );
}

/**
 * A first message that already reads as a title — one short line, nothing
 * attached ("Hi", "Fix login", "Привет") — stays the title as typed: the title
 * model only made it worse ("Hi" → "Greeting with no coding request", P12,
 * 28.10) and cost a model call.
 */
export function messageIsItsOwnTitle(
  text: string,
  attachments: ReadonlyArray<unknown> | undefined,
): boolean {
  if (attachments !== undefined && attachments.length > 0) return false;
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 30 || /[\r\n]/.test(trimmed)) return false;
  return trimmed.split(/\s+/).length <= 3;
}
