export interface SupabasePublicConfig {
  url: string;
  publishableKey: string;
}

/**
 * Returns the list of required Supabase environment variables that are currently unset.
 */
export function getMissingSupabaseEnvVars(): string[] {
  const missing: string[] = [];
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()) {
    missing.push("NEXT_PUBLIC_SUPABASE_URL");
  }
  if (!process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim()) {
    missing.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  }
  return missing;
}

/**
 * Returns true only when both required Supabase public env vars are configured.
 */
export function isSupabaseConfigured(): boolean {
  return getMissingSupabaseEnvVars().length === 0;
}

/**
 * Returns validated public Supabase credentials or null when unconfigured.
 * Never fabricates fallback URLs or keys.
 */
export function getSupabasePublicConfig(): SupabasePublicConfig | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();

  if (!url || !publishableKey) {
    return null;
  }

  return { url, publishableKey };
}

/**
 * Throws an explicit error when an authenticated mutation or query runs without env vars.
 */
export function requireSupabasePublicConfig(): SupabasePublicConfig {
  const config = getSupabasePublicConfig();
  if (!config) {
    const missing = getMissingSupabaseEnvVars().join(", ");
    throw new Error(
      `Supabase environment variables are missing (${missing}). Configure .env.local before running authenticated operations.`,
    );
  }
  return config;
}

