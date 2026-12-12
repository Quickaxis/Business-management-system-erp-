import type { SupabaseClient } from "@supabase/supabase-js";
import type { SyncTaskRow } from "../lib/offline/sync-engine.ts";

export interface MobileTxRow {
  id: string;
  workspace_id: string;
  direction: "in" | "out" | string;
  amount: number;
  currency?: string;
  transaction_date: string;
  purpose: string;
  category: string;
  payment_method: string;
  reference_number?: string | null;
  status: string;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface MobileObligationRow {
  id: string;
  workspace_id: string;
  direction: "receivable" | "payable" | string;
  title: string;
  expected_amount: number;
  settled_amount: number;
  due_date?: string | null;
  status: string;
  notes?: string | null;
  created_at?: string;
}

export interface MobilePersonRow {
  id: string;
  workspace_id: string;
  full_name: string;
  mobile?: string | null;
  email?: string | null;
  roles?: string[] | null;
  notes?: string | null;
  created_at?: string;
}

export interface MobileLeadRow {
  id: string;
  workspace_id: string;
  lead_name: string;
  mobile?: string | null;
  email?: string | null;
  source?: string;
  interest?: string | null;
  location?: string | null;
  budget?: number | null;
  expected_value?: number | null;
  priority: string;
  stage: string;
  notes?: string | null;
  created_at?: string;
}

export interface MobileDocRow {
  id: string;
  workspace_id: string;
  title?: string;
  file_name: string;
  category?: string;
  mime_type?: string;
  file_size_bytes?: number;
  folder_id?: string | null;
  created_at: string;
}

export interface MobileProjectRow {
  id: string;
  workspace_id: string;
  name: string;
  status?: string;
  budget?: number | null;
  location?: string | null;
  description?: string | null;
  created_at?: string;
}

export interface MobilePropertyRow {
  id: string;
  workspace_id: string;
  project_id?: string | null;
  name: string;
  status?: string;
  property_type?: string | null;
  location?: string | null;
  address?: string | null;
  area_value?: number | null;
  area_unit?: string | null;
  ownership_status?: string | null;
  acquisition_date?: string | null;
  possession_date?: string | null;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface MobileBudgetRow {
  id: string;
  workspace_id: string;
  name: string;
  budget_kind?: string;
  amount: number;
  period_type?: string;
  category?: string | null;
  status?: string;
  created_at?: string;
}

export interface CloudWorkspaceSnapshot {
  tasks: SyncTaskRow[];
  transactions: MobileTxRow[];
  obligations: MobileObligationRow[];
  people: MobilePersonRow[];
  leads: MobileLeadRow[];
  documents: MobileDocRow[];
  projects: MobileProjectRow[];
  properties: MobilePropertyRow[];
  budgets: MobileBudgetRow[];
  errors: string[];
}

/**
 * Queries all workspace-scoped ERP entities using the exact schema verified
 * against src/lib/data/business-queries.ts. Surfaces any RLS/column errors explicitly.
 */
export async function fetchCloudWorkspaceSnapshot(
  supabase: SupabaseClient,
  targetWorkspaceIds: string[],
): Promise<CloudWorkspaceSnapshot> {
  if (targetWorkspaceIds.length === 0) {
    return {
      tasks: [],
      transactions: [],
      obligations: [],
      people: [],
      leads: [],
      documents: [],
      projects: [],
      properties: [],
      budgets: [],
      errors: [],
    };
  }

  const [tRes, txRes, obRes, pRes, lRes, dRes, prjRes, propRes, bRes] =
    await Promise.all([
      supabase
        .from("tasks")
        .select(
          "id, workspace_id, title, description, due_at, priority, status, completed_at, person_id, lead_id, project_id, created_at, updated_at",
        )
        .in("workspace_id", targetWorkspaceIds)
        .order("created_at", { ascending: false })
        .limit(80),
      supabase
        .from("transactions")
        .select(
          "id, workspace_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, status, notes, created_at, updated_at",
        )
        .in("workspace_id", targetWorkspaceIds)
        .is("deleted_at", null)
        .order("transaction_date", { ascending: false })
        .limit(120),
      supabase
        .from("payment_obligations")
        .select(
          "id, workspace_id, direction, title, expected_amount, settled_amount, due_date, status, notes, created_at",
        )
        .in("workspace_id", targetWorkspaceIds)
        .order("created_at", { ascending: false })
        .limit(80),
      supabase
        .from("people")
        .select(
          "id, workspace_id, full_name, mobile, email, roles, notes, created_at",
        )
        .in("workspace_id", targetWorkspaceIds)
        .order("full_name", { ascending: true })
        .limit(120),
      supabase
        .from("leads")
        .select(
          "id, workspace_id, lead_name, mobile, email, source, interest, location, budget, expected_value, priority, stage, notes, created_at",
        )
        .in("workspace_id", targetWorkspaceIds)
        .order("created_at", { ascending: false })
        .limit(100),
      supabase
        .from("document_metadata")
        .select(
          "id, workspace_id, title, file_name, category, mime_type, file_size_bytes, folder_id, created_at",
        )
        .in("workspace_id", targetWorkspaceIds)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(100),
      supabase
        .from("projects")
        .select(
          "id, workspace_id, name, status, budget, location, description, created_at",
        )
        .in("workspace_id", targetWorkspaceIds)
        .order("name", { ascending: true })
        .limit(60),
      supabase
        .from("properties")
        .select(
          "id, workspace_id, project_id, name, status, property_type, location, address, area_value, area_unit, ownership_status, acquisition_date, possession_date, notes, created_at, updated_at",
        )
        .in("workspace_id", targetWorkspaceIds)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(60),
      supabase
        .from("budgets")
        .select(
          "id, workspace_id, name, budget_kind, amount, period_type, category, status, created_at",
        )
        .in("workspace_id", targetWorkspaceIds)
        .neq("status", "archived")
        .order("created_at", { ascending: false })
        .limit(60),
    ]);

  const errors: string[] = [];
  const collectErr = (label: string, err: { message: string } | null) => {
    if (err) errors.push(`${label}: ${err.message}`);
  };
  collectErr("Tasks", tRes.error);
  collectErr("Transactions", txRes.error);
  collectErr("Obligations", obRes.error);
  collectErr("People", pRes.error);
  collectErr("Leads", lRes.error);
  collectErr("Documents", dRes.error);
  collectErr("Projects", prjRes.error);
  collectErr("Properties", propRes.error);
  collectErr("Budgets", bRes.error);

  return {
    tasks: (tRes.data as SyncTaskRow[] | null) ?? [],
    transactions: (txRes.data as MobileTxRow[] | null) ?? [],
    obligations: (obRes.data as MobileObligationRow[] | null) ?? [],
    people: (pRes.data as MobilePersonRow[] | null) ?? [],
    leads: (lRes.data as MobileLeadRow[] | null) ?? [],
    documents: (dRes.data as MobileDocRow[] | null) ?? [],
    projects: (prjRes.data as MobileProjectRow[] | null) ?? [],
    properties: (propRes.data as MobilePropertyRow[] | null) ?? [],
    budgets: (bRes.data as MobileBudgetRow[] | null) ?? [],
    errors,
  };
}

export interface MonthlyBucket {
  key: string;
  label: string;
  inAmount: number;
  outAmount: number;
}

export function buildSixMonthBuckets(
  transactions: MobileTxRow[],
  now = new Date(),
): MonthlyBucket[] {
  const buckets: MonthlyBucket[] = [];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleDateString("en-IN", { month: "short" });
    buckets.push({ key, label, inAmount: 0, outAmount: 0 });
  }
  const map = new Map(buckets.map((b) => [b.key, b]));
  for (const tx of transactions) {
    if (tx.status === "cancelled") continue;
    const key = String(tx.transaction_date ?? "").slice(0, 7);
    const bucket = map.get(key);
    if (!bucket) continue;
    const amt = Number(tx.amount || 0);
    if (tx.direction === "in") bucket.inAmount += amt;
    else if (tx.direction === "out") bucket.outAmount += amt;
  }
  return buckets;
}
