/**
 * Work 2.0 retires the v1 assistant screens: with `unoWorkV2` on, they send
 * you to Bots (once, with `replace`, never a re-firing `<Navigate>`); with it
 * off, the old screen renders unchanged.
 *
 * @module components/uno2/Uno2Redirect
 */
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";

import { useFeatureFlag } from "../../hooks/useFeatureFlags";

export function BotsInsteadWhenV2(props: { readonly children: ReactNode }) {
  const v2 = useFeatureFlag("unoWorkV2");
  const navigate = useNavigate();
  const redirected = useRef(false);
  useEffect(() => {
    if (!v2 || redirected.current) return;
    redirected.current = true;
    void navigate({ to: "/bots", replace: true });
  }, [navigate, v2]);
  return v2 ? null : <>{props.children}</>;
}
