"use client";

import * as React from "react";
import { AlertCircle, Loader2, Pause, Play, RotateCcw, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { resolveKnownAudioDuration } from "@/lib/leads/lead-detail-helpers";

function formatAudioTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

export function LeadVoiceAudioPlayer({
  documentId,
  initialDurationSeconds,
}: {
  documentId: string;
  initialDurationSeconds?: number | null;
}) {
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = React.useRef<string | null>(null);

  const [status, setStatus] = React.useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [errorText, setErrorText] = React.useState<string | null>(null);
  const [isPlaying, setIsPlaying] = React.useState(false);
  const [currentTime, setCurrentTime] = React.useState(0);
  const [duration, setDuration] = React.useState<number>(
    initialDurationSeconds && initialDurationSeconds > 0
      ? initialDurationSeconds
      : 0,
  );
  const [reloadKey, setReloadKey] = React.useState(0);

  React.useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function loadAudio() {
      setStatus("loading");
      setErrorText(null);
      setIsPlaying(false);
      setCurrentTime(0);

      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }

      try {
        const res = await fetch(
          `/api/documents/${encodeURIComponent(documentId)}/content`,
          {
            cache: "no-store",
            credentials: "same-origin",
            signal: controller.signal,
          },
        );
        if (!res.ok) {
          throw new Error(
            res.status === 401 || res.status === 403
              ? "You do not have permission to play this private recording."
              : "Unable to load private voice recording.",
          );
        }

        const blob = await res.blob();
        if (cancelled) return;

        // Decode audio buffer when WebM container lacks Duration metadata
        let decodedDuration: number | null = null;
        if (typeof window !== "undefined") {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext })
              .webkitAudioContext;
          if (AudioCtx) {
            try {
              const ctx = new AudioCtx();
              const arr = await blob.arrayBuffer();
              const audioBuf = await ctx.decodeAudioData(arr);
              if (Number.isFinite(audioBuf.duration) && audioBuf.duration > 0) {
                decodedDuration = audioBuf.duration;
              }
              await ctx.close().catch(() => {});
            } catch {
              // Fall back to element metadata or initialDurationSeconds
            }
          }
        }
        if (cancelled) return;

        const url = URL.createObjectURL(blob);
        objectUrlRef.current = url;

        const el = audioRef.current;
        if (el) {
          el.src = url;
          el.load();
        }

        const best = resolveKnownAudioDuration(
          el?.duration ?? 0,
          decodedDuration,
          initialDurationSeconds,
        );
        if (best > 0) setDuration(best);
        setStatus("ready");
      } catch (err) {
        if (cancelled) return;
        setStatus("error");
        setErrorText(
          err instanceof Error
            ? err.message
            : "Failed to load voice recording.",
        );
      }
    }

    void loadAudio();

    return () => {
      cancelled = true;
      controller.abort();
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };
  }, [documentId, initialDurationSeconds, reloadKey]);

  function togglePlay() {
    const el = audioRef.current;
    if (!el || status !== "ready") return;
    if (el.paused) {
      void el.play().catch(() => {
        setStatus("error");
        setErrorText("Browser could not play this audio recording.");
      });
    } else {
      el.pause();
    }
  }

  function handleSeek(nextSec: number) {
    const el = audioRef.current;
    if (!el || !Number.isFinite(nextSec)) return;
    el.currentTime = nextSec;
    setCurrentTime(nextSec);
  }

  return (
    <div className="space-y-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
      <audio
        ref={audioRef}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          const resolved = resolveKnownAudioDuration(
            el.duration,
            duration > 0 ? duration : null,
            initialDurationSeconds,
          );
          if (resolved > 0) setDuration(resolved);
        }}
        onDurationChange={(e) => {
          const el = e.currentTarget;
          const resolved = resolveKnownAudioDuration(
            el.duration,
            duration > 0 ? duration : null,
            initialDurationSeconds,
          );
          if (resolved > 0) setDuration(resolved);
        }}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          setCurrentTime(t);
          if (duration <= 0 && t > 0) {
            setDuration(t);
          }
        }}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => {
          setIsPlaying(false);
          setCurrentTime(0);
        }}
        onError={() => {
          setStatus("error");
          setErrorText("Audio playback failed for this recording.");
        }}
      />

      {status === "loading" && (
        <div className="flex items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Loading private voice recording...
        </div>
      )}

      {status === "error" && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--money-out-text)]">
          <span className="flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {errorText ?? "Unable to play recording."}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setReloadKey((k) => k + 1)}
          >
            <RotateCcw className="h-3 w-3" />
            Retry
          </Button>
        </div>
      )}

      {status === "ready" && (
        <div className="flex items-center gap-2.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={togglePlay}
            aria-label={isPlaying ? "Pause voice note" : "Play voice note"}
            className="h-8 w-8 shrink-0 rounded-full p-0"
          >
            {isPlaying ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
          </Button>

          <input
            type="range"
            min={0}
            max={Math.max(duration, currentTime, 1)}
            step={0.1}
            value={Math.min(currentTime, Math.max(duration, currentTime, 1))}
            onChange={(e) => handleSeek(Number(e.target.value))}
            aria-label="Audio playback progress"
            className="h-1.5 flex-1 cursor-pointer accent-[var(--primary)]"
          />

          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium tabular-nums text-[var(--muted-foreground)]">
            <Volume2 className="h-3 w-3" />
            {formatAudioTime(currentTime)} / {formatAudioTime(duration)}
          </span>
        </div>
      )}
    </div>
  );
}
