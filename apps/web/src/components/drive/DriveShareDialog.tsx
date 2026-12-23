/**
 * "Share link" for an Uno Drive file: a download link that works while the
 * computer sleeps (the console answers it), with an expiry, copy and a QR
 * code for a phone. The link is shown once — the console only keeps a hash.
 * Anyone with the link (optionally a password), or only specific people:
 * listed addresses and company domains, who sign in with their email (18.12).
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, LinkIcon, Loader2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { PasswordGenerateControls } from "../files/PasswordGenerateControls";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { QRCodeSvg } from "../ui/qr-code";
import { filesApi } from "../files/filesApi";
import {
  SharePeopleField,
  ShareAudienceToggle,
  sharePeopleSummary,
  type ShareAudience,
  useSharePeople,
} from "../share/SharePeopleField";
import { OlderLinks } from "../share/OlderLinks";
import { checkPeopleShare, confirmPeopleShare } from "../share/peopleShareCheck";
import { DRIVE_SHARE_DURATIONS, driveQueryKeys } from "./driveApi";

export function DriveShareDialog({
  environmentId,
  target,
  onOpenChange,
}: {
  environmentId: EnvironmentId | null;
  /** The file (key inside Drive); null = closed. */
  target: { key: string; name: string } | null;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [hours, setHours] = useState(24 * 7);
  const [copied, setCopied] = useState(false);
  const [withPassword, setWithPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [audience, setAudience] = useState<ShareAudience>("link");
  const people = useSharePeople();
  const create = useMutation({
    mutationFn: async (input: {
      key: string;
      hours: number;
      password: string | null;
      people: { emails: ReadonlyArray<string>; domains: ReadonlyArray<string> } | null;
    }) => {
      const api = filesApi(environmentId);
      const share = await api.driveShareCreate({
        key: input.key,
        expiresInHours: input.hours,
        ...(input.password ? { password: input.password } : {}),
        ...(input.people
          ? { emails: [...input.people.emails], domains: [...input.people.domains] }
          : {}),
      });
      // "Only these people" only when the console confirms it; else no link.
      const people = await confirmPeopleShare(
        checkPeopleShare({ asked: input.people, share }),
        (id) => api.driveShareRevoke({ id }),
      );
      return { share, people };
    },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: driveQueryKeys.shares(environmentId) }),
  });

  // A new file → a fresh dialog.
  const targetKey = target?.key ?? null;
  useEffect(() => {
    create.reset();
    setCopied(false);
    setHours(24 * 7);
    setWithPassword(false);
    setPassword("");
    setAudience("link");
    people.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset on a new target only
  }, [targetKey]);

  const url = create.data?.share.url ?? null;
  const linkPassword = create.variables?.password ?? null;
  // Who the console confirmed, not what was sent.
  const linkPeople = create.data?.people ?? null;
  // 4 to 72 bytes: the console's bcrypt limit.
  const passwordInvalid =
    withPassword && (password.length < 4 || new TextEncoder().encode(password).length > 72);
  const copy = async () => {
    if (!url) return;
    await navigator.clipboard.writeText(url).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg">
            <LinkIcon className="size-5 shrink-0 text-sky-500" />
            <span className="truncate">Share “{target?.name}”</span>
          </DialogTitle>
          <DialogDescription>
            {audience === "people"
              ? "Only the people you list can download it by the new link, even while your computer is asleep."
              : "Anyone with the link can download this file, even while your computer is asleep."}{" "}
            Turn the link off any time in Uno Drive → Shared links.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          {url ? (
            <div className="flex flex-col items-center gap-3">
              <div className="flex w-full items-center gap-2">
                <Input
                  readOnly
                  value={url}
                  aria-label="Link"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button size="sm" onClick={() => void copy()}>
                  {copied ? <CheckIcon /> : <CopyIcon />}
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              {linkPassword ? (
                <div className="w-full">
                  <PasswordGenerateControls password={linkPassword} link={url} size="sm" />
                </div>
              ) : null}
              {linkPeople ? (
                <p className="w-full text-xs text-muted-foreground" data-testid="share-people-done">
                  Only {sharePeopleSummary(linkPeople)} can open this link. Send it to them yourself
                  — Uno doesn't email anyone.
                </p>
              ) : null}
              {target && create.data && (linkPeople || linkPassword) ? (
                <OlderLinks
                  environmentId={environmentId}
                  made={{
                    id: create.data.share.id,
                    key: target.key,
                    computerShareId: null,
                    name: target.name,
                    people: linkPeople,
                  }}
                  path={null}
                />
              ) : null}
              <QRCodeSvg value={url} size={132} className="rounded-lg bg-white p-2" />
              <p className="text-center text-xs text-muted-foreground">
                Works until{" "}
                {create.data?.share.expiresAt
                  ? new Date(create.data.share.expiresAt).toLocaleDateString()
                  : "you turn it off"}
                . Copy it now — for safety Uno keeps only a fingerprint of the link.
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-2">
                <ShareAudienceToggle value={audience} onChange={setAudience} />
                {audience === "people" ? <SharePeopleField {...people.field} autoFocus /> : null}
              </div>
              <div className="flex flex-col gap-2">
                <div className="text-xs font-medium text-muted-foreground">Link works for</div>
                <div
                  className="flex flex-wrap gap-1.5"
                  role="radiogroup"
                  aria-label="Link works for"
                >
                  {DRIVE_SHARE_DURATIONS.map((option) => (
                    <button
                      key={option.hours}
                      type="button"
                      role="radio"
                      aria-checked={hours === option.hours}
                      onClick={() => setHours(option.hours)}
                      className={cn(
                        "rounded-lg border px-3 py-1.5 text-sm transition-colors",
                        hours === option.hours
                          ? "border-primary bg-primary/10 font-medium"
                          : "border-border hover:bg-accent",
                      )}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className={cn("flex flex-col gap-1.5", audience === "people" && "hidden")}>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="drive-share-password"
                    checked={withPassword}
                    onCheckedChange={(checked) => setWithPassword(checked === true)}
                  />
                  <Label htmlFor="drive-share-password" className="text-sm">
                    Require a password
                  </Label>
                </div>
                {withPassword ? (
                  <PasswordGenerateControls
                    password={password}
                    onPasswordChange={setPassword}
                    link={null}
                    size="sm"
                  />
                ) : null}
              </div>
              {create.error ? (
                <p className="text-sm text-destructive">
                  {create.error instanceof Error ? create.error.message : "Couldn't make a link."}
                </p>
              ) : null}
              <Button
                disabled={
                  create.isPending ||
                  !target ||
                  (audience === "people" ? !people.ready : passwordInvalid)
                }
                onClick={() =>
                  target &&
                  create.mutate({
                    key: target.key,
                    hours,
                    password: audience === "link" && withPassword ? password : null,
                    people: audience === "people" ? people.final : null,
                  })
                }
              >
                {create.isPending ? <Loader2Icon className="animate-spin" /> : <LinkIcon />}
                Create link
              </Button>
            </>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
