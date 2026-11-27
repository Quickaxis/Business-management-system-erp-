export interface DbErrorLike {
  code?: string | null;
  message?: string | null;
}

/**
 * Matches Postgres / PostgREST errors specifically caused by an optional column
 * missing from a table (e.g. querying Migration 007 columns against a pre-007 DB).
 */
export function isMissingColumnError(error: DbErrorLike | null | undefined): boolean {
  if (!error) return false;
  const code = error.code ?? "";
  const msg = error.message ?? "";
  return (
    code === "42703" ||
    code === "PGRST204" ||
    /column .+ does not exist/i.test(msg) ||
    /could not find the .+ column/i.test(msg)
  );
}

/**
 * Matches missing table/relation/RPC function errors (e.g. unapplied table/RPC migration),
 * intentionally excluding missing-column errors when a column fallback applies.
 */
export function isMissingRelationOrFunctionError(
  error: DbErrorLike | null | undefined,
): boolean {
  if (!error) return false;
  if (isMissingColumnError(error)) return false;
  const code = error.code ?? "";
  const msg = error.message ?? "";
  return (
    code === "42P01" ||
    code === "42883" ||
    code === "PGRST202" ||
    code === "PGRST205" ||
    /relation .+ does not exist|could not find the (function|table)|schema cache/i.test(
      msg,
    )
  );
}

/**
 * Classifies a list of parallel query errors into:
 * - schemaPending: at least one required relation/function is missing
 * - errorMessage: first concrete database/network/RLS error message, if any
 */
export function classifyQueryErrors(
  errors: readonly (DbErrorLike | null | undefined)[],
): { schemaPending: boolean; errorMessage?: string } {
  let schemaPending = false;
  let errorMessage: string | undefined;

  for (const err of errors) {
    if (!err) continue;
    if (isMissingRelationOrFunctionError(err) || isMissingColumnError(err)) {
      schemaPending = true;
    }
    if (!errorMessage && err.message) {
      errorMessage = err.message;
    } else if (!errorMessage && err.code) {
      errorMessage = `Database query error (${err.code}).`;
    }
  }

  return errorMessage ? { schemaPending, errorMessage } : { schemaPending };
}

/**
 * Returns true only when a module query result is valid authoritative data safe to store
 * in the volatile client cache. Never caches failed or schema-pending responses.
 */
export function shouldCacheModulePayload({
  schemaPending,
  errorMessage,
}: {
  schemaPending?: boolean;
  errorMessage?: string | null;
}): boolean {
  return !schemaPending && !errorMessage;
}

