import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CaptureError, type RecorderEnv, ScreenRecorder } from "./recorder";

// ── Fakes of what the browser gives ──────────────────────────────────────

class FakeTrack extends EventTarget {
  stopped = false;
  constraints: unknown = null;
  constructor(
    readonly kind: "video" | "audio",
    readonly label: string,
    private readonly settings: MediaTrackSettings = {},
  ) {
    super();
  }
  stop() {
    this.stopped = true;
  }
  clone() {
    return new FakeTrack(this.kind, `${this.label}-clone`, this.settings);
  }
  getSettings() {
    return this.settings;
  }
  async applyConstraints(constraints: unknown) {
    this.constraints = constraints;
  }
  end() {
    this.stopped = true;
    this.dispatchEvent(new Event("ended"));
  }
}

class FakeStream {
  constructor(readonly tracks: FakeTrack[] = []) {}
  getTracks() {
    return this.tracks;
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === "video");
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === "audio");
  }
}

class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static supported = new Set(["video/webm;codecs=vp9,opus"]);
  static isTypeSupported(type: string) {
    return FakeRecorder.supported.has(type);
  }
  state: "inactive" | "recording" | "paused" = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly mimeType: string;
  constructor(
    readonly stream: FakeStream,
    readonly options: MediaRecorderOptions = {},
  ) {
    this.mimeType = options.mimeType ?? "";
    FakeRecorder.instances.push(this);
  }
  start() {
    this.state = "recording";
  }
  pause() {
    this.state = "paused";
  }
  resume() {
    this.state = "recording";
  }
  emit(bytes: number) {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) });
  }
  stop() {
    this.state = "inactive";
    this.emit(10);
    queueMicrotask(() => this.onstop?.());
  }
}

let clock = 0;
let ticks = 0;
let tickerStopped = false;

function makeEnv(overrides: Partial<RecorderEnv> & { screen?: FakeStream } = {}): RecorderEnv & {
  screen: FakeStream;
  camera: FakeStream;
  mic: FakeStream;
} {
  const screen =
    overrides.screen ??
    new FakeStream([new FakeTrack("video", "screen", { width: 2880, height: 1800 })]);
  const camera = new FakeStream([new FakeTrack("video", "camera")]);
  const mic = new FakeStream([new FakeTrack("audio", "mic")]);
  const canvasTrack = new FakeTrack("video", "canvas");
  const context = {
    drawImage: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    closePath: vi.fn(),
    clip: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    stroke: vi.fn(),
    lineWidth: 0,
    strokeStyle: "",
  };
  return {
    screen,
    camera,
    mic,
    mediaDevices: {
      getDisplayMedia: vi.fn(async () => screen as unknown as MediaStream),
      getUserMedia: vi.fn(
        async (constraints?: MediaStreamConstraints) =>
          (constraints?.video ? camera : mic) as unknown as MediaStream,
      ),
    },
    MediaRecorder: FakeRecorder as unknown as RecorderEnv["MediaRecorder"],
    now: () => clock,
    createCanvas: () =>
      ({
        width: 0,
        height: 0,
        getContext: () => context,
        captureStream: () => new FakeStream([canvasTrack]),
      }) as unknown as HTMLCanvasElement,
    createVideo: async () => ({ videoWidth: 640, videoHeight: 480 }) as HTMLVideoElement,
    createTicker: (_fps, onTick) => {
      onTick();
      ticks += 1;
      return { stop: () => void (tickerStopped = true) };
    },
    mixAudio: (tracks) => ({
      track: new FakeTrack("audio", `mix-${tracks.length}`) as never,
      close: vi.fn(),
    }),
    ...overrides,
  };
}

beforeEach(() => {
  FakeRecorder.instances = [];
  FakeRecorder.supported = new Set(["video/webm;codecs=vp9,opus"]);
  clock = 1000;
  ticks = 0;
  tickerStopped = false;
  vi.stubGlobal("MediaStream", FakeStream);
});
afterEach(() => vi.unstubAllGlobals());

const options = { source: "screen" as const, camera: true, microphone: true };

describe("starting", () => {
  it("screen + camera circle on a canvas + voice, plus a small agent copy", async () => {
    const env = makeEnv();
    const recorder = await ScreenRecorder.start(options, env);
    expect(env.mediaDevices.getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(env.mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
    expect(ticks).toBe(1);
    const [main, agent] = FakeRecorder.instances;
    expect(main!.stream.getVideoTracks()[0]!.label).toBe("canvas");
    expect(main!.stream.getAudioTracks()[0]!.label).toBe("mic");
    expect(main!.options.mimeType).toBe("video/webm;codecs=vp9,opus");
    expect(agent!.stream.getVideoTracks()[0]!.label).toBe("screen-clone");
    expect(agent!.stream.getVideoTracks()[0]!.constraints).toEqual({
      width: { max: 1280 },
      frameRate: { max: 5 },
    });
    expect(agent!.options.videoBitsPerSecond).toBeLessThan(main!.options.videoBitsPerSecond!);
    expect(recorder.cameraStream).toBe(env.camera);
    expect(recorder.hasVoice).toBe(true);
  });

  it("without the camera: the screen track goes straight to the recorder", async () => {
    const env = makeEnv();
    await ScreenRecorder.start({ ...options, camera: false }, env);
    expect(env.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
    expect(FakeRecorder.instances[0]!.stream.getVideoTracks()[0]!.label).toBe("screen");
    expect(ticks).toBe(0);
  });

  it("mixes tab sound with the voice", async () => {
    const screen = new FakeStream([
      new FakeTrack("video", "screen", { width: 1280, height: 720 }),
      new FakeTrack("audio", "tab-sound"),
    ]);
    const env = makeEnv({ screen });
    await ScreenRecorder.start(options, env);
    expect(FakeRecorder.instances[0]!.stream.getAudioTracks()[0]!.label).toBe("mix-2");
  });

  it("closing the picker throws a silent 'cancelled'", async () => {
    const env = makeEnv();
    env.mediaDevices.getDisplayMedia = vi.fn(async () => {
      throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
    });
    const error = await ScreenRecorder.start(options, env).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CaptureError);
    expect((error as CaptureError).problem).toEqual({ kind: "cancelled", message: null });
    expect(env.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it("macOS blocking screen recording explains where to allow it", async () => {
    const env = makeEnv({ platform: { mac: true, desktopApp: true } });
    env.mediaDevices.getDisplayMedia = vi.fn(async () => {
      throw Object.assign(new Error("Permission denied by system"), { name: "NotAllowedError" });
    });
    const error = (await ScreenRecorder.start(options, env).catch(
      (e: unknown) => e,
    )) as CaptureError;
    expect(error.problem.kind).toBe("denied");
    expect(error.problem.message).toContain("System Settings");
  });

  it("camera and microphone refused: records the screen anyway, says so", async () => {
    const env = makeEnv();
    env.mediaDevices.getUserMedia = vi.fn(async () => {
      throw Object.assign(new Error(""), { name: "NotAllowedError" });
    });
    const warnings: string[] = [];
    const recorder = await ScreenRecorder.start(options, env, {
      onWarning: (m) => warnings.push(m),
    });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("camera");
    expect(warnings[1]).toContain("microphone");
    expect(recorder.hasVoice).toBe(false);
    expect(recorder.hasMicrophone).toBe(false);
    expect(recorder.cameraStream).toBeNull();
    expect(FakeRecorder.instances[0]!.stream.getTracks()).toHaveLength(1);
  });

  it("no canvas (old engine): screen only, with a warning", async () => {
    const env = makeEnv({ createCanvas: () => null });
    const warnings: string[] = [];
    await ScreenRecorder.start(options, env, { onWarning: (m) => warnings.push(m) });
    expect(warnings[0]).toContain("camera circle");
    expect(env.camera.getTracks()[0]!.stopped).toBe(true);
  });

  it("a recorder failing to start releases the screen and the devices", async () => {
    const env = makeEnv({
      MediaRecorder: class {
        static isTypeSupported() {
          return false;
        }
        constructor() {
          throw new Error("no encoder");
        }
      } as unknown as RecorderEnv["MediaRecorder"],
    });
    const error = (await ScreenRecorder.start(options, env).catch(
      (e: unknown) => e,
    )) as CaptureError;
    expect(error.problem.message).toContain("no encoder");
    expect(env.screen.getTracks()[0]!.stopped).toBe(true);
    expect(env.mic.getTracks()[0]!.stopped).toBe(true);
    expect(tickerStopped).toBe(true);
  });
});

describe("recording", () => {
  it("time excludes pauses; pause/resume reach both recorders", async () => {
    const recorder = await ScreenRecorder.start(options, makeEnv());
    clock += 5000;
    recorder.pause();
    expect(FakeRecorder.instances.every((r) => r.state === "paused")).toBe(true);
    clock += 60_000;
    expect(recorder.elapsedMs()).toBe(5000);
    recorder.resume();
    clock += 2000;
    expect(recorder.elapsedMs()).toBe(7000);
    expect(FakeRecorder.instances.every((r) => r.state === "recording")).toBe(true);
  });

  it("stop hands over the video and the agent copy and frees everything", async () => {
    const env = makeEnv();
    const recorder = await ScreenRecorder.start(options, env);
    FakeRecorder.instances[0]!.emit(1000);
    FakeRecorder.instances[1]!.emit(100);
    clock += 3000;
    const result = await recorder.stop();
    expect(result.blob.size).toBe(1010);
    expect(result.mimeType).toBe("video/webm");
    expect(result.agentParts.map((part) => part.blob.size)).toEqual([110]);
    expect(result.agentParts[0]!.durationMs).toBe(3000);
    expect(result.agentCopyMimeType).toBe("video/webm");
    expect(result.durationMs).toBe(3000);
    expect(result.width).toBe(1920);
    expect(result.hasCamera).toBe(true);
    expect(env.screen.getTracks()[0]!.stopped).toBe(true);
    expect(env.camera.getTracks()[0]!.stopped).toBe(true);
    expect(env.mic.getTracks()[0]!.stopped).toBe(true);
    expect(tickerStopped).toBe(true);
    // A second stop is the same result.
    expect(await recorder.stop()).toBe(result);
  });

  it("a recorder that never says it stopped doesn't hold what was recorded", async () => {
    vi.useFakeTimers();
    try {
      const recorder = await ScreenRecorder.start(options, makeEnv());
      const [main, agent] = FakeRecorder.instances;
      main!.emit(1000);
      agent!.stop = () => undefined;
      let result: Awaited<ReturnType<typeof recorder.stop>> | null = null;
      void recorder.stop().then((done) => (result = done));
      await vi.advanceTimersByTimeAsync(9_000);
      expect(result).toBeNull();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(result!.blob.size).toBe(1010);
      expect(tickerStopped).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the agent copy is cut into 5-minute parts, each its own file; pauses don't count", async () => {
    const recorder = await ScreenRecorder.start(options, makeEnv());
    // [0] main, [1] agent part 1, [2] standalone raw camera track.
    expect(FakeRecorder.instances).toHaveLength(3);
    FakeRecorder.instances[1]!.emit(100);
    clock += 4 * 60_000;
    recorder.tick();
    expect(FakeRecorder.instances).toHaveLength(3);
    // A pause doesn't move a part on.
    recorder.pause();
    clock += 10 * 60_000;
    recorder.tick();
    expect(FakeRecorder.instances).toHaveLength(3);
    recorder.resume();
    clock += 60_000;
    recorder.tick();
    // At 5:00 of recording time the first part is closed and a new one opens.
    expect(FakeRecorder.instances).toHaveLength(4);
    expect(FakeRecorder.instances[1]!.state).toBe("inactive");
    expect(FakeRecorder.instances[3]!.state).toBe("recording");
    // The main video and raw camera track stay one continuous piece all along.
    expect(FakeRecorder.instances[0]!.state).toBe("recording");
    expect(FakeRecorder.instances[2]!.state).toBe("recording");
    FakeRecorder.instances[3]!.emit(50);
    clock += 90_000;
    const result = await recorder.stop();
    expect(result.durationMs).toBe(5 * 60_000 + 90_000);
    expect(result.agentParts.map((part) => part.durationMs)).toEqual([5 * 60_000, 90_000]);
    expect(result.agentParts.map((part) => part.blob.size)).toEqual([110, 60]);
    expect(result.cameraBlob).not.toBeNull();
  });

  it("with the agent: a part ends in a pause of speech, and never later than 45 s", async () => {
    let quiet = false;
    const recorder = await ScreenRecorder.start(
      { ...options, camera: false, sendWhileRecording: true },
      makeEnv({ listenForQuiet: () => ({ quiet: () => quiet, close: () => undefined }) }),
    );
    const parts = () => FakeRecorder.instances.length;
    const first = parts();
    clock += 26_000;
    recorder.tick();
    expect(parts()).toBe(first); // long enough, but mid-word
    quiet = true;
    clock += 1_000;
    recorder.tick();
    expect(parts()).toBe(first + 1);
    quiet = false;
    clock += 44_000;
    recorder.tick();
    expect(parts()).toBe(first + 1);
    clock += 1_000;
    recorder.tick();
    expect(parts()).toBe(first + 2); // no pause at all: cut anyway
    const result = await recorder.stop();
    expect(result.agentParts.map((part) => part.durationMs)).toEqual([27_000, 45_000, 0]);
  });

  it("captures a standalone 3rd MediaRecorder on the raw uncropped 1280x720 camera stream", async () => {
    const env = makeEnv();
    const recorder = await ScreenRecorder.start(options, env);
    expect(env.mediaDevices.getUserMedia).toHaveBeenCalledWith({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
      audio: false,
    });
    expect(FakeRecorder.instances).toHaveLength(3);
    const rawCam = FakeRecorder.instances[2]!;
    expect(rawCam.stream.getVideoTracks()[0]!.label).toBe("camera-clone");
    expect(rawCam.stream.getAudioTracks()[0]!.label).toBe("mic-clone");
    rawCam.emit(500);
    const result = await recorder.stop();
    expect(result.mode).toBe("screen");
    expect(result.startedAtIso).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(result.cameraBlob?.size).toBe(510);
    expect(result.cameraMimeType).toBe("video/webm");
  });

  it("omits the 3rd recorder when separateCameraTrack is false", async () => {
    const env = makeEnv();
    const recorder = await ScreenRecorder.start({ ...options, separateCameraTrack: false }, env);
    expect(FakeRecorder.instances).toHaveLength(2);
    const result = await recorder.stop();
    expect(result.cameraBlob).toBeNull();
    expect(result.cameraMimeType).toBeNull();
  });

  it("camera-only mode skips getDisplayMedia and records 1280x720 camera + mic directly", async () => {
    const env = makeEnv();
    const ended = vi.fn();
    const recorder = await ScreenRecorder.start(
      { source: "camera", camera: true, microphone: true },
      env,
      { onSourceEnded: ended },
    );
    expect(env.mediaDevices.getDisplayMedia).not.toHaveBeenCalled();
    expect(env.mediaDevices.getUserMedia).toHaveBeenCalledWith({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
      audio: false,
    });
    // [0] main camera+mic, [1] small agent copy; no duplicate 3rd recorder.
    expect(FakeRecorder.instances).toHaveLength(2);
    expect(FakeRecorder.instances[0]!.stream.getVideoTracks()[0]!.label).toBe("camera");
    expect(FakeRecorder.instances[0]!.stream.getAudioTracks()[0]!.label).toBe("mic");
    expect(recorder.mode).toBe("camera");
    expect(recorder.cameraStream).toBe(env.camera);

    env.camera.getTracks()[0]!.end();
    expect(ended).toHaveBeenCalledTimes(1);

    FakeRecorder.instances[0]!.emit(800);
    const result = await recorder.stop();
    expect(result.mode).toBe("camera");
    expect(result.blob.size).toBe(810);
    expect(result.cameraBlob).toBeNull();
    expect(result.hasCamera).toBe(true);
    expect(result.hasVoice).toBe(true);
  });

  it("camera-only mode throws CaptureError if camera permission is denied", async () => {
    const env = makeEnv();
    env.mediaDevices.getUserMedia = vi.fn(async () => {
      throw Object.assign(new Error("Denied"), { name: "NotAllowedError" });
    });
    const error = await ScreenRecorder.start(
      { source: "camera", camera: true, microphone: true },
      env,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CaptureError);
    expect((error as CaptureError).problem.kind).toBe("denied");
    expect((error as CaptureError).problem.message).not.toContain("goes on without it");
  });

  it("the browser's 'Stop sharing' tells the app", async () => {
    const env = makeEnv();
    const ended = vi.fn();
    await ScreenRecorder.start(options, env, { onSourceEnded: ended });
    env.screen.getTracks()[0]!.end();
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it("cancel throws it all away", async () => {
    const env = makeEnv();
    const recorder = await ScreenRecorder.start(options, env);
    recorder.cancel();
    expect(recorder.state).toBe("stopped");
    expect(FakeRecorder.instances.every((r) => r.state === "inactive")).toBe(true);
    expect(env.screen.getTracks()[0]!.stopped).toBe(true);
  });
});

describe("second by second (28.10): pointer, click rings, key frames", () => {
  function trackedEnv() {
    let onSample: ((sample: import("./agentView").PointerSample) => void) | null = null;
    let tick: (() => void) | null = null;
    let lumaValue = 10;
    const drawn: string[] = [];
    const context = {
      drawImage: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(() => drawn.push("arc")),
      closePath: vi.fn(),
      clip: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(() => drawn.push("fill")),
      moveTo: vi.fn(() => drawn.push("pointer")),
      lineTo: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(32 * 18 * 4).fill(lumaValue) })),
      lineWidth: 0,
      strokeStyle: "",
      fillStyle: "",
    };
    const canvasTracks: FakeTrack[] = [];
    const env = makeEnv({
      screen: new FakeStream([
        new FakeTrack("video", "screen", {
          width: 1440,
          height: 820,
          displaySurface: "browser",
        } as MediaTrackSettings),
      ]),
      createCanvas: () => {
        const track = new FakeTrack("video", `canvas-${canvasTracks.length}`);
        canvasTracks.push(track);
        return {
          width: 0,
          height: 0,
          getContext: () => context,
          captureStream: () => new FakeStream([track]),
        } as unknown as HTMLCanvasElement;
      },
      createTicker: (_fps, onTick) => {
        tick = onTick;
        return { stop: () => void (tickerStopped = true) };
      },
      subscribePointer: (handler) => {
        onSample = handler;
        return () => void (onSample = null);
      },
      viewport: () => ({
        innerWidth: 1440,
        innerHeight: 820,
        outerWidth: 1440,
        outerHeight: 900,
        screenWidth: 1440,
        screenHeight: 900,
        screenLeft: 0,
        screenTop: 0,
      }),
      encodeJpeg: async () => new Blob(["jpeg"], { type: "image/jpeg" }),
    });
    return {
      env,
      drawn,
      sample: (kind: "click" | "move", clientX: number, clientY: number) =>
        onSample?.({ kind, clientX, clientY, screenX: clientX, screenY: clientY + 80 }),
      ticks: (n: number, msEach = 33) => {
        for (let i = 0; i < n; i += 1) {
          clock += msEach;
          tick?.();
        }
      },
      setLuma: (value: number) => void (lumaValue = value),
      subscribed: () => onSample !== null,
    };
  }

  it("composites even without the camera; the agent copy is Work's small canvas", async () => {
    const t = trackedEnv();
    await ScreenRecorder.start({ ...options, camera: false }, t.env);
    const [main, agent] = FakeRecorder.instances;
    expect(main!.stream.getVideoTracks()[0]!.label).toBe("canvas-0");
    expect(agent!.stream.getVideoTracks()[0]!.label).toBe("canvas-1");
  });

  it("clicks and moves land on the frame; a click gets a ring and a key frame", async () => {
    const t = trackedEnv();
    const recorder = await ScreenRecorder.start({ ...options, camera: false }, t.env);
    t.ticks(30); // 1 s: the first picture
    t.sample("move", 720, 410);
    t.sample("click", 1080, 205);
    t.ticks(15);
    expect(t.drawn).toContain("arc");
    expect(t.drawn).toContain("pointer");
    const result = await recorder.stop();
    expect(result.events.filter((e) => e.kind !== "scene")).toEqual([
      { t: 990, kind: "move", x: 0.5, y: 0.5 },
      { t: 990, kind: "click", x: 0.75, y: 0.25 },
    ]);
    expect(result.keyFrames.map((frame) => frame.reason)).toEqual(["start", "click"]);
    expect(result.keyFrames[1]!.t).toBeGreaterThanOrEqual(990 + 250);
    expect(t.subscribed()).toBe(false);
  });

  it("a new screen is noticed (twice a second) and pictured after it settles", async () => {
    const t = trackedEnv();
    const recorder = await ScreenRecorder.start({ ...options, camera: false }, t.env);
    t.ticks(30);
    t.setLuma(200);
    t.ticks(60);
    const result = await recorder.stop();
    expect(result.events.some((e) => e.kind === "scene")).toBe(true);
    expect(result.keyFrames.map((frame) => frame.reason)).toEqual(["start", "scene"]);
  });

  it("paused: nothing is tracked", async () => {
    const t = trackedEnv();
    const recorder = await ScreenRecorder.start({ ...options, camera: false }, t.env);
    recorder.pause();
    t.sample("click", 10, 10);
    const result = await recorder.stop();
    expect(result.events).toEqual([]);
  });
});
