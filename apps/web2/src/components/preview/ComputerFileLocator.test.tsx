import type { EnvironmentId } from "@t3tools/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToReadableStream } from "react-dom/server.edge";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FileComputer } from "../../navigation/fileComputer.logic";
import { cloudQueryKeys } from "../files2/useCloudProjects";
import type { PreviewFile } from "./PreviewPaneContext";

const world = vi.hoisted(() => ({ computers: [] as unknown[] }));
vi.mock("../../navigation/useFileComputers", () => ({
  useFileComputers: () => world.computers,
  findComputerWithFile: async () => null,
}));
vi.mock("../../environments/primary", () => ({ usePrimaryEnvironmentId: () => "here" }));
vi.mock("../../environments/runtime", () => ({ reconnectSavedEnvironment: async () => {} }));
vi.mock("../files2/CloudFileViewer", () => ({
  CloudFileViewer: (props: { cloudRef: string; path: string }) => (
    <p>
      cloud copy {props.cloudRef} {props.path}
    </p>
  ),
}));
vi.mock("./PreviewBodyRenderers", () => ({
  MetadataPlaceholder: (props: { label: string }) => <p>{props.label}</p>,
}));

import { ComputerFileLocator } from "./ComputerFileLocator";

const workshop = (over: Partial<FileComputer> = {}): FileComputer => ({
  environmentId: "workshop",
  label: "uno-work",
  status: "offline",
  reachable: false,
  connecting: false,
  os: "linux",
  background: false,
  roots: [],
  boxId: null,
  savedConnection: true,
  ...over,
});
const PATH = "/home/unowork/projects/aurora-shop/docs/delivery-plan.md";

async function open(input: { computers: FileComputer[]; inCloud: string[] }): Promise<string> {
  world.computers = input.computers;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(cloudQueryKeys.list(), [
    { ref: "aurora-shop", name: "aurora-shop", head: { version: "v2" }, hands: [] },
  ] as never);
  client.setQueryData(cloudQueryKeys.tree("aurora-shop", "/docs", "v2"), {
    version: "v2",
    path: "docs",
    entries: input.inCloud.map((name) => ({ name, kind: "file", size: 10, id: name })),
  } as never);
  const stream = await renderToReadableStream(
    <QueryClientProvider client={client}>
      <ComputerFileLocator
        file={{ id: "tab", name: "delivery-plan.md", path: PATH, kind: "markdown" } as unknown as PreviewFile}
        environmentId={"workshop" as EnvironmentId}
        render={(environmentId) => <p>read from {environmentId}</p>}
      />
    </QueryClientProvider>,
  );
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("<!-- -->", "");
}

describe("a file of a computer in the panel (Misha 22.12: why isn't this file visible?)", () => {
  beforeEach(() => {
    world.computers = [];
  });

  it("opens the cloud's copy while the computer isn't connected", async () => {
    const html = await open({ computers: [workshop()], inCloud: ["delivery-plan.md"] });
    expect(html).toContain("cloud copy aurora-shop /docs/delivery-plan.md");
    expect(html).not.toMatch(/isn(?:'|&#x27;)t connected/);
  });

  it("no copy in the cloud: says when it opens, not that something is disconnected", async () => {
    const html = await open({ computers: [workshop()], inCloud: ["other.md"] });
    expect(html).toContain("No copy in the cloud yet. It opens here when uno-work is back on.");
  });

  it("the computer is connected: the file is read from it as before", async () => {
    const html = await open({
      computers: [workshop({ reachable: true })],
      inCloud: ["delivery-plan.md"],
    });
    expect(html).toContain("read from workshop");
  });
});
