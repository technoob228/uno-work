import { createFileRoute, Outlet } from "@tanstack/react-router";

// `/bots/$botId` (the conversation) and `/bots/$botId/settings`.
export const Route = createFileRoute("/_chat/bots/$botId")({
  component: Outlet,
});
