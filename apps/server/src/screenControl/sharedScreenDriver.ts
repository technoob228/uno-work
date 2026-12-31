/** The daemon's one screen driver, shared by all its chats. */
import path from "node:path";

import type { UnoWorkToolDeps } from "../unoWork/tools.ts";
import { makeScreenDriver, type ScreenDriver } from "./ScreenDriver.ts";

let shared: ScreenDriver | null = null;

export function sharedScreenDriver(deps: Pick<UnoWorkToolDeps, "home">): ScreenDriver {
  // The driver ends by itself when the daemon does: its stdin closes.
  shared ??= makeScreenDriver({ root: path.join(deps.home, ".uno", "screen-control") });
  return shared;
}
