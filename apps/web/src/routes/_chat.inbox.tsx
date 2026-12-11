import { createFileRoute, redirect } from "@tanstack/react-router";

// Work 2.0 had a separate Inbox; everything waiting now lives in Home → Needs you.
export const Route = createFileRoute("/_chat/inbox")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
