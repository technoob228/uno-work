/**
 * "From this computer" in Import existing assistant: the assistants that live
 * on the computer the app is looking at, each with one-click Import. Import
 * reads its SOUL.md (role), USER.md, NOTES.md and ROUTING.md (memory) and
 * hands them to the bot service; the assistant on the computer stays as is.
 *
 * @module components/uno2/ImportFromComputer
 */
import type { AssistantEditableFileName, EnvironmentId } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useActiveMachine } from "../../hooks/useActiveMachine";
import { listAssistants, readAssistantFile } from "../../lib/managerApi";
import type { ImportHermesInput } from "../../uno2/types";
import { BotMonogram, QuietButton } from "./uno2Layout";

const MEMORY_FILES: readonly AssistantEditableFileName[] = ["USER.md", "NOTES.md", "ROUTING.md"];

/** The import payload from an assistant's files: SOUL.md is the role; the rest is memory. */
export function importInputFromFiles(
  name: string,
  files: Readonly<Partial<Record<AssistantEditableFileName, string>>>,
): ImportHermesInput | null {
  const soul = files["SOUL.md"]?.trim() || files["AGENTS.md"]?.trim() || "";
  if (!soul) return null;
  const memory = MEMORY_FILES.flatMap((file) => {
    const text = files[file]?.trim();
    return text ? [`## ${file}\n\n${text}`] : [];
  }).join("\n\n");
  return { name, soul_md: soul, ...(memory ? { memory_md: memory } : {}) };
}

async function readOptional(
  environmentId: EnvironmentId,
  projectId: string,
  name: AssistantEditableFileName,
): Promise<string> {
  try {
    return (await readAssistantFile({ environmentId, projectId, name })).content;
  } catch {
    return "";
  }
}

export function ImportFromComputer(props: {
  readonly busy: boolean;
  readonly onImport: (input: ImportHermesInput) => Promise<void>;
}) {
  const { environmentId } = useActiveMachine();
  const [reading, setReading] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const assistantsQuery = useQuery({
    queryKey: ["uno2", "import-assistants", environmentId],
    queryFn: async () => (await listAssistants({ environmentId: environmentId! })).assistants,
    enabled: environmentId !== null,
    retry: false,
    staleTime: 30_000,
  });

  const importOne = async (projectId: string, title: string) => {
    if (!environmentId) return;
    setReading(projectId);
    setProblem(null);
    try {
      const names: readonly AssistantEditableFileName[] = ["SOUL.md", "AGENTS.md", ...MEMORY_FILES];
      const contents = await Promise.all(
        names.map((name) => readOptional(environmentId, projectId, name)),
      );
      const files = Object.fromEntries(names.map((name, index) => [name, contents[index] ?? ""]));
      const input = importInputFromFiles(title, files);
      if (!input) {
        setProblem(`${title} has no SOUL.md or AGENTS.md to bring over.`);
        return;
      }
      await props.onImport(input);
    } finally {
      setReading(null);
    }
  };

  if (environmentId === null) {
    return (
      <p className="px-6 pb-5 text-[13px] text-muted-foreground">
        No computer connected. Paste the files instead.
      </p>
    );
  }
  if (assistantsQuery.isLoading) {
    return <p className="px-6 pb-5 text-[13px] text-muted-foreground">Looking for assistants…</p>;
  }
  const assistants = assistantsQuery.data ?? [];
  if (assistantsQuery.isError || assistants.length === 0) {
    return (
      <p className="px-6 pb-5 text-[13px] text-muted-foreground">
        No assistants found on your computer. Paste the files instead.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2 px-6 pb-5" data-testid="import-from-computer">
      <div className="max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border bg-card">
        {assistants.map((assistant) => (
          <div key={assistant.projectId} className="flex items-center gap-3 px-4 py-3">
            <BotMonogram name={assistant.title} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm text-foreground">{assistant.title}</p>
              <p className="truncate text-xs text-muted-foreground">{assistant.workspaceRoot}</p>
            </div>
            <QuietButton
              disabled={props.busy || reading !== null}
              onClick={() => void importOne(assistant.projectId, assistant.title)}
              data-testid={`import-assistant-${assistant.projectId}`}
            >
              {reading === assistant.projectId ? "Reading…" : "Import"}
            </QuietButton>
          </div>
        ))}
      </div>
      {problem ? <p className="text-xs text-muted-foreground">{problem}</p> : null}
    </div>
  );
}
