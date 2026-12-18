/**
 * Picks the CodeMirror language for a file. The list comes from
 * `@codemirror/language-data`: each language's parser is its own lazy chunk,
 * loaded only when a file of that language opens.
 *
 * Part of the editor's lazy chunk — never import from always-loaded code.
 *
 * @module components/codeEditor/codeEditorLanguages
 */
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";

/** Files whose name says what they are, not their extension. */
const BY_FILE_NAME: Readonly<Record<string, string>> = {
  dockerfile: "Dockerfile",
  containerfile: "Dockerfile",
  gemfile: "Ruby",
  rakefile: "Ruby",
  vagrantfile: "Ruby",
  brewfile: "Ruby",
  podfile: "Ruby",
  "cmakelists.txt": "CMake",
  ".bashrc": "Shell",
  ".zshrc": "Shell",
  ".profile": "Shell",
  ".bash_profile": "Shell",
  ".zprofile": "Shell",
  ".npmrc": "Properties files",
  ".editorconfig": "Properties files",
  ".gitconfig": "Properties files",
  ".gitignore": "Properties files",
  ".dockerignore": "Properties files",
  ".gitattributes": "Properties files",
};

/** Extensions language-data does not list (or lists under another name). */
const BY_EXTENSION: Readonly<Record<string, string>> = {
  zsh: "Shell",
  fish: "Shell",
  command: "Shell",
  env: "Properties files",
  cfg: "Properties files",
  conf: "Properties files",
  jsonc: "JSON",
  json5: "JSON",
  jsonl: "JSON",
  ndjson: "JSON",
  webmanifest: "JSON",
  mdx: "Markdown",
  plist: "XML",
  csproj: "XML",
  h: "C",
};

function byName(name: string): LanguageDescription | null {
  return LanguageDescription.matchLanguageName(languages, name, false);
}

/**
 * The language for `fileName`, or for `hint` (a bot doc's language, `"json"`)
 * when the name says nothing. Null: plain text.
 */
export function resolveCodeLanguage(
  fileName: string,
  hint?: string | null | undefined,
): LanguageDescription | null {
  const base = (fileName.split(/[\\/]/).pop() ?? "").trim();
  const lower = base.toLowerCase();
  const named = BY_FILE_NAME[lower];
  if (named) return byName(named);
  if (lower.startsWith(".env")) return byName("Properties files");
  if (lower.startsWith("dockerfile.") || lower.endsWith(".dockerfile")) return byName("Dockerfile");
  const dot = lower.lastIndexOf(".");
  const ext = dot > 0 ? lower.slice(dot + 1) : "";
  const mapped = ext ? BY_EXTENSION[ext] : undefined;
  if (mapped) return byName(mapped);
  const byFile =
    LanguageDescription.matchFilename(languages, base) ??
    (ext ? LanguageDescription.matchFilename(languages, `file.${ext}`) : null);
  if (byFile) return byFile;
  const wanted = hint?.trim();
  if (wanted && wanted !== "text" && wanted !== "plaintext") {
    return LanguageDescription.matchLanguageName(languages, wanted, true);
  }
  return null;
}
