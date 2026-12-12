import {
  getMobileOfflineStore,
  getMobileSupabase,
} from "./supabase-client.ts";

export async function signOutAction(): Promise<void> {
  try {
    const supabase = getMobileSupabase();
    await supabase.auth.signOut();
  } catch {
    // Best-effort signout
  }
  try {
    const store = getMobileOfflineStore();
    await store.init();
    const last = await store.getLastSession();
    if (last) {
      await store.clearUserCache(last.userId);
    }
  } catch {
    // Non-fatal
  }
  if (typeof window !== "undefined") {
    window.location.hash = "/";
    window.location.reload();
  }
}
