import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  classifySupabaseStorageError,
  DEFAULT_SUPABASE_STORAGE_BUCKET,
  evaluateStorageConfiguration,
  isValidSupabaseBucketId,
  resolveActiveStorageProvider,
  sanitizeStorageErrorMessage,
} from "./provider-config.ts";
import {
  createSupabaseSignedDownloadWithClient,
  createSupabaseSignedUploadWithClient,
  deleteSupabaseObjectWithClient,
  getSupabaseObjectHeaderBytesWithClient,
  getSupabaseObjectStreamWithClient,
  headSupabaseObjectWithClient,
  probeSupabaseBucketHealthWithClient,
  putSupabaseObjectWithClient,
  type SupabaseStorageClientLike,
} from "./supabase-provider.ts";

const SUPABASE_BASE_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://putvhowtkzsiunazkseh.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_key",
};

const VALID_R2_ENV = {
  STORAGE_PROVIDER: "r2",
  R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  R2_ACCESS_KEY_ID: "test-access-key",
  R2_SECRET_ACCESS_KEY: "test-secret-key",
  R2_BUCKET_NAME: "erp-private-vault",
  R2_ENDPOINT:
    "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
};

describe("Storage provider selection and Supabase default configuration", () => {
  it("defaults to Supabase Storage with zero R2 credentials required", () => {
    const implicit = resolveActiveStorageProvider({});
    assert.equal(implicit.provider, "supabase");
    assert.equal(implicit.valid, true);

    const evalSupabase = evaluateStorageConfiguration({
      ...SUPABASE_BASE_ENV,
      STORAGE_PROVIDER: "supabase",
      // Notice: all R2_* vars intentionally absent
    });
    assert.equal(evalSupabase.provider, "supabase");
    assert.equal(evalSupabase.configured, true);
    assert.equal(evalSupabase.valid, true);
    assert.equal(evalSupabase.bucketId, DEFAULT_SUPABASE_STORAGE_BUCKET);
    assert.deepEqual(evalSupabase.missingEnvVars, []);
  });

  it("supports optional Cloudflare R2 provider selection and rejects unknown providers or invalid buckets", () => {
    const evalR2Missing = evaluateStorageConfiguration({
      STORAGE_PROVIDER: "r2",
    });
    assert.equal(evalR2Missing.provider, "r2");
    assert.equal(evalR2Missing.valid, false);
    assert.equal(evalR2Missing.missingEnvVars.includes("R2_ACCESS_KEY_ID"), true);

    const evalR2Valid = evaluateStorageConfiguration(VALID_R2_ENV);
    assert.equal(evalR2Valid.provider, "r2");
    assert.equal(evalR2Valid.valid, true);
    assert.equal(evalR2Valid.bucketId, "erp-private-vault");

    const invalidProvider = evaluateStorageConfiguration({
      ...SUPABASE_BASE_ENV,
      STORAGE_PROVIDER: "local_disk",
    });
    assert.equal(invalidProvider.valid, false);
    assert.match(invalidProvider.configError ?? "", /Unsupported STORAGE_PROVIDER/i);

    assert.equal(isValidSupabaseBucketId("business-erp-vault"), true);
    assert.equal(isValidSupabaseBucketId("bad..bucket"), false);
  });
});

describe("Supabase Storage client operations, health verification, and error handling", () => {
  it("verifies private bucket health and rejects public buckets or missing buckets", async () => {
    const privateClient: SupabaseStorageClientLike = {
      async getBucket(id) {
        return {
          data: {
            id,
            name: id,
            public: false,
            file_size_limit: 15_728_640,
          },
          error: null,
        };
      },
      from() {
        throw new Error("Unused");
      },
    };

    const okHealth = await probeSupabaseBucketHealthWithClient({
      env: { ...SUPABASE_BASE_ENV, STORAGE_PROVIDER: "supabase" },
      storageClient: privateClient,
    });
    assert.equal(okHealth.activeProvider, "supabase");
    assert.equal(okHealth.status, "connected");
    assert.equal(okHealth.bucketReachable, true);
    assert.equal(okHealth.uploadDownloadAvailable, true);

    const publicBucketClient: SupabaseStorageClientLike = {
      async getBucket(id) {
        return {
          data: { id, name: id, public: true },
          error: null,
        };
      },
      from() {
        throw new Error("Unused");
      },
    };
    const publicHealth = await probeSupabaseBucketHealthWithClient({
      env: SUPABASE_BASE_ENV,
      storageClient: publicBucketClient,
    });
    assert.equal(publicHealth.status, "invalid_config");
    assert.equal(publicHealth.uploadDownloadAvailable, false);
    assert.match(publicHealth.errorMessage ?? "", /must remain private/i);

    const missingBucketClient: SupabaseStorageClientLike = {
      async getBucket() {
        return { data: null, error: { message: "Bucket not found", status: 404 } };
      },
      from() {
        throw new Error("Unused");
      },
    };
    const missingHealth = await probeSupabaseBucketHealthWithClient({
      env: SUPABASE_BASE_ENV,
      storageClient: missingBucketClient,
    });
    assert.equal(missingHealth.status, "bucket_missing");
    assert.equal(missingHealth.bucketReachable, false);
  });

  it("uploads, heads, inspects bytes, signs upload/download URLs without overwrite, and removes cleanly", async () => {
    const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
    const objectKey =
      "workspaces/11111111-1111-4111-8111-111111111111/payment_proofs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa-proof.pdf";

    let sawUpsertFalseOnSignedUpload = false;

    const mockStorage: SupabaseStorageClientLike = {
      async getBucket(id) {
        return { data: { id, public: false }, error: null };
      },
      from() {
        return {
          async upload(pathKey, body, opts) {
            if (!opts?.upsert && objects.has(pathKey)) {
              return { data: null, error: { message: "The resource already exists", status: 409 } };
            }
            objects.set(pathKey, {
              bytes: body,
              contentType: opts?.contentType ?? "application/octet-stream",
            });
            return { data: { path: pathKey }, error: null };
          },
          async createSignedUploadUrl(pathKey, opts) {
            sawUpsertFalseOnSignedUpload = opts?.upsert === false;
            return {
              data: {
                signedUrl: `https://example.supabase.co/storage/v1/object/upload/sign/business-erp-vault/${pathKey}?token=signed-up`,
                token: "signed-up",
                path: pathKey,
              },
              error: null,
            };
          },
          async createSignedUrl(pathKey, expiresIn, opts) {
            const dl = opts?.download ? `&download=${encodeURIComponent(String(opts.download))}` : "";
            return {
              data: {
                signedUrl: `https://example.supabase.co/storage/v1/object/sign/business-erp-vault/${pathKey}?token=signed-dl&exp=${expiresIn}${dl}`,
              },
              error: null,
            };
          },
          async download(pathKey) {
            const item = objects.get(pathKey);
            if (!item) {
              return { data: null, error: { message: "Object not found", status: 404 } };
            }
            return {
              data: new Blob([Buffer.from(item.bytes)], { type: item.contentType }),
              error: null,
            };
          },
          async info(pathKey) {
            const item = objects.get(pathKey);
            if (!item) {
              return { data: null, error: { message: "Object not found", status: 404 } };
            }
            return {
              data: { size: item.bytes.byteLength, contentType: item.contentType },
              error: null,
            };
          },
          async remove(paths) {
            const deleted: unknown[] = [];
            for (const p of paths) {
              if (objects.delete(p)) deleted.push({ name: p });
            }
            return { data: deleted, error: null };
          },
        };
      },
    };

    const pdfPayload = new TextEncoder().encode("%PDF-1.7\n%ERP voucher test");
    const put = await putSupabaseObjectWithClient({
      storageClient: mockStorage,
      bucketId: "business-erp-vault",
      objectKey,
      body: pdfPayload,
      contentType: "application/pdf",
    });
    assert.equal(put.ok, true);

    const head = await headSupabaseObjectWithClient({
      storageClient: mockStorage,
      bucketId: "business-erp-vault",
      objectKey,
    });
    assert.equal(head.ok, true);
    if (head.ok) {
      assert.equal(head.contentLength, pdfPayload.byteLength);
    }

    const headerRes = await getSupabaseObjectHeaderBytesWithClient({
      storageClient: mockStorage,
      bucketId: "business-erp-vault",
      objectKey,
      maxBytes: 8,
    });
    assert.equal(headerRes.ok, true);
    if (headerRes.ok) {
      assert.equal(new TextDecoder().decode(headerRes.bytes).startsWith("%PDF-"), true);
    }

    const signedUpload = await createSupabaseSignedUploadWithClient({
      storageClient: mockStorage,
      bucketId: "business-erp-vault",
      objectKey: `${objectKey}-next`,
    });
    assert.equal(signedUpload.ok, true);
    assert.equal(sawUpsertFalseOnSignedUpload, true);

    const signedDownload = await createSupabaseSignedDownloadWithClient({
      storageClient: mockStorage,
      bucketId: "business-erp-vault",
      objectKey,
      expiresSeconds: 60,
      downloadFileName: "proof.pdf",
    });
    assert.equal(signedDownload.ok, true);

    const stream = await getSupabaseObjectStreamWithClient({
      storageClient: mockStorage,
      bucketId: "business-erp-vault",
      objectKey,
    });
    assert.equal(stream.ok, true);

    const del1 = await deleteSupabaseObjectWithClient({
      storageClient: mockStorage,
      bucketId: "business-erp-vault",
      objectKey,
    });
    assert.deepEqual(del1, { ok: true, alreadyAbsent: false });

    const del2 = await deleteSupabaseObjectWithClient({
      storageClient: mockStorage,
      bucketId: "business-erp-vault",
      objectKey,
    });
    assert.deepEqual(del2, { ok: true, alreadyAbsent: true });

    // Under user-session strict SELECT RLS without service_role, an empty remove() response
    // must NOT silently report success so orphaned/aged objects get queued in r2_cleanup_queue
    const hiddenFromUserSelect = await deleteSupabaseObjectWithClient({
      storageClient: mockStorage,
      bucketId: "business-erp-vault",
      objectKey,
      allowEmptyDataAsAbsent: false,
    });
    assert.equal(hiddenFromUserSelect.ok, false);
    if (!hiddenFromUserSelect.ok) {
      assert.equal(hiddenFromUserSelect.code, "AUTH_ERROR");
      assert.equal(hiddenFromUserSelect.httpStatus, 403);
    }

    const missingAfterDelete = await getSupabaseObjectStreamWithClient({
      storageClient: mockStorage,
      bucketId: "business-erp-vault",
      objectKey,
    });
    assert.equal(missingAfterDelete.ok, false);
    if (!missingAfterDelete.ok) {
      assert.equal(missingAfterDelete.code, "OBJECT_NOT_FOUND");
      assert.equal(missingAfterDelete.httpStatus, 404);
    }
  });

  it("classifies RLS/auth errors and strips bearer tokens from error messages", () => {
    const rlsErr = classifySupabaseStorageError({
      message: "new row violates row-level security policy for table objects",
      status: 403,
    });
    assert.equal(rlsErr.code, "AUTH_ERROR");
    assert.equal(rlsErr.httpStatus, 403);

    const clean = sanitizeStorageErrorMessage(
      "Upload error Bearer eyJhbGci.secret.sig https://abc.supabase.co/storage/v1/object/sign/a?token=tok123",
    );
    assert.equal(clean.includes("eyJhbGci"), false);
    assert.equal(clean.includes("tok123"), false);
    assert.equal(clean.includes("abc.supabase.co"), false);
  });
});

describe("Migration 018 Supabase private bucket & RLS security invariants", () => {
  it("enforces private business-erp-vault bucket, provider-neutral columns, postgres-safe migration, and strict storage.objects RLS", () => {
    const sql018 = fs.readFileSync(
      path.resolve("supabase/migrations/20261128000018_supabase_storage_provider.sql"),
      "utf8",
    );
    const manualPolicySql = fs.readFileSync(
      path.resolve("supabase/manual/018_storage_rls_policies.sql"),
      "utf8",
    );

    // Private bucket with 15 MB limit and explicit MIME allowlist
    assert.match(sql018, /'business-erp-vault'/);
    assert.match(sql018, /public\s*=\s*false/i);
    assert.match(sql018, /15728640/);

    // Provider-neutral metadata preserving legacy R2 rows
    assert.match(sql018, /add column if not exists storage_provider text not null default 'r2'/i);
    assert.match(sql018, /add column if not exists storage_object_key text/i);
    assert.match(sql018, /document_metadata_sync_storage_columns/);

    // Migration 018 itself must not fail supabase db push (`postgres` does not own storage.objects/buckets)
    assert.doesNotMatch(sql018, /^\s*create policy[\s\S]*on storage\.(objects|buckets)/im);
    assert.match(sql018, /private\.extract_storage_workspace_id/);
    assert.match(sql018, /private\.is_active_storage_workspace/);
    assert.doesNotMatch(sql018, /friend_role/i);

    // Manual privileged Storage RLS script enforces active workspace check and blocks UPDATE overwrite/move
    assert.match(manualPolicySql, /private\.extract_storage_workspace_id/);
    assert.match(manualPolicySql, /private\.is_active_storage_workspace/);
    assert.match(manualPolicySql, /for insert\s+to authenticated/i);
    assert.match(manualPolicySql, /for select\s+to authenticated/i);
    assert.match(manualPolicySql, /for delete\s+to authenticated/i);
    assert.doesNotMatch(manualPolicySql, /on storage\.objects[\s\S]*for update/i);
    assert.match(manualPolicySql, /dm\.deleted_at is null/i);
    assert.match(manualPolicySql, /private\.is_workspace_owner/i);

    // Regression: erp_vault_objects_select_authorized MUST NOT allow owners to arbitrarily SELECT
    // orphaned/unrecorded objects indefinitely; must prefer owner_id over deprecated owner.
    const selectPolicyMatch = manualPolicySql.match(
      /create policy "erp_vault_objects_select_authorized"[\s\S]*?;/,
    );
    assert.ok(selectPolicyMatch, "erp_vault_objects_select_authorized policy must exist");
    const selectPolicySql = selectPolicyMatch[0];
    assert.doesNotMatch(selectPolicySql, /is_workspace_owner/i);
    assert.match(selectPolicySql, /owner_id\s*=\s*auth\.uid\(\)::text/);
    assert.match(selectPolicySql, /created_at\s*>\s*now\(\)\s*-\s*interval\s*'15 minutes'/i);
    assert.doesNotMatch(manualPolicySql, /\bowner\s*=\s*auth\.uid\(\)/i);

    // DELETE policy preserves workspace-owner cleanup while rejecting records still in document_metadata
    const deletePolicyMatch = manualPolicySql.match(
      /create policy "erp_vault_objects_delete_owner_or_rollback"[\s\S]*?;/,
    );
    assert.ok(deletePolicyMatch, "erp_vault_objects_delete_owner_or_rollback policy must exist");
    assert.match(deletePolicyMatch[0], /private\.is_workspace_owner/);
    assert.match(deletePolicyMatch[0], /owner_id\s*=\s*auth\.uid\(\)::text/);
  });
});

