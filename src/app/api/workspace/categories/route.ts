import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { parseCustomCategoriesFromSettings } from "@/lib/validation/business-schemas";

export async function GET(request: Request) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const workspaceId = searchParams.get("workspaceId")?.trim();

  if (!workspaceId || !/^[0-9a-f-]{36}$/i.test(workspaceId)) {
    return NextResponse.json({ categories: [] });
  }

  const { data: wsRow } = await supabase
    .from("workspaces")
    .select("id")
    .eq("id", workspaceId)
    .maybeSingle();

  if (!wsRow) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { data: settingsRow } = await supabase
    .from("workspace_settings")
    .select("settings")
    .eq("workspace_id", workspaceId)
    .maybeSingle();

  const categories = parseCustomCategoriesFromSettings(
    workspaceId,
    settingsRow?.settings,
  );

  return NextResponse.json({ categories });
}

