import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  EMPTY_BUFFER_SHA256_HEX,
  normalizeSha256Hex,
  runScreenshotDuplicateCheck,
  type DuplicateDocumentSummary,
  type DuplicateScanJobSummary,
  type DuplicateTransactionSummary,
} from "./scan-duplicate-check.ts";

/**
 * Builds a minimal valid PNG byte buffer whose IDAT/tEXt payload varies by `label`
 * so each fixture represents a distinct real PNG image file.
 */
function makeDistinctPngBytes(label: string): Uint8Array {
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.from([
    0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01,
    0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00,
    0x90, 0x77, 0x53, 0xde,
  ]);
  const payload = Buffer.from(label, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length, 0);
  const tag = Buffer.from("tEXt", "ascii");
  const iend = Buffer.from([
    0x00, 0x00, 0x00, 0x00,
    0x49, 0x45, 0x4e, 0x44,
    0xae, 0x42, 0x60, 0x82,
  ]);
  return new Uint8Array(Buffer.concat([pngSig, ihdr, len, tag, payload, iend]));
}

function sha256(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex").toLowerCase();
}

describe("Screenshot Byte-Hash Duplicate Detection", () => {
  const imgA = makeDistinctPngBytes("upi-receipt-a-2500-utr-111");
  const imgB = makeDistinctPngBytes("upi-receipt-b-4800-utr-222");
  const imgC = makeDistinctPngBytes("upi-receipt-c-9900-utr-333");

  const hashA = sha256(imgA);
  const hashB = sha256(imgB);
  const hashC = sha256(imgC);

  function createInMemoryDeps() {
    const txs = new Map<string, DuplicateTransactionSummary[]>();
    const jobs = new Map<string, (DuplicateScanJobSummary & { contentHash: string })[]>();
    const docs = new Map<string, Map<string, DuplicateDocumentSummary & { contentHash: string }>>();

    return {
      addTx(workspaceId: string, tx: DuplicateTransactionSummary) {
        const list = txs.get(workspaceId) ?? [];
        list.push(tx);
        txs.set(workspaceId, list);
      },
      addJob(workspaceId: string, job: DuplicateScanJobSummary & { contentHash: string }) {
        const list = jobs.get(workspaceId) ?? [];
        list.unshift(job);
        jobs.set(workspaceId, list);
      },
      addDoc(workspaceId: string, doc: DuplicateDocumentSummary & { contentHash: string }) {
        const map = docs.get(workspaceId) ?? new Map();
        map.set(doc.id, doc);
        docs.set(workspaceId, map);
      },
      deps: {
        findTransactionByRef: async (workspaceId: string, referenceNumber: string) => {
          const list = txs.get(workspaceId) ?? [];
          return (
            list.find(
              (t) =>
                t.referenceNumber.toLowerCase() === referenceNumber.toLowerCase(),
            ) ?? null
          );
        },
        findScanJobsByHash: async (workspaceId: string, contentHash: string) => {
          return (jobs.get(workspaceId) ?? []).filter(
            (j) => j.contentHash === contentHash,
          );
        },
        findActiveDocumentByHash: async (
          workspaceId: string,
          contentHash: string,
          excludeDocumentIds: string[],
        ) => {
          const excluded = new Set(excludeDocumentIds);
          const map = docs.get(workspaceId);
          if (!map) return null;
          for (const doc of map.values()) {
            if (excluded.has(doc.id)) continue;
            if (doc.contentHash === contentHash) {
              return { id: doc.id, title: doc.title, fileName: doc.fileName };
            }
          }
          return null;
        },
      },
    };
  }

  it("accepts distinct screenshots A, B, C without false duplicates", async () => {
    assert.notEqual(hashA, hashB);
    assert.notEqual(hashB, hashC);
    assert.notEqual(hashA, hashC);

    const store = createInMemoryDeps();
    const ws = "ws-1";

    // Upload Image A -> accepted
    const resA = await runScreenshotDuplicateCheck(store.deps, {
      workspaceId: ws,
      contentHash: hashA,
    });
    assert.equal(resA.ok, true);
    assert.equal(resA.result.isDuplicate, false);
    assert.equal(resA.result.duplicateKind, "none");
    store.addJob(ws, {
      id: "job-a",
      status: "saved",
      documentId: "doc-a",
      transactionId: "tx-a",
      duplicateTransactionId: null,
      fileName: "screenshot-a.png",
      createdAt: "2026-12-03T10:00:00Z",
      errorMessage: null,
      contentHash: hashA,
    });
    store.addDoc(ws, {
      id: "doc-a",
      title: "Payment Screenshot — screenshot-a.png",
      fileName: "screenshot-a.png",
      contentHash: hashA,
    });

    // Upload Image B -> accepted (NOT blocked by Image A!)
    const resB = await runScreenshotDuplicateCheck(store.deps, {
      workspaceId: ws,
      contentHash: hashB,
    });
    assert.equal(resB.ok, true);
    assert.equal(resB.result.isDuplicate, false);
    store.addJob(ws, {
      id: "job-b",
      status: "queued",
      documentId: "doc-b",
      transactionId: null,
      duplicateTransactionId: null,
      fileName: "screenshot-b.png",
      createdAt: "2026-12-03T10:01:00Z",
      errorMessage: null,
      contentHash: hashB,
    });
    store.addDoc(ws, {
      id: "doc-b",
      title: "Payment Screenshot (Queued AI Scan) — screenshot-b.png",
      fileName: "screenshot-b.png",
      contentHash: hashB,
    });

    // Upload Image C -> accepted (NOT blocked by Image A or B!)
    const resC = await runScreenshotDuplicateCheck(store.deps, {
      workspaceId: ws,
      contentHash: hashC,
    });
    assert.equal(resC.ok, true);
    assert.equal(resC.result.isDuplicate, false);
  });

  it("detects identical image bytes even with a different filename and distinguishes job states", async () => {
    const store = createInMemoryDeps();
    const ws = "ws-1";

    // Image A saved
    store.addJob(ws, {
      id: "job-a",
      status: "saved",
      documentId: "doc-a",
      transactionId: "tx-a",
      duplicateTransactionId: null,
      fileName: "original-name.png",
      createdAt: "2026-12-03T10:00:00Z",
      errorMessage: null,
      contentHash: hashA,
    });
    const dupA = await runScreenshotDuplicateCheck(store.deps, {
      workspaceId: ws,
      contentHash: sha256(makeDistinctPngBytes("upi-receipt-a-2500-utr-111")),
    });
    assert.equal(dupA.result.isDuplicate, true);
    assert.equal(dupA.result.duplicateKind, "completed_scan");
    assert.equal(dupA.result.message, "This screenshot has already been scanned.");

    // Image B queued
    store.addJob(ws, {
      id: "job-b",
      status: "queued",
      documentId: "doc-b",
      transactionId: null,
      duplicateTransactionId: null,
      fileName: "img-b.png",
      createdAt: "2026-12-03T10:01:00Z",
      errorMessage: null,
      contentHash: hashB,
    });
    const dupBQueued = await runScreenshotDuplicateCheck(store.deps, {
      workspaceId: ws,
      contentHash: hashB,
    });
    assert.equal(dupBQueued.result.isDuplicate, true);
    assert.equal(dupBQueued.result.duplicateKind, "queued_job");
    assert.equal(
      dupBQueued.result.message,
      "This screenshot is already waiting to be processed.",
    );

    // Image C processing
    store.addJob(ws, {
      id: "job-c",
      status: "processing",
      documentId: "doc-c",
      transactionId: null,
      duplicateTransactionId: null,
      fileName: "img-c.png",
      createdAt: "2026-12-03T10:02:00Z",
      errorMessage: null,
      contentHash: hashC,
    });
    const dupCProc = await runScreenshotDuplicateCheck(store.deps, {
      workspaceId: ws,
      contentHash: hashC,
    });
    assert.equal(dupCProc.result.isDuplicate, true);
    assert.equal(dupCProc.result.duplicateKind, "processing_job");
    assert.equal(
      dupCProc.result.message,
      "This screenshot is currently being processed.",
    );
  });

  it("allows retry when previous scan job failed, even if its queued document still exists", async () => {
    const store = createInMemoryDeps();
    const ws = "ws-1";

    store.addJob(ws, {
      id: "job-c-failed",
      status: "failed",
      documentId: "doc-c-failed",
      transactionId: null,
      duplicateTransactionId: null,
      fileName: "img-c.png",
      createdAt: "2026-12-03T10:00:00Z",
      errorMessage: "Gemini timeout",
      contentHash: hashC,
    });
    store.addDoc(ws, {
      id: "doc-c-failed",
      title: "Payment Screenshot (Queued AI Scan) — img-c.png",
      fileName: "img-c.png",
      contentHash: hashC,
    });

    const retryRes = await runScreenshotDuplicateCheck(store.deps, {
      workspaceId: ws,
      contentHash: hashC,
    });
    assert.equal(retryRes.ok, true);
    assert.equal(retryRes.result.isDuplicate, false);
    assert.equal(retryRes.result.canRetry, true);
    assert.equal(retryRes.result.duplicateKind, "none");
  });

  it("scopes duplicate detection to the active workspace and detects recorded UTR references", async () => {
    const store = createInMemoryDeps();
    store.addDoc("ws-1", {
      id: "doc-a",
      title: "Payment Proof",
      fileName: "a.png",
      contentHash: hashA,
    });
    store.addTx("ws-1", {
      id: "tx-1",
      purpose: "Vendor Payment",
      amount: 2500,
      transactionDate: "2026-12-03",
      referenceNumber: "320444230544",
      direction: "out",
    });

    // Different workspace should NOT see ws-1 duplicate
    const crossWs = await runScreenshotDuplicateCheck(store.deps, {
      workspaceId: "ws-2",
      contentHash: hashA,
      referenceNumber: "320444230544",
    });
    assert.equal(crossWs.result.isDuplicate, false);

    // Same workspace with matching UTR returns recorded_transaction
    const sameWsTx = await runScreenshotDuplicateCheck(store.deps, {
      workspaceId: "ws-1",
      contentHash: hashB,
      referenceNumber: "320444230544",
    });
    assert.equal(sameWsTx.result.isDuplicate, true);
    assert.equal(sameWsTx.result.duplicateKind, "recorded_transaction");
    assert.equal(
      sameWsTx.result.message,
      "A transaction with this payment reference has already been recorded.",
    );
  });

  it("never produces a false duplicate for missing, invalid, or empty-buffer hashes", async () => {
    assert.equal(normalizeSha256Hex(""), null);
    assert.equal(normalizeSha256Hex("abc"), null);
    assert.equal(normalizeSha256Hex(EMPTY_BUFFER_SHA256_HEX), null);

    const store = createInMemoryDeps();
    const invalidRes = await runScreenshotDuplicateCheck(store.deps, {
      workspaceId: "ws-1",
      contentHash: "not-a-sha256",
    });
    assert.equal(invalidRes.ok, false);
    assert.equal(invalidRes.result.isDuplicate, false);

    const emptyHashRes = await runScreenshotDuplicateCheck(store.deps, {
      workspaceId: "ws-1",
      contentHash: EMPTY_BUFFER_SHA256_HEX,
    });
    assert.equal(emptyHashRes.ok, false);
    assert.equal(emptyHashRes.result.isDuplicate, false);
  });
});

describe("Durable Background Scan Worker & Migration Invariants", () => {
  const root = process.cwd();

  it("exports maxDuration = 60 and schedules server-side after() drain on scan-jobs routes", () => {
    const jobsRoute = fs.readFileSync(
      path.join(root, "src/app/api/money/scan-jobs/route.ts"),
      "utf8",
    );
    const jobIdRoute = fs.readFileSync(
      path.join(root, "src/app/api/money/scan-jobs/[id]/route.ts"),
      "utf8",
    );
    const workerRoute = fs.readFileSync(
      path.join(root, "src/app/api/money/scan-jobs/worker/route.ts"),
      "utf8",
    );

    assert.match(jobsRoute, /export const maxDuration = 60;/);
    assert.match(jobIdRoute, /export const maxDuration = 60;/);
    assert.match(workerRoute, /export const maxDuration = 60;/);
    assert.match(jobsRoute, /after\(async \(\) => \{\s*await drainPaymentScanQueue/);
    assert.match(jobIdRoute, /after\(async \(\) => \{\s*await drainPaymentScanQueue/);
    assert.match(workerRoute, /verifyCronBearerSecret/);
  });

  it("ensures queued jobs do not insert financial transactions before extraction and eligibility checks", () => {
    const jobsRoute = fs.readFileSync(
      path.join(root, "src/app/api/money/scan-jobs/route.ts"),
      "utf8",
    );
    const workerSrc = fs.readFileSync(
      path.join(root, "src/lib/money/scan-job-worker.ts"),
      "utf8",
    );

    // Enqueue route never writes to transactions table directly
    assert.equal(/\.from\(["']transactions["']\)\.insert/.test(jobsRoute), false);
    // Worker enforces worker_token lock, idempotency guard, and eligibility gate
    assert.match(workerSrc, /if \(job\.transaction_id\)/);
    assert.match(workerSrc, /\.eq\("worker_token", workerToken\)/);
    assert.match(workerSrc, /evaluateAutoRecordEligibility/);
  });

  it("references public.document_metadata(id) and includes workspace+hash index in payment_scan_jobs migration", () => {
    const sql = fs.readFileSync(
      path.join(root, "supabase/migrations/20261203000001_payment_scan_jobs.sql"),
      "utf8",
    );
    assert.equal(/references\s+public\.documents\(/i.test(sql), false);
    assert.match(sql, /references\s+public\.document_metadata\(id\)/i);
    assert.match(sql, /payment_scan_jobs_ws_hash_idx/);
    assert.match(sql, /drop trigger if exists payment_scan_jobs_set_updated_at/i);
  });
});

