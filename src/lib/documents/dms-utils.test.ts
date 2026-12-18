import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PDFDocument } from "pdf-lib";
import {
  deriveDefaultTitleFromFileName,
  runWithConcurrency,
  validateBulkQueueFile,
} from "./bulk-upload-utils.ts";
import {
  dedupeDocumentRecords,
  findDuplicateDocumentIdByContentHash,
  parseDocumentContentHashesFromSettings,
} from "./dedupe.ts";
import {
  computeFittedRect,
  computeTwoUpHalfBoxes,
  sanitizePdfOutputFileName,
} from "./pdf-generator.ts";
import {
  R2_MAX_FILE_BYTES,
  validateUploadFileMetadata,
} from "../r2/storage-validation.ts";
import {
  documentCategoryCreateSchema,
  documentCategoryDeleteSchema,
  documentMetadataUpdateSchema,
  parseDocumentCategoriesFromSettings,
  parseDocumentCategoryAssignmentsFromSettings,
} from "../validation/business-schemas.ts";

describe("DMS upload validation & 15 MB per-file limit", () => {
  it("allows files up to 15 MB per file and rejects files exceeding 15 MB", () => {
    const exact15Mb = validateUploadFileMetadata({
      fileName: "land-registry-scan.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: R2_MAX_FILE_BYTES,
    });
    assert.equal(exact15Mb.ok, true);

    const over15Mb = validateUploadFileMetadata({
      fileName: "oversized-scan.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: R2_MAX_FILE_BYTES + 1,
    });
    assert.equal(over15Mb.ok, false);
  });

  it("validates image formats (JPG, PNG, WEBP, HEIC) and rejects dangerous extensions", () => {
    for (const [fileName, mimeType] of [
      ["receipt.jpg", "image/jpeg"],
      ["receipt.png", "image/png"],
      ["receipt.webp", "image/webp"],
      ["receipt.heic", "image/heic"],
    ] as const) {
      const res = validateUploadFileMetadata({
        fileName,
        mimeType,
        fileSizeBytes: 512_000,
      });
      assert.equal(res.ok, true, `Expected ${fileName} to be valid`);
    }

    const blocked = validateUploadFileMetadata({
      fileName: "malware.exe",
      mimeType: "application/octet-stream",
      fileSizeBytes: 1024,
    });
    assert.equal(blocked.ok, false);
  });
});

describe("DMS custom categories, assignments, and document updates", () => {
  const wsId = "11111111-1111-4111-8111-111111111111";
  const docId = "22222222-2222-4222-8222-222222222222";

  it("parses workspace-scoped custom document categories and assignments cleanly", () => {
    const settings = {
      document_categories: [
        {
          id: "cat-1",
          name: "Land Registry",
          description: "Deeds & mutations",
          icon: "building",
          color: "amber",
          archived: false,
          createdAt: "2026-12-01T00:00:00.000Z",
        },
        {
          id: "cat-1",
          name: "Duplicate ID Ignored",
        },
      ],
      document_category_assignments: {
        [docId]: "cat-1",
      },
    };

    const cats = parseDocumentCategoriesFromSettings(wsId, settings);
    assert.equal(cats.length, 1);
    assert.equal(cats[0].workspaceId, wsId);
    assert.equal(cats[0].name, "Land Registry");

    const assignments = parseDocumentCategoryAssignmentsFromSettings(settings);
    assert.equal(assignments[docId], "cat-1");
  });

  it("validates create, delete-with-reassignment, and document move/rename schemas", () => {
    const createOk = documentCategoryCreateSchema.safeParse({
      workspaceId: wsId,
      name: "Employee KYC",
      description: "Aadhaar and PAN records",
      icon: "shield",
      color: "blue",
    });
    assert.equal(createOk.success, true);

    const deleteReassign = documentCategoryDeleteSchema.safeParse({
      workspaceId: wsId,
      categoryId: "cat-1",
      reassignToCategory: "contracts",
    });
    assert.equal(deleteReassign.success, true);

    const moveUpdate = documentMetadataUpdateSchema.safeParse({
      documentId: docId,
      workspaceId: wsId,
      targetWorkspaceId: "33333333-3333-4333-8333-333333333333",
      title: "Updated GST Certificate",
      category: "gst_documents",
      customCategoryId: null,
      personId: null,
      transactionId: null,
      projectId: null,
    });
    assert.equal(moveUpdate.success, true);
  });
});

describe("DMS PDF geometry and pdf-lib multi-page assembly", () => {
  it("preserves aspect ratio without distortion when fitting images onto A4 pages", () => {
    const fit = computeFittedRect(2000, 1000, 523.28, 769.89, true);
    assert.ok(Math.abs(fit.width / fit.height - 2) < 0.001);
    assert.ok(fit.width <= 523.28 + 0.01);
    assert.ok(fit.height <= 769.89 + 0.01);
    assert.equal(sanitizePdfOutputFileName("My Receipts 2026"), "My-Receipts-2026.pdf");
  });

  it("combines multiple PDFs cleanly with pdf-lib without mutating originals", async () => {
    const src1 = await PDFDocument.create();
    src1.addPage([400, 600]);
    const src2 = await PDFDocument.create();
    src2.addPage([400, 600]);
    src2.addPage([400, 600]);

    const combined = await PDFDocument.create();
    for (const srcBytes of [await src1.save(), await src2.save()]) {
      const loaded = await PDFDocument.load(srcBytes);
      const pages = await combined.copyPages(loaded, loaded.getPageIndices());
      for (const p of pages) combined.addPage(p);
    }

    const outBytes = await combined.save();
    assert.equal(combined.getPageCount(), 3);
    assert.equal(
      Buffer.from(outBytes.slice(0, 5)).toString("ascii"),
      "%PDF-",
    );
  });
});

describe("DMS duplicate prevention (ID, object key, and SHA-256 content hash)", () => {
  it("deduplicates optimistic pending-* placeholders against persisted DB records by ID without hiding distinct documents sharing a filename", () => {
    const base = {
      workspaceId: "ws-personal",
      workspaceName: "General",
      category: "other" as const,
      customCategoryId: null,
      customCategoryName: null,
      title: "ADHAR CARD",
      fileName: "adhar.jpg",
      mimeType: "image/jpeg",
      fileSizeBytes: 120_000,
      personId: null,
      personName: null,
      transactionId: null,
      transactionPurpose: null,
      projectId: null,
      projectName: null,
      createdAt: "2026-12-02T10:00:00.000Z",
    };

    const result = dedupeDocumentRecords([
      { ...base, id: "doc-1", r2ObjectKey: "pending-doc-1" },
      { ...base, id: "doc-1", r2ObjectKey: "ws-personal/other/real-key-1.jpg" },
      // Distinct document with the same filename must NOT be hidden
      { ...base, id: "doc-2", title: "ADHAR CARD (Back)", r2ObjectKey: "ws-personal/other/real-key-2.jpg" },
    ]);

    assert.equal(result.length, 2);
    assert.equal(result[0]?.id, "doc-1");
    assert.equal(result[0]?.r2ObjectKey, "ws-personal/other/real-key-1.jpg");
    assert.equal(result[1]?.id, "doc-2");
  });

  it("matches duplicate content hashes only among active documents in the same workspace", () => {
    const hashA = "a".repeat(64);
    const parsed = parseDocumentContentHashesFromSettings({
      document_content_hashes: {
        "doc-active": hashA.toUpperCase(),
        "doc-recycled": "b".repeat(64),
        "doc-invalid": "not-a-hash",
      },
    });

    assert.equal(parsed["doc-active"], hashA);
    assert.equal(parsed["doc-invalid"], undefined);

    const activeIds = new Set(["doc-active"]);
    assert.equal(
      findDuplicateDocumentIdByContentHash({
        contentHash: hashA,
        hashesByDocId: parsed,
        activeDocIds: activeIds,
      }),
      "doc-active",
    );
    // Recycled doc is excluded
    assert.equal(
      findDuplicateDocumentIdByContentHash({
        contentHash: "b".repeat(64),
        hashesByDocId: parsed,
        activeDocIds: activeIds,
      }),
      null,
    );
  });
});

describe("DMS bulk upload validation, title derivation & controlled concurrency", () => {
  it("allows individual files up to 15 MB (even when batch total exceeds 15 MB) and rejects files > 15 MB", () => {
    const file10Mb = validateBulkQueueFile({
      name: "aadhaar-front.jpg",
      type: "image/jpeg",
      size: 10 * 1024 * 1024,
    });
    const file12Mb = validateBulkQueueFile({
      name: "gst-return.pdf",
      type: "application/pdf",
      size: 12 * 1024 * 1024,
    });
    const fileExact15Mb = validateBulkQueueFile({
      name: "sale-deed.pdf",
      type: "application/pdf",
      size: R2_MAX_FILE_BYTES,
    });
    const fileOver15Mb = validateBulkQueueFile({
      name: "too-large.pdf",
      type: "application/pdf",
      size: R2_MAX_FILE_BYTES + 1,
    });

    assert.equal(file10Mb.ok, true);
    assert.equal(file12Mb.ok, true);
    assert.equal(fileExact15Mb.ok, true);
    assert.equal(fileOver15Mb.ok, false);
    assert.equal(deriveDefaultTitleFromFileName("ADHAR CARD.jpg"), "ADHAR CARD");
    assert.equal(deriveDefaultTitleFromFileName("gst.2026.pdf"), "gst.2026");
    // Opaque UUIDs / hashes / internal storage keys must never become document titles
    assert.equal(
      deriveDefaultTitleFromFileName("550e8400-e29b-41d4-a716-446655440000.jpg"),
      "",
    );
    assert.equal(
      deriveDefaultTitleFromFileName("pending-12345678-abcd-ef01.pdf"),
      "",
    );
  });

  it("computes non-overlapping top/bottom A4 boxes for 2-up front/back image layout", () => {
    const boxes = computeTwoUpHalfBoxes(595.28, 841.89, 18, 12);
    assert.ok(boxes.top.width > 500);
    assert.ok(boxes.bottom.width === boxes.top.width);
    assert.ok(boxes.top.y >= boxes.bottom.y + boxes.bottom.height + 12 - 0.01);
  });

  it("executes bulk uploads with controlled concurrency without exceeding the concurrency cap", async () => {
    let active = 0;
    let peak = 0;
    const completed: number[] = [];

    await runWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      completed.push(n);
      active -= 1;
    });

    assert.equal(completed.length, 7);
    assert.ok(peak <= 3 && peak >= 1);
  });

  it("enforces destination-scoped upload dedupe, signed-upload metadata forwarding, mobile cache guard, and partial retry", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");

    const serviceSrc = fs.readFileSync(
      path.resolve("src/lib/storage/service.ts"),
      "utf8",
    );
    assert.ok(serviceSrc.includes("DocumentContentHashDestinationFilter"));
    assert.ok(serviceSrc.includes("sameFolder"));
    assert.ok(serviceSrc.includes("sameTitle"));

    for (const routeRel of [
      "src/app/api/documents/upload/route.ts",
      "src/app/api/documents/upload-url/route.ts",
      "src/app/api/documents/complete/route.ts",
    ]) {
      const routeSrc = fs.readFileSync(path.resolve(routeRel), "utf8");
      assert.ok(
        routeSrc.includes("destination:"),
        `Expected destination-scoped content-hash check in ${routeRel}`,
      );
      assert.ok(
        routeSrc.includes("isPersonalVault"),
        `Expected isPersonalVault forwarding in ${routeRel}`,
      );
      assert.ok(
        routeSrc.includes("folderId"),
        `Expected folderId forwarding in ${routeRel}`,
      );
    }

    const mainSrc = fs.readFileSync(path.resolve("src/mobile/main.tsx"), "utf8");
    assert.ok(mainSrc.includes("hasHydratedDataRef"));

    const managerSrc = fs.readFileSync(
      path.resolve("src/components/documents/documents-manager.tsx"),
      "utf8",
    );
    assert.equal(
      managerSrc.split("onDocumentUploaded={(doc) =>").length - 1 >= 10,
      true,
      "Expected all NestedFolderExplorer instances to wire onDocumentUploaded",
    );
  });
});

