/**
 * The quiet end of a bot's settings: "What this bot should know" — its
 * instructions, one line with their first words until opened in place — and
 * Delete bot (asks first).
 *
 * The instructions are the bot's `role` text. A bot that also has a
 * character or duties (older bots, imports) shows them under it once opened,
 * so nothing it was told is hidden from the person; a bot without them gets
 * one field. Folders, the way it goes online and Import used to sit here —
 * gone from the screen (Misha 15.12), their data left on the bot.
 *
 * @module components/uno2/BotSettingsAdvanced
 */
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

import { useBotOnboardingActions } from "../../uno2/humanTasksApi";
import type { BotProfile } from "../../uno2/types";
import { useBotMutations } from "../../uno2/useUno2Data";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { PrimaryButton, TextAction, Uno2Section } from "./uno2Layout";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const splitLines = (text: string) =>
  text
    .split("\n")
    .map((item) => item.trim())
    .filter(Boolean);

/** The folded line: the instructions' first words, or what to do when there are none. */
export function knowledgePreview(text: string, max = 90): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "Nothing yet — tell it about you and your work";
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

export function BotKnowledgeField(props: {
  readonly bot: BotProfile;
  /** Open editable instructions right away (default true on the dedicated Role & AI tab). */
  readonly defaultOpen?: boolean | undefined;
  /** Called right after "Start over" restarts onboarding so the sheet closes to the conversation. */
  readonly onOnboardingRestarted?: (() => void) | undefined;
}) {
  const { bot } = props;
  const { updateBot } = useBotMutations();
  const onboarding = useBotOnboardingActions(bot.id);
  const savedInstruction = bot.instruction?.trim() ? bot.instruction : bot.role;
  const [open, setOpen] = useState(props.defaultOpen ?? true);
  const [role, setRole] = useState(savedInstruction);
  const [character, setCharacter] = useState(bot.character ?? "");
  const [duties, setDuties] = useState((bot.duties ?? []).join("\n"));

  const savedDuties = (bot.duties ?? []).join("\n");
  // Only a change on the service resets the fields (not every refetch).
  useEffect(() => {
    setRole(savedInstruction);
    setCharacter(bot.character ?? "");
    setDuties(savedDuties);
  }, [savedInstruction, bot.character, savedDuties]);

  const hasMore = Boolean((bot.character ?? "").trim() || savedDuties.trim());
  const dirty =
    role !== savedInstruction || character !== (bot.character ?? "") || duties !== savedDuties;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = role.trim();
    if (!trimmed) return;
    try {
      await updateBot.mutateAsync({
        botId: bot.id,
        patch: hasMore
          ? {
              role: trimmed,
              instruction: trimmed,
              character: character.trim(),
              duties: splitLines(duties),
            }
          : { role: trimmed, instruction: trimmed },
      });
      toastManager.add({ type: "success", title: "Saved" });
      if (!props.defaultOpen) setOpen(false);
    } catch (error) {
      toastManager.add({ type: "error", title: "Not saved", description: errorText(error) });
    }
  };

  const restartOnboarding = async () => {
    try {
      await onboarding.start.mutateAsync({ restart: true });
      setOpen(false);
      props.onOnboardingRestarted?.();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't start over",
        description: errorText(error),
      });
    }
  };

  return (
    <Uno2Section
      label="Role & instructions"
      testId="bot-settings-knowledge"
      aside={
        <TextAction
          disabled={onboarding.start.isPending}
          onClick={() => void restartOnboarding()}
          data-testid="bot-onboarding-restart"
        >
          <RotateCcwIcon />
          {onboarding.start.isPending ? "Starting…" : "Start over"}
        </TextAction>
      }
    >
      {props.defaultOpen === false ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          data-testid="bot-instructions-toggle"
          className="flex w-full cursor-pointer items-center gap-2 px-5 py-3.5 text-left text-[0.8125rem] text-muted-foreground transition-colors hover:text-foreground"
        >
          {open ? (
            <ChevronDownIcon className="size-3.5 shrink-0" />
          ) : (
            <ChevronRightIcon className="size-3.5 shrink-0" />
          )}
          <span className="min-w-0 flex-1 truncate" data-testid="bot-instructions-preview">
            {open ? "Its instructions, in your words" : knowledgePreview(savedInstruction)}
          </span>
        </button>
      ) : null}
      {open ? (
        <form
          onSubmit={(event) => void save(event)}
          className={
            props.defaultOpen === false
              ? "flex flex-col gap-3 border-t border-border/60 px-5 pt-3.5 pb-4"
              : "flex flex-col gap-3 px-5 pt-3.5 pb-4"
          }
          data-testid="bot-instructions-form"
        >
          <Textarea
            value={role}
            onChange={(event) => setRole(event.target.value)}
            rows={4}
            aria-label="Role & instructions"
            placeholder="Who this bot is, what it helps with, and how it should work"
          />
          {hasMore ? (
            <>
              <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                How it talks
                <Input value={character} onChange={(event) => setCharacter(event.target.value)} />
              </label>
              <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                <span>
                  Duties <span className="font-normal text-muted-foreground">one per line</span>
                </span>
                <Textarea
                  value={duties}
                  onChange={(event) => setDuties(event.target.value)}
                  rows={3}
                />
              </label>
            </>
          ) : null}
          <div className="flex items-center justify-end gap-3">
            {dirty || props.defaultOpen === false ? (
              <TextAction
                onClick={() => {
                  setRole(savedInstruction);
                  setCharacter(bot.character ?? "");
                  setDuties(savedDuties);
                  if (props.defaultOpen === false) setOpen(false);
                }}
              >
                {dirty ? "Revert" : "Cancel"}
              </TextAction>
            ) : null}
            <PrimaryButton
              type="submit"
              disabled={updateBot.isPending || !dirty || !role.trim()}
              data-testid="bot-instructions-save"
            >
              {updateBot.isPending ? "Saving…" : "Save"}
            </PrimaryButton>
          </div>
        </form>
      ) : null}
    </Uno2Section>
  );
}

export function BotDeleteRow(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const navigate = useNavigate();
  const { deleteBot } = useBotMutations();
  const [confirm, setConfirm] = useState(false);

  const remove = async () => {
    try {
      await deleteBot.mutateAsync(bot.id);
      setConfirm(false);
      toastManager.add({ type: "success", title: `${bot.name} deleted` });
      void navigate({ to: "/bots" });
    } catch (error) {
      toastManager.add({ type: "error", title: "Not deleted", description: errorText(error) });
    }
  };

  return (
    <div className="flex px-1">
      <TextAction
        disabled={deleteBot.isPending}
        onClick={() => setConfirm(true)}
        className="gap-1.5 text-[0.8125rem] font-normal hover:text-destructive [&_svg]:size-3.5"
        data-testid="bot-settings-delete"
      >
        <Trash2Icon />
        Delete {bot.name}
      </TextAction>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogPopup data-testid="bot-delete-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {bot.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its conversation and memory are deleted too. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              disabled={deleteBot.isPending}
              data-testid="bot-delete-confirm-btn"
              onClick={() => void remove()}
            >
              {deleteBot.isPending ? "Deleting…" : "Delete bot"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
