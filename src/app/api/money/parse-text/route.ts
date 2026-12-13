import { GoogleGenAI } from "@google/genai";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  buildPaymentTextPrompt,
  parseGeminiJsonText,
  PAYMENT_TEXT_RESPONSE_JSON_SCHEMA,
  paymentTextExtractionSchema,
} from "@/lib/money/parse-payment-text";
import { DEFAULT_GEMINI_MODEL } from "@/lib/money/scan-payment-schema";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };

const requestSchema = z.object({
  text: z.string().trim().min(1).max(800),
  todayIso: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  workspaceNames: z.array(z.string().trim().max(120)).max(30).optional(),
  purposeNames: z.array(z.string().trim().max(120)).max(40).optional(),
});

function logParseTextEvent(
  level: "info" | "warn" | "error",
  requestId: string,
  category: string,
  meta?: Record<string, string | number | boolean>,
) {
  const payload = JSON.stringify({ requestId, category, ...meta });
  if (level === "error") {
    console.error("[parse-text]", payload);
  } else if (level === "warn") {
    console.warn("[parse-text]", payload);
  } else {
    console.info("[parse-text]", payload);
  }
}

export async function POST(request: NextRequest) {
  const requestId = crypto.randomUUID().slice(0, 8);

  if (!isSupabaseConfigured()) {
    logParseTextEvent("error", requestId, "SUPABASE_NOT_CONFIGURED");
    return NextResponse.json(
      {
        error: "AI service configuration missing.",
        code: "SUPABASE_NOT_CONFIGURED",
        requestId,
      },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    logParseTextEvent("error", requestId, "GEMINI_NOT_CONFIGURED");
    return NextResponse.json(
      {
        error: "AI service configuration missing.",
        code: "GEMINI_NOT_CONFIGURED",
        requestId,
      },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    logParseTextEvent("warn", requestId, "AUTH_FAILED");
    return NextResponse.json(
      {
        error: "Authentication expired — sign in again.",
        code: "UNAUTHORIZED",
        requestId,
      },
      { status: 401, headers: PRIVATE_NO_STORE },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    logParseTextEvent("warn", requestId, "INVALID_JSON_BODY");
    return NextResponse.json(
      { error: "Invalid JSON payload.", code: "INVALID_BODY", requestId },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const parsedBody = requestSchema.safeParse(body);
  if (!parsedBody.success) {
    logParseTextEvent("warn", requestId, "INVALID_BODY_SCHEMA");
    return NextResponse.json(
      {
        error: "Enter a payment description (1–800 characters).",
        code: "INVALID_BODY",
        requestId,
      },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const todayIso =
    parsedBody.data.todayIso ?? new Date().toISOString().slice(0, 10);

  const prompt = buildPaymentTextPrompt({
    text: parsedBody.data.text,
    todayIso,
    workspaceNames: parsedBody.data.workspaceNames ?? [],
    purposeNames: parsedBody.data.purposeNames ?? [],
  });

  const ai = new GoogleGenAI({ apiKey });
  let lastError: unknown = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await ai.models.generateContent({
        model,
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        config: {
          temperature: 0.1,
          responseMimeType: "application/json",
          responseJsonSchema: PAYMENT_TEXT_RESPONSE_JSON_SCHEMA,
          abortSignal: controller.signal,
        },
      });
      clearTimeout(timer);

      const rawText = response.text?.trim() ?? "";
      if (!rawText) {
        logParseTextEvent("warn", requestId, "GEMINI_EMPTY_RESPONSE", { model });
        return NextResponse.json(
          {
            error: "Invalid AI response.",
            code: "GEMINI_INVALID_RESPONSE",
            requestId,
          },
          { status: 502, headers: PRIVATE_NO_STORE },
        );
      }

      let rawJson: unknown;
      try {
        rawJson = parseGeminiJsonText(rawText);
      } catch {
        logParseTextEvent("warn", requestId, "GEMINI_INVALID_JSON", { model });
        return NextResponse.json(
          {
            error: "Invalid AI response.",
            code: "GEMINI_INVALID_RESPONSE",
            requestId,
          },
          { status: 502, headers: PRIVATE_NO_STORE },
        );
      }

      const validated = paymentTextExtractionSchema.safeParse(rawJson);
      if (!validated.success) {
        logParseTextEvent("warn", requestId, "GEMINI_SCHEMA_MISMATCH", {
          model,
        });
        return NextResponse.json(
          {
            error: "Invalid AI response.",
            code: "GEMINI_INVALID_RESPONSE",
            requestId,
          },
          { status: 502, headers: PRIVATE_NO_STORE },
        );
      }

      logParseTextEvent("info", requestId, "PARSE_SUCCESS", {
        model,
        attempt: attempt + 1,
      });
      return NextResponse.json(
        { ok: true, extraction: validated.data, requestId },
        { status: 200, headers: PRIVATE_NO_STORE },
      );
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        msg.includes("429") ||
        msg.includes("503") ||
        msg.toLowerCase().includes("resource_exhausted") ||
        msg.toLowerCase().includes("unavailable");
      if (isTransient && attempt === 0) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      break;
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError);
  const lower = msg.toLowerCase();

  if (
    lastError instanceof Error &&
    (lastError.name === "AbortError" || lower.includes("aborted"))
  ) {
    logParseTextEvent("warn", requestId, "GEMINI_TIMEOUT", { model });
    return NextResponse.json(
      {
        error: "Request timed out.",
        code: "GEMINI_TIMEOUT",
        requestId,
      },
      { status: 504, headers: PRIVATE_NO_STORE },
    );
  }

  if (msg.includes("429") || lower.includes("resource_exhausted")) {
    logParseTextEvent("warn", requestId, "GEMINI_RATE_LIMIT", { model });
    return NextResponse.json(
      {
        error: "Gemini rate limit reached — retry shortly.",
        code: "GEMINI_RATE_LIMIT",
        requestId,
      },
      { status: 429, headers: PRIVATE_NO_STORE },
    );
  }

  if (msg.includes("503") || lower.includes("unavailable")) {
    logParseTextEvent("warn", requestId, "GEMINI_UNAVAILABLE", { model });
    return NextResponse.json(
      {
        error: "AI service temporarily unavailable.",
        code: "GEMINI_UNAVAILABLE",
        requestId,
      },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  logParseTextEvent("error", requestId, "GEMINI_ERROR", { model });
  return NextResponse.json(
    {
      error: `Server error (ref: ${requestId}).`,
      code: "GEMINI_ERROR",
      requestId,
    },
    { status: 502, headers: PRIVATE_NO_STORE },
  );
}
