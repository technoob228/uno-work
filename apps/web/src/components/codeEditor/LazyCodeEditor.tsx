/**
 * The always-loaded doorway to the code editor: CodeMirror arrives as its own
 * chunk the first time a code file opens, and until then the file's text
 * shows in the same font and spacing, so nothing jumps when the editor lands.
 *
 * @module components/codeEditor/LazyCodeEditor
 */
import { Suspense, lazy } from "react";

import type { CodeEditorProps } from "./CodeEditor";

const CodeEditor = lazy(() => import("./CodeEditor"));

/** The first screen of the file is enough while the editor loads. */
const FALLBACK_CHARS = 12_000;

function CodeEditorLoading({ text }: { readonly text: string }) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-testid="code-editor-loading">
      <pre
        aria-busy="true"
        className="min-h-0 flex-1 overflow-hidden whitespace-pre py-3 ps-14 pe-4 font-mono text-xs leading-5 text-foreground"
      >
        {text.slice(0, FALLBACK_CHARS)}
      </pre>
      <div className="h-7 shrink-0 border-t border-border bg-card" />
    </div>
  );
}

export function LazyCodeEditor(props: CodeEditorProps) {
  return (
    <Suspense fallback={<CodeEditorLoading text={props.initialValue} />}>
      <CodeEditor {...props} />
    </Suspense>
  );
}
