import { EnvironmentId } from "@t3tools/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { canOpenInLocalEditor, MetadataPlaceholder } from "./PreviewBodyRenderers";
import { formatComputerFileError } from "./PreviewDocumentEditor";
import type { PreviewFile } from "./PreviewPaneContext";

const REMOTE_FILE: PreviewFile = {
  id: "file:remote-box:/home/unowork/CLAUDE.md",
  kind: "md",
  name: "CLAUDE.md",
  path: "/home/unowork/CLAUDE.md",
  content: "",
  environmentId: EnvironmentId.make("env-remote-box"),
};

describe("PreviewDocumentEditor offline & remote editor safety", () => {
  it("never allows local Open in editor for remote cloud paths", () => {
    expect(canOpenInLocalEditor(REMOTE_FILE, REMOTE_FILE.environmentId)).toBe(false);
  });

  it("formats offline/empty errors into a clear human message instead of cryptic No data", () => {
    expect(formatComputerFileError(new Error("No data"), true)).toBe(
      "Computer is offline or unreachable",
    );
    expect(formatComputerFileError(new Error("No data"), false)).toBe(
      "Computer is offline or unreachable",
    );
    expect(formatComputerFileError(new Error("WebSocket transport closed"), false)).toBe(
      "Computer is offline or unreachable",
    );
    expect(formatComputerFileError(new Error("ENOENT: no such file"), false)).toBe(
      "File not found",
    );
  });

  it("renders MetadataPlaceholder with Retry button and hides Open in editor for remote files", () => {
    const html = renderToStaticMarkup(
      <MetadataPlaceholder
        file={REMOTE_FILE}
        environmentId={REMOTE_FILE.environmentId}
        label="Computer is offline or unreachable"
        onRetry={() => undefined}
      />,
    );
    expect(html).toContain("Computer is offline or unreachable");
    expect(html).not.toContain("No data");
    expect(html).toContain('data-testid="preview-file-retry"');
    expect(html).toContain("Retry");
    expect(html).not.toContain("Open in editor");
  });
});
