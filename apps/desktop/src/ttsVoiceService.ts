/**
 * Unified streaming TTS VoiceProvider service for Uno Work Quick Bar.
 *
 * Supports:
 * - `elevenlabs` — real-time WebSocket input streaming (`eleven_flash_v2_5`,
 *   `pcm_24000`, ~150 ms TTFB, natural Russian + mixed RU/EN code-switching).
 * - `system` — offline macOS `say` fallback with sequential phrase queue.
 *
 * Credentials are read ONLY from `UNO_WORK_TTS_CONFIG_FILE` (0600 JSON file
 * outside the repo), `<userData>/tts-provider.json`, or `ELEVENLABS_API_KEY`
 * env var — never in source code, never logged, never exposed to the renderer.
 *
 * @module ttsVoiceService
 */
import * as ChildProcess from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
import type { DesktopTtsAudioChunkEvent, DesktopTtsProviderId } from "@t3tools/contracts";

import { normalizeTextForSpeech, SpeechPhraseChunker } from "./ttsSpeechNormalizer.ts";

const DEFAULT_ELEVENLABS_MODEL_ID = "eleven_flash_v2_5";
/** Multilingual ElevenLabs voice (Sarah — crisp neutral voice supporting RU + mixed RU/EN). */
const DEFAULT_ELEVENLABS_VOICE_ID = "EXAVITQu4vr4xnSDxMaL";
const ELEVENLABS_SAMPLE_RATE = 24_000;

interface ResolvedElevenLabsConfig {
  readonly apiKey: string;
  readonly voiceId: string;
  readonly modelId: string;
}

interface TtsProviderSession {
  readonly providerId: "elevenlabs" | "system";
  readonly pushPhrase: (phrase: string) => void;
  readonly finish: () => void;
  readonly stop: () => void;
}

export interface TtsVoiceServiceDeps {
  readonly userDataDir: string;
  readonly getPreferredProvider: () => DesktopTtsProviderId;
  readonly emitAudioChunk: (event: DesktopTtsAudioChunkEvent) => void;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
}

export interface TtsVoiceService {
  readonly getStatus: () => {
    readonly preferredProvider: DesktopTtsProviderId;
    readonly activeProvider: "elevenlabs" | "system";
    readonly elevenLabsConfigured: boolean;
  };
  readonly startStream: () => string;
  readonly pushDelta: (sessionId: string, delta: string) => void;
  readonly finishStream: (sessionId: string) => void;
  readonly speakOnce: (text: string) => boolean;
  readonly stop: () => void;
  readonly dispose: () => void;
}

function readElevenLabsConfig(userDataDir: string): ResolvedElevenLabsConfig | null {
  const candidates = [
    process.env["UNO_WORK_TTS_CONFIG_FILE"]?.trim() || "",
    Path.join(userDataDir, "tts-provider.json"),
  ].filter(Boolean);

  for (const filePath of candidates) {
    try {
      if (!FS.existsSync(filePath)) continue;
      const parsed = JSON.parse(FS.readFileSync(filePath, "utf8")) as {
        apiKey?: unknown;
        elevenLabsApiKey?: unknown;
        voiceId?: unknown;
        modelId?: unknown;
      };
      const apiKey =
        typeof parsed.apiKey === "string" && parsed.apiKey.trim()
          ? parsed.apiKey.trim()
          : typeof parsed.elevenLabsApiKey === "string" && parsed.elevenLabsApiKey.trim()
            ? parsed.elevenLabsApiKey.trim()
            : "";
      if (apiKey) {
        return {
          apiKey,
          voiceId:
            typeof parsed.voiceId === "string" && parsed.voiceId.trim()
              ? parsed.voiceId.trim()
              : process.env["ELEVENLABS_VOICE_ID"]?.trim() || DEFAULT_ELEVENLABS_VOICE_ID,
          modelId:
            typeof parsed.modelId === "string" && parsed.modelId.trim()
              ? parsed.modelId.trim()
              : process.env["ELEVENLABS_MODEL_ID"]?.trim() || DEFAULT_ELEVENLABS_MODEL_ID,
        };
      }
    } catch {
      // ignore malformed config file
    }
  }

  const envKey = process.env["ELEVENLABS_API_KEY"]?.trim() ?? "";
  if (!envKey) return null;
  return {
    apiKey: envKey,
    voiceId: process.env["ELEVENLABS_VOICE_ID"]?.trim() || DEFAULT_ELEVENLABS_VOICE_ID,
    modelId: process.env["ELEVENLABS_MODEL_ID"]?.trim() || DEFAULT_ELEVENLABS_MODEL_ID,
  };
}

function createSystemVoiceSession(
  onFinished?: () => void,
): TtsProviderSession {
  const queue: string[] = [];
  let child: ChildProcess.ChildProcess | null = null;
  let stopped = false;
  let finishedInput = false;

  const pump = () => {
    if (stopped || child !== null) return;
    const next = queue.shift();
    if (!next) {
      if (finishedInput) onFinished?.();
      return;
    }
    if (process.platform !== "darwin") {
      pump();
      return;
    }
    try {
      const proc = ChildProcess.spawn("say", [next], { stdio: "ignore" });
      child = proc;
      proc.on("exit", () => {
        if (child === proc) child = null;
        pump();
      });
      proc.on("error", () => {
        if (child === proc) child = null;
        pump();
      });
    } catch {
      child = null;
      pump();
    }
  };

  return {
    providerId: "system",
    pushPhrase: (phrase) => {
      if (stopped || !phrase.trim()) return;
      queue.push(phrase.trim());
      pump();
    },
    finish: () => {
      finishedInput = true;
      if (child === null && queue.length === 0) {
        onFinished?.();
      }
    },
    stop: () => {
      stopped = true;
      queue.length = 0;
      if (child && !child.killed) {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
      child = null;
    },
  };
}

function createElevenLabsSession(input: {
  readonly sessionId: string;
  readonly config: ResolvedElevenLabsConfig;
  readonly emitAudioChunk: (event: DesktopTtsAudioChunkEvent) => void;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
  readonly onFallback: (pendingPhrases: readonly string[], inputFinished: boolean) => void;
}): TtsProviderSession {
  const { sessionId, config, emitAudioChunk, log, onFallback } = input;
  const pendingPhrases: string[] = [];
  const sentPhrases: string[] = [];
  let ws: WebSocket | null = null;
  let open = false;
  let receivedAnyAudio = false;
  let inputFinished = false;
  let stopped = false;
  let fellBack = false;

  const triggerFallback = (reason: string) => {
    if (stopped || fellBack || receivedAnyAudio) return;
    fellBack = true;
    log("[desktop] elevenlabs tts fallback to system voice", { reason });
    try {
      ws?.close();
    } catch {
      // ignore
    }
    ws = null;
    onFallback([...sentPhrases, ...pendingPhrases], inputFinished);
  };

  const flushPending = () => {
    if (!ws || !open || stopped || fellBack) return;
    while (pendingPhrases.length > 0) {
      const phrase = pendingPhrases.shift()!;
      sentPhrases.push(phrase);
      try {
        ws.send(
          JSON.stringify({
            text: `${phrase} `,
            try_trigger_generation: true,
          }),
        );
      } catch {
        triggerFallback("send-failed");
        return;
      }
    }
    if (inputFinished) {
      try {
        ws.send(JSON.stringify({ text: "" }));
      } catch {
        // ignore
      }
    }
  };

  try {
    const url =
      `wss://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(config.voiceId)}/stream-input` +
      `?model_id=${encodeURIComponent(config.modelId)}` +
      `&output_format=pcm_${ELEVENLABS_SAMPLE_RATE}&optimize_streaming_latency=3`;
    const socket = new WebSocket(url);
    ws = socket;

    socket.addEventListener("open", () => {
      if (stopped || fellBack) {
        socket.close();
        return;
      }
      open = true;
      try {
        socket.send(
          JSON.stringify({
            text: " ",
            voice_settings: {
              stability: 0.5,
              similarity_boost: 0.75,
              use_speaker_boost: true,
            },
            generation_config: {
              chunk_length_schedule: [80, 120, 180, 240],
            },
            xi_api_key: config.apiKey,
          }),
        );
        flushPending();
      } catch {
        triggerFallback("init-send-failed");
      }
    });

    socket.addEventListener("message", (event) => {
      if (stopped || fellBack) return;
      try {
        const parsed = JSON.parse(String(event.data)) as {
          audio?: string | null;
          isFinal?: boolean;
          error?: string;
        };
        if (parsed.error) {
          triggerFallback(parsed.error);
          return;
        }
        if (typeof parsed.audio === "string" && parsed.audio.length > 0) {
          receivedAnyAudio = true;
          emitAudioChunk({
            sessionId,
            pcmBase64: parsed.audio,
            sampleRate: ELEVENLABS_SAMPLE_RATE,
            isFinal: false,
          });
        }
        if (parsed.isFinal) {
          emitAudioChunk({
            sessionId,
            pcmBase64: "",
            sampleRate: ELEVENLABS_SAMPLE_RATE,
            isFinal: true,
          });
        }
      } catch {
        // ignore non-JSON frame
      }
    });

    socket.addEventListener("error", () => {
      triggerFallback("ws-error");
    });

    socket.addEventListener("close", (ev) => {
      if (!stopped && !fellBack && !receivedAnyAudio && ev.code !== 1000) {
        triggerFallback(`ws-close-${ev.code}`);
      }
    });
  } catch {
    triggerFallback("ws-init-throw");
  }

  return {
    providerId: "elevenlabs",
    pushPhrase: (phrase) => {
      if (stopped || fellBack || !phrase.trim()) return;
      pendingPhrases.push(phrase.trim());
      flushPending();
    },
    finish: () => {
      if (stopped || fellBack) return;
      inputFinished = true;
      flushPending();
    },
    stop: () => {
      stopped = true;
      pendingPhrases.length = 0;
      try {
        ws?.close();
      } catch {
        // ignore
      }
      ws = null;
    },
  };
}

export function createTtsVoiceService(deps: TtsVoiceServiceDeps): TtsVoiceService {
  let activeSessionId: string | null = null;
  let activeChunker: SpeechPhraseChunker | null = null;
  let activeProviderSession: TtsProviderSession | null = null;

  function resolveProvider(): {
    readonly preferred: DesktopTtsProviderId;
    readonly elevenLabs: ResolvedElevenLabsConfig | null;
    readonly active: "elevenlabs" | "system";
  } {
    const preferred = deps.getPreferredProvider();
    const elevenLabs = readElevenLabsConfig(deps.userDataDir);
    const active: "elevenlabs" | "system" =
      preferred === "system" ? "system" : elevenLabs ? "elevenlabs" : "system";
    return { preferred, elevenLabs, active };
  }

  function stop(): void {
    activeSessionId = null;
    activeChunker = null;
    if (activeProviderSession) {
      activeProviderSession.stop();
      activeProviderSession = null;
    }
  }

  function startStream(): string {
    stop();
    const sessionId = `tts-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    activeSessionId = sessionId;
    activeChunker = new SpeechPhraseChunker();
    const { elevenLabs, active } = resolveProvider();

    if (active === "elevenlabs" && elevenLabs) {
      activeProviderSession = createElevenLabsSession({
        sessionId,
        config: elevenLabs,
        emitAudioChunk: deps.emitAudioChunk,
        log: deps.log,
        onFallback: (pendingPhrases, wasFinished) => {
          if (activeSessionId !== sessionId) return;
          const fallback = createSystemVoiceSession();
          activeProviderSession = fallback;
          for (const phrase of pendingPhrases) {
            fallback.pushPhrase(phrase);
          }
          if (wasFinished) fallback.finish();
        },
      });
    } else {
      activeProviderSession = createSystemVoiceSession();
    }
    return sessionId;
  }

  function pushDelta(sessionId: string, delta: string): void {
    if (!sessionId || activeSessionId !== sessionId || !activeChunker || !activeProviderSession) {
      return;
    }
    for (const phrase of activeChunker.push(delta)) {
      activeProviderSession.pushPhrase(phrase);
    }
  }

  function finishStream(sessionId: string): void {
    if (!sessionId || activeSessionId !== sessionId || !activeChunker || !activeProviderSession) {
      return;
    }
    const tail = activeChunker.flush();
    if (tail) {
      activeProviderSession.pushPhrase(tail);
    }
    activeProviderSession.finish();
  }

  function speakOnce(text: string): boolean {
    const spoken = normalizeTextForSpeech(text);
    if (!spoken) return false;
    const sessionId = startStream();
    activeProviderSession?.pushPhrase(spoken);
    activeProviderSession?.finish();
    return Boolean(sessionId);
  }

  return {
    getStatus: () => {
      const { preferred, elevenLabs, active } = resolveProvider();
      return {
        preferredProvider: preferred,
        activeProvider: active,
        elevenLabsConfigured: Boolean(elevenLabs),
      };
    },
    startStream,
    pushDelta,
    finishStream,
    speakOnce,
    stop,
    dispose: stop,
  };
}
