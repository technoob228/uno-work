/**
 * Work 2.0 retires v1 screens and folds old places into the new ones: with
 * `unoWorkV2` on, the screen sends you on (once, with `replace`, never a
 * re-firing `<Navigate>`); with it off, the old screen renders unchanged.
 *
 * @module components/uno2/Uno2Redirect
 */
import { type NavigateOptions, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";

import { useFeatureFlag } from "../../hooks/useFeatureFlags";

export function RedirectWhenV2(props: {
  readonly to: NavigateOptions;
  readonly children: ReactNode;
}) {
  const v2 = useFeatureFlag("unoWorkV2");
  const navigate = useNavigate();
  const redirected = useRef(false);
  const target = useRef(props.to);
  useEffect(() => {
    if (!v2 || redirected.current) return;
    redirected.current = true;
    void navigate({ ...target.current, replace: true });
  }, [navigate, v2]);
  return v2 ? null : <>{props.children}</>;
}

/** The v1 assistant screens: Bots instead. */
export function BotsInsteadWhenV2(props: { readonly children: ReactNode }) {
  return <RedirectWhenV2 to={{ to: "/bots" }}>{props.children}</RedirectWhenV2>;
}
