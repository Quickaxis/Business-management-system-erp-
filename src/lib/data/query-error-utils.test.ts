import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyQueryErrors,
  isMissingColumnError,
  isMissingRelationOrFunctionError,
  shouldCacheModulePayload,
} from "./query-error-utils.ts";

describe("Query Error Classification & Pre-007 Fallback Guards", () => {
  it("classifies Migration 007 missing column errors as column errors, not missing-relation schemaPending", () => {
    const pgMissingCol = {
      code: "42703",
      message: "column people.country_code does not exist",
    };
    const postgrestMissingCol = {
      code: "PGRST204",
      message:
        "Could not find the 'country_code' column of 'people' in the schema cache",
    };

    assert.equal(isMissingColumnError(pgMissingCol), true);
    assert.equal(isMissingColumnError(postgrestMissingCol), true);
    assert.equal(isMissingRelationOrFunctionError(pgMissingCol), false);
    assert.equal(isMissingRelationOrFunctionError(postgrestMissingCol), false);
  });

  it("identifies genuinely missing tables and RPC functions accurately", () => {
    const pgMissingTable = {
      code: "42P01",
      message: 'relation "public.person_workspace_links" does not exist',
    };
    const postgrestMissingTable = {
      code: "PGRST205",
      message:
        "Could not find the table 'public.person_workspace_links' in the schema cache",
    };
    const missingRpc = {
      code: "PGRST202",
      message:
        "Could not find the function public.get_people_financial_totals(p_workspace_ids) in the schema cache",
    };

    assert.equal(isMissingRelationOrFunctionError(pgMissingTable), true);
    assert.equal(isMissingRelationOrFunctionError(postgrestMissingTable), true);
    assert.equal(isMissingRelationOrFunctionError(missingRpc), true);
  });

  it("never classifies RLS, permission, or network errors as missing schema, and preserves errorMessage", () => {
    const rlsError = {
      code: "42501",
      message: "permission denied for table transactions",
    };
    const diag = classifyQueryErrors([null, rlsError]);
    assert.equal(diag.schemaPending, false);
    assert.equal(diag.errorMessage, "permission denied for table transactions");
  });

  it("blocks caching whenever a fetch is schemaPending or carries an errorMessage", () => {
    assert.equal(shouldCacheModulePayload({ schemaPending: false }), true);
    assert.equal(
      shouldCacheModulePayload({ schemaPending: false, errorMessage: undefined }),
      true,
    );
    assert.equal(shouldCacheModulePayload({ schemaPending: true }), false);
    assert.equal(
      shouldCacheModulePayload({
        schemaPending: false,
        errorMessage: "Fetch failed",
      }),
      false,
    );
  });
});

