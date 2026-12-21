/**
 * Settings row: undo what the last onboarding added (instruction sections,
 * memory notes, the skills note, bot order). Hidden when there is nothing to undo.
 *
 * @module components/onboarding/magic/MagicImportUndoRow
 */
import { useQueryClient } from "@tanstack/react-query";
import { Undo2Icon } from "lucide-react";
import { useState } from "react";

import { getSharedFluidBotsClient } from "../../../uno2/fluidBotsClient";
import { localUndoStorage, undoMagicImport } from "../../../uno2/onboarding/magic/importPlan";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";
import { QuietButton, Uno2Row } from "../../uno2/uno2Layout";

export function MagicImportUndoRow() {
  const queryClient = useQueryClient();
  const [storage] = useState(() => localUndoStorage());
  const [has, setHas] = useState(() => Boolean(storage.load()?.entries.length));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!has) return null;
  return (
    <Uno2Row
      variant="setting"
      title="Undo the setup import"
      description={
        failed
          ? "Some of it couldn’t be removed. Try again."
          : "Removes the rules, notes and order setup added. Your bots and their work stay."
      }
      trailing={
        <QuietButton
          disabled={busy}
          data-testid="settings-undo-magic-import"
          onClick={async () => {
            setBusy(true);
            try {
              const result = await undoMagicImport({ client: getSharedFluidBotsClient(), undo: storage });
              setFailed(result.failed > 0);
              setHas(result.failed > 0);
              void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
            } finally {
              setBusy(false);
            }
          }}
        >
          <Undo2Icon />
          Undo
        </QuietButton>
      }
    />
  );
}
