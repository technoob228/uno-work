/**
 * "Add AI plan" saves the plan by itself once its sign-in is done: signing in
 * is the whole request, a second button after it was missed (Antigravity,
 * 22.12: signed in, dialog closed, the plan was nowhere).
 *
 * @module uno2/planAutoSave.logic
 */
import { isCloudSessionSource } from "./cloudSession.logic";
import type { AISource, AISourceProvider } from "./types";

/**
 * Only a sign-in made in this dialog saves itself: asked for by its "Sign in",
 * or seen going from signing in to signed in. A tab that merely shows a plan
 * signed in earlier keeps waiting for "Add plan".
 */
export function shouldAutoSavePlan(input: {
  readonly signedIn: boolean;
  readonly askedHere: boolean;
  readonly sawSigningIn: boolean;
  readonly alreadyTried: boolean;
}): boolean {
  return input.signedIn && !input.alreadyTried && (input.askedHere || input.sawSigningIn);
}

/** Where the plan signed in; null is the personal cloud session. */
export type PlanHost = { readonly id: string; readonly boxId: number | null } | null;

/** The same plan already saved from the same place. A typed name must match too. */
export function findSavedPlan(
  sources: readonly AISource[],
  input: {
    readonly provider: AISourceProvider;
    readonly host: PlanHost;
    readonly accountTag: string;
  },
): AISource | null {
  const tag = input.accountTag.trim().toLowerCase();
  const { host } = input;
  return (
    sources.find(
      (source) =>
        source.kind === "harness_host" &&
        source.provider === input.provider &&
        (tag === "" || source.account_tag.toLowerCase() === tag) &&
        (host === null
          ? isCloudSessionSource(source)
          : source.computer_id === host.id ||
            (host.boxId !== null && source.harness_host_box_id === host.boxId)),
    ) ?? null
  );
}
