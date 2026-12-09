"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Building2,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  FilePlus2,
  FileText,
  Folder,
  FolderKanban,
  FolderPlus,
  HardDrive,
  Home,
  Landmark,
  LayoutGrid,
  List,
  Loader2,
  MoreHorizontal,
  Plus,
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
import { DocumentsDmsHub } from "@/components/documents/documents-dms-hub";
import { DocumentFileCard } from "@/components/documents/document-file-card";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { resolveDefaultDestinationWorkspaceId } from "@/components/workspace/workspace-destination-field";
import { useWorkspace } from "@/context/workspace-context";
import {
  createNoteAction,
  deleteNoteAction,
  deleteTransactionDocumentAction,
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
import { DOCUMENT_CATEGORIES } from "@/lib/validation/business-constants";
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
  | "property"
  | "other"
  | "notes"
  | "all_files";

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
    }[];
    projectFolders: import("@/types/workspace").ProjectFolderRecord[];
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
  const [activeNavTab, setActiveNavTab] = React.useState<TopNavTab>(
    initialTab === "notes" ? "notes" : "library",
  );
  const [selectedCompanyId, setSelectedCompanyId] = React.useState<
    string | null
  >(null);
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

  // Pre-computed collections
  const personalDocs = React.useMemo(
    () => localDocuments.filter((d) => personalWorkspaceIds.has(d.workspaceId)),
    [localDocuments, personalWorkspaceIds],
  );
  const propertyDocs = React.useMemo(
    () => localDocuments.filter(isPropertyDocument),
    [localDocuments],
  );
  const otherCollectionDocs = React.useMemo(
    () =>
      localDocuments.filter(
        (d) =>
          Boolean(d.customCategoryId) ||
          d.category === "other" ||
          d.category === "audio_notes",
      ),
    [localDocuments],
  );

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

  // Property groupings (by Project/Property or General)
  const propertyGroups = React.useMemo(() => {
    if (activeNavTab !== "property") return [];
    const groups = new Map<string, { key: string; label: string; count: number }>();
    for (const d of propertyDocs) {
      const key = d.projectId ?? `ws:${d.workspaceId}`;
      const label = d.projectName ?? `${d.workspaceName} (General Property)`;
      const entry = groups.get(key);
      if (entry) entry.count += 1;
      else groups.set(key, { key, label, count: 1 });
    }
    return Array.from(groups.values());
  }, [activeNavTab, propertyDocs]);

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

  const isCollectionView =
    activeNavTab === "personal" ||
    (activeNavTab === "companies" && Boolean(selectedCompanyId)) ||
    activeNavTab === "property" ||
    activeNavTab === "other" ||
    activeNavTab === "all_files";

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
            onClick={openCreateNoteModal}
          >
            <Plus className="h-3.5 w-3.5" />
            Create Note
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

      {/* Primary Folder Navigation Tabs */}
      <Tabs
        value={activeNavTab}
        onValueChange={(val) => openCollection(val as TopNavTab, null)}
        className="space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList className="flex h-auto flex-wrap justify-start gap-1">
            <TabsTrigger value="library">Library</TabsTrigger>
            <TabsTrigger value="personal">
              My Personal ({personalDocs.length})
            </TabsTrigger>
            <TabsTrigger value="companies">
              Companies ({companyWorkspaces.length})
            </TabsTrigger>
            <TabsTrigger value="property">
              Property Documents ({propertyDocs.length})
            </TabsTrigger>
            <TabsTrigger value="other">
              Other Collections ({otherCollectionDocs.length})
            </TabsTrigger>
            <TabsTrigger value="notes">Notes ({localNotes.length})</TabsTrigger>
            <TabsTrigger value="all_files">
              All Files ({localDocuments.length})
            </TabsTrigger>
          </TabsList>

          {activeNavTab !== "notes" && (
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
          )}
        </div>

        {/* 1. MAIN DOCUMENT LIBRARY (Folder Dashboard Landing) */}
        <TabsContent value="library" className="space-y-6">
          {dmsRefs && (
            <DocumentsDmsHub
              documents={localDocuments}
              properties={dmsRefs.properties}
              projects={dmsRefs.projects}
              projectFolders={dmsRefs.projectFolders}
              people={dmsRefs.people}
              leads={dmsRefs.leads}
              transactions={dmsRefs.transactions}
              r2Configured={r2Configured}
            />
          )}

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
                      Private General vault · Identity, bank statements,
                      personal agreements &amp; certificates.
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                    <span>
                      {(categoriesMap[defaultPersonalId] ?? []).length} custom
                      folders
                    </span>
                    <span>{getLatestDateLabel(personalDocs)}</span>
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
                      Land registry, sale deeds, patta, mutation, jamabandi,
                      approvals &amp; site plans.
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                    <span>Grouped by property / project</span>
                    <span>{getLatestDateLabel(propertyDocs)}</span>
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
                      Custom folders, audio notes, and uncategorized records.
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                    <span>Custom categories</span>
                    <span>{getLatestDateLabel(otherCollectionDocs)}</span>
                  </div>
                </Card>
              </button>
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
                    (d) => d.workspaceId === company.id,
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
          </section>
        </TabsContent>

        {/* 2. COMPANIES DIRECTORY (When Companies tab clicked without a selected company) */}
        {activeNavTab === "companies" && !selectedCompanyId && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
              <button
                type="button"
                onClick={() => openCollection("library")}
                className="inline-flex items-center gap-1 hover:text-[var(--foreground)] cursor-pointer"
              >
                <Home className="h-3.5 w-3.5" />
                Library
              </button>
              <ChevronRight className="h-3.5 w-3.5" />
              <span className="font-semibold text-[var(--foreground)]">
                Companies
              </span>
            </div>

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
                    (d) => d.workspaceId === company.id,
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

        {/* 3. INSIDE A COLLECTION / FOLDER VIEW (Personal, Selected Company, Property, Other, All Files) */}
        {isCollectionView && (
          <div className="space-y-4">
            {/* Breadcrumb */}
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
              <button
                type="button"
                onClick={() => openCollection("library")}
                className="inline-flex items-center gap-1 hover:text-[var(--foreground)] cursor-pointer"
              >
                <Home className="h-3.5 w-3.5" />
                Library
              </button>
              {activeNavTab === "companies" && activeCompany ? (
                <>
                  <ChevronRight className="h-3.5 w-3.5" />
                  <button
                    type="button"
                    onClick={() => openCollection("companies", null)}
                    className="hover:text-[var(--foreground)] cursor-pointer"
                  >
                    Companies
                  </button>
                  <ChevronRight className="h-3.5 w-3.5" />
                  <span className="font-semibold text-[var(--foreground)]">
                    {activeCompany.name}
                  </span>
                </>
              ) : (
                <>
                  <ChevronRight className="h-3.5 w-3.5" />
                  <span className="font-semibold text-[var(--foreground)]">
                    {collectionTitle}
                  </span>
                </>
              )}
              {selectedFolderFilter !== "all" && (
                <>
                  <ChevronRight className="h-3.5 w-3.5" />
                  <span className="font-medium text-[var(--foreground)]">
                    {collectionFolders.find(
                      (f) => f.key === selectedFolderFilter,
                    )?.label ?? "Folder"}
                  </span>
                </>
              )}
            </div>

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
                        kind:
                          activeNavTab === "property"
                            ? "property"
                            : activeNavTab === "companies" && selectedCompanyId
                              ? "company"
                              : "personal",
                        workspaceId: selectedCompanyId ?? defaultPersonalId,
                        category:
                          selectedFolderFilter !== "all"
                            ? selectedFolderFilter
                            : activeNavTab === "property"
                              ? "property_documents"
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

            {/* Property Grouping Strip (when inside Property Documents) */}
            {activeNavTab === "property" && propertyGroups.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                  By Property:
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedPropertyGroup("all")}
                  className={cn(
                    "rounded-lg border px-2.5 py-1 text-[11px] font-medium cursor-pointer",
                    selectedPropertyGroup === "all"
                      ? "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)]",
                  )}
                >
                  All Properties
                </button>
                {propertyGroups.map((pg) => (
                  <button
                    key={pg.key}
                    type="button"
                    onClick={() => setSelectedPropertyGroup(pg.key)}
                    className={cn(
                      "rounded-lg border px-2.5 py-1 text-[11px] font-medium cursor-pointer",
                      selectedPropertyGroup === pg.key
                        ? "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]"
                        : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)]",
                    )}
                  >
                    {pg.label} ({pg.count})
                  </button>
                ))}
              </div>
            )}

            {/* Search & View Toggle Bar */}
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
                          kind:
                            activeNavTab === "property"
                              ? "property"
                              : activeNavTab === "companies" && selectedCompanyId
                                ? "company"
                                : "personal",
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

        {/* 4. NOTES TAB */}
        <TabsContent value="notes" className="space-y-4">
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
                placeholder="e.g. Supplier terms discussion"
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
