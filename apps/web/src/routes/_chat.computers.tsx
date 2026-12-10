import { createFileRoute } from "@tanstack/react-router";

import { ComputersView } from "../components/uno2/ComputersView";

export const Route = createFileRoute("/_chat/computers")({
  component: ComputersView,
});
