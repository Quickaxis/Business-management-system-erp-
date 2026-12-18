"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Building2,
  Download,
  Edit3,
  Eye,
  FilePlus2,
  FileText,
  Folder,
  FolderKanban,
  FolderPlus,
  HardDrive,
  Landmark,
  LayoutGrid,
  List,
  Loader2,
  MapPin,
  Mic,
  MoreHorizontal,
  Plus,
  ReceiptIndianRupee,
  Search,
  Settings,
  Share2,
  StickyNote,
  Target,
  Trash2,
  UploadCloud,
  User,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import {
  BulkUploadModal,
  type UploadDestinationKind,
} from "@/components/documents/bulk-upload-modal";
import { DocumentCategoryModal } from "@/components/documents/document-category-modal";
import { DocumentBreadcrumbNav } from "@/components/documents/document-breadcrumb-nav";
import { NestedFolderExplorer } from "@/components/documents/nested-folder-explorer";
import { DocumentFileCard } from "@/components/documents/document-file-card";
import {
  isAudioVaultDocument,
  isPaymentProofDocument,
  isStrictlyPersonalDocument,
} from "@/lib/documents/folders";
import { DocumentPreviewModal } from "@/components/documents/document-preview-modal";
import { DocumentShareModal } from "@/components/documents/document-share-modal";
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
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { TablePagination } from "@/components/ui/table-pagination";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { resolveDefaultDestinationWorkspaceId } from "@/components/workspace/workspace-destination-field";
import { useWorkspace } from "@/context/workspace-context";
import {
  createDocumentCollectionAction,
  createNoteAction,
  createProjectAction,
  deleteDocumentCollectionAction,
  deleteNoteAction,
  deleteTransactionDocumentAction,
  permanentlyDeleteDocumentFolderAction,
  permanentlyDeleteRecycledItemAction,
  renameDocumentCollectionAction,
  restoreDocumentFolderAction,
  restoreRecycledItemAction,
  updateDocumentMetadataAction,
  updateNoteAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { dedupeDocumentRecords } from "@/lib/documents/dedupe";
import {
  COMPACT_SELECT_CLASS,
  MODULE_ICON_TONES,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  DOCUMENT_CATEGORIES,
  PROJECT_STATUSES,
} from "@/lib/validation/business-constants";
import type {
  DocumentCategory,
  DocumentMetadataRecord,
  NoteRecord,
  WorkspaceDocumentCategory,
} from "@/types/workspace";

const PdfBuilderModal = dynamic(
  () =>
    import("@/components/documents/pdf-builder-modal").then(
      (mod) => mod.PdfBuilderModal,
    ),
  { ssr: false },
);

const DOCS_PAGE_SIZE = 24;

type TopNavTab =
  | "library"
  | "personal"
  | "companies"
  | "projects"
  | "property"
  | "audio"
  | "proofs"
  | "other"
  | "collection"
  | "notes"
  | "all_files"
  | "recycle_bin";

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

function getLatestDateLabel(docs: DocumentMetadataRecord[]): string {
  if (docs.length === 0) return "No files yet";
  const sorted = [...docs].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
  return `Updated ${formatShortDate(sorted[0].createdAt)}`;
}

function isPropertyDocument(doc: DocumentMetadataRecord): boolean {
  if (doc.category === "property_documents" || Boolean(doc.projectId)) {
    return true;
  }
  const customLower = (doc.customCategoryName ?? "").toLowerCase();
  return (
    customLower.includes("property") ||
    customLower.includes("land") ||
    customLower.includes("deed") ||
    customLower.includes("registry") ||
    customLower.includes("patta") ||
    customLower.includes("mutation") ||
    customLower.includes("jamabandi")
  );
}

function isConvertibleToPdf(mimeType: string): boolean {
  const m = mimeType.toLowerCase();
  return (
    m === "image/jpeg" ||
    m === "image/jpg" ||
    m === "image/png" ||
    m === "image/webp" ||
    m === "image/heic"
  );
}

function matchesFileTypeFilter(mimeType: string, typeFilter: string): boolean {
  if (typeFilter === "all") return true;
  const m = mimeType.toLowerCase();
  if (typeFilter === "pdf") return m === "application/pdf";
  if (typeFilter === "image") return m.startsWith("image/");
  if (typeFilter === "audio") return m.startsWith("audio/");
  if (typeFilter === "csv") return m === "text/csv";
  return true;
}

function matchesDateFilter(iso: string, dateFilter: string): boolean {
  if (dateFilter === "all") return true;
  const created = new Date(iso).getTime();
  if (Number.isNaN(created)) return false;
  const now = new Date();
  if (dateFilter === "today") {
    return (
      created >=
      new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    );
  }
  if (dateFilter === "7d") {
    return created >= Date.now() - 7 * 24 * 60 * 60 * 1000;
  }
  if (dateFilter === "30d") {
    return created >= Date.now() - 30 * 24 * 60 * 60 * 1000;
  }
  if (dateFilter === "year") {
    return created >= new Date(now.getFullYear(), 0, 1).getTime();
  }
  return true;
}

export function DocumentsManager({
  documents,
  notes,
  documentCategoriesByWorkspace = {},
  companyLogosByWorkspace = {},
  people: initialPeople = [],
  leads: initialLeads = [],
  projects: initialProjects = [],
  transactions: initialTransactions = [],
  dmsRefs,
  schemaPending,
  errorMessage,
  r2Configured,
  initialTab = "documents",
  initialView,
  initialCompanyId = null,
  initialProjectId = null,
  initialPropertyId = null,
  initialCollectionId = null,
}: {
  documents: DocumentMetadataRecord[];
  notes: NoteRecord[];
  documentCategoriesByWorkspace?: Record<string, WorkspaceDocumentCategory[]>;
  companyLogosByWorkspace?: Record<string, string | null>;
  people?: { id: string; workspaceId: string; fullName: string }[];
  leads?: { id: string; workspaceId: string; leadName: string }[];
  projects?: { id: string; workspaceId: string; name: string }[];
  transactions?: {
    id: string;
    workspaceId: string;
    purpose: string;
    amount: number;
  }[];
  dmsRefs?: {
    properties: import("@/types/workspace").PropertyRecord[];
    projects: {
      id: string;
      workspaceId: string;
      name: string;
      status: string;
      description: string | null;
      location?: string | null;
    }[];
    projectFolders: import("@/types/workspace").ProjectFolderRecord[];
    documentFolders?: import("@/types/workspace").DocumentFolderRecord[];
    documentCollections?: import("@/types/workspace").DocumentCollectionRecord[];
    deletedDocuments?: import("@/types/workspace").DeletedDocumentRecord[];
    deletedFolders?: import("@/types/workspace").DeletedFolderRecord[];
    scanJobDocumentIds?: string[];
    dmsSchemaPending?: boolean;
    people: { id: string; workspaceId: string; fullName: string }[];
    leads: { id: string; workspaceId: string; leadName: string }[];
    transactions: {
      id: string;
      workspaceId: string;
      purpose: string;
      amount: number;
    }[];
  };
  schemaPending: boolean;
  errorMessage?: string;
  r2Configured: boolean;
  initialTab?: "documents" | "notes";
  initialView?: string;
  initialCompanyId?: string | null;
  initialProjectId?: string | null;
  initialPropertyId?: string | null;
  initialCollectionId?: string | null;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace, scopedWorkspaceIds } = useWorkspace();

  const scopeKey = scopedWorkspaceIds.join(",");
  const [lazyOptions, setLazyOptions] = React.useState<{
    scopeKey: string;
    people: { id: string; workspaceId: string; fullName: string }[];
    leads: { id: string; workspaceId: string; leadName: string }[];
    projects: { id: string; workspaceId: string; name: string }[];
    transactions: {
      id: string;
      workspaceId: string;
      purpose: string;
      amount: number;
    }[];
  } | null>(null);

  const ensureEntityOptionsLoaded = React.useCallback(async () => {
    if (
      initialPeople.length > 0 ||
      initialLeads.length > 0 ||
      initialProjects.length > 0 ||
      initialTransactions.length > 0 ||
      lazyOptions?.scopeKey === scopeKey
    ) {
      return;
    }
    try {
      const res = await fetch(
        "/api/workspace/entity-options?include=people,leads,projects,transactions",
        { cache: "no-store" },
      );
      if (res.ok) {
        const json = (await res.json()) as {
          people?: { id: string; workspaceId: string; fullName: string }[];
          leads?: { id: string; workspaceId: string; leadName: string }[];
          projects?: { id: string; workspaceId: string; name: string }[];
          transactions?: {
            id: string;
            workspaceId: string;
            purpose: string;
            amount: number;
          }[];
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

  const people =
    lazyOptions?.scopeKey === scopeKey ? lazyOptions.people : initialPeople;
  const leads =
    lazyOptions?.scopeKey === scopeKey ? lazyOptions.leads : initialLeads;
  const projects =
    lazyOptions?.scopeKey === scopeKey ? lazyOptions.projects : initialProjects;
  const transactions =
    lazyOptions?.scopeKey === scopeKey
      ? lazyOptions.transactions
      : initialTransactions;

  // Local optimistic state
  const [optimisticDocs, setOptimisticDocs] = React.useState<
    DocumentMetadataRecord[]
  >([]);
  const [deletedDocIds, setDeletedDocIds] = React.useState<Set<string>>(
    () => new Set(),
  );
  const localDocuments = React.useMemo(() => {
    const scopeSet = new Set(scopedWorkspaceIds);
    const merged = [
      ...documents.filter((d) => !deletedDocIds.has(d.id)),
      ...optimisticDocs.filter(
        (d) => scopeSet.has(d.workspaceId) && !deletedDocIds.has(d.id),
      ),
    ];
    return dedupeDocumentRecords(merged);
  }, [documents, optimisticDocs, scopedWorkspaceIds, deletedDocIds]);

  const [optimisticNotes, setOptimisticNotes] = React.useState<NoteRecord[]>(
    [],
  );
  const [deletedNoteIds, setDeletedNoteIds] = React.useState<Set<string>>(
    () => new Set(),
  );
  const [noteEdits, setNoteEdits] = React.useState<
    Record<string, Partial<NoteRecord> & { baseContent: string }>
  >({});
  const localNotes = React.useMemo(() => {
    const scopeSet = new Set(scopedWorkspaceIds);
    const existingIds = new Set(notes.map((n) => n.id));
    return [
      ...optimisticNotes.filter(
        (n) =>
          !existingIds.has(n.id) &&
          scopeSet.has(n.workspaceId) &&
          !deletedNoteIds.has(n.id),
      ),
      ...notes
        .filter((n) => !deletedNoteIds.has(n.id))
        .map((n) => {
          const edit = noteEdits[n.id];
          if (!edit || edit.baseContent !== n.content) return n;
          return { ...n, ...edit };
        }),
    ];
  }, [notes, optimisticNotes, noteEdits, scopedWorkspaceIds, deletedNoteIds]);

  const [optimisticCategories, setOptimisticCategories] = React.useState<
    WorkspaceDocumentCategory[]
  >([]);
  const categoriesMap = React.useMemo(() => {
    const merged: Record<string, WorkspaceDocumentCategory[]> = {
      ...documentCategoriesByWorkspace,
    };
    for (const cat of optimisticCategories) {
      const list = merged[cat.workspaceId] ?? [];
      if (!list.some((c) => c.id === cat.id)) {
        merged[cat.workspaceId] = [...list, cat];
      }
    }
    return merged;
  }, [documentCategoriesByWorkspace, optimisticCategories]);

  // Workspace groups
  const personalWorkspaces = React.useMemo(
    () =>
      workspaces.filter(
        (w) => w.kind === "personal" && w.status !== "suspended",
      ),
    [workspaces],
  );
  const personalWorkspaceIds = React.useMemo(
    () => new Set(personalWorkspaces.map((w) => w.id)),
    [personalWorkspaces],
  );
  const companyWorkspaces = React.useMemo(
    () =>
      workspaces.filter(
        (w) => w.kind === "company" && w.status !== "suspended",
      ),
    [workspaces],
  );
  const writableWorkspaces = React.useMemo(
    () => [...personalWorkspaces, ...companyWorkspaces],
    [personalWorkspaces, companyWorkspaces],
  );
  const defaultPersonalId =
    personalWorkspaces[0]?.id ??
    resolveDefaultDestinationWorkspaceId(workspaces, activeWorkspace);

  // Navigation & folder drill-down state
  const [activeNavTab, setActiveNavTab] = React.useState<TopNavTab>(() => {
    if (initialTab === "notes") return "notes";
    const allowed: TopNavTab[] = [
      "library",
      "personal",
      "companies",
      "projects",
      "property",
      "audio",
      "proofs",
      "other",
      "collection",
      "notes",
      "all_files",
      "recycle_bin",
    ];
    if (initialView && allowed.includes(initialView as TopNavTab)) {
      return initialView as TopNavTab;
    }
    return "library";
  });
  const [selectedCompanyId, setSelectedCompanyId] = React.useState<
    string | null
  >(initialCompanyId);
  const [selectedProjectId, setSelectedProjectId] = React.useState<
    string | null
  >(initialProjectId);
  const [selectedPropertyId, setSelectedPropertyId] = React.useState<
    string | null
  >(initialPropertyId);
  const [selectedCollectionId, setSelectedCollectionId] = React.useState<
    string | null
  >(initialCollectionId);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (activeNavTab === "library") url.searchParams.delete("view");
    else url.searchParams.set("view", activeNavTab);
    if (selectedCompanyId) url.searchParams.set("companyId", selectedCompanyId);
    else url.searchParams.delete("companyId");
    if (selectedProjectId) url.searchParams.set("projectId", selectedProjectId);
    else url.searchParams.delete("projectId");
    if (selectedPropertyId) url.searchParams.set("propertyId", selectedPropertyId);
    else url.searchParams.delete("propertyId");
    if (selectedCollectionId) url.searchParams.set("collectionId", selectedCollectionId);
    else url.searchParams.delete("collectionId");
    window.history.replaceState(
      null,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
  }, [
    activeNavTab,
    selectedCompanyId,
    selectedProjectId,
    selectedPropertyId,
    selectedCollectionId,
  ]);

  // Projects Directory state
  const [projectSearch, setProjectSearch] = React.useState("");
  const [projectCompanyFilter, setProjectCompanyFilter] = React.useState("all");
  const [projectStatusFilter, setProjectStatusFilter] = React.useState("all");
  const [projectViewMode, setProjectViewMode] = React.useState<"grid" | "list">("grid");
  const [optimisticProjects, setOptimisticProjects] = React.useState<
    Array<{
      id: string;
      workspaceId: string;
      name: string;
      status: string;
      description: string | null;
      location?: string | null;
    }>
  >([]);
  const localProjects = React.useMemo(() => {
    const base = dmsRefs?.projects ?? [];
    const ids = new Set(base.map((p) => p.id));
    return [...optimisticProjects.filter((p) => !ids.has(p.id)), ...base];
  }, [dmsRefs?.projects, optimisticProjects]);

  const [projectModalOpen, setProjectModalOpen] = React.useState(false);
  const [newProjWorkspaceId, setNewProjWorkspaceId] = React.useState("");
  const [newProjName, setNewProjName] = React.useState("");
  const [newProjDescription, setNewProjDescription] = React.useState("");
  const [newProjStatus, setNewProjStatus] =
    React.useState<(typeof PROJECT_STATUSES)[number]>("active");
  const [newProjLocation, setNewProjLocation] = React.useState("");
  const [creatingProject, setCreatingProject] = React.useState(false);
  const [projectErr, setProjectErr] = React.useState<string | null>(null);

  // User-created Document Collections state
  const [collectionOverrides, setCollectionOverrides] = React.useState<{
    upserted: Record<string, import("@/types/workspace").DocumentCollectionRecord>;
    deletedIds: Record<string, true>;
  }>({ upserted: {}, deletedIds: {} });
  const localCollections = React.useMemo(() => {
    const base = dmsRefs?.documentCollections ?? [];
    const map = new Map<
      string,
      import("@/types/workspace").DocumentCollectionRecord
    >();
    for (const c of base) {
      if (!collectionOverrides.deletedIds[c.id]) map.set(c.id, c);
    }
    for (const c of Object.values(collectionOverrides.upserted)) {
      if (!collectionOverrides.deletedIds[c.id]) map.set(c.id, c);
    }
    return Array.from(map.values());
  }, [dmsRefs?.documentCollections, collectionOverrides]);

  const [collectionModalOpen, setCollectionModalOpen] = React.useState(false);
  const [newColKind, setNewColKind] = React.useState<"vault" | "collection">(
    "collection",
  );
  const [newColVaultType, setNewColVaultType] = React.useState<
    "personal" | "company" | "project" | "other"
  >("personal");
  const [newColParentScope, setNewColParentScope] = React.useState<
    "personal" | "company" | "project" | "property" | "audio" | "payment_proof" | "other"
  >("company");
  const [newColCategory, setNewColCategory] = React.useState("");
  const [newColWorkspaceId, setNewColWorkspaceId] = React.useState("");
  const [newColName, setNewColName] = React.useState("");
  const [newColDesc, setNewColDesc] = React.useState("");
  const [newColIcon, setNewColIcon] = React.useState("folder");
  const [newColColor, setNewColColor] = React.useState("blue");
  const [creatingCollection, setCreatingCollection] = React.useState(false);
  const [collectionErr, setCollectionErr] = React.useState<string | null>(null);

  // Recycle Bin state (inside Documents & Files)
  const [removedRecycleIds, setRemovedRecycleIds] = React.useState<
    Record<string, true>
  >({});
  const localDeletedDocs = React.useMemo(
    () =>
      (dmsRefs?.deletedDocuments ?? []).filter((d) => !removedRecycleIds[d.id]),
    [dmsRefs?.deletedDocuments, removedRecycleIds],
  );
  const [removedRecycleFolderIds, setRemovedRecycleFolderIds] = React.useState<
    Record<string, true>
  >({});
  const localDeletedFolders = React.useMemo(
    () =>
      (dmsRefs?.deletedFolders ?? []).filter(
        (f) => !removedRecycleFolderIds[f.id],
      ),
    [dmsRefs?.deletedFolders, removedRecycleFolderIds],
  );
  const [permDeleteTarget, setPermDeleteTarget] = React.useState<
    import("@/types/workspace").DeletedDocumentRecord | null
  >(null);
  const [permDeleteFolderTarget, setPermDeleteFolderTarget] = React.useState<
    import("@/types/workspace").DeletedFolderRecord | null
  >(null);
  const [recycleBusyId, setRecycleBusyId] = React.useState<string | null>(null);

  // Payment Proofs filters
  const [proofCompanyFilter, setProofCompanyFilter] = React.useState("all");
  const [proofDateFilter, setProofDateFilter] = React.useState("all");
  const [proofStatusFilter, setProofStatusFilter] = React.useState<
    "all" | "linked" | "unlinked"
  >("all");
  const [selectedFolderFilter, setSelectedFolderFilter] =
    React.useState<string>("all");
  const [selectedPropertyGroup, setSelectedPropertyGroup] =
    React.useState<string>("all");
  const [viewMode, setViewMode] = React.useState<"grid" | "list">("grid");

  // Search & secondary filters
  const [docSearch, setDocSearch] = React.useState("");
  const deferredDocSearch = React.useDeferredValue(docSearch);
  const [categoryFilter, setCategoryFilter] = React.useState("all");
  const [sourceFilter, setSourceFilter] = React.useState("all");
  const [fileTypeFilter, setFileTypeFilter] = React.useState("all");
  const [dateFilter, setDateFilter] = React.useState("all");
  const [personFilter, setPersonFilter] = React.useState("all");
  const [txFilter, setTxFilter] = React.useState("all");
  const [projectFilter, setProjectFilter] = React.useState("all");
  const [docsPage, setDocsPage] = React.useState(1);

  // Multi-select for PDF combiner
  const [selectedDocIds, setSelectedDocIds] = React.useState<Set<string>>(
    () => new Set(),
  );

  // Destination-first Bulk Upload Modal state
  const [uploadModalOpen, setUploadModalOpen] = React.useState(false);
  const [uploadDestKind, setUploadDestKind] =
    React.useState<UploadDestinationKind>("personal");
  const [docWorkspaceId, setDocWorkspaceId] =
    React.useState<string>(defaultPersonalId);
  const [categorySelection, setCategorySelection] = React.useState("other");
  const [uploadErr, setUploadErr] = React.useState<string | null>(null);
  const [uploadMsg, setUploadMsg] = React.useState<string | null>(null);

  // Modals
  const [categoryModalOpen, setCategoryModalOpen] = React.useState(false);
  const [categoryModalWorkspaceId, setCategoryModalWorkspaceId] =
    React.useState<string>(defaultPersonalId);
  const [previewDoc, setPreviewDoc] =
    React.useState<DocumentMetadataRecord | null>(null);
  const [shareDoc, setShareDoc] =
    React.useState<DocumentMetadataRecord | null>(null);
  const [pdfModalDocs, setPdfModalDocs] = React.useState<
    DocumentMetadataRecord[] | null
  >(null);

  // Edit Document Modal
  const [editingDoc, setEditingDoc] =
    React.useState<DocumentMetadataRecord | null>(null);
  const [editTitle, setEditTitle] = React.useState("");
  const [editWorkspaceId, setEditWorkspaceId] = React.useState("");
  const [editCategorySelection, setEditCategorySelection] =
    React.useState("other");
  const [editPersonId, setEditPersonId] = React.useState("");
  const [editTxId, setEditTxId] = React.useState("");
  const [editProjectId, setEditProjectId] = React.useState("");
  const [editSaving, setEditSaving] = React.useState(false);
  const [editErr, setEditErr] = React.useState<string | null>(null);

  // Notes state
  const [noteSearch, setNoteSearch] = React.useState("");
  const deferredNoteSearch = React.useDeferredValue(noteSearch);
  const [noteWorkspaceFilter, setNoteWorkspaceFilter] = React.useState("all");
  const [notesPage, setNotesPage] = React.useState(1);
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

  const scanJobDocSet = React.useMemo(
    () => new Set(dmsRefs?.scanJobDocumentIds ?? []),
    [dmsRefs?.scanJobDocumentIds],
  );

  // Pre-computed collections (strict source-relationship isolation, single primary destination)
  const personalDocs = React.useMemo(
    () =>
      localDocuments.filter((d) =>
        isStrictlyPersonalDocument(d, personalWorkspaceIds, scanJobDocSet),
      ),
    [localDocuments, personalWorkspaceIds, scanJobDocSet],
  );
  const propertyDocs = React.useMemo(
    () =>
      localDocuments.filter(
        (d) => !isPaymentProofDocument(d, scanJobDocSet) && isPropertyDocument(d),
      ),
    [localDocuments, scanJobDocSet],
  );
  const audioDocs = React.useMemo(
    () => localDocuments.filter(isAudioVaultDocument),
    [localDocuments],
  );
  const proofDocs = React.useMemo(
    () =>
      localDocuments.filter((d) => isPaymentProofDocument(d, scanJobDocSet)),
    [localDocuments, scanJobDocSet],
  );
  const otherCollectionDocs = React.useMemo(
    () =>
      localDocuments.filter(
        (d) =>
          !isStrictlyPersonalDocument(d, personalWorkspaceIds, scanJobDocSet) &&
          !isPropertyDocument(d) &&
          !isAudioVaultDocument(d) &&
          !isPaymentProofDocument(d, scanJobDocSet) &&
          !d.collectionId &&
          !d.projectId &&
          !d.personId &&
          !d.leadId,
      ),
    [localDocuments, personalWorkspaceIds, scanJobDocSet],
  );

  function openNewProjectModal(preselectedWsId?: string) {
    setNewProjWorkspaceId(
      preselectedWsId ||
        selectedCompanyId ||
        companyWorkspaces[0]?.id ||
        defaultPersonalId,
    );
    setNewProjName("");
    setNewProjDescription("");
    setNewProjStatus("active");
    setNewProjLocation("");
    setProjectErr(null);
    setProjectModalOpen(true);
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    if (!newProjWorkspaceId || !newProjName.trim()) return;
    setCreatingProject(true);
    setProjectErr(null);
    const res = await createProjectAction({
      workspaceId: newProjWorkspaceId,
      name: newProjName.trim(),
      description: newProjDescription.trim() || undefined,
      status: newProjStatus,
      location: newProjLocation.trim() || undefined,
    });
    setCreatingProject(false);
    if (res.status === "error" || !res.data) {
      setProjectErr(res.message ?? "Unable to create project.");
      return;
    }
    setOptimisticProjects((prev) => [
      {
        id: res.data!.id,
        workspaceId: res.data!.workspaceId,
        name: res.data!.name,
        status: res.data!.status,
        description: newProjDescription.trim() || null,
        location: newProjLocation.trim() || null,
      },
      ...prev,
    ]);
    invalidateModulesForDomain("project");
    setProjectModalOpen(false);
    router.refresh();
  }

  function openNewCollectionModal(kind: "vault" | "collection" = "collection") {
    setNewColKind(kind);
    setNewColVaultType("personal");
    setNewColParentScope("company");
    setNewColCategory("");
    setNewColWorkspaceId(
      selectedCompanyId ?? companyWorkspaces[0]?.id ?? defaultPersonalId,
    );
    setNewColName("");
    setNewColDesc("");
    setNewColIcon("folder");
    setNewColColor("blue");
    setCollectionErr(null);
    setCollectionModalOpen(true);
  }

  async function handleCreateCollection(e: React.FormEvent) {
    e.preventDefault();
    if (!newColWorkspaceId || !newColName.trim()) return;
    setCreatingCollection(true);
    setCollectionErr(null);
    const res = await createDocumentCollectionAction({
      workspaceId: newColWorkspaceId,
      name: newColName.trim(),
      description: newColDesc.trim() || undefined,
      icon: newColIcon,
      color: newColColor,
      kind: newColKind,
      vaultType: newColKind === "vault" ? newColVaultType : undefined,
      parentScope: newColKind === "collection" ? newColParentScope : undefined,
      category: newColCategory.trim() || undefined,
    });
    setCreatingCollection(false);
    if (res.status === "error" || !res.data) {
      setCollectionErr(res.message ?? "Unable to create collection.");
      return;
    }
    const created = res.data;
    setCollectionOverrides((prev) => ({
      ...prev,
      upserted: { ...prev.upserted, [created.id]: created },
    }));
    setCollectionModalOpen(false);
    router.refresh();
  }

  async function handleRenameCollection(
    col: import("@/types/workspace").DocumentCollectionRecord,
  ) {
    const nextName = window.prompt("Rename collection:", col.name);
    if (!nextName || !nextName.trim() || nextName.trim() === col.name) return;
    const res = await renameDocumentCollectionAction({
      workspaceId: col.workspaceId,
      collectionId: col.id,
      name: nextName.trim(),
      description: col.description ?? undefined,
    });
    if (res.status === "success" && res.data) {
      const updated = res.data;
      setCollectionOverrides((prev) => ({
        ...prev,
        upserted: { ...prev.upserted, [updated.id]: updated },
      }));
      router.refresh();
    } else if (res.message) {
      setUploadErr(res.message);
    }
  }

  async function handleDeleteCollection(
    col: import("@/types/workspace").DocumentCollectionRecord,
  ) {
    const res = await deleteDocumentCollectionAction({
      workspaceId: col.workspaceId,
      collectionId: col.id,
    });
    if (res.status === "success") {
      setCollectionOverrides((prev) => ({
        ...prev,
        deletedIds: { ...prev.deletedIds, [col.id]: true },
      }));
      if (selectedCollectionId === col.id) {
        openCollection("library");
      }
      router.refresh();
    } else if (res.message) {
      setUploadErr(res.message);
    }
  }

  function openUploadDialog(preset?: {
    kind?: UploadDestinationKind;
    workspaceId?: string;
    category?: string;
  }) {
    void ensureEntityOptionsLoaded();
    const kind =
      preset?.kind ??
      (activeNavTab === "companies" && selectedCompanyId
        ? "company"
        : activeNavTab === "property"
          ? "property"
          : "personal");

    const wsId =
      preset?.workspaceId ??
      (kind === "company"
        ? selectedCompanyId || companyWorkspaces[0]?.id || defaultPersonalId
        : defaultPersonalId);

    setUploadDestKind(kind);
    setDocWorkspaceId(wsId);
    setCategorySelection(
      preset?.category ?? (kind === "property" ? "property_documents" : "other"),
    );
    setUploadModalOpen(true);
  }

  function openCollection(tab: TopNavTab, companyId: string | null = null) {
    setActiveNavTab(tab);
    setSelectedCompanyId(companyId);
    setSelectedProjectId(null);
    setSelectedPropertyId(null);
    setSelectedCollectionId(null);
    setSelectedFolderFilter("all");
    setSelectedPropertyGroup("all");
    setDocSearch("");
    setFileTypeFilter("all");
    setDateFilter("all");
    setDocsPage(1);
  }

  // Active collection docs (when inside personal, selected company, property, or other)
  const activeCompany = companyWorkspaces.find(
    (c) => c.id === selectedCompanyId,
  );

  const collectionBaseDocs = React.useMemo(() => {
    if (activeNavTab === "personal") return personalDocs;
    if (activeNavTab === "companies" && selectedCompanyId) {
      return localDocuments.filter((d) => d.workspaceId === selectedCompanyId);
    }
    if (activeNavTab === "property") return propertyDocs;
    if (activeNavTab === "other") return otherCollectionDocs;
    return localDocuments;
  }, [
    activeNavTab,
    selectedCompanyId,
    personalDocs,
    localDocuments,
    propertyDocs,
    otherCollectionDocs,
  ]);

  // Folder / category pills inside the active collection
  const collectionFolders = React.useMemo(() => {
    const map = new Map<
      string,
      { key: string; label: string; count: number; isCustom: boolean }
    >();

    for (const d of collectionBaseDocs) {
      const key = d.customCategoryId
        ? `custom:${d.customCategoryId}`
        : d.category;
      const label = d.customCategoryName ?? d.category.replaceAll("_", " ");
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, {
          key,
          label,
          count: 1,
          isCustom: Boolean(d.customCategoryId),
        });
      }
    }

    // Include empty custom folders belonging to the active workspace(s)
    const relevantWsIds =
      activeNavTab === "personal"
        ? Array.from(personalWorkspaceIds)
        : activeNavTab === "companies" && selectedCompanyId
          ? [selectedCompanyId]
          : [];
    for (const wsId of relevantWsIds) {
      for (const cat of categoriesMap[wsId] ?? []) {
        if (cat.archived) continue;
        const key = `custom:${cat.id}`;
        if (!map.has(key)) {
          map.set(key, {
            key,
            label: cat.name,
            count: 0,
            isCustom: true,
          });
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [
    collectionBaseDocs,
    activeNavTab,
    personalWorkspaceIds,
    selectedCompanyId,
    categoriesMap,
  ]);

  const filteredCollectionDocs = React.useMemo(() => {
    const q = deferredDocSearch.trim().toLowerCase();
    return collectionBaseDocs.filter((d) => {
      if (activeNavTab === "all_files") {
        if (sourceFilter !== "all" && d.workspaceId !== sourceFilter) {
          return false;
        }
        if (categoryFilter !== "all") {
          if (categoryFilter.startsWith("custom:")) {
            if (d.customCategoryId !== categoryFilter.slice(7)) return false;
          } else if (d.category !== categoryFilter || d.customCategoryId) {
            return false;
          }
        }
        if (personFilter !== "all" && d.personId !== personFilter) return false;
        if (txFilter !== "all" && d.transactionId !== txFilter) return false;
        if (projectFilter !== "all" && d.projectId !== projectFilter) {
          return false;
        }
      } else {
        if (selectedFolderFilter !== "all") {
          const docFolderKey = d.customCategoryId
            ? `custom:${d.customCategoryId}`
            : d.category;
          if (docFolderKey !== selectedFolderFilter) return false;
        }
        if (
          activeNavTab === "property" &&
          selectedPropertyGroup !== "all"
        ) {
          const propKey = d.projectId ?? `ws:${d.workspaceId}`;
          if (propKey !== selectedPropertyGroup) return false;
        }
      }

      if (!matchesFileTypeFilter(d.mimeType, fileTypeFilter)) return false;
      if (!matchesDateFilter(d.createdAt, dateFilter)) return false;
      if (!q) return true;
      return (
        d.title.toLowerCase().includes(q) ||
        d.fileName.toLowerCase().includes(q) ||
        d.workspaceName.toLowerCase().includes(q) ||
        (d.customCategoryName ?? d.category).toLowerCase().includes(q) ||
        (d.personName ?? "").toLowerCase().includes(q) ||
        (d.transactionPurpose ?? "").toLowerCase().includes(q) ||
        (d.projectName ?? "").toLowerCase().includes(q)
      );
    });
  }, [
    collectionBaseDocs,
    activeNavTab,
    sourceFilter,
    categoryFilter,
    personFilter,
    txFilter,
    projectFilter,
    selectedFolderFilter,
    selectedPropertyGroup,
    fileTypeFilter,
    dateFilter,
    deferredDocSearch,
  ]);

  const totalDocsPages = Math.max(
    1,
    Math.ceil(filteredCollectionDocs.length / DOCS_PAGE_SIZE),
  );
  const safeDocsPage = Math.min(docsPage, totalDocsPages);
  const paginatedDocs = React.useMemo(
    () =>
      filteredCollectionDocs.slice(
        (safeDocsPage - 1) * DOCS_PAGE_SIZE,
        safeDocsPage * DOCS_PAGE_SIZE,
      ),
    [filteredCollectionDocs, safeDocsPage],
  );

  // Notes filtering
  const filteredNotes = React.useMemo(() => {
    const q = deferredNoteSearch.trim().toLowerCase();
    return localNotes.filter((n) => {
      if (noteWorkspaceFilter !== "all" && n.workspaceId !== noteWorkspaceFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (n.title ?? "").toLowerCase().includes(q) ||
        n.content.toLowerCase().includes(q) ||
        n.workspaceName.toLowerCase().includes(q) ||
        (n.personName ?? "").toLowerCase().includes(q) ||
        (n.leadName ?? "").toLowerCase().includes(q) ||
        (n.projectName ?? "").toLowerCase().includes(q)
      );
    });
  }, [localNotes, deferredNoteSearch, noteWorkspaceFilter]);

  const totalNotesPages = Math.max(
    1,
    Math.ceil(filteredNotes.length / DOCS_PAGE_SIZE),
  );
  const safeNotesPage = Math.min(notesPage, totalNotesPages);
  const paginatedNotes = React.useMemo(
    () =>
      filteredNotes.slice(
        (safeNotesPage - 1) * DOCS_PAGE_SIZE,
        safeNotesPage * DOCS_PAGE_SIZE,
      ),
    [filteredNotes, safeNotesPage],
  );

  const editCustomCategories = React.useMemo(
    () => (categoriesMap[editWorkspaceId] ?? []).filter((c) => !c.archived),
    [categoriesMap, editWorkspaceId],
  );

  const allFilterCustomCategories = React.useMemo(
    () =>
      Object.values(categoriesMap)
        .flat()
        .filter((c) => !c.archived),
    [categoriesMap],
  );

  async function handleDownload(doc: DocumentMetadataRecord) {
    const res = await fetch("/api/documents/download-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ documentId: doc.id, disposition: "attachment" }),
    });
    const data = (await res.json()) as { url?: string; error?: string };
    if (!res.ok || !data.url) {
      setUploadErr(data.error ?? "Unable to generate download URL.");
      return;
    }
    window.open(data.url, "_blank", "noopener,noreferrer");
  }

  async function handleDeleteDoc(doc: DocumentMetadataRecord) {
    const res = await deleteTransactionDocumentAction(doc.id, doc.workspaceId);
    if (res.status === "error") {
      setUploadErr(res.message ?? "Unable to delete document.");
      return;
    }
    setDeletedDocIds((prev) => new Set(prev).add(doc.id));
    setSelectedDocIds((prev) => {
      const next = new Set(prev);
      next.delete(doc.id);
      return next;
    });
    invalidateModulesForDomain("document");
    router.refresh();
  }

  function openEditDocModal(doc: DocumentMetadataRecord) {
    void ensureEntityOptionsLoaded();
    setEditingDoc(doc);
    setEditTitle(doc.title);
    setEditWorkspaceId(doc.workspaceId);
    setEditCategorySelection(
      doc.customCategoryId ? `custom:${doc.customCategoryId}` : doc.category,
    );
    setEditPersonId(doc.personId ?? "");
    setEditTxId(doc.transactionId ?? "");
    setEditProjectId(doc.projectId ?? "");
    setEditErr(null);
  }

  async function handleSaveDocEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingDoc || editSaving) return;
    setEditSaving(true);
    setEditErr(null);

    const isCustom = editCategorySelection.startsWith("custom:");
    const sysCategory: DocumentCategory = isCustom
      ? "other"
      : (editCategorySelection as DocumentCategory);
    const customCategoryId = isCustom ? editCategorySelection.slice(7) : null;

    const res = await updateDocumentMetadataAction({
      documentId: editingDoc.id,
      workspaceId: editingDoc.workspaceId,
      targetWorkspaceId: editWorkspaceId,
      title: editTitle,
      category: sysCategory,
      customCategoryId,
      personId: editPersonId || null,
      transactionId: editTxId || null,
      projectId: editProjectId || null,
    });

    setEditSaving(false);
    if (res.status === "error") {
      setEditErr(res.message ?? "Unable to update document.");
      return;
    }
    setEditingDoc(null);
    invalidateModulesForDomain("document");
    router.refresh();
  }

  function toggleDocSelection(docId: string) {
    setSelectedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  }

  function openCreateNoteModal() {
    void ensureEntityOptionsLoaded();
    setEditingNote(null);
    setNoteWorkspaceId(
      selectedCompanyId ??
        resolveDefaultDestinationWorkspaceId(workspaces, activeWorkspace),
    );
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
    setNoteSaving(true);
    setNoteErr(null);

    const res = editingNote
      ? await updateNoteAction({
          noteId: editingNote.id,
          workspaceId: editingNote.workspaceId,
          title: noteTitle,
          content: noteContent,
          personId: notePersonId || null,
          leadId: noteLeadId || null,
          projectId: noteProjectId || null,
        })
      : await createNoteAction({
          workspaceId: noteWorkspaceId,
          title: noteTitle,
          content: noteContent,
          personId: notePersonId || null,
          leadId: noteLeadId || null,
          projectId: noteProjectId || null,
        });

    setNoteSaving(false);
    if (res.status === "error") {
      setNoteErr(res.message ?? "Unable to save note.");
      return;
    }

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
          leadName: leads.find((l) => l.id === noteLeadId)?.leadName ?? null,
          projectId: noteProjectId || null,
          projectName:
            projects.find((p) => p.id === noteProjectId)?.name ?? null,
        },
      }));
    } else if ((res.data as { id?: string } | undefined)?.id) {
      const createdNoteId = (res.data as { id: string }).id;
      const wsName =
        workspaces.find((w) => w.id === noteWorkspaceId)?.name ?? "General";
      setOptimisticNotes((prev) => [
        {
          id: createdNoteId,
          workspaceId: noteWorkspaceId,
          workspaceName: wsName,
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
    router.refresh();
  }

  async function handleDeleteNote(note: NoteRecord) {
    const res = await deleteNoteAction(note.id, note.workspaceId);
    if (res.status === "error") {
      setUploadErr(res.message ?? "Unable to delete note.");
      return;
    }
    setDeletedNoteIds((prev) => new Set(prev).add(note.id));
    invalidateModulesForDomain("document");
    router.refresh();
  }

  const selectedDocsForPdf = React.useMemo(
    () => localDocuments.filter((d) => selectedDocIds.has(d.id)),
    [localDocuments, selectedDocIds],
  );

  const isCollectionView = activeNavTab === "all_files";

  const collectionTitle =
    activeNavTab === "personal"
      ? "My Personal Documents"
      : activeNavTab === "companies" && activeCompany
        ? activeCompany.name
        : activeNavTab === "property"
          ? "Property Documents"
          : activeNavTab === "other"
            ? "Other Collections"
            : "All Files";

  const collectionSubtitle =
    activeNavTab === "personal"
      ? "Private vault for General personal records, identity documents, and bank statements."
      : activeNavTab === "companies" && activeCompany
        ? `Isolated document library for ${activeCompany.name}.`
        : activeNavTab === "property"
          ? "Land registry, sale deeds, patta, mutation, maps, and property tax documents."
          : activeNavTab === "other"
            ? "Custom collections, audio notes, and miscellaneous records."
            : "Combined view of all authorized General and company files.";

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
              Documents &amp; Files
            </h1>
            <Badge variant="neutral">
              {localDocuments.length} file
              {localDocuments.length === 1 ? "" : "s"}
            </Badge>
          </div>
          <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
            Visual folder library for My Personal, Company, and Property
            documents.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setPdfModalDocs(selectedDocsForPdf)}
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            {selectedDocsForPdf.length > 0
              ? `Combine to PDF (${selectedDocsForPdf.length})`
              : "Image to PDF"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => openNewCollectionModal("vault")}
          >
            <Plus className="h-3.5 w-3.5" />
            New Vault
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => openNewCollectionModal("collection")}
          >
            <Plus className="h-3.5 w-3.5" />
            New Collection
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => openUploadDialog()}
          >
            <UploadCloud className="h-3.5 w-3.5" />
            Upload Documents
          </Button>
        </div>
      </div>

      {(schemaPending || errorMessage) && (
        <SchemaPendingNotice
          moduleName="Documents & Files"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {!r2Configured && (
        <Card className="border-[var(--pending-border)] bg-[var(--pending-bg)] p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5 text-xs text-[var(--pending-text)]">
              <HardDrive className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pending-accent)]" />
              <div>
                <p className="font-semibold text-[var(--foreground)]">
                  Document storage is not configured
                </p>
                <p className="mt-0.5">
                  Configure Supabase Storage or Cloudflare R2 in Settings to
                  upload and preview files.
                </p>
              </div>
            </div>
            <Link
              href="/settings?tab=storage"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <Settings className="h-3.5 w-3.5" />
              Storage Settings
            </Link>
          </div>
        </Card>
      )}

      {uploadErr && (
        <div className="rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-4 py-2.5 text-xs text-[var(--money-out-text)]">
          {uploadErr}
        </div>
      )}
      {uploadMsg && (
        <div className="rounded-xl border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-4 py-2.5 text-xs text-[var(--money-in-text)]">
          {uploadMsg}
        </div>
      )}
      {dmsRefs?.dmsSchemaPending && !schemaPending && (
        <SchemaPendingNotice
          moduleName="Documents Folders & Collections"
          schemaPending={true}
          onRetry={() => router.refresh()}
        />
      )}

      {/* Primary Vaults & Collections Navigation (Card-based, no top category tab bar) */}
      <Tabs
        value={activeNavTab}
        onValueChange={(val) => openCollection(val as TopNavTab, null)}
        className="space-y-4"
      >
        {/* 1. MAIN DOCUMENT LIBRARY (Primary Vaults & Collections Landing) */}
        <TabsContent value="library" className="space-y-6">

          {/* Quick Library Search Jump */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full sm:max-w-md">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
              <Input
                value={docSearch}
                onChange={(e) => setDocSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && docSearch.trim()) {
                    setActiveNavTab("all_files");
                  }
                }}
                placeholder="Search across Personal, Companies & Property (press Enter)..."
                className="pl-9"
              />
            </div>
            {docSearch.trim() && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setActiveNavTab("all_files")}
              >
                View matching files ({filteredCollectionDocs.length})
              </Button>
            )}
          </div>

          {/* Section A & C: My Personal + Property Documents + Other Collections */}
          <section className="space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
              Primary Vaults &amp; Collections
            </h2>
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
              {/* My Personal Documents Card */}
              <button
                type="button"
                onClick={() => openCollection("personal")}
                className="group text-left cursor-pointer"
              >
                <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--net-border)] hover:shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--net-bg)] text-[var(--net-accent)]">
                      <User className="h-5 w-5" />
                    </div>
                    <Badge variant="info">{personalDocs.length} files</Badge>
                  </div>
                  <div className="mt-3">
                    <h3 className="text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                      My Personal Documents
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                      Private vault · Identity, banking, education, legal &amp;
                      insurance folders.
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                    <span>
                      {(dmsRefs?.documentFolders ?? []).filter(
                        (f) => f.scopeType === "personal",
                      ).length}{" "}
                      folders
                    </span>
                    <span>{getLatestDateLabel(personalDocs)}</span>
                  </div>
                </Card>
              </button>

              {/* Companies Card */}
              <button
                type="button"
                onClick={() => openCollection("companies")}
                className="group text-left cursor-pointer"
              >
                <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--border-strong)] hover:shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--surface-subtle)] text-[var(--foreground)]">
                      <Building2 className="h-5 w-5" />
                    </div>
                    <Badge variant="neutral">
                      {companyWorkspaces.length} companies
                    </Badge>
                  </div>
                  <div className="mt-3">
                    <h3 className="text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                      Companies
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                      Company-wise document libraries, projects, finance, owners
                      &amp; legal folders.
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                    <span>
                      {
                        localDocuments.filter((d) =>
                          companyWorkspaces.some((c) => c.id === d.workspaceId),
                        ).length
                      }{" "}
                      files
                    </span>
                    <span>Open directory →</span>
                  </div>
                </Card>
              </button>

              {/* Projects Card */}
              <button
                type="button"
                onClick={() => openCollection("projects")}
                className="group text-left cursor-pointer"
              >
                <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--net-border)] hover:shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--net-bg)] text-[var(--net-accent)]">
                      <FolderKanban className="h-5 w-5" />
                    </div>
                    <Badge variant="info">
                      {localProjects.length} projects
                    </Badge>
                  </div>
                  <div className="mt-3">
                    <h3 className="text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                      Projects
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                      Direct access to project folders: finance, owners,
                      customers, land &amp; site photos.
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                    <span>
                      {localDocuments.filter((d) => Boolean(d.projectId)).length}{" "}
                      files
                    </span>
                    <span>Open projects →</span>
                  </div>
                </Card>
              </button>

              {/* Property Documents Card */}
              <button
                type="button"
                onClick={() => openCollection("property")}
                className="group text-left cursor-pointer"
              >
                <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--money-in-border)] hover:shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--money-in-bg)] text-[var(--money-in-accent)]">
                      <Landmark className="h-5 w-5" />
                    </div>
                    <Badge variant="positive">{propertyDocs.length} files</Badge>
                  </div>
                  <div className="mt-3">
                    <h3 className="text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                      Property Documents
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                      Land registry, sale deeds, patta, mutation, approvals &amp;
                      property folders.
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                    <span>
                      {(dmsRefs?.properties ?? []).length} properties
                    </span>
                    <span>{getLatestDateLabel(propertyDocs)}</span>
                  </div>
                </Card>
              </button>

              {/* Audio Files Card */}
              <button
                type="button"
                onClick={() => openCollection("audio")}
                className="group text-left cursor-pointer"
              >
                <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--border-strong)] hover:shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#FBE4EF] text-[#6E2E4E]">
                      <Mic className="h-5 w-5" />
                    </div>
                    <Badge variant="neutral">{audioDocs.length} files</Badge>
                  </div>
                  <div className="mt-3">
                    <h3 className="text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                      Audio Files
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                      Lead voice notes &amp; call recordings linked to their
                      originating leads.
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                    <span>Independent from Personal</span>
                    <span>{getLatestDateLabel(audioDocs)}</span>
                  </div>
                </Card>
              </button>

              {/* Payment Proofs Card */}
              <button
                type="button"
                onClick={() => openCollection("proofs")}
                className="group text-left cursor-pointer"
              >
                <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--money-in-border)] hover:shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--money-in-bg)] text-[var(--money-in-accent)]">
                      <ReceiptIndianRupee className="h-5 w-5" />
                    </div>
                    <Badge variant="positive">{proofDocs.length} files</Badge>
                  </div>
                  <div className="mt-3">
                    <h3 className="text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                      Payment Proofs
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                      Receipts &amp; payment proofs linked to Money In/Out
                      transactions.
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                    <span>Linked to ledger entries</span>
                    <span>{getLatestDateLabel(proofDocs)}</span>
                  </div>
                </Card>
              </button>

              {/* Other Collections Card */}
              <button
                type="button"
                onClick={() => openCollection("other")}
                className="group text-left cursor-pointer"
              >
                <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--border-strong)] hover:shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--surface-subtle)] text-[var(--foreground)]">
                      <Folder className="h-5 w-5" />
                    </div>
                    <Badge variant="neutral">
                      {otherCollectionDocs.length} files
                    </Badge>
                  </div>
                  <div className="mt-3">
                    <h3 className="text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                      Other Collections
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                      Unsorted and uncategorized general files.
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                    <span>General &amp; Unsorted</span>
                    <span>{getLatestDateLabel(otherCollectionDocs)}</span>
                  </div>
                </Card>
              </button>

              {/* User-Created Custom Collections */}
              {localCollections.map((col) => {
                const colDocs = localDocuments.filter(
                  (d) => d.collectionId === col.id,
                );
                const colFolders = (dmsRefs?.documentFolders ?? []).filter(
                  (f) => f.collectionId === col.id,
                );
                return (
                  <Card
                    key={col.id}
                    className="flex h-full flex-col justify-between border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--border-strong)] hover:shadow-sm"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveNavTab("collection");
                        setSelectedCollectionId(col.id);
                      }}
                      className="group text-left cursor-pointer"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--net-bg)] text-[var(--net-accent)]">
                          <Folder className="h-5 w-5" />
                        </div>
                        <Badge variant="neutral">{colDocs.length} files</Badge>
                      </div>
                      <div className="mt-3">
                        <h3 className="text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                          {col.name}
                        </h3>
                        <p className="mt-0.5 line-clamp-2 text-xs text-[var(--muted-foreground)]">
                          {col.description || "Custom workspace collection"}
                        </p>
                      </div>
                    </button>
                    <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                      <span>{colFolders.length} folders</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleRenameCollection(col)}
                          title="Rename collection"
                          className="rounded p-1 hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)] cursor-pointer"
                        >
                          <Edit3 className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteCollection(col)}
                          title="Delete empty collection"
                          className="rounded p-1 hover:bg-[var(--money-out-bg)] hover:text-[var(--money-out-text)] cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          </section>

          {/* Section B: Company Documents (Separate Visual Folder Card per Authorized Company) */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                Company Document Libraries ({companyWorkspaces.length})
              </h2>
              <button
                type="button"
                onClick={() => openCollection("companies")}
                className="text-xs font-medium text-[var(--net-text)] hover:underline cursor-pointer"
              >
                View all companies →
              </button>
            </div>

            {companyWorkspaces.length === 0 ? (
              <Card className="p-6 text-center text-xs text-[var(--muted-foreground)]">
                No active companies yet. Create a company in{" "}
                <Link href="/companies" className="underline">
                  Companies
                </Link>{" "}
                to organize company documents separately.
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                {companyWorkspaces.map((company) => {
                  const compDocs = localDocuments.filter(
                    (d) =>
                      d.workspaceId === company.id &&
                      !isPaymentProofDocument(d, scanJobDocSet) &&
                      !isAudioVaultDocument(d),
                  );
                  const compCustomCats = (categoriesMap[company.id] ?? []).filter(
                    (c) => !c.archived,
                  );
                  const uniqueCatCount = new Set([
                    ...compDocs.map((d) =>
                      d.customCategoryId
                        ? `custom:${d.customCategoryId}`
                        : d.category,
                    ),
                    ...compCustomCats.map((c) => `custom:${c.id}`),
                  ]).size;
                  const logoUrl = companyLogosByWorkspace[company.id];

                  return (
                    <button
                      key={company.id}
                      type="button"
                      onClick={() => openCollection("companies", company.id)}
                      className="group text-left cursor-pointer"
                    >
                      <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--border-strong)] hover:shadow-sm">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            {logoUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={logoUrl}
                                alt={company.name}
                                className="h-10 w-10 shrink-0 rounded-xl border border-[var(--border)] object-contain bg-white p-1"
                              />
                            ) : (
                              <div
                                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-xs font-bold text-white"
                                style={{ backgroundColor: company.accentHex }}
                              >
                                {company.name.slice(0, 2).toUpperCase()}
                              </div>
                            )}
                            <div className="min-w-0">
                              <h3 className="truncate text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                                {company.name}
                              </h3>
                              <p className="truncate text-[11px] text-[var(--muted-foreground)]">
                                {company.industryOrSubtitle}
                              </p>
                            </div>
                          </div>
                          <Badge variant="neutral" className="shrink-0">
                            {compDocs.length} files
                          </Badge>
                        </div>

                        <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                          <span>
                            {uniqueCatCount} folder
                            {uniqueCatCount === 1 ? "" : "s"}
                          </span>
                          <span>{getLatestDateLabel(compDocs)}</span>
                        </div>
                      </Card>
                    </button>
                  );
                })}
              </div>
            )}
              {/* Notes, All Files & Recycle Bin Quick Access */}
              <div className="mt-4 grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={() => openCollection("notes")}
                  className="group text-left cursor-pointer"
                >
                  <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--border-strong)] hover:shadow-sm">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--surface-subtle)] text-[var(--foreground)]">
                          <StickyNote className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                            Business Notes
                          </div>
                          <div className="text-[11px] text-[var(--muted-foreground)]">
                            Memos &amp; reminders
                          </div>
                        </div>
                      </div>
                      <Badge variant="neutral">{localNotes.length}</Badge>
                    </div>
                  </Card>
                </button>

                <button
                  type="button"
                  onClick={() => openCollection("all_files")}
                  className="group text-left cursor-pointer"
                >
                  <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--border-strong)] hover:shadow-sm">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--surface-subtle)] text-[var(--foreground)]">
                          <FileText className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                            All Files
                          </div>
                          <div className="text-[11px] text-[var(--muted-foreground)]">
                            Unique documents search
                          </div>
                        </div>
                      </div>
                      <Badge variant="neutral">{localDocuments.length}</Badge>
                    </div>
                  </Card>
                </button>

                <button
                  type="button"
                  onClick={() => openCollection("recycle_bin")}
                  className="group text-left cursor-pointer"
                >
                  <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--money-out-border)] hover:shadow-sm">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--money-out-bg)] text-[var(--money-out-text)]">
                          <Trash2 className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                            Recycle Bin
                          </div>
                          <div className="text-[11px] text-[var(--muted-foreground)]">
                            Restore or purge deleted files
                          </div>
                        </div>
                      </div>
                      <Badge variant="neutral">
                        {localDeletedDocs.length + localDeletedFolders.length}
                      </Badge>
                    </div>
                  </Card>
                </button>
              </div>
          </section>
        </TabsContent>

        {/* 2. MY PERSONAL VAULT (Nested Folder Explorer) */}
        {activeNavTab === "personal" && defaultPersonalId && (
          <NestedFolderExplorer
            workspaceId={defaultPersonalId}
            scopeType="personal"
            rootLabel="My Personal Documents"
            breadcrumbPrefix={[
              {
                label: "Documents",
                onClick: () => openCollection("library"),
              },
            ]}
            onBackToParent={() => openCollection("library")}
            folders={(dmsRefs?.documentFolders ?? []).filter(
              (f) =>
                f.workspaceId === defaultPersonalId &&
                f.scopeType === "personal",
            )}
            documents={personalDocs}
            r2Configured={r2Configured}
                  onDocumentUploaded={(doc) =>
                    setOptimisticDocs((prev) => [doc, ...prev])
                  }
          />
        )}

        {/* 2b. SELECTED COMPANY -> NESTED EXPLORER (+ Projects -> Project Nested Explorer) */}
        {activeNavTab === "companies" &&
          selectedCompanyId &&
          activeCompany &&
          (() => {
            const companyProjects = localProjects.filter(
              (p) => p.workspaceId === selectedCompanyId,
            );
            const selectedProject = selectedProjectId
              ? companyProjects.find((p) => p.id === selectedProjectId) ?? null
              : null;

            if (selectedProject) {
              return (
                <NestedFolderExplorer
                  workspaceId={selectedProject.workspaceId}
                  scopeType="project"
                  projectId={selectedProject.id}
                  rootLabel={selectedProject.name}
                  breadcrumbPrefix={[
                    {
                      label: "Documents",
                      onClick: () => openCollection("library"),
                    },
                    {
                      label: "Companies",
                      onClick: () => openCollection("companies", null),
                    },
                    {
                      label: activeCompany.name,
                      onClick: () => setSelectedProjectId(null),
                    },
                    {
                      label: "Projects",
                      onClick: () => setSelectedProjectId(null),
                    },
                  ]}
                  onBackToParent={() => setSelectedProjectId(null)}
                  folders={(dmsRefs?.documentFolders ?? []).filter(
                    (f) =>
                      f.workspaceId === selectedProject.workspaceId &&
                      f.scopeType === "project" &&
                      f.projectId === selectedProject.id,
                  )}
                  documents={localDocuments.filter(
                    (d) =>
                      d.workspaceId === selectedProject.workspaceId &&
                      d.projectId === selectedProject.id,
                  )}
                  r2Configured={r2Configured}
                  onDocumentUploaded={(doc) =>
                    setOptimisticDocs((prev) => [doc, ...prev])
                  }
                />
              );
            }

            return (
              <NestedFolderExplorer
                workspaceId={selectedCompanyId}
                scopeType="company"
                rootLabel={activeCompany.name}
                breadcrumbPrefix={[
                  {
                    label: "Documents",
                    onClick: () => openCollection("library"),
                  },
                  {
                    label: "Companies",
                    onClick: () => openCollection("companies", null),
                  },
                ]}
                onBackToParent={() => openCollection("companies", null)}
                folders={(dmsRefs?.documentFolders ?? []).filter(
                  (f) =>
                    f.workspaceId === selectedCompanyId &&
                    f.scopeType === "company",
                )}
                documents={localDocuments.filter(
                  (d) =>
                    d.workspaceId === selectedCompanyId &&
                    !d.projectId &&
                    !isPaymentProofDocument(d, scanJobDocSet) &&
                    !isAudioVaultDocument(d),
                )}
                r2Configured={r2Configured}
                  onDocumentUploaded={(doc) =>
                    setOptimisticDocs((prev) => [doc, ...prev])
                  }
                virtualProjectsFolder={{
                  projects: companyProjects,
                  onOpenProject: (pid) => setSelectedProjectId(pid),
                  onNewProject: () => openNewProjectModal(selectedCompanyId),
                }}
              />
            );
          })()}

        {/* 2c. TOP-LEVEL PROJECTS VAULT (Canonical public.projects directory) */}
        {activeNavTab === "projects" &&
          (() => {
            const selectedProject = selectedProjectId
              ? localProjects.find((p) => p.id === selectedProjectId) ?? null
              : null;

            if (selectedProject) {
              return (
                <NestedFolderExplorer
                  workspaceId={selectedProject.workspaceId}
                  scopeType="project"
                  projectId={selectedProject.id}
                  rootLabel={selectedProject.name}
                  breadcrumbPrefix={[
                    {
                      label: "Documents",
                      onClick: () => openCollection("library"),
                    },
                    {
                      label: "Projects",
                      onClick: () => setSelectedProjectId(null),
                    },
                  ]}
                  onBackToParent={() => setSelectedProjectId(null)}
                  folders={(dmsRefs?.documentFolders ?? []).filter(
                    (f) =>
                      f.workspaceId === selectedProject.workspaceId &&
                      f.scopeType === "project" &&
                      f.projectId === selectedProject.id,
                  )}
                  documents={localDocuments.filter(
                    (d) =>
                      d.workspaceId === selectedProject.workspaceId &&
                      d.projectId === selectedProject.id,
                  )}
                  r2Configured={r2Configured}
                  onDocumentUploaded={(doc) =>
                    setOptimisticDocs((prev) => [doc, ...prev])
                  }
                />
              );
            }

            const pq = projectSearch.trim().toLowerCase();
            const filteredProjects = localProjects.filter((p) => {
              if (
                projectCompanyFilter !== "all" &&
                p.workspaceId !== projectCompanyFilter
              ) {
                return false;
              }
              if (
                projectStatusFilter !== "all" &&
                p.status !== projectStatusFilter
              ) {
                return false;
              }
              if (pq && !p.name.toLowerCase().includes(pq)) {
                return false;
              }
              return true;
            });

            return (
              <div className="space-y-4">
                <DocumentBreadcrumbNav
                  onBack={() => openCollection("library")}
                  segments={[
                    { label: "Library", onClick: () => openCollection("library") },
                    { label: `Projects (${filteredProjects.length})` },
                  ]}
                  actions={
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => openNewProjectModal()}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      New Project
                    </Button>
                  }
                />

                {/* General Project Collection Folders (New Folder + Nested Explorer) */}
                <NestedFolderExplorer
                  workspaceId={
                    projectCompanyFilter !== "all"
                      ? projectCompanyFilter
                      : companyWorkspaces[0]?.id ?? defaultPersonalId
                  }
                  scopeType="project"
                  projectId={null}
                  rootLabel="Project Collections"
                  folders={(dmsRefs?.documentFolders ?? []).filter(
                    (f) => f.scopeType === "project" && !f.projectId,
                  )}
                  documents={localDocuments.filter(
                    (d) =>
                      !d.projectId &&
                      (dmsRefs?.documentFolders ?? []).some(
                        (f) =>
                          f.id === d.folderId &&
                          f.scopeType === "project" &&
                          !f.projectId,
                      ),
                  )}
                  r2Configured={r2Configured}
                  onDocumentUploaded={(doc) =>
                    setOptimisticDocs((prev) => [doc, ...prev])
                  }
                />

                {/* Projects Search, Company Filter, Status Filter & View Toggle */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-1 flex-wrap items-center gap-2">
                    <div className="relative w-full sm:max-w-xs">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                      <Input
                        value={projectSearch}
                        onChange={(e) => setProjectSearch(e.target.value)}
                        placeholder="Search projects..."
                        className="h-8 pl-8 text-xs"
                      />
                    </div>
                    <select
                      value={projectCompanyFilter}
                      onChange={(e) => setProjectCompanyFilter(e.target.value)}
                      className={COMPACT_SELECT_CLASS}
                      aria-label="Filter projects by company"
                    >
                      <option value="all">All Companies</option>
                      {writableWorkspaces.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.kind === "personal" ? "Personal" : w.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={projectStatusFilter}
                      onChange={(e) => setProjectStatusFilter(e.target.value)}
                      className={COMPACT_SELECT_CLASS}
                      aria-label="Filter projects by status"
                    >
                      <option value="all">All Statuses</option>
                      {PROJECT_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st.replaceAll("_", " ")}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setProjectViewMode("grid")}
                      aria-label="Grid view"
                      className={cn(
                        "rounded-md p-1.5 cursor-pointer",
                        projectViewMode === "grid"
                          ? "bg-[var(--surface-subtle)] text-[var(--foreground)]"
                          : "text-[var(--muted-foreground)]",
                      )}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setProjectViewMode("list")}
                      aria-label="List view"
                      className={cn(
                        "rounded-md p-1.5 cursor-pointer",
                        projectViewMode === "list"
                          ? "bg-[var(--surface-subtle)] text-[var(--foreground)]"
                          : "text-[var(--muted-foreground)]",
                      )}
                    >
                      <List className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {filteredProjects.length === 0 ? (
                  <EmptyState
                    icon={<FolderKanban className="h-5 w-5" />}
                    title="No projects match"
                    description="Create a project to organize Finance, Owners, Customers, Legal Documents, Land Records, and Site Photos."
                    actionLabel="+ New Project"
                    onAction={() => openNewProjectModal()}
                  />
                ) : (
                  <div
                    className={cn(
                      projectViewMode === "grid"
                        ? "grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3"
                        : "space-y-2",
                    )}
                  >
                    {filteredProjects.map((proj) => {
                      const comp = workspaces.find(
                        (w) => w.id === proj.workspaceId,
                      );
                      const projFileCount = localDocuments.filter(
                        (d) => d.projectId === proj.id,
                      ).length;
                      return (
                        <button
                          key={proj.id}
                          type="button"
                          onClick={() => setSelectedProjectId(proj.id)}
                          className="group text-left cursor-pointer"
                        >
                          <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--net-border)] hover:shadow-sm">
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--net-bg)] text-[var(--net-accent)]">
                                  <FolderKanban className="h-4 w-4" />
                                </div>
                                <div className="min-w-0">
                                  <div className="truncate text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                                    {proj.name}
                                  </div>
                                  <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                                    {comp?.name ?? "Company"} ·{" "}
                                    <span className="capitalize">
                                      {proj.status.replaceAll("_", " ")}
                                    </span>
                                  </div>
                                </div>
                              </div>
                              <Badge variant="neutral">
                                {projFileCount} files
                              </Badge>
                            </div>
                          </Card>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}

        {/* 2d. PROPERTY DOCUMENTS VAULT */}
        {activeNavTab === "property" &&
          (() => {
            const allProps = dmsRefs?.properties ?? [];
            const selectedProp = selectedPropertyId
              ? allProps.find((p) => p.id === selectedPropertyId) ?? null
              : null;

            if (selectedProp) {
              return (
                <div className="space-y-3">
                  <div className="flex justify-end">
                    <Link
                      href={`/properties/${selectedProp.id}`}
                      className="text-xs font-medium text-[var(--primary)] hover:underline"
                    >
                      Open {selectedProp.name} Profile &amp; Land Finance →
                    </Link>
                  </div>
                  <NestedFolderExplorer
                    workspaceId={selectedProp.workspaceId}
                    scopeType="property"
                    propertyId={selectedProp.id}
                    rootLabel={selectedProp.name}
                    breadcrumbPrefix={[
                      {
                        label: "Documents",
                        onClick: () => openCollection("library"),
                      },
                      {
                        label: "Property Documents",
                        onClick: () => setSelectedPropertyId(null),
                      },
                    ]}
                    onBackToParent={() => setSelectedPropertyId(null)}
                    folders={(dmsRefs?.documentFolders ?? []).filter(
                      (f) =>
                        f.workspaceId === selectedProp.workspaceId &&
                        f.scopeType === "property" &&
                        f.propertyId === selectedProp.id,
                    )}
                    documents={localDocuments.filter(
                      (d) =>
                        d.propertyId === selectedProp.id ||
                        (d.associations ?? []).some(
                          (a) => a.propertyId === selectedProp.id,
                        ),
                    )}
                    r2Configured={r2Configured}
                  onDocumentUploaded={(doc) =>
                    setOptimisticDocs((prev) => [doc, ...prev])
                  }
                  />
                </div>
              );
            }

            return (
              <div className="space-y-4">
                <DocumentBreadcrumbNav
                  onBack={() => openCollection("library")}
                  segments={[
                    { label: "Library", onClick: () => openCollection("library") },
                    { label: "Property Documents" },
                  ]}
                  actions={
                    <Link
                      href="/properties"
                      className="text-xs font-medium text-[var(--primary)] hover:underline"
                    >
                      Manage Properties &amp; Land Finance →
                    </Link>
                  }
                />

                {allProps.length === 0 ? (
                  <Card className="p-8 text-center text-xs text-[var(--muted-foreground)]">
                    No properties created yet.{" "}
                    <Link href="/properties" className="underline">
                      Create your first property
                    </Link>{" "}
                    to organize property documents.
                  </Card>
                ) : (
                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                    {allProps.map((prop) => {
                      const propFileCount = localDocuments.filter(
                        (d) => d.propertyId === prop.id,
                      ).length;
                      return (
                        <Card
                          key={prop.id}
                          className="flex flex-col justify-between gap-3 border-[var(--border)] bg-[var(--surface)] p-4"
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedPropertyId(prop.id)}
                            className="group text-left cursor-pointer"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--money-in-bg)] text-[var(--money-in-accent)]">
                                  <Landmark className="h-4 w-4" />
                                </div>
                                <div className="min-w-0">
                                  <div className="truncate text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                                    {prop.name}
                                  </div>
                                  <div className="flex items-center gap-1 truncate text-[11px] text-[var(--muted-foreground)]">
                                    <MapPin className="h-3 w-3 shrink-0" />
                                    {prop.location || prop.workspaceName}
                                  </div>
                                </div>
                              </div>
                              <Badge variant="positive">
                                {propFileCount} files
                              </Badge>
                            </div>
                          </button>
                          <div className="flex items-center justify-between border-t border-[var(--border)] pt-2 text-[11px]">
                            <button
                              type="button"
                              onClick={() => setSelectedPropertyId(prop.id)}
                              className="font-medium text-[var(--foreground)] hover:underline cursor-pointer"
                            >
                              Open Folders →
                            </button>
                            <Link
                              href={`/properties/${prop.id}`}
                              className="text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:underline"
                            >
                              Land Finance
                            </Link>
                          </div>
                        </Card>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}

        {/* 2e. DEDICATED AUDIO FILES COLLECTION (with Nested Folders) */}
        {activeNavTab === "audio" && (
          <NestedFolderExplorer
            workspaceId={selectedCompanyId ?? companyWorkspaces[0]?.id ?? defaultPersonalId}
            scopeType="audio"
            rootLabel="Audio Files"
            breadcrumbPrefix={[
              {
                label: "Documents",
                onClick: () => openCollection("library"),
              },
            ]}
            onBackToParent={() => openCollection("library")}
            folders={(dmsRefs?.documentFolders ?? []).filter(
              (f) => f.scopeType === "audio",
            )}
            documents={audioDocs}
            r2Configured={r2Configured}
                  onDocumentUploaded={(doc) =>
                    setOptimisticDocs((prev) => [doc, ...prev])
                  }
          />
        )}

        {/* 2f. DEDICATED PAYMENT PROOFS COLLECTION (with Nested Folders & Filters) */}
        {activeNavTab === "proofs" &&
          (() => {
            const targetWs =
              proofCompanyFilter !== "all"
                ? proofCompanyFilter
                : selectedCompanyId ?? companyWorkspaces[0]?.id ?? defaultPersonalId;
            const filteredProofDocs = proofDocs.filter((d) => {
              if (
                proofCompanyFilter !== "all" &&
                d.workspaceId !== proofCompanyFilter
              ) {
                return false;
              }
              if (!matchesDateFilter(d.createdAt, proofDateFilter)) {
                return false;
              }
              if (proofStatusFilter === "linked" && !d.transactionId) {
                return false;
              }
              if (proofStatusFilter === "unlinked" && d.transactionId) {
                return false;
              }
              return true;
            });

            return (
              <NestedFolderExplorer
                workspaceId={targetWs}
                scopeType="payment_proof"
                rootLabel="Payment Proofs"
                breadcrumbPrefix={[
                  {
                    label: "Documents",
                    onClick: () => openCollection("library"),
                  },
                ]}
                onBackToParent={() => openCollection("library")}
                folders={(dmsRefs?.documentFolders ?? []).filter(
                  (f) => f.scopeType === "payment_proof",
                )}
                documents={filteredProofDocs}
                r2Configured={r2Configured}
                  onDocumentUploaded={(doc) =>
                    setOptimisticDocs((prev) => [doc, ...prev])
                  }
                extraToolbarFilters={
                  <>
                    <select
                      value={proofCompanyFilter}
                      onChange={(e) => setProofCompanyFilter(e.target.value)}
                      className={COMPACT_SELECT_CLASS}
                      aria-label="Filter payment proofs by workspace"
                    >
                      <option value="all">All Workspaces</option>
                      {writableWorkspaces.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.kind === "personal" ? "Personal" : w.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={proofDateFilter}
                      onChange={(e) => setProofDateFilter(e.target.value)}
                      className={COMPACT_SELECT_CLASS}
                      aria-label="Filter payment proofs by date"
                    >
                      <option value="all">Any Date</option>
                      <option value="today">Today</option>
                      <option value="7d">Last 7 Days</option>
                      <option value="30d">Last 30 Days</option>
                      <option value="year">This Year</option>
                    </select>
                    <select
                      value={proofStatusFilter}
                      onChange={(e) =>
                        setProofStatusFilter(
                          e.target.value as "all" | "linked" | "unlinked",
                        )
                      }
                      className={COMPACT_SELECT_CLASS}
                      aria-label="Filter payment proofs by link status"
                    >
                      <option value="all">All Proofs</option>
                      <option value="linked">Linked Transactions</option>
                      <option value="unlinked">Other Payment Screenshots</option>
                    </select>
                  </>
                }
              />
            );
          })()}

        {/* 2g. OTHER COLLECTIONS / UNSORTED (with Nested Folders) */}
        {activeNavTab === "other" && (
          <NestedFolderExplorer
            workspaceId={defaultPersonalId}
            scopeType="other"
            rootLabel="Other Collections"
            breadcrumbPrefix={[
              {
                label: "Documents",
                onClick: () => openCollection("library"),
              },
            ]}
            onBackToParent={() => openCollection("library")}
            folders={(dmsRefs?.documentFolders ?? []).filter(
              (f) => f.scopeType === "other",
            )}
            documents={otherCollectionDocs}
            r2Configured={r2Configured}
                  onDocumentUploaded={(doc) =>
                    setOptimisticDocs((prev) => [doc, ...prev])
                  }
          />
        )}

        {/* 2h. USER-CREATED CUSTOM COLLECTION (with Nested Folders) */}
        {activeNavTab === "collection" &&
          selectedCollectionId &&
          (() => {
            const activeCol = localCollections.find(
              (c) => c.id === selectedCollectionId,
            );
            if (!activeCol) return null;
            return (
              <NestedFolderExplorer
                workspaceId={activeCol.workspaceId}
                scopeType="collection"
                collectionId={activeCol.id}
                rootLabel={activeCol.name}
                breadcrumbPrefix={[
                  {
                    label: "Documents",
                    onClick: () => openCollection("library"),
                  },
                ]}
                onBackToParent={() => openCollection("library")}
                folders={(dmsRefs?.documentFolders ?? []).filter(
                  (f) =>
                    f.workspaceId === activeCol.workspaceId &&
                    f.scopeType === "collection" &&
                    f.collectionId === activeCol.id,
                )}
                documents={localDocuments.filter(
                  (d) =>
                    d.workspaceId === activeCol.workspaceId &&
                    d.collectionId === activeCol.id,
                )}
                r2Configured={r2Configured}
                  onDocumentUploaded={(doc) =>
                    setOptimisticDocs((prev) => [doc, ...prev])
                  }
              />
            );
          })()}

        {/* 2. COMPANIES DIRECTORY (When Companies tab clicked without a selected company) */}
        {activeNavTab === "companies" && !selectedCompanyId && (
          <div className="space-y-4">
            <DocumentBreadcrumbNav
              onBack={() => openCollection("library")}
              segments={[
                { label: "Library", onClick: () => openCollection("library") },
                { label: "Companies" },
              ]}
            />

            {companyWorkspaces.length === 0 ? (
              <EmptyState
                icon={<Building2 className="h-5 w-5" />}
                title="No companies available"
                description="Add a company workspace to create isolated company document libraries."
              />
            ) : (
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                {companyWorkspaces.map((company) => {
                  const compDocs = localDocuments.filter(
                    (d) =>
                      d.workspaceId === company.id &&
                      !isPaymentProofDocument(d, scanJobDocSet) &&
                      !isAudioVaultDocument(d),
                  );
                  const logoUrl = companyLogosByWorkspace[company.id];
                  return (
                    <button
                      key={company.id}
                      type="button"
                      onClick={() => openCollection("companies", company.id)}
                      className="group text-left cursor-pointer"
                    >
                      <Card className="h-full border-[var(--border)] bg-[var(--surface)] p-4 transition-all hover:border-[var(--border-strong)] hover:shadow-sm">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            {logoUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={logoUrl}
                                alt={company.name}
                                className="h-10 w-10 shrink-0 rounded-xl border border-[var(--border)] object-contain bg-white p-1"
                              />
                            ) : (
                              <div
                                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-xs font-bold text-white"
                                style={{ backgroundColor: company.accentHex }}
                              >
                                {company.name.slice(0, 2).toUpperCase()}
                              </div>
                            )}
                            <div className="min-w-0">
                              <h3 className="truncate text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                                {company.name}
                              </h3>
                              <p className="truncate text-[11px] text-[var(--muted-foreground)]">
                                Isolated company library
                              </p>
                            </div>
                          </div>
                          <Badge variant="neutral">{compDocs.length} files</Badge>
                        </div>
                        <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                          <span>Open library →</span>
                          <span>{getLatestDateLabel(compDocs)}</span>
                        </div>
                      </Card>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 3. ALL FILES VIEW */}
        {isCollectionView && (
          <div className="space-y-4">
            <DocumentBreadcrumbNav
              onBack={() => openCollection("library")}
              segments={[
                { label: "Library", onClick: () => openCollection("library") },
                { label: collectionTitle },
                ...(selectedFolderFilter !== "all"
                  ? [
                      {
                        label:
                          collectionFolders.find(
                            (f) => f.key === selectedFolderFilter,
                          )?.label ?? "Folder",
                      },
                    ]
                  : []),
              ]}
            />

            {/* Collection Banner */}
            <Card className="border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-base font-semibold text-[var(--foreground)]">
                    {collectionTitle}
                  </h2>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    {collectionSubtitle}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setCategoryModalWorkspaceId(
                        selectedCompanyId ?? defaultPersonalId,
                      );
                      setCategoryModalOpen(true);
                    }}
                  >
                    <FolderPlus className="h-3.5 w-3.5" />+ Create Folder
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() =>
                      openUploadDialog({
                        kind: "personal",
                        workspaceId: selectedCompanyId ?? defaultPersonalId,
                        category:
                          selectedFolderFilter !== "all"
                            ? selectedFolderFilter
                            : "other",
                      })
                    }
                  >
                    <UploadCloud className="h-3.5 w-3.5" />
                    Upload Here
                  </Button>
                </div>
              </div>
            </Card>

            {/* Folder Strip inside Personal / Company / Property / Other */}
            {activeNavTab !== "all_files" && collectionFolders.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFolderFilter("all");
                    setDocsPage(1);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                    selectedFolderFilter === "all"
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "bg-[var(--surface-subtle)] text-[var(--foreground)] hover:bg-[var(--surface-hover)]",
                  )}
                >
                  <Folder className="h-3.5 w-3.5" />
                  All ({collectionBaseDocs.length})
                </button>
                {collectionFolders.map((folder) => (
                  <button
                    key={folder.key}
                    type="button"
                    onClick={() => {
                      setSelectedFolderFilter(folder.key);
                      setDocsPage(1);
                    }}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                      selectedFolderFilter === folder.key
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "bg-[var(--surface-subtle)] text-[var(--foreground)] hover:bg-[var(--surface-hover)]",
                    )}
                  >
                    <Folder className="h-3.5 w-3.5" />
                    <span>{folder.label}</span>
                    <span className="opacity-70">({folder.count})</span>
                  </button>
                ))}
              </div>
            )}

            {/* Documents Grid or List */}
            <div className="rounded-2xl bg-[var(--surface)] p-3.5 shadow-2xs space-y-2.5">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
                    <Input
                      value={docSearch}
                      onChange={(e) => {
                        setDocSearch(e.target.value);
                        setDocsPage(1);
                      }}
                      placeholder={`Search inside ${collectionTitle}...`}
                      className="pl-9"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={fileTypeFilter}
                      onChange={(e) => {
                        setFileTypeFilter(e.target.value);
                        setDocsPage(1);
                      }}
                      className={COMPACT_SELECT_CLASS}
                      aria-label="Filter by file type"
                    >
                      <option value="all">All Types</option>
                      <option value="pdf">PDF</option>
                      <option value="image">Images</option>
                      <option value="audio">Audio</option>
                      <option value="csv">CSV</option>
                    </select>

                    <select
                      value={dateFilter}
                      onChange={(e) => {
                        setDateFilter(e.target.value);
                        setDocsPage(1);
                      }}
                      className={COMPACT_SELECT_CLASS}
                      aria-label="Filter by date added"
                    >
                      <option value="all">Any Date</option>
                      <option value="today">Today</option>
                      <option value="7d">Last 7 Days</option>
                      <option value="30d">Last 30 Days</option>
                      <option value="year">This Year</option>
                    </select>

                    <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5">
                      <button
                        type="button"
                        onClick={() => setViewMode("grid")}
                        className={cn(
                          "rounded-md p-1.5 cursor-pointer",
                          viewMode === "grid"
                            ? "bg-[var(--surface)] text-[var(--foreground)] shadow-2xs"
                            : "text-[var(--muted-foreground)]",
                        )}
                        title="Grid view"
                      >
                        <LayoutGrid className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode("list")}
                        className={cn(
                          "rounded-md p-1.5 cursor-pointer",
                          viewMode === "list"
                            ? "bg-[var(--surface)] text-[var(--foreground)] shadow-2xs"
                            : "text-[var(--muted-foreground)]",
                        )}
                        title="Compact list view"
                      >
                        <List className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Extra filters when on All Files */}
                {activeNavTab === "all_files" && (
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
                    <select
                      value={sourceFilter}
                      onChange={(e) => {
                        setSourceFilter(e.target.value);
                        setDocsPage(1);
                      }}
                      className={COMPACT_SELECT_CLASS}
                    >
                      <option value="all">All Sources</option>
                      {writableWorkspaces.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.kind === "personal" ? "General (Personal)" : w.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={categoryFilter}
                      onChange={(e) => {
                        setCategoryFilter(e.target.value);
                        setDocsPage(1);
                      }}
                      className={COMPACT_SELECT_CLASS}
                    >
                      <option value="all">All Categories</option>
                      {DOCUMENT_CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {c.replaceAll("_", " ")}
                        </option>
                      ))}
                      {allFilterCustomCategories.map((c) => (
                        <option key={c.id} value={`custom:${c.id}`}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={personFilter}
                      onChange={(e) => {
                        setPersonFilter(e.target.value);
                        setDocsPage(1);
                      }}
                      className={COMPACT_SELECT_CLASS}
                    >
                      <option value="all">All People</option>
                      {people.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.fullName}
                        </option>
                      ))}
                    </select>
                    <select
                      value={txFilter}
                      onChange={(e) => {
                        setTxFilter(e.target.value);
                        setDocsPage(1);
                      }}
                      className={COMPACT_SELECT_CLASS}
                    >
                      <option value="all">All Transactions</option>
                      {transactions.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.purpose}
                        </option>
                      ))}
                    </select>
                    <select
                      value={projectFilter}
                      onChange={(e) => {
                        setProjectFilter(e.target.value);
                        setDocsPage(1);
                      }}
                      className={COMPACT_SELECT_CLASS}
                    >
                      <option value="all">All Projects</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
            </div>

            {/* Documents Grid or List */}
            {filteredCollectionDocs.length === 0 ? (
              <EmptyState
                icon={<FileText className="h-5 w-5" />}
                title={`No documents in ${collectionTitle}`}
                description="Upload a document into this collection or adjust your search/folder filters."
                actionLabel={r2Configured ? "Upload Document" : undefined}
                onAction={
                  r2Configured
                    ? () =>
                        openUploadDialog({
                          kind: "personal",
                          workspaceId: selectedCompanyId ?? defaultPersonalId,
                        })
                    : undefined
                }
              />
            ) : viewMode === "grid" ? (
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {paginatedDocs.map((doc) => (
                  <DocumentFileCard
                    key={doc.id}
                    doc={doc}
                    isPersonal={personalWorkspaceIds.has(doc.workspaceId)}
                    selected={selectedDocIds.has(doc.id)}
                    onToggleSelect={() => toggleDocSelection(doc.id)}
                    onPreview={() => setPreviewDoc(doc)}
                    onDownload={() => void handleDownload(doc)}
                    onShare={() => setShareDoc(doc)}
                    onConvertToPdf={() => setPdfModalDocs([doc])}
                    onEdit={() => openEditDocModal(doc)}
                    onDelete={() => void handleDeleteDoc(doc)}
                  />
                ))}
              </div>
            ) : (
              <Card className="overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                      <tr>
                        <th className="w-9 px-3 py-2.5">
                          <span className="sr-only">Select</span>
                        </th>
                        <th className="px-3 py-2.5">Document</th>
                        <th className="px-3 py-2.5">Folder / Category</th>
                        <th className="px-3 py-2.5">Source</th>
                        <th className="px-3 py-2.5">Size</th>
                        <th className="px-3 py-2.5">Date</th>
                        <th className="px-3 py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {paginatedDocs.map((doc) => (
                        <tr
                          key={doc.id}
                          className="transition-colors hover:bg-[var(--surface-subtle)]/70"
                        >
                          <td className="px-3 py-2.5">
                            <input
                              type="checkbox"
                              checked={selectedDocIds.has(doc.id)}
                              onChange={() => toggleDocSelection(doc.id)}
                              aria-label={`Select ${doc.title}`}
                            />
                          </td>
                          <td className="px-3 py-2.5">
                            <button
                              type="button"
                              onClick={() => setPreviewDoc(doc)}
                              className="text-left font-semibold text-[var(--foreground)] hover:underline cursor-pointer"
                            >
                              {doc.title}
                            </button>
                            <div className="text-[11px] text-[var(--muted-foreground)]">
                              {doc.fileName}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <Badge variant="neutral">
                              {doc.customCategoryName ??
                                doc.category.replaceAll("_", " ")}
                            </Badge>
                          </td>
                          <td className="px-3 py-2.5 text-[var(--muted-foreground)]">
                            {doc.workspaceName}
                          </td>
                          <td className="px-3 py-2.5 tabular-nums text-[var(--muted-foreground)]">
                            {formatBytes(doc.fileSizeBytes)}
                          </td>
                          <td className="px-3 py-2.5 tabular-nums text-[var(--muted-foreground)]">
                            {formatShortDate(doc.createdAt)}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => setPreviewDoc(doc)}
                                className="h-7 px-2"
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => setShareDoc(doc)}
                                className="h-7 px-2"
                              >
                                <Share2 className="h-3.5 w-3.5" />
                              </Button>
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 px-2"
                                  >
                                    <MoreHorizontal className="h-3.5 w-3.5" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  <DropdownMenuItem
                                    onSelect={() => void handleDownload(doc)}
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                    Download
                                  </DropdownMenuItem>
                                  {isConvertibleToPdf(doc.mimeType) && (
                                    <DropdownMenuItem
                                      onSelect={() => setPdfModalDocs([doc])}
                                    >
                                      <FilePlus2 className="h-3.5 w-3.5" />
                                      Convert to PDF
                                    </DropdownMenuItem>
                                  )}
                                  <DropdownMenuItem
                                    onSelect={() => openEditDocModal(doc)}
                                  >
                                    <Edit3 className="h-3.5 w-3.5" />
                                    Rename / Category / Move
                                  </DropdownMenuItem>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem
                                    onSelect={() => void handleDeleteDoc(doc)}
                                    className="text-[var(--money-out-text)]"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    Move to Recycle Bin
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            )}

            {filteredCollectionDocs.length > DOCS_PAGE_SIZE && (
              <TablePagination
                page={safeDocsPage}
                totalPages={totalDocsPages}
                totalItems={filteredCollectionDocs.length}
                pageSize={DOCS_PAGE_SIZE}
                onPageChange={setDocsPage}
              />
            )}
          </div>
        )}

        {/* 3b. RECYCLE BIN SECTION (Restore or Permanently Delete folders & documents) */}
        {activeNavTab === "recycle_bin" && (
          <div className="space-y-4">
            <DocumentBreadcrumbNav
              onBack={() => openCollection("library")}
              segments={[
                { label: "Library", onClick: () => openCollection("library") },
                {
                  label: `Recycle Bin (${localDeletedFolders.length + localDeletedDocs.length})`,
                },
              ]}
            />

            {localDeletedFolders.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                  Deleted Folders ({localDeletedFolders.length})
                </h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {localDeletedFolders.map((folder) => {
                    const busy = recycleBusyId === folder.id;
                    return (
                      <Card
                        key={folder.id}
                        className="flex flex-col justify-between gap-3 border-[var(--border)] bg-[var(--surface)] p-4 text-xs"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 font-semibold text-[var(--foreground)]">
                            <Folder className="h-4 w-4 shrink-0" />
                            <span className="truncate">{folder.name}</span>
                          </div>
                          <div className="text-[11px] text-[var(--muted-foreground)]">
                            {folder.workspaceName} · {folder.nestedFolderCount} nested folder
                            {folder.nestedFolderCount === 1 ? "" : "s"} ·{" "}
                            {folder.containedFileCount} file
                            {folder.containedFileCount === 1 ? "" : "s"}
                          </div>
                          <div className="text-[11px] text-[var(--muted-foreground)]">
                            Deleted{" "}
                            {new Date(folder.deletedAt).toLocaleDateString("en-IN", {
                              day: "numeric",
                              month: "short",
                              year: "numeric",
                            })}
                          </div>
                        </div>
                        <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] pt-2.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={async () => {
                              setRecycleBusyId(folder.id);
                              setUploadErr(null);
                              const res = await restoreDocumentFolderAction({
                                workspaceId: folder.workspaceId,
                                folderId: folder.id,
                              });
                              setRecycleBusyId(null);
                              if (res.status === "error") {
                                setUploadErr(
                                  res.message ?? "Unable to restore folder.",
                                );
                                return;
                              }
                              setRemovedRecycleFolderIds((prev) => ({
                                ...prev,
                                [folder.id]: true,
                              }));
                              setUploadMsg(
                                res.message ?? "Folder hierarchy restored.",
                              );
                              router.refresh();
                            }}
                          >
                            {busy && <Loader2 className="h-3 w-3 animate-spin" />}
                            Restore
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => setPermDeleteFolderTarget(folder)}
                            className="border-[var(--money-out-border)] text-[var(--money-out-text)] hover:bg-[var(--money-out-bg)]"
                          >
                            Permanently Delete
                          </Button>
                        </div>
                      </Card>
                    );
                  })}
                </div>
              </div>
            )}

            {localDeletedDocs.length === 0 && localDeletedFolders.length === 0 ? (
              <Card className="p-8 text-center text-xs text-[var(--muted-foreground)]">
                Recycle Bin is empty. Soft-deleted folders and documents appear
                here so you can restore them or permanently delete them.
              </Card>
            ) : localDeletedDocs.length > 0 ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {localDeletedDocs.map((doc) => {
                  const busy = recycleBusyId === doc.id;
                  return (
                    <Card
                      key={doc.id}
                      className="flex flex-col justify-between gap-3 border-[var(--border)] bg-[var(--surface)] p-4 text-xs"
                    >
                      <div className="space-y-1">
                        <div className="truncate font-semibold text-[var(--foreground)]">
                          {doc.title || doc.fileName}
                        </div>
                        <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                          {doc.workspaceName} · {doc.mimeType} ·{" "}
                          {formatBytes(doc.fileSizeBytes)}
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          Deleted{" "}
                          {new Date(doc.deletedAt).toLocaleDateString("en-IN", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] pt-2.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={async () => {
                            setRecycleBusyId(doc.id);
                            setUploadErr(null);
                            const res = await restoreRecycledItemAction({
                              entityType: "document_metadata",
                              id: doc.id,
                              workspaceId: doc.workspaceId,
                            });
                            setRecycleBusyId(null);
                            if (res.status === "error") {
                              setUploadErr(
                                res.message ?? "Unable to restore document.",
                              );
                              return;
                            }
                            setRemovedRecycleIds((prev) => ({
                              ...prev,
                              [doc.id]: true,
                            }));
                            setUploadMsg(
                              res.message ?? "Document restored from Recycle Bin.",
                            );
                            router.refresh();
                          }}
                        >
                          {busy && <Loader2 className="h-3 w-3 animate-spin" />}
                          Restore
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => setPermDeleteTarget(doc)}
                          className="border-[var(--money-out-border)] text-[var(--money-out-text)] hover:bg-[var(--money-out-bg)]"
                        >
                          Permanently Delete
                        </Button>
                      </div>
                    </Card>
                  );
                })}
              </div>
            ) : null}
          </div>
        )}

        {/* 4. NOTES TAB */}
        <TabsContent value="notes" className="space-y-4">
          <DocumentBreadcrumbNav
            onBack={() => openCollection("library")}
            segments={[
              { label: "Library", onClick: () => openCollection("library") },
              { label: `Business Notes (${localNotes.length})` },
            ]}
            actions={
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={openCreateNoteModal}
              >
                <Plus className="h-3.5 w-3.5" />
                Create Note
              </Button>
            }
          />
          <Card>
            <CardContent className="grid grid-cols-1 gap-2.5 p-3.5 sm:grid-cols-12">
              <div className="relative sm:col-span-6">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
                <Input
                  value={noteSearch}
                  onChange={(e) => {
                    setNoteSearch(e.target.value);
                    setNotesPage(1);
                  }}
                  placeholder="Search notes, titles, linked contacts or projects..."
                  className="pl-9"
                />
              </div>
              <div className="sm:col-span-3">
                <select
                  value={noteWorkspaceFilter}
                  onChange={(e) => {
                    setNoteWorkspaceFilter(e.target.value);
                    setNotesPage(1);
                  }}
                  className={COMPACT_SELECT_CLASS}
                >
                  <option value="all">All Sources</option>
                  {writableWorkspaces.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.kind === "personal" ? "General" : w.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-3 flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  onClick={openCreateNoteModal}
                  className="w-full sm:w-auto"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create Note
                </Button>
              </div>
            </CardContent>
          </Card>

          {filteredNotes.length === 0 ? (
            <EmptyState
              icon={<StickyNote className="h-5 w-5" />}
              title="No business notes yet"
              description="Save operational memos, client discussions, or personal reminders linked to contacts and projects."
              actionLabel="Create Note"
              onAction={openCreateNoteModal}
            />
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {paginatedNotes.map((note) => (
                  <Card
                    key={note.id}
                    className="flex flex-col justify-between p-4"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={cn(
                              "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border",
                              MODULE_ICON_TONES.documents,
                            )}
                          >
                            <StickyNote className="h-3.5 w-3.5" />
                          </span>
                          <div className="min-w-0">
                            <h3 className="truncate text-sm font-semibold text-[var(--foreground)]">
                              {note.title || "Untitled Note"}
                            </h3>
                            <p className="text-[11px] text-[var(--muted-foreground)]">
                              {note.workspaceName} ·{" "}
                              {formatShortDate(note.createdAt)}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => openEditNoteModal(note)}
                            className="rounded-lg p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)] cursor-pointer"
                            title="Edit note"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteNote(note)}
                            className="rounded-lg p-1.5 text-[var(--money-out-text)] hover:bg-[var(--money-out-bg)] cursor-pointer"
                            title="Delete note"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <p className="mt-3 whitespace-pre-line text-xs leading-relaxed text-[var(--foreground)]">
                        {note.content}
                      </p>
                    </div>

                    {(note.personName || note.leadName || note.projectName) && (
                      <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[var(--border)] pt-2.5 text-[11px]">
                        {note.personId && note.personName && (
                          <Link
                            href={`/people/${note.personId}`}
                            className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[var(--net-text)] hover:underline"
                          >
                            <User className="h-3 w-3" />
                            {note.personName}
                          </Link>
                        )}
                        {note.leadId && note.leadName && (
                          <Link
                            href={`/leads/${note.leadId}`}
                            className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[var(--pending-text)] hover:underline"
                          >
                            <Target className="h-3 w-3" />
                            {note.leadName}
                          </Link>
                        )}
                        {note.projectName && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[var(--muted-foreground)]">
                            <FolderKanban className="h-3 w-3" />
                            {note.projectName}
                          </span>
                        )}
                      </div>
                    )}
                  </Card>
                ))}
              </div>
              <TablePagination
                page={safeNotesPage}
                totalPages={totalNotesPages}
                totalItems={filteredNotes.length}
                pageSize={DOCS_PAGE_SIZE}
                onPageChange={setNotesPage}
              />
            </>
          )}
        </TabsContent>
      </Tabs>

      {/* Destination-First Bulk Upload Modal */}
      {uploadModalOpen && (
        <BulkUploadModal
          open={uploadModalOpen}
          onClose={() => setUploadModalOpen(false)}
        r2Configured={r2Configured}
        personalWorkspaces={personalWorkspaces}
        companyWorkspaces={companyWorkspaces}
        defaultPersonalId={defaultPersonalId}
        initialDestKind={uploadDestKind}
        initialWorkspaceId={docWorkspaceId}
        initialCategory={categorySelection}
        categoriesMap={categoriesMap}
        onOpenCreateFolder={(wsId) => {
          setCategoryModalWorkspaceId(wsId);
          setCategoryModalOpen(true);
        }}
        onBatchComplete={(uploadedDocs, summaryMessage) => {
          if (uploadedDocs.length > 0) {
            setOptimisticDocs((prev) => [...uploadedDocs, ...prev]);
          }
          setUploadMsg(summaryMessage);
          invalidateModulesForDomain("document");
          router.refresh();
        }}
      />
      )}

      {/* Edit Document Modal (Rename / Change Category / Move Workspace) */}
      <Dialog
        open={Boolean(editingDoc)}
        onOpenChange={(o) => !o && setEditingDoc(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Document</DialogTitle>
            <DialogDescription>
              Rename, change folder/category, or move to another authorized
              destination.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveDocEdit} className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium">
                Document Name *
              </label>
              <Input
                required
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium">
                Destination (My Personal or Company)
              </label>
              <select
                value={editWorkspaceId}
                onChange={(e) => {
                  setEditWorkspaceId(e.target.value);
                  setEditCategorySelection("other");
                  setEditPersonId("");
                  setEditTxId("");
                  setEditProjectId("");
                }}
                className={SELECT_CONTROL_CLASS}
              >
                {writableWorkspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.kind === "personal" ? "General (My Personal)" : w.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium">
                Folder / Category
              </label>
              <select
                value={editCategorySelection}
                onChange={(e) => setEditCategorySelection(e.target.value)}
                className={SELECT_CONTROL_CLASS}
              >
                <optgroup label="System Categories">
                  {DOCUMENT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c.replaceAll("_", " ")}
                    </option>
                  ))}
                </optgroup>
                {editCustomCategories.length > 0 && (
                  <optgroup label="Custom Folders">
                    {editCustomCategories.map((c) => (
                      <option key={c.id} value={`custom:${c.id}`}>
                        {c.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <select
                value={editPersonId}
                onChange={(e) => setEditPersonId(e.target.value)}
                className={COMPACT_SELECT_CLASS}
              >
                <option value="">No Person</option>
                {people
                  .filter((p) => p.workspaceId === editWorkspaceId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName}
                    </option>
                  ))}
              </select>
              <select
                value={editTxId}
                onChange={(e) => setEditTxId(e.target.value)}
                className={COMPACT_SELECT_CLASS}
              >
                <option value="">No Tx</option>
                {transactions
                  .filter((t) => t.workspaceId === editWorkspaceId)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.purpose}
                    </option>
                  ))}
              </select>
              <select
                value={editProjectId}
                onChange={(e) => setEditProjectId(e.target.value)}
                className={COMPACT_SELECT_CLASS}
              >
                <option value="">No Project</option>
                {projects
                  .filter((p) => p.workspaceId === editWorkspaceId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </div>

            {editErr && (
              <p className="rounded-lg bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {editErr}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditingDoc(null)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={editSaving}>
                {editSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Changes
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Custom Category / Folder Modal */}
      {categoryModalOpen && (
        <DocumentCategoryModal
          key={categoryModalWorkspaceId}
          open
          onClose={() => setCategoryModalOpen(false)}
          workspaces={workspaces}
          defaultWorkspaceId={categoryModalWorkspaceId}
          categoriesByWorkspace={categoriesMap}
          documents={localDocuments}
          onCategoryCreated={(cat) => {
            setOptimisticCategories((prev) => [...prev, cat]);
            if (cat.workspaceId === docWorkspaceId) {
              setCategorySelection(`custom:${cat.id}`);
            }
            router.refresh();
          }}
          onMutated={() => router.refresh()}
        />
      )}

      {/* Document Preview Modal */}
      <DocumentPreviewModal
        doc={previewDoc}
        open={Boolean(previewDoc)}
        onClose={() => setPreviewDoc(null)}
        onDownload={(d) => void handleDownload(d)}
        onShare={(d) => setShareDoc(d)}
        onConvertToPdf={(d) => setPdfModalDocs([d])}
        onEdit={(d) => {
          setPreviewDoc(null);
          openEditDocModal(d);
        }}
      />

      {/* Document Share Modal */}
      {shareDoc && (
        <DocumentShareModal
          key={shareDoc.id}
          doc={shareDoc}
          open
          onClose={() => setShareDoc(null)}
        />
      )}

      {/* Image / Multi-Image to PDF Modal */}
      {pdfModalDocs !== null && (
        <PdfBuilderModal
          open
          onClose={() => setPdfModalDocs(null)}
          initialDocuments={pdfModalDocs}
          customCategoriesByWorkspace={categoriesMap}
          onSaved={() => router.refresh()}
        />
      )}

      {/* Note Create / Edit Dialog */}
      <Dialog open={noteModalOpen} onOpenChange={setNoteModalOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editingNote ? "Edit Note" : "Create Business Note"}
            </DialogTitle>
            <DialogDescription>
              Private to General or the selected company, with optional links.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveNote} className="space-y-3">
            {!editingNote && (
              <div>
                <label className="mb-1 block text-xs font-medium">
                  Source / Company
                </label>
                <select
                  value={noteWorkspaceId}
                  onChange={(e) => {
                    setNoteWorkspaceId(e.target.value);
                    setNotePersonId("");
                    setNoteLeadId("");
                    setNoteProjectId("");
                  }}
                  className={SELECT_CONTROL_CLASS}
                >
                  {writableWorkspaces.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.kind === "personal" ? "General (My Personal)" : w.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="mb-1 block text-xs font-medium">
                Title (optional)
              </label>
              <Input
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                placeholder="Note title"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">
                Content *
              </label>
              <Textarea
                required
                rows={4}
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder="Write detailed notes, action points, or personal reminders..."
              />
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <select
                disabled={!noteWorkspaceId}
                value={notePersonId}
                onChange={(e) => setNotePersonId(e.target.value)}
                className={COMPACT_SELECT_CLASS}
              >
                <option value="">No Person</option>
                {people
                  .filter((p) => p.workspaceId === noteWorkspaceId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName}
                    </option>
                  ))}
              </select>
              <select
                disabled={!noteWorkspaceId}
                value={noteLeadId}
                onChange={(e) => setNoteLeadId(e.target.value)}
                className={COMPACT_SELECT_CLASS}
              >
                <option value="">No Lead</option>
                {leads
                  .filter((l) => l.workspaceId === noteWorkspaceId)
                  .map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.leadName}
                    </option>
                  ))}
              </select>
              <select
                disabled={!noteWorkspaceId}
                value={noteProjectId}
                onChange={(e) => setNoteProjectId(e.target.value)}
                className={COMPACT_SELECT_CLASS}
              >
                <option value="">No Project</option>
                {projects
                  .filter((pr) => pr.workspaceId === noteWorkspaceId)
                  .map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
              </select>
            </div>
            {noteErr && (
              <p className="rounded-lg bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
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

      {/* Create New Vault / New Collection Modal */}
      <Dialog open={collectionModalOpen} onOpenChange={setCollectionModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {newColKind === "vault" ? "Create New Vault" : "Create New Collection"}
            </DialogTitle>
            <DialogDescription>
              {newColKind === "vault"
                ? "Create a persistent custom vault with its own nested folder hierarchy."
                : "Create a persistent collection under a workspace and parent vault."}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateCollection} className="space-y-3 text-xs">
            <div className="space-y-1.5">
              <label className="font-medium">Workspace / Company *</label>
              <select
                value={newColWorkspaceId}
                onChange={(e) => setNewColWorkspaceId(e.target.value)}
                className={SELECT_CONTROL_CLASS}
                required
              >
                {writableWorkspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.kind === "personal" ? "Personal" : w.name}
                  </option>
                ))}
              </select>
            </div>
            {newColKind === "vault" ? (
              <div className="space-y-1.5">
                <label className="font-medium">Vault Type</label>
                <select
                  value={newColVaultType}
                  onChange={(e) =>
                    setNewColVaultType(
                      e.target.value as "personal" | "company" | "project" | "other",
                    )
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="personal">Personal-style Vault</option>
                  <option value="company">Company Vault</option>
                  <option value="project">Project Vault</option>
                  <option value="other">Other Vault</option>
                </select>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="font-medium">Parent Location</label>
                  <select
                    value={newColParentScope}
                    onChange={(e) =>
                      setNewColParentScope(
                        e.target.value as
                          | "personal"
                          | "company"
                          | "project"
                          | "property"
                          | "audio"
                          | "payment_proof"
                          | "other",
                      )
                    }
                    className={SELECT_CONTROL_CLASS}
                  >
                    <option value="company">Companies</option>
                    <option value="personal">My Personal</option>
                    <option value="project">Projects</option>
                    <option value="property">Property Documents</option>
                    <option value="audio">Audio Files</option>
                    <option value="payment_proof">Payment Proofs</option>
                    <option value="other">Other Collections</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="font-medium">Category (optional)</label>
                  <Input
                    value={newColCategory}
                    onChange={(e) => setNewColCategory(e.target.value)}
                    placeholder="Category"
                  />
                </div>
              </div>
            )}
            <div className="space-y-1.5">
              <label className="font-medium">
                {newColKind === "vault" ? "Vault Name *" : "Collection Name *"}
              </label>
              <Input
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                placeholder={newColKind === "vault" ? "Vault name" : "Collection name"}
                required
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <label className="font-medium">Description (optional)</label>
              <Input
                value={newColDesc}
                onChange={(e) => setNewColDesc(e.target.value)}
                placeholder="Brief purpose"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="font-medium">Icon (optional)</label>
                <select
                  value={newColIcon}
                  onChange={(e) => setNewColIcon(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="folder">Folder</option>
                  <option value="briefcase">Briefcase</option>
                  <option value="shield">Shield</option>
                  <option value="file-text">Document</option>
                  <option value="landmark">Landmark</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="font-medium">Color (optional)</label>
                <select
                  value={newColColor}
                  onChange={(e) => setNewColColor(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="blue">Blue</option>
                  <option value="emerald">Emerald</option>
                  <option value="amber">Amber</option>
                  <option value="violet">Violet</option>
                  <option value="rose">Rose</option>
                </select>
              </div>
            </div>
            {collectionErr && (
              <p className="rounded-lg bg-[var(--money-out-bg)] px-3 py-2 text-[var(--money-out-text)]">
                {collectionErr}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCollectionModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={creatingCollection}>
                {creatingCollection && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                {newColKind === "vault" ? "Create Vault" : "Create Collection"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Second Explicit Confirmation Modal for Permanent Deletion */}
      <Dialog
        open={Boolean(permDeleteTarget)}
        onOpenChange={(open) => !open && setPermDeleteTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Permanently Delete Document?</DialogTitle>
            <DialogDescription>
              This action is irreversible. The document metadata and unshared
              storage object will be permanently purged. Linked Money
              transactions and Leads will remain intact.
            </DialogDescription>
          </DialogHeader>
          {permDeleteTarget && (
            <div className="space-y-3 text-xs">
              <div className="rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] p-3 space-y-1 text-[var(--money-out-text)]">
                <div className="font-semibold">
                  {permDeleteTarget.title || permDeleteTarget.fileName}
                </div>
                <div className="text-[11px] opacity-90">
                  {permDeleteTarget.workspaceName} · {permDeleteTarget.mimeType} ·{" "}
                  {formatBytes(permDeleteTarget.fileSizeBytes)}
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPermDeleteTarget(null)}
                  disabled={recycleBusyId === permDeleteTarget.id}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={recycleBusyId === permDeleteTarget.id}
                  className="bg-[var(--money-out-accent)] text-white hover:opacity-90"
                  onClick={async () => {
                    const target = permDeleteTarget;
                    setRecycleBusyId(target.id);
                    setUploadErr(null);
                    const res = await permanentlyDeleteRecycledItemAction({
                      entityType: "document_metadata",
                      id: target.id,
                      workspaceId: target.workspaceId,
                    });
                    setRecycleBusyId(null);
                    if (res.status === "error") {
                      setUploadErr(
                        res.message ?? "Unable to permanently delete document.",
                      );
                      return;
                    }
                    setRemovedRecycleIds((prev) => ({
                      ...prev,
                      [target.id]: true,
                    }));
                    setPermDeleteTarget(null);
                    setUploadMsg(
                      res.message ?? "Document permanently deleted.",
                    );
                    router.refresh();
                  }}
                >
                  {recycleBusyId === permDeleteTarget.id && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Permanently Delete Forever
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Second Explicit Confirmation Modal for Permanent Folder Hierarchy Deletion */}
      <Dialog
        open={Boolean(permDeleteFolderTarget)}
        onOpenChange={(open) => !open && setPermDeleteFolderTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Permanently Delete Folder Hierarchy?</DialogTitle>
            <DialogDescription>
              This action is irreversible. This folder, all nested subfolders,
              and all soft-deleted files inside them will be permanently purged.
              Linked Money transactions and Leads will remain intact.
            </DialogDescription>
          </DialogHeader>
          {permDeleteFolderTarget && (
            <div className="space-y-3 text-xs">
              <div className="rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] p-3 space-y-1 text-[var(--money-out-text)]">
                <div className="font-semibold">
                  {permDeleteFolderTarget.name}
                </div>
                <div className="text-[11px] opacity-90">
                  {permDeleteFolderTarget.workspaceName} ·{" "}
                  {permDeleteFolderTarget.nestedFolderCount} nested folder
                  {permDeleteFolderTarget.nestedFolderCount === 1 ? "" : "s"} ·{" "}
                  {permDeleteFolderTarget.containedFileCount} file
                  {permDeleteFolderTarget.containedFileCount === 1 ? "" : "s"}
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPermDeleteFolderTarget(null)}
                  disabled={recycleBusyId === permDeleteFolderTarget.id}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={recycleBusyId === permDeleteFolderTarget.id}
                  className="bg-[var(--money-out-accent)] text-white hover:opacity-90"
                  onClick={async () => {
                    const target = permDeleteFolderTarget;
                    setRecycleBusyId(target.id);
                    setUploadErr(null);
                    const res = await permanentlyDeleteDocumentFolderAction({
                      workspaceId: target.workspaceId,
                      folderId: target.id,
                    });
                    setRecycleBusyId(null);
                    if (res.status === "error") {
                      setUploadErr(
                        res.message ??
                          "Unable to permanently delete folder hierarchy.",
                      );
                      return;
                    }
                    setRemovedRecycleFolderIds((prev) => ({
                      ...prev,
                      [target.id]: true,
                    }));
                    setPermDeleteFolderTarget(null);
                    setUploadMsg(
                      res.message ?? "Folder hierarchy permanently deleted.",
                    );
                    router.refresh();
                  }}
                >
                  {recycleBusyId === permDeleteFolderTarget.id && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Permanently Delete Forever
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Create Canonical Project Modal */}
      <Dialog open={projectModalOpen} onOpenChange={setProjectModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New Project</DialogTitle>
            <DialogDescription>
              Create a project in the selected company with its own folder
              hierarchy.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateProject} className="space-y-3 text-xs">
            <div className="space-y-1.5">
              <label className="font-medium">Associated Company *</label>
              <select
                value={newProjWorkspaceId}
                onChange={(e) => setNewProjWorkspaceId(e.target.value)}
                className={SELECT_CONTROL_CLASS}
                required
              >
                {writableWorkspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.kind === "personal" ? "Personal" : w.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="font-medium">Project Name *</label>
              <Input
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
                placeholder="Project name"
                required
                autoFocus
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="font-medium">Status</label>
                <select
                  value={newProjStatus}
                  onChange={(e) =>
                    setNewProjStatus(
                      e.target.value as (typeof PROJECT_STATUSES)[number],
                    )
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  {PROJECT_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st.replaceAll("_", " ")}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="font-medium">Location (optional)</label>
                <Input
                  value={newProjLocation}
                  onChange={(e) => setNewProjLocation(e.target.value)}
                  placeholder="City / area"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <label className="font-medium">Description (optional)</label>
              <Textarea
                rows={2}
                value={newProjDescription}
                onChange={(e) => setNewProjDescription(e.target.value)}
                placeholder="Scope or notes for this project"
              />
            </div>
            {projectErr && (
              <p className="rounded-lg bg-[var(--money-out-bg)] px-3 py-2 text-[var(--money-out-text)]">
                {projectErr}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setProjectModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={creatingProject}>
                {creatingProject && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Create Project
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
  documentCategoriesByWorkspace?: Record<string, WorkspaceDocumentCategory[]>;
  companyLogosByWorkspace?: Record<string, string | null>;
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
        title="Documents & Files"
        description="Loading personal, company, and property document folders..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <DocumentsManager
        documents={cached.data.documents}
        notes={cached.data.notes}
        documentCategoriesByWorkspace={
          cached.data.documentCategoriesByWorkspace ?? {}
        }
        companyLogosByWorkspace={cached.data.companyLogosByWorkspace ?? {}}
        schemaPending={cached.schemaPending}
        r2Configured={r2Configured}
      />
    </>
  );
}
