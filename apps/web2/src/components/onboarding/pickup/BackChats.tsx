/**
 * A computer that was asleep at "Hand over" is back. Nobody has seen its chats
 * then, so here they are, with the same ticks as in the entry, and one more
 * press hands them over. Nothing goes until then.
 *
 * @module components/onboarding/pickup/BackChats
 */
import { useRef, useState } from "react";

import type { PickupPlan } from "../../../uno2/onboarding/pickup/pickupPlan";
import { pickedChats, pressLabel } from "../../../uno2/onboarding/pickup/pickupScreen";
import { joinNames } from "../../../uno2/onboarding/teamDesign";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { HandOverList } from "./PickupView";
import { usePicked } from "./usePicked";

const NONE: ReadonlySet<string> = new Set();

export function BackChats(props: {
  readonly computers: readonly string[];
  /** Only their chats, by the bots that would take them. */
  readonly plan: PickupPlan;
  readonly apps: readonly string[];
  /** With what stays with the person. False: it didn’t work out. */
  readonly onAnswer: (kept: ReadonlySet<string>) => Promise<boolean>;
  readonly onLater: () => void;
}) {
  const { plan } = props;
  // Only bots that get something: the others are no news here.
  const shown = { ...plan, bots: plan.bots.filter((bot) => bot.chats.length > 0) };
  const picked = usePicked(shown);
  const [busy, setBusy] = useState(false);
  const [silent, setSilent] = useState(false);
  const pressing = useRef(false);
  const popup = useRef<HTMLDivElement>(null);
  const answer = async (kept: ReadonlySet<string>) => {
    if (pressing.current) return;
    pressing.current = true;
    setBusy(true);
    setSilent(false);
    const done = await props.onAnswer(kept).catch(() => false);
    pressing.current = false;
    setBusy(false);
    setSilent(!done);
  };
  const one = props.computers.length === 1;
  const its = one ? "its" : "their";
  const count = pickedChats(shown, picked.kept).length;
  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : props.onLater())}>
      <DialogPopup
        ref={popup}
        // Nothing in it is chosen by itself: Enter must not hand anything over.
        initialFocus={popup}
        className="max-w-xl outline-none focus-visible:outline-none"
        showCloseButton={false}
        data-testid="pickup-back-chats"
      >
        <DialogHeader>
          <DialogTitle>
            {joinNames(props.computers)} {one ? "is" : "are"} back. Hand over {its} chats too?
          </DialogTitle>
          <DialogDescription>
            {silent
              ? `${joinNames(props.computers)} didn’t answer. Try again, or leave it for later: nothing goes until you say so.`
              : `${one ? "It wasn’t" : "They weren’t"} answering when you handed over the others, so you haven’t seen these yet.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          <HandOverList
            plan={shown}
            kept={picked.kept}
            onKeepChat={picked.keepChat}
            apps={props.apps}
            going={busy}
            given={NONE}
            open
          />
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="ghost"
            className="sm:mr-auto"
            disabled={busy}
            onClick={props.onLater}
            data-testid="pickup-back-chats-later"
          >
            Later
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void answer(new Set(pickedChats(shown, NONE).map((chat) => chat.key)))
            }
            data-testid="pickup-back-chats-keep"
          >
            Keep them
          </Button>
          <Button
            disabled={busy || count === 0}
            onClick={() => void answer(picked.kept)}
            data-testid="pickup-back-chats-go"
          >
            {count === 0 ? "Hand over" : pressLabel("chats", count, busy)}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
