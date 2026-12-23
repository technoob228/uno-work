/**
 * "Only specific people" (18.12), one component for every place that shares:
 * Uno Drive's Share dialog, the panel's file Share popover and a site's
 * "Who can open". A two-way switch (anyone with the link / only specific
 * people) and one field where addresses and company domains go together
 * (`ana@acme.com, @acme.com`) as chips. They sign in with their email; no Uno
 * account or payment. The list rules are `@t3tools/shared/sharePeople`, the
 * same the daemon and the console apply.
 */
import { addShareEntries, sharePeopleProblem, type SharePeople } from "@t3tools/shared/sharePeople";
import { AtSignIcon, GlobeIcon, UsersIcon, XIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export type ShareAudience = "link" | "people";

export const EMPTY_PEOPLE: SharePeople = { emails: [], domains: [] };

export const SHARE_PEOPLE_HINT = "They sign in with their email. No Uno account or payment needed.";

/**
 * The list and what is still typed in the field: the button works without
 * pressing Enter first (`final` takes the typed text in), and stays off while
 * the typed text isn't an address or the list wouldn't pass.
 */
export function useSharePeople() {
  const [value, setValue] = useState<SharePeople>(EMPTY_PEOPLE);
  const [draft, setDraft] = useState("");
  const parsed = useMemo(() => addShareEntries(value, draft), [value, draft]);
  const final: SharePeople = useMemo(
    () => ({ emails: parsed.emails, domains: parsed.domains }),
    [parsed],
  );
  const reset = useCallback(() => {
    setValue(EMPTY_PEOPLE);
    setDraft("");
  }, []);
  return {
    field: { value, onChange: setValue, draft, onDraftChange: setDraft },
    final,
    ready: parsed.invalid.length === 0 && sharePeopleProblem(final) === null,
    reset,
    setValue,
  };
}

export function ShareAudienceToggle({
  value,
  onChange,
  disabled,
  compact = false,
}: {
  value: ShareAudience;
  onChange: (value: ShareAudience) => void;
  disabled?: boolean;
  /** A narrow popover: shorter words, the two halves fill its width. */
  compact?: boolean;
}) {
  return (
    <ToggleGroup
      variant="outline"
      size="xs"
      className={compact ? "w-full *:flex-1" : undefined}
      value={[value]}
      onValueChange={(next) => {
        if (next[0] === "link" || next[0] === "people") onChange(next[0]);
      }}
      disabled={disabled}
      aria-label="Who can open it"
      data-testid="share-audience"
    >
      <Toggle value="link" className="px-2.5">
        <GlobeIcon className="size-3.5" />
        {compact ? "Anyone" : "Anyone with the link"}
      </Toggle>
      <Toggle value="people" className="px-2.5" data-testid="share-audience-people">
        <UsersIcon className="size-3.5" />
        {compact ? "Specific people" : "Only specific people"}
      </Toggle>
    </ToggleGroup>
  );
}

/**
 * Chips of addresses and domains plus an input: Enter, comma, space, a paste
 * or leaving the field turns the text into chips. A public mail domain
 * (gmail.com…) or something that isn't an address shows under the field.
 */
export function SharePeopleField({
  value,
  onChange,
  draft,
  onDraftChange: setDraft,
  disabled,
  error,
  autoFocus,
}: {
  value: SharePeople;
  onChange: (value: SharePeople) => void;
  /** What is typed but not a chip yet (kept by the parent: see `useSharePeople`). */
  draft: string;
  onDraftChange: (text: string) => void;
  disabled?: boolean;
  /** From the server (e.g. its own check), shown at the field. */
  error?: string | null;
  autoFocus?: boolean;
}) {
  const [invalid, setInvalid] = useState<ReadonlyArray<string>>([]);
  const commit = (text: string) => {
    if (text.trim() === "") return;
    const next = addShareEntries(value, text);
    setInvalid(next.invalid);
    setDraft(next.invalid.join(" "));
    onChange({ emails: next.emails, domains: next.domains });
  };
  const remove = (entry: { kind: "email" | "domain"; text: string }) =>
    onChange(
      entry.kind === "email"
        ? { ...value, emails: value.emails.filter((email) => email !== entry.text) }
        : { ...value, domains: value.domains.filter((domain) => domain !== entry.text) },
    );
  const empty = value.emails.length === 0 && value.domains.length === 0;
  // Only what the person can act on: a public domain, a bad entry, a limit.
  const listProblem = empty ? null : sharePeopleProblem(value);
  const problem =
    invalid.length > 0
      ? `“${invalid[0]}” isn't an email or a domain like acme.com.`
      : (listProblem ?? error ?? null);
  const chips = [
    ...value.domains.map((text) => ({ kind: "domain" as const, text })),
    ...value.emails.map((text) => ({ kind: "email" as const, text })),
  ];
  return (
    <div className="flex flex-col gap-1.5" data-testid="share-people-field">
      <div
        className={cn(
          "flex min-h-8 flex-wrap items-center gap-1 rounded-lg border bg-background px-1.5 py-1 text-sm shadow-xs/5 focus-within:ring-2 focus-within:ring-ring/24",
          problem ? "border-destructive/60" : "border-input",
          disabled && "opacity-60",
        )}
      >
        {chips.map((chip) => (
          <span
            key={`${chip.kind}:${chip.text}`}
            data-chip={chip.text}
            className={cn(
              "flex max-w-full items-center gap-1 rounded-md py-0.5 pr-0.5 pl-1.5 text-xs",
              chip.kind === "domain" ? "bg-primary/10 text-foreground" : "bg-muted",
            )}
            title={chip.kind === "domain" ? `Everyone with an @${chip.text} email` : chip.text}
          >
            {chip.kind === "domain" ? (
              <AtSignIcon className="size-3 shrink-0 text-muted-foreground" />
            ) : null}
            <span className="truncate">{chip.text}</span>
            <Button
              size="icon-xs"
              variant="ghost"
              className="size-4 sm:size-4"
              disabled={disabled}
              aria-label={`Remove ${chip.text}`}
              onClick={() => remove(chip)}
            >
              <XIcon className="size-3" />
            </Button>
          </span>
        ))}
        <input
          value={draft}
          disabled={disabled}
          autoFocus={autoFocus}
          aria-label="Emails or company domains"
          placeholder={empty ? "ana@acme.com, @acme.com" : "Add more"}
          className="min-w-32 flex-1 bg-transparent px-1 py-0.5 text-sm outline-none placeholder:text-muted-foreground/70"
          onChange={(event) => {
            const text = event.target.value;
            // A separator typed or pasted: turn what came before into chips.
            if (/[\s,;]$/.test(text)) commit(text);
            else {
              setDraft(text);
              if (invalid.length > 0) setInvalid([]);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit(draft);
            } else if (event.key === "Backspace" && draft === "" && chips.length > 0) {
              remove(chips[chips.length - 1]!);
            }
          }}
          onBlur={() => commit(draft)}
        />
      </div>
      {problem ? (
        <p className="text-xs text-destructive" role="alert" data-testid="share-people-error">
          {problem}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">{SHARE_PEOPLE_HINT}</p>
      )}
    </div>
  );
}

/** "ana@acme.com, everyone at acme.com" — said after the link is made. */
export function sharePeopleSummary(people: SharePeople): string {
  return [...people.emails, ...people.domains.map((domain) => `everyone at ${domain}`)].join(", ");
}
