import { after, NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  mapLeadCaptureJobRow,
  triggerLeadCaptureDrainInBackground,
  type DbLeadCaptureJobRow,
} from "@/lib/leads/lead-capture-worker";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export const maxDuration = 60;

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };
const uuidSchema = z.string().uuid();

const patchSchema = z.object({
  action: z.literal("retry"),
});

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
      { error: "Invalid lead capture job ID." },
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
      { error: "Invalid action payload." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const { data, error } = await supabase.rpc(
    "retry_failed_lead_capture_job",
    { p_job_id: idParsed.data },
  );

  const requeued = Array.isArray(data) ? data[0] : data;
  if (error || !requeued) {
    return NextResponse.json(
      { error: "Unable to requeue lead capture job." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  after(async () => {
    await triggerLeadCaptureDrainInBackground({
      limit: 2,
      followUpBudgetMs: 18_000,
    });
  });

  return NextResponse.json(
    { ok: true, job: mapLeadCaptureJobRow(requeued as DbLeadCaptureJobRow) },
    { status: 200, headers: PRIVATE_NO_STORE },
  );
}

