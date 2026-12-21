/**
 * Public keys that sign the Work interface (UI over the air).
 *
 * The private halves live only on the cloud behind the ops gate (user
 * `uno-ui-signer` on Contabo; reserve set encrypted in the backup vault) —
 * Misha's decision 20.12.2026. Changing these keys means a shell release.
 *
 * Empty keys = over-the-air UI is OFF in this build (the built-in UI is used).
 */
import type { UiPublicKeys } from "./manifest.ts";

// Generated 21.12.2026 on Contabo (user uno-ui-signer) by ui-signer-setup.sh.
export const UI_PUBLIC_KEYS: UiPublicKeys = {
  primary: {
    slhdsa: "t7SW6iJ/fb1hW/e/oaazxyOkHgjEm/95/q11m4zitUU=",
    ed25519: "oclsAgJmll5hpksNPpclyBwCdwE2f/eYaiCE9jeoXEI=",
  },
  reserve: {
    slhdsa: "HXHNkOMt84RnGC4/iEpnCzOMmHV6GuT0h1mqrmq1ohA=",
    ed25519: "X7zL0UkAxHJoel3dyRJrPaWTz7OldWDZtqfHUIxx/cM=",
  },
};

export function uiPublicKeysConfigured(keys: UiPublicKeys = UI_PUBLIC_KEYS): boolean {
  return keys.primary.slhdsa !== "" && keys.primary.ed25519 !== "";
}
