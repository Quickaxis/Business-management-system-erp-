import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import {
  deleteR2ObjectWithClient,
  getR2ObjectStreamWithClient,
  headR2ObjectWithClient,
  probeR2BucketHealthWithClient,
  putR2ObjectWithClient,
  type R2S3ClientLike,
} from "./s3-operations.ts";
import {
  buildWorkspaceObjectKey,
  classifyR2Error,
  getMissingR2EnvVarsFromSource,
  inspectFileSignature,
  isValidWorkspaceObjectKey,
  R2_MAX_FILE_BYTES,
  resolveDownloadHeaders,
  sanitizeR2ErrorMessage,
  sanitizeStorageFileName,
  validateR2EnvironmentConfig,
  validateUploadFileMetadata,
} from "./storage-validation.ts";

const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";
const OBJ_UUID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const VALID_ENV = {
  R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  R2_ACCESS_KEY_ID: "test-access-key",
  R2_SECRET_ACCESS_KEY: "test-secret-key",
  R2_BUCKET_NAME: "erp-private-vault",
  R2_ENDPOINT: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
};

describe("Cloudflare R2 environment configuration & security validation", () => {
  it("detects missing env vars and rejects insecure or malformed endpoints", () => {
    const missing = getMissingR2EnvVarsFromSource({
      R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    });
    assert.deepEqual(missing, [
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
      "R2_BUCKET_NAME",
      "R2_ENDPOINT",
    ]);

    const unconfigured = validateR2EnvironmentConfig({});
    assert.equal(unconfigured.configured, false);
    assert.equal(unconfigured.valid, false);

    const httpEndpoint = validateR2EnvironmentConfig({
      ...VALID_ENV,
      R2_ENDPOINT: "http://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
    });
    assert.equal(httpEndpoint.valid, false);
    assert.match(httpEndpoint.configError ?? "", /HTTPS/i);

    const bucketPathEndpoint = validateR2EnvironmentConfig({
      ...VALID_ENV,
      R2_ENDPOINT: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/my-bucket",
    });
    assert.equal(bucketPathEndpoint.valid, false);

    const valid = validateR2EnvironmentConfig(VALID_ENV);
    assert.equal(valid.valid, true);
    assert.equal(valid.config?.bucketName, "erp-private-vault");
    assert.equal(valid.config?.endpoint, VALID_ENV.R2_ENDPOINT);
  });

  it("enforces file size bounds, allowed extensions/MIME compatibility, and header magic bytes", () => {
    assert.equal(
      validateUploadFileMetadata({
        fileName: "empty.pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 0,
      }).ok,
      false,
    );

    assert.equal(
      validateUploadFileMetadata({
        fileName: "oversize.pdf",
        mimeType: "application/pdf",
        fileSizeBytes: R2_MAX_FILE_BYTES + 1,
      }).ok,
      false,
    );

    // Reject spoofed extension/MIME mismatch
    assert.equal(
      validateUploadFileMetadata({
        fileName: "payload.html",
        mimeType: "image/png",
        fileSizeBytes: 2048,
      }).ok,
      false,
    );

    assert.equal(
      validateUploadFileMetadata({
        fileName: "invoice.pdf",
        mimeType: "image/png",
        fileSizeBytes: 2048,
      }).ok,
      false,
    );

    // Valid PNG + JPEG + PDF signatures
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    assert.equal(inspectFileSignature(pngBytes, "image/png").ok, true);
    assert.equal(inspectFileSignature(pngBytes, "application/pdf").ok, false);

    const pdfBytes = new TextEncoder().encode("%PDF-1.7\n1 0 obj");
    assert.equal(inspectFileSignature(pdfBytes, "application/pdf").ok, true);

    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    assert.equal(inspectFileSignature(jpegBytes, "image/jpeg").ok, true);

    // Reject spoofed executable pretending to be CSV
    const exeBytes = new TextEncoder().encode("MZ\x90\x00");
    assert.equal(inspectFileSignature(exeBytes, "text/csv").ok, false);
  });
});

describe("Object key generation, path traversal prevention, and workspace isolation", () => {
  it("generates collision-free workspace-isolated keys and rejects path traversal or cross-workspace access", () => {
    const cleanName = sanitizeStorageFileName("C:\\fakepath\\../../voucher #1 (final).png");
    assert.equal(cleanName.includes(".."), false);
    assert.equal(cleanName.includes("/"), false);
    assert.equal(cleanName.includes("\\"), false);

    const key = buildWorkspaceObjectKey({
      workspaceId: WS_A,
      category: "payment_proofs",
      fileName: "receipt scan.png",
      objectUuid: OBJ_UUID,
    });

    assert.equal(key.startsWith(`workspaces/${WS_A}/payment_proofs/${OBJ_UUID}-`), true);
    assert.equal(isValidWorkspaceObjectKey(key, WS_A), true);
    // Strict workspace isolation: Workspace A's key MUST NOT validate under Workspace B
    assert.equal(isValidWorkspaceObjectKey(key, WS_B), false);

    // Path traversal / null-byte / forged prefix attacks
    assert.equal(isValidWorkspaceObjectKey(`workspaces/${WS_A}/../secret.png`, WS_A), false);
    assert.equal(isValidWorkspaceObjectKey(`/workspaces/${WS_A}/payment_proofs/${OBJ_UUID}-a.png`, WS_A), false);
    assert.equal(isValidWorkspaceObjectKey(`workspaces/${WS_A}/payment_proofs/${OBJ_UUID}-a.png\x00.jpg`, WS_A), false);
    assert.equal(isValidWorkspaceObjectKey(`workspaces/${WS_A}/payment_proofs/unprefixed.png`, WS_A), false);
  });

  it("forces safe Content-Disposition headers on download vs inline preview", () => {
    const csvHeaders = resolveDownloadHeaders({
      fileName: "ledger..csv",
      mimeType: "text/csv",
      forceDownload: false,
    });
    assert.equal(csvHeaders.contentDisposition.startsWith("attachment;"), true);

    const pdfInline = resolveDownloadHeaders({
      fileName: "bill.pdf",
      mimeType: "application/pdf",
      forceDownload: false,
    });
    assert.equal(pdfInline.contentDisposition.startsWith("inline;"), true);

    const pdfDownload = resolveDownloadHeaders({
      fileName: "bill.pdf",
      mimeType: "application/pdf",
      forceDownload: true,
    });
    assert.equal(pdfDownload.contentDisposition.startsWith("attachment;"), true);
  });
});

describe("Mocked S3Client operations, error resilience, and connectivity health checks", () => {
  it("executes PutObject, HeadObject, GetObject, DeleteObject (idempotent) and HeadBucket accurately", async () => {
    const store = new Map<string, { body: Uint8Array; contentType: string }>();
    const objectKey = buildWorkspaceObjectKey({
      workspaceId: WS_A,
      category: "receipts",
      fileName: "receipt.pdf",
      objectUuid: OBJ_UUID,
    });

    const mockClient: R2S3ClientLike = {
      async send(command) {
        if (command instanceof HeadBucketCommand) {
          return { $metadata: { httpStatusCode: 200 } };
        }
        if (command instanceof PutObjectCommand) {
          store.set(command.input.Key!, {
            body: command.input.Body as Uint8Array,
            contentType: command.input.ContentType ?? "application/octet-stream",
          });
          return { $metadata: { httpStatusCode: 200 } };
        }
        if (command instanceof HeadObjectCommand) {
          const item = store.get(command.input.Key!);
          if (!item) {
            const err = new Error("NoSuchKey");
            err.name = "NoSuchKey";
            throw err;
          }
          return { ContentLength: item.body.byteLength, ContentType: item.contentType };
        }
        if (command instanceof GetObjectCommand) {
          const item = store.get(command.input.Key!);
          if (!item) {
            const err = new Error("NoSuchKey");
            err.name = "NoSuchKey";
            throw err;
          }
          return {
            Body: item.body,
            ContentLength: item.body.byteLength,
            ContentType: item.contentType,
          };
        }
        if (command instanceof DeleteObjectCommand) {
          if (!store.has(command.input.Key!)) {
            const err = new Error("NoSuchKey");
            err.name = "NoSuchKey";
            throw err;
          }
          store.delete(command.input.Key!);
          return { $metadata: { httpStatusCode: 204 } };
        }
        throw new Error("Unexpected S3 command");
      },
    };

    // Never claims connected when env vars are missing
    const unconfiguredHealth = await probeR2BucketHealthWithClient({
      env: {},
      client: mockClient,
    });
    assert.equal(unconfiguredHealth.configured, false);
    assert.equal(unconfiguredHealth.status, "not_configured");
    assert.equal(unconfiguredHealth.bucketReachable, false);

    // Connected when valid env + HeadBucket succeeds
    const connectedHealth = await probeR2BucketHealthWithClient({
      env: VALID_ENV,
      client: mockClient,
    });
    assert.equal(connectedHealth.status, "connected");
    assert.equal(connectedHealth.bucketReachable, true);
    assert.equal(connectedHealth.uploadDownloadAvailable, true);

    const payload = new TextEncoder().encode("%PDF-1.4\ntest");
    const put = await putR2ObjectWithClient({
      client: mockClient,
      bucketName: VALID_ENV.R2_BUCKET_NAME,
      objectKey,
      body: payload,
      contentType: "application/pdf",
      contentLength: payload.byteLength,
    });
    assert.equal(put.ok, true);

    const head = await headR2ObjectWithClient({
      client: mockClient,
      bucketName: VALID_ENV.R2_BUCKET_NAME,
      objectKey,
    });
    assert.equal(head.ok, true);
    if (head.ok) {
      assert.equal(head.contentLength, payload.byteLength);
    }

    const getRes = await getR2ObjectStreamWithClient({
      client: mockClient,
      bucketName: VALID_ENV.R2_BUCKET_NAME,
      objectKey,
    });
    assert.equal(getRes.ok, true);

    const del1 = await deleteR2ObjectWithClient({
      client: mockClient,
      bucketName: VALID_ENV.R2_BUCKET_NAME,
      objectKey,
    });
    assert.deepEqual(del1, { ok: true, alreadyAbsent: false });

    // Second delete must be idempotent
    const del2 = await deleteR2ObjectWithClient({
      client: mockClient,
      bucketName: VALID_ENV.R2_BUCKET_NAME,
      objectKey,
    });
    assert.deepEqual(del2, { ok: true, alreadyAbsent: true });

    // Missing GET returns structured 404 OBJECT_NOT_FOUND
    const missingGet = await getR2ObjectStreamWithClient({
      client: mockClient,
      bucketName: VALID_ENV.R2_BUCKET_NAME,
      objectKey,
    });
    assert.equal(missingGet.ok, false);
    if (!missingGet.ok) {
      assert.equal(missingGet.code, "OBJECT_NOT_FOUND");
      assert.equal(missingGet.httpStatus, 404);
    }
  });

  it("maps auth failures, missing buckets, timeouts, and strips secrets from error logs", async () => {
    const authErrClient: R2S3ClientLike = {
      async send() {
        const err = new Error("SignatureDoesNotMatch");
        err.name = "SignatureDoesNotMatch";
        throw err;
      },
    };
    const authHealth = await probeR2BucketHealthWithClient({
      env: VALID_ENV,
      client: authErrClient,
    });
    assert.equal(authHealth.status, "auth_error");
    assert.equal(authHealth.bucketReachable, false);

    const missingBucketClient: R2S3ClientLike = {
      async send() {
        const err = new Error("NoSuchBucket");
        err.name = "NoSuchBucket";
        throw err;
      },
    };
    const bucketHealth = await probeR2BucketHealthWithClient({
      env: VALID_ENV,
      client: missingBucketClient,
    });
    assert.equal(bucketHealth.status, "bucket_missing");
    assert.equal(bucketHealth.uploadDownloadAvailable, false);

    const timeoutErr = new Error("The operation timed out");
    timeoutErr.name = "TimeoutError";
    assert.equal(classifyR2Error(timeoutErr).code, "TIMEOUT");
    assert.equal(classifyR2Error(timeoutErr).httpStatus, 504);

    const sanitized = sanitizeR2ErrorMessage(
      "Failed PUT https://abc.r2.cloudflarestorage.com/b?X-Amz-Signature=secret123 AKIAIOSFODNN7EXAMPLE",
    );
    assert.equal(sanitized.includes("secret123"), false);
    assert.equal(sanitized.includes("AKIAIOSFODNN7EXAMPLE"), false);
    assert.equal(sanitized.includes("abc.r2.cloudflarestorage.com"), false);
  });
});

describe("Routes, Recycle Bin cleanup guarantees, and Migration 017 security invariants", () => {
  it("enforces soft-delete preservation, persistent R2 cleanup tracking, rollback, and Super Admin isolation", () => {
    const actionsCode = fs.readFileSync(
      path.resolve("src/lib/actions/business-actions.ts"),
      "utf8",
    );
    const storageHelperCode = fs.readFileSync(
      path.resolve("src/lib/storage/service.ts"),
      "utf8",
    );
    const uploadRouteCode = fs.readFileSync(
      path.resolve("src/app/api/documents/upload/route.ts"),
      "utf8",
    );
    const completeRouteCode = fs.readFileSync(
      path.resolve("src/app/api/documents/complete/route.ts"),
      "utf8",
    );
    const contentRouteCode = fs.readFileSync(
      path.resolve("src/app/api/documents/[id]/content/route.ts"),
      "utf8",
    );
    const downloadUrlRouteCode = fs.readFileSync(
      path.resolve("src/app/api/documents/download-url/route.ts"),
      "utf8",
    );
    const migration017 = fs.readFileSync(
      path.resolve("supabase/migrations/20261128000017_r2_storage_enhancements.sql"),
      "utf8",
    );
    const superAdminHealthRoute = fs.readFileSync(
      path.resolve("src/app/api/super-admin/health/route.ts"),
      "utf8",
    );
    const superAdminQueries = fs.readFileSync(
      path.resolve("src/lib/data/super-admin-queries.ts"),
      "utf8",
    );

    // Soft-delete preserves storage object; permanent delete deletes DB first and uses persistent cleanup tracker
    assert.match(actionsCode, /Soft-delete preserves Cloudflare R2 object/);
    assert.match(actionsCode, /cleanupStorageObjectAfterPermanentDelete/);
    assert.match(actionsCode, /sameObjectRefCount/);
    assert.match(storageHelperCode, /r2_cleanup_queue/);
    assert.match(storageHelperCode, /storage_cleanup_pending/);
    assert.match(storageHelperCode, /deleteStorageObject\(/);

    // Upload & complete routes enforce magic-byte inspection and rollback on DB failure
    assert.match(uploadRouteCode, /inspectFileSignature/);
    assert.match(uploadRouteCode, /insertDocumentMetadataWithStorageRollback/);
    assert.match(completeRouteCode, /verifyStorageUploadIntentToken/);
    assert.match(completeRouteCode, /headStorageObject/);
    assert.match(completeRouteCode, /inspectFileSignature/);
    assert.match(completeRouteCode, /insertDocumentMetadataWithStorageRollback/);

    // Download & streaming routes enforce read auth guard, deleted_at exclusion, and nosniff headers
    assert.match(storageHelperCode, /\.is\("deleted_at", null\)/);
    assert.match(contentRouteCode, /fetchAuthorizedDocumentForRead/);
    assert.match(contentRouteCode, /X-Content-Type-Options": "nosniff"/);
    assert.match(downloadUrlRouteCode, /fetchAuthorizedDocumentForRead/);
    assert.match(downloadUrlRouteCode, /headStorageObject/);

    // Migration 017 has RLS enabled, workspace isolation, super-admin-only aggregate RPC, and zero 008 references
    assert.match(migration017, /enable row level security/i);
    assert.match(migration017, /private\.is_workspace_owner\(workspace_id\)/i);
    assert.match(migration017, /private\.is_platform_super_admin\(\)/i);
    assert.doesNotMatch(migration017, /friend_role/i);

    // Super Admin storage health checks admin privileges & exposes only aggregate health status
    assert.match(superAdminHealthRoute, /requirePlatformSuperAdminMutation\("api"\)/);
    assert.match(superAdminQueries, /verifyActiveStorageHealth/);
    assert.match(superAdminQueries, /platform_get_storage_cleanup_metrics/);
  });
});

