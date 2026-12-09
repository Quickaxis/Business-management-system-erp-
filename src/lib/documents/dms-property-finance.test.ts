import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildDocumentAuditInventory,
  documentMatchesSection,
  resolveDocumentSection,
} from "./classification.ts";
import { computePropertyLandFinanceSummary } from "../properties/land-finance.ts";
import type { DocumentMetadataRecord } from "../../types/workspace.ts";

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
