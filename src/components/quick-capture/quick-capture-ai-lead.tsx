"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Mic,
  Phone,
  RotateCcw,
  Square,
  UploadCloud,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  ensureMicrophonePermission,
  openAndroidAppSettings,
  subscribePermissionResumeRefresh,
} from "@/lib/mobile/permissions";
import { Input } from "@/components/ui/input";
import {
  formatLeadCaptureJobSummary,
  getLeadCaptureJobDisplayState,
  sanitizeLeadCaptureJobErrorMessage,
  type LeadCaptureJobRecord,
} from "@/lib/leads/lead-capture-types";
import { cn } from "@/lib/utils";

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.max(0, seconds % 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function pickSupportedAudioMime(): { mimeType: string; ext: string } {
  if (typeof MediaRecorder === "undefined") {
    return { mimeType: "audio/webm", ext: "webm" };
  }
  const candidates = [
    { mimeType: "audio/webm;codecs=opus", ext: "webm" },
    { mimeType: "audio/webm", ext: "webm" },
    { mimeType: "audio/mp4", ext: "m4a" },
    { mimeType: "audio/ogg;codecs=opus", ext: "ogg" },
    { mimeType: "audio/ogg", ext: "ogg" },
  ];
  for (const c of candidates) {
    if (
      typeof MediaRecorder.isTypeSupported === "function" &&
      MediaRecorder.isTypeSupported(c.mimeType)
    ) {
      return c;
    }
  }
  return { mimeType: "audio/webm", ext: "webm" };
}

export function QuickCaptureAiLead({
  workspaceId,
  onSwitchToManual,
  onLeadQueued,
  onClose,
}: {
  workspaceId: string;
  onSwitchToManual: () => void;
  onLeadQueued?: (wsId: string) => void;
  onClose: () => void;
}) {
  const [phoneNumber, setPhoneNumber] = React.useState("");
  const [recordingState, setRecordingState] = React.useState<
    "idle" | "recording" | "recorded"
  >("idle");
  const [durationSeconds, setDurationSeconds] = React.useState(0);
  const [audioFile, setAudioFile] = React.useState<File | null>(null);
  const [audioPreviewUrl, setAudioPreviewUrl] = React.useState<string | null>(
    null,
  );
  const [uploading, setUploading] = React.useState(false);
  const [uploadProgress, setUploadProgress] = React.useState(0);
  const [uploadedJob, setUploadedJob] =
    React.useState<LeadCaptureJobRecord | null>(null);
  const [retryingJob, setRetryingJob] = React.useState(false);
  const [errorText, setErrorText] = React.useState<string | null>(null);
  const [micBlockedInSettings, setMicBlockedInSettings] = React.useState(false);

  const mediaRecorderRef = React.useRef<MediaRecorder | null>(null);
  const mediaStreamRef = React.useRef<MediaStream | null>(null);
  const chunksRef = React.useRef<Blob[]>([]);
  const timerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const durationRef = React.useRef(0);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const cleanupRecorder = React.useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
  }, []);

  React.useEffect(() => {
    return () => {
      cleanupRecorder();
      if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    };
  }, [audioPreviewUrl, cleanupRecorder]);

  React.useEffect(() => {
    if (!micBlockedInSettings) return;
    let cleanup: (() => Promise<void>) | null = null;
    void subscribePermissionResumeRefresh((snapshot) => {
      if (snapshot.microphone === "granted") {
        setMicBlockedInSettings(false);
        setErrorText(null);
      }
    }).then((fn) => {
      cleanup = fn;
    });
    return () => {
      if (cleanup) void cleanup();
    };
  }, [micBlockedInSettings]);

  async function startRecording() {
    setErrorText(null);
    setMicBlockedInSettings(false);
    const perm = await ensureMicrophonePermission();
    if (!perm.granted) {
      setMicBlockedInSettings(perm.needsSettings);
      setErrorText(
        perm.message ??
          "Microphone permission is required to record voice leads.",
      );
      return;
    }
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setErrorText(
        "Microphone recording is not supported in this browser. Attach an audio file instead.",
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const { mimeType, ext } = pickSupportedAudioMime();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      chunksRef.current = [];
      durationRef.current = 0;
      setDurationSeconds(0);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const cleanMime = mimeType.split(";")[0] || "audio/webm";
        const blob = new Blob(chunksRef.current, { type: cleanMime });
        if (chunksRef.current.length === 0 || blob.size < 256) {
          if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
          setAudioPreviewUrl(null);
          setAudioFile(null);
          setRecordingState("idle");
          setErrorText(
            "Recording was too short or empty. Please speak clearly and record again.",
          );
          cleanupRecorder();
          return;
        }
        const file = new File(
          [blob],
          `lead-voice-${Date.now()}.${ext}`,
          { type: cleanMime },
        );
        if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
        setAudioPreviewUrl(URL.createObjectURL(blob));
        setAudioFile(file);
        setRecordingState("recorded");
        cleanupRecorder();
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setRecordingState("recording");

      timerRef.current = setInterval(() => {
        durationRef.current += 1;
        setDurationSeconds(durationRef.current);
      }, 1_000);
    } catch (err) {
      cleanupRecorder();
      const errName = err instanceof Error ? err.name : "";
      const isPermDenied =
        errName === "NotAllowedError" || errName === "PermissionDeniedError";
      setErrorText(
        isPermDenied
          ? "Microphone permission denied. Allow mic access in Android Settings or attach an audio file."
          : err instanceof Error && err.message
            ? `Unable to start audio recording (${err.message}). You can attach an audio file instead.`
            : "Unable to start audio recording. Attach an audio file instead.",
      );
    }
  }

  function stopRecording() {
    try {
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        mediaRecorderRef.current.stop();
      }
    } catch {
      cleanupRecorder();
    }
  }

  function resetCapture() {
    cleanupRecorder();
    if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    setAudioPreviewUrl(null);
    setAudioFile(null);
    setDurationSeconds(0);
    durationRef.current = 0;
    setRecordingState("idle");
    setUploadedJob(null);
    setUploadProgress(0);
    setErrorText(null);
    setPhoneNumber("");
  }

  async function handleUpload() {
    setErrorText(null);
    const cleanedPhone = phoneNumber.trim();
    const digits = cleanedPhone.replace(/\D+/g, "");
    if (!cleanedPhone || digits.length < 7 || digits.length > 15) {
      setErrorText("Enter a valid customer phone number (7–15 digits).");
      return;
    }
    if (!audioFile || audioFile.size <= 0) {
      setErrorText("Record a voice note before uploading.");
      return;
    }
    if (!workspaceId) {
      setErrorText("Select a workspace first.");
      return;
    }

    setUploading(true);
    setUploadProgress(0);

    const uploadRes = await new Promise<{
      ok: boolean;
      status: number;
      job?: LeadCaptureJobRecord;
      error?: string;
    }>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/leads/capture-jobs");
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          setUploadProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
        }
      };
      xhr.onload = () => {
        try {
          const parsed = JSON.parse(xhr.responseText || "{}") as {
            ok?: boolean;
            job?: LeadCaptureJobRecord;
            error?: string;
          };
          if (xhr.status >= 200 && xhr.status < 300 && parsed.ok && parsed.job) {
            setUploadProgress(100);
            resolve({ ok: true, status: xhr.status, job: parsed.job });
          } else {
            resolve({
              ok: false,
              status: xhr.status,
              error: parsed.error ?? "Unable to upload voice note.",
              job: parsed.job,
            });
          }
        } catch {
          resolve({
            ok: false,
            status: xhr.status,
            error: "Invalid server response while uploading voice note.",
          });
        }
      };
      xhr.onerror = () =>
        resolve({
          ok: false,
          status: 0,
          error: "Upload interrupted. Check your connection and tap Upload again.",
        });

      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      fd.set("phoneNumber", cleanedPhone);
      fd.set("durationSeconds", String(durationSeconds));
      fd.set("file", audioFile);
      xhr.send(fd);
    });

    setUploading(false);

    if (uploadRes.ok && uploadRes.job) {
      setUploadedJob(uploadRes.job);
      onLeadQueued?.(workspaceId);
      return;
    }

    setErrorText(uploadRes.error ?? "Unable to upload voice note.");
  }

    const uploadedJobId = uploadedJob?.id ?? null;
  const uploadedJobStatus = uploadedJob?.status ?? null;

  React.useEffect(() => {
    if (
      !uploadedJobId ||
      (uploadedJobStatus !== "queued" && uploadedJobStatus !== "processing")
    ) {
      return;
    }
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(
          `/api/leads/capture-jobs?workspaceId=${encodeURIComponent(workspaceId)}&limit=8`,
          { cache: "no-store" },
        );
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as {
          ok?: boolean;
          jobs?: LeadCaptureJobRecord[];
        };
        const latest = json.jobs?.find((j) => j.id === uploadedJobId);
        if (!latest || cancelled) return;
        setUploadedJob(latest);
        if (latest.status === "completed") {
          onLeadQueued?.(workspaceId);
        }
      } catch {
        // Ignore transient polling errors
      }
    };

    const initialTimer = setTimeout(() => {
      void poll();
    }, 900);
    const intervalId = setInterval(() => {
      void poll();
    }, 2_000);

    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearInterval(intervalId);
    };
  }, [uploadedJobId, uploadedJobStatus, workspaceId, onLeadQueued]);

  async function handleRetryUploadedJob() {
    if (!uploadedJob || retryingJob) return;
    setRetryingJob(true);
    try {
      const res = await fetch(`/api/leads/capture-jobs/${uploadedJob.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retry" }),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          ok?: boolean;
          job?: LeadCaptureJobRecord;
        };
        if (json.ok && json.job) {
          setUploadedJob(json.job);
        }
      }
    } finally {
      setRetryingJob(false);
    }
  }

  if (uploadedJob) {
    const display = getLeadCaptureJobDisplayState(uploadedJob);
    const safeError = sanitizeLeadCaptureJobErrorMessage(uploadedJob);
    const isFailed = uploadedJob.status === "failed";
    const isCompleted = uploadedJob.status === "completed";
    const isProcessingNow =
      uploadedJob.status === "queued" || uploadedJob.status === "processing";

    return (
      <div className="space-y-4">
        <div
          className={cn(
            "space-y-3 rounded-2xl border p-4 text-xs",
            isFailed
              ? "border-[var(--money-out-border)] bg-[var(--money-out-bg)]/70 text-[var(--money-out-text)]"
              : "border-[var(--money-in-border)] bg-[var(--money-in-bg)]/60 text-[var(--money-in-text)]",
          )}
        >
          <div className="flex items-start gap-2.5">
            {isCompleted ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
            ) : isFailed ? (
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
            ) : (
              <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin" />
            )}
            <div className="space-y-1">
              <p className="text-sm font-semibold">
                {isCompleted
                  ? formatLeadCaptureJobSummary(uploadedJob)
                  : isFailed
                    ? "Voice lead processing failed"
                    : display.state === "extracting"
                      ? "Extracting lead details..."
                      : display.state === "transcribing"
                        ? "Transcribing voice note..."
                        : display.state === "retry_scheduled"
                          ? formatLeadCaptureJobSummary(uploadedJob)
                          : "Processing voice note..."}
              </p>
              <p>
                {isCompleted
                  ? "Lead has been saved with transcript and AI insights."
                  : isFailed
                    ? safeError || "Click Retry to process this voice note again."
                    : safeError
                      ? safeError
                      : (
                        <>
                          Processing on the server for{" "}
                          <strong>{uploadedJob.phoneNumber}</strong>
                          {uploadedJob.durationSeconds !== null
                            ? ` (${formatDuration(uploadedJob.durationSeconds)})`
                            : ""}
                          . You can close this dialog anytime.
                        </>
                      )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {isCompleted && uploadedJob.leadId && (
              <Link
                href={`/leads/${uploadedJob.leadId}`}
                onClick={onClose}
                className="inline-flex h-8 items-center gap-1.5 rounded-[10px] bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)] hover:opacity-90"
              >
                Open Lead
                <ExternalLink className="h-3.5 w-3.5" />
              </Link>
            )}
            {isFailed && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={retryingJob}
                onClick={() => void handleRetryUploadedJob()}
              >
                {retryingJob ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                Retry
              </Button>
            )}
            {!isProcessingNow && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={resetCapture}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Capture Another Lead
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-[var(--muted-foreground)]">
          Enter phone number, record a voice note (Hindi, English, Assamese, or
          Hinglish), and tap Upload.
        </p>
        <button
          type="button"
          onClick={onSwitchToManual}
          className="shrink-0 text-xs font-medium text-[var(--primary)] hover:underline cursor-pointer"
        >
          Manual form
        </button>
      </div>

      {/* Step 1: Customer Phone Number */}
      <div>
        <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
          Customer Phone Number *
        </label>
        <div className="relative">
          <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted-foreground)]" />
          <Input
            type="tel"
            inputMode="tel"
            autoFocus
            value={phoneNumber}
            onChange={(e) => setPhoneNumber(e.target.value)}
            placeholder="e.g. 9876543210"
            className="pl-9"
            disabled={uploading}
          />
        </div>
      </div>

      {/* Step 2: Voice Recording Control + Duration */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {recordingState === "recording" ? (
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={stopRecording}
                className="rounded-full px-4"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                Stop Recording
              </Button>
            ) : (
              <Button
                type="button"
                variant={recordingState === "recorded" ? "outline" : "default"}
                size="sm"
                onClick={startRecording}
                disabled={uploading}
                className="rounded-full px-4"
              >
                <Mic className="h-4 w-4" />
                {recordingState === "recorded"
                  ? "Re-record Voice Note"
                  : "Record Voice Note"}
              </Button>
            )}

            <div className="flex items-center gap-1.5 text-sm font-semibold tabular-nums text-[var(--foreground)]">
              <span
                className={cn(
                  "inline-block h-2 w-2 rounded-full",
                  recordingState === "recording"
                    ? "animate-pulse bg-red-500"
                    : recordingState === "recorded"
                      ? "bg-emerald-500"
                      : "bg-[var(--muted-foreground)]/40",
                )}
              />
              {formatDuration(durationSeconds)}
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="audio/webm,audio/mp4,audio/ogg,audio/mpeg,audio/wav,.webm,.m4a,.mp3,.ogg,.wav"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              if (!f) return;
              if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
              setAudioPreviewUrl(URL.createObjectURL(f));
              setAudioFile(f);
              setRecordingState("recorded");
              setErrorText(null);
            }}
          />
          <button
            type="button"
            disabled={recordingState === "recording" || uploading}
            onClick={() => fileInputRef.current?.click()}
            className="text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] underline cursor-pointer disabled:opacity-50"
          >
            Attach audio file
          </button>
        </div>

        {audioPreviewUrl && recordingState === "recorded" && (
          <div className="mt-3">
            <audio
              controls
              src={audioPreviewUrl}
              className="h-9 w-full"
            />
          </div>
        )}
      </div>

      {errorText && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{errorText}</span>
          </div>
          {micBlockedInSettings && (
            <button
              type="button"
              onClick={() => void openAndroidAppSettings()}
              className="rounded-lg border border-current/30 bg-white/80 px-2.5 py-1 text-[11px] font-semibold text-[var(--foreground)] cursor-pointer"
            >
              Open App Settings
            </button>
          )}
        </div>
      )}

      {/* Step 3: Upload Button */}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose} disabled={uploading}>
          Cancel
        </Button>
        <Button
          type="button"
          onClick={handleUpload}
          disabled={uploading || recordingState === "recording" || !audioFile}
        >
          {uploading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Uploading ({uploadProgress}%)
            </>
          ) : (
            <>
              <UploadCloud className="h-4 w-4" />
              Upload
            </>
          )}
        </Button>
      </div>
    </div>
  );
}

