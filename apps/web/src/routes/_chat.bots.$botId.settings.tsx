import { createFileRoute } from "@tanstack/react-router";

import {
  type BotSettingsTab,
  botSettingsPartOf,
  parseBotSettingsTab,
} from "../components/uno2/BotSettingsView";
import { FluidBotView } from "../components/uno2/FluidBotView";

/**
 * A bot's settings are a sheet over its conversation: this address (old
 * links, Settings → Connectors) opens the conversation with the sheet open;
 * closing the sheet goes back to the conversation's own address.
 */
export const Route = createFileRoute("/_chat/bots/$botId/settings")({
  validateSearch: (search: Record<string, unknown>): { tab?: BotSettingsTab } => {
    const tab = parseBotSettingsTab(search["tab"]);
    return tab === "general" ? {} : { tab };
  },
  component: BotSettingsRouteView,
});

function BotSettingsRouteView() {
  const { botId } = Route.useParams();
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <FluidBotView
      botId={botId}
      initialSettings={botSettingsPartOf(tab ?? "general") ?? "main"}
      onSettingsClosed={() =>
        void navigate({ to: "/bots/$botId", params: { botId }, replace: true })
      }
    />
  );
}
