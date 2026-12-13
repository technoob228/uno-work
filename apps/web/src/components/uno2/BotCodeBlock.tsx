/**
 * A fenced code block in a bot message: highlighted by Shiki when it names a
 * language, a Mermaid diagram (Diagram ↔ Code, full screen) for ```mermaid,
 * plain monospace otherwise. Until the highlighter is ready — and on the
 * server, in tests, or if Shiki fails — the plain code shows, never nothing.
 *
 * @module components/uno2/BotCodeBlock
 */
import { CheckIcon, CopyIcon } from "lucide-react";
import { Component, Suspense, use, useMemo, useState, type ReactNode } from "react";

import { useTheme } from "../../hooks/useTheme";
import { getCodeHighlighterPromise } from "../../lib/codeHighlighter";
import { resolveDiffThemeName, type DiffThemeName } from "../../lib/diffRendering";
import { MarkdownMermaidCodeBlock } from "../chat/MarkdownMermaidCodeBlock";

/** Shiki threw (an unknown grammar, a broken chunk): the plain code stays. */
class HighlightBoundary extends Component<
  { readonly fallback: ReactNode; readonly children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  js: "javascript",
  ts: "typescript",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  py: "python",
  yml: "yaml",
  md: "markdown",
};

/** The Shiki grammar for a fence tag: `ts` → `typescript`. */
export function shikiLanguageForFence(lang: string): string {
  const key = lang.trim().toLowerCase();
  return LANGUAGE_ALIASES[key] ?? key;
}

function PlainCode(props: { readonly code: string }) {
  return (
    <pre className="overflow-x-auto px-4 pb-3.5 font-mono text-[12.5px] leading-relaxed text-foreground">
      <code>{props.code}</code>
    </pre>
  );
}

function HighlightedCode(props: {
  readonly code: string;
  readonly language: string;
  readonly themeName: DiffThemeName;
}) {
  const highlighter = use(getCodeHighlighterPromise(props.language));
  const html = useMemo(() => {
    try {
      return highlighter.codeToHtml(props.code, { lang: props.language, theme: props.themeName });
    } catch {
      return highlighter.codeToHtml(props.code, { lang: "text", theme: props.themeName });
    }
  }, [highlighter, props.code, props.language, props.themeName]);
  return (
    <div
      className="overflow-x-auto px-4 pb-3.5 font-mono text-[12.5px] leading-relaxed [&_.shiki]:!bg-transparent [&_pre]:!bg-transparent"
      data-testid="bot-code-highlighted"
      // Shiki's own escaped output for the code: no markup from the message.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function CopyButton(props: { readonly text: string; readonly label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(props.text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_400);
    });
  };
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={props.label ?? "Copy code"}
      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-medium opacity-70 transition hover:bg-background hover:text-foreground hover:opacity-100 [&_svg]:size-3"
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export function BotCodeBlock(props: { readonly code: string; readonly lang: string }) {
  const { resolvedTheme } = useTheme();
  const themeName = resolveDiffThemeName(resolvedTheme);
  const language = shikiLanguageForFence(props.lang);
  const plain = <PlainCode code={props.code} />;

  if (language === "mermaid") {
    return (
      <div
        className="relative overflow-hidden rounded-xl border border-border bg-muted/40"
        data-testid="bot-code-mermaid"
      >
        <div className="flex h-8 items-center justify-between px-3 text-[11px] text-muted-foreground">
          <span>Diagram</span>
          <CopyButton text={props.code} />
        </div>
        <div className="px-3 pb-3">
          <MarkdownMermaidCodeBlock
            code={props.code}
            isStreaming={false}
            className="absolute right-2 top-10 z-10 inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-border bg-background/80 text-muted-foreground transition-colors hover:text-foreground"
          >
            {plain}
          </MarkdownMermaidCodeBlock>
        </div>
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded-xl border border-border bg-muted/40">
      <div className="flex h-8 items-center justify-between px-3 text-[11px] text-muted-foreground">
        <span className="font-mono">{props.lang || "text"}</span>
        <CopyButton text={props.code} />
      </div>
      {language && language !== "text" ? (
        <HighlightBoundary fallback={plain}>
          <Suspense fallback={plain}>
            <HighlightedCode code={props.code} language={language} themeName={themeName} />
          </Suspense>
        </HighlightBoundary>
      ) : (
        plain
      )}
    </div>
  );
}
