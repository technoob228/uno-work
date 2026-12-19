/**
 * Single shared path normalization and comparison helper for Canonical
 * Onboarding (project sync lookup/creation, bot `workspace_paths`, server
 * proposal validation, and Review screen keys).
 *
 * Rules:
 * - Expands leading `~` / `~/` / `~\` ONLY when an explicit `homeDir` is known
 *   for that computer; never guesses `homeDir` from other projects. Without
 *   `homeDir`, `~`-prefixed paths return `""` so callers skip them safely.
 * - Preserves network / UNC paths (`//server/share/x`, `\\server\share\x`) and
 *   bare drive-relative paths (`C:`, `C:foo`) without mutating them.
 * - Compares paths case-insensitively on macOS and Windows, and case-sensitively
 *   on Linux (`cloud_vm` / `vps`).
 *
 * @module uno2/onboarding/onboardingPaths
 */

export function isUnexpandedTildePath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  return trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\");
}

function collapseDuplicateSeparators(value: string): string {
  if (value.startsWith("\\\\")) {
    return `\\\\${value.slice(2).replace(/[\\/]+/g, "\\")}`;
  }
  if (/^\/\/[^/]/.test(value)) {
    return `//${value.slice(2).replace(/\/+/g, "/")}`;
  }
  if (/^[a-zA-Z]:[\\/]/.test(value)) {
    return `${value.slice(0, 2)}\\${value.slice(3).replace(/[\\/]+/g, "\\")}`;
  }
  if (/^[a-zA-Z]:/.test(value)) {
    // Preserve bare drive letter ("C:") and drive-relative ("C:foo") without inserting "\".
    return `${value.slice(0, 2)}${value.slice(2).replace(/[\\/]+/g, "\\")}`;
  }
  return value.replace(/\/+/g, "/");
}

function stripTrailingSeparators(value: string): string {
  if (value === "/" || value === "\\" || value === "//" || value === "\\\\") {
    return value;
  }
  if (/^[a-zA-Z]:$/.test(value)) {
    return value;
  }
  if (/^[a-zA-Z]:[\\/]+$/.test(value)) {
    return `${value.slice(0, 2)}\\`;
  }
  if (/^\/\/[^/]/.test(value)) {
    const body = value.slice(2).replace(/\/+$/, "");
    return body ? `//${body}` : "//";
  }
  if (value.startsWith("\\\\")) {
    const body = value.slice(2).replace(/[\\/]+$/, "");
    return body ? `\\\\${body}` : "\\\\";
  }
  const stripped = value.replace(/[\\/]+$/, "");
  if (!stripped) return value.startsWith("\\") ? "\\" : "/";
  return stripped;
}

/**
 * Normalizes a project folder path for a specific computer.
 * Returns `""` when `rawPath` is empty or starts with `~` and no explicit
 * `homeDir` was provided (so callers skip unexpandable tilde paths).
 */
export function normalizeOnboardingProjectPath(
  rawPath: string,
  homeDir?: string | null,
): string {
  if (typeof rawPath !== "string") return "";
  const trimmed = rawPath.trim();
  if (!trimmed) return "";

  const cleanHome =
    typeof homeDir === "string" && homeDir.trim().length > 0
      ? stripTrailingSeparators(collapseDuplicateSeparators(homeDir.trim()))
      : null;

  let expanded = trimmed;
  if (isUnexpandedTildePath(trimmed)) {
    if (!cleanHome) return "";
    if (trimmed === "~") {
      expanded = cleanHome;
    } else {
      const sep = cleanHome.includes("\\") ? "\\" : "/";
      const rest = trimmed.slice(2).replace(/^[\\/]+/, "");
      expanded = rest ? `${cleanHome}${sep}${rest}` : cleanHome;
    }
  }

  return stripTrailingSeparators(collapseDuplicateSeparators(expanded));
}

export function isCaseInsensitiveOnboardingPath(
  normalizedPath: string,
  environmentKind?: string | null,
): boolean {
  if (environmentKind === "mac" || environmentKind === "windows") return true;
  return (
    /^[a-zA-Z]:/.test(normalizedPath) ||
    normalizedPath.startsWith("\\\\") ||
    /^\/\/[^/]/.test(normalizedPath)
  );
}

/**
 * Produces a comparable normalized path string (lowercased on macOS/Windows,
 * exact case on Linux), or `""` when the path cannot be normalized.
 */
export function onboardingProjectComparisonPath(
  rawPath: string,
  options?: {
    readonly homeDir?: string | null | undefined;
    readonly environmentKind?: string | null | undefined;
  },
): string {
  const normalized = normalizeOnboardingProjectPath(rawPath, options?.homeDir);
  if (!normalized) return "";
  return isCaseInsensitiveOnboardingPath(normalized, options?.environmentKind)
    ? normalized.toLowerCase()
    : normalized;
}

/**
 * Canonical `(computer, path)` key shared across project sync lookup/creation,
 * bot `workspace_paths` disambiguation, and server proposal verification.
 */
export function onboardingProjectCanonicalKey(
  environmentId: string,
  rawPath: string,
  options?: {
    readonly homeDir?: string | null | undefined;
    readonly environmentKind?: string | null | undefined;
  },
): string {
  const cleanEnv = typeof environmentId === "string" ? environmentId.trim() : "";
  const comparable = onboardingProjectComparisonPath(rawPath, options);
  if (!cleanEnv || !comparable) return "";
  return `${cleanEnv}::${comparable}`;
}
