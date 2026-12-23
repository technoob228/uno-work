import { beforeEach, expect, it } from "vitest";

import { holdCapturing, isCapturing } from "./capturing";
import { resetScreenRecordingStoreForTests, useScreenRecordingStore } from "./recordingStore";

const store = useScreenRecordingStore;

beforeEach(() => resetScreenRecordingStoreForTests());

it("nothing is captured: the page may reload", () => {
  expect(isCapturing()).toBe(false);
});

it.each(["starting", "recording", "paused", "finishing"] as const)(
  "a screen recording is %s",
  (phase) => {
    store.setState({ session: { ...store.getState().session, phase } });
    expect(isCapturing()).toBe(true);
  },
);

it("a finished recording holds the page until it is sent or removed", () => {
  store.setState({ items: { "bot:b1": { id: "r1" } as never } });
  expect(isCapturing()).toBe(true);
  store.setState({ items: {} });
  expect(isCapturing()).toBe(false);
});

it("two holds (a microphone, a recording on its way): the page waits for both", () => {
  const microphone = holdCapturing();
  const sending = holdCapturing();
  microphone();
  microphone();
  expect(isCapturing()).toBe(true);
  sending();
  expect(isCapturing()).toBe(false);
});
