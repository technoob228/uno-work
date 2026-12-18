import { EnvironmentId } from "@t3tools/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  canOpenInLocalEditor,
  isMismatchedLinuxPathOnDesktop,
  MetadataPlaceholder,
} from "./PreviewBodyRenderers";
import {
  CLOUD_COMPUTER_DISCONNECTED_LABEL,
  formatComputerFileError,
} from "./PreviewDocumentEditor";
import type { PreviewFile } from "./PreviewPaneContext";

const REMOTE_FILE: PreviewFile = {
  id: "file:remote-box:/home/unowork/CLAUDE.md",
  kind: "md",
  name: "CLAUDE.md",
  path: "/home/unowork/CLAUDE.md",
  content: "",
  environmentId: EnvironmentId.make("env-remote-box"),
};

const MISMATCHED_CLOUD_PIN_FILE: PreviewFile = {
  id: "file:local-mac:/home/unowork/projects/uno-engine/CLAUDE.md",
  kind: "md",
  name: "CLAUDE.md",
  path: "/home/unowork/projects/uno-engine/CLAUDE.md",
  content: "",
  environmentId: EnvironmentId.make("env-local-mac"),
};

const LOCAL_MISSING_FILE: PreviewFile = {
  id: "file:local-mac:/Users/mikhail/missing.md",
  kind: "md",
  name: "missing.md",
  path: "/Users/mikhail/missing.md",
  content: "",
  environmentId: EnvironmentId.make("env-local-mac"),
};

describe("PreviewDocumentEditor offline & remote editor safety", () => {
  it("never allows local Open in editor for remote cloud paths or mismatched Linux paths on macOS/Windows", () => {
    expect(canOpenInLocalEditor(REMOTE_FILE, REMOTE_FILE.environmentId)).toBe(false);
    expect(
      canOpenInLocalEditor(MISMATCHED_CLOUD_PIN_FILE, MISMATCHED_CLOUD_PIN_FILE.environmentId, {
        platform: "MacIntel",
      }),
    ).toBe(false);
    expect(
      canOpenInLocalEditor(MISMATCHED_CLOUD_PIN_FILE, MISMATCHED_CLOUD_PIN_FILE.environmentId, {
        platform: "Win32",
      }),
    ).toBe(false);
    expect(isMismatchedLinuxPathOnDesktop("/home/unowork/CLAUDE.md", "MacIntel")).toBe(true);
    expect(isMismatchedLinuxPathOnDesktop("/home/alice/notes.md", "Win32")).toBe(true);
    expect(isMismatchedLinuxPathOnDesktop("/home/unowork/CLAUDE.md", "Linux x86_64")).toBe(false);
    expect(isMismatchedLinuxPathOnDesktop("/Users/mikhail/notes.md", "MacIntel")).toBe(false);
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

  it("shows the friendly cloud-computer message when /home/unowork/... gets ENOENT on macOS/Windows primary environment", () => {
    expect(
      formatComputerFileError(
        new Error(
          "Unable to stat '/home/unowork/projects/uno-engine/CLAUDE.md': ENOENT: no such file or directory",
        ),
        false,
        {
          path: "/home/unowork/projects/uno-engine/CLAUDE.md",
          isPrimaryEnvironment: true,
          platform: "MacIntel",
        },
      ),
    ).toBe(CLOUD_COMPUTER_DISCONNECTED_LABEL);

    expect(
      formatComputerFileError(new Error("ENOENT: no such file"), false, {
        path: "/home/unowork/projects/uno-engine/CLAUDE.md",
        isPrimaryEnvironment: true,
        platform: "Win32",
      }),
    ).toBe(CLOUD_COMPUTER_DISCONNECTED_LABEL);

    // On Linux primary environment, a missing /home/unowork file is simply "File not found".
    expect(
      formatComputerFileError(new Error("ENOENT: no such file"), false, {
        path: "/home/unowork/projects/uno-engine/CLAUDE.md",
        isPrimaryEnvironment: true,
        platform: "Linux x86_64",
      }),
    ).toBe("File not found");

    // A regular macOS path with ENOENT stays "File not found".
    expect(
      formatComputerFileError(new Error("ENOENT: no such file"), false, {
        path: "/Users/mikhail/missing.md",
        isPrimaryEnvironment: true,
        platform: "MacIntel",
      }),
    ).toBe("File not found");
  });

  it("renders MetadataPlaceholder with Retry button and hides Open in editor for remote, ENOENT, and mismatched cloud files", () => {
    const remoteHtml = renderToStaticMarkup(
      <MetadataPlaceholder
        file={REMOTE_FILE}
        environmentId={REMOTE_FILE.environmentId}
        label="Computer is offline or unreachable"
        onRetry={() => undefined}
      />,
    );
    expect(remoteHtml).toContain("Computer is offline or unreachable");
    expect(remoteHtml).not.toContain("No data");
    expect(remoteHtml).toContain('data-testid="preview-file-retry"');
    expect(remoteHtml).toContain("Retry");
    expect(remoteHtml).not.toContain("Open in editor");

    const missingHtml = renderToStaticMarkup(
      <MetadataPlaceholder
        file={LOCAL_MISSING_FILE}
        environmentId={LOCAL_MISSING_FILE.environmentId}
        label="File not found"
        onRetry={() => undefined}
      />,
    );
    expect(missingHtml).toContain("File not found");
    expect(missingHtml).toContain('data-testid="preview-file-retry"');
    expect(missingHtml).not.toContain("Open in editor");

    const cloudPinHtml = renderToStaticMarkup(
      <MetadataPlaceholder
        file={MISMATCHED_CLOUD_PIN_FILE}
        environmentId={MISMATCHED_CLOUD_PIN_FILE.environmentId}
        label={CLOUD_COMPUTER_DISCONNECTED_LABEL}
        onRetry={() => undefined}
      />,
    );
    expect(cloudPinHtml.replaceAll("&#x27;", "'")).toContain(CLOUD_COMPUTER_DISCONNECTED_LABEL);
    expect(cloudPinHtml).toContain('data-testid="preview-file-retry"');
    expect(cloudPinHtml).not.toContain("Open in editor");
  });
});
