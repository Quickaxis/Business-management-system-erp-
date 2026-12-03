import { GoogleGenAI } from "@google/genai";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { inspectFileSignature } from "@/lib/r2/client";
import {
  ALLOWED_SCAN_IMAGE_MIME_TYPES,
  DEFAULT_GEMINI_MODEL,
  GEMINI_EXTRACTION_SYSTEM_PROMPT,
  MAX_SCAN_IMAGE_BYTES,
  PAYMENT_SCREENSHOT_RESPONSE_JSON_SCHEMA,
  paymentScreenshotExtractionSchema,
} from "@/lib/money/scan-payment-schema";
import {
  checkAndConsumeScanQuota,
  logSafeScanUsage,
} from "@/lib/money/scan-rate-limit";
import {
  classifyGeminiError,
  withTransientRetry,
} from "@/lib/money/scan-error-classifier";
import {
  computeSha256Hex,
  verifyActiveUserAndWorkspaceForStorage,
} from "@/lib/storage/service";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };
const workspaceIdSchema = z.string().uuid();
const SCAN_TIMEOUT_MS = 35_000;

function normalizeImageMime(rawMime: string, fileName: string): string {
  const lower = rawMime.trim().toLowerCase();
  if (lower === "image/jpg") return "image/jpeg";
  if (ALLOWED_SCAN_IMAGE_MIME_TYPES.has(lower)) return lower;
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return lower;
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now();

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Supabase is not configured." },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      {
        error:
          "AI Payment Scanner is not configured (GEMINI_API_KEY is missing on the server).",
        code: "GEMINI_NOT_CONFIGURED",
      },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;

  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: PRIVATE_NO_STORE },
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Expected multipart/form-data payload." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const rawWorkspaceId = formData.get("workspaceId");
  const wsParsed = workspaceIdSchema.safeParse(
    typeof rawWorkspaceId === "string" ? rawWorkspaceId.trim() : "",
  );
  if (!wsParsed.success) {
    return NextResponse.json(
      { error: "Select a valid General or Company workspace." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }
  const workspaceId = wsParsed.data;

  const authCheck = await verifyActiveUserAndWorkspaceForStorage(
    supabase,
    user.id,
    workspaceId,
  );
  if (!authCheck.ok) {
    return NextResponse.json(
      { error: authCheck.error },
      { status: authCheck.status, headers: PRIVATE_NO_STORE },
    );
  }

  const fileEntry = formData.get("file");
  if (!(fileEntry instanceof File)) {
    return NextResponse.json(
      { error: "Payment screenshot image is required." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (fileEntry.size <= 0 || fileEntry.size > MAX_SCAN_IMAGE_BYTES) {
    return NextResponse.json(
      { error: "Screenshot must be between 1 byte and 10 MB." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const normalizedMime = normalizeImageMime(fileEntry.type, fileEntry.name);
  if (!ALLOWED_SCAN_IMAGE_MIME_TYPES.has(normalizedMime)) {
    return NextResponse.json(
      {
        error:
          "Unsupported screenshot format. Upload a JPEG, PNG, or WEBP image.",
      },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const bytes = new Uint8Array(await fileEntry.arrayBuffer());
  const sigCheck = inspectFileSignature(bytes, normalizedMime);
  if (!sigCheck.ok) {
    return NextResponse.json(
      {
        error:
          sigCheck.error ?? "Uploaded image failed file signature validation.",
      },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const quota = checkAndConsumeScanQuota({ userId: user.id });
  if (!quota.allowed) {
    logSafeScanUsage({
      userId: user.id,
      workspaceId,
      model,
      statusCode: 429,
      durationMs: Date.now() - startedAt,
      dailyCount: quota.dailyCount,
    });
    return NextResponse.json(
      { error: quota.reason },
      {
        status: 429,
        headers: {
          ...PRIVATE_NO_STORE,
          ...(quota.retryAfterSeconds
            ? { "Retry-After": String(quota.retryAfterSeconds) }
            : {}),
        },
      },
    );
  }

  const contentHash = computeSha256Hex(bytes);
  const base64Data = Buffer.from(bytes).toString("base64");

  try {
    const ai = new GoogleGenAI({ apiKey });
    const deadlineAt = startedAt + SCAN_TIMEOUT_MS;
    const response = await withTransientRetry(
      async () => {
        const remainingMs = deadlineAt - Date.now();
        if (remainingMs <= 2_000) {
          throw new DOMException(
            "AI extraction timed out before retry could complete.",
            "TimeoutError",
          );
        }
        return ai.models.generateContent({
          model,
          contents: [
            {
              role: "user",
              parts: [
                { text: GEMINI_EXTRACTION_SYSTEM_PROMPT },
                {
                  inlineData: {
                    mimeType: normalizedMime,
                    data: base64Data,
                  },
                },
              ],
            },
          ],
          config: {
            temperature: 0.1,
            responseMimeType: "application/json",
            responseJsonSchema: PAYMENT_SCREENSHOT_RESPONSE_JSON_SCHEMA,
            abortSignal: AbortSignal.timeout(Math.min(22_000, remainingMs)),
          },
        });
      },
      {
        maxRetries: 2,
        baseDelayMs: 600,
        maxDelayMs: 2500,
        onRetry: ({ attempt, delayMs, classified }) => {
          console.warn(
            "[scan-payment:retry]",
            JSON.stringify({
              attempt,
              delayMs,
              model,
              category: classified.category,
              upstreamStatus: classified.upstreamStatus,
              upstreamCode: classified.upstreamCode,
            }),
          );
        },
      },
    );

    const rawText = response.text?.trim();
    if (!rawText) {
      logSafeScanUsage({
        userId: user.id,
        workspaceId,
        model,
        statusCode: 502,
        durationMs: Date.now() - startedAt,
        dailyCount: quota.dailyCount,
      });
      return NextResponse.json(
        {
          error:
            "Gemini returned an empty response. Try a clearer screenshot or enter details manually.",
        },
        { status: 502, headers: PRIVATE_NO_STORE },
      );
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        {
          error:
            "Unable to parse structured payment data from this screenshot.",
        },
        { status: 502, headers: PRIVATE_NO_STORE },
      );
    }

    const validated = paymentScreenshotExtractionSchema.safeParse(parsedJson);
    if (!validated.success) {
      return NextResponse.json(
        {
          error:
            "Extracted screenshot data did not match the expected payment schema.",
        },
        { status: 422, headers: PRIVATE_NO_STORE },
      );
    }

    logSafeScanUsage({
      userId: user.id,
      workspaceId,
      model,
      statusCode: 200,
      durationMs: Date.now() - startedAt,
      dailyCount: quota.dailyCount,
    });

    return NextResponse.json(
      {
        ok: true,
        model,
        contentHash,
        extraction: validated.data,
        quota: {
          dailyCount: quota.dailyCount,
          dailyLimit: quota.dailyLimit,
        },
      },
      { status: 200, headers: PRIVATE_NO_STORE },
    );
  } catch (err) {
    const classified = classifyGeminiError(err);
    const durationMs = Date.now() - startedAt;

    console.error(
      "[scan-payment:error]",
      JSON.stringify({
        model,
        category: classified.category,
        httpStatus: classified.httpStatus,
        upstreamStatus: classified.upstreamStatus,
        upstreamCode: classified.upstreamCode,
        durationMs,
        message: classified.safeLogMessage,
      }),
    );

    logSafeScanUsage({
      userId: user.id,
      workspaceId,
      model,
      statusCode: classified.httpStatus,
      durationMs,
      dailyCount: quota.dailyCount,
    });

    return NextResponse.json(
      {
        error: classified.userMessage,
        category: classified.category,
      },
      { status: classified.httpStatus, headers: PRIVATE_NO_STORE },
    );
  }
}

