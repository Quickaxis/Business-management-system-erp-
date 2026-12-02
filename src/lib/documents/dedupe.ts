import type { DocumentMetadataRecord } from "@/types/workspace";

/**
 * Deduplicates document records in memory by document `id` and `r2ObjectKey`
 * (preferring persisted records over `pending-*` optimistic placeholders).
 * Never deduplicates by filename alone, because distinct documents can share
 * the same filename.
 */
export function dedupeDocumentRecords(
  records: DocumentMetadataRecord[],
): DocumentMetadataRecord[] {
  const byId = new Map<string, DocumentMetadataRecord>();
  const idByObjectKey = new Map<string, string>();

  for (const doc of records) {
    const existingById = byId.get(doc.id);
    if (existingById) {
      // Prefer the persisted record over a pending-* optimistic placeholder
      if (
        existingById.r2ObjectKey.startsWith("pending-") &&
        !doc.r2ObjectKey.startsWith("pending-")
      ) {
        byId.set(doc.id, doc);
        idByObjectKey.set(doc.r2ObjectKey, doc.id);
      }
      continue;
    }

    const existingIdForKey =
      doc.r2ObjectKey && !doc.r2ObjectKey.startsWith("pending-")
        ? idByObjectKey.get(doc.r2ObjectKey)
        : undefined;
    if (existingIdForKey) {
      continue;
    }

    byId.set(doc.id, doc);
    if (doc.r2ObjectKey && !doc.r2ObjectKey.startsWith("pending-")) {
      idByObjectKey.set(doc.r2ObjectKey, doc.id);
    }
  }

  return Array.from(byId.values());
}

/**
 * Parses the `document_content_hashes` map (`{ [documentId]: sha256Hex }`)
 * from `workspace_settings.settings`.
 */
export function parseDocumentContentHashesFromSettings(
  settings: unknown,
): Record<string, string> {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return {};
  }
  const raw = (settings as Record<string, unknown>).document_content_hashes;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [docId, hash] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof hash === "string" && /^[a-f0-9]{64}$/i.test(hash.trim())) {
      out[docId] = hash.trim().toLowerCase();
    }
  }
  return out;
}

/**
 * Finds an active document ID in the same workspace that shares the exact
 * same SHA-256 content hash.
 */
export function findDuplicateDocumentIdByContentHash(params: {
  contentHash: string;
  hashesByDocId: Record<string, string>;
  activeDocIds: Set<string>;
}): string | null {
  const normalized = params.contentHash.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) return null;

  for (const [docId, hash] of Object.entries(params.hashesByDocId)) {
    if (params.activeDocIds.has(docId) && hash.toLowerCase() === normalized) {
      return docId;
    }
  }
  return null;
}

