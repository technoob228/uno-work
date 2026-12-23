/**
 * The first screen: hello, by name, and what is about to happen in one line.
 *
 * @module components/onboarding/canon/CanonHelloStep
 */
import { WHAT_SETUP_READS } from "../../../uno2/onboarding/canon/canonFlow";
import { UnoIcon } from "../../Icons";
import { CanonMore, CanonScreen, CanonTitle } from "./CanonShell";

export function CanonHelloStep(props: {
  readonly name: string | null;
  /** They already have a space: setup only adds to it. */
  readonly rerun: boolean;
}) {
  const name = props.name?.trim();
  return (
    <CanonScreen testId="canon-step-hello">
      <UnoIcon className="mx-auto size-9" aria-hidden />
      <CanonTitle
        title={name ? `Hello, ${name}.` : "Hello."}
        lead={
          props.rerun
            ? "Uno will look at what you work on now and add what’s missing. Your bots and chats stay as they are."
            : "Uno will look at how you already work and set your space up around it."
        }
      />
      <CanonMore label="What Uno reads" testId="canon-what-it-reads">
        <p className="mx-auto max-w-md">{WHAT_SETUP_READS}</p>
      </CanonMore>
    </CanonScreen>
  );
}
