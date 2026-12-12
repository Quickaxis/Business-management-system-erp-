import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  parseFirebaseServiceAccountFromEnv,
  sendFcmNotificationToUser,
  shouldSendFcmOnce,
} from "./fcm-core.ts";

test("parseFirebaseServiceAccountFromEnv fails closed on missing or invalid JSON", () => {
  assert.equal(parseFirebaseServiceAccountFromEnv(undefined), null);
  assert.equal(parseFirebaseServiceAccountFromEnv(""), null);
  assert.equal(parseFirebaseServiceAccountFromEnv("{bad json"), null);
  assert.equal(parseFirebaseServiceAccountFromEnv('{"project_id":"only"}'), null);
});

test("shouldSendFcmOnce suppresses duplicate notifications for the same job outcome", () => {
  const key = "user-1:payment_scan_job:job-123:saved";
  assert.equal(shouldSendFcmOnce(key, 1000), true);
  assert.equal(shouldSendFcmOnce(key, 2000), false);
  assert.equal(shouldSendFcmOnce(key, 1000 + 11 * 60 * 1000), true);
});

test("sendFcmNotificationToUser sends HTTP v1 push, prunes 410 tokens, and deduplicates", async () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const prevEnv = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
    project_id: "bizflow-test-project",
    client_email: "fcm@bizflow-test-project.iam.gserviceaccount.com",
    private_key: privateKey,
  });

  let updatedTokens: string[] | null = null;
  const fakeAdmin = {
    auth: {
      admin: {
        async getUserById() {
          return {
            data: {
              user: {
                id: "user-1",
                user_metadata: {
                  fcm_tokens: ["valid-token-123456", "stale-token-123456"],
                },
              },
            },
            error: null,
          };
        },
        async updateUserById(_uid: string, attrs: { user_metadata?: { fcm_tokens?: string[] } }) {
          updatedTokens = attrs.user_metadata?.fcm_tokens ?? null;
          return { data: {}, error: null };
        },
      },
    },
  } as unknown as SupabaseClient;

  const originalFetch = globalThis.fetch;
  const fcmCalls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({ access_token: "mock-oauth-token" }), {
        status: 200,
      });
    }
    if (url.includes("fcm.googleapis.com")) {
      fcmCalls.push(String(init?.body ?? ""));
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        message?: { token?: string };
      };
      if (parsed.message?.token === "stale-token-123456") {
        return new Response("UNREGISTERED", { status: 410 });
      }
      return new Response(JSON.stringify({ name: "projects/test/messages/1" }), {
        status: 200,
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    const res = await sendFcmNotificationToUser({
      admin: fakeAdmin,
      userId: "user-1",
      title: "Payment scan saved",
      body: "Recorded in Money.",
      data: { type: "payment_scan_job", jobId: "job-abc", outcome: "saved" },
    });
    assert.equal(res.sent, 1);
    assert.equal(res.pruned, 1);
    assert.deepEqual(updatedTokens, ["valid-token-123456"]);
    assert.equal(fcmCalls.length, 2);

    // Second call for same jobId + outcome is suppressed
    const dup = await sendFcmNotificationToUser({
      admin: fakeAdmin,
      userId: "user-1",
      title: "Payment scan saved",
      body: "Recorded in Money.",
      data: { type: "payment_scan_job", jobId: "job-abc", outcome: "saved" },
    });
    assert.equal(dup.sent, 0);
    assert.equal(dup.skippedReason, "Duplicate notification suppressed");
  } finally {
    globalThis.fetch = originalFetch;
    if (prevEnv === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevEnv;
  }
});
