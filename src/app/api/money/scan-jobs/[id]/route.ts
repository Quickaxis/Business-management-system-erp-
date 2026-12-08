import { after, NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { drainPaymentScanQueue, mapScanJobRow } from "@/lib/money/scan-job-worker";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export const maxDuration = 60;

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };
const uuidSchema = z.string().uuid();

const patchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("mark_saved"),
    transactionId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("retry"),
  }),
]);

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Supabase is not configured." },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  const { id } = await context.params;
  const idParsed = uuidSchema.safeParse(id);
  if (!idParsed.success) {
    return NextResponse.json(
      { error: "Invalid scan job ID." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid job update payload." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (parsed.data.action === "mark_saved") {
    const { data, error } = await supabase
      .from("payment_scan_jobs")
      .update({
        status: "saved",
        transaction_id: parsed.data.transactionId,
        completed_at: new Date().toISOString(),
        error_category: null,
        error_message: null,
      })
      .eq("id", idParsed.data)
      .eq("user_id", user.id)
      .select("*")
      .single();

    if (error || !data) {
      return NextResponse.json(
        { error: "Scan job not found or unauthorized." },
        { status: 404, headers: PRIVATE_NO_STORE },
      );
    }

    return NextResponse.json(
      { ok: true, job: mapScanJobRow(data) },
      { status: 200, headers: PRIVATE_NO_STORE },
    );
  }

  const { data, error } = await supabase
    .from("payment_scan_jobs")
    .update({
      status: "queued",
      retry_count: 0,
      next_retry_at: new Date().toISOString(),
      locked_until: null,
      worker_token: null,
      completed_at: null,
      error_category: null,
      error_message: null,
    })
    .eq("id", idParsed.data)
    .eq("user_id", user.id)
    .is("transaction_id", null)
    .select("*")
    .single();

  if (error || !data) {
    return NextResponse.json(
      { error: "Unable to requeue scan job." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  after(async () => {
    await drainPaymentScanQueue({ limit: 3 });
  });

  return NextResponse.json(
    { ok: true, job: mapScanJobRow(data) },
    { status: 200, headers: PRIVATE_NO_STORE },
  );
}

