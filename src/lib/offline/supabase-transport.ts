import type { SupabaseClient } from "@supabase/supabase-js";
import type { SyncTaskRow, SyncTransport } from "./sync-engine";

/**
 * RLS-enforced Supabase SyncTransport for the mobile shell.
 * Never uses service-role keys; all queries run under the authenticated user's session.
 */
export function createSupabaseSyncTransport(
  supabase: SupabaseClient,
): SyncTransport {
  return {
    async findMatchingTask({
      workspaceId,
      userId,
      title,
      dueAtIso,
      createdAfterIso,
    }) {
      let query = supabase
        .from("tasks")
        .select("*")
        .eq("workspace_id", workspaceId)
        .eq("created_by", userId)
        .eq("title", title)
        .gte("created_at", createdAfterIso)
        .limit(1);

      if (dueAtIso === null) {
        query = query.is("due_at", null);
      } else {
        query = query.eq("due_at", dueAtIso);
      }

      const { data, error } = await query;
      if (error) return { data: null, error: error.message };
      const row = (data?.[0] as SyncTaskRow | undefined) ?? null;
      return { data: row, error: null };
    },

    async insertTask(row) {
      const { data, error } = await supabase
        .from("tasks")
        .insert(row)
        .select("*")
        .single();
      if (error) return { data: null, error: error.message };
      return { data: data as SyncTaskRow, error: null };
    },

    async getTaskById(taskId, workspaceId) {
      const { data, error } = await supabase
        .from("tasks")
        .select("*")
        .eq("id", taskId)
        .eq("workspace_id", workspaceId)
        .maybeSingle();
      if (error) return { data: null, error: error.message };
      return { data: (data as SyncTaskRow | null) ?? null, error: null };
    },

    async updateTaskStatus({ taskId, workspaceId, status, completedAt }) {
      const { data, error } = await supabase
        .from("tasks")
        .update({ status, completed_at: completedAt })
        .eq("id", taskId)
        .eq("workspace_id", workspaceId)
        .select("*")
        .single();
      if (error) return { data: null, error: error.message };
      return { data: data as SyncTaskRow, error: null };
    },

    async findMatchingTransaction({
      workspaceId,
      userId,
      direction,
      amount,
      transactionDate,
      createdAfterIso,
    }) {
      const { data, error } = await supabase
        .from("transactions")
        .select("*")
        .eq("workspace_id", workspaceId)
        .eq("created_by", userId)
        .eq("direction", direction)
        .eq("amount", amount)
        .eq("transaction_date", transactionDate)
        .gte("created_at", createdAfterIso)
        .is("deleted_at", null)
        .limit(1);
      if (error) return { data: null, error: error.message };
      return {
        data: (data?.[0] as Record<string, unknown> | undefined) ?? null,
        error: null,
      };
    },

    async insertTransaction(row) {
      const { data, error } = await supabase
        .from("transactions")
        .insert(row)
        .select("*")
        .single();
      if (error) return { data: null, error: error.message };
      return { data: data as Record<string, unknown>, error: null };
    },

    async findMatchingPerson({ workspaceId, fullName, normalizedMobile }) {
      let query = supabase
        .from("people")
        .select("*")
        .eq("workspace_id", workspaceId)
        .limit(1);
      query = normalizedMobile
        ? query.eq("normalized_mobile", normalizedMobile)
        : query.eq("full_name", fullName);
      const { data, error } = await query;
      if (error) return { data: null, error: error.message };
      return {
        data: (data?.[0] as Record<string, unknown> | undefined) ?? null,
        error: null,
      };
    },

    async insertPerson(row) {
      const { data, error } = await supabase
        .from("people")
        .insert(row)
        .select("*")
        .single();
      if (error) return { data: null, error: error.message };
      return { data: data as Record<string, unknown>, error: null };
    },

    async findMatchingLead({ workspaceId, leadName, normalizedMobile }) {
      let query = supabase
        .from("leads")
        .select("*")
        .eq("workspace_id", workspaceId)
        .limit(1);
      query = normalizedMobile
        ? query.eq("normalized_mobile", normalizedMobile)
        : query.eq("lead_name", leadName);
      const { data, error } = await query;
      if (error) return { data: null, error: error.message };
      return {
        data: (data?.[0] as Record<string, unknown> | undefined) ?? null,
        error: null,
      };
    },

    async insertLead(row) {
      const { data, error } = await supabase
        .from("leads")
        .insert(row)
        .select("*")
        .single();
      if (error) return { data: null, error: error.message };
      return { data: data as Record<string, unknown>, error: null };
    },
  };
}

