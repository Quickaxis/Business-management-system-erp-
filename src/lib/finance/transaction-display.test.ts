import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  extractCounterpartyFromNotes,
  resolveTransactionDisplay,
  resolveTransactionPersonName,
} from "./transaction-display.ts";
import {
  generatePaymentReceiptPdfBytes,
  generatePaymentVoucherPdfBytes,
} from "./voucher-pdf.ts";
import { resolveVoucherIdentity } from "./voucher.ts";

describe("Transaction counterparty, title, category & PDF resolution", () => {
  it("resolves Money In from Aita stored in notes as title 'Aita', not 'Receipt', preserving phone and stripping duplicate Contact from notes", () => {
    const display = resolveTransactionDisplay({
      direction: "in",
      personName: null,
      purpose: "Receipt",
      category: "Business Income",
      notes: "Contact: Aita (9365976311) | Time: 02:30 PM",
    });

    assert.equal(display.title, "Aita");
    assert.equal(display.counterpartyName, "Aita");
    assert.equal(display.counterpartyPhone, "9365976311");
    assert.equal(display.categoryLabel, "Business Income");
    assert.equal(display.directionLabel, "Money Received");
    assert.equal(display.amountSign, "+");
    assert.equal(display.cleanedNotes, "Time: 02:30 PM");
    assert.equal(
      resolveTransactionPersonName(null, "Contact: Aita (9365976311)"),
      "Aita",
    );
  });

  it("resolves Money Out to Dev Joshi as title 'Dev Joshi' with separate 'Food' category", () => {
    const display = resolveTransactionDisplay({
      direction: "out",
      personName: "Dev Joshi",
      purpose: "Payment",
      category: "Food",
      notes: "Lunch for site team | Time: 01:15 PM",
    });

    assert.equal(display.title, "Dev Joshi");
    assert.equal(display.counterpartyName, "Dev Joshi");
    assert.equal(display.categoryLabel, "Food");
    assert.equal(display.directionLabel, "Money Paid");
    assert.equal(display.amountSign, "-");
    assert.equal(display.cleanedNotes, "Lunch for site team | Time: 01:15 PM");
  });

  it("retains custom purposes and uses sensible fallback titles when no contact is selected", () => {
    const customOut = resolveTransactionDisplay({
      direction: "out",
      personName: null,
      purpose: "Office Supplies",
      category: "Office Supplies",
      notes: null,
    });
    assert.equal(customOut.title, "Office Supplies");
    assert.equal(customOut.counterpartyName, null);
    assert.equal(customOut.categoryLabel, "Office Supplies");

    const genericIn = resolveTransactionDisplay({
      direction: "in",
      personName: null,
      purpose: "Receipt",
      category: "Receipt",
      notes: null,
    });
    assert.equal(genericIn.title, "General Income");
    assert.equal(genericIn.categoryLabel, "General Income");

    const genericOut = resolveTransactionDisplay({
      direction: "out",
      personName: null,
      purpose: "Payment",
      category: "Payment",
      notes: null,
    });
    assert.equal(genericOut.title, "General Expense");
    assert.equal(genericOut.categoryLabel, "General Expense");
  });

  it("handles historical transactions without structured Contact metadata safely", () => {
    const extracted = extractCounterpartyFromNotes("Paid via IMPS for March rent");
    assert.equal(extracted.name, null);
    assert.equal(extracted.phone, null);
    assert.equal(extracted.cleanedNotes, "Paid via IMPS for March rent");

    const historical = resolveTransactionDisplay({
      direction: "out",
      personName: null,
      purpose: "Office Rent",
      category: "Rent",
      notes: "Paid via IMPS for March rent",
    });
    assert.equal(historical.title, "Office Rent");
    assert.equal(historical.categoryLabel, "Rent");
    assert.equal(historical.cleanedNotes, "Paid via IMPS for March rent");
  });

  it("generates PDFs for Money In from Aita and Money Out to Dev Joshi without errors", async () => {
    const identity = resolveVoucherIdentity({
      mode: "personal",
      ownerFullName: "Unmesh",
      ownerEmail: "unmesh@example.com",
    });

    const receiptPdf = await generatePaymentReceiptPdfBytes({
      transaction: {
        id: "tx-aita-25000",
        workspaceName: "General",
        workspaceKind: "personal",
        personName: null,
        projectName: null,
        direction: "in",
        amount: 25000,
        transactionDate: "2026-12-13T10:00:00.000Z",
        purpose: "Business Income",
        category: "Business Income",
        paymentMethod: "upi",
        referenceNumber: "UTR123456",
        status: "recorded",
        notes: "Contact: Aita (9365976311) | Time: 03:30 PM",
      },
      identity,
      preparedByName: "Unmesh",
    });
    assert.ok(receiptPdf.bytes.length > 500);

    const voucherPdf = await generatePaymentVoucherPdfBytes({
      transaction: {
        id: "tx-dev-5000",
        workspaceName: "General",
        workspaceKind: "personal",
        personName: "Dev Joshi",
        projectName: null,
        direction: "out",
        amount: 5000,
        transactionDate: "2026-12-13T11:00:00.000Z",
        purpose: "Food",
        category: "Food",
        paymentMethod: "cash",
        referenceNumber: null,
        status: "recorded",
        notes: "Time: 04:30 PM",
      },
      identity,
      preparedByName: "Unmesh",
    });
    assert.ok(voucherPdf.bytes.length > 500);
  });

  it("wires resolveTransactionDisplay across all transaction lists, detail, confirmation, and creation flows", () => {
    const root = process.cwd();
    const filesToCheck = [
      "src/components/money/money-reporting-panel.tsx",
      "src/components/dashboard/overview-dashboard.tsx",
      "src/components/money/money-manager.tsx",
      "src/components/money/transaction-detail-view.tsx",
      "src/components/money/payment-success-receipt-screen.tsx",
      "src/lib/finance/voucher-pdf.ts",
      "src/app/api/search/route.ts",
    ];
    for (const rel of filesToCheck) {
      const src = fs.readFileSync(path.join(root, rel), "utf8");
      assert.ok(
        src.includes("resolveTransactionDisplay"),
        `Expected ${rel} to use resolveTransactionDisplay`,
      );
    }

    const formSrc = fs.readFileSync(
      path.join(root, "src/components/money/new-payment-form.tsx"),
      "utf8",
    );
    assert.equal(formSrc.includes('"Payment" : "Receipt"'), false);
    assert.ok(formSrc.includes('"General Expense" : "Business Income"'));
  });
});
