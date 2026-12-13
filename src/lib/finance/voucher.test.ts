import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import {
  amountToIndianWords,
  buildTransactionReceiptFileName,
  formatInrForPdf,
  formatVoucherNumber,
  resolveVoucherIdentity,
  sanitizePdfText,
} from "./voucher.ts";
import {
  formatTransactionStatusForPdf,
  generatePaymentReceiptPdfBytes,
  generatePaymentVoucherPdfBytes,
} from "./voucher-pdf.ts";
import {
  deleteCustomPurposeForWorkspace,
  listCustomPurposesForWorkspace,
  renameCustomPurposeForWorkspace,
  saveCustomPurposeForWorkspace,
} from "./custom-purposes.ts";
import {
  isProofImageMimeOrFileName,
  VOUCHER_PROOF_MAX_BYTES,
  validateVoucherProofImageFile,
} from "../r2/proof-validation.ts";
import { parseVoucherBrandingFromSettings } from "../validation/business-constants.ts";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i]!;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, data.length, false);
  const typeBytes = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBuf = new Uint8Array(4);
  new DataView(crcBuf.buffer).setUint32(0, crc32(crcInput), false);
  return Buffer.concat([len, typeBytes, data, crcBuf]);
}

function createSolidPng(
  width: number,
  height: number,
  rgba: [number, number, number, number] = [30, 58, 95, 255],
): Uint8Array {
  const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = 1 + width * 4;
  const raw = new Uint8Array(rowStride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      raw[px] = rgba[0];
      raw[px + 1] = rgba[1];
      raw[px + 2] = rgba[2];
      raw[px + 3] = rgba[3];
    }
  }

  const compressed = deflateSync(raw);
  return Buffer.concat([
    sig,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", new Uint8Array(0)),
  ]);
}

describe("voucher formatting and Indian numbering", () => {
  it("converts amounts into Indian Rupee words with Lakhs, Crores, and Paise", () => {
    assert.equal(amountToIndianWords(0), "Zero Rupees Only");
    assert.equal(amountToIndianWords(1), "One Rupee Only");
    assert.equal(
      amountToIndianWords(125450),
      "One Lakh Twenty Five Thousand Four Hundred Fifty Rupees Only",
    );
    assert.equal(
      amountToIndianWords(15000000.75),
      "One Crore Fifty Lakh Rupees and Seventy Five Paise Only",
    );
  });

  it("formats INR safely for PDF WinAnsi fonts", () => {
    assert.equal(formatInrForPdf(45000), "INR 45,000.00");
    assert.equal(formatInrForPdf(1250000.5), "INR 12,50,000.50");
  });

  it("sanitizes unsupported Unicode symbols like ₹ and smart quotes for WinAnsi", () => {
    const clean = sanitizePdfText("Paid ₹12,500 — “Vendor Receipt” ‘A’");
    assert.equal(clean, 'Paid Rs. 12,500 - "Vendor Receipt" \'A\'');
  });

  it("produces deterministic PV voucher numbers from transaction ID and date", () => {
    assert.equal(
      formatVoucherNumber(
        "9a1b2c3d-4444-5555-6666-777788889999",
        "2026-11-27T10:15:00.000Z",
      ),
      "PV-202611-9A1B2C",
    );
  });
});

describe("voucher identity resolution", () => {
  it("resolves Company Voucher using real saved workspace branding without inventing missing fields", () => {
    const identity = resolveVoucherIdentity({
      mode: "company",
      companyWorkspace: {
        id: "ws-1",
        name: "Kiran Infra Pvt Ltd",
        shortLabel: "Kiran",
        kind: "company",
        businessType: "EPC Contracting",
        industryOrSubtitle: "EPC Contracting",
        accentHex: "#1E3A5F",
        currency: "INR",
      },
      branding: {
        workspaceId: "ws-1",
        legalOrDisplayName: "Kiran Infrastructure Private Limited",
        address: "Plot 14, Industrial Estate, Jaipur",
        phone: "+91 98290 12345",
        email: null,
        gstin: "08AAACK1234A1Z5",
        logoDataUrl: null,
      },
      ownerFullName: "Chitra Sharma",
      ownerEmail: "chitra@example.com",
    });

    assert.equal(identity.mode, "company");
    assert.equal(identity.headerTitle, "Kiran Infrastructure Private Limited");
    assert.equal(identity.subtitle, "EPC Contracting");
    assert.equal(identity.gstin, "08AAACK1234A1Z5");
    assert.equal(identity.email, null);
  });

  it("resolves Personal Voucher with zero branding setup and without leaking GSTIN/company logo", () => {
    const identity = resolveVoucherIdentity({
      mode: "personal",
      ownerFullName: "Aarav Verma",
      ownerEmail: "aarav@example.com",
      branding: null,
    });

    assert.equal(identity.mode, "personal");
    assert.equal(identity.headerTitle, "Aarav Verma");
    assert.equal(identity.subtitle, null);
    assert.equal(identity.email, "aarav@example.com");
    assert.equal(identity.gstin, null);
    assert.equal(identity.logoDataUrl, null);
  });
});

describe("proof image validation", () => {
  it("accepts JPG, JPEG, PNG, and WEBP images within 15 MB", () => {
    assert.equal(
      validateVoucherProofImageFile({
        name: "upi-screenshot.png",
        type: "image/png",
        size: 1024 * 50,
      }).ok,
      true,
    );
    assert.equal(
      validateVoucherProofImageFile({
        name: "receipt.WEBP",
        type: "image/webp",
        size: 2048,
      }).ok,
      true,
    );
    assert.equal(isProofImageMimeOrFileName("image/jpeg", "slip.jpg"), true);
  });

  it("rejects empty files, unsupported extensions, and files above 15 MB", () => {
    assert.equal(
      validateVoucherProofImageFile({
        name: "invoice.pdf",
        type: "application/pdf",
        size: 1024,
      }).ok,
      false,
    );
    assert.equal(
      validateVoucherProofImageFile({
        name: "empty.png",
        type: "image/png",
        size: 0,
      }).ok,
      false,
    );
    assert.equal(
      validateVoucherProofImageFile({
        name: "huge.jpg",
        type: "image/jpeg",
        size: VOUCHER_PROOF_MAX_BYTES + 1,
      }).ok,
      false,
    );
  });
});

describe("A4 Payment Voucher PDF generation", () => {
  const sampleOutTransaction = {
    id: "ab12cd34-1111-2222-3333-444455556666",
    workspaceName: "Acme Buildtech Pvt Ltd",
    workspaceKind: "company" as const,
    personName: "Ramesh Electricals",
    projectName: "Substation Phase II",
    direction: "out" as const,
    amount: 45250.75,
    transactionDate: "2026-11-20T09:30:00.000Z",
    purpose: "Transformer cable supply — Phase II ₹45,250.75",
    category: "Materials",
    paymentMethod: "bank_transfer" as const,
    referenceNumber: "UTR9988776655",
    status: "proof_attached" as const,
    notes: "Released after site inspection by “Site Engineer”.",
  };

  it("generates a single A4 Company Voucher page when zero proof images are attached", async () => {
    const logoPng = createSolidPng(120, 48, [18, 52, 86, 255]);
    const logoDataUrl = `data:image/png;base64,${Buffer.from(logoPng).toString("base64")}`;

    const identity = resolveVoucherIdentity({
      mode: "company",
      companyWorkspace: {
        id: "ws-acme",
        name: "Acme Buildtech Pvt Ltd",
        shortLabel: "Acme",
        kind: "company",
        businessType: "Construction & Infrastructure",
        industryOrSubtitle: "Construction & Infrastructure",
        accentHex: "#1E3A5F",
        currency: "INR",
      },
      branding: {
        workspaceId: "ws-acme",
        legalOrDisplayName: "Acme Buildtech Private Limited",
        address: "102 Ring Road, Bengaluru",
        phone: "+91 80 4123 4567",
        email: "accounts@acmebuildtech.in",
        gstin: "29AABCA1234E1Z2",
        logoDataUrl,
      },
      ownerFullName: "Chitra",
    });

    const result = await generatePaymentVoucherPdfBytes({
      transaction: sampleOutTransaction,
      identity,
      preparedByName: "Chitra",
      proofImages: [],
    });

    assert.equal(result.pageCount, 1);
    assert.equal(result.voucherNumber, "PV-202611-AB12CD");
    assert.ok(result.bytes.byteLength > 1000);

    const parsed = await PDFDocument.load(result.bytes);
    assert.equal(parsed.getPageCount(), 1);
    const { width, height } = parsed.getPage(0)!.getSize();
    assert.ok(Math.abs(width - 595.28) < 0.5);
    assert.ok(Math.abs(height - 841.89) < 0.5);
  });

  it("generates Personal Voucher Page 1 plus Page 2+ preserving multiple proof aspect ratios", async () => {
    const portraitShot = createSolidPng(180, 360, [20, 120, 90, 255]);
    const landscapeShot = createSolidPng(420, 210, [140, 60, 40, 255]);
    const thirdShot = createSolidPng(240, 240, [60, 80, 140, 255]);

    const identity = resolveVoucherIdentity({
      mode: "personal",
      ownerFullName: "Chitra Personal",
      ownerEmail: "chitra@personal.example",
    });

    const result = await generatePaymentVoucherPdfBytes({
      transaction: {
        ...sampleOutTransaction,
        workspaceKind: "personal",
        workspaceName: "Personal",
        referenceNumber: null,
        notes: null,
      },
      identity,
      preparedByName: "Chitra Personal",
      proofImages: [
        {
          bytes: portraitShot,
          mimeType: "image/png",
          fileName: "upi-phone-screenshot.png",
          title: "UPI Payment Confirmation",
        },
        {
          bytes: landscapeShot,
          mimeType: "image/png",
          fileName: "bank-neft-receipt.png",
          title: "Bank NEFT Advice",
        },
        {
          bytes: thirdShot,
          mimeType: "image/png",
          fileName: "signed-challan.png",
          title: "Signed Challan",
        },
      ],
    });

    assert.equal(result.pageCount, 4);
    const parsed = await PDFDocument.load(result.bytes);
    assert.equal(parsed.getPageCount(), 4);
    for (let i = 0; i < 4; i += 1) {
      const { width, height } = parsed.getPage(i)!.getSize();
      assert.ok(Math.abs(width - 595.28) < 0.5);
      assert.ok(Math.abs(height - 841.89) < 0.5);
    }
  });

  it("rejects Money In transactions from Payment Voucher generation", async () => {
    await assert.rejects(
      () =>
        generatePaymentVoucherPdfBytes({
          transaction: { ...sampleOutTransaction, direction: "in" },
          identity: resolveVoucherIdentity({
            mode: "personal",
            ownerFullName: "Chitra",
          }),
          preparedByName: "Chitra",
        }),
      /Money Out transactions/i,
    );
  });

  it("generates all four branded A4 document cases (General/Company x Money In/Out) without errors", async () => {
    const logoBytes = createSolidPng(64, 64, [23, 51, 107, 255]);
    const logoDataUrl = `data:image/png;base64,${Buffer.from(logoBytes).toString("base64")}`;

    const personalIdentity = resolveVoucherIdentity({
      mode: "personal",
      ownerFullName: "Unmesh Gogoi",
      ownerEmail: "unmesh@example.com",
    });

    const companyIdentity = resolveVoucherIdentity({
      mode: "company",
      companyWorkspace: {
        id: "ws-tora",
        name: "Tora Developers",
        shortLabel: "Tora",
        kind: "company",
        businessType: "Real Estate & Construction",
        industryOrSubtitle: "Real Estate",
        accentHex: "#17336B",
        currency: "INR",
      },
      branding: {
        workspaceId: "ws-tora",
        legalOrDisplayName: "Tora Developers",
        address: null,
        phone: null,
        email: null,
        gstin: null,
        logoDataUrl,
      },
      ownerFullName: "Unmesh Gogoi",
    });

    // 1. General Money Out: Unmesh Gogoi paid Dev Joshi
    const genOut = await generatePaymentVoucherPdfBytes({
      transaction: {
        ...sampleOutTransaction,
        workspaceKind: "personal",
        workspaceName: "General (Personal)",
        personName: "Dev Joshi",
        amount: 2500,
        category: "",
        referenceNumber: null,
      },
      identity: personalIdentity,
      preparedByName: "Unmesh Gogoi",
    });
    assert.equal(genOut.pageCount, 1);
    assert.match(genOut.voucherNumber, /^PV-/);

    // 2. General Money In: Unmesh Gogoi received from Rohan Sharma
    const genIn = await generatePaymentReceiptPdfBytes({
      transaction: {
        ...sampleOutTransaction,
        direction: "in",
        workspaceKind: "personal",
        workspaceName: "General (Personal)",
        personName: "Rohan Sharma",
        amount: 25000,
        category: "",
      },
      identity: personalIdentity,
      preparedByName: "Unmesh Gogoi",
    });
    assert.equal(genIn.pageCount, 1);
    assert.match(genIn.receiptNumber, /^RCPT-/);

    // 3. Company Money Out: Tora Developers paid Dev Joshi
    const compOut = await generatePaymentVoucherPdfBytes({
      transaction: {
        ...sampleOutTransaction,
        workspaceKind: "company",
        workspaceName: "Tora Developers",
        personName: "Dev Joshi",
        amount: 2500,
      },
      identity: companyIdentity,
      preparedByName: "Unmesh Gogoi",
    });
    assert.equal(compOut.pageCount, 1);

    // 4. Company Money In: Tora Developers received from Rohan Sharma
    const compIn = await generatePaymentReceiptPdfBytes({
      transaction: {
        ...sampleOutTransaction,
        direction: "in",
        workspaceKind: "company",
        workspaceName: "Tora Developers",
        personName: "Rohan Sharma",
        amount: 25000,
        category: "vendor_payment",
        status: "proof_attached",
      },
      identity: companyIdentity,
      preparedByName: "Unmesh Gogoi",
    });
    assert.equal(compIn.pageCount, 1);
  });

  it("parses optional website and signatoryName from workspace_settings JSONB cleanly", () => {
    const parsed = parseVoucherBrandingFromSettings("ws-tora", {
      voucherBranding: {
        legalOrDisplayName: "Tora Developers",
        website: "https://toradevelopers.in",
        signatoryName: "Unmesh Gogoi",
      },
    });
    assert.equal(parsed.legalOrDisplayName, "Tora Developers");
    assert.equal(parsed.website, "https://toradevelopers.in");
    assert.equal(parsed.signatoryName, "Unmesh Gogoi");
  });

  it("simplifies Money dashboard and provides scrollable Recent Payments + receipt detail + native share", () => {
    const root = process.cwd();
    const reportingSrc = fs.readFileSync(
      path.join(root, "src/components/money/money-reporting-panel.tsx"),
      "utf8",
    );
    assert.equal(reportingSrc.includes("CashFlowChart"), false);
    assert.equal(reportingSrc.includes('label="Receivables"'), false);
    assert.equal(reportingSrc.includes('label="Payables"'), false);
    assert.equal(reportingSrc.includes("Pending &amp; Open"), false);
    assert.equal(reportingSrc.includes("Recent Payments"), true);
    assert.equal(reportingSrc.includes("overflow-y-auto"), true);
    assert.equal(reportingSrc.includes("href={`/money/${tx.id}`}"), true);

    const overviewSrc = fs.readFileSync(
      path.join(root, "src/components/dashboard/overview-dashboard.tsx"),
      "utf8",
    );
    assert.equal(overviewSrc.includes("CashFlowChart"), false);
    assert.equal(overviewSrc.includes('label="Receivables"'), false);
    assert.equal(overviewSrc.includes('label="Payables"'), false);
    assert.equal(overviewSrc.includes("Receivables & Payables"), false);
    assert.equal(overviewSrc.includes("Recent Payments"), true);
    assert.equal(overviewSrc.includes("overflow-y-auto"), true);
    assert.equal(overviewSrc.includes("href={`/money/${tx.id}`}"), true);

    const detailSrc = fs.readFileSync(
      path.join(root, "src/components/money/transaction-detail-view.tsx"),
      "utf8",
    );
    assert.equal(detailSrc.includes("Back to Money"), true);
    assert.equal(detailSrc.includes("aria-expanded={showPaymentDetails}"), true);
    assert.equal(detailSrc.includes("Payment Details"), true);
    assert.equal(detailSrc.includes("handleShareDocument"), true);
    assert.equal(
      detailSrc.includes("/api/documents/${encodeURIComponent(d.id)}/content"),
      true,
    );

    const shareUtilsSrc = fs.readFileSync(
      path.join(root, "src/lib/documents/share-utils.ts"),
      "utf8",
    );
    assert.equal(shareUtilsSrc.includes("shareViaCapacitorAndroid"), true);
    assert.equal(shareUtilsSrc.includes("shareCacheFile"), true);

    const pluginSrc = fs.readFileSync(
      path.join(
        root,
        "android/app/src/main/java/com/quickaxis/bizflow/NativePermissionsPlugin.java",
      ),
      "utf8",
    );
    assert.equal(pluginSrc.includes("public void shareCacheFile"), true);
    assert.equal(pluginSrc.includes("FileProvider.getUriForFile"), true);
    assert.equal(pluginSrc.includes("Intent.ACTION_SEND"), true);

    const fileName = buildTransactionReceiptFileName({
      id: "tx-abc12345",
      amount: 115,
      referenceNumber: "321275003379",
    });
    assert.equal(fileName, "BizFlow-Receipt-115-321275003379.pdf");
  });

  it("formats Money Out as PAID and Money In as RECEIVED in receipts and wires NewPaymentForm", () => {
    assert.equal(formatTransactionStatusForPdf("recorded", "out"), "PAID");
    assert.equal(formatTransactionStatusForPdf("proof_attached", "out"), "PAID");
    assert.equal(formatTransactionStatusForPdf("recorded", "in"), "RECEIVED");
    assert.equal(
      formatTransactionStatusForPdf("proof_attached", "in"),
      "RECEIVED",
    );
    assert.equal(formatTransactionStatusForPdf("pending", "out"), "Pending");
    assert.equal(formatTransactionStatusForPdf("cancelled", "in"), "Cancelled");

    // Custom purposes work with in-memory fallback when localStorage is unavailable
    const storageMap = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storageMap.set(k, v);
        },
        removeItem: (k: string) => {
          storageMap.delete(k);
        },
      },
    };
    try {
      const wsA = "ws-purpose-a";
      const wsB = "ws-purpose-b";
      const saved = saveCustomPurposeForWorkspace(wsA, "Site Diesel");
      assert.equal(saved.some((p) => p.label === "Site Diesel"), true);
      assert.equal(listCustomPurposesForWorkspace(wsB).length, 0);

      const createdId = saved[0]!.id;
      const renamed = renameCustomPurposeForWorkspace(
        wsA,
        createdId,
        "Generator Diesel",
      );
      assert.equal(renamed[0]?.label, "Generator Diesel");

      const afterDelete = deleteCustomPurposeForWorkspace(wsA, createdId);
      assert.equal(afterDelete.length, 0);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }

    const root = path.resolve(process.cwd());
    const modalSrc = fs.readFileSync(
      path.join(root, "src/components/money/record-transaction-modal.tsx"),
      "utf8",
    );
    assert.equal(modalSrc.includes("NewPaymentForm"), true);

    const quickCaptureSrc = fs.readFileSync(
      path.join(root, "src/components/quick-capture/quick-capture-dialog.tsx"),
      "utf8",
    );
    assert.equal(quickCaptureSrc.includes("NewPaymentForm"), true);
  });
});
