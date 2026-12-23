/** Does the chat's model take pictures: for the box, and for what goes to a chat not on screen. */
import type { ModelCapabilities } from "@t3tools/contracts";

export type ImageAttachmentSupport = "supported" | "unsupported" | "unknown";

// Claude, Codex, Gemini CLI, Grok and Antigravity always take images; their model lists simply
// carry no vision metadata, so "unknown" would nag on every screenshot.
const PROVIDERS_WITH_IMAGE_INPUT: ReadonlySet<string> = new Set([
  "claudeAgent",
  "codex",
  "gemini",
  "grok",
  "antigravity",
]);

export function deriveImageAttachmentSupport(
  capabilities: ModelCapabilities | null | undefined,
  provider?: string | null,
): ImageAttachmentSupport {
  if (provider && PROVIDERS_WITH_IMAGE_INPUT.has(provider)) return "supported";
  const metadata = capabilities?.metadata;
  if (!metadata) return "unknown";
  const supports = metadata.supports;
  const supportsImages =
    supports?.attachments === true ||
    supports?.vision === true ||
    metadata.modalities?.input?.some((modality) => modality.toLowerCase() === "image") === true;
  if (supportsImages) return "supported";

  const hasKnownNegativeSupport = supports?.attachments === false || supports?.vision === false;
  const modalitiesExcludeImages =
    Array.isArray(metadata.modalities?.input) &&
    !metadata.modalities.input.some((modality) => modality.toLowerCase() === "image");
  if (hasKnownNegativeSupport || modalitiesExcludeImages) return "unsupported";
  return "unknown";
}
