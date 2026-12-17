/**
 * Lazy-loaded Word (.docx) preview for PreviewPane.
 * Guards empty/non-ZIP files cleanly and keys conversion cache by content hash
 * (fixing stale preview when a `.docx` edit produces the same byte length).
 */
import { useQuery } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { useMemo } from "react";

import { fastContentHash } from "../../documentBuffer/draftJournal";
import { sanitizeDocumentHtml } from "../../lib/safeHtml";
import { MetadataPlaceholder } from "./PreviewBodyRenderers";
import type { PreviewFile } from "./PreviewPaneContext";
import { MemoizedScrollArea } from "./previewScrollArea";

function hasZipSignature(base64: string): boolean {
  if (base64.length < 4) return false;
  try {
    const prefix = atob(base64.slice(0, 8));
    return prefix.length >= 2 && prefix.charCodeAt(0) === 0x50 && prefix.charCodeAt(1) === 0x4b;
  } catch {
    return false;
  }
}

export function DocxPreviewBody({
  file,
  base64,
}: {
  readonly file: PreviewFile;
  readonly base64: string;
}) {
  const validZip = useMemo(() => hasZipSignature(base64), [base64]);
  const contentHash = useMemo(() => fastContentHash(base64), [base64]);

  const { data, isPending, error } = useQuery({
    queryKey: ["docxPreview", file.id, contentHash],
    enabled: validZip,
    queryFn: async () => {
      const mammoth = await import("mammoth/mammoth.browser");
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const result = await mammoth.convertToHtml({ arrayBuffer: bytes.buffer });
      return sanitizeDocumentHtml(result.value);
    },
    staleTime: Infinity,
  });

  if (!validZip) {
    return (
      <MetadataPlaceholder
        file={file}
        label={
          base64.length === 0
            ? "Empty Word document"
            : "This file doesn't look like a valid .docx archive"
        }
      />
    );
  }

  if (isPending) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <Loader2Icon className="mr-2 size-4 animate-spin" />
        Converting document…
      </div>
    );
  }
  if (error || !data) {
    return (
      <MetadataPlaceholder
        file={file}
        label={error instanceof Error ? error.message : "Couldn't read the .docx file"}
      />
    );
  }
  return (
    <MemoizedScrollArea fileId={file.id} className="h-full">
      <div
        className="preview-markdown px-5 py-4"
        // Sanitized via DOMPurify (`sanitizeDocumentHtml`).
        dangerouslySetInnerHTML={{ __html: data }}
      />
    </MemoizedScrollArea>
  );
}

export default DocxPreviewBody;
