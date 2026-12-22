/**
 * Plan limits follow the sign-ins: as soon as a computer reports a new sign-in
 * (from Uno Work or from the CLI itself), every "AI plan limits" reading is
 * asked again, instead of waiting for its next poll (up to 5 minutes).
 * Mounted once, at the root.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";

import { useSavedEnvironmentRuntimeStore } from "../environments/runtime";
import { useServerProviders } from "../rpc/serverState";
import { signInSignature } from "./signInSignature";

export function usePlanLimitsFollowSignIns(): void {
  const queryClient = useQueryClient();
  const primary = useServerProviders();
  const saved = useSavedEnvironmentRuntimeStore((state) => state.byId);
  const signature = useMemo(
    () =>
      signInSignature([
        { environmentId: "primary", providers: primary },
        ...Object.entries(saved).map(([environmentId, runtime]) => ({
          environmentId,
          providers: runtime?.serverConfig?.providers ?? [],
        })),
      ]),
    [primary, saved],
  );
  const seen = useRef(signature);
  useEffect(() => {
    if (seen.current === signature) return;
    seen.current = signature;
    void queryClient.invalidateQueries({ queryKey: ["home", "plan-limits"] });
  }, [queryClient, signature]);
}
