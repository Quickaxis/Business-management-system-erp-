"use client";

import * as React from "react";
import {
  AlertCircle,
  Globe,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  Settings,
} from "lucide-react";
import {
  formatDictationDuration,
  useVoiceDictation,
  VOICE_LANGUAGE_OPTIONS,
  type VoiceLanguageId,
} from "@/lib/mobile/voice-input";
import { cn } from "@/lib/utils";

export function SpeakToFillButton({
  onTranscript,
  prompt,
  language,
  label = "Start Speaking",
  targetFieldLabel,
  editableValue,
  onEditableChange,
  compact = false,
  className,
}: {
  onTranscript: (text: string) => void;
  prompt?: string;
  language?: string;
  label?: string;
  targetFieldLabel?: string;
  editableValue?: string;
  onEditableChange?: (nextValue: string) => void;
  compact?: boolean;
  className?: string;
}) {
  const {
    sessionState,
    elapsedSeconds,
    selectedLanguage,
    setSelectedLanguage,
    voiceMessage,
    permissionBlocked,
    start,
    stop,
    openSettings,
  } = useVoiceDictation({
    language,
    prompt,
    onTranscript,
  });

  const isListening = sessionState === "listening";
  const isProcessing = sessionState === "processing";
  const isStopped = sessionState === "stopped";
  const isError = sessionState === "error";
  const isIdle = sessionState === "idle";

  const selectedOption =
    VOICE_LANGUAGE_OPTIONS.find((opt) => opt.id === selectedLanguage) ??
    VOICE_LANGUAGE_OPTIONS[0]!;

  return (
    <div
      data-voice-state={sessionState}
      className={cn(
        "rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/55 p-2.5 space-y-2",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--foreground)]">
            <Mic className="h-3.5 w-3.5 text-[var(--primary)] shrink-0" />
            <span>Speak to Fill</span>
            {targetFieldLabel && (
              <span className="font-normal text-[var(--muted-foreground)] truncate">
                · {targetFieldLabel}
              </span>
            )}
          </div>
        </div>

        {/* Language selector (always visible when not actively listening/processing) */}
        {!isListening && !isProcessing && (
          <label className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--muted-foreground)]">
            <Globe className="h-3 w-3 shrink-0" />
            <span className="sr-only">Dictation language</span>
            <select
              aria-label="Dictation language"
              value={selectedLanguage}
              onChange={(e) =>
                setSelectedLanguage(e.target.value as VoiceLanguageId)
              }
              className="bg-transparent text-[11px] font-medium text-[var(--foreground)] focus:outline-none cursor-pointer"
            >
              {VOICE_LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {/* Primary State Action Controls */}
      <div className="flex flex-wrap items-center gap-2">
        {isIdle && (
          <button
            type="button"
            onClick={() => void start()}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-[10px] bg-[var(--primary)] font-semibold text-white shadow-xs transition-colors hover:opacity-95 cursor-pointer",
              compact ? "px-3 py-1.5 text-xs" : "px-3.5 py-2 text-xs",
            )}
          >
            <Mic className="h-3.5 w-3.5" />
            <span>{label}</span>
          </button>
        )}

        {isListening && (
          <button
            type="button"
            onClick={() => void stop()}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-[10px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] font-semibold text-[var(--money-out-text)] transition-colors cursor-pointer",
              compact ? "px-3 py-1.5 text-xs" : "px-3.5 py-2 text-xs",
            )}
          >
            <MicOff className="h-3.5 w-3.5 animate-pulse" />
            <span>Stop Listening</span>
            <span className="tabular-nums rounded bg-black/10 px-1.5 py-0.5 text-[10px] font-bold">
              {formatDictationDuration(elapsedSeconds)}
            </span>
          </button>
        )}

        {isProcessing && (
          <div className="inline-flex items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--primary)]" />
            <span>Processing speech...</span>
            <span className="tabular-nums text-[11px] text-[var(--muted-foreground)]">
              {formatDictationDuration(elapsedSeconds)}
            </span>
          </div>
        )}

        {isStopped && (
          <button
            type="button"
            onClick={() => void start()}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-[10px] bg-[var(--primary)] font-semibold text-white shadow-xs transition-colors hover:opacity-95 cursor-pointer",
              compact ? "px-3 py-1.5 text-xs" : "px-3.5 py-2 text-xs",
            )}
          >
            <Mic className="h-3.5 w-3.5" />
            <span>Start Again</span>
          </button>
        )}

        {isError && (
          <>
            <button
              type="button"
              onClick={() => void start()}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] font-semibold text-[var(--foreground)] hover:bg-[var(--surface-hover)] cursor-pointer",
                compact ? "px-3 py-1.5 text-xs" : "px-3.5 py-2 text-xs",
              )}
            >
              <RotateCcw className="h-3.5 w-3.5 text-[var(--primary)]" />
              <span>Retry</span>
            </button>
            {permissionBlocked && (
              <button
                type="button"
                onClick={() => void openSettings()}
                className="inline-flex items-center gap-1 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--primary)] hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                <Settings className="h-3.5 w-3.5" />
                <span>Open App Settings</span>
              </button>
            )}
          </>
        )}

        {(isListening || isProcessing) && (
          <span className="text-[11px] font-medium text-[var(--muted-foreground)]">
            {selectedOption.label}
          </span>
        )}
      </div>

      {/* Simple Listening / Processing Indicator (no live subtitles) */}
      {(isListening || isProcessing) && (
        <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--primary)]">
          <span className="h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
          <span>
            {isProcessing
              ? "Processing speech..."
              : "Listening... tap Stop Listening when done."}
          </span>
        </div>
      )}

      {/* Stopped Review / Editable Transcript Area when parent provides editableValue */}
      {isStopped && typeof editableValue === "string" && onEditableChange && (
        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-[var(--muted-foreground)]">
            Final Transcript (editable before saving)
          </label>
          <textarea
            rows={3}
            value={editableValue}
            onChange={(e) => onEditableChange(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-xs text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/30"
          />
        </div>
      )}

      {/* Error / Status Message */}
      {voiceMessage && (
        <div
          className={cn(
            "flex items-start gap-1.5 text-[11px]",
            isError
              ? "rounded-lg bg-[var(--money-out-bg)] px-2.5 py-1.5 text-[var(--money-out-text)]"
              : "text-[var(--muted-foreground)]",
          )}
        >
          {isError && <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
          <span>{voiceMessage}</span>
        </div>
      )}
    </div>
  );
}
