import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToReadableStream } from "react-dom/server.edge";
import { describe, expect, it, vi } from "vitest";

import { cloudQueryKeys } from "./useCloudProjects";

vi.mock("../preview/PreviewBodyRenderers", () => ({
  wrapHtmlForPreview: (content: string) => content,
}));
vi.mock("./CloudTextEditor", () => ({
  CloudTextEditor: (props: { content: string }) => <p>editor {props.content}</p>,
}));

import { CloudFileViewer } from "./CloudFileViewer";

async function open(path: string, content: string): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(cloudQueryKeys.file("aurora-shop", path, null), {
    id: "file",
    version: "v2",
    size: content.length,
    content,
    url: null,
  } as never);
  const stream = await renderToReadableStream(
    <QueryClientProvider client={client}>
      <CloudFileViewer cloudRef="aurora-shop" path={path} version={null} />
    </QueryClientProvider>,
  );
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("<!-- -->", "");
}

describe("a project's file from the cloud", () => {
  it("a web page opens as the page, with no scripts, and its code is one button away", async () => {
    const html = await open("/site/pricing.html", "<h1>Prices</h1>");
    expect(html).toMatch(/<iframe[^>]*title="pricing\.html"[^>]*sandbox=""/);
    expect(html).toContain('aria-label="Show source"');
    expect(html).not.toContain("<pre");
  });

  it("a text opens in the editor, there is no page to switch to", async () => {
    const html = await open("/docs/plan.md", "# Plan");
    expect(html).toContain("editor # Plan");
    expect(html).not.toContain("Show source");
  });
});
