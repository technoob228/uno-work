/**
 * Settings row: the schedules the old assistant gave to the bot, and the way
 * back. Hidden when there are none.
 *
 * @module components/onboarding/pickup/CarriedRow
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Undo2Icon } from "lucide-react";
import { useState } from "react";

import { useVisibleComputers } from "../../../uno2/baseHosts";
import {
  carriedLine,
  carriedNow,
  readStayed,
  takeAllBack,
} from "../../../uno2/onboarding/pickup/pickupCarryRest";
import { parsePickupJob, pickupJobText, savePickupJob } from "../../../uno2/onboarding/pickup/pickupJob";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";
import { QuietButton, Uno2Row } from "../../uno2/uno2Layout";
import { answering, botsHere } from "./carryHere";

export function CarriedRow() {
  const queryClient = useQueryClient();
  const computers = answering(useVisibleComputers());
  const [busy, setBusy] = useState(false);
  const carried = useQuery({
    queryKey: ["uno2", "carried", computers.map((one) => one.name).join()],
    queryFn: () => carriedNow(computers),
    enabled: computers.length > 0,
  });
  const entries = (carried.data ?? []).flatMap((one) => one.entries);
  const line = carriedLine(entries, readStayed());
  if (line === null) return null;
  const giveBack = async () => {
    setBusy(true);
    try {
      // What still waited to move stays where it is.
      const job = parsePickupJob(pickupJobText());
      if (job?.carry) savePickupJob({ ...job, carry: undefined });
      await takeAllBack(carried.data ?? [], botsHere());
      await carried.refetch();
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Uno2Row
      variant="setting"
      title={line.title}
      description={line.description}
      trailing={
        line.canGiveBack ? (
          <QuietButton
            disabled={busy}
            data-testid="settings-carried-back"
            onClick={() => void giveBack()}
          >
            <Undo2Icon />
            {busy ? "Giving back…" : "Give back"}
          </QuietButton>
        ) : null
      }
    />
  );
}
