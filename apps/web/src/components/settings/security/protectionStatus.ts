/**
 * What the server said about Protection (GET /api/v1/security/protection),
 * in four words the page can show honestly. Security is a simple entry for
 * everyone (Misha 20.11: "without a flag"), while the server still turns
 * Protection on per account (SECURITY_PROTECTION): 404 means "not on for this
 * account yet" — the page says so instead of showing nothing.
 *
 * No React here, so it is unit-tested.
 */
import { AccountHttpError } from "../../../account/unoAccount";

export type ProtectionStatus = "loading" | "not-on" | "error" | "on";

/** The server answers 404 (NOT_ENABLED, or an older server without the route). */
export function protectionNotEnabled(error: unknown): boolean {
  return error instanceof AccountHttpError && error.status === 404;
}

export function protectionStatus(query: {
  readonly isSuccess: boolean;
  readonly isError: boolean;
  readonly error: unknown;
}): ProtectionStatus {
  if (query.isSuccess) return "on";
  if (query.isError) return protectionNotEnabled(query.error) ? "not-on" : "error";
  return "loading";
}

/** The Security row in Settings → Computer: promise only what this account has. */
export function securityRowDescription(status: ProtectionStatus): string {
  return status === "on"
    ? "Cut computers off the internet, the red button, and who got in."
    : "Who got into your computers and what is open to the internet.";
}

/**
 * Protection the person's sign-in may not see (403): the section stays out of
 * sight instead of an error nobody can act on (review 18.12).
 */
export function protectionNotForThisSignIn(error: unknown): boolean {
  return error instanceof AccountHttpError && error.status === 403;
}

/** Nobody is signed in to Uno here (401): offer to sign in. */
export function protectionNeedsSignIn(error: unknown): boolean {
  return error instanceof AccountHttpError && error.status === 401;
}

/**
 * What a failed read or change of Protection says to a person: never the
 * server's raw "403: {\"error\":\"NOT_ALLOWED\"}" (night QA 18.12).
 */
export function protectionErrorText(error: unknown): string {
  if (protectionNeedsSignIn(error)) return "Sign in to Uno to see how your computers are protected.";
  if (protectionNotForThisSignIn(error)) return "This sign-in can't change protection.";
  if (error instanceof AccountHttpError && error.status >= 500) {
    return "Uno didn't answer. Try again in a minute.";
  }
  return error instanceof Error && error.message ? error.message : "Something went wrong.";
}
