/**
 * Translates ACP form-mode elicitation schemas (`elicitation/create` /
 * `session/elicitation`) into Uno Work's {@link UserInputQuestion} cards and
 * maps the person's answers (option labels, raw `const` values, typed custom
 * answers, and attached-file notes) back into typed ACP elicitation content.
 *
 * Ported from upstream T3 Code's `elicitationForm.ts` and adapted to Uno Work's
 * label-based `UserInputQuestion` contract.
 *
 * @module AcpElicitationForm
 */
import type { ProviderUserInputAnswers, UserInputQuestion } from "@t3tools/contracts";
import type * as EffectAcpSchema from "effect-acp/schema";

const QUESTION_TEXT_LIMIT = 8_000;
const OPTION_LABEL_LIMIT = 1_024;
const ATTACHED_FILES_SEPARATOR = "\n\nAttached files:\n";

export type ElicitationActionResponse = EffectAcpSchema.ElicitationResponse["action"];

/** A form as the person answers it, and the ACP elicitation action their answers make. */
export interface ElicitationQuestionForm {
  readonly questions: ReadonlyArray<UserInputQuestion>;
  readonly respond: (answers: ProviderUserInputAnswers) => ElicitationActionResponse;
}

export interface ParsedElicitationOption {
  readonly label: string;
  readonly description: string;
  readonly value: string;
}

export interface ParsedElicitationForm {
  readonly questions: ReadonlyArray<UserInputQuestion>;
  /** Option catalog (including `const` values) per question id for choice/multi-choice fields. */
  readonly optionsById: ReadonlyMap<string, ReadonlyArray<ParsedElicitationOption>>;
  /**
   * Types answers as the schema declares them. Unknown keys and options are
   * dropped, as is an answer that does not fit its field. Returns `undefined`
   * when a required field is left without a valid answer.
   */
  readonly content: (
    answers: ProviderUserInputAnswers,
  ) => Record<string, EffectAcpSchema.ElicitationContentValue> | undefined;
}

type Field =
  | { readonly kind: "text"; readonly allowsEmpty: boolean }
  | { readonly kind: "number"; readonly integer: boolean }
  | { readonly kind: "boolean" }
  | {
      readonly kind: "choice";
      readonly options: ReadonlyArray<ParsedElicitationOption>;
    }
  | {
      readonly kind: "multiChoice";
      readonly options: ReadonlyArray<ParsedElicitationOption>;
      readonly minItems: number;
      readonly maxItems: number;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimmedText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function boundText(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, limit - 3).replace(/[\uD800-\uDBFF]$/u, "")}...`;
}

function hasDistinctLabels(options: ReadonlyArray<ParsedElicitationOption>): boolean {
  return new Set(options.map((option) => option.label)).size === options.length;
}

function quotedLabel(option: ParsedElicitationOption): ParsedElicitationOption {
  const label = boundText(JSON.stringify(option.value), OPTION_LABEL_LIMIT);
  const description = option.description === option.label ? label : option.description;
  return { ...option, label, description };
}

/** Colliding labels show their quoted values; fall back to positional numbering if still colliding. */
function distinctLabels(options: ParsedElicitationOption[]): ParsedElicitationOption[] {
  if (hasDistinctLabels(options)) return options;
  const counts = new Map<string, number>();
  for (const { label } of options) counts.set(label, (counts.get(label) ?? 0) + 1);
  const relabeled = options.map((option) =>
    counts.get(option.label) === 1 ? option : quotedLabel(option),
  );
  if (hasDistinctLabels(relabeled)) return relabeled;
  const allQuoted = options.map(quotedLabel);
  if (hasDistinctLabels(allQuoted)) return allQuoted;
  return options.map((option, index) => {
    const suffix = ` (${index + 1})`;
    const label = `${boundText(option.label, OPTION_LABEL_LIMIT - suffix.length)}${suffix}`;
    const description = option.description === option.label ? label : option.description;
    return { ...option, label, description };
  });
}

function choiceOptions(
  entries: unknown,
  toOption: (entry: unknown) => ParsedElicitationOption | undefined,
): ParsedElicitationOption[] | undefined {
  if (!Array.isArray(entries) || entries.length === 0) return undefined;
  const options = entries.map(toOption);
  return options.every((option) => option !== undefined) ? distinctLabels(options) : undefined;
}

function enumOptions(entries: unknown): ParsedElicitationOption[] | undefined {
  if (
    !Array.isArray(entries) ||
    entries.length === 0 ||
    !entries.every((value): value is string => typeof value === "string")
  ) {
    return undefined;
  }
  const raw = entries.map((value) => {
    const plain = trimmedText(value);
    const label = boundText(plain ?? JSON.stringify(value), OPTION_LABEL_LIMIT);
    return { label, description: label, value };
  });
  return distinctLabels(raw);
}

/** Titled entries (`oneOf` on strings, `anyOf` on array items) carry a title for their `const`. */
function titledOption(entry: unknown): ParsedElicitationOption | undefined {
  if (!isRecord(entry) || typeof entry.const !== "string") return undefined;
  const rawLabel =
    trimmedText(entry.title) ?? trimmedText(entry.const) ?? JSON.stringify(entry.const);
  const label = boundText(rawLabel, OPTION_LABEL_LIMIT);
  const rawDescription = trimmedText(entry.description);
  const description = rawDescription ? boundText(rawDescription, OPTION_LABEL_LIMIT) : label;
  return { label, description, value: entry.const };
}

/** Resolves either a raw `const` value or the displayed `label` to its `const` value. */
export function resolveChoiceOptionValue(
  options: ReadonlyArray<ParsedElicitationOption>,
  answer: string,
): string | undefined {
  const byValue = options.find((option) => option.value === answer);
  if (byValue !== undefined) return byValue.value;
  const trimmed = answer.trim();
  const byLabel = options.filter((option) => option.label === trimmed);
  return byLabel.length === 1 ? byLabel[0]?.value : undefined;
}

/**
 * Splits a string answer produced by Uno Work's `withAttachedFiles` helper
 * (`"<answer>\n\nAttached files:\n- /path"`) into its primary answer and the
 * trailing attached-files note.
 */
export function splitAttachedFilesNote(
  answer: string,
): { readonly primary: string; readonly attachedNote: string } | undefined {
  const index = answer.indexOf(ATTACHED_FILES_SEPARATOR);
  if (index === -1) return undefined;
  const primary = answer.slice(0, index);
  const attachedNote = answer.slice(index + 2);
  return primary.trim().length > 0 && attachedNote.trim().length > 0
    ? { primary, attachedNote }
    : undefined;
}

function parseField(
  property: Readonly<Record<string, unknown>>,
): { readonly field: Field; readonly options: ParsedElicitationOption[] } | undefined {
  switch (property.type) {
    case "string": {
      if ((property.enum ?? property.oneOf ?? undefined) === undefined) {
        const allowsEmpty = !(typeof property.minLength === "number" && property.minLength > 0);
        return { field: { kind: "text", allowsEmpty }, options: [] };
      }
      const options = Array.isArray(property.oneOf)
        ? choiceOptions(property.oneOf, titledOption)
        : enumOptions(property.enum);
      return options === undefined ? undefined : { field: { kind: "choice", options }, options };
    }
    case "array": {
      const items = isRecord(property.items) ? property.items : undefined;
      const options =
        items?.type === "string"
          ? enumOptions(items.enum)
          : items !== undefined && items.type === undefined
            ? choiceOptions(items.anyOf, titledOption)
            : undefined;
      if (options === undefined) return undefined;
      const minItems = typeof property.minItems === "number" ? property.minItems : 0;
      const maxItems = typeof property.maxItems === "number" ? property.maxItems : Infinity;
      if (maxItems === 0 || minItems > maxItems || minItems > options.length) return undefined;
      return { field: { kind: "multiChoice", options, minItems, maxItems }, options };
    }
    case "boolean":
      return {
        field: { kind: "boolean" },
        options: [
          { label: "Yes", description: "Yes", value: "true" },
          { label: "No", description: "No", value: "false" },
        ],
      };
    case "number":
    case "integer":
      return { field: { kind: "number", integer: property.type === "integer" }, options: [] };
    default:
      return undefined;
  }
}

function typedAnswer(
  field: Field,
  answer: unknown,
): EffectAcpSchema.ElicitationContentValue | undefined {
  switch (field.kind) {
    case "text":
      return typeof answer === "string" && (answer !== "" || field.allowsEmpty)
        ? answer
        : undefined;
    case "boolean": {
      if (typeof answer === "boolean") return answer;
      if (typeof answer !== "string") return undefined;
      const normalized = answer.trim().toLowerCase();
      if (normalized === "true" || normalized === "yes") return true;
      if (normalized === "false" || normalized === "no") return false;
      return undefined;
    }
    case "number": {
      const parsed =
        typeof answer === "number"
          ? answer
          : typeof answer === "string" && answer.trim().length > 0
            ? Number(answer.trim())
            : Number.NaN;
      if (!Number.isFinite(parsed)) return undefined;
      return field.integer && !Number.isInteger(parsed) ? undefined : parsed;
    }
    case "choice":
      return typeof answer === "string"
        ? resolveChoiceOptionValue(field.options, answer)
        : undefined;
    case "multiChoice": {
      if (!Array.isArray(answer)) return undefined;
      const selected: string[] = [];
      const seen = new Set<string>();
      for (const entry of answer) {
        if (typeof entry !== "string") continue;
        const resolved = resolveChoiceOptionValue(field.options, entry);
        if (resolved !== undefined && !seen.has(resolved)) {
          seen.add(resolved);
          selected.push(resolved);
        }
      }
      if (selected.length === 0 && answer.length > 0) return undefined;
      return selected.length >= field.minItems && selected.length <= field.maxItems
        ? selected
        : undefined;
    }
  }
}

function requiredIds(schema: Readonly<Record<string, unknown>> | undefined): ReadonlySet<string> {
  return new Set(
    Array.isArray(schema?.required)
      ? schema.required.filter((key): key is string => typeof key === "string")
      : [],
  );
}

/**
 * Parses a standard ACP form elicitation JSON Schema into Uno Work questions
 * and a response builder. Returns `undefined` when any property cannot be
 * represented cleanly (the adapter declines unaskable forms).
 */
export function parseElicitationForm(
  requestedSchema: unknown,
  message: string,
  { allowOther = false }: { readonly allowOther?: boolean } = {},
): ParsedElicitationForm | undefined {
  const schema = isRecord(requestedSchema) ? requestedSchema : undefined;
  const rawProperties = isRecord(schema?.properties) ? schema.properties : undefined;
  if (!rawProperties) return undefined;
  const required = requiredIds(schema);
  const fields = new Map<string, Field>();
  const optionsById = new Map<string, ReadonlyArray<ParsedElicitationOption>>();
  const parsedFields: Array<{
    readonly id: string;
    readonly property: Readonly<Record<string, unknown>>;
    readonly options: ParsedElicitationOption[];
  }> = [];

  for (const [id, value] of Object.entries(rawProperties)) {
    const property = isRecord(value) ? value : undefined;
    const parsed = property === undefined ? undefined : parseField(property);
    if (property === undefined || parsed === undefined || trimmedText(id) !== id) return undefined;
    fields.set(id, parsed.field);
    if (parsed.options.length > 0) {
      optionsById.set(id, parsed.options);
    }
    parsedFields.push({ id, property, options: parsed.options });
  }
  if (parsedFields.length === 0) return undefined;

  // An optional `<id>__other` or `<id>_other` text field is the free-text answer
  // to an optional single-choice `<id>`: ask them as one question and route
  // custom text (and any attached-file note) to the companion field.
  const companions = new Map<string, string>();
  for (const [id, field] of fields) {
    if (field.kind !== "choice" || required.has(id)) continue;
    const companionId = [`${id}__other`, `${id}_other`].find(
      (candidate) => fields.get(candidate)?.kind === "text" && !required.has(candidate),
    );
    if (companionId !== undefined) {
      companions.set(id, companionId);
    }
  }
  const folded = new Set(companions.values());

  const fallbackMessage = boundText(trimmedText(message) ?? "Please answer.", QUESTION_TEXT_LIMIT);
  const questions: UserInputQuestion[] = [];
  for (const { id, property, options } of parsedFields) {
    if (folded.has(id)) continue;
    const field = fields.get(id);
    const kind = field?.kind;
    questions.push({
      id,
      header: boundText(trimmedText(property.title) ?? `Question ${questions.length + 1}`, 256),
      question: boundText(
        trimmedText(property.description) ?? fallbackMessage,
        QUESTION_TEXT_LIMIT,
      ),
      options: options.map(({ label, description }) => ({ label, description })),
      multiSelect: kind === "multiChoice",
    });
  }

  return {
    questions,
    optionsById,
    content: (answers) => {
      const entries: Array<[string, EffectAcpSchema.ElicitationContentValue]> = [];
      for (const [id, field] of fields) {
        if (folded.has(id)) continue;
        const answer = Object.hasOwn(answers, id) ? answers[id] : undefined;
        const companionId = companions.get(id);
        const companion = companionId === undefined ? undefined : fields.get(companionId);

        // Single-choice option selected + attached files appended by `withAttachedFiles`:
        // preserve both the structured choice (`id`) and the file paths (`companionId`).
        if (
          field.kind === "choice" &&
          companionId !== undefined &&
          companion !== undefined &&
          typeof answer === "string"
        ) {
          const split = splitAttachedFilesNote(answer);
          if (split !== undefined) {
            const choiceValue = resolveChoiceOptionValue(field.options, split.primary);
            if (choiceValue !== undefined) {
              entries.push([id, choiceValue]);
              entries.push([companionId, split.attachedNote]);
              continue;
            }
          }
        }

        const typed = answer === undefined ? undefined : typedAnswer(field, answer);
        if (typed !== undefined) {
          entries.push([id, typed]);
        } else if (
          allowOther &&
          field.kind === "choice" &&
          typeof answer === "string" &&
          answer.trim() !== ""
        ) {
          entries.push([id, answer]);
        } else if (companionId !== undefined && companion !== undefined) {
          const companionAnswer = typedAnswer(companion, answer);
          if (companionAnswer !== undefined) {
            entries.push([companionId, companionAnswer]);
          } else if (required.has(id)) {
            return undefined;
          }
        } else if (required.has(id)) {
          return undefined;
        }
      }
      return Object.fromEntries(entries);
    },
  };
}

/** Wraps a custom form so missing required fields cancel cleanly instead of sending invalid content. */
export function withRequiredFieldCheck(
  form: ElicitationQuestionForm,
  requestedSchema: unknown,
): ElicitationQuestionForm {
  const schema = isRecord(requestedSchema) ? requestedSchema : undefined;
  const required = requiredIds(schema);
  if (required.size === 0) return form;
  return {
    questions: form.questions,
    respond: (answers) =>
      form.questions.some(
        (question) => required.has(question.id) && !Object.hasOwn(answers, question.id),
      )
        ? { action: "cancel" }
        : form.respond(answers),
  };
}
