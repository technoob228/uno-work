import { createFileRoute } from "@tanstack/react-router";

import { FluidBotView } from "../components/uno2/FluidBotView";

// `/bots` opens the last bot you talked to, else Cooper, else the first bot.
export const Route = createFileRoute("/_chat/bots/")({
  component: FluidBotsIndexView,
});

function FluidBotsIndexView() {
  return <FluidBotView />;
}
