import { createFileRoute } from "@tanstack/react-router";

import {
  type BotSettingsTab,
  BotSettingsView,
  parseBotSettingsTab,
} from "../components/uno2/BotSettingsView";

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
  return <BotSettingsView botId={botId} tab={tab ?? "general"} />;
}
