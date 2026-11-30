/**
 * The person removed or disconnected a computer on this device: it never
 * connects by itself again here. (Connecting it by hand still works.)
 */
import type { EnvironmentId } from "@t3tools/contracts";

import {
  getSavedEnvironmentRecord,
  getSavedEnvironmentRuntimeState,
} from "../environments/runtime";
import { getClientSettings, updateClientSettings } from "../hooks/useSettings";

export function declineAccountBox(boxId: number): void {
  const declined = getClientSettings().accountComputersDeclined;
  if (declined.includes(boxId)) return;
  updateClientSettings({ accountComputersDeclined: [...declined, boxId] });
}

/** Call before the record goes: it names the box. */
export function declineAccountComputer(
  environmentId: EnvironmentId,
  knownBoxId?: number | null,
): void {
  const boxId =
    knownBoxId ??
    getSavedEnvironmentRecord(environmentId)?.unoBoxId ??
    getSavedEnvironmentRuntimeState(environmentId)?.descriptor?.unoBoxId;
  if (boxId != null) declineAccountBox(boxId);
}
