/**
 * Harnesses that work in full but stay out of sight until the person uses
 * them (Misha 09.12: "why both Antigravity and Gemini CLI?"). For Gemini,
 * Antigravity is the one Google agent people see; Gemini CLI still runs
 * every chat it starts (gemini-box, people with a Gemini API key), it only
 * leaves the main lists: Settings → AI puts it under "More agents", the
 * model picker's rail shows it once it is ready (search still finds it to set
 * up), the first-run steps don't offer it.
 */
const SECONDARY_HARNESS_DRIVERS: ReadonlySet<string> = new Set(["gemini"]);

export function isSecondaryHarness(driver: string): boolean {
  return SECONDARY_HARNESS_DRIVERS.has(driver);
}

/**
 * Whether a harness shows up front: any main one; a secondary one only once
 * it is in use — signed in and ready, or the chat's current pick.
 */
export function showHarnessUpFront(input: {
  readonly driver: string;
  readonly inUse: boolean;
}): boolean {
  return !isSecondaryHarness(input.driver) || input.inUse;
}
