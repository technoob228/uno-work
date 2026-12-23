/**
 * A link for listed people is "only these people" only when the console
 * says so (`access: "people"` in its answer), never because the list was
 * sent: an older console or desktop app drops the list and makes a link that
 * opens for anyone. Then the UI shows an error, not the link, and turns off
 * whatever link came back.
 */
import type { SharePeople } from "@t3tools/shared/sharePeople";

export const PEOPLE_SHARE_NOT_CONFIRMED =
  "Uno couldn't limit this link to the people you listed, so it isn't shared. Update Uno Work and try again.";

export type PeopleShareCheck =
  /** Show the link; `people` is who the console confirmed (null: not a people link). */
  | { readonly ok: true; readonly people: SharePeople | null }
  /** Don't show the link; turn off `revokeId` if the console made one. */
  | { readonly ok: false; readonly error: string; readonly revokeId: number | null };

/** Pure: what to do with a share the console (or the desktop app) answered. */
export function checkPeopleShare(input: {
  /** The people the link was asked for; null = an ordinary link. */
  readonly asked: SharePeople | null;
  readonly share: {
    readonly id?: number | null | undefined;
    readonly access?: string | null | undefined;
    readonly emails?: ReadonlyArray<string> | null | undefined;
    readonly domains?: ReadonlyArray<string> | null | undefined;
  };
}): PeopleShareCheck {
  const { asked, share } = input;
  if (asked === null) return { ok: true, people: null };
  if (share.access === "people") {
    // Who the console stored; the list sent stands in if it didn't echo it.
    const echoed = (share.emails?.length ?? 0) > 0 || (share.domains?.length ?? 0) > 0;
    return {
      ok: true,
      people: echoed
        ? { emails: [...(share.emails ?? [])], domains: [...(share.domains ?? [])] }
        : asked,
    };
  }
  return {
    ok: false,
    error: PEOPLE_SHARE_NOT_CONFIRMED,
    revokeId: typeof share.id === "number" && Number.isFinite(share.id) ? share.id : null,
  };
}

/**
 * Throws the check's error after turning off the unconfirmed link (best
 * effort: the error is shown either way); the confirmed people otherwise.
 */
export async function confirmPeopleShare(
  check: PeopleShareCheck,
  revoke: (id: number) => Promise<unknown>,
): Promise<SharePeople | null> {
  if (check.ok) return check.people;
  if (check.revokeId !== null) await revoke(check.revokeId).catch(() => undefined);
  throw new Error(check.error);
}
