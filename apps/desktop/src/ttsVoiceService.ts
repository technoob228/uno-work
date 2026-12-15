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

import { SpeechPhraseChunker } from "./ttsSpeechNormalizer.ts";

const DEFAULT_ELEVENLABS_MODEL_ID = "eleven_flash_v2_5";
/**
 * Curated default premade ElevenLabs voices (verified in account, all
 * multilingual on `eleven_flash_v2_5` so one voice handles both Russian and
 * English seamlessly):
 * - Sarah (`EXAVITQu4vr4xnSDxMaL`) — crisp, natural female voice (default)
 * - Eric (`cjVigY5qzO86Huf0OWal`) — smooth conversational male voice
 * - Brian (`nPczCjzI2devNBz1zQrb`) — deep, resonant male assistant voice
 */
export const DEFAULT_ELEVENLABS_VOICE_ID = "EXAVITQu4vr4xnSDxMaL";
const ELEVENLABS_SAMPLE_RATE = 24_000;
/** Cap spoken audio on long replies to the first 2–3 sentences; the rest stays visible as text. */
export const MAX_SPOKEN_SENTENCES = 3;
export const MAX_SPOKEN_CHARS = 320;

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
  readonly getPreferredVoiceId?: () => string;
  readonly emitAudioChunk: (event: DesktopTtsAudioChunkEvent) => void;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
}

export interface TtsVoiceService {
  readonly getStatus: () => {
    readonly preferredProvider: DesktopTtsProviderId;
    readonly activeProvider: "elevenlabs" | "system";
    readonly elevenLabsConfigured: boolean;
    readonly voiceId: string;
  };
  readonly startStream: () => string;
  readonly pushDelta: (sessionId: string, delta: string) => void;
  readonly finishStream: (sessionId: string) => void;
  readonly speakOnce: (text: string) => boolean;
  readonly stop: () => void;
  readonly dispose: () => void;
}

/** Reads a single key from a `.env` file without logging or exposing secrets. */
export function readEnvValueFromDotenvFile(filePath: string, keyName: string): string {
  try {
    if (!filePath || !FS.existsSync(filePath)) return "";
    const content = FS.readFileSync(filePath, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const stripped = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
      const eqIdx = stripped.indexOf("=");
      if (eqIdx <= 0) continue;
      const k = stripped.slice(0, eqIdx).trim();
      if (k !== keyName) continue;
      let val = stripped.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1).trim();
      } else {
        const hashIdx = val.indexOf(" #");
        if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
      }
      if (val) return val;
    }
  } catch {
    // ignore unreadable .env file
  }
  return "";
}

function readElevenLabsConfig(
  userDataDir: string,
  preferredVoiceId?: string,
): ResolvedElevenLabsConfig | null {
  const chosenVoice = (fallback?: string) =>
    preferredVoiceId?.trim() ||
    fallback ||
    process.env["ELEVENLABS_VOICE_ID"]?.trim() ||
    DEFAULT_ELEVENLABS_VOICE_ID;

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
          voiceId: chosenVoice(
            typeof parsed.voiceId === "string" && parsed.voiceId.trim()
              ? parsed.voiceId.trim()
              : undefined,
          ),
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

  const envFile = process.env["UNO_WORK_TTS_ENV_FILE"]?.trim() || "";
  const envKey =
    process.env["ELEVENLABS_API_KEY"]?.trim() ||
    (envFile ? readEnvValueFromDotenvFile(envFile, "ELEVENLABS_API_KEY") : "");
  if (!envKey) return null;
  const envVoice =
    process.env["ELEVENLABS_VOICE_ID"]?.trim() ||
    (envFile ? readEnvValueFromDotenvFile(envFile, "ELEVENLABS_VOICE_ID") : "");
  const envModel =
    process.env["ELEVENLABS_MODEL_ID"]?.trim() ||
    (envFile ? readEnvValueFromDotenvFile(envFile, "ELEVENLABS_MODEL_ID") : "");
  return {
    apiKey: envKey,
    voiceId: chosenVoice(envVoice || undefined),
    modelId: envModel || DEFAULT_ELEVENLABS_MODEL_ID,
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
  readonly onFirstAudio?: () => void;
  readonly onFinal?: () => void;
}): TtsProviderSession {
  const { sessionId, config, emitAudioChunk, log, onFallback, onFirstAudio, onFinal } = input;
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
    const safeReason = reason.replaceAll(config.apiKey, "[redacted]").slice(0, 120);
    log("[desktop] elevenlabs tts fallback to system voice", { reason: safeReason });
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
          if (!receivedAnyAudio) {
            receivedAnyAudio = true;
            onFirstAudio?.();
          }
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
          onFinal?.();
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

interface ActiveSessionStats {
  readonly sessionId: string;
  providerId: "elevenlabs" | "system";
  readonly modelId: string;
  readonly voiceId: string;
  charsSpoken: number;
  sentencesSpoken: number;
  truncated: boolean;
  providerFinished: boolean;
  usageLogged: boolean;
  firstPhraseSentAtMs: number | null;
  firstAudioAtMs: number | null;
}

export function createTtsVoiceService(deps: TtsVoiceServiceDeps): TtsVoiceService {
  let activeSessionId: string | null = null;
  let activeChunker: SpeechPhraseChunker | null = null;
  let activeProviderSession: TtsProviderSession | null = null;
  let activeStats: ActiveSessionStats | null = null;

  function logSessionUsage(stats: ActiveSessionStats | null): void {
    if (!stats || stats.usageLogged || stats.charsSpoken <= 0) return;
    stats.usageLogged = true;
    const ttfaMs =
      stats.firstAudioAtMs !== null && stats.firstPhraseSentAtMs !== null
        ? Math.max(0, stats.firstAudioAtMs - stats.firstPhraseSentAtMs)
        : null;
    deps.log("[desktop] tts reply usage", {
      provider: stats.providerId,
      modelId: stats.providerId === "elevenlabs" ? stats.modelId : "macos-say",
      voiceId: stats.providerId === "elevenlabs" ? stats.voiceId : "system",
      charsSpoken: stats.charsSpoken,
      sentencesSpoken: stats.sentencesSpoken,
      truncated: stats.truncated,
      ttfaMs,
    });
  }

  function pushCappedPhrase(phrase: string): void {
    if (!activeProviderSession || !activeStats || !phrase.trim()) return;
    const clean = phrase.trim();
    if (activeStats.providerFinished) {
      activeStats.truncated = true;
      return;
    }
    const overSentenceCap = activeStats.sentencesSpoken >= MAX_SPOKEN_SENTENCES;
    const overCharCap =
      activeStats.sentencesSpoken >= 1 && activeStats.charsSpoken + clean.length > MAX_SPOKEN_CHARS;
    if (overSentenceCap || overCharCap) {
      activeStats.truncated = true;
      activeStats.providerFinished = true;
      activeProviderSession.finish();
      return;
    }
    const capped =
      activeStats.sentencesSpoken === 0 && clean.length > MAX_SPOKEN_CHARS
        ? `${clean.slice(0, MAX_SPOKEN_CHARS).replace(/\s+\S*$/, "")}.`
        : clean;
    if (capped.length < clean.length) {
      activeStats.truncated = true;
    }
    if (activeStats.firstPhraseSentAtMs === null) {
      activeStats.firstPhraseSentAtMs = Date.now();
    }
    activeStats.sentencesSpoken += 1;
    activeStats.charsSpoken += capped.length;
    activeProviderSession.pushPhrase(capped);
    if (activeStats.truncated) {
      activeStats.providerFinished = true;
      activeProviderSession.finish();
    }
  }

  function resolveProvider(): {
    readonly preferred: DesktopTtsProviderId;
    readonly elevenLabs: ResolvedElevenLabsConfig | null;
    readonly active: "elevenlabs" | "system";
    readonly voiceId: string;
  } {
    const preferred = deps.getPreferredProvider();
    const preferredVoice = deps.getPreferredVoiceId?.() ?? "";
    const elevenLabs = readElevenLabsConfig(deps.userDataDir, preferredVoice);
    const active: "elevenlabs" | "system" =
      preferred === "system" ? "system" : elevenLabs ? "elevenlabs" : "system";
    const voiceId = elevenLabs?.voiceId ?? (preferredVoice.trim() || DEFAULT_ELEVENLABS_VOICE_ID);
    return { preferred, elevenLabs, active, voiceId };
  }

  function stop(): void {
    logSessionUsage(activeStats);
    activeSessionId = null;
    activeChunker = null;
    activeStats = null;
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
    const { elevenLabs, active, voiceId } = resolveProvider();
    const stats: ActiveSessionStats = {
      sessionId,
      providerId: active,
      modelId: elevenLabs?.modelId ?? DEFAULT_ELEVENLABS_MODEL_ID,
      voiceId,
      charsSpoken: 0,
      sentencesSpoken: 0,
      truncated: false,
      providerFinished: false,
      usageLogged: false,
      firstPhraseSentAtMs: null,
      firstAudioAtMs: null,
    };
    activeStats = stats;

    if (active === "elevenlabs" && elevenLabs) {
      activeProviderSession = createElevenLabsSession({
        sessionId,
        config: elevenLabs,
        emitAudioChunk: deps.emitAudioChunk,
        log: deps.log,
        onFirstAudio: () => {
          if (stats.firstAudioAtMs === null) {
            stats.firstAudioAtMs = Date.now();
          }
        },
        onFinal: () => {
          logSessionUsage(stats);
        },
        onFallback: (pendingPhrases, wasFinished) => {
          if (activeSessionId !== sessionId) return;
          stats.providerId = "system";
          const fallback = createSystemVoiceSession(() => logSessionUsage(stats));
          activeProviderSession = fallback;
          for (const phrase of pendingPhrases) {
            fallback.pushPhrase(phrase);
          }
          if (wasFinished) fallback.finish();
        },
      });
    } else {
      activeProviderSession = createSystemVoiceSession(() => logSessionUsage(stats));
    }
    return sessionId;
  }

  function pushDelta(sessionId: string, delta: string): void {
    if (!sessionId || activeSessionId !== sessionId || !activeChunker || !activeProviderSession) {
      return;
    }
    for (const phrase of activeChunker.push(delta)) {
      pushCappedPhrase(phrase);
    }
  }

  function finishStream(sessionId: string): void {
    if (
      !sessionId ||
      activeSessionId !== sessionId ||
      !activeChunker ||
      !activeProviderSession ||
      !activeStats
    ) {
      return;
    }
    const tail = activeChunker.flush();
    if (tail) {
      pushCappedPhrase(tail);
    }
    if (!activeStats.providerFinished) {
      activeStats.providerFinished = true;
      activeProviderSession.finish();
    }
  }

  function speakOnce(text: string): boolean {
    if (!text || !text.trim()) return false;
    const sessionId = startStream();
    pushDelta(sessionId, text);
    finishStream(sessionId);
    if (!activeStats || activeStats.charsSpoken === 0) {
      stop();
      return false;
    }
    return true;
  }

  return {
    getStatus: () => {
      const { preferred, elevenLabs, active, voiceId } = resolveProvider();
      return {
        preferredProvider: preferred,
        activeProvider: active,
        elevenLabsConfigured: Boolean(elevenLabs),
        voiceId,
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
