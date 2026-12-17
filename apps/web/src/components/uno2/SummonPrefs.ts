/**
 * Quick Bar preferences kept on this computer (voice reply, "sees your
 * screen") and small sizing/permission helpers.
 *
 * @module components/uno2/SummonPrefs
 */

export const VOICE_REPLY_STORAGE_KEY = "uno-work:summon:voice-reply";
export const SEES_SCREEN_STORAGE_KEY = "uno-work:summon:sees-screen";

export function readVoiceReplyPref(): boolean {
  try {
    return window.localStorage.getItem(VOICE_REPLY_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

/** "Sees your screen" is on unless the person turned it off. */
export function readSeesScreenPref(): boolean {
  try {
    return window.localStorage.getItem(SEES_SCREEN_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writePref(key: string, on: boolean): void {
  try {
    window.localStorage.setItem(key, on ? "1" : "0");
  } catch {
    // ignore storage errors
  }
}

/** Only a refusal blocks; "not determined" lets macOS ask on first use. */
export function isPermissionRefused(status: string | undefined): boolean {
  return status === "denied" || status === "restricted";
}

/** Room for the compact glass pill capsule above the reply drawer. */
const BAR_CHROME_PX = 76;

export function replyMaxHeightPx(): number {
  const screenHeight =
    typeof window !== "undefined" && window.screen?.availHeight ? window.screen.availHeight : 900;
  return Math.min(380, Math.max(180, Math.round(screenHeight * 0.45) - BAR_CHROME_PX));
}
