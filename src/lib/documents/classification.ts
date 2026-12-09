import type {
  DocumentMetadataRecord,
  DocumentSection,
} from "../../types/workspace.ts";

export interface ClassifiableDocumentInput {
  id: string;
  workspaceKind?: "company" | "personal" | "consolidated";
  docSection?: DocumentSection | null;
  isPersonalVault?: boolean;
  transactionId: string | null;
  leadId?: string | null;
  propertyId?: string | null;
  projectId: string | null;
  personId: string | null;
}

/**
 * Resolves a document's canonical library section strictly from verified
 * foreign keys or explicit personal-vault opt-in.
 * - Never defaults lead voice notes or ambiguous records to My Personal.
 * - Financial proofs always resolve to "financial_proof" when linked to a transaction.
 */
export function resolveDocumentSection(
  doc: ClassifiableDocumentInput,
): DocumentSection {
  if (doc.transactionId) {
    return "financial_proof";
  }
  if (doc.leadId) {
    return "lead";
  }
  if (doc.propertyId) {
    return "property";
  }
  if (doc.projectId) {
    return "project";
  }
  if (doc.personId) {
    return "customer";
  }
  if (doc.isPersonalVault || doc.docSection === "personal") {
    return "personal";
  }
  if (doc.docSection === "company") {
    return "company";
  }
  return "unsorted";
}

export function documentMatchesSection(
  doc: DocumentMetadataRecord,
  section: DocumentSection,
  workspaceKind?: "company" | "personal",
): boolean {
  const associations = doc.associations ?? [];
  if (associations.some((a) => a.contextType === section)) {
    return true;
  }
  const primary = resolveDocumentSection({
    id: doc.id,
    workspaceKind,
    docSection: doc.docSection ?? null,
    isPersonalVault: doc.isPersonalVault,
    transactionId: doc.transactionId,
    leadId: doc.leadId ?? null,
    propertyId: doc.propertyId ?? null,
    projectId: doc.projectId,
    personId: doc.personId,
  });
  return primary === section;
}

export interface DocumentAuditInventoryItem {
  documentId: string;
  currentCategory: string;
  proposedSection: DocumentSection;
  recoveredLeadId: string | null;
  reason: string;
}

export function buildDocumentAuditInventory(
  docs: Array<{
    id: string;
    category: string;
    transaction_id: string | null;
    lead_id?: string | null;
    property_id?: string | null;
    project_id: string | null;
    person_id: string | null;
    is_personal_vault?: boolean | null;
    doc_section?: DocumentSection | null;
  }>,
  leadJobDocMap: Map<string, string>,
): {
  summaryBySection: Record<DocumentSection, number>;
  items: DocumentAuditInventoryItem[];
} {
  const summaryBySection: Record<DocumentSection, number> = {
    personal: 0,
    customer: 0,
    lead: 0,
    project: 0,
    property: 0,
    company: 0,
    financial_proof: 0,
    unsorted: 0,
  };

  const items: DocumentAuditInventoryItem[] = docs.map((d) => {
    const recoveredLeadId = !d.lead_id
      ? (leadJobDocMap.get(d.id) ?? null)
      : null;
    const effectiveLeadId = d.lead_id ?? recoveredLeadId;
    const proposedSection = resolveDocumentSection({
      id: d.id,
      docSection: d.doc_section ?? null,
      isPersonalVault: Boolean(d.is_personal_vault),
      transactionId: d.transaction_id,
      leadId: effectiveLeadId,
      propertyId: d.property_id ?? null,
      projectId: d.project_id,
      personId: d.person_id,
    });
    summaryBySection[proposedSection] += 1;

    let reason = "No verified link; routed to Unsorted for manual review.";
    if (d.transaction_id) reason = "Verified transaction_id -> Financial Proofs";
    else if (d.lead_id) reason = "Verified lead_id -> Leads";
    else if (recoveredLeadId) reason = "Recovered lead_id from lead_capture_jobs -> Leads";
    else if (d.property_id) reason = "Verified property_id -> Properties";
    else if (d.project_id) reason = "Verified project_id -> Projects";
    else if (d.person_id) reason = "Verified person_id -> Customers";
    else if (d.is_personal_vault) reason = "Explicit personal vault opt-in -> My Personal";

    return {
      documentId: d.id,
      currentCategory: d.category,
      proposedSection,
      recoveredLeadId,
      reason,
    };
  });

  return { summaryBySection, items };
}

