import { createFileRoute } from "@tanstack/react-router";

import { FluidBotView } from "../components/uno2/FluidBotView";

export const Route = createFileRoute("/_chat/bots/")({
  component: FluidBotsIndexView,
});

function FluidBotsIndexView() {
  return <FluidBotView />;
}
