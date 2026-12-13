"use client";

import * as React from "react";
import { App as CapApp } from "@capacitor/app";
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import {
  ensureMicrophonePermission,
  isNativeAndroidRuntime,
  openAndroidAppSettings,
  subscribePermissionResumeRefresh,
} from "./permissions.ts";

export type VoiceLanguageId = "en-IN" | "hi-IN" | "hinglish" | "as-IN";

export interface VoiceLanguageOption {
  id: VoiceLanguageId;
  label: string;
  androidLocale: string;
}

export const VOICE_LANGUAGE_OPTIONS: VoiceLanguageOption[] = [
  { id: "en-IN", label: "English (India)", androidLocale: "en-IN" },
  { id: "hi-IN", label: "Hindi", androidLocale: "hi-IN" },
  { id: "hinglish", label: "Hinglish", androidLocale: "en-IN" },
  { id: "as-IN", label: "Assamese", androidLocale: "as-IN" },
];

const VOICE_LANG_STORAGE_KEY = "bizflow.voice.language";

export function resolveVoiceLocale(language: string): string {
  const match = VOICE_LANGUAGE_OPTIONS.find(
    (opt) => opt.id === language || opt.androidLocale === language,
  );
  return match ? match.androidLocale : language || "en-IN";
}

export function getSavedVoiceLanguage(): VoiceLanguageId {
  if (typeof window === "undefined") return "en-IN";
  try {
    const raw = window.localStorage.getItem(VOICE_LANG_STORAGE_KEY);
    if (
      raw === "en-IN" ||
      raw === "hi-IN" ||
      raw === "hinglish" ||
      raw === "as-IN"
    ) {
      return raw;
    }
  } catch {
    // Ignore storage access errors
  }
  return "en-IN";
}

export function saveVoiceLanguage(lang: VoiceLanguageId): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(VOICE_LANG_STORAGE_KEY, lang);
  } catch {
    // Ignore storage access errors
  }
}

export type VoiceSessionState =
  | "idle"
  | "listening"
  | "processing"
  | "stopped"
  | "error";

interface SpeechStateEventPayload {
  state: "listening" | "processing" | "segment_final" | "stopped" | "error";
  transcript?: string;
  partial?: string;
  code?: string;
  message?: string;
}

interface NativeSpeechPluginInterface {
  startContinuousSpeech(options: {
    language?: string;
  }): Promise<{ started: boolean; language: string }>;
  stopContinuousSpeech(): Promise<{ stopped: boolean }>;
  cancelContinuousSpeech(): Promise<{ cancelled: boolean }>;
  addListener(
    eventName: "speechState",
    listenerFunc: (event: SpeechStateEventPayload) => void,
  ): Promise<PluginListenerHandle>;
}

const NativeSpeechPlugin =
  typeof window !== "undefined"
    ? registerPlugin<NativeSpeechPluginInterface>("NativePermissions")
    : null;

interface BrowserSpeechRecognitionAlternative {
  transcript?: string;
}

interface BrowserSpeechRecognitionResult {
  isFinal?: boolean;
  length: number;
  [index: number]: BrowserSpeechRecognitionAlternative;
}

interface BrowserSpeechRecognitionEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: BrowserSpeechRecognitionResult;
  };
}

interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

function getBrowserSpeechRecognitionCtor(): BrowserSpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: BrowserSpeechRecognitionConstructor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isVoiceDictationSupported(): boolean {
  if (isNativeAndroidRuntime()) return true;
  return getBrowserSpeechRecognitionCtor() !== null;
}

export function mergeSpokenText(existing: string, spoken: string): string {
  const cleanSpoken = spoken.trim();
  if (!cleanSpoken) return existing;
  const trimmedExisting = existing.trim();
  return trimmedExisting ? `${trimmedExisting} ${cleanSpoken}` : cleanSpoken;
}

/**
 * Prevents duplicate text when consecutive Android/browser recognition segments
 * overlap or repeat the trailing phrase from a previous segment.
 */
export function dedupeSegmentAgainstTail(
  accumulated: string,
  nextSegment: string,
): string {
  const cleanNext = nextSegment.trim();
  if (!cleanNext) return "";
  const cleanAcc = accumulated.trim();
  if (!cleanAcc) return cleanNext;

  const accLower = cleanAcc.toLowerCase();
  const nextLower = cleanNext.toLowerCase();

  // Exact trailing duplicate
  if (accLower.endsWith(nextLower)) {
    return "";
  }

  // Word-level suffix/prefix overlap (up to 8 words)
  const accWords = cleanAcc.split(/\s+/);
  const nextWords = cleanNext.split(/\s+/);
  const maxOverlap = Math.min(8, accWords.length, nextWords.length);
  for (let len = maxOverlap; len >= 2; len -= 1) {
    const accTail = accWords
      .slice(accWords.length - len)
      .join(" ")
      .toLowerCase();
    const nextHead = nextWords.slice(0, len).join(" ").toLowerCase();
    if (accTail === nextHead) {
      return nextWords.slice(len).join(" ").trim();
    }
  }

  return cleanNext;
}

export function composeLiveDraft(
  committedSegments: string,
  activePartial: string,
): string {
  const cleanCommitted = committedSegments.trim();
  const cleanPartial = activePartial.trim();
  if (!cleanPartial) return cleanCommitted;
  if (!cleanCommitted) return cleanPartial;
  const dedupedPartial = dedupeSegmentAgainstTail(cleanCommitted, cleanPartial);
  return dedupedPartial ? `${cleanCommitted} ${dedupedPartial}` : cleanCommitted;
}

export function formatDictationDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function useVoiceDictation({
  language,
  onTranscript,
}: {
  language?: string;
  prompt?: string;
  onTranscript: (transcript: string) => void;
}) {
  const [selectedLanguage, setSelectedLanguageState] =
    React.useState<VoiceLanguageId>(() => {
      if (
        language === "en-IN" ||
        language === "hi-IN" ||
        language === "hinglish" ||
        language === "as-IN"
      ) {
        return language;
      }
      return getSavedVoiceLanguage();
    });
  const [sessionState, setSessionState] =
    React.useState<VoiceSessionState>("idle");
  const [elapsedSeconds, setElapsedSeconds] = React.useState(0);
  const [liveTranscript, setLiveTranscript] = React.useState("");
  const [voiceMessage, setVoiceMessage] = React.useState<string | null>(null);
  const [permissionBlocked, setPermissionBlocked] = React.useState(false);

  const recognitionRef = React.useRef<BrowserSpeechRecognition | null>(null);
  const nativeListenerRef = React.useRef<PluginListenerHandle | null>(null);
  const appStateListenerRef = React.useRef<PluginListenerHandle | null>(null);
  const mountedRef = React.useRef(true);
  const manualStopRef = React.useRef(false);
  const isSessionActiveRef = React.useRef(false);
  const browserFatalErrorRef = React.useRef(false);
  const committedSessionTextRef = React.useRef("");
  const activePartialRef = React.useRef("");
  const hasEmittedSessionRef = React.useRef(false);
  const onTranscriptRef = React.useRef(onTranscript);

  React.useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  const setSelectedLanguage = React.useCallback((lang: VoiceLanguageId) => {
    setSelectedLanguageState(lang);
    saveVoiceLanguage(lang);
  }, []);

  const isListening = sessionState === "listening";
  const isProcessing = sessionState === "processing";
  const isActive = isListening || isProcessing;

  // Live timer while listening or processing
  React.useEffect(() => {
    if (!isActive) return;
    const id = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(id);
  }, [isActive]);

  // Automatically recheck permission when returning from Android Settings
  React.useEffect(() => {
    if (!permissionBlocked) return;
    let cleanup: (() => Promise<void>) | null = null;
    void subscribePermissionResumeRefresh((snapshot) => {
      if (snapshot.microphone === "granted" && mountedRef.current) {
        setPermissionBlocked(false);
        setVoiceMessage("Microphone access enabled. Tap Speak to Fill to start.");
      }
    }).then((fn) => {
      cleanup = fn;
    });
    return () => {
      if (cleanup) void cleanup();
    };
  }, [permissionBlocked]);

  const commitDelta = React.useCallback((rawText: string) => {
    const delta = dedupeSegmentAgainstTail(
      committedSessionTextRef.current,
      rawText,
    );
    if (!delta) return;
    committedSessionTextRef.current = mergeSpokenText(
      committedSessionTextRef.current,
      delta,
    );
    activePartialRef.current = "";
  }, []);

  const flushPendingPartial = React.useCallback(() => {
    const pending = activePartialRef.current.trim();
    if (!pending) return;
    commitDelta(pending);
  }, [commitDelta]);

  const emitFinalSessionTranscript = React.useCallback(() => {
    flushPendingPartial();
    if (hasEmittedSessionRef.current) return;
    const finalCombined = committedSessionTextRef.current.trim();
    if (!finalCombined) return;
    hasEmittedSessionRef.current = true;
    if (mountedRef.current) {
      setLiveTranscript(finalCombined);
    }
    onTranscriptRef.current(finalCombined);
  }, [flushPendingPartial]);

  const cleanupNativeListeners = React.useCallback(async () => {
    if (nativeListenerRef.current) {
      try {
        await nativeListenerRef.current.remove();
      } catch {
        // Ignore cleanup errors
      }
      nativeListenerRef.current = null;
    }
    if (appStateListenerRef.current) {
      try {
        await appStateListenerRef.current.remove();
      } catch {
        // Ignore cleanup errors
      }
      appStateListenerRef.current = null;
    }
  }, []);

  const stop = React.useCallback(async () => {
    if (!isSessionActiveRef.current) {
      return;
    }
    manualStopRef.current = true;
    isSessionActiveRef.current = false;
    if (isNativeAndroidRuntime() && NativeSpeechPlugin) {
      if (mountedRef.current) {
        setSessionState("processing");
      }
      try {
        await NativeSpeechPlugin.stopContinuousSpeech();
      } catch {
        emitFinalSessionTranscript();
        await cleanupNativeListeners();
        if (mountedRef.current) {
          setSessionState("stopped");
        }
      }
      return;
    }

    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore cleanup errors
      }
      recognitionRef.current = null;
    }
    emitFinalSessionTranscript();
    if (mountedRef.current) {
      setSessionState("stopped");
      if (committedSessionTextRef.current) {
        setVoiceMessage("Dictation stopped — text added. Review or edit before saving.");
      }
    }
  }, [cleanupNativeListeners, emitFinalSessionTranscript]);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      manualStopRef.current = true;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // Ignore unmount cleanup errors
        }
        recognitionRef.current = null;
      }
      if (isNativeAndroidRuntime() && NativeSpeechPlugin) {
        void NativeSpeechPlugin.cancelContinuousSpeech().catch(() => {});
      }
      void cleanupNativeListeners();
    };
  }, [cleanupNativeListeners]);

  const start = React.useCallback(async () => {
    if (isSessionActiveRef.current || isListening) {
      await stop();
      return;
    }

    setVoiceMessage(null);
    setPermissionBlocked(false);
    committedSessionTextRef.current = "";
    activePartialRef.current = "";
    hasEmittedSessionRef.current = false;
    setLiveTranscript("");
    setElapsedSeconds(0);
    manualStopRef.current = false;
    isSessionActiveRef.current = false;
    browserFatalErrorRef.current = false;

    const perm = await ensureMicrophonePermission();
    if (!mountedRef.current) return;

    if (!perm.granted) {
      setPermissionBlocked(perm.needsSettings);
      setSessionState("error");
      setVoiceMessage(
        perm.message ??
          "Microphone permission is required for Speak to Fill.",
      );
      return;
    }

    const locale = resolveVoiceLocale(selectedLanguage);

    if (
      isNativeAndroidRuntime() &&
      NativeSpeechPlugin &&
      Capacitor.isPluginAvailable("NativePermissions")
    ) {
      try {
        await cleanupNativeListeners();
        nativeListenerRef.current = await NativeSpeechPlugin.addListener(
          "speechState",
          (ev) => {
            if (!mountedRef.current) return;
            if (ev.state === "listening") {
              setSessionState("listening");
              if (ev.partial) {
                activePartialRef.current = ev.partial;
              }
              return;
            }
            if (ev.state === "processing") {
              setSessionState("processing");
              return;
            }
            if (ev.state === "segment_final") {
              if (ev.transcript) {
                commitDelta(ev.transcript);
              }
              return;
            }
            if (ev.state === "stopped") {
              isSessionActiveRef.current = false;
              emitFinalSessionTranscript();
              void cleanupNativeListeners();
              setSessionState("stopped");
              if (committedSessionTextRef.current) {
                setVoiceMessage(
                  "Dictation stopped — transcript added. Review or edit before saving.",
                );
              } else if (ev.message) {
                setVoiceMessage(ev.message);
              } else {
                setVoiceMessage("No speech detected. Tap Start Again to try again.");
              }
              return;
            }
            if (ev.state === "error") {
              isSessionActiveRef.current = false;
              emitFinalSessionTranscript();
              void cleanupNativeListeners();
              setSessionState("error");
              if (ev.code === "permission_denied") {
                setPermissionBlocked(true);
              }
              setVoiceMessage(
                ev.message ??
                  "Speech recognition encountered an error. You can retry or type manually.",
              );
            }
          },
        );

        appStateListenerRef.current = await CapApp.addListener(
          "appStateChange",
          ({ isActive: appActive }) => {
            if (!appActive && !manualStopRef.current) {
              void stop();
            }
          },
        );

        isSessionActiveRef.current = true;
        setSessionState("listening");
        await NativeSpeechPlugin.startContinuousSpeech({ language: locale });
      } catch (err) {
        if (!mountedRef.current) return;
        isSessionActiveRef.current = false;
        await cleanupNativeListeners();
        setSessionState("error");
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("MICROPHONE_PERMISSION_REQUIRED")) {
          setPermissionBlocked(true);
          setVoiceMessage(
            "Microphone permission is required. Allow access and try again.",
          );
        } else if (msg.includes("SPEECH_UNAVAILABLE")) {
          setVoiceMessage(
            "Speech recognition service is unavailable on this device. Please type manually.",
          );
        } else {
          setVoiceMessage(
            "Could not start voice dictation. Please try again or type manually.",
          );
        }
      }
      return;
    }

    const Ctor = getBrowserSpeechRecognitionCtor();
    if (!Ctor) {
      setSessionState("error");
      setVoiceMessage(
        "Voice dictation is unavailable in this browser. Type your entry directly.",
      );
      return;
    }

    const startBrowserSegment = () => {
      if (!mountedRef.current || manualStopRef.current) return;
      try {
        const recognition = new Ctor();
        recognition.lang = locale;
        recognition.continuous = true;
        recognition.interimResults = true;

        recognition.onresult = (event) => {
          let interim = "";
          for (let i = event.resultIndex; i < event.results.length; i += 1) {
            const item = event.results[i];
            const text = item?.[0]?.transcript ?? "";
            if (!text) continue;
            if (item?.isFinal) {
              commitDelta(text);
            } else {
              interim = `${interim} ${text}`.trim();
            }
          }
          if (mountedRef.current) {
            activePartialRef.current = interim;
          }
        };

        recognition.onerror = (event) => {
          if (!mountedRef.current) return;
          if (event.error === "no-speech" && !manualStopRef.current) {
            return;
          }
          browserFatalErrorRef.current = true;
          isSessionActiveRef.current = false;
          recognitionRef.current = null;
          emitFinalSessionTranscript();
          if (event.error === "not-allowed") {
            setSessionState("error");
            setVoiceMessage(
              "Microphone permission denied. Allow mic access or type manually.",
            );
          } else if (event.error === "aborted") {
            setSessionState("stopped");
          } else if (event.error === "language-not-supported") {
            setSessionState("error");
            setVoiceMessage(
              `Selected language (${selectedLanguage}) is not supported in this browser.`,
            );
          } else {
            setSessionState("error");
            setVoiceMessage(
              "Could not capture voice cleanly. Please try again or type manually.",
            );
          }
        };

        recognition.onend = () => {
          if (!mountedRef.current) return;
          recognitionRef.current = null;
          if (!manualStopRef.current && !browserFatalErrorRef.current) {
            setTimeout(startBrowserSegment, 180);
            return;
          }
          isSessionActiveRef.current = false;
          emitFinalSessionTranscript();
          if (!browserFatalErrorRef.current) {
            setSessionState("stopped");
            if (committedSessionTextRef.current) {
              setVoiceMessage(
                "Dictation stopped — transcript added. Review or edit before saving.",
              );
            }
          }
        };

        recognitionRef.current = recognition;
        isSessionActiveRef.current = true;
        setSessionState("listening");
        recognition.start();
      } catch {
        isSessionActiveRef.current = false;
        setSessionState("error");
        recognitionRef.current = null;
        setVoiceMessage(
          "Voice dictation could not start. Please type manually.",
        );
      }
    };

    startBrowserSegment();
  }, [
    cleanupNativeListeners,
    commitDelta,
    emitFinalSessionTranscript,
    isListening,
    selectedLanguage,
    stop,
  ]);

  const openSettings = React.useCallback(async () => {
    await openAndroidAppSettings();
  }, []);

  return {
    isListening,
    sessionState,
    elapsedSeconds,
    liveTranscript,
    selectedLanguage,
    setSelectedLanguage,
    voiceMessage,
    setVoiceMessage,
    permissionBlocked,
    start,
    stop,
    openSettings,
  };
}
