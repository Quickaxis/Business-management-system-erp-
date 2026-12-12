import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

interface FirebaseServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

// Per-instance dedupe cache so a retried/re-claimed terminal job does not emit duplicate pushes
const sentPushKeys = new Map<string, number>();

export function shouldSendFcmOnce(dedupeKey: string, nowMs = Date.now()): boolean {
  const prev = sentPushKeys.get(dedupeKey);
  if (prev !== undefined && nowMs - prev < 10 * 60 * 1000) {
    return false;
  }
  sentPushKeys.set(dedupeKey, nowMs);
  if (sentPushKeys.size > 500) {
    const oldestKey = sentPushKeys.keys().next().value;
    if (oldestKey) sentPushKeys.delete(oldestKey);
  }
  return true;
}

export function parseFirebaseServiceAccountFromEnv(
  raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
): FirebaseServiceAccount | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Partial<FirebaseServiceAccount>;
    if (
      typeof parsed.project_id === "string" &&
      typeof parsed.client_email === "string" &&
      typeof parsed.private_key === "string"
    ) {
      return {
        project_id: parsed.project_id,
        client_email: parsed.client_email,
        private_key: parsed.private_key.replace(/\\n/g, "\n"),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function isFcmConfigured(): boolean {
  return parseFirebaseServiceAccountFromEnv() !== null;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

async function fetchGoogleFcmAccessToken(
  sa: FirebaseServiceAccount,
): Promise<string | null> {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );

  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsigned);
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const assertion = `${unsigned}.${signature}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { access_token?: string };
  return typeof json.access_token === "string" ? json.access_token : null;
}

/**
 * Sends a Firebase Cloud Messaging (HTTP v1) push notification to all registered
 * FCM tokens stored in `auth.users.user_metadata.fcm_tokens` (zero DB schema changes).
 * - Deduplicates by job/outcome key to prevent duplicate notifications.
 * - Prunes unregistered/invalid tokens (404/410) automatically.
 * - Safely no-ops when `FIREBASE_SERVICE_ACCOUNT_JSON` is not configured.
 */
export async function sendFcmNotificationToUser(params: {
  admin: SupabaseClient;
  userId: string;
  title: string;
  body: string;
  data?: Record<string, string>;
}): Promise<{ sent: number; pruned: number; skippedReason?: string }> {
  const sa = parseFirebaseServiceAccountFromEnv();
  if (!sa) {
    return {
      sent: 0,
      pruned: 0,
      skippedReason: "FIREBASE_SERVICE_ACCOUNT_JSON not configured",
    };
  }

  const dedupeKey = params.data?.jobId
    ? `${params.userId}:${params.data.type ?? "job"}:${params.data.jobId}:${params.data.outcome ?? ""}`
    : null;
  if (dedupeKey && !shouldSendFcmOnce(dedupeKey)) {
    return { sent: 0, pruned: 0, skippedReason: "Duplicate notification suppressed" };
  }

  const { data: userRes, error: userErr } =
    await params.admin.auth.admin.getUserById(params.userId);
  if (userErr || !userRes?.user) {
    return { sent: 0, pruned: 0, skippedReason: "User lookup failed" };
  }

  const rawTokens = userRes.user.user_metadata?.fcm_tokens;
  const tokens = Array.isArray(rawTokens)
    ? rawTokens.filter(
        (t): t is string => typeof t === "string" && t.length > 10,
      )
    : [];

  if (tokens.length === 0) {
    return { sent: 0, pruned: 0, skippedReason: "No FCM tokens registered for user" };
  }

  const accessToken = await fetchGoogleFcmAccessToken(sa);
  if (!accessToken) {
    return {
      sent: 0,
      pruned: 0,
      skippedReason: "Unable to mint FCM OAuth access token",
    };
  }

  const endpoint = `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`;
  let sent = 0;
  const invalidTokens = new Set<string>();

  for (const token of tokens.slice(0, 5)) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: {
            token,
            notification: {
              title: params.title,
              body: params.body,
            },
            data: params.data ?? {},
            android: {
              priority: "high",
            },
          },
        }),
        signal: AbortSignal.timeout(8_000),
      });
      if (res.ok) {
        sent += 1;
      } else if (res.status === 404 || res.status === 410) {
        invalidTokens.add(token);
      }
    } catch {
      // Non-fatal: never block AI job completion
    }
  }

  if (invalidTokens.size > 0) {
    const remaining = tokens.filter((t) => !invalidTokens.has(t));
    await params.admin.auth.admin
      .updateUserById(params.userId, {
        user_metadata: {
          ...userRes.user.user_metadata,
          fcm_tokens: remaining,
        },
      })
      .catch(() => {});
  }

  return { sent, pruned: invalidTokens.size };
}

