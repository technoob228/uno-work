import { createFileRoute } from "@tanstack/react-router";

import { SummonBar } from "../components/uno2/SummonBar";

export const Route = createFileRoute("/summon")({
  component: SummonBar,
});
