import { NextResponse, type NextRequest } from "next/server";
import { filterAuthorizedActiveWorkspaceIds } from "@/lib/auth/suspension-guard";
import { isMissingColumnError } from "@/lib/data/query-error-utils";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { resolveTransactionDisplay } from "@/lib/finance/transaction-display";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
};

/**
 * Sanitizes user input for PostgREST `.ilike` filter queries.
 */
function sanitizeSearchPattern(raw: string): string {
  return raw.replace(/[%_,()]/g, " ").trim().slice(0, 60);
}

export async function GET(request: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      {
        people: [],
        transactions: [],
        leads: [],
        projects: [],
      },
      { headers: NO_STORE_HEADERS },
    );
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const rawQ = request.nextUrl.searchParams.get("q") ?? "";
  const q = sanitizeSearchPattern(rawQ);
  const wsParam = request.nextUrl.searchParams.get("workspaceIds") ?? "";
  const requestedIds = Array.from(
    new Set(
      wsParam
        .split(",")
        .map((s) => s.trim())
        .filter((s) => /^[0-9a-f-]{36}$/i.test(s)),
    ),
  );

  if (q.length < 2 || requestedIds.length === 0) {
    return NextResponse.json(
      {
        people: [],
        transactions: [],
        leads: [],
        projects: [],
      },
      { headers: NO_STORE_HEADERS },
    );
  }

  const [profileExt, wsExt, memberRes] = await Promise.all([
    supabase
      .from("profiles")
      .select("account_status")
      .eq("id", user.id)
      .maybeSingle(),
    supabase
      .from("workspaces")
      .select("id, status, owner_user_id")
      .in("id", requestedIds),
    supabase
      .from("workspace_members")
      .select("workspace_id")
      .eq("user_id", user.id)
      .eq("status", "active")
      .in("workspace_id", requestedIds),
  ]);

  const profileError =
    profileExt.error && isMissingColumnError(profileExt.error)
      ? null
      : profileExt.error;

  const wsRes =
    wsExt.error && isMissingColumnError(wsExt.error)
      ? await supabase
          .from("workspaces")
          .select("id, owner_user_id")
          .in("id", requestedIds)
      : wsExt;

  const memberWorkspaceIds = new Set(
    (memberRes.data ?? []).map((m) => String(m.workspace_id)),
  );

  const authCheck = filterAuthorizedActiveWorkspaceIds({
    requestedIds,
    userId: user.id,
    profileAccountStatus:
      (profileExt.data as { account_status?: string } | null)?.account_status ??
      null,
    profileError,
    workspaceRows: (wsRes.data ?? []) as {
      id: string;
      status?: string | null;
      owner_user_id?: string | null;
    }[],
    workspaceError: wsRes.error,
    memberWorkspaceIds,
    memberError: memberRes.error,
  });

  if (!authCheck.allowed) {
    return NextResponse.json(
      { error: authCheck.error ?? "Access denied" },
      { status: authCheck.status, headers: NO_STORE_HEADERS },
    );
  }

  const workspaceIds = authCheck.workspaceIds;

  if (workspaceIds.length === 0) {
    return NextResponse.json(
      {
        people: [],
        transactions: [],
        leads: [],
        projects: [],
      },
      { headers: NO_STORE_HEADERS },
    );
  }

  const pattern = `%${q}%`;

  const txActiveAttempt = await supabase
    .from("transactions")
    .select("id, purpose, category, notes, amount, direction, status, workspace_id, transaction_date")
    .in("workspace_id", workspaceIds)
    .is("deleted_at", null)
    .or(`purpose.ilike.${pattern},category.ilike.${pattern},reference_number.ilike.${pattern},notes.ilike.${pattern}`)
    .order("transaction_date", { ascending: false })
    .limit(5);

  const txMissingDeletedCol =
    txActiveAttempt.error &&
    (txActiveAttempt.error.code === "42703" ||
      txActiveAttempt.error.code === "PGRST204" ||
      /could not find the .+ column/i.test(txActiveAttempt.error.message ?? ""));

  const [peopleRes, txRes, leadsRes, projectsRes] = await Promise.all([
    supabase
      .from("people")
      .select("id, full_name, mobile, workspace_id, roles")
      .in("workspace_id", workspaceIds)
      .or(`full_name.ilike.${pattern},mobile.ilike.${pattern}`)
      .order("created_at", { ascending: false })
      .limit(5),
    txMissingDeletedCol
      ? supabase
          .from("transactions")
          .select("id, purpose, category, notes, amount, direction, status, workspace_id, transaction_date")
          .in("workspace_id", workspaceIds)
          .or(`purpose.ilike.${pattern},category.ilike.${pattern},reference_number.ilike.${pattern},notes.ilike.${pattern}`)
          .order("transaction_date", { ascending: false })
          .limit(5)
      : Promise.resolve(txActiveAttempt),
    supabase
      .from("leads")
      .select("id, lead_name, mobile, stage, workspace_id")
      .in("workspace_id", workspaceIds)
      .or(`lead_name.ilike.${pattern},mobile.ilike.${pattern},interest.ilike.${pattern}`)
      .order("created_at", { ascending: false })
      .limit(5),
    supabase
      .from("projects")
      .select("id, name, location, status, workspace_id")
      .in("workspace_id", workspaceIds)
      .or(`name.ilike.${pattern},location.ilike.${pattern}`)
      .order("created_at", { ascending: false })
      .limit(4),
  ]);

  return NextResponse.json(
    {
      people: (peopleRes.data ?? []).map((p) => ({
        id: p.id,
        fullName: p.full_name,
        mobile: p.mobile,
        workspaceId: p.workspace_id,
        role: Array.isArray(p.roles) ? p.roles[0] ?? "other" : "other",
      })),
      transactions: (txRes.data ?? []).map((t) => {
        const display = resolveTransactionDisplay({
          direction: t.direction === "in" ? "in" : "out",
          purpose: t.purpose,
          category: t.category,
          notes: t.notes,
        });
        return {
          id: t.id,
          purpose: display.title,
          category: display.categoryLabel,
          personName: display.counterpartyName,
          amount: Number(t.amount ?? 0),
          direction: t.direction,
          status: t.status,
          workspaceId: t.workspace_id,
          transactionDate: t.transaction_date,
        };
      }),
      leads: (leadsRes.data ?? []).map((l) => ({
        id: l.id,
        leadName: l.lead_name,
        mobile: l.mobile,
        stage: l.stage,
        workspaceId: l.workspace_id,
      })),
      projects: (projectsRes.data ?? []).map((pr) => ({
        id: pr.id,
        name: pr.name,
        location: pr.location,
        status: pr.status,
        workspaceId: pr.workspace_id,
      })),
    },
    { headers: NO_STORE_HEADERS },
  );
}
