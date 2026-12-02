"use client";

import * as React from "react";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Share2,
  ShieldAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  buildWhatsAppTextShareUrl,
  shareFileWithSystemSheet,
  triggerBrowserFileDownload,
} from "@/lib/documents/share-utils";
import type { DocumentMetadataRecord } from "@/types/workspace";

export function DocumentShareModal({
  doc,
  open,
  onClose,
}: {
  doc: DocumentMetadataRecord | null;
  open: boolean;
  onClose: () => void;
}) {
  const [busyAction, setBusyAction] = React.useState<string | null>(null);
  const [feedback, setFeedback] = React.useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = React.useState<{
    fileName: string;
    whatsAppUrl: string;
  } | null>(null);
  const [signedLinkCopied, setSignedLinkCopied] = React.useState(false);

  if (!doc) return null;

  const mime = doc.mimeType.toLowerCase();
  const isPdf = mime === "application/pdf";
  const isImage =
    mime === "image/jpeg" ||
    mime === "image/jpg" ||
    mime === "image/png" ||
    mime === "image/webp" ||
    mime === "image/heic";

  async function fetchDocumentFile(convertToPdf: boolean): Promise<File> {
    const res = await fetch(
      `/api/documents/${encodeURIComponent(doc!.id)}/content`,
      { cache: "no-store" },
    );
    if (!res.ok) {
      throw new Error("Unable to fetch document file for sharing.");
    }
    const bytes = await res.arrayBuffer();

    if (!convertToPdf) {
      return new File([bytes], doc!.fileName, { type: doc!.mimeType });
    }

    const { generatePdfFromInputs } = await import(
      "@/lib/documents/pdf-generator"
    );
    const out = await generatePdfFromInputs(
      [
        {
          id: doc!.id,
          name: doc!.fileName,
          mimeType: doc!.mimeType,
          loadBytes: async () => bytes,
        },
      ],
      {
        fileName: `${doc!.title.replace(/\.[^.]+$/, "")}.pdf`,
        pageSize: "a4",
        orientation: "portrait",
        margin: "compact",
        fitToPage: true,
      },
    );
    return out.file;
  }

  async function handleShare(mode: "original" | "pdf") {
    if (busyAction) return;
    setBusyAction(mode);
    setFeedback(null);
    setFallbackNotice(null);

    try {
      const file = await fetchDocumentFile(mode === "pdf" && !isPdf);
      const shareRes = await shareFileWithSystemSheet({
        file,
        title: doc!.title,
        text: `${doc!.title} (${doc!.workspaceName})`,
      });

      if (shareRes.ok) {
        if (shareRes.method === "native-share") {
          setFeedback("Shared via device share sheet.");
        }
        return;
      }

      // Browser does not support file sharing via navigator.share({ files }):
      // download the actual file and offer WhatsApp fallback with manual attach instructions.
      triggerBrowserFileDownload(file, file.name);
      setFallbackNotice({
        fileName: file.name,
        whatsAppUrl: buildWhatsAppTextShareUrl(
          `Sharing document: ${doc!.title} (${file.name})`,
        ),
      });
    } catch (e) {
      setFeedback(
        e instanceof Error ? e.message : "Unable to prepare file for sharing.",
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDownloadPdf() {
    if (busyAction) return;
    setBusyAction("download-pdf");
    setFeedback(null);
    try {
      const file = await fetchDocumentFile(!isPdf);
      triggerBrowserFileDownload(file, file.name);
      setFeedback(`Downloaded ${file.name}.`);
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : "Unable to download PDF.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCopySignedLink() {
    if (busyAction) return;
    setBusyAction("link");
    setFeedback(null);
    try {
      const res = await fetch("/api/documents/download-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentId: doc!.id, disposition: "inline" }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        url?: string;
        expiresInSeconds?: number;
        error?: string;
      };
      if (!res.ok || !json.url) {
        setFeedback(json.error ?? "Unable to generate expiring link.");
        return;
      }
      await navigator.clipboard.writeText(json.url);
      setSignedLinkCopied(true);
      const mins = Math.max(
        1,
        Math.round((json.expiresInSeconds ?? 120) / 60),
      );
      setFeedback(
        `Copied private signed link (expires in ~${mins} min). Do not share publicly.`,
      );
    } catch {
      setFeedback("Unable to copy signed link.");
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Share2 className="h-4 w-4" />
            Share Document
          </DialogTitle>
          <DialogDescription className="truncate">
            {doc.title} · {doc.workspaceName}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {isImage ? (
            <div className="grid grid-cols-1 gap-2">
              <Button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => void handleShare("pdf")}
              >
                {busyAction === "pdf" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Share2 className="h-4 w-4" />
                )}
                Share as PDF (WhatsApp / Gmail / System)
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busyAction)}
                onClick={() => void handleShare("original")}
              >
                {busyAction === "original" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Share2 className="h-4 w-4" />
                )}
                Share Original Image
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busyAction)}
                onClick={() => void handleDownloadPdf()}
              >
                <Download className="h-4 w-4" />
                Download PDF
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2">
              <Button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => void handleShare("original")}
              >
                {busyAction === "original" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Share2 className="h-4 w-4" />
                )}
                Share {isPdf ? "PDF" : "File"} (WhatsApp / Gmail / System)
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busyAction)}
                onClick={() => void handleDownloadPdf()}
              >
                <Download className="h-4 w-4" />
                Download {isPdf ? "PDF" : "File"}
              </Button>
            </div>
          )}

          {/* Desktop / Unsupported Web Share Fallback */}
          {fallbackNotice && (
            <div className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] p-3 space-y-2 text-xs text-[var(--pending-text)]">
              <p className="font-semibold text-[var(--foreground)]">
                Downloaded &ldquo;{fallbackNotice.fileName}&rdquo;
              </p>
              <p>
                This browser does not support automatic file attachment via the
                system share sheet. Open WhatsApp below and attach the downloaded
                file manually.
              </p>
              <a
                href={fallbackNotice.whatsAppUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 font-semibold text-[var(--foreground)] hover:bg-[var(--surface-subtle)]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open WhatsApp
              </a>
            </div>
          )}

          {/* Expiring Signed Link */}
          <div className="border-t border-[var(--border)] pt-3 space-y-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full"
              disabled={Boolean(busyAction)}
              onClick={() => void handleCopySignedLink()}
            >
              {signedLinkCopied ? (
                <Check className="h-3.5 w-3.5 text-[var(--money-in-text)]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              Copy Private Expiring Link
            </Button>
            <p className="flex items-start gap-1.5 text-[11px] text-[var(--muted-foreground)]">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Signed links expire automatically (typically within 2 minutes) and
              never make confidential files permanently public.
            </p>
          </div>

          {feedback && (
            <p className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2 text-xs text-[var(--foreground)]">
              {feedback}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

