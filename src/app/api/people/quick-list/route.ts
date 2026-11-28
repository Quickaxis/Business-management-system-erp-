import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export async function GET(request: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ people: [] });
  }

  const workspaceId = request.nextUrl.searchParams.get("workspaceId")?.trim();
  const scope = request.nextUrl.searchParams.get("scope")?.trim() ?? "workspace";
  const activeKind = request.nextUrl.searchParams.get("activeKind")?.trim() ?? "company";

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (scope === "central") {
    const [{ data: allPeople, error }, { data: workspaces }, linksRes] =
      await Promise.all([
        supabase
          .from("people")
          .select("id, workspace_id, full_name, mobile, email, city")
          .order("full_name", { ascending: true })
          .limit(200),
        supabase.from("workspaces").select("id, type"),
        supabase
          .from("person_workspace_links")
          .select("person_id, workspace_id, is_active"),
      ]);

    if (error) {
      return NextResponse.json({ people: [] });
    }

    const companyWsIds = new Set(
      (workspaces ?? [])
        .filter((w) => w.type === "company")
        .map((w) => w.id),
    );
    const personalWsIds = new Set(
      (workspaces ?? [])
        .filter((w) => w.type === "personal")
        .map((w) => w.id),
    );

    const linksByPerson = new Map<string, string[]>();
    if (!linksRes.error) {
      for (const l of linksRes.data ?? []) {
        if (l.is_active === false) continue;
        const arr = linksByPerson.get(l.person_id) ?? [];
        arr.push(l.workspace_id);
        linksByPerson.set(l.person_id, arr);
      }
    }

    const visiblePeople = (allPeople ?? []).filter((p) => {
      const wsIds = Array.from(
        new Set([p.workspace_id, ...(linksByPerson.get(p.id) ?? [])]),
      );
      if (activeKind === "personal") {
        return wsIds.some((id) => personalWsIds.has(id));
      }
      // In All Companies or Company view, isolate Personal-only contacts
      return wsIds.some((id) => companyWsIds.has(id));
    });

    return NextResponse.json({
      people: visiblePeople.map((p) => ({
        id: p.id,
        workspaceId: p.workspace_id,
        fullName: p.full_name,
        mobile: p.mobile,
        email: p.email,
        city: p.city,
      })),
    });
  }

  if (!workspaceId || !/^[0-9a-f-]{36}$/i.test(workspaceId)) {
    return NextResponse.json({ people: [] });
  }

  const { data: wsAccess } = await supabase
    .from("workspaces")
    .select("id")
    .eq("id", workspaceId)
    .maybeSingle();

  if (!wsAccess) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [peopleRes, linksRes] = await Promise.all([
    supabase
      .from("people")
      .select("id, workspace_id, full_name, mobile")
      .order("full_name", { ascending: true })
      .limit(200),
    supabase
      .from("person_workspace_links")
      .select("person_id, is_active")
      .eq("workspace_id", workspaceId),
  ]);

  if (peopleRes.error) {
    return NextResponse.json({ people: [] });
  }

  const activeLinkedIds = new Set<string>();
  const explicitIds = new Set<string>();
  if (!linksRes.error) {
    for (const l of linksRes.data ?? []) {
      explicitIds.add(l.person_id);
      if (l.is_active !== false) activeLinkedIds.add(l.person_id);
    }
  }

  const filtered = (peopleRes.data ?? []).filter(
    (p) =>
      activeLinkedIds.has(p.id) ||
      (!explicitIds.has(p.id) && p.workspace_id === workspaceId),
  );

  return NextResponse.json({
    people: filtered.map((p) => ({
      id: p.id,
      fullName: p.full_name,
      mobile: p.mobile,
    })),
  });
}

