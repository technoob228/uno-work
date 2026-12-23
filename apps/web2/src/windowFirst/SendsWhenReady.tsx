/** Under Home's box after Start, while the computer's server is still coming up ("window first"). */
import type { EnvironmentId } from "@t3tools/contracts";

import { isPrimaryEnvironmentId } from "../environments/http/target";
import { useHands } from "./hands";

export function SendsWhenReady({ environmentId }: { environmentId: EnvironmentId | null }) {
  const hands = useHands();
  // "down" has its own notice, with buttons (HandsDownNotice).
  const coming = hands?.status === "starting" || hands?.status === "restarting";
  if (!coming || environmentId === null || !isPrimaryEnvironmentId(environmentId)) return null;
  return (
    <p className="px-1 text-muted-foreground text-xs" role="status" data-testid="sends-when-ready">
      Uno Work is starting on your computer. Your message goes out as soon as it's ready.
    </p>
  );
}
