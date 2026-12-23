/**
 * What the person would lose if the page loaded again right now: a recording, a
 * dictation, a file attached but not sent, an upload on its way. It lives only
 * in this page, so nothing reloads the page by itself while there is any
 * (23.12: an update cut a screen recording). A click on "Reload" still does.
 *
 * Say "there is something" with `useReloadHold` (a component has it),
 * `holdReloadUntil` (it's on its way) or `guardReload` (a store has it, see
 * `reloadGuards.ts`).
 */
import { useEffect } from "react";

import { reloadPage } from "./reloadPage";

const holds = new Set<symbol>();
const guards = new Set<() => boolean>();

/** Something that a reload loses is here. Call the result when it's sent or gone. */
export function holdReload(): () => void {
  const hold = Symbol("reload");
  holds.add(hold);
  return () => void holds.delete(hold);
}

/** What was attached is out of its box and not there yet: until `work` ends either way. */
export function holdReloadUntil<T>(work: Promise<T>): Promise<T> {
  const release = holdReload();
  void work.then(release, release);
  return work;
}

export function useReloadHold(active: boolean): void {
  useEffect(() => (active ? holdReload() : undefined), [active]);
}

/** Asked at the moment of a reload. Returns how to take the question back. */
export function guardReload(losesWork: () => boolean): () => void {
  guards.add(losesWork);
  return () => void guards.delete(losesWork);
}

export function reloadLosesWork(): boolean {
  return holds.size > 0 || [...guards].some((losesWork) => losesWork());
}

/** A reload nobody pressed a button for. False: the page stays, something would be lost. */
export function reloadPageByItself(): boolean {
  if (reloadLosesWork()) return false;
  reloadPage();
  return true;
}
