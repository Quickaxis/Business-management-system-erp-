import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildDocumentAuditInventory,
  documentMatchesSection,
  resolveDocumentSection,
} from "./classification.ts";
import { computePropertyLandFinanceSummary } from "../properties/land-finance.ts";
import {
  canDeleteFolder,
  classifyPrimaryVault,
  collectDescendantFolderIds,
  getFolderBreadcrumbs,
  getFolderHierarchyStats,
  isAudioVaultDocument,
  isPaymentProofDocument,
  isStrictlyPersonalDocument,
  validateDocumentMoveToFolder,
  validateFolderMove,
  wouldCreateFolderCycle,
} from "./folders.ts";
import type {
  DocumentFolderRecord,
  DocumentMetadataRecord,
} from "../../types/workspace.ts";

function makeDoc(
  overrides: Partial<DocumentMetadataRecord> = {},
): DocumentMetadataRecord {
  return {
    id: "doc-1",
    workspaceId: "ws-1",
    workspaceName: "Company A",
    personId: null,
    personName: null,
    transactionId: null,
    transactionPurpose: null,
    projectId: null,
    projectName: null,
    propertyId: null,
    propertyName: null,
    leadId: null,
    projectFolderId: null,
    docSection: "unsorted",
    isPersonalVault: false,
    lastAccessedAt: null,
    associations: [],
    title: "Test Doc",
    category: "other",
    fileName: "test.pdf",
    mimeType: "application/pdf",
    fileSizeBytes: 1024,
    r2ObjectKey: "ws-1/test.pdf",
    storageProvider: "r2",
    createdAt: "2026-12-09T00:00:00.000Z",
    ...overrides,
  };
}

describe("DMS Document Classification & Backfill Audit", () => {
  it("routes verified FKs to their strict canonical sections", () => {
    assert.equal(
      resolveDocumentSection({ id: "1", transactionId: "tx-1", projectId: null, personId: null }),
      "financial_proof",
    );
    assert.equal(
      resolveDocumentSection({ id: "2", transactionId: null, leadId: "lead-1", projectId: null, personId: null }),
      "lead",
    );
    assert.equal(
      resolveDocumentSection({ id: "3", transactionId: null, propertyId: "prop-1", projectId: null, personId: null }),
      "property",
    );
    assert.equal(
      resolveDocumentSection({ id: "4", transactionId: null, projectId: "proj-1", personId: null }),
      "project",
    );
    assert.equal(
      resolveDocumentSection({ id: "5", transactionId: null, projectId: null, personId: "person-1" }),
      "customer",
    );
  });

  it("never defaults lead voice notes or ambiguous records to My Personal", () => {
    const voiceNote = makeDoc({
      id: "voice-1",
      category: "audio_notes",
      leadId: "lead-1",
      isPersonalVault: false,
      docSection: "lead",
    });
    assert.equal(documentMatchesSection(voiceNote, "personal", "personal"), false);
    assert.equal(documentMatchesSection(voiceNote, "lead", "personal"), true);

    const ambiguousPersonalWsDoc = makeDoc({
      id: "ambig-1",
      category: "other",
      isPersonalVault: false,
      docSection: "unsorted",
    });
    assert.equal(
      documentMatchesSection(ambiguousPersonalWsDoc, "personal", "personal"),
      false,
    );
    assert.equal(
      documentMatchesSection(ambiguousPersonalWsDoc, "unsorted", "personal"),
      true,
    );
  });

  it("keeps Personal vault restricted to deliberate personal-vault records", () => {
    const personalDoc = makeDoc({
      id: "pers-1",
      isPersonalVault: true,
      docSection: "personal",
    });
    assert.equal(documentMatchesSection(personalDoc, "personal", "personal"), true);
  });

  it("supports multi-context document associations without duplicating files", () => {
    const leadProposal = makeDoc({
      id: "prop-doc",
      leadId: "lead-1",
      docSection: "lead",
      associations: [
        {
          id: "assoc-1",
          workspaceId: "ws-1",
          documentId: "prop-doc",
          contextType: "customer",
          personId: "person-99",
          leadId: null,
          projectId: null,
          propertyId: null,
          transactionId: null,
          projectFolderId: null,
          docType: null,
          createdAt: "2026-12-09T00:00:00.000Z",
        },
      ],
    });
    assert.equal(documentMatchesSection(leadProposal, "lead"), true);
    assert.equal(documentMatchesSection(leadProposal, "customer"), true);
    assert.equal(documentMatchesSection(leadProposal, "personal"), false);
  });

  it("recovers lead voice notes from capture jobs and routes orphans to unsorted", () => {
    const leadJobDocMap = new Map<string, string>([["doc-voice", "lead-42"]]);
    const audit = buildDocumentAuditInventory(
      [
        {
          id: "doc-voice",
          category: "audio_notes",
          transaction_id: null,
          lead_id: null,
          project_id: null,
          person_id: null,
        },
        {
          id: "doc-proof",
          category: "payment_proofs",
          transaction_id: "tx-7",
          project_id: null,
          person_id: "person-2",
        },
        {
          id: "doc-orphan",
          category: "other",
          transaction_id: null,
          project_id: null,
          person_id: null,
        },
      ],
      leadJobDocMap,
    );

    assert.equal(audit.summaryBySection.lead, 1);
    assert.equal(audit.summaryBySection.financial_proof, 1);
    assert.equal(audit.summaryBySection.unsorted, 1);
    assert.equal(audit.summaryBySection.personal, 0);
    assert.equal(audit.items[0].recoveredLeadId, "lead-42");
    assert.equal(audit.items[2].proposedSection, "unsorted");
  });
});

describe("Property Land Finance Calculations", () => {
  it("computes settled, pending, netCashFlow, and budget remaining accurately in integer paise", () => {
    const summary = computePropertyLandFinanceSummary({
      transactions: [
        {
          id: "tx-1",
          direction: "out",
          amount: 1500000.5,
          category: "Land Acquisition",
          status: "recorded",
        },
        {
          id: "tx-2",
          direction: "out",
          amount: 250000.25,
          category: "Registration & Legal",
          status: "pending",
        },
        {
          id: "tx-3",
          direction: "out",
          amount: 50000,
          category: "Brokerage",
          status: "cancelled",
        },
        {
          id: "tx-4",
          direction: "in",
          amount: 2000000.75,
          category: "Plot Booking",
          status: "reconciled",
        },
        {
          id: "tx-5",
          direction: "in",
          amount: 500000,
          category: "Instalment",
          status: "initiated",
        },
      ],
      budgets: [
        { category: "Land Acquisition", budgetAmount: 2000000 },
        { category: "Registration & Legal", budgetAmount: 200000 },
      ],
    });

    assert.equal(summary.paidExpenses, 1500000.5);
    assert.equal(summary.pendingPayables, 250000.25);
    assert.equal(summary.totalRecordedExpenses, 1750000.75);

    assert.equal(summary.receivedIncome, 2000000.75);
    assert.equal(summary.pendingReceivables, 500000);
    assert.equal(summary.totalRecordedIncome, 2500000.75);

    // netCashFlow = receivedIncome - paidExpenses
    assert.equal(summary.netCashFlow, 500000.25);

    // Budget vs committed (including pending)
    assert.equal(summary.totalBudget, 2200000);
    assert.equal(summary.totalBudgetCommitted, 1750000.75);
    assert.equal(summary.totalBudgetRemaining, 449999.25);

    const regRow = summary.budgetRows.find(
      (r) => r.category === "Registration & Legal",
    );
    assert.ok(regRow);
    assert.equal(regRow.overBudget, true);
    assert.equal(regRow.remainingAmount, -50000.25);
  });
});

function makeFolder(
  overrides: Partial<DocumentFolderRecord> = {},
): DocumentFolderRecord {
  return {
    id: "f-1",
    workspaceId: "ws-1",
    parentFolderId: null,
    scopeType: "project",
    projectId: "proj-1",
    propertyId: null,
    name: "Legal Documents",
    createdBy: null,
    createdAt: "2026-12-09T00:00:00.000Z",
    updatedAt: "2026-12-09T00:00:00.000Z",
    ...overrides,
  };
}

describe("Nested Folder Hierarchy, Cycle Prevention & Vault Isolation", () => {
  it("prevents circular folder nesting and resolves breadcrumbs accurately", () => {
    const root = makeFolder({ id: "f-root", name: "Legal Documents" });
    const child = makeFolder({ id: "f-child", parentFolderId: "f-root", name: "Deeds" });
    const grand = makeFolder({ id: "f-grand", parentFolderId: "f-child", name: "2026" });
    const folders = [root, child, grand];

    assert.equal(wouldCreateFolderCycle(folders, "f-root", "f-root"), true);
    assert.equal(wouldCreateFolderCycle(folders, "f-root", "f-child"), true);
    assert.equal(wouldCreateFolderCycle(folders, "f-root", "f-grand"), true);
    assert.equal(wouldCreateFolderCycle(folders, "f-grand", "f-root"), false);

    const crumbs = getFolderBreadcrumbs(folders, "f-grand").map((f) => f.name);
    assert.deepEqual(crumbs, ["Legal Documents", "Deeds", "2026"]);
  });

  it("blocks cross-workspace, cross-project, and cyclic folder/file moves", () => {
    const f1 = makeFolder({ id: "f-1", workspaceId: "ws-1", scopeType: "project", projectId: "proj-1" });
    const f2 = makeFolder({ id: "f-2", workspaceId: "ws-2", scopeType: "project", projectId: "proj-2" });
    const f3 = makeFolder({ id: "f-3", workspaceId: "ws-1", scopeType: "project", projectId: "proj-other" });
    const f4 = makeFolder({ id: "f-4", workspaceId: "ws-1", scopeType: "project", projectId: "proj-1", parentFolderId: "f-1" });
    const folders = [f1, f2, f3, f4];

    assert.equal(validateFolderMove(folders, "f-1", "f-2").ok, false);
    assert.equal(validateFolderMove(folders, "f-1", "f-3").ok, false);
    assert.equal(validateFolderMove(folders, "f-1", "f-4").ok, false);
    assert.equal(validateFolderMove(folders, "f-4", null).ok, true);

    const doc = makeDoc({ workspaceId: "ws-1", projectId: "proj-1" });
    assert.equal(validateDocumentMoveToFolder(doc, f2).ok, false);
    assert.equal(validateDocumentMoveToFolder(doc, f3).ok, false);
    assert.equal(validateDocumentMoveToFolder(doc, f4).ok, true);
  });

  it("prevents deleting non-empty folders containing subfolders or files", () => {
    const parent = makeFolder({ id: "f-parent" });
    const child = makeFolder({ id: "f-child", parentFolderId: "f-parent" });
    const empty = makeFolder({ id: "f-empty" });
    const docInChild = makeDoc({ id: "d-1", folderId: "f-child" });

    assert.equal(canDeleteFolder([parent, child, empty], [docInChild], "f-parent").ok, false);
    assert.equal(canDeleteFolder([parent, child, empty], [docInChild], "f-child").ok, false);
    assert.equal(canDeleteFolder([parent, child, empty], [docInChild], "f-empty").ok, true);
  });

  it("keeps Audio Files and Payment Proofs completely separate from My Personal", () => {
    const personalWs = new Set(["ws-personal"]);
    const voiceNote = makeDoc({
      workspaceId: "ws-personal",
      category: "audio_notes",
      leadId: "lead-1",
      mimeType: "audio/webm",
      docSection: "lead",
      isPersonalVault: false,
    });
    const proof = makeDoc({
      workspaceId: "ws-personal",
      category: "payment_proofs",
      transactionId: "tx-1",
      docSection: "financial_proof",
      isPersonalVault: false,
    });
    const personalIdCard = makeDoc({
      workspaceId: "ws-personal",
      category: "agreements",
      docSection: "personal",
      isPersonalVault: true,
    });

    assert.equal(isStrictlyPersonalDocument(voiceNote, personalWs), false);
    assert.equal(isAudioVaultDocument(voiceNote), true);
    assert.equal(isStrictlyPersonalDocument(proof, personalWs), false);
    assert.equal(isPaymentProofDocument(proof), true);
    assert.equal(isStrictlyPersonalDocument(personalIdCard, personalWs), true);
  });

  it("excludes queued AI scan payment screenshots and uncertain files from My Personal", () => {
    const personalWs = new Set(["ws-personal"]);
    const scanJobDocs = new Set(["doc-scan-queued"]);

    const queuedPaymentScan = makeDoc({
      id: "doc-scan-queued",
      workspaceId: "ws-personal",
      category: "payment_proofs",
      transactionId: null,
      title: "Payment Screenshot (Queued AI Scan)",
      docSection: null,
      isPersonalVault: false,
    });
    const unverifiedOther = makeDoc({
      id: "doc-biomolecules",
      workspaceId: "ws-personal",
      category: "other",
      transactionId: null,
      title: "Biomolecules PDF",
      docSection: null,
      isPersonalVault: false,
    });
    const customCollectionDoc = makeDoc({
      id: "doc-col-1",
      workspaceId: "ws-personal",
      category: "contracts",
      collectionId: "col-compliance",
      docSection: null,
      isPersonalVault: false,
    });

    assert.equal(
      isStrictlyPersonalDocument(queuedPaymentScan, personalWs, scanJobDocs),
      false,
    );
    assert.equal(
      classifyPrimaryVault(queuedPaymentScan, scanJobDocs),
      "payment_proof",
    );

    assert.equal(
      isStrictlyPersonalDocument(unverifiedOther, personalWs, scanJobDocs),
      false,
    );
    assert.equal(classifyPrimaryVault(unverifiedOther, scanJobDocs), "other");

    assert.equal(
      isStrictlyPersonalDocument(customCollectionDoc, personalWs, scanJobDocs),
      false,
    );
    assert.equal(
      classifyPrimaryVault(customCollectionDoc, scanJobDocs),
      "collection",
    );
  });

  it("prevents cross-collection folder and document moves", () => {
    const colAFolder = makeFolder({
      id: "f-col-a",
      scopeType: "collection",
      projectId: null,
      collectionId: "col-a",
    });
    const colBFolder = makeFolder({
      id: "f-col-b",
      scopeType: "collection",
      projectId: null,
      collectionId: "col-b",
    });
    assert.equal(
      validateFolderMove([colAFolder, colBFolder], "f-col-a", "f-col-b").ok,
      false,
    );
    const docInA = makeDoc({ collectionId: "col-a" });
    assert.equal(validateDocumentMoveToFolder(docInA, colBFolder).ok, false);
    assert.equal(validateDocumentMoveToFolder(docInA, colAFolder).ok, true);
  });

  it("keeps Payment Proofs and Audio Files out of Company directories", () => {
    const companyWs = new Set(["ws-company-1"]);
    const compProof = makeDoc({
      id: "doc-comp-proof",
      workspaceId: "ws-company-1",
      category: "payment_proofs",
      transactionId: "tx-99",
    });
    const compAudio = makeDoc({
      id: "doc-comp-audio",
      workspaceId: "ws-company-1",
      category: "audio_notes",
      leadId: "lead-99",
      mimeType: "audio/webm",
    });
    const compContract = makeDoc({
      id: "doc-comp-contract",
      workspaceId: "ws-company-1",
      category: "contracts",
    });

    assert.equal(
      classifyPrimaryVault(compProof, new Set(), companyWs),
      "payment_proof",
    );
    assert.equal(classifyPrimaryVault(compAudio, new Set(), companyWs), "audio");
    assert.equal(
      classifyPrimaryVault(compContract, new Set(), companyWs),
      "company",
    );
  });

  it("collects full nested folder hierarchy & file counts for safe soft-delete and restore", () => {
    const fRoot = makeFolder({ id: "f-root", name: "Finance" });
    const fChild = makeFolder({
      id: "f-child",
      parentFolderId: "f-root",
      name: "Bills",
    });
    const fGrand = makeFolder({
      id: "f-grand",
      parentFolderId: "f-child",
      name: "2026",
    });
    const fOther = makeFolder({ id: "f-other", name: "Legal" });
    const folders = [fRoot, fChild, fGrand, fOther];

    const docs = [
      makeDoc({ id: "d1", folderId: "f-root" }),
      makeDoc({ id: "d2", folderId: "f-child" }),
      makeDoc({ id: "d3", folderId: "f-grand" }),
      makeDoc({ id: "d4", folderId: "f-other" }),
    ];

    const descendants = collectDescendantFolderIds(folders, "f-root");
    assert.deepEqual(descendants, ["f-root", "f-child", "f-grand"]);

    const stats = getFolderHierarchyStats(folders, docs, "f-root");
    assert.equal(stats.nestedFolderCount, 2);
    assert.equal(stats.containedFileCount, 3);
  });
});
