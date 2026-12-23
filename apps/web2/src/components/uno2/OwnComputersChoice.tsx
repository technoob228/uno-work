/**
 * The person's own computers a new bot gets, by name and with the folders open there: each is ticked from
 * the start and comes off with one press. What isn't shown here isn't given.
 *
 * @module components/uno2/OwnComputersChoice
 */
import { useEffect, useMemo, useState } from "react";

import {
  useWorkComputersPolicy,
  type WorkComputerPolicyRecord,
} from "../../uno2/workComputersPolicy";
import { Checkbox } from "../ui/checkbox";
import { computerText, type CardLang } from "./preparedBot.logic";

const LIST_WAIT_MS = 8_000;

/** True once a list has kept the person waiting long enough: Create goes on without it. */
export function useWaitedEnough(waiting: boolean): boolean {
  const [enough, setEnough] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setEnough(true), LIST_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  return enough;
}

export interface OwnComputersGrant {
  readonly computers: readonly WorkComputerPolicyRecord[];
  readonly off: ReadonlySet<string>;
  readonly setOff: (off: ReadonlySet<string>) => void;
  /** Listed and left ticked. A list that didn't load gives none. */
  readonly kept: readonly WorkComputerPolicyRecord[];
  /** Still reading the list, and not for too long yet. */
  readonly checking: boolean;
}

/** The person's own computers for bots about to be made; the screen draws them with `NewBotsComputers`. */
export function useOwnComputersGrant(enabled = true): OwnComputersGrant {
  const own = useWorkComputersPolicy(enabled);
  const waitedEnough = useWaitedEnough(own.isLoading);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const { computers } = own;
  const kept = useMemo(() => computers.filter((one) => !off.has(one.id)), [computers, off]);
  return { computers, off, setOff, kept, checking: own.isLoading && !waitedEnough };
}

/** One list for every bot a screen is about to make. */
export function NewBotsComputers(props: {
  readonly grant: Pick<OwnComputersGrant, "computers" | "off" | "setOff">;
  readonly disabled?: boolean | undefined;
}) {
  const { computers, off, setOff } = props.grant;
  if (computers.length === 0) return null;
  return (
    <section
      className="flex flex-col gap-2.5 rounded-xl border border-border bg-card px-4 py-3.5"
      data-testid="new-bots-computers"
    >
      <h2 className="text-sm font-medium text-foreground">
        {computers.length === 1 ? "New bots and your computer" : "New bots and your computers"}
      </h2>
      <OwnComputersChoice
        lang="en"
        computers={computers}
        off={off}
        onChange={setOff}
        disabled={props.disabled}
      />
    </section>
  );
}

export function OwnComputersChoice(props: {
  readonly lang: CardLang;
  readonly computers: readonly WorkComputerPolicyRecord[];
  readonly off: ReadonlySet<string>;
  readonly onChange: (off: ReadonlySet<string>) => void;
  readonly disabled?: boolean | undefined;
}) {
  const { computers, off, onChange } = props;
  if (computers.length === 0) return null;
  return (
    <ul className="grid gap-2" data-testid="own-computers-choice">
      {computers.map((computer) => {
        const text = computerText(props.lang, computer);
        return (
          <li key={computer.id}>
            <label className="flex cursor-pointer items-start gap-2.5 text-[0.8125rem]">
              <Checkbox
                className="mt-px"
                checked={!off.has(computer.id)}
                disabled={props.disabled}
                onCheckedChange={(checked) => {
                  const next = new Set(off);
                  if (checked) next.delete(computer.id);
                  else next.add(computer.id);
                  onChange(next);
                }}
                aria-label={text.label}
                data-testid={`own-computer-${computer.id}`}
              />
              <span className="min-w-0 flex-1">
                <span className="block break-words text-foreground">{text.label}</span>
                <span className="block break-words text-xs text-muted-foreground">
                  {text.folders}
                </span>
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}
