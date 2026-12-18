/**
 * "Who can open" a site (18.12): everyone, by its password, or only specific
 * people — listed emails and company domains, who sign in with their email
 * (no Uno account or payment). Read and changed by this computer's daemon
 * (`uno.sites.access` / `uno.sites.setAccess`, the console's
 * `/api/v1/deploys/{slug}/access`). A password is set by Uno in a chat
 * ("Change with Uno"): its form would double the agent's `site_set_password`.
 */
import type { EnvironmentId, UnoWorkSiteAccess } from "@t3tools/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { GlobeIcon, LockIcon, SparklesIcon, UsersIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { ensureEnvironmentApi } from "../../environmentApi";
import { cn } from "../../lib/utils";
import { SharePeopleField, useSharePeople } from "../share/SharePeopleField";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import type { SiteRow } from "./sitesModel";

type Mode = "public" | "password" | "people";

/** What "Set a password with Uno" asks the chat. */
export function sitePasswordPrompt(row: Pick<SiteRow, "slug" | "url">): string {
  return `Protect my site ${row.url} (slug ${row.slug}) with a password and give me the link that opens it.`;
}

/** What "Remove the password with Uno" asks the chat (it asks the person to Allow). */
export function siteOpenPrompt(row: Pick<SiteRow, "slug" | "url">): string {
  return `Remove the password from my site ${row.url} (slug ${row.slug}) so anyone with the link can open it.`;
}

export function SiteAccessDialog({
  environmentId,
  site,
  onOpenChange,
  onAskUno,
}: {
  environmentId: EnvironmentId | null;
  /** The site; null = closed. */
  site: SiteRow | null;
  onOpenChange: (open: boolean) => void;
  /** Sends a request to Uno (the password goes this way). */
  onAskUno: (prompt: string) => void;
}) {
  const queryClient = useQueryClient();
  const slug = site?.slug ?? null;
  const current = useQuery({
    queryKey: ["uno-site-access", environmentId, slug],
    enabled: environmentId !== null && slug !== null,
    queryFn: () => ensureEnvironmentApi(environmentId!).unoComputer.workSiteAccess({ slug: slug! }),
  });
  const [mode, setMode] = useState<Mode>("public");
  const people = useSharePeople();
  const { reset: resetPeople, setValue: setPeople } = people;

  // What the site has now → the form.
  useEffect(() => {
    resetPeople();
    const view = current.data;
    if (!view?.ok || view.mode === null) return;
    setMode(view.mode);
    if (view.mode === "people") setPeople({ emails: view.emails, domains: view.domains });
  }, [current.data, resetPeople, setPeople]);

  const save = useMutation({
    mutationFn: (input: { remove: boolean }) =>
      ensureEnvironmentApi(environmentId!).unoComputer.workSiteSetAccess({
        slug: slug!,
        emails: input.remove ? [] : [...people.final.emails],
        domains: input.remove ? [] : [...people.final.domains],
        ...(input.remove ? { remove: true } : {}),
      }),
    onSuccess: (result: UnoWorkSiteAccess) => {
      if (!result.ok) return;
      toastManager.add({
        type: "success",
        title:
          result.mode === "people"
            ? `Only the listed people can open ${site?.host ?? "the site"}`
            : `Anyone with the link can open ${site?.host ?? "the site"}`,
        description: result.replacedPassword ? "The site's password is off." : undefined,
      });
      void queryClient.invalidateQueries({ queryKey: ["uno-sites", environmentId] });
      void queryClient.invalidateQueries({ queryKey: ["uno-site-access", environmentId, slug] });
      onOpenChange(false);
    },
  });

  const was = current.data?.ok ? current.data.mode : null;
  const failure =
    (save.data && !save.data.ok ? save.data.message : null) ??
    (save.error instanceof Error ? save.error.message : null);
  const loadFailure = current.data && !current.data.ok ? current.data.message : null;
  const canSave =
    !save.isPending &&
    current.data?.ok === true &&
    (mode === "people" ? people.ready : mode === "public" && was === "people");

  return (
    <Dialog open={site !== null} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md" data-testid="site-access-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg">
            <UsersIcon className="size-5 shrink-0 text-primary" />
            <span className="truncate">Who can open {site?.host}</span>
          </DialogTitle>
          <DialogDescription>
            Pick who sees this site. The address stays the same.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-2">
          {current.isLoading ? (
            <Skeleton className="h-32 w-full rounded-xl" />
          ) : loadFailure ? (
            <p className="text-sm text-muted-foreground">{loadFailure}</p>
          ) : (
            <div role="radiogroup" aria-label="Who can open" className="flex flex-col gap-2">
              <Choice
                mode="public"
                current={mode}
                onPick={setMode}
                icon={<GlobeIcon />}
                title="Everyone"
                detail="Anyone with the link"
              />
              <Choice
                mode="password"
                current={mode}
                onPick={setMode}
                icon={<LockIcon />}
                title="With a password"
                detail={
                  was === "password"
                    ? "A password protects it now"
                    : "Uno sets one and gives you the link"
                }
              />
              {mode === "password" && was !== "password" ? (
                <div className="flex items-center justify-between gap-2 pl-9">
                  <span className="text-xs text-muted-foreground">
                    {was === "people" ? "The list of people is replaced." : null}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      if (site) onAskUno(sitePasswordPrompt(site));
                      onOpenChange(false);
                    }}
                  >
                    <SparklesIcon />
                    Set with Uno
                  </Button>
                </div>
              ) : null}
              {mode === "public" && was === "password" ? (
                <div className="flex items-center justify-end pl-9">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      if (site) onAskUno(siteOpenPrompt(site));
                      onOpenChange(false);
                    }}
                  >
                    <SparklesIcon />
                    Remove the password with Uno
                  </Button>
                </div>
              ) : null}
              <Choice
                mode="people"
                current={mode}
                onPick={setMode}
                icon={<UsersIcon />}
                title="Only specific people"
                detail="Their emails or your company's domain"
              />
              {mode === "people" ? (
                <div className="pl-9">
                  <SharePeopleField {...people.field} autoFocus={was !== "people"} />
                </div>
              ) : null}
            </div>
          )}
          {failure ? (
            <p className="text-sm text-destructive" role="alert">
              {failure}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!canSave}
            data-testid="site-access-save"
            onClick={() => save.mutate({ remove: mode === "public" })}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function Choice({
  mode,
  current,
  onPick,
  icon,
  title,
  detail,
}: {
  mode: Mode;
  current: Mode;
  onPick: (mode: Mode) => void;
  icon: ReactNode;
  title: string;
  detail: string;
}) {
  const picked = mode === current;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={picked}
      data-testid={`site-access-${mode}`}
      onClick={() => onPick(mode)}
      className={cn(
        "flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left transition-colors [&_svg]:size-4 [&_svg]:shrink-0",
        picked ? "border-primary bg-primary/8" : "border-border hover:bg-accent",
      )}
    >
      <span className={cn(picked ? "text-primary" : "text-muted-foreground")}>{icon}</span>
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{detail}</span>
      </span>
    </button>
  );
}
