import { createFileRoute } from "@tanstack/react-router";

import { FluidBotView } from "../components/uno2/FluidBotView";

export const Route = createFileRoute("/_chat/bots/$botId/")({
  component: FluidBotDetailRouteView,
});

function FluidBotDetailRouteView() {
  const { botId } = Route.useParams();
  return <FluidBotView botId={botId} />;
}
