/**
 * One rule for "the account's own service machine, not a computer of the
 * person": the token VM where AI plans sign in and tasks run. Every 2.0 list
 * of machines — Computers, Computer access, Security, My Uno, pickers — goes
 * through it (`baseHosts.ts` has the hooks); labels call such a machine
 * Uno cloud.
 *
 * - The console's own marks first: a box with `role` `harness` /
 *   `harness_hands` or `host_kind: "token_vm"` (`serviceHost`), or a hand
 *   that says it hosts the AI (`isHarnessHost`).
 * - The old way (`cloudSession.logic.ts`, `legacy`): the machine was an
 *   ordinary box named `token-vm` / `sterile-token…`, so the name decides.
 *   On the new way the console never lists it, and the name rule is off.
 *
 * @module uno2/baseHost.logic
 */

export interface BaseHostCandidate {
  readonly name: string;
  readonly isHarnessHost?: boolean | undefined;
  readonly serviceHost?: boolean | undefined;
}

export function hasBaseHostName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.includes("token-vm") || lower.includes("sterile-token");
}

export function isInvisibleBaseHost(
  computer: BaseHostCandidate,
  options: { readonly byName?: boolean } = {},
): boolean {
  if (computer.isHarnessHost === true || computer.serviceHost === true) return true;
  return options.byName !== false && hasBaseHostName(computer.name);
}

/** The rows that are the person's own computers. */
export function withoutBaseHosts<Row>(
  rows: readonly Row[],
  isBaseHost: (row: Row) => boolean,
): readonly Row[] {
  const kept = rows.filter((row) => !isBaseHost(row));
  return kept.length === rows.length ? rows : kept;
}
