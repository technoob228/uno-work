/**
 * The whole of what an agent asks to allow. An activity's `detail` is a line for
 * lists and is cut short; a person who allows a command away from its chat (in
 * the chat of the bot that leads it) has to see all of it.
 */
const MAX_CHARS = 4_000;
/** A `detail` up to this long is never cut. */
const LINE_MAX_CHARS = 180;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const words = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** Cut words end with three dots, like every line the ingestion cuts. */
const clip = (text: string) =>
  text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 3)}...` : text;

interface AgentRequest {
  readonly requestKind: string | undefined;
  readonly detail?: string | undefined;
  readonly args?: unknown;
}

/** The field beside a `detail` that says less, or is long enough to be cut. */
export function wholeDetailBeside(request: AgentRequest): { readonly wholeDetail?: string } {
  const wholeDetail = wholeRequestDetail(request);
  const isLine = wholeDetail === request.detail && (wholeDetail?.length ?? 0) <= LINE_MAX_CHARS;
  return wholeDetail === undefined || isLine ? {} : { wholeDetail };
}

export function wholeRequestDetail(request: AgentRequest): string | undefined {
  const args = asRecord(request.args);
  const input = asRecord(args?.["input"]) ?? args;
  const tool = words(args?.["toolName"]);
  const detail = words(request.detail);
  const said = tool && detail.startsWith(`${tool}: `) ? detail.slice(tool.length + 2) : detail;

  if (request.requestKind === "file-change" || request.requestKind === "file-read") {
    return words(input?.["file_path"]) || (detail ? clip(detail) : undefined);
  }
  const command = words(input?.["command"]) || words(input?.["cmd"]);
  if (!command) return detail ? clip(detail) : undefined;
  if (said.includes(command)) return clip(said);
  // Its summary is the beginning of the command; any other words are about it, and stay above it.
  return clip(!said || command.startsWith(said) ? command : `${said}\n${command}`);
}
