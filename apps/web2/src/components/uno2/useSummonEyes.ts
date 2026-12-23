/**
 * The Quick Bar's eyes: the screen and the camera for one take.
 *
 * One key talks; the second key talks with eyes. "Always with voice" opens
 * them on every take. They close as soon as the take is sent or dropped, so
 * the camera light is never on for nothing.
 *
 * @module components/uno2/useSummonEyes
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { readSeesScreenPref, SEES_SCREEN_STORAGE_KEY, writePref } from "./SummonPrefs";
import { refersToScreen } from "./summonLiveBrain";
import type { ScreenPicture } from "./summonScreenSummary";
import { ownStorage } from "../../uno2/ownStorage";

export type EyesMode = "shortcut" | "always";
export const EYES_MODE_STORAGE_KEY = "uno-work:summon:eyes";

export function readEyesMode(): EyesMode {
  try {
    return ownStorage()?.getItem(EYES_MODE_STORAGE_KEY) === "always" ? "always" : "shortcut";
  } catch {
    return "shortcut";
  }
}

export function writeEyesMode(mode: EyesMode): void {
  try {
    ownStorage()?.setItem(EYES_MODE_STORAGE_KEY, mode);
  } catch {
    // Storage is off: the choice lives until the window closes.
  }
  // Asking for the screen on every take takes the old "off" back.
  if (mode === "always") writePref(SEES_SCREEN_STORAGE_KEY, true);
}

/**
 * Is this turn about the screen? Open eyes: yes. Closed: only when the words name the
 * screen, and never for a person who had turned "Sees your screen" off.
 */
export function turnLooksAtScreen(input: {
  readonly eyesOpen: boolean;
  readonly text: string;
}): boolean {
  return input.eyesOpen || (refersToScreen(input.text) && readSeesScreenPref());
}

/** Does this take start with eyes? The second key always; any take when "always" is on. */
export function takeOpensEyes(
  event: { readonly withScreen?: boolean; readonly mode?: string },
  mode: EyesMode,
): boolean {
  if (event.withScreen || event.mode === "screen") return true;
  return mode === "always" && event.mode !== "type";
}

/** Longest side of the camera still: enough to read a page held up to the camera. */
const CAMERA_STILL_PX = 1_280;

function takeStill(video: HTMLVideoElement): ScreenPicture | null {
  const { videoWidth, videoHeight } = video;
  if (!videoWidth || !videoHeight) return null;
  const scale = Math.min(1, CAMERA_STILL_PX / Math.max(videoWidth, videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(videoWidth * scale);
  canvas.height = Math.round(videoHeight * scale);
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
  const imageBase64 = canvas.toDataURL("image/jpeg", 0.82).split(",")[1] ?? "";
  return imageBase64 ? { imageBase64, mimeType: "image/jpeg", sourceTitle: "Camera" } : null;
}

export function useSummonEyes(options: {
  readonly listening: boolean;
  /** Takes the screen shot for this take. */
  readonly lookAtScreen: () => void;
}) {
  const { listening, lookAtScreen } = options;
  const [open, setOpen] = useState(false);
  const [camera, setCamera] = useState<MediaStream | null>(null);
  const openRef = useRef(false);
  const cameraRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stillRef = useRef<ScreenPicture | null>(null);
  const mode = useRef<EyesMode>(readEyesMode());

  const closeEyes = useCallback(() => {
    openRef.current = false;
    stillRef.current = null;
    for (const track of cameraRef.current?.getTracks() ?? []) track.stop();
    cameraRef.current = null;
    setCamera(null);
    setOpen(false);
  }, []);

  const openEyes = useCallback(() => {
    if (openRef.current) return;
    openRef.current = true;
    setOpen(true);
    lookAtScreen();
    void navigator.mediaDevices
      ?.getUserMedia({ video: { width: { ideal: CAMERA_STILL_PX } }, audio: false })
      .then((stream) => {
        // Sent or dropped before the camera woke up.
        if (!openRef.current || cameraRef.current) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        cameraRef.current = stream;
        setCamera(stream);
      })
      // No camera, or it is not allowed: the screen alone still helps.
      .catch(() => undefined);
  }, [lookAtScreen]);

  const isOpen = useCallback(() => openRef.current, []);

  // The person shows a thing while talking: keep the frame of the moment they stopped.
  const wasListening = useRef(false);
  useEffect(() => {
    if (wasListening.current && !listening && videoRef.current) {
      stillRef.current = takeStill(videoRef.current);
    }
    wasListening.current = listening;
  }, [listening]);

  /** What the camera saw in this take. */
  const cameraStill = useCallback(
    (): ScreenPicture | null =>
      stillRef.current ?? (videoRef.current ? takeStill(videoRef.current) : null),
    [],
  );

  /** Read again on every open: Settings live in another window. */
  const refreshMode = useCallback(() => (mode.current = readEyesMode()), []);

  useEffect(() => closeEyes, [closeEyes]);

  return { open, camera, videoRef, openEyes, closeEyes, isOpen, cameraStill, refreshMode, mode };
}
