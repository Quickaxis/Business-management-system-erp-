"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Building2,
  Clock,
  FileCheck2,
  FileText,
  FolderKanban,
  FolderPlus,
  Inbox,
  Landmark,
  Layers,
  Loader2,
  Plus,
  ReceiptIndianRupee,
  Search,
  Target,
  UploadCloud,
  User,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useWorkspace } from "@/context/workspace-context";
import {
  classifyUnsortedDocumentAction,
  createProjectFolderAction,
  touchDocumentAccessedAction,
} from "@/lib/actions/business-actions";
import { documentMatchesSection } from "@/lib/documents/classification";
import { formatDate } from "@/lib/format";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import { MODULE_ICON_TONES, SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type {
  DocumentCategory,
  DocumentMetadataRecord,
  DocumentSection,
  ProjectFolderRecord,
  PropertyRecord,
} from "@/types/workspace";

type DmsSectionView =
  | "home"
  | "personal"
  | "customer"
  | "lead"
  | "project"
  | "property"
  | "company"
  | "financial_proof"
  | "unsorted"
  | "all";

export function DocumentsDmsHub({
  documents,
  properties,
  projects,
  projectFolders,
  people,
  leads,
  transactions,
  r2Configured,
}: {
  documents: DocumentMetadataRecord[];
  properties: PropertyRecord[];
  projects: {
    id: string;
    workspaceId: string;
    name: string;
    status: string;
    description: string | null;
  }[];
  projectFolders: ProjectFolderRecord[];
  people: { id: string; workspaceId: string; fullName: string }[];
  leads: { id: string; workspaceId: string; leadName: string }[];
  transactions: {
    id: string;
    workspaceId: string;
    purpose: string;
    amount: number;
  }[];
  r2Configured: boolean;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace, scopedWorkspaceIds } = useWorkspace();
  const [section, setSection] = React.useState<DmsSectionView>("home");
  const [search, setSearch] = React.useState("");
  const [selectedProjectId, setSelectedProjectId] = React.useState<string>("");
  const [selectedPropertyId, setSelectedPropertyId] = React.useState<string>("");
  const [selectedPersonId, setSelectedPersonId] = React.useState<string>("");
  const [selectedLeadId, setSelectedLeadId] = React.useState<string>("");

  // Folder creation inside Projects
  const [folderName, setFolderName] = React.useState("");
  const [creatingFolder, setCreatingFolder] = React.useState(false);

  // Contextual Upload modal
  const [uploadOpen, setUploadOpen] = React.useState(false);
  const [uploadDest, setUploadDest] = React.useState<
    "customer" | "lead" | "project" | "property" | "company" | "financial_proof" | "personal"
  >("company");
  const [uploadWsId, setUploadWsId] = React.useState("");
  const [uploadRecordId, setUploadRecordId] = React.useState("");
  const [uploadFolderId, setUploadFolderId] = React.useState("");
  const [uploadDocCategory, setUploadDocCategory] =
    React.useState<DocumentCategory>("other");
  const [uploadFiles, setUploadFiles] = React.useState<File[]>([]);
  const [uploading, setUploading] = React.useState(false);
  const [uploadErr, setUploadErr] = React.useState<string | null>(null);

  // Unsorted classification modal
  const [classifyDoc, setClassifyDoc] =
    React.useState<DocumentMetadataRecord | null>(null);
  const [classifySection, setClassifySection] =
    React.useState<DocumentSection>("company");
  const [classifyTargetId, setClassifyTargetId] = React.useState("");
  const [classifying, setClassifying] = React.useState(false);

  const wsMap = React.useMemo(
    () => new Map(workspaces.map((w) => [w.id, w])),
    [workspaces],
  );
  const scopeSet = React.useMemo(
    () => new Set(scopedWorkspaceIds),
    [scopedWorkspaceIds],
  );

  const scopedDocs = React.useMemo(
    () => documents.filter((d) => scopeSet.has(d.workspaceId)),
    [documents, scopeSet],
  );

  const counts = React.useMemo(() => {
    const map: Record<Exclude<DmsSectionView, "home" | "all">, number> = {
      personal: 0,
      customer: 0,
      lead: 0,
      project: 0,
      property: 0,
      company: 0,
      financial_proof: 0,
      unsorted: 0,
    };
    for (const d of scopedDocs) {
      const wsKind = wsMap.get(d.workspaceId)?.kind;
      const kind = wsKind === "personal" ? "personal" : "company";
      for (const k of Object.keys(map) as (keyof typeof map)[]) {
        if (documentMatchesSection(d, k, kind)) {
          map[k] += 1;
        }
      }
    }
    return map;
  }, [scopedDocs, wsMap]);

  const filteredDocs = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return scopedDocs.filter((d) => {
      if (section !== "home" && section !== "all") {
        const wsKind = wsMap.get(d.workspaceId)?.kind;
        const kind = wsKind === "personal" ? "personal" : "company";
        if (!documentMatchesSection(d, section, kind)) return false;
      }
      if (section === "project" && selectedProjectId && d.projectId !== selectedProjectId) {
        return false;
      }
      if (section === "property" && selectedPropertyId && d.propertyId !== selectedPropertyId) {
        return false;
      }
      if (section === "customer" && selectedPersonId && d.personId !== selectedPersonId) {
        return false;
      }
      if (section === "lead" && selectedLeadId && d.leadId !== selectedLeadId) {
        return false;
      }
      if (!q) return true;
      return (
        d.title.toLowerCase().includes(q) ||
        d.fileName.toLowerCase().includes(q) ||
        (d.personName ?? "").toLowerCase().includes(q) ||
        (d.projectName ?? "").toLowerCase().includes(q) ||
        (d.propertyName ?? "").toLowerCase().includes(q)
      );
    });
  }, [
    scopedDocs,
    section,
    search,
    selectedProjectId,
    selectedPropertyId,
    selectedPersonId,
    selectedLeadId,
    wsMap,
  ]);

  const recentAccessedDocs = React.useMemo(
    () =>
      [...scopedDocs]
        .filter((d) => Boolean(d.lastAccessedAt))
        .sort(
          (a, b) =>
            Date.parse(b.lastAccessedAt ?? "") -
            Date.parse(a.lastAccessedAt ?? ""),
        )
        .slice(0, 4),
    [scopedDocs],
  );

  const destinations: {
    id: DmsSectionView;
    label: string;
    count: number;
    icon: React.ReactNode;
    tone: string;
  }[] = [
    {
      id: "personal",
      label: "My Personal",
      count: counts.personal,
      icon: <User className="h-4 w-4" />,
      tone: MODULE_ICON_TONES.personal,
    },
    {
      id: "customer",
      label: "Customers",
      count: counts.customer,
      icon: <Users className="h-4 w-4" />,
      tone: MODULE_ICON_TONES.people,
    },
    {
      id: "lead",
      label: "Leads",
      count: counts.lead,
      icon: <Target className="h-4 w-4" />,
      tone: MODULE_ICON_TONES.leads,
    },
    {
      id: "project",
      label: "Projects",
      count: counts.project,
      icon: <FolderKanban className="h-4 w-4" />,
      tone: MODULE_ICON_TONES.projects,
    },
    {
      id: "property",
      label: "Properties",
      count: counts.property,
      icon: <Landmark className="h-4 w-4" />,
      tone: MODULE_ICON_TONES.companies,
    },
    {
      id: "company",
      label: "Companies",
      count: counts.company,
      icon: <Building2 className="h-4 w-4" />,
      tone: MODULE_ICON_TONES.companies,
    },
    {
      id: "financial_proof",
      label: "Financial Proofs",
      count: counts.financial_proof,
      icon: <ReceiptIndianRupee className="h-4 w-4" />,
      tone: MODULE_ICON_TONES.moneyIn,
    },
    {
      id: "unsorted",
      label: "Unsorted",
      count: counts.unsorted,
      icon: <Inbox className="h-4 w-4" />,
      tone: MODULE_ICON_TONES.documents,
    },
    {
      id: "all",
      label: "All Documents",
      count: scopedDocs.length,
      icon: <Layers className="h-4 w-4" />,
      tone: MODULE_ICON_TONES.overview,
    },
  ];

  function openContextualUpload(
    defaultDest: typeof uploadDest = section === "home" || section === "all" || section === "unsorted"
      ? "company"
      : section,
  ) {
    const companyWs =
      workspaces.find(
        (w) =>
          w.kind === "company" &&
          (activeWorkspace.kind === "consolidated" || w.id === activeWorkspace.id),
      ) ?? workspaces.find((w) => w.kind === "company");
    const personalWs = workspaces.find((w) => w.kind === "personal");
    setUploadDest(defaultDest);
    setUploadWsId(
      defaultDest === "personal"
        ? (personalWs?.id ?? companyWs?.id ?? "")
        : (companyWs?.id ?? personalWs?.id ?? ""),
    );
    setUploadRecordId("");
    setUploadFolderId("");
    setUploadDocCategory("other");
    setUploadFiles([]);
    setUploadErr(null);
    setUploadOpen(true);
  }

  async function handleContextualUpload(e: React.FormEvent) {
    e.preventDefault();
    if (uploading || uploadFiles.length === 0 || !uploadWsId) return;
    setUploading(true);
    setUploadErr(null);

    for (const file of uploadFiles) {
      const res = await uploadDocumentToR2Client({
        workspaceId: uploadWsId,
        category: uploadDocCategory,
        title: file.name.replace(/\.[^.]+$/, ""),
        file,
        personId: uploadDest === "customer" ? uploadRecordId || null : null,
        leadId: uploadDest === "lead" ? uploadRecordId || null : null,
        projectId: uploadDest === "project" ? uploadRecordId || null : null,
        propertyId: uploadDest === "property" ? uploadRecordId || null : null,
        transactionId:
          uploadDest === "financial_proof" ? uploadRecordId || null : null,
        projectFolderId:
          uploadDest === "project" ? uploadFolderId || null : null,
        docSection: uploadDest,
        isPersonalVault: uploadDest === "personal",
      });
      if (!res.ok) {
        setUploading(false);
        setUploadErr(res.error ?? `Failed uploading ${file.name}`);
        return;
      }
    }

    setUploading(false);
    setUploadOpen(false);
    router.refresh();
  }

  async function handleCreateProjectFolder(e: React.FormEvent) {
    e.preventDefault();
    if (creatingFolder || !selectedProjectId || !folderName.trim()) return;
    const proj = projects.find((p) => p.id === selectedProjectId);
    if (!proj) return;
    setCreatingFolder(true);
    await createProjectFolderAction({
      workspaceId: proj.workspaceId,
      projectId: proj.id,
      name: folderName.trim(),
    });
    setCreatingFolder(false);
    setFolderName("");
    router.refresh();
  }

  async function handleClassifySubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!classifyDoc || classifying) return;
    setClassifying(true);
    await classifyUnsortedDocumentAction({
      workspaceId: classifyDoc.workspaceId,
      documentId: classifyDoc.id,
      docSection: classifySection,
      personId: classifySection === "customer" ? classifyTargetId || null : null,
      leadId: classifySection === "lead" ? classifyTargetId || null : null,
      projectId: classifySection === "project" ? classifyTargetId || null : null,
      propertyId:
        classifySection === "property" ? classifyTargetId || null : null,
      transactionId:
        classifySection === "financial_proof" ? classifyTargetId || null : null,
      isPersonalVault: classifySection === "personal",
    });
    setClassifying(false);
    setClassifyDoc(null);
    router.refresh();
  }

  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? null;
  const activeProjectFolders = projectFolders.filter(
    (f) => f.projectId === selectedProjectId,
  );
  const activeProjectProperties = properties.filter(
    (pr) => pr.projectId === selectedProjectId,
  );

  return (
    <div className="space-y-5">
      {/* Header & Contextual Upload Trigger */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-[var(--foreground)]">
            Structured Documents &amp; Libraries
          </h2>
          <p className="text-xs text-[var(--muted-foreground)]">
            Separated Personal, Customers, Leads, Projects, Properties, Companies, and Transaction Proofs.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/properties"
            className="inline-flex h-8 items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--surface-subtle)]"
          >
            <Landmark className="h-3.5 w-3.5 text-[var(--primary)]" />
            Properties Hub
          </Link>
          {r2Configured && (
            <Button
              type="button"
              size="sm"
              onClick={() => openContextualUpload()}
            >
              <UploadCloud className="h-3.5 w-3.5" />
              Contextual Upload
            </Button>
          )}
        </div>
      </div>

      {/* Main-level Destinations Grid */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        {destinations.map((dest) => {
          const active = section === dest.id;
          return (
            <button
              key={dest.id}
              type="button"
              onClick={() => setSection(dest.id)}
              className={cn(
                "flex items-center justify-between gap-2 rounded-xl border p-3 text-left transition-all cursor-pointer",
                active
                  ? "border-[var(--primary)] bg-[var(--primary)]/8 ring-1 ring-[var(--primary)]/30"
                  : "border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-subtle)]/60",
              )}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                    dest.tone,
                  )}
                >
                  {dest.icon}
                </div>
                <span className="truncate text-xs font-semibold text-[var(--foreground)]">
                  {dest.label}
                </span>
              </div>
              <Badge variant={active ? "info" : "neutral"} className="tabular-nums">
                {dest.count}
              </Badge>
            </button>
          );
        })}
      </div>

      {/* Search & Section Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search documents by title, filename, customer, project, or property..."
            className="pl-8 text-xs"
          />
        </div>
        {section !== "home" && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setSection("home");
              setSelectedProjectId("");
              setSelectedPropertyId("");
              setSelectedPersonId("");
              setSelectedLeadId("");
            }}
          >
            Back to Home
          </Button>
        )}
      </div>

      {/* Home Overview Landing */}
      {section === "home" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Clock className="h-4 w-4 text-[var(--primary)]" />
                Recent Uploads ({Math.min(5, scopedDocs.length)})
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-3 divide-y divide-[var(--border)] text-xs">
              {scopedDocs.slice(0, 5).map((doc) => (
                <div
                  key={doc.id}
                  className="flex items-center justify-between gap-2 py-2"
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{doc.title}</div>
                    <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                      {doc.workspaceName} · {formatDate(doc.createdAt)}
                    </div>
                  </div>
                  <a
                    href={`/api/documents/${doc.id}/content`}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() =>
                      void touchDocumentAccessedAction(doc.id, doc.workspaceId)
                    }
                    className="shrink-0 font-medium text-[var(--primary)] hover:underline"
                  >
                    Open
                  </a>
                </div>
              ))}
              {scopedDocs.length === 0 && (
                <p className="py-3 text-[var(--muted-foreground)]">
                  No documents uploaded yet.
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Landmark className="h-4 w-4 text-[var(--primary)]" />
                Recent Properties &amp; Projects
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-3 space-y-2 text-xs">
              {properties.slice(0, 3).map((pr) => (
                <Link
                  key={pr.id}
                  href={`/properties/${pr.id}`}
                  className="flex items-center justify-between rounded-lg border border-[var(--border)] px-3 py-2 hover:bg-[var(--surface-subtle)]/50"
                >
                  <span className="font-semibold">{pr.name}</span>
                  <Badge variant="outline">Property</Badge>
                </Link>
              ))}
              {projects.slice(0, 3).map((pj) => (
                <button
                  key={pj.id}
                  type="button"
                  onClick={() => {
                    setSection("project");
                    setSelectedProjectId(pj.id);
                  }}
                  className="flex w-full items-center justify-between rounded-lg border border-[var(--border)] px-3 py-2 text-left hover:bg-[var(--surface-subtle)]/50 cursor-pointer"
                >
                  <span className="font-semibold">{pj.name}</span>
                  <Badge variant="neutral">Project</Badge>
                </button>
              ))}
              {recentAccessedDocs.length > 0 && (
                <div className="pt-2 text-[11px] text-[var(--muted-foreground)]">
                  Recently accessed:{" "}
                  {recentAccessedDocs.map((d) => d.title).join(", ")}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Projects Library Section */}
      {section === "project" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {projects.map((proj) => {
              const selected = proj.id === selectedProjectId;
              const propsCount = properties.filter(
                (p) => p.projectId === proj.id,
              ).length;
              return (
                <button
                  key={proj.id}
                  type="button"
                  onClick={() => setSelectedProjectId(proj.id)}
                  className={cn(
                    "rounded-xl border p-4 text-left transition-colors cursor-pointer",
                    selected
                      ? "border-[var(--primary)] bg-[var(--primary)]/8"
                      : "border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-subtle)]/50",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm">{proj.name}</span>
                    <Badge variant="outline" className="capitalize">
                      {proj.status}
                    </Badge>
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--muted-foreground)]">
                    {wsMap.get(proj.workspaceId)?.name ?? "Company"} ·{" "}
                    {propsCount} associated{" "}
                    {propsCount === 1 ? "property" : "properties"}
                  </div>
                </button>
              );
            })}
          </div>

          {activeProject && (
            <Card className="p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold">{activeProject.name}</h3>
                  {activeProject.description && (
                    <p className="text-[var(--muted-foreground)]">
                      {activeProject.description}
                    </p>
                  )}
                </div>
                <form
                  onSubmit={handleCreateProjectFolder}
                  className="flex items-center gap-2"
                >
                  <Input
                    value={folderName}
                    onChange={(e) => setFolderName(e.target.value)}
                    placeholder="New folder name..."
                    className="h-8 w-40 text-xs"
                  />
                  <Button type="submit" size="sm" disabled={creatingFolder}>
                    <FolderPlus className="h-3.5 w-3.5" />
                    Add Folder
                  </Button>
                </form>
              </div>
              {activeProjectFolders.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {activeProjectFolders.map((f) => (
                    <Badge key={f.id} variant="neutral">
                      {f.name}
                    </Badge>
                  ))}
                </div>
              )}
              {activeProjectProperties.length > 0 && (
                <div className="space-y-1">
                  <div className="font-medium text-[var(--muted-foreground)]">
                    Associated Properties (click to open Land Finance &amp; Property Docs):
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {activeProjectProperties.map((pr) => (
                      <Link
                        key={pr.id}
                        href={`/properties/${pr.id}`}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1 font-medium hover:border-[var(--primary)]"
                      >
                        <Landmark className="h-3 w-3 text-[var(--primary)]" />
                        {pr.name}
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {/* Properties Central Library Header */}
      {section === "property" && (
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedPropertyId}
            onChange={(e) => setSelectedPropertyId(e.target.value)}
            className="h-9 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3 text-xs"
          >
            <option value="">All Properties ({properties.length})</option>
            {properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.workspaceName})
              </option>
            ))}
          </select>
          {selectedPropertyId && (
            <Link
              href={`/properties/${selectedPropertyId}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-[var(--primary)] px-3 text-xs font-semibold text-white"
            >
              Open Property &amp; Land Finance
            </Link>
          )}
        </div>
      )}

      {/* Customer & Lead Sub-filters */}
      {section === "customer" && people.length > 0 && (
        <select
          value={selectedPersonId}
          onChange={(e) => setSelectedPersonId(e.target.value)}
          className="h-9 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3 text-xs"
        >
          <option value="">All Customers / Contacts</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.fullName}
            </option>
          ))}
        </select>
      )}
      {section === "lead" && leads.length > 0 && (
        <select
          value={selectedLeadId}
          onChange={(e) => setSelectedLeadId(e.target.value)}
          className="h-9 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3 text-xs"
        >
          <option value="">All Leads</option>
          {leads.map((l) => (
            <option key={l.id} value={l.id}>
              {l.leadName}
            </option>
          ))}
        </select>
      )}

      {/* Filtered Document Results (Section Views) */}
      {section !== "home" && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filteredDocs.map((doc) => (
            <Card key={doc.id} className="p-4 text-xs space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="h-4 w-4 shrink-0 text-[var(--primary)]" />
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{doc.title}</div>
                    <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                      {doc.fileName}
                    </div>
                  </div>
                </div>
                <Badge variant="outline" className="shrink-0">
                  {doc.category.replace(/_/g, " ")}
                </Badge>
              </div>
              <div className="text-[11px] text-[var(--muted-foreground)] space-y-0.5">
                <div>{doc.workspaceName} · {formatDate(doc.createdAt)}</div>
                {doc.transactionId && (
                  <div>
                    Transaction:{" "}
                    <Link
                      href={`/money/${doc.transactionId}`}
                      className="font-medium text-[var(--primary)] hover:underline"
                    >
                      {doc.transactionPurpose ?? "View Money Entry"}
                    </Link>
                  </div>
                )}
                {doc.propertyId && (
                  <div>
                    Property:{" "}
                    <Link
                      href={`/properties/${doc.propertyId}`}
                      className="font-medium text-[var(--primary)] hover:underline"
                    >
                      {doc.propertyName ?? "Open Property"}
                    </Link>
                  </div>
                )}
                {doc.leadId && <div>Lead ID: {doc.leadName ?? doc.leadId.slice(0, 8)}</div>}
                {doc.personName && <div>Customer: {doc.personName}</div>}
              </div>
              <div className="flex items-center justify-between pt-1 border-t border-[var(--border)]">
                <a
                  href={`/api/documents/${doc.id}/content`}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() =>
                    void touchDocumentAccessedAction(doc.id, doc.workspaceId)
                  }
                  className="font-medium text-[var(--primary)] hover:underline"
                >
                  Open File
                </a>
                {section === "unsorted" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setClassifyDoc(doc);
                      setClassifySection("company");
                      setClassifyTargetId("");
                    }}
                  >
                    <FileCheck2 className="h-3 w-3" />
                    Classify
                  </Button>
                )}
              </div>
            </Card>
          ))}
          {filteredDocs.length === 0 && (
            <div className="col-span-full rounded-xl border border-dashed border-[var(--border)] p-6 text-center text-xs text-[var(--muted-foreground)]">
              No matching documents in this section.
            </div>
          )}
        </div>
      )}

      {/* Contextual Upload Dialog */}
      <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
        <DialogContent className="max-w-lg max-h-[92dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Contextual Document Upload</DialogTitle>
            <DialogDescription>
              Choose the destination, target record, document type, and files. Business documents never default to My Personal.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleContextualUpload} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium">1. Destination *</label>
                <select
                  value={uploadDest}
                  onChange={(e) => {
                    const next = e.target.value as typeof uploadDest;
                    setUploadDest(next);
                    setUploadRecordId("");
                    setUploadFolderId("");
                  }}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="company">Company</option>
                  <option value="property">Property</option>
                  <option value="project">Project</option>
                  <option value="customer">Customer</option>
                  <option value="lead">Lead</option>
                  <option value="financial_proof">Financial Proof (Money)</option>
                  <option value="personal">My Personal</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium">Workspace *</label>
                <select
                  value={uploadWsId}
                  onChange={(e) => {
                    setUploadWsId(e.target.value);
                    setUploadRecordId("");
                  }}
                  className={SELECT_CONTROL_CLASS}
                >
                  {workspaces
                    .filter((w) => w.kind !== "consolidated")
                    .map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.kind})
                      </option>
                    ))}
                </select>
              </div>
            </div>

            {uploadDest !== "personal" && uploadDest !== "company" && (
              <div>
                <label className="mb-1 block font-medium">2. Relevant Record *</label>
                <select
                  required
                  value={uploadRecordId}
                  onChange={(e) => setUploadRecordId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="">Select {uploadDest.replace("_", " ")}...</option>
                  {uploadDest === "property" &&
                    properties
                      .filter((p) => p.workspaceId === uploadWsId)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  {uploadDest === "project" &&
                    projects
                      .filter((p) => p.workspaceId === uploadWsId)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  {uploadDest === "customer" &&
                    people
                      .filter((p) => p.workspaceId === uploadWsId)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.fullName}
                        </option>
                      ))}
                  {uploadDest === "lead" &&
                    leads
                      .filter((l) => l.workspaceId === uploadWsId)
                      .map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.leadName}
                        </option>
                      ))}
                  {uploadDest === "financial_proof" &&
                    transactions
                      .filter((t) => t.workspaceId === uploadWsId)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.purpose} (₹{t.amount})
                        </option>
                      ))}
                </select>
              </div>
            )}

            {uploadDest === "project" &&
              uploadRecordId &&
              projectFolders.some((f) => f.projectId === uploadRecordId) && (
                <div>
                  <label className="mb-1 block font-medium">
                    Project Folder (optional)
                  </label>
                  <select
                    value={uploadFolderId}
                    onChange={(e) => setUploadFolderId(e.target.value)}
                    className={SELECT_CONTROL_CLASS}
                  >
                    <option value="">Root of Project</option>
                    {projectFolders
                      .filter((f) => f.projectId === uploadRecordId)
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                  </select>
                </div>
              )}

            <div>
              <label className="mb-1 block font-medium">3. Document Type</label>
              <select
                value={uploadDocCategory}
                onChange={(e) =>
                  setUploadDocCategory(e.target.value as DocumentCategory)
                }
                className={SELECT_CONTROL_CLASS}
              >
                <option value="property_documents">Property Paperwork</option>
                <option value="agreements">Agreements / KYC</option>
                <option value="contracts">Contracts / Proposals</option>
                <option value="project_photos">Photographs / Site Visit</option>
                <option value="payment_proofs">Payment Proof</option>
                <option value="audio_notes">Voice Recording</option>
                <option value="invoices">Invoices</option>
                <option value="bills">Bills</option>
                <option value="receipts">Receipts</option>
                <option value="gst_documents">GST Documents</option>
                <option value="other">Other</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block font-medium">
                4. File(s) * (supports multiple)
              </label>
              <input
                type="file"
                multiple
                required
                onChange={(e) =>
                  setUploadFiles(Array.from(e.target.files ?? []))
                }
                className="block w-full text-xs text-[var(--muted-foreground)]"
              />
            </div>

            {uploadErr && (
              <p className="rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {uploadErr}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setUploadOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={uploading || uploadFiles.length === 0}
              >
                {uploading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Uploading...
                  </>
                ) : (
                  <>
                    <Plus className="h-3.5 w-3.5" />
                    Upload {uploadFiles.length || ""} File(s)
                  </>
                )}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Unsorted Classification Modal */}
      <Dialog
        open={Boolean(classifyDoc)}
        onOpenChange={(open) => {
          if (!open) setClassifyDoc(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Classify Document</DialogTitle>
            <DialogDescription>
              Assign <strong>{classifyDoc?.title}</strong> without changing its stored file.
            </DialogDescription>
          </DialogHeader>
          {classifyDoc && (
            <form onSubmit={handleClassifySubmit} className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-medium">Destination</label>
                <select
                  value={classifySection}
                  onChange={(e) => {
                    setClassifySection(e.target.value as DocumentSection);
                    setClassifyTargetId("");
                  }}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="company">Company</option>
                  <option value="property">Property</option>
                  <option value="project">Project</option>
                  <option value="customer">Customer</option>
                  <option value="lead">Lead</option>
                  <option value="financial_proof">Financial Proof</option>
                  <option value="personal">My Personal</option>
                </select>
              </div>
              {classifySection !== "company" && classifySection !== "personal" && (
                <div>
                  <label className="mb-1 block font-medium">Target Record</label>
                  <select
                    value={classifyTargetId}
                    onChange={(e) => setClassifyTargetId(e.target.value)}
                    className={SELECT_CONTROL_CLASS}
                  >
                    <option value="">Select...</option>
                    {classifySection === "property" &&
                      properties
                        .filter((p) => p.workspaceId === classifyDoc.workspaceId)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    {classifySection === "project" &&
                      projects
                        .filter((p) => p.workspaceId === classifyDoc.workspaceId)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    {classifySection === "customer" &&
                      people
                        .filter((p) => p.workspaceId === classifyDoc.workspaceId)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.fullName}
                          </option>
                        ))}
                    {classifySection === "lead" &&
                      leads
                        .filter((l) => l.workspaceId === classifyDoc.workspaceId)
                        .map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.leadName}
                          </option>
                        ))}
                    {classifySection === "financial_proof" &&
                      transactions
                        .filter((t) => t.workspaceId === classifyDoc.workspaceId)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.purpose} (₹{t.amount})
                          </option>
                        ))}
                  </select>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setClassifyDoc(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={classifying}>
                  {classifying ? "Saving..." : "Save Classification"}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
