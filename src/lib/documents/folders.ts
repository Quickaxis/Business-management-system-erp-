import type {
  DocumentFolderRecord,
  DocumentFolderScopeType,
  DocumentMetadataRecord,
} from "../../types/workspace.ts";

export const STARTER_FOLDERS_BY_SCOPE: Record<
  DocumentFolderScopeType,
  readonly string[]
> = {
  personal: [
    "Identity Documents",
    "Banking",
    "Education",
    "Legal Documents",
    "Insurance",
    "Other",
  ],
  company: [
    "Finance",
    "Owners",
    "Customers",
    "Legal",
    "Employees",
    "Other",
  ],
  project: [
    "Finance",
    "Owners",
    "Customers",
    "Legal Documents",
    "Land Records",
    "Site Photos",
    "Other",
  ],
  property: [
    "Title & Registry",
    "Tax & Approvals",
    "Site Photos",
    "Agreements",
    "Other",
  ],
};

/**
 * Returns true if setting `newParentId` on `folderId` would create a cycle
 * (including moving a folder into itself or any of its descendants).
 */
export function wouldCreateFolderCycle(
  folders: readonly Pick<DocumentFolderRecord, "id" | "parentFolderId">[],
  folderId: string,
  newParentId: string | null,
): boolean {
  if (!newParentId) return false;
  if (newParentId === folderId) return true;

  const parentMap = new Map<string, string | null>();
  for (const f of folders) {
    parentMap.set(f.id, f.parentFolderId);
  }

  const visited = new Set<string>();
  let cur: string | null = newParentId;
  while (cur) {
    if (cur === folderId) return true;
    if (visited.has(cur)) return true;
    visited.add(cur);
    cur = parentMap.get(cur) ?? null;
  }
  return false;
}

export function validateFolderMove(
  folders: readonly DocumentFolderRecord[],
  folderId: string,
  targetParentId: string | null,
): { ok: true } | { ok: false; reason: string } {
  const folder = folders.find((f) => f.id === folderId);
  if (!folder) {
    return { ok: false, reason: "Folder not found." };
  }
  if (!targetParentId) {
    return { ok: true };
  }
  const target = folders.find((f) => f.id === targetParentId);
  if (!target) {
    return { ok: false, reason: "Destination folder not found." };
  }
  if (target.workspaceId !== folder.workspaceId) {
    return {
      ok: false,
      reason: "Cannot move a folder across different workspaces or companies.",
    };
  }
  if (
    target.scopeType !== folder.scopeType ||
    target.projectId !== folder.projectId ||
    target.propertyId !== folder.propertyId
  ) {
    return {
      ok: false,
      reason:
        "Cannot move a folder into a different project, property, or vault scope.",
    };
  }
  if (wouldCreateFolderCycle(folders, folderId, targetParentId)) {
    return {
      ok: false,
      reason: "Cannot move a folder into itself or one of its subfolders.",
    };
  }
  return { ok: true };
}

export function validateDocumentMoveToFolder(
  doc: Pick<
    DocumentMetadataRecord,
    "workspaceId" | "projectId" | "propertyId"
  >,
  targetFolder: DocumentFolderRecord | null,
): { ok: true } | { ok: false; reason: string } {
  if (!targetFolder) return { ok: true };
  if (targetFolder.workspaceId !== doc.workspaceId) {
    return {
      ok: false,
      reason: "Cannot move a document to a different workspace or company.",
    };
  }
  if (
    targetFolder.scopeType === "project" &&
    doc.projectId &&
    doc.projectId !== targetFolder.projectId
  ) {
    return {
      ok: false,
      reason: "Cannot move a document belonging to another project.",
    };
  }
  if (
    targetFolder.scopeType === "property" &&
    doc.propertyId &&
    doc.propertyId !== targetFolder.propertyId
  ) {
    return {
      ok: false,
      reason: "Cannot move a document belonging to another property.",
    };
  }
  return { ok: true };
}

export function canDeleteFolder(
  folders: readonly Pick<DocumentFolderRecord, "id" | "parentFolderId">[],
  documents: readonly Pick<DocumentMetadataRecord, "folderId">[],
  folderId: string,
): { ok: true } | { ok: false; reason: string } {
  if (folders.some((f) => f.parentFolderId === folderId)) {
    return {
      ok: false,
      reason: "This folder contains subfolders. Move or delete subfolders first.",
    };
  }
  if (documents.some((d) => d.folderId === folderId)) {
    return {
      ok: false,
      reason: "This folder contains files. Move or delete files first.",
    };
  }
  return { ok: true };
}

export function getFolderBreadcrumbs(
  folders: readonly DocumentFolderRecord[],
  currentFolderId: string | null,
): DocumentFolderRecord[] {
  if (!currentFolderId) return [];
  const byId = new Map(folders.map((f) => [f.id, f]));
  const chain: DocumentFolderRecord[] = [];
  const seen = new Set<string>();
  let cur: string | null = currentFolderId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const f = byId.get(cur);
    if (!f) break;
    chain.unshift(f);
    cur = f.parentFolderId;
  }
  return chain;
}

/**
 * Classifies a document into its primary top-level collection strictly by
 * verified source relationships (never defaulting lead voice notes, customer docs,
 * or payment proofs into Personal).
 */
export function isStrictlyPersonalDocument(
  doc: Pick<
    DocumentMetadataRecord,
    | "workspaceId"
    | "category"
    | "transactionId"
    | "leadId"
    | "personId"
    | "projectId"
    | "propertyId"
    | "docSection"
    | "isPersonalVault"
  >,
  personalWorkspaceIds: ReadonlySet<string>,
): boolean {
  if (doc.transactionId) return false;
  if (doc.leadId || doc.category === "audio_notes") return false;
  if (doc.personId || doc.projectId || doc.propertyId) return false;
  if (doc.docSection && doc.docSection !== "personal") return false;
  if (doc.isPersonalVault || doc.docSection === "personal") return true;
  // Legacy personal workspace docs without business links: allow only if in personal workspace
  return personalWorkspaceIds.has(doc.workspaceId);
}

export function isAudioVaultDocument(
  doc: Pick<DocumentMetadataRecord, "category" | "mimeType" | "leadId">,
): boolean {
  return (
    doc.category === "audio_notes" ||
    Boolean(doc.leadId) && (doc.mimeType?.startsWith("audio/") ?? false) ||
    (doc.mimeType?.startsWith("audio/") ?? false)
  );
}

export function isPaymentProofDocument(
  doc: Pick<DocumentMetadataRecord, "category" | "transactionId" | "docSection">,
): boolean {
  return (
    Boolean(doc.transactionId) ||
    doc.category === "payment_proofs" ||
    doc.docSection === "financial_proof"
  );
}
