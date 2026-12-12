import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SqliteOfflineStore } from "../../../lib/offline/sqlite-store.ts";
import { triggerMobileRefresh } from "../next-navigation.ts";

let singletonClient: SupabaseClient | null = null;
const offlineStore = new SqliteOfflineStore();

export function getMobileSupabase(): SupabaseClient {
  if (singletonClient) return singletonClient;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
  singletonClient = createClient(url, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storage:
        typeof window !== "undefined" ? window.localStorage : undefined,
    },
  });
  return singletonClient;
}

export function getMobileOfflineStore() {
  return offlineStore;
}

export function isMobileOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine;
}

export function notifyMutationSuccess(): void {
  triggerMobileRefresh();
}
