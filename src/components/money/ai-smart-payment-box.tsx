"use client";

import * as React from "react";
import { AlertCircle, Loader2, Sparkles, X } from "lucide-react";
import type { PaymentTextExtraction } from "@/lib/money/parse-payment-text";

export interface AiSmartPaymentBoxProps {
  workspaceNames: string[];
  purposeNames: string[];
  todayIso: string;
  aiFilledBadge: boolean;
  prompts: string[];
  onExtracted: (extraction: PaymentTextExtraction) => void;
  onClearBadge: () => void;
}

/**
 * Text-only AI Smart Payment Entry.
 * Populates editable form fields for explicit user review; never auto-saves.
 */
export function AiSmartPaymentBox({
  workspaceNames,
  purposeNames,
  todayIso,
  aiFilledBadge,
  prompts,
  onExtracted,
  onClearBadge,
}: AiSmartPaymentBoxProps) {
  const [text, setText] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function handleGenerate() {
    const clean = text.trim();
    if (!clean || loading) return;
    setError(null);
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setError("Internet connection unavailable. Fill fields manually or retry when online.");
      return;
    }
    setLoading(true);
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 18_000);
    try {
      const res = await fetch("/api/money/parse-text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          text: clean,
          todayIso,
          workspaceNames,
          purposeNames,
        }),
      });
      const raw = await res.text();
      let json: {
        ok?: boolean;
        extraction?: PaymentTextExtraction;
        error?: string;
        code?: string;
        requestId?: string;
      } = {};
      try {
        json = JSON.parse(raw) as typeof json;
      } catch {
        json = {};
      }
      if (!res.ok || !json.ok || !json.extraction) {
        if (res.status === 401) {
          setError("Authentication expired — sign in again.");
        } else if (res.status === 404) {
          setError(
            "AI Smart Payment endpoint is not deployed on the server (HTTP 404).",
          );
        } else if (res.status === 429 || json.code === "GEMINI_RATE_LIMIT") {
          setError("Gemini rate limit reached — retry shortly.");
        } else if (json.code === "GEMINI_NOT_CONFIGURED" || json.code === "SUPABASE_NOT_CONFIGURED") {
          setError("AI service configuration missing.");
        } else if (res.status === 503) {
          setError("AI service temporarily unavailable.");
        } else if (res.status === 504 || json.code === "GEMINI_TIMEOUT") {
          setError("Request timed out.");
        } else if (json.code === "GEMINI_INVALID_RESPONSE" || (res.ok && !json.extraction)) {
          setError("Invalid AI response.");
        } else if (json.error) {
          setError(json.error);
        } else {
          setError(
            `Server error (HTTP ${res.status}${json.requestId ? `, ref: ${json.requestId}` : ""}).`,
          );
        }
        return;
      }
      onExtracted(json.extraction);
    } catch (err) {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setError("Internet connection unavailable.");
      } else if (err instanceof Error && err.name === "AbortError") {
        setError("Request timed out.");
      } else {
        setError(
          "Unable to reach AI Smart Payment right now. Check your connection or fill fields manually.",
        );
      }
    } finally {
      window.clearTimeout(timeoutId);
      setLoading(false);
    }
  }

  return (
    <div className="rounded-2xl border border-[#ddd6fe] bg-[#f8f7ff] p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#312e81]">
          <Sparkles className="h-3.5 w-3.5 text-[#5b4ce6]" />
          <span>AI Smart Payment (Text)</span>
        </div>
        {aiFilledBadge && (
          <span className="rounded-full bg-[#e0e7ff] px-2 py-0.5 text-[10px] font-semibold text-[#3730a3]">
            AI-filled · Review before saving
          </span>
        )}
      </div>

      <textarea
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Describe your payment naturally... (e.g. 5000 cash payment Dev Joshi Quick axis food)"
        className="w-full rounded-xl border border-[#ddd6fe] bg-white px-3 py-2 text-xs text-[#191a17] placeholder:text-[#8c86a3] focus:outline-none focus:ring-2 focus:ring-[#5b4ce6]/25"
      />

      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={!text && !aiFilledBadge}
          onClick={() => {
            setText("");
            setError(null);
            onClearBadge();
          }}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[#6b6459] hover:bg-white disabled:opacity-40 cursor-pointer"
        >
          <X className="h-3 w-3" />
          <span>Clear</span>
        </button>

        <button
          type="button"
          disabled={!text.trim() || loading}
          onClick={() => void handleGenerate()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#5b4ce6] px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:opacity-95 disabled:opacity-50 cursor-pointer"
        >
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Sparkles className="h-3.5 w-3.5" />
          )}
          <span>{loading ? "Generating..." : "Generate Details"}</span>
        </button>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--money-out-bg)] px-2.5 py-1.5 text-[11px] text-[var(--money-out-text)]">
          <div className="flex items-start gap-1.5 min-w-0">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            disabled={loading || !text.trim()}
            onClick={() => void handleGenerate()}
            className="shrink-0 rounded-lg bg-white/80 px-2 py-1 text-[10px] font-semibold text-[#191a17] border border-[var(--money-out-border)] cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {prompts.length > 0 && (
        <div className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-950">
          {prompts.map((p, idx) => (
            <div key={idx}>• {p}</div>
          ))}
        </div>
      )}
    </div>
  );
}
