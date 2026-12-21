/**
 * Public keys that sign the Work interface (UI over the air).
 *
 * The private halves live only on the cloud behind the ops gate (user
 * `uno-ui-signer` on Contabo; reserve set encrypted in the backup vault) —
 * Misha's decision 20.12.2026. Changing these keys means a shell release.
 *
 * Empty keys = over-the-air UI is OFF in this build (the built-in UI is used);
 * `scripts/check-ui-ota-keys.mjs` fails a release build with empty keys
 * unless UNO_WORK_ALLOW_UI_OTA_OFF=1.
 */
import type { UiPublicKeys } from "./manifest.ts";

export const UI_PUBLIC_KEYS: UiPublicKeys = {
  primary: { slhdsa: "", ed25519: "" },
  reserve: { slhdsa: "", ed25519: "" },
};

export function uiPublicKeysConfigured(keys: UiPublicKeys = UI_PUBLIC_KEYS): boolean {
  return keys.primary.slhdsa !== "" && keys.primary.ed25519 !== "";
}
