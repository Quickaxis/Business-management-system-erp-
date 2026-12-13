"use client";

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Download,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useWorkspace } from "@/context/workspace-context";
import { shareFileWithSystemSheet, triggerBrowserFileDownload } from "@/lib/documents/share-utils";
import { getOfflineStore } from "@/lib/offline/store";
import { createSupabaseSyncTransport } from "@/lib/offline/supabase-transport";
import { drainOutbox } from "@/lib/offline/sync-engine";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

export function CloudSyncBackupCard() {
  const { user, scopedWorkspaceIds } = useWorkspace();
  const [pendingCount, setPendingCount] = React.useState(0);
  const [failedCount, setFailedCount] = React.useState(0);
  const [loadingStatus, setLoadingStatus] = React.useState(true);
  const [syncing, setSyncing] = React.useState(false);
  const [exporting, setExporting] = React.useState(false);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);

  const refreshSyncState = React.useCallback(async () => {
    try {
      const store = getOfflineStore();
      await store.init();
      const items = await store.listOutbox(user.id);
      const pending = items.filter((i) => i.status === "pending").length;
      const failed = items.filter(
        (i) => i.status === "failed" || i.status === "conflict",
      ).length;
      setPendingCount(pending);
      setFailedCount(failed);
    } catch {
      setPendingCount(0);
      setFailedCount(0);
    } finally {
      setLoadingStatus(false);
    }
  }, [user.id]);

  React.useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const store = getOfflineStore();
        await store.init();
        const items = await store.listOutbox(user.id);
        if (cancelled) return;
        setPendingCount(items.filter((i) => i.status === "pending").length);
        setFailedCount(
          items.filter((i) => i.status === "failed" || i.status === "conflict")
            .length,
        );
      } catch {
        if (!cancelled) {
          setPendingCount(0);
          setFailedCount(0);
        }
      } finally {
        if (!cancelled) setLoadingStatus(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [user.id]);

  async function handleSyncNow() {
    if (syncing) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setStatusMessage(
        "Device is currently offline. Connect to the internet to sync pending records to BizFlow Cloud.",
      );
      return;
    }

    setSyncing(true);
    setStatusMessage(null);
    try {
      const store = getOfflineStore();
      await store.init();
      const supabase = createSupabaseBrowserClient();
      const transport = createSupabaseSyncTransport(supabase);
      const result = await drainOutbox({
        store,
        transport,
        userId: user.id,
        isOnline: typeof navigator === "undefined" ? true : navigator.onLine,
      });
      await refreshSyncState();
      if (result.failed > 0 || result.conflicts > 0) {
        setStatusMessage(
          `Synced ${result.synced} item(s); ${result.failed + result.conflicts} item(s) still require attention.`,
        );
      } else if (result.synced > 0) {
        setStatusMessage(
          `Successfully synced ${result.synced} pending record(s) to BizFlow Cloud.`,
        );
      } else {
        setStatusMessage("All records are already synced with BizFlow Cloud.");
      }
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : "Could not complete cloud sync.",
      );
    } finally {
      setSyncing(false);
    }
  }

  async function handleExportBackup() {
    if (exporting) return;
    setExporting(true);
    setStatusMessage(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const wsIds = scopedWorkspaceIds.filter((id) => id !== "all-companies");
      const [txRes, pplRes, leadRes, taskRes, docRes] = await Promise.all([
        wsIds.length > 0
          ? supabase
              .from("transactions")
              .select("*")
              .in("workspace_id", wsIds)
              .is("deleted_at", null)
          : Promise.resolve({ data: [], error: null }),
        wsIds.length > 0
          ? supabase
              .from("people")
              .select("*")
              .in("workspace_id", wsIds)
              .is("deleted_at", null)
          : Promise.resolve({ data: [], error: null }),
        wsIds.length > 0
          ? supabase
              .from("leads")
              .select("*")
              .in("workspace_id", wsIds)
              .is("deleted_at", null)
          : Promise.resolve({ data: [], error: null }),
        wsIds.length > 0
          ? supabase
              .from("tasks")
              .select("*")
              .in("workspace_id", wsIds)
              .is("deleted_at", null)
          : Promise.resolve({ data: [], error: null }),
        wsIds.length > 0
          ? supabase
              .from("document_metadata")
              .select("*")
              .in("workspace_id", wsIds)
              .is("deleted_at", null)
          : Promise.resolve({ data: [], error: null }),
      ]);

      const payload = {
        exportedAt: new Date().toISOString(),
        user: { id: user.id, email: user.email, fullName: user.fullName },
        workspaceIds: wsIds,
        transactions: txRes.data ?? [],
        people: pplRes.data ?? [],
        leads: leadRes.data ?? [],
        tasks: taskRes.data ?? [],
        documents: docRes.data ?? [],
      };

      const fileName = `bizflow-cloud-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const jsonBlob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      });
      const file = new File([jsonBlob], fileName, { type: "application/json" });

      const shareRes = await shareFileWithSystemSheet({
        file,
        title: fileName,
        text: "BizFlow Cloud Data Backup",
      });
      if (!shareRes.ok && shareRes.method === "unsupported") {
        triggerBrowserFileDownload(jsonBlob, fileName);
      }
      setStatusMessage(`Exported backup (${fileName}).`);
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : "Could not export cloud backup.",
      );
    } finally {
      setExporting(false);
    }
  }

  const totalUnsynced = pendingCount + failedCount;

  return (
    <Card>
      <CardHeader className="border-b border-[var(--border)] pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-[var(--primary)]" />
            <CardTitle>Cloud Sync &amp; Data Safety</CardTitle>
          </div>
          {loadingStatus ? (
            <Badge variant="neutral">Checking...</Badge>
          ) : totalUnsynced > 0 ? (
            <Badge variant="warning">{totalUnsynced} unsynced</Badge>
          ) : (
            <Badge variant="positive">Cloud Synced</Badge>
          )}
        </div>
        <CardDescription>
          Committed records are stored in BizFlow Cloud (Supabase). Local SQLite/IndexedDB
          is used only as an offline cache and temporary outbox.
        </CardDescription>
      </CardHeader>

      <CardContent className="pt-4 space-y-3 text-xs">
        {totalUnsynced > 0 ? (
          <div className="flex items-start gap-2 rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] px-3 py-2.5 text-[var(--pending-text)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <strong>{totalUnsynced} local record(s)</strong> have not synced to the
              cloud yet. Sync before uninstalling BizFlow, or unsynced offline entries
              will be lost when Android clears app storage.
            </span>
          </div>
        ) : (
          <div className="flex items-start gap-2 rounded-xl border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-3 py-2.5 text-[var(--money-in-text)]">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              All records on this device are safely synced to BizFlow Cloud. Uninstalling
              and signing back in with <strong>{user.email}</strong> restores your
              transactions, people, leads, tasks, and documents.
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={syncing}
            onClick={() => void handleSyncNow()}
          >
            {syncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Sync Pending Records Now
          </Button>

          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={exporting}
            onClick={() => void handleExportBackup()}
          >
            {exporting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Export Cloud Backup (JSON)
          </Button>
        </div>

        {statusMessage && (
          <p className="text-[11px] text-[var(--muted-foreground)]">
            {statusMessage}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
