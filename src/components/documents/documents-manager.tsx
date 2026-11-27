"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Download,
  Edit3,
  FileText,
  FolderKanban,
  HardDrive,
  Loader2,
  Lock,
  Plus,
  Search,
  Settings,
  StickyNote,
  Target,
  UploadCloud,
  User,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import {
  EmptyState,
  InlineRoutePendingState,
} from "@/components/feedback/status-states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TablePagination } from "@/components/ui/table-pagination";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { WorkspaceDestinationField } from "@/components/workspace/workspace-destination-field";
import { useWorkspace } from "@/context/workspace-context";
import {
  createNoteAction,
  saveDocumentMetadataAction,
  updateNoteAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { formatCurrency } from "@/lib/format";
import {
  COMPACT_SELECT_CLASS,
  MODULE_ICON_TONES,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import { DOCUMENT_CATEGORIES } from "@/lib/validation/business-constants";

const DOCS_PAGE_SIZE = 25;
import type {
  DocumentCategory,
  DocumentMetadataRecord,
  NoteRecord,
} from "@/types/workspace";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}

export function DocumentsManager({
  documents,
  notes,
  people: initialPeople = [],
  leads: initialLeads = [],
  projects: initialProjects = [],
  transactions: initialTransactions = [],
  schemaPending,
  errorMessage,
  r2Configured,
  initialTab = "documents",
}: {
  documents: DocumentMetadataRecord[];
  notes: NoteRecord[];
  people?: { id: string; workspaceId: string; fullName: string }[];
  leads?: { id: string; workspaceId: string; leadName: string }[];
  projects?: { id: string; workspaceId: string; name: string }[];
  transactions?: { id: string; workspaceId: string; purpose: string; amount: number }[];
  schemaPending: boolean;
  errorMessage?: string;
  r2Configured: boolean;
  initialTab?: "documents" | "notes";
}) {
  const router = useRouter();
  const {
    workspaces,
    activeWorkspace,
    scopedWorkspaceIds,
    setActiveWorkspaceId,
  } = useWorkspace();
  const isConsolidated = activeWorkspace.kind === "consolidated";
  const personalWorkspace = workspaces.find((w) => w.kind === "personal");

  const [lazyOptions, setLazyOptions] = React.useState<{
    scopeKey: string;
    people: { id: string; workspaceId: string; fullName: string }[];
    leads: { id: string; workspaceId: string; leadName: string }[];
    projects: { id: string; workspaceId: string; name: string }[];
    transactions: { id: string; workspaceId: string; purpose: string; amount: number }[];
  } | null>(null);
  const scopeKey = React.useMemo(
    () => scopedWorkspaceIds.join(","),
    [scopedWorkspaceIds],
  );
  const ensureEntityOptionsLoaded = React.useCallback(async () => {
    if (
      initialPeople.length > 0 ||
      initialLeads.length > 0 ||
      initialProjects.length > 0 ||
      initialTransactions.length > 0 ||
      !scopeKey ||
      lazyOptions?.scopeKey === scopeKey
    ) {
      return;
    }
    try {
      const res = await fetch(
        `/api/workspace/entity-options?workspaceIds=${encodeURIComponent(scopeKey)}&includeTransactions=1`,
      );
      if (res.ok) {
        const json = (await res.json()) as {
          people?: { id: string; workspaceId: string; fullName: string }[];
          leads?: { id: string; workspaceId: string; leadName: string }[];
          projects?: { id: string; workspaceId: string; name: string }[];
          transactions?: { id: string; workspaceId: string; purpose: string; amount: number }[];
        };
        setLazyOptions({
          scopeKey,
          people: json.people ?? [],
          leads: json.leads ?? [],
          projects: json.projects ?? [],
          transactions: json.transactions ?? [],
        });
      }
    } catch {
      // Non-critical dropdown enrichment
    }
  }, [
    initialPeople.length,
    initialLeads.length,
    initialProjects.length,
    initialTransactions.length,
    scopeKey,
    lazyOptions?.scopeKey,
  ]);

  const people = lazyOptions?.scopeKey === scopeKey ? lazyOptions.people : initialPeople;
  const leads = lazyOptions?.scopeKey === scopeKey ? lazyOptions.leads : initialLeads;
  const projects = lazyOptions?.scopeKey === scopeKey ? lazyOptions.projects : initialProjects;
  const transactions =
    lazyOptions?.scopeKey === scopeKey ? lazyOptions.transactions : initialTransactions;

  const [optimisticDocs, setOptimisticDocs] = React.useState<
    DocumentMetadataRecord[]
  >([]);
  const localDocuments = React.useMemo(() => {
    const scopeSet = new Set(scopedWorkspaceIds);
    const existingKeys = new Set(documents.map((d) => d.r2ObjectKey));
    return [
      ...optimisticDocs.filter(
        (d) => !existingKeys.has(d.r2ObjectKey) && scopeSet.has(d.workspaceId),
      ),
      ...documents,
    ];
  }, [documents, optimisticDocs, scopedWorkspaceIds]);

  const [optimisticNotes, setOptimisticNotes] = React.useState<NoteRecord[]>(
    [],
  );
  const [noteEdits, setNoteEdits] = React.useState<
    Record<string, Partial<NoteRecord> & { baseContent: string }>
  >({});
  const localNotes = React.useMemo(() => {
    const scopeSet = new Set(scopedWorkspaceIds);
    const existingIds = new Set(notes.map((n) => n.id));
    return [
      ...optimisticNotes.filter(
        (n) => !existingIds.has(n.id) && scopeSet.has(n.workspaceId),
      ),
      ...notes,
    ].map((n) => {
      const ov = noteEdits[n.id];
      if (ov && n.content === ov.baseContent) {
        return { ...n, ...ov };
      }
      return n;
    });
  }, [notes, optimisticNotes, noteEdits, scopedWorkspaceIds]);

  React.useEffect(() => {
    function handleMutated(event: Event) {
      event.preventDefault();
      router.refresh();
    }
    window.addEventListener("business-os:record-mutated", handleMutated);
    return () => {
      window.removeEventListener("business-os:record-mutated", handleMutated);
    };
  }, [router]);

  const [tab, setTab] = React.useState<"documents" | "notes">(initialTab);
  const [docsPageState, setDocsPageState] = React.useState({ key: "", page: 1 });
  const [notesPageState, setNotesPageState] = React.useState({ key: "", page: 1 });

  // Document Upload State (only active when R2 is configured)
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [docWorkspaceOverride, setDocWorkspaceOverride] = React.useState<{
    scopeId: string;
    workspaceId: string;
  } | null>(null);
  const docWorkspaceId =
    docWorkspaceOverride && docWorkspaceOverride.scopeId === activeWorkspace.id
      ? docWorkspaceOverride.workspaceId
      : isConsolidated
        ? ""
        : activeWorkspace.id;

  const [category, setCategory] = React.useState<DocumentCategory>("bills");
  const [title, setTitle] = React.useState("");
  const [docLinks, setDocLinks] = React.useState<{
    workspaceId: string;
    personId: string;
    transactionId: string;
    projectId: string;
  }>({
    workspaceId: "",
    personId: "",
    transactionId: "",
    projectId: "",
  });
  const docPersonId =
    docLinks.workspaceId === docWorkspaceId ? docLinks.personId : "";
  const docTransactionId =
    docLinks.workspaceId === docWorkspaceId ? docLinks.transactionId : "";
  const docProjectId =
    docLinks.workspaceId === docWorkspaceId ? docLinks.projectId : "";

  const [selectedFile, setSelectedFile] = React.useState<File | null>(null);
  const [isDragging, setIsDragging] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [uploadProgressLabel, setUploadProgressLabel] = React.useState<string | null>(null);
  const [uploadMsg, setUploadMsg] = React.useState<string | null>(null);
  const [uploadErr, setUploadErr] = React.useState<string | null>(null);

  // Notes Filter & Search State
  const [noteSearch, setNoteSearch] = React.useState("");
  const deferredNoteSearch = React.useDeferredValue(noteSearch);
  const [noteWorkspaceFilter, setNoteWorkspaceFilter] = React.useState("all");

  // Create / Edit Note Dialog State (works 100% independently of R2)
  const [noteModalOpen, setNoteModalOpen] = React.useState(false);
  const [editingNote, setEditingNote] = React.useState<NoteRecord | null>(null);
  const [noteWorkspaceId, setNoteWorkspaceId] = React.useState("");
  const [noteTitle, setNoteTitle] = React.useState("");
  const [noteContent, setNoteContent] = React.useState("");
  const [notePersonId, setNotePersonId] = React.useState("");
  const [noteLeadId, setNoteLeadId] = React.useState("");
  const [noteProjectId, setNoteProjectId] = React.useState("");
  const [noteSaving, setNoteSaving] = React.useState(false);
  const [noteErr, setNoteErr] = React.useState<string | null>(null);

  const docScopedPeople = React.useMemo(
    () =>
      docWorkspaceId
        ? people.filter((p) => p.workspaceId === docWorkspaceId)
        : [],
    [people, docWorkspaceId],
  );
  const docScopedTransactions = React.useMemo(
    () =>
      docWorkspaceId
        ? transactions.filter((t) => t.workspaceId === docWorkspaceId)
        : [],
    [transactions, docWorkspaceId],
  );
  const docScopedProjects = React.useMemo(
    () =>
      docWorkspaceId
        ? projects.filter((p) => p.workspaceId === docWorkspaceId)
        : [],
    [projects, docWorkspaceId],
  );

  const noteScopedPeople = React.useMemo(
    () =>
      noteWorkspaceId
        ? people.filter((p) => p.workspaceId === noteWorkspaceId)
        : [],
    [people, noteWorkspaceId],
  );
  const noteScopedLeads = React.useMemo(
    () =>
      noteWorkspaceId
        ? leads.filter((l) => l.workspaceId === noteWorkspaceId)
        : [],
    [leads, noteWorkspaceId],
  );
  const noteScopedProjects = React.useMemo(
    () =>
      noteWorkspaceId
        ? projects.filter((p) => p.workspaceId === noteWorkspaceId)
        : [],
    [projects, noteWorkspaceId],
  );

  const filteredNotes = React.useMemo(() => {
    const q = deferredNoteSearch.trim().toLowerCase();
    return localNotes.filter((n) => {
      if (
        isConsolidated &&
        noteWorkspaceFilter !== "all" &&
        n.workspaceId !== noteWorkspaceFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        (n.title ?? "").toLowerCase().includes(q) ||
        n.content.toLowerCase().includes(q) ||
        (n.personName ?? "").toLowerCase().includes(q) ||
        (n.leadName ?? "").toLowerCase().includes(q) ||
        (n.projectName ?? "").toLowerCase().includes(q) ||
        n.workspaceName.toLowerCase().includes(q)
      );
    });
  }, [localNotes, deferredNoteSearch, noteWorkspaceFilter, isConsolidated]);

  const docsFilterKey = activeWorkspace.id;
  const docsPage = docsPageState.key === docsFilterKey ? docsPageState.page : 1;
  const setDocsPage = (nextPage: number) =>
    setDocsPageState({ key: docsFilterKey, page: nextPage });

  const notesFilterKey = `${deferredNoteSearch}|${noteWorkspaceFilter}|${activeWorkspace.id}`;
  const notesPage = notesPageState.key === notesFilterKey ? notesPageState.page : 1;
  const setNotesPage = (nextPage: number) =>
    setNotesPageState({ key: notesFilterKey, page: nextPage });

  const totalDocsPages = Math.max(1, Math.ceil(localDocuments.length / DOCS_PAGE_SIZE));
  const safeDocsPage = Math.min(docsPage, totalDocsPages);
  const paginatedDocs = React.useMemo(
    () =>
      localDocuments.slice(
        (safeDocsPage - 1) * DOCS_PAGE_SIZE,
        safeDocsPage * DOCS_PAGE_SIZE,
      ),
    [localDocuments, safeDocsPage],
  );

  const totalNotesPages = Math.max(1, Math.ceil(filteredNotes.length / DOCS_PAGE_SIZE));
  const safeNotesPage = Math.min(notesPage, totalNotesPages);
  const paginatedNotes = React.useMemo(
    () =>
      filteredNotes.slice(
        (safeNotesPage - 1) * DOCS_PAGE_SIZE,
        safeNotesPage * DOCS_PAGE_SIZE,
      ),
    [filteredNotes, safeNotesPage],
  );

  function openCreateNoteModal() {
    void ensureEntityOptionsLoaded();
    setEditingNote(null);
    setNoteWorkspaceId(isConsolidated ? "" : activeWorkspace.id);
    setNoteTitle("");
    setNoteContent("");
    setNotePersonId("");
    setNoteLeadId("");
    setNoteProjectId("");
    setNoteErr(null);
    setNoteModalOpen(true);
  }

  function openEditNoteModal(note: NoteRecord) {
    void ensureEntityOptionsLoaded();
    setEditingNote(note);
    setNoteWorkspaceId(note.workspaceId);
    setNoteTitle(note.title ?? "");
    setNoteContent(note.content);
    setNotePersonId(note.personId ?? "");
    setNoteLeadId(note.leadId ?? "");
    setNoteProjectId(note.projectId ?? "");
    setNoteErr(null);
    setNoteModalOpen(true);
  }

  async function handleSaveNote(e: React.FormEvent) {
    e.preventDefault();
    if (noteSaving) return;
    if (!noteWorkspaceId) {
      setNoteErr("Choose a destination company or Personal workspace first.");
      return;
    }

    setNoteSaving(true);
    setNoteErr(null);

    const res = editingNote
      ? await updateNoteAction({
          noteId: editingNote.id,
          workspaceId: editingNote.workspaceId,
          title: noteTitle,
          content: noteContent,
          personId: notePersonId,
          leadId: noteLeadId,
          projectId: noteProjectId,
        })
      : await createNoteAction({
          workspaceId: noteWorkspaceId,
          title: noteTitle,
          content: noteContent,
          personId: notePersonId,
          leadId: noteLeadId,
          projectId: noteProjectId,
        });

    setNoteSaving(false);
    if (res.status === "error") {
      setNoteErr(res.message ?? "Unable to save note.");
      return;
    }

    const targetWs = workspaces.find((w) => w.id === noteWorkspaceId);
    if (editingNote) {
      setNoteEdits((prev) => ({
        ...prev,
        [editingNote.id]: {
          baseContent: editingNote.content,
          title: noteTitle.trim() || null,
          content: noteContent.trim(),
          personId: notePersonId || null,
          personName:
            people.find((p) => p.id === notePersonId)?.fullName ?? null,
          leadId: noteLeadId || null,
          leadName:
            leads.find((l) => l.id === noteLeadId)?.leadName ?? null,
          projectId: noteProjectId || null,
          projectName:
            projects.find((p) => p.id === noteProjectId)?.name ?? null,
        },
      }));
    } else {
      const optimisticId =
        (res.data as { id?: string } | undefined)?.id ?? `temp-${Date.now()}`;
      setOptimisticNotes((prev) => [
        {
          id: optimisticId,
          workspaceId: noteWorkspaceId,
          workspaceName: targetWs?.name ?? "Workspace",
          title: noteTitle.trim() || null,
          content: noteContent.trim(),
          personId: notePersonId || null,
          personName:
            people.find((p) => p.id === notePersonId)?.fullName ?? null,
          leadId: noteLeadId || null,
          leadName: leads.find((l) => l.id === noteLeadId)?.leadName ?? null,
          projectId: noteProjectId || null,
          projectName:
            projects.find((p) => p.id === noteProjectId)?.name ?? null,
          createdAt: new Date().toISOString(),
        },
        ...prev,
      ]);
    }

    setNoteModalOpen(false);
    invalidateModulesForDomain("document");
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!r2Configured || !selectedFile || uploading) return;
    if (!docWorkspaceId) {
      setUploadErr("Choose a company or Personal workspace before uploading.");
      return;
    }

    setUploading(true);
    setUploadErr(null);
    setUploadMsg(null);
    setUploadProgressLabel("Preparing secure upload URL...");

    try {
      const intentRes = await fetch("/api/documents/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: docWorkspaceId,
          category,
          title,
          fileName: selectedFile.name,
          mimeType: selectedFile.type || "application/octet-stream",
          fileSizeBytes: selectedFile.size,
          personId: docPersonId || null,
          transactionId: docTransactionId || null,
          projectId: docProjectId || null,
        }),
      });

      const intentData = await intentRes.json();
      if (!intentRes.ok) {
        setUploadErr(intentData.error ?? "Unable to prepare upload.");
        setUploading(false);
        setUploadProgressLabel(null);
        return;
      }

      setUploadProgressLabel(`Uploading ${selectedFile.name}...`);
      const putRes = await fetch(intentData.uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": selectedFile.type || "application/octet-stream",
        },
        body: selectedFile,
      });

      if (!putRes.ok) {
        setUploadErr("Private file storage rejected the upload.");
        setUploading(false);
        setUploadProgressLabel(null);
        return;
      }

      setUploadProgressLabel("Saving document metadata...");
      const metaRes = await saveDocumentMetadataAction({
        workspaceId: docWorkspaceId,
        category,
        title,
        fileName: selectedFile.name,
        mimeType: selectedFile.type || "application/octet-stream",
        fileSizeBytes: selectedFile.size,
        r2ObjectKey: intentData.objectKey,
        personId: docPersonId || null,
        transactionId: docTransactionId || null,
        projectId: docProjectId || null,
      });

      if (metaRes.status === "error") {
        setUploadErr(metaRes.message ?? "Failed to record metadata.");
      } else {
        setUploadMsg("File uploaded privately to document storage.");
        const targetWs = workspaces.find((w) => w.id === docWorkspaceId);
        setOptimisticDocs((prev) => [
          {
            id: `temp-${Date.now()}`,
            workspaceId: docWorkspaceId,
            workspaceName: targetWs?.name ?? "Workspace",
            category,
            title: title.trim() || selectedFile.name,
            fileName: selectedFile.name,
            mimeType: selectedFile.type || "application/octet-stream",
            fileSizeBytes: selectedFile.size,
            r2ObjectKey: intentData.objectKey,
            personId: docPersonId || null,
            personName:
              people.find((p) => p.id === docPersonId)?.fullName ?? null,
            transactionId: docTransactionId || null,
            projectId: docProjectId || null,
            createdAt: new Date().toISOString(),
          },
          ...prev,
        ]);
        setTitle("");
        setDocLinks({
          workspaceId: docWorkspaceId,
          personId: "",
          transactionId: "",
          projectId: "",
        });
        setSelectedFile(null);
        if (fileInputRef.current) fileInputRef.current.value = "";
        invalidateModulesForDomain("document");
      }
    } catch {
      setUploadErr("Network error while uploading file.");
    } finally {
      setUploading(false);
      setUploadProgressLabel(null);
    }
  }

  async function handleDownload(docId: string) {
    const res = await fetch("/api/documents/download-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ documentId: docId }),
    });
    const data = await res.json();
    if (res.ok && data.downloadUrl) {
      window.open(data.downloadUrl, "_blank", "noopener,noreferrer");
    }
  }

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border",
              MODULE_ICON_TONES.documents,
            )}
          >
            <FileText className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
              Documents & Notes
            </h1>
            <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
              Private file vault and workspace notes for {activeWorkspace.name}.
            </p>
          </div>
        </div>

        <Button
          size="sm"
          onClick={openCreateNoteModal}
          className="self-start"
        >
          <Plus className="h-4 w-4" />
          Create Note
        </Button>
      </div>

      {(schemaPending || errorMessage) && (
        <SchemaPendingNotice
          moduleName="Documents & Notes"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as "documents" | "notes")}
        className="space-y-4"
      >
        <TabsList>
          <TabsTrigger value="documents">
            Documents ({localDocuments.length})
          </TabsTrigger>
          <TabsTrigger value="notes">Notes ({localNotes.length})</TabsTrigger>
        </TabsList>

        {/* DOCUMENTS TAB */}
        <TabsContent value="documents" className="space-y-4">
          {!r2Configured ? (
            <Card className="p-4 sm:p-5 border-[#F4C39B] bg-[#FCE6D2]/40">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#F4C39B] bg-[var(--surface)] text-[#7D471F]">
                    <HardDrive className="h-4 w-4" />
                  </div>
                  <div className="space-y-0.5">
                    <h2 className="text-sm font-semibold text-[var(--foreground)]">
                      Private document uploads are not configured yet
                    </h2>
                    <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
                      Connect private object storage in Settings to upload bills,
                      payment proofs, agreements, and property files. Your
                      Notes tab remains fully active without external file
                      storage.
                    </p>
                  </div>
                </div>
                <Link
                  href="/settings?tab=security#storage-config"
                  className={cn(
                    buttonVariants({ variant: "outline", size: "sm" }),
                    "self-start shrink-0",
                  )}
                >
                  <Settings className="h-3.5 w-3.5" />
                  Settings → Security & Storage
                </Link>
              </div>
            </Card>
          ) : (
            <Card>
              <CardHeader className="border-b border-[var(--border)] bg-[#FCE6D2]/30 pb-3">
                <CardTitle className="flex items-center gap-2">
                  <UploadCloud className="h-4 w-4 text-[#7D471F]" />
                  Upload Private Document
                </CardTitle>
                <CardDescription>
                  Files are encrypted in transit and stored privately per
                  workspace.
                </CardDescription>
              </CardHeader>
              <CardContent className="pt-4">
                <form onSubmit={handleUpload} className="space-y-3.5">
                  <WorkspaceDestinationField
                    id="doc-workspace"
                    label="Workspace *"
                    value={docWorkspaceId}
                    onChange={(id) => {
                      setDocWorkspaceOverride({
                        scopeId: activeWorkspace.id,
                        workspaceId: id,
                      });
                      setDocLinks({
                        workspaceId: id,
                        personId: "",
                        transactionId: "",
                        projectId: "",
                      });
                    }}
                  />

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                        Document Title *
                      </label>
                      <Input
                        required
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="Enter document title"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                        Category *
                      </label>
                      <select
                        value={category}
                        onChange={(e) =>
                          setCategory(e.target.value as DocumentCategory)
                        }
                        className={SELECT_CONTROL_CLASS}
                      >
                        {DOCUMENT_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c.replace("_", " ")}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Interactive Dropzone */}
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDragging(false);
                      const f = e.dataTransfer.files?.[0];
                      if (f) setSelectedFile(f);
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    className={cn(
                      "flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-5 text-center transition-colors",
                      isDragging
                        ? "border-[#7D471F] bg-[#FCE6D2]/50"
                        : "border-[var(--border-strong)] bg-[var(--surface-subtle)]/40 hover:bg-[var(--surface-subtle)]",
                    )}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      className="sr-only"
                      accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.m4a,.mp3,.wav"
                      onChange={(e) =>
                        setSelectedFile(e.target.files?.[0] ?? null)
                      }
                    />
                    <UploadCloud className="h-5 w-5 text-[#7D471F] mb-1.5" />
                    {selectedFile ? (
                      <div className="text-xs font-semibold text-[var(--foreground)]">
                        {selectedFile.name} · {formatBytes(selectedFile.size)}
                      </div>
                    ) : (
                      <>
                        <div className="text-xs font-medium text-[var(--foreground)]">
                          Drop a file here or click to browse
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                          PDF, JPG, PNG, WEBP, HEIC or audio notes (max 15 MB)
                        </div>
                      </>
                    )}
                  </div>

                  {/* Optional Linked Person, Transaction or Project */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                        Linked Person (optional)
                      </label>
                      <select
                        disabled={!docWorkspaceId}
                        value={docPersonId}
                        onFocus={() => void ensureEntityOptionsLoaded()}
                        onChange={(e) =>
                          setDocLinks({
                            workspaceId: docWorkspaceId,
                            personId: e.target.value,
                            transactionId: docTransactionId,
                            projectId: docProjectId,
                          })
                        }
                        className={SELECT_CONTROL_CLASS}
                      >
                        <option value="">None</option>
                        {docScopedPeople.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.fullName}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                        Linked Transaction (optional)
                      </label>
                      <select
                        disabled={!docWorkspaceId}
                        value={docTransactionId}
                        onFocus={() => void ensureEntityOptionsLoaded()}
                        onChange={(e) =>
                          setDocLinks({
                            workspaceId: docWorkspaceId,
                            personId: docPersonId,
                            transactionId: e.target.value,
                            projectId: docProjectId,
                          })
                        }
                        className={SELECT_CONTROL_CLASS}
                      >
                        <option value="">None</option>
                        {docScopedTransactions.map((tx) => (
                          <option key={tx.id} value={tx.id}>
                            {tx.purpose} ({formatCurrency(tx.amount)})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                        Linked Project (optional)
                      </label>
                      <select
                        disabled={!docWorkspaceId}
                        value={docProjectId}
                        onFocus={() => void ensureEntityOptionsLoaded()}
                        onChange={(e) =>
                          setDocLinks({
                            workspaceId: docWorkspaceId,
                            personId: docPersonId,
                            transactionId: docTransactionId,
                            projectId: e.target.value,
                          })
                        }
                        className={SELECT_CONTROL_CLASS}
                      >
                        <option value="">None</option>
                        {docScopedProjects.map((pr) => (
                          <option key={pr.id} value={pr.id}>
                            {pr.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {uploadProgressLabel && (
                    <div className="flex items-center gap-2 rounded-xl border border-[var(--net-border)] bg-[var(--net-bg)] px-3 py-2 text-xs text-[var(--net-text)]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>{uploadProgressLabel}</span>
                    </div>
                  )}
                  {uploadErr && (
                    <p className="rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                      {uploadErr}
                    </p>
                  )}
                  {uploadMsg && (
                    <p className="rounded-xl border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-3 py-2 text-xs text-[var(--money-in-text)]">
                      {uploadMsg}
                    </p>
                  )}

                  <div className="flex justify-end">
                    <Button
                      type="submit"
                      size="sm"
                      disabled={
                        !docWorkspaceId ||
                        !selectedFile ||
                        !title.trim() ||
                        uploading
                      }
                    >
                      {uploading && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      Upload Document
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}

          {localDocuments.length === 0 ? (
            <EmptyState
              icon={<FileText className="h-4 w-4" />}
              title="Your document vault is empty."
              description={
                r2Configured
                  ? "Upload bills, payment proofs, contracts, or property records above."
                  : "Once storage is configured in Settings, your uploaded files and payment proofs will appear here."
              }
              actionLabel={r2Configured ? undefined : "Open Security & Storage"}
              actionHref={
                r2Configured ? undefined : "/settings?tab=security#storage-config"
              }
            />
          ) : (
            <>
              <Card className="divide-y divide-[var(--border)]">
                {paginatedDocs.map((doc) => (
                <div
                  key={doc.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-4 transition-colors hover:bg-[var(--surface-subtle)]/50"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-[var(--foreground)]">
                      {doc.title}
                    </div>
                    <div className="text-xs text-[var(--muted-foreground)]">
                      {doc.fileName} · {formatBytes(doc.fileSizeBytes)} ·{" "}
                      {doc.workspaceName} · {formatShortDate(doc.createdAt)}
                      {doc.personName ? ` · ${doc.personName}` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="peach">
                      {doc.category.replace("_", " ")}
                    </Badge>
                    {r2Configured && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleDownload(doc.id)}
                      >
                        <Download className="h-3.5 w-3.5" />
                        Open
                      </Button>
                    )}
                  </div>
                </div>
              ))}
              </Card>
              <TablePagination
                page={safeDocsPage}
                totalPages={totalDocsPages}
                totalItems={localDocuments.length}
                pageSize={DOCS_PAGE_SIZE}
                onPageChange={setDocsPage}
                label="documents"
              />
            </>
          )}
        </TabsContent>

        {/* NOTES TAB (Always active independently of file storage) */}
        <TabsContent value="notes" className="space-y-4">
          <Card>
            <CardContent className="p-3.5 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
                <Input
                  value={noteSearch}
                  onChange={(e) => setNoteSearch(e.target.value)}
                  placeholder="Search notes by title, content, person, lead, or project..."
                  className="pl-9"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isConsolidated && (
                  <select
                    value={noteWorkspaceFilter}
                    onChange={(e) => setNoteWorkspaceFilter(e.target.value)}
                    aria-label="Filter notes by company"
                    className={COMPACT_SELECT_CLASS}
                  >
                    <option value="all">All companies</option>
                    {workspaces
                      .filter((w) => w.kind === "company")
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                  </select>
                )}

                {personalWorkspace && activeWorkspace.kind !== "personal" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setActiveWorkspaceId(personalWorkspace.id)}
                  >
                    <Lock className="h-3.5 w-3.5 text-[var(--net-accent)]" />
                    Personal Notes
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          {filteredNotes.length === 0 ? (
            <EmptyState
              icon={<StickyNote className="h-4 w-4" />}
              title="No notes saved in this workspace."
              description="Save reminders, call notes, site observations, and project context directly inside PostgreSQL — no external file storage required."
              actionLabel="Create Note"
              onAction={openCreateNoteModal}
            />
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {paginatedNotes.map((n) => (
                <Card key={n.id} tone="peach" className="p-4 flex flex-col justify-between gap-3">
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-sm font-semibold text-[#7D471F]">
                        {n.title ?? "Note"}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Badge variant="outline">{n.workspaceName}</Badge>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => openEditNoteModal(n)}
                          className="h-7 px-2 text-xs"
                        >
                          <Edit3 className="h-3 w-3" />
                          Edit
                        </Button>
                      </div>
                    </div>

                    <p className="text-xs text-[var(--foreground)] whitespace-pre-wrap leading-relaxed">
                      {n.content}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F4C39B]/70 pt-2 text-[11px] text-[var(--muted-foreground)]">
                    <div className="flex flex-wrap items-center gap-2">
                      {n.personName && (
                        <span className="inline-flex items-center gap-1 text-[var(--foreground)]">
                          <User className="h-3 w-3" />
                          {n.personName}
                        </span>
                      )}
                      {n.leadName && (
                        <span className="inline-flex items-center gap-1 text-[var(--foreground)]">
                          <Target className="h-3 w-3" />
                          {n.leadName}
                        </span>
                      )}
                      {n.projectName && (
                        <span className="inline-flex items-center gap-1 text-[var(--foreground)]">
                          <FolderKanban className="h-3 w-3" />
                          {n.projectName}
                        </span>
                      )}
                    </div>
                    <span className="tabular-nums">
                      {formatShortDate(n.createdAt)}
                    </span>
                  </div>
                </Card>
              ))}
              </div>
              <TablePagination
                page={safeNotesPage}
                totalPages={totalNotesPages}
                totalItems={filteredNotes.length}
                pageSize={DOCS_PAGE_SIZE}
                onPageChange={setNotesPage}
                label="notes"
              />
            </>
          )}
        </TabsContent>
      </Tabs>

      {/* Create / Edit Note Dialog */}
      <Dialog open={noteModalOpen} onOpenChange={setNoteModalOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>{editingNote ? "Edit Note" : "Create Note"}</DialogTitle>
            <DialogDescription>
              Saved directly to your workspace database and optionally linked to
              a person, lead, or project.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveNote} className="space-y-3.5 p-5 pt-4">
            {!editingNote ? (
              <WorkspaceDestinationField
                id="note-workspace"
                label="Workspace *"
                value={noteWorkspaceId}
                onChange={(id) => {
                  setNoteWorkspaceId(id);
                  setNotePersonId("");
                  setNoteLeadId("");
                  setNoteProjectId("");
                }}
              />
            ) : (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-xs text-[var(--foreground)]">
                Workspace: <strong>{editingNote.workspaceName}</strong>
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                Title (optional)
              </label>
              <Input
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                placeholder="Enter note title"
                autoFocus
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                Content *
              </label>
              <Textarea
                rows={4}
                required
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder="Write your note..."
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Person (optional)
                </label>
                <select
                  disabled={!noteWorkspaceId}
                  value={notePersonId}
                  onChange={(e) => setNotePersonId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="">None</option>
                  {noteScopedPeople.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Lead (optional)
                </label>
                <select
                  disabled={!noteWorkspaceId}
                  value={noteLeadId}
                  onChange={(e) => setNoteLeadId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="">None</option>
                  {noteScopedLeads.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.leadName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Project (optional)
                </label>
                <select
                  disabled={!noteWorkspaceId}
                  value={noteProjectId}
                  onChange={(e) => setNoteProjectId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="">None</option>
                  {noteScopedProjects.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {noteErr && (
              <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {noteErr}
              </p>
            )}

            <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setNoteModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={noteSaving}>
                {noteSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {editingNote ? "Save Changes" : "Save Note"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

type CachedDocumentsPayload = {
  documents: DocumentMetadataRecord[];
  notes: NoteRecord[];
};

export function DocumentsCacheSync({
  data,
  schemaPending,
  errorMessage,
}: {
  data: CachedDocumentsPayload;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="documents"
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function DocumentsCachedFallback({
  r2Configured = false,
}: {
  r2Configured?: boolean;
}) {
  const cached =
    useCachedModuleSnapshot<CachedDocumentsPayload>("documents");
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Documents & Notes"
        description="Loading uploaded files and structured business notes..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <DocumentsManager
        documents={cached.data.documents}
        notes={cached.data.notes}
        schemaPending={cached.schemaPending}
        r2Configured={r2Configured}
      />
    </>
  );
}
