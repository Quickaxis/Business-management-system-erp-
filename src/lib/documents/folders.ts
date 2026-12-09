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
  audio: ["Lead Voice Notes", "Call Recordings", "Other Audio"],
  payment_proof: ["Other Payment Screenshots", "Linked Transactions"],
  other: ["Unsorted", "General"],
  collection: [],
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
    (target.projectId ?? null) !== (folder.projectId ?? null) ||
    (target.propertyId ?? null) !== (folder.propertyId ?? null) ||
    (target.collectionId ?? null) !== (folder.collectionId ?? null)
  ) {
    return {
      ok: false,
      reason:
        "Cannot move a folder into a different project, property, collection, or vault scope.",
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
    "workspaceId" | "projectId" | "propertyId" | "collectionId"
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
  if (
    targetFolder.scopeType === "collection" &&
    doc.collectionId &&
    doc.collectionId !== targetFolder.collectionId
  ) {
    return {
      ok: false,
      reason: "Cannot move a document belonging to another collection.",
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

/**
 * Collects `rootFolderId` and all descendant subfolder IDs safely (cycle-guarded).
 */
export function collectDescendantFolderIds(
  folders: readonly Pick<DocumentFolderRecord, "id" | "parentFolderId">[],
  rootFolderId: string,
): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const f of folders) {
    if (!f.parentFolderId) continue;
    const list = childrenByParent.get(f.parentFolderId) ?? [];
    list.push(f.id);
    childrenByParent.set(f.parentFolderId, list);
  }

  const result: string[] = [];
  const seen = new Set<string>();
  const queue: string[] = [rootFolderId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    result.push(cur);
    const children = childrenByParent.get(cur) ?? [];
    for (const childId of children) {
      if (!seen.has(childId)) queue.push(childId);
    }
  }
  return result;
}

export function getFolderHierarchyStats(
  folders: readonly Pick<DocumentFolderRecord, "id" | "parentFolderId">[],
  documents: readonly Pick<DocumentMetadataRecord, "folderId">[],
  folderId: string,
): { nestedFolderCount: number; containedFileCount: number } {
  const allIds = collectDescendantFolderIds(folders, folderId);
  const idSet = new Set(allIds);
  const nestedFolderCount = Math.max(0, allIds.length - 1);
  const containedFileCount = documents.filter(
    (d) => d.folderId && idSet.has(d.folderId),
  ).length;
  return { nestedFolderCount, containedFileCount };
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

export type PrimaryVaultBucket =
  | "payment_proof"
  | "audio"
  | "property"
  | "project"
  | "personal"
  | "collection"
  | "company"
  | "other";

export function isPaymentProofDocument(
  doc: Pick<
    DocumentMetadataRecord,
    "id" | "category" | "transactionId" | "docSection"
  >,
  scanJobDocumentIds?: ReadonlySet<string>,
): boolean {
  return (
    Boolean(doc.transactionId) ||
    doc.category === "payment_proofs" ||
    doc.docSection === "financial_proof" ||
    Boolean(scanJobDocumentIds?.has(doc.id))
  );
}

export function isAudioVaultDocument(
  doc: Pick<DocumentMetadataRecord, "category" | "mimeType" | "leadId">,
): boolean {
  return (
    doc.category === "audio_notes" ||
    (doc.mimeType?.startsWith("audio/") ?? false)
  );
}

/**
 * Classifies a document into its single primary vault destination strictly by
 * verified source relationships so collection counts never double-count or
 * leak payment screenshots / lead voice notes / unverified files into My Personal.
 */
export function classifyPrimaryVault(
  doc: Pick<
    DocumentMetadataRecord,
    | "id"
    | "workspaceId"
    | "category"
    | "transactionId"
    | "leadId"
    | "personId"
    | "projectId"
    | "propertyId"
    | "collectionId"
    | "docSection"
    | "isPersonalVault"
    | "mimeType"
  >,
  scanJobDocumentIds: ReadonlySet<string> = new Set(),
  companyWorkspaceIds: ReadonlySet<string> = new Set(),
): PrimaryVaultBucket {
  if (isPaymentProofDocument(doc, scanJobDocumentIds)) {
    return "payment_proof";
  }
  if (isAudioVaultDocument(doc)) {
    return "audio";
  }
  if (
    Boolean(doc.propertyId) ||
    doc.category === "property_documents" ||
    doc.docSection === "property"
  ) {
    return "property";
  }
  if (Boolean(doc.projectId) || doc.docSection === "project") {
    return "project";
  }
  if (Boolean(doc.collectionId)) {
    return "collection";
  }
  if (
    (doc.isPersonalVault === true || doc.docSection === "personal") &&
    !doc.personId &&
    !doc.leadId
  ) {
    return "personal";
  }
  if (
    companyWorkspaceIds.has(doc.workspaceId) ||
    Boolean(doc.personId) ||
    Boolean(doc.leadId) ||
    doc.docSection === "company"
  ) {
    return "company";
  }
  return "other";
}

export function isStrictlyPersonalDocument(
  doc: Pick<
    DocumentMetadataRecord,
    | "id"
    | "workspaceId"
    | "category"
    | "transactionId"
    | "leadId"
    | "personId"
    | "projectId"
    | "propertyId"
    | "collectionId"
    | "docSection"
    | "isPersonalVault"
    | "mimeType"
  >,
  personalWorkspaceIds: ReadonlySet<string>,
  scanJobDocumentIds: ReadonlySet<string> = new Set(),
): boolean {
  if (isPaymentProofDocument(doc, scanJobDocumentIds)) return false;
  if (isAudioVaultDocument(doc)) return false;
  if (doc.personId || doc.leadId || doc.projectId || doc.propertyId || doc.collectionId) {
    return false;
  }
  if (doc.category === "property_documents") return false;
  if (doc.docSection === "unsorted" || doc.docSection === "company") {
    return false;
  }
  if (doc.isPersonalVault === true || doc.docSection === "personal") {
    return true;
  }
  // Never dump uncertain "other" files into My Personal unless explicitly verified
  if (doc.category === "other") return false;
  return personalWorkspaceIds.has(doc.workspaceId);
}
