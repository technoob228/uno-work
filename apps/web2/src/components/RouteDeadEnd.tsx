/**
 * Where an address leads nowhere: no such page, or a chat that never comes
 * (deleted, or its computer is off). Says so and leads Home.
 */
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";

import { SidebarInset } from "./ui/sidebar";
import { Spinner } from "./ui/spinner";
import { QuietButton } from "./uno2/uno2Layout";

/** A chat still not here after this long gets words and a way out. */
export const CHAT_WAIT_MS = 15_000;

function DeadEnd(props: { readonly children: ReactNode; readonly testId: string }) {
  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden bg-background text-foreground md:h-dvh">
      <div
        className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center text-sm text-muted-foreground"
        data-testid={props.testId}
      >
        {props.children}
      </div>
    </SidebarInset>
  );
}

function GoHome() {
  const navigate = useNavigate();
  return (
    <QuietButton onClick={() => void navigate({ to: "/", replace: true })}>Go to Home</QuietButton>
  );
}

export function PageNotFound() {
  return (
    <DeadEnd testId="page-not-found">
      <p className="text-[15px]">There's no page at this address.</p>
      <GoHome />
    </DeadEnd>
  );
}

export function ChatDidNotOpen() {
  return (
    <DeadEnd testId="thread-route-dead-end">
      <p className="max-w-sm text-[15px]">
        This chat isn't opening. It may be deleted, or its computer is off.
      </p>
      <GoHome />
    </DeadEnd>
  );
}

/** Waits for a chat; `loading` says so while its computer's chats still load. */
export function ChatRouteWaiting(props: { readonly loading: boolean }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), CHAT_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  if (late) return <ChatDidNotOpen />;
  if (!props.loading) return null;
  return (
    <DeadEnd testId="thread-route-loading">
      <span className="flex items-center gap-2">
        <Spinner className="size-4" />
        Loading chat…
      </span>
    </DeadEnd>
  );
}
