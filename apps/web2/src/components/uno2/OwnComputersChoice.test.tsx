import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { WORK_COMPUTERS_POLICY_KEY } from "../../uno2/workComputersPolicy";
import { firstBotInput } from "./BotDialogs";
import { NewBotsComputers, useOwnComputersGrant } from "./OwnComputersChoice";

const MAC = {
  id: "12",
  name: "MacBook",
  botExecEnabled: true,
  botAllowedFolders: ["~/projects"],
  localPolicy: null,
};

function Screen() {
  const grant = useOwnComputersGrant();
  return (
    <>
      <NewBotsComputers grant={grant} />
      <output>{JSON.stringify(firstBotInput(grant.kept))}</output>
    </>
  );
}

function shown(listed: readonly (typeof MAC)[] | undefined): string {
  const client = new QueryClient();
  if (listed) client.setQueryData(WORK_COMPUTERS_POLICY_KEY, listed);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Screen />
    </QueryClientProvider>,
  ).replaceAll("&quot;", '"');
}

describe("own computers of bots about to be made", () => {
  it("what is on screen is what the bot gets", () => {
    const html = shown([MAC]);
    expect(html).toContain("MacBook");
    expect(html).toContain("~/projects");
    expect(html).toContain('"allowed_computers":["*","computer:12"],"personal_mac_ids":["computer:12"]');
  });

  it("a list that isn't there gives none, and the bot service is told so", () => {
    const html = shown(undefined);
    expect(html).not.toContain("MacBook");
    expect(html).toContain('"allowed_computers":["*"],"personal_mac_ids":[]');
  });
});
