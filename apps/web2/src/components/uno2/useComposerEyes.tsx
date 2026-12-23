/**
 * The screen and the camera for a take spoken into a bot's chat.
 *
 * The same eyes as the Quick Bar's: the second key opens them, or any take
 * when they are set to "Always with voice". The pictures are read into words
 * when the message goes, and the bot is told when there was nothing to see.
 *
 * @module components/uno2/useComposerEyes
 */
import { EyeIcon, XIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { readLocalApi } from "../../localApi";
import { samplesOnly } from "../../uno2/sampleData";
import type { BotActivePanelContext } from "../../uno2/types";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { buildPillActivePanel } from "./jarvisContract";
import { SummonCamera } from "./SummonChrome";
import { readCameraSummary, readScreenSummary, type ScreenPicture } from "./summonScreenSummary";
import { takeOpensEyes, useSummonEyes } from "./useSummonEyes";

interface ScreenLook {
  readonly screen: ScreenPicture | null;
  /** Why there is no picture. */
  readonly unseen: string | null;
}

async function lookAtTheScreen(): Promise<ScreenLook> {
  const summon = window.desktopBridge?.summon;
  if (!summon) return { screen: null, unseen: "only the desktop app can see the screen" };
  try {
    // The person is in Uno Work: the whole screen, not the window hidden behind it.
    const result = await summon.captureScreen("screen");
    if (result.ok) return { screen: result, unseen: null };
    const refused = result.reason === "permission-denied";
    toastManager.add({
      type: "error",
      title: "Uno Work can't see the screen",
      description: result.message,
      ...(refused
        ? {
            actionProps: {
              children: "Open System Settings",
              onClick: () => void summon.openPermissionSettings("screen"),
            },
          }
        : {}),
    });
    return { screen: null, unseen: result.message };
  } catch (error) {
    return { screen: null, unseen: error instanceof Error ? error.message : String(error) };
  }
}

export function useComposerEyes(input: { readonly listening: boolean }): {
  /** What the composer shows while the message carries the pictures. */
  readonly strip: ReactNode;
  readonly onSignal: (signal: "start" | "add-screen") => void;
  readonly drop: () => void;
  /** What was seen, in words, for the message that goes now; null when the eyes were closed. */
  readonly take: (words: string) => Promise<BotActivePanelContext | undefined> | null;
} {
  const { listening } = input;
  const [looking, setLooking] = useState(false);
  const screenRef = useRef<Promise<ScreenLook> | null>(null);
  const cameraRef = useRef<ScreenPicture | null>(null);
  const lookAtScreen = useCallback(() => {
    screenRef.current = lookAtTheScreen();
  }, []);
  const eyes = useSummonEyes({ listening, lookAtScreen });
  const { openEyes, closeEyes, cameraStill, refreshMode } = eyes;

  const drop = useCallback(() => {
    closeEyes();
    screenRef.current = null;
    cameraRef.current = null;
    setLooking(false);
  }, [closeEyes]);

  const onSignal = useCallback(
    (signal: "start" | "add-screen") => {
      if (signal === "start") {
        drop();
        if (!takeOpensEyes({ mode: "voice" }, refreshMode())) return;
      }
      setLooking(true);
      openEyes();
    },
    [drop, openEyes, refreshMode],
  );

  // The take is over: keep its last frame, let the camera light go out.
  const wasListening = useRef(false);
  useEffect(() => {
    if (wasListening.current && !listening && screenRef.current) {
      cameraRef.current = cameraStill();
      closeEyes();
    }
    wasListening.current = listening;
  }, [cameraStill, closeEyes, listening]);

  const take = useCallback(
    (words: string) => {
      const look = screenRef.current;
      if (!look) return null;
      const camera = cameraRef.current ?? cameraStill();
      drop();
      const describe = samplesOnly() ? undefined : readLocalApi()?.server.describeScreen;
      return look.then(async ({ screen, unseen }) => {
        const parts = await Promise.all([
          readScreenSummary({
            text: words,
            frontmost: null,
            screen,
            describe,
            pointed: true,
            unseen,
          }),
          readCameraSummary({ text: words, camera, describe }),
        ]);
        return buildPillActivePanel({
          frontmost: null,
          screenSummary: parts.filter(Boolean).join("\n") || null,
          sourceTitle: "The person's screen",
          journal: [],
        });
      });
    },
    [cameraStill, drop],
  );

  const strip = looking ? (
    <div
      className="flex items-center gap-2 px-3 pt-3 text-xs text-muted-foreground"
      data-testid="bot-composer-eyes"
    >
      {eyes.camera ? (
        <SummonCamera stream={eyes.camera} videoRef={eyes.videoRef} />
      ) : (
        <EyeIcon className="size-3.5 shrink-0" />
      )}
      <span>{eyes.camera ? "Sees your screen and camera" : "Sees your screen"}</span>
      <Button type="button" size="icon-xs" variant="ghost" aria-label="Don't show" onClick={drop}>
        <XIcon />
      </Button>
    </div>
  ) : null;

  return { strip, onSignal, drop, take };
}
