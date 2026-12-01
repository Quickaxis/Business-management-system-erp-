import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { sanitizeRedirectPath } from "@/lib/validation/schemas";

/**
 * Handles PKCE OAuth / Email Confirmation / Password Recovery code exchange.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = sanitizeRedirectPath(searchParams.get("next"));

  if (!isSupabaseConfigured()) {
    return NextResponse.redirect(`${origin}/auth/error?reason=not_configured`);
  }

  if (code) {
    const supabase = await createSupabaseActionClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);

    if (!error) {
      if (next === "/" && data.user?.id) {
        const [{ data: pendingRows }, { count: activeCount }] = await Promise.all([
          supabase.rpc("workspace_list_my_pending_invitations"),
          supabase
            .from("workspace_members")
            .select("id", { count: "exact", head: true })
            .eq("user_id", data.user.id)
            .eq("status", "active"),
        ]);
        const hasPending = Array.isArray(pendingRows) && pendingRows.length > 0;
        if (hasPending && (activeCount ?? 0) === 0) {
          return NextResponse.redirect(`${origin}/invitations`);
        }
      }
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  return NextResponse.redirect(`${origin}/auth/error?reason=callback_failed`);
}

