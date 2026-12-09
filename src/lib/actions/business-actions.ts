"use server";

import { revalidatePath } from "next/cache";
import { normalizeTransactionDateForStorage } from "@/lib/date/payment-datetime";
import { extractCanonicalLocations } from "@/lib/leads/real-estate-vocabulary";
import {
  inspectFileSignature,
  isValidWorkspaceObjectKey,
  validateUploadFileMetadata,
} from "@/lib/r2/client";
import {
  cleanupStorageObjectAfterPermanentDelete,
  assignDocumentCustomCategoryInSettings,
  getActiveStorageProvider,
  getStorageObjectHeaderBytes,
  headStorageObject,
  insertDocumentMetadataWithStorageRollback,
  isProviderAvailable,
  isStorageConfigured,
  type StorageProviderId,
} from "@/lib/storage/service";
import { checkScreenshotDuplicateInWorkspace } from "@/lib/money/scan-duplicate-server";
import type {
  DuplicateScanJobSummary,
  ScanDuplicateKind,
} from "@/lib/money/scan-duplicate-check";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { validatePersonInsertContext } from "@/lib/people/central-people-rules";
import {
  assertWritableSupportContext,
  checkWritableSupportContext,
} from "@/lib/auth/session";
import { isCurrentUserPlatformSuperAdmin } from "@/lib/auth/super-admin";
import {
  evaluateActiveAccountAndWorkspaceAccess,
  evaluateActiveUserAccess,
} from "@/lib/auth/suspension-guard";
import {
  fromPaise,
  isSettledPaymentStatus,
  toPaise,
} from "@/lib/finance/financial-rules";
import {
  canDeleteFolder,
  collectDescendantFolderIds,
  STARTER_FOLDERS_BY_SCOPE,
  validateDocumentMoveToFolder,
  validateFolderMove,
} from "@/lib/documents/folders";
import type {
  DocumentCollectionRecord,
  DocumentFolderRecord,
  DocumentFolderScopeType,
} from "@/types/workspace";
import {
  DOCUMENT_CATEGORIES,
  documentCategoryArchiveSchema,
  documentCategoryCreateSchema,
  documentCategoryDeleteSchema,
  documentCategoryUpdateSchema,
  documentCollectionCreateSchema,
  documentCollectionUpdateSchema,
  documentFolderCreateSchema,
  documentFolderMoveSchema,
  documentFolderRenameSchema,
  documentMetadataCreateSchema,
  documentMetadataUpdateSchema,
  documentMoveToFolderSchema,
  formatZodError,
  leadActivitySchema,
  leadCreateSchema,
  MONEY_IN_CATEGORY_GROUPS,
  MONEY_OUT_CATEGORY_GROUPS,
  normalizeMobileNumber,
  noteCreateSchema,
  noteUpdateSchema,
  notificationBulkReadSchema,
  notificationDeleteSchema,
  notificationReadSchema,
  approvalDecisionSchema,
  approvalPolicyUpsertSchema,
  budgetCreateSchema,
  budgetStatusUpdateSchema,
  budgetUpdateSchema,
  documentAssociationCreateSchema,
  documentClassifySchema,
  obligationCreateSchema,
  parseCustomCategoriesFromSettings,
  parseDocumentCategoriesFromSettings,
  parseDocumentCategoryAssignmentsFromSettings,
  parseVoucherBrandingFromSettings,
  type StoredDocumentCategory,
  personCreateSchema,
  personUpdateSchema,
  personWorkspaceLinkSchema,
  projectCreateSchema,
  projectFolderCreateSchema,
  propertyBudgetUpsertSchema,
  propertyCreateSchema,
  propertyUpdateSchema,
  recurringScheduleCreateSchema,
  recurringScheduleOperationSchema,
  recurringScheduleUpdateSchema,
  reminderCreateSchema,
  reminderStatusUpdateSchema,
  reminderUpdateSchema,
  ROLE_FRIEND_FALLBACK_TAG,
  ROLE_NONE_FALLBACK_TAG,
  taskCreateSchema,
  transactionCreateSchema,
  transactionUpdateSchema,
  upiAccountSchema,
  upiAccountUpdateSchema,
  workspaceCategoryArchiveSchema,
  workspaceCategoryCreateSchema,
  workspaceCategoryDeleteSchema,
  workspaceCategoryUpdateSchema,
  workspaceVoucherBrandingSchema,
  LEAD_STAGES,
  TASK_STATUSES,
  type StoredWorkspaceCategory,
} from "@/lib/validation/business-schemas";
import {
  evaluatePermanentDeleteEligibility,
} from "@/lib/recycle-bin/recycle-bin-utils";
import { parseStrictCalendarYmd } from "@/lib/finance/recurring";
import {
  computeReminderDueAtIso,
  type ReminderLinkableEntityType,
} from "@/lib/notifications/notification-utils";
import {
  computeBudgetPeriodBounds,
  computeNextRecurringBudgetPeriod,
  type BudgetPeriodType,
} from "@/lib/budgets/budget-utils";
import {
  evaluateApprovalRequirement,
  type ApprovalAmountTier,
  type ApprovalOperationType,
  type ApprovalPolicyRuleConfig,
  type EligibleApproverRole,
} from "@/lib/approvals/approval-utils";
import { z } from "zod";
import type {
  PersonRole,
  WorkspaceCustomCategory,
  WorkspaceDocumentCategory,
  WorkspaceVoucherBranding,
} from "@/types/workspace";

export interface ActionResult<T = unknown> {
  status: "idle" | "success" | "error";
  message?: string;
  data?: T;
}

async function requireAuthedActiveUser() {
  if (!isSupabaseConfigured()) {
    throw new Error("Supabase configuration is missing.");
  }

  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    throw new Error("Your session has expired. Please sign in again.");
  }

  const profileExt = await supabase
    .from("profiles")
    .select("account_status")
    .eq("id", user.id)
    .maybeSingle();

  const profileError =
    profileExt.error && isMissingColumnError(profileExt.error)
      ? null
      : profileExt.error;

  const decision = evaluateActiveUserAccess({
    userId: user.id,
    profileAccountStatus:
      (profileExt.data as { account_status?: string } | null)?.account_status ??
      null,
    profileError,
  });

  if (!decision.allowed) {
    throw new Error(decision.reason);
  }

  await assertWritableSupportContext(supabase, user.id);

  return { supabase, user };
}

async function requireAuthedUserAndWorkspace(workspaceId: string) {
  if (!z.string().uuid().safeParse(workspaceId).success) {
    throw new Error("Invalid workspace identifier.");
  }

  if (!isSupabaseConfigured()) {
    throw new Error("Supabase configuration is missing.");
  }

  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    throw new Error("Your session has expired. Please sign in again.");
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
      .eq("id", workspaceId)
      .maybeSingle(),
    supabase
      .from("workspace_members")
      .select("workspace_id, role, status")
      .eq("workspace_id", workspaceId)
      .eq("user_id", user.id)
      .maybeSingle(),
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
          .eq("id", workspaceId)
          .maybeSingle()
      : wsExt;

  const decision = evaluateActiveAccountAndWorkspaceAccess({
    userId: user.id,
    profileAccountStatus:
      (profileExt.data as { account_status?: string } | null)?.account_status ??
      null,
    profileError,
    workspaceRecord: wsRes.data as
      | { id: string; status?: string | null; owner_user_id?: string | null }
      | null,
    workspaceError: wsRes.error,
    membershipRecord: memberRes.data as
      | { workspace_id?: string; role?: string | null; status?: string | null }
      | null,
    membershipError: memberRes.error,
  });

  if (!decision.allowed) {
    const isSupportSessionActive =
      !memberRes.data &&
      (wsRes.data as { status?: string | null } | null)?.status === "active" &&
      (await isCurrentUserPlatformSuperAdmin()) &&
      Boolean(
        (
          (
            await supabase.rpc("platform_verify_active_support_session", {
              p_workspace_id: workspaceId,
            })
          ).data as { active?: boolean } | null
        )?.active,
      );
    if (!isSupportSessionActive) {
      throw new Error(decision.reason);
    }
  }

  await assertWritableSupportContext(supabase, user.id);

  return { supabase, user };
}

async function requireAuthedUserAndWorkspaceOwner(workspaceId: string) {
  const { supabase, user } = await requireAuthedUserAndWorkspace(workspaceId);

  const [{ data: wsRow }, { data: memberRow }] = await Promise.all([
    supabase
      .from("workspaces")
      .select("owner_user_id")
      .eq("id", workspaceId)
      .maybeSingle(),
    supabase
      .from("workspace_members")
      .select("role, status")
      .eq("workspace_id", workspaceId)
      .eq("user_id", user.id)
      .maybeSingle(),
  ]);

  let isOwner =
    wsRow?.owner_user_id === user.id ||
    (memberRow?.role === "owner" && memberRow?.status === "active");

  if (!isOwner && (await isCurrentUserPlatformSuperAdmin())) {
    const { data: verifyData } = await supabase.rpc(
      "platform_verify_active_support_session",
      { p_workspace_id: workspaceId },
    );
    isOwner = Boolean((verifyData as { active?: boolean } | null)?.active);
  }

  if (!isOwner) {
    throw new Error(
      "Only the workspace owner can move records to, restore from, or permanently purge the Recycle Bin.",
    );
  }

  return { supabase, user };
}

function formatDbError(
  error: { code?: string; message?: string; details?: string } | null,
  context = "this operation",
): string {
  if (!error) return "Operation failed.";
  if (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    error.code === "42703" ||
    error.code === "PGRST204"
  ) {
    console.error("[db-schema-error]", {
      context,
      code: error.code,
      message: error.message,
    });
    return `Database migration is pending for ${context} (missing table or column). Apply the latest Documents & Properties migrations and try again.`;
  }
  if (error.code === "23505") {
    return "A duplicate record with this name or identifier already exists in this workspace.";
  }
  if (
    error.code === "42501" ||
    /row-level security/i.test(error.message ?? "")
  ) {
    console.error("[db-rls-error]", {
      context,
      code: error.code,
      message: error.message,
    });
    return "You do not have permission to save this record in the selected workspace. Verify your active workspace membership and try again.";
  }
  console.error("[db-error]", {
    context,
    code: error.code,
    message: error.message,
  });
  return error.message || "Unable to complete request.";
}

function isMissingColumnError(
  error: { code?: string; message?: string } | null,
): boolean {
  if (!error) return false;
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    /could not find the .+ column/i.test(error.message ?? "")
  );
}

function isCheckConstraintError(
  error: { code?: string; message?: string } | null,
): boolean {
  if (!error) return false;
  return (
    error.code === "23514" ||
    /violates check constraint/i.test(error.message ?? "")
  );
}

function encodePre008RolesAndTags(
  roles: readonly PersonRole[],
  tags: readonly string[],
): { roles: PersonRole[]; tags: string[] } {
  const cleanTags = tags.filter(
    (t) => t !== ROLE_FRIEND_FALLBACK_TAG && t !== ROLE_NONE_FALLBACK_TAG,
  );
  if (roles.length === 0) {
    return {
      roles: ["other"],
      tags: [...cleanTags, ROLE_NONE_FALLBACK_TAG],
    };
  }
  const filteredRoles = roles.filter((r) => r !== "friend");
  if (roles.includes("friend")) {
    cleanTags.push(ROLE_FRIEND_FALLBACK_TAG);
    if (filteredRoles.length === 0) {
      filteredRoles.push("other");
    }
  }
  return {
    roles: filteredRoles.length > 0 ? filteredRoles : ["other"],
    tags: cleanTags,
  };
}

function mergeLegacyBusinessNotes(
  baseNotes: string | null,
  businessName: string | null,
  gstin: string | null,
): string | null {
  const extra: string[] = [];
  if (businessName && !(baseNotes ?? "").includes(businessName)) {
    extra.push(`Business: ${businessName}`);
  }
  if (gstin && !(baseNotes ?? "").includes(gstin)) {
    extra.push(`GSTIN: ${gstin}`);
  }
  if (extra.length === 0) return baseNotes;
  return [baseNotes, extra.join(" · ")].filter(Boolean).join("\n");
}

function revalidateAllModules() {
  revalidatePath("/");
  revalidatePath("/people");
  revalidatePath("/money");
  revalidatePath("/leads");
  revalidatePath("/projects");
  revalidatePath("/tasks");
  revalidatePath("/documents");
  revalidatePath("/reports");
  revalidatePath("/personal");
  revalidatePath("/budgets");
  revalidatePath("/recurring");
  revalidatePath("/notifications");
  revalidatePath("/recycle-bin");
  revalidatePath("/activity");
  revalidatePath("/approvals");
  revalidatePath("/settings");
}

function revalidateMoneyModules(opts?: {
  personId?: string | null;
  includeApprovals?: boolean;
}) {
  revalidatePath("/");
  revalidatePath("/money");
  revalidatePath("/reports");
  revalidatePath("/personal");
  revalidatePath("/budgets");
  revalidatePath("/activity");
  if (opts?.personId) {
    revalidatePath("/people");
    revalidatePath(`/people/${opts.personId}`);
  }
  if (opts?.includeApprovals) {
    revalidatePath("/approvals");
  }
}

function isMissingRelationOrFunctionError(
  error: { code?: string; message?: string } | null,
): boolean {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "PGRST205" ||
    error.code === "PGRST202" ||
    /does not exist/i.test(error.message ?? "")
  );
}

async function checkWorkspaceApprovalPolicyRequirement(
  supabase: Awaited<ReturnType<typeof createSupabaseActionClient>>,
  params: {
    workspaceId: string;
    operationType: ApprovalOperationType;
    amount: number | null;
    category?: string | null;
  },
): Promise<{
  requiresApproval: boolean;
  requiredApprovals: number;
  reason: string | null;
}> {
  const policyOp =
    params.operationType === "money_out" ? "money_out" : "budget_change";
  const { data: row, error } = await supabase
    .from("approval_policies")
    .select(
      "id, workspace_id, operation_type, is_enabled, require_all_operations, min_amount, category_rules, amount_tiers, eligible_roles, required_approvals, policy_version",
    )
    .eq("workspace_id", params.workspaceId)
    .eq("operation_type", policyOp)
    .maybeSingle();

  if (error) {
    if (isMissingRelationOrFunctionError(error)) {
      return { requiresApproval: false, requiredApprovals: 1, reason: null };
    }
    throw new Error(formatDbError(error));
  }
  if (!row || !row.is_enabled) {
    return { requiresApproval: false, requiredApprovals: 1, reason: null };
  }

  const rule: ApprovalPolicyRuleConfig = {
    id: row.id,
    workspaceId: row.workspace_id,
    operationType: policyOp,
    isEnabled: Boolean(row.is_enabled),
    requireAllOperations: Boolean(row.require_all_operations),
    minAmount: Number(row.min_amount ?? 0),
    categoryRules: (row.category_rules as string[] | null) ?? [],
    amountTiers: Array.isArray(row.amount_tiers)
      ? (row.amount_tiers as ApprovalAmountTier[])
      : [],
    eligibleRoles:
      ((row.eligible_roles as EligibleApproverRole[] | null) ?? ["owner", "admin"]),
    requiredApprovals: Number(row.required_approvals ?? 1),
    policyVersion: Number(row.policy_version ?? 1),
  };

  return evaluateApprovalRequirement({
    policy: rule,
    operationType: params.operationType,
    amount: params.amount,
    category: params.category,
  });
}

export async function createPersonAction(
  input: unknown,
): Promise<ActionResult<{ id: string; fullName: string }>> {
  const parsed = personCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid person details."),
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const normalizedMobile = normalizeMobileNumber(parsed.data.mobile);

    if (normalizedMobile) {
      const { data: sameWsExisting } = await supabase
        .from("people")
        .select("id, full_name")
        .eq("workspace_id", parsed.data.workspaceId)
        .eq("normalized_mobile", normalizedMobile)
        .maybeSingle();

      if (sameWsExisting) {
        return {
          status: "error",
          message: `A contact with this mobile number already exists in this workspace (${sameWsExisting.full_name}).`,
        };
      }

      if (!parsed.data.confirmDifferentPerson) {
        const { data: existing } = await supabase
          .from("people")
          .select("id, full_name, workspace_id")
          .eq("normalized_mobile", normalizedMobile)
          .limit(1)
          .maybeSingle();

        if (existing) {
          return {
            status: "error",
            message: `A contact with this mobile number already exists (${existing.full_name}). Link the existing contact or confirm it is a separate person.`,
          };
        }
      }
    }

    const associations =
      parsed.data.associations && parsed.data.associations.length > 0
        ? parsed.data.associations
        : [
            {
              workspaceId: parsed.data.workspaceId,
              roles: parsed.data.roles,
              companyNotes: parsed.data.notes,
              tags: parsed.data.tags,
              isActive: true,
            },
          ];

    // Authorize every target workspace BEFORE inserting any row
    const activeMemberWorkspaceIds = new Set<string>([parsed.data.workspaceId]);
    for (const assoc of associations) {
      await requireAuthedUserAndWorkspace(assoc.workspaceId);
      activeMemberWorkspaceIds.add(assoc.workspaceId);
    }

    const validatedInsert = validatePersonInsertContext({
      authUserId: user.id,
      createdBy: user.id,
      primaryWorkspaceId: parsed.data.workspaceId,
      associations,
      activeMemberWorkspaceIds: Array.from(activeMemberWorkspaceIds),
    });

    // If associating with multiple workspaces, verify migration 007 table exists BEFORE insert
    if (validatedInsert.associations.length > 1) {
      const { error: probeErr } = await supabase
        .from("person_workspace_links")
        .select("id")
        .limit(1);
      if (probeErr?.code === "42P01" || probeErr?.code === "PGRST205") {
        return {
          status: "error",
          message:
            "Multi-company contact linking requires database migration 007 to be applied. Select a single workspace until migration 007 is deployed.",
        };
      }
    }

    const personId = crypto.randomUUID();
    const dbRoles: PersonRole[] = [...parsed.data.roles];
    const primaryNotes = parsed.data.notes ?? parsed.data.generalNotes;
    const legacyNotes = mergeLegacyBusinessNotes(
      primaryNotes,
      parsed.data.businessName,
      parsed.data.gstin,
    );

    const buildBasePayload = (rolesVal: PersonRole[], tagsVal: string[], useLegacyNotes: boolean) => ({
      id: personId,
      workspace_id: validatedInsert.workspaceId,
      full_name: parsed.data.fullName,
      mobile: parsed.data.mobile,
      normalized_mobile: normalizedMobile,
      alternate_phone: parsed.data.alternatePhone,
      email: parsed.data.email,
      roles: rolesVal,
      address: parsed.data.address,
      city: parsed.data.city,
      notes: useLegacyNotes ? legacyNotes : primaryNotes,
      tags: tagsVal,
      created_by: validatedInsert.createdBy,
    });

    // Omit .select() / RETURNING so PostgreSQL does not evaluate STABLE
    // private.can_access_person(id) before the inserted row is visible.
    const runPersonInsert = async (rolesVal: PersonRole[], tagsVal: string[]) => {
      const extAttempt = await supabase
        .from("people")
        .insert({
          ...buildBasePayload(rolesVal, tagsVal, false),
          country_code: parsed.data.countryCode,
          business_name: parsed.data.businessName,
          gstin: parsed.data.gstin,
          general_notes: parsed.data.generalNotes ?? parsed.data.notes,
        });

      if (isMissingColumnError(extAttempt.error)) {
        return supabase
          .from("people")
          .insert(buildBasePayload(rolesVal, tagsVal, true));
      }
      return extAttempt;
    };

    let insertRes = await runPersonInsert(dbRoles, parsed.data.tags);

    if (
      isCheckConstraintError(insertRes.error) &&
      (dbRoles.length === 0 || dbRoles.includes("friend"))
    ) {
      const encoded = encodePre008RolesAndTags(dbRoles, parsed.data.tags);
      insertRes = await runPersonInsert(encoded.roles, encoded.tags);
    }

    const { error } = insertRes;

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    for (const assoc of validatedInsert.associations) {
      let { error: linkErr } = await supabase
        .from("person_workspace_links")
        .upsert(
          {
            person_id: personId,
            workspace_id: assoc.workspaceId,
            roles: assoc.roles,
            company_notes: assoc.companyNotes ?? null,
            tags: assoc.tags ?? [],
            is_active: assoc.isActive ?? true,
            created_by: validatedInsert.createdBy,
          },
          { onConflict: "person_id,workspace_id" },
        );
      if (linkErr?.code === "23514" && assoc.roles.includes("friend")) {
        const encoded = encodePre008RolesAndTags(assoc.roles, assoc.tags ?? []);
        ({ error: linkErr } = await supabase
          .from("person_workspace_links")
          .upsert(
            {
              person_id: personId,
              workspace_id: assoc.workspaceId,
              roles: encoded.roles,
              company_notes: assoc.companyNotes ?? null,
              tags: encoded.tags,
              is_active: assoc.isActive ?? true,
              created_by: validatedInsert.createdBy,
            },
            { onConflict: "person_id,workspace_id" },
          ));
      }
      if (linkErr) {
        if (
          validatedInsert.associations.length === 1 &&
          (linkErr.code === "42P01" || linkErr.code === "PGRST205")
        ) {
          break;
        }
        return { status: "error", message: formatDbError(linkErr) };
      }
    }

    revalidateAllModules();
    return {
      status: "success",
      message: `Added ${parsed.data.fullName}.`,
      data: { id: personId, fullName: parsed.data.fullName },
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to add person.",
    };
  }
}

export async function linkPersonToWorkspaceAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = personWorkspaceLinkSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid association details."),
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    let { error } = await supabase.from("person_workspace_links").upsert(
      {
        person_id: parsed.data.personId,
        workspace_id: parsed.data.workspaceId,
        roles: parsed.data.roles,
        company_notes: parsed.data.companyNotes ?? null,
        tags: parsed.data.tags ?? [],
        is_active: parsed.data.isActive ?? true,
        created_by: user.id,
      },
      { onConflict: "person_id,workspace_id" },
    );

    if (error?.code === "23514" && parsed.data.roles.includes("friend")) {
      const encoded = encodePre008RolesAndTags(
        parsed.data.roles,
        parsed.data.tags ?? [],
      );
      ({ error } = await supabase.from("person_workspace_links").upsert(
        {
          person_id: parsed.data.personId,
          workspace_id: parsed.data.workspaceId,
          roles: encoded.roles,
          company_notes: parsed.data.companyNotes ?? null,
          tags: encoded.tags,
          is_active: parsed.data.isActive ?? true,
          created_by: user.id,
        },
        { onConflict: "person_id,workspace_id" },
      ));
    }

    if (error) {
      if (error.code === "42P01") {
        return {
          status: "error",
          message:
            "Multi-company linking requires database migration 007 to be applied.",
        };
      }
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    revalidatePath(`/people/${parsed.data.personId}`);
    return { status: "success", message: "Company association saved." };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to save association.",
    };
  }
}

export async function updatePersonAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = personUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid person details."),
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const normalizedMobile = normalizeMobileNumber(parsed.data.mobile);

    if (normalizedMobile) {
      const { data: existing } = await supabase
        .from("people")
        .select("id, full_name")
        .eq("normalized_mobile", normalizedMobile)
        .neq("id", parsed.data.personId)
        .limit(1)
        .maybeSingle();

      if (existing) {
        return {
          status: "error",
          message: `Another contact (${existing.full_name}) already uses this mobile number.`,
        };
      }
    }

    const dbRoles: PersonRole[] = [...parsed.data.roles];
    const primaryNotes = parsed.data.notes ?? parsed.data.generalNotes;
    const legacyNotes = mergeLegacyBusinessNotes(
      primaryNotes,
      parsed.data.businessName,
      parsed.data.gstin,
    );

    const buildBaseUpdate = (rolesVal: PersonRole[], tagsVal: string[], useLegacyNotes: boolean) => ({
      full_name: parsed.data.fullName,
      mobile: parsed.data.mobile,
      normalized_mobile: normalizedMobile,
      alternate_phone: parsed.data.alternatePhone,
      email: parsed.data.email,
      roles: rolesVal,
      address: parsed.data.address,
      city: parsed.data.city,
      notes: useLegacyNotes ? legacyNotes : primaryNotes,
      tags: tagsVal,
    });

    const runPersonUpdate = async (rolesVal: PersonRole[], tagsVal: string[]) => {
      const extAttempt = await supabase
        .from("people")
        .update({
          ...buildBaseUpdate(rolesVal, tagsVal, false),
          country_code: parsed.data.countryCode,
          business_name: parsed.data.businessName,
          gstin: parsed.data.gstin,
          general_notes: parsed.data.generalNotes ?? parsed.data.notes,
        })
        .eq("id", parsed.data.personId);

      if (isMissingColumnError(extAttempt.error)) {
        return supabase
          .from("people")
          .update(buildBaseUpdate(rolesVal, tagsVal, true))
          .eq("id", parsed.data.personId);
      }
      return extAttempt;
    };

    let updateRes = await runPersonUpdate(dbRoles, parsed.data.tags);

    if (
      isCheckConstraintError(updateRes.error) &&
      (dbRoles.length === 0 || dbRoles.includes("friend"))
    ) {
      const encoded = encodePre008RolesAndTags(dbRoles, parsed.data.tags);
      updateRes = await runPersonUpdate(encoded.roles, encoded.tags);
    }

    if (updateRes.error) {
      return { status: "error", message: formatDbError(updateRes.error) };
    }

    revalidateAllModules();
    revalidatePath(`/people/${parsed.data.personId}`);
    return { status: "success", message: "Contact updated." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to update person.",
    };
  }
}

export async function addPersonUpiAction(
  input: unknown,
): Promise<ActionResult<{ id: string; upiId: string }>> {
  const parsed = upiAccountSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid UPI details.",
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    if (parsed.data.isDefault) {
      await supabase
        .from("person_upi_accounts")
        .update({ is_default: false })
        .eq("person_id", parsed.data.personId);
    }

    const baseInsert = {
      workspace_id: parsed.data.workspaceId,
      person_id: parsed.data.personId,
      upi_id: parsed.data.upiId,
      label: parsed.data.label,
      is_default: parsed.data.isDefault,
      is_active: parsed.data.isActive,
      qr_document_id: parsed.data.qrDocumentId ?? null,
    };

    let insertRes = await supabase
      .from("person_upi_accounts")
      .insert({
        ...baseInsert,
        display_name: parsed.data.displayName,
      })
      .select("id, upi_id")
      .single();

    if (isMissingColumnError(insertRes.error)) {
      insertRes = await supabase
        .from("person_upi_accounts")
        .insert(baseInsert)
        .select("id, upi_id")
        .single();
    }

    if (insertRes.error || !insertRes.data) {
      return { status: "error", message: formatDbError(insertRes.error) };
    }

    revalidatePath(`/people/${parsed.data.personId}`);
    revalidatePath("/people");
    revalidatePath("/money");
    return {
      status: "success",
      message: "UPI ID saved.",
      data: { id: insertRes.data.id, upiId: insertRes.data.upi_id },
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to save UPI ID.",
    };
  }
}

export async function updatePersonUpiAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = upiAccountUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid UPI details.",
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    if (parsed.data.isDefault) {
      await supabase
        .from("person_upi_accounts")
        .update({ is_default: false })
        .eq("person_id", parsed.data.personId)
        .neq("id", parsed.data.upiAccountId);
    }

    const baseUpdate = {
      upi_id: parsed.data.upiId,
      label: parsed.data.label,
      is_default: parsed.data.isDefault,
      is_active: parsed.data.isActive,
      ...(parsed.data.qrDocumentId !== undefined
        ? { qr_document_id: parsed.data.qrDocumentId }
        : {}),
    };

    let updateRes = await supabase
      .from("person_upi_accounts")
      .update({
        ...baseUpdate,
        display_name: parsed.data.displayName,
      })
      .eq("id", parsed.data.upiAccountId)
      .eq("person_id", parsed.data.personId);

    if (isMissingColumnError(updateRes.error)) {
      updateRes = await supabase
        .from("person_upi_accounts")
        .update(baseUpdate)
        .eq("id", parsed.data.upiAccountId)
        .eq("person_id", parsed.data.personId);
    }

    if (updateRes.error) {
      return { status: "error", message: formatDbError(updateRes.error) };
    }

    revalidatePath(`/people/${parsed.data.personId}`);
    revalidatePath("/people");
    revalidatePath("/money");
    return { status: "success", message: "UPI account updated." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to update UPI ID.",
    };
  }
}

const paymentDuplicateCheckSchema = z.object({
  workspaceId: z.string().uuid(),
  referenceNumber: z.string().trim().max(160).nullable().optional(),
  contentHash: z.string().trim().max(64).nullable().optional(),
});

export async function checkPaymentDuplicateAction(input: unknown): Promise<
  ActionResult<{
    duplicateKind: ScanDuplicateKind;
    message: string | null;
    duplicateTransaction: {
      id: string;
      purpose: string;
      amount: number;
      transactionDate: string;
      referenceNumber: string;
      direction: "in" | "out";
    } | null;
    duplicateDocument: {
      id: string;
      title: string;
      fileName: string;
    } | null;
    duplicateJob: DuplicateScanJobSummary | null;
  }>
> {
  const parsed = paymentDuplicateCheckSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: "Invalid duplicate check input." };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const dupCheck = await checkScreenshotDuplicateInWorkspace({
      supabase,
      workspaceId: parsed.data.workspaceId,
      referenceNumber: parsed.data.referenceNumber ?? null,
      contentHash: parsed.data.contentHash ?? null,
    });

    if (!dupCheck.ok) {
      return {
        status: "error",
        message: dupCheck.error ?? "Invalid duplicate check input.",
      };
    }

    return {
      status: "success",
      data: {
        duplicateKind: dupCheck.result.duplicateKind,
        message: dupCheck.result.message,
        duplicateTransaction: dupCheck.result.duplicateTransaction,
        duplicateDocument: dupCheck.result.duplicateDocument,
        duplicateJob: dupCheck.result.duplicateJob,
      },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error
          ? err.message
          : "Unable to check duplicate payment references.",
    };
  }
}

async function assertProjectBelongsToWorkspace(
  supabase: Awaited<ReturnType<typeof requireAuthedUserAndWorkspace>>["supabase"],
  workspaceId: string,
  projectId: string | null | undefined,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!projectId) {
    return { ok: true };
  }

  let { data, error } = await supabase
    .from("projects")
    .select("id")
    .eq("id", projectId)
    .eq("workspace_id", workspaceId)
    .is("deleted_at", null)
    .maybeSingle();

  if (isMissingColumnError(error)) {
    ({ data, error } = await supabase
      .from("projects")
      .select("id")
      .eq("id", projectId)
      .eq("workspace_id", workspaceId)
      .maybeSingle());
  }

  if (error) {
    return { ok: false, message: formatDbError(error) };
  }
  if (!data) {
    return {
      ok: false,
      message: "Selected project does not belong to the chosen company.",
    };
  }
  return { ok: true };
}

async function assertPropertyBelongsToWorkspace(
  supabase: Awaited<ReturnType<typeof requireAuthedUserAndWorkspace>>["supabase"],
  workspaceId: string,
  propertyId: string | null | undefined,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!propertyId) {
    return { ok: true };
  }

  const { data, error } = await supabase
    .from("properties")
    .select("id")
    .eq("id", propertyId)
    .eq("workspace_id", workspaceId)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) {
    return { ok: false, message: formatDbError(error) };
  }
  if (!data) {
    return {
      ok: false,
      message: "Selected property does not belong to the chosen company.",
    };
  }
  return { ok: true };
}

export async function recordTransactionAction(
  input: unknown,
): Promise<
  ActionResult<{
    id: string;
    personId: string | null;
    pendingApproval?: boolean;
    approvalRequestId?: string;
    requestNumber?: string;
  }>
> {
  const parsed = transactionCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid transaction input."),
    };
  }

  const totalStartMs = Date.now();
  try {
    const authStartMs = Date.now();
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const authMs = Date.now() - authStartMs;

    if (parsed.data.projectId) {
      const projectCheck = await assertProjectBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.projectId,
      );
      if (!projectCheck.ok) {
        return { status: "error", message: projectCheck.message };
      }
    }

    if (parsed.data.propertyId) {
      const propertyCheck = await assertPropertyBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.propertyId,
      );
      if (!propertyCheck.ok) {
        return { status: "error", message: propertyCheck.message };
      }
    }

    const precheckStartMs = Date.now();
    const norm =
      !parsed.data.personId && parsed.data.newPersonName
        ? normalizeMobileNumber(parsed.data.newPersonMobile)
        : null;

    const [existingPersonRes, obligationRes, policyCheck] = await Promise.all([
      norm
        ? supabase
            .from("people")
            .select("id")
            .eq("workspace_id", parsed.data.workspaceId)
            .eq("normalized_mobile", norm)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      parsed.data.obligationId
        ? supabase
            .from("payment_obligations")
            .select(
              "id, workspace_id, direction, status, expected_amount, settled_amount",
            )
            .eq("id", parsed.data.obligationId)
            .eq("workspace_id", parsed.data.workspaceId)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      parsed.data.direction === "out"
        ? checkWorkspaceApprovalPolicyRequirement(supabase, {
            workspaceId: parsed.data.workspaceId,
            operationType: "money_out",
            amount: parsed.data.amount,
            category: parsed.data.category,
          })
        : Promise.resolve({
            requiresApproval: false,
            requiredApprovals: 1,
            reason: null,
          }),
    ]);
    const precheckMs = Date.now() - precheckStartMs;

    const personStartMs = Date.now();
    let resolvedPersonId = parsed.data.personId;

    // Inline quick person creation without duplicate phone numbers
    if (!resolvedPersonId && parsed.data.newPersonName) {
      if (existingPersonRes.data?.id) {
        resolvedPersonId = existingPersonRes.data.id;
      }

      if (!resolvedPersonId) {
        const inlinePersonId = crypto.randomUUID();
        const inlineRoles: PersonRole[] = parsed.data.newPersonRole
          ? [parsed.data.newPersonRole]
          : [];
        let { error: personErr } = await supabase
          .from("people")
          .insert({
            id: inlinePersonId,
            workspace_id: parsed.data.workspaceId,
            full_name: parsed.data.newPersonName,
            mobile: parsed.data.newPersonMobile,
            normalized_mobile: norm,
            roles: inlineRoles,
            created_by: user.id,
          });

        if (
          isCheckConstraintError(personErr) &&
          (inlineRoles.length === 0 || inlineRoles.includes("friend"))
        ) {
          const encoded = encodePre008RolesAndTags(inlineRoles, []);
          ({ error: personErr } = await supabase
            .from("people")
            .insert({
              id: inlinePersonId,
              workspace_id: parsed.data.workspaceId,
              full_name: parsed.data.newPersonName,
              mobile: parsed.data.newPersonMobile,
              normalized_mobile: norm,
              roles: encoded.roles,
              tags: encoded.tags,
              created_by: user.id,
            }));
        }

        if (personErr) {
          return { status: "error", message: formatDbError(personErr) };
        }
        resolvedPersonId = inlinePersonId;

        let { error: inlineLinkErr } = await supabase
          .from("person_workspace_links")
          .upsert(
            {
              person_id: resolvedPersonId,
              workspace_id: parsed.data.workspaceId,
              roles: inlineRoles,
              is_active: true,
              created_by: user.id,
            },
            { onConflict: "person_id,workspace_id" },
          );
        if (
          isCheckConstraintError(inlineLinkErr) &&
          inlineRoles.includes("friend")
        ) {
          const encoded = encodePre008RolesAndTags(inlineRoles, []);
          ({ error: inlineLinkErr } = await supabase
            .from("person_workspace_links")
            .upsert(
              {
                person_id: resolvedPersonId,
                workspace_id: parsed.data.workspaceId,
                roles: encoded.roles,
                tags: encoded.tags,
                is_active: true,
                created_by: user.id,
              },
              { onConflict: "person_id,workspace_id" },
            ));
        }
        if (
          inlineLinkErr &&
          inlineLinkErr.code !== "42P01" &&
          inlineLinkErr.code !== "PGRST205"
        ) {
          return { status: "error", message: formatDbError(inlineLinkErr) };
        }
      }
    }
    const personMs = Date.now() - personStartMs;

    if (parsed.data.obligationId) {
      const obligation = obligationRes.data;

      if (!obligation) {
        return {
          status: "error",
          message: "Linked obligation was not found in the selected workspace.",
        };
      }
      if (
        (obligation.direction === "receivable" && parsed.data.direction !== "in") ||
        (obligation.direction === "payable" && parsed.data.direction !== "out")
      ) {
        return {
          status: "error",
          message:
            obligation.direction === "receivable"
              ? "A receivable obligation can only be settled with a Money In entry."
              : "A payable obligation can only be settled with a Money Out entry.",
        };
      }
      if (obligation.status === "cancelled") {
        return {
          status: "error",
          message: "Cannot link a transaction to a cancelled obligation.",
        };
      }

      if (isSettledPaymentStatus(parsed.data.status)) {
        const remainingPaise = Math.max(
          0,
          toPaise(obligation.expected_amount) - toPaise(obligation.settled_amount),
        );
        if (toPaise(parsed.data.amount) > remainingPaise) {
          return {
            status: "error",
            message: `Amount exceeds remaining balance (₹${fromPaise(remainingPaise).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}).`,
          };
        }
      }
    }

    const insertStartMs = Date.now();
    if (parsed.data.direction === "out" && policyCheck.requiresApproval) {
        const { data: rpcRes, error: rpcError } = await supabase.rpc(
          "submit_approval_request",
          {
            p_workspace_id: parsed.data.workspaceId,
            p_operation_type: "money_out",
            p_amount: parsed.data.amount,
            p_summary: parsed.data.purpose,
            p_payload: {
              workspaceId: parsed.data.workspaceId,
              personId: resolvedPersonId,
              projectId: parsed.data.projectId,
              obligationId: parsed.data.obligationId,
              direction: "out",
              amount: parsed.data.amount,
              transactionDate: normalizeTransactionDateForStorage(parsed.data.transactionDate),
              purpose: parsed.data.purpose,
              category: parsed.data.category,
              paymentMethod: parsed.data.paymentMethod,
              referenceNumber: parsed.data.referenceNumber,
              status: parsed.data.status,
              notes: parsed.data.notes,
            },
            p_as_draft: false,
          },
        );

        if (rpcError || !rpcRes) {
          return {
            status: "error",
            message: formatDbError(rpcError),
          };
        }

        const out = rpcRes as { id?: string; request_number?: string };
        const insertMs = Date.now() - insertStartMs;
        const revalStartMs = Date.now();
        revalidateMoneyModules({
          personId: resolvedPersonId,
          includeApprovals: true,
        });
        const revalidateMs = Date.now() - revalStartMs;
        console.info(
          "[perf:recordTransactionAction]",
          JSON.stringify({
            authMs,
            precheckMs,
            personMs,
            insertMs,
            revalidateMs,
            totalMs: Date.now() - totalStartMs,
            outcome: "pending_approval",
          }),
        );
        return {
          status: "success",
          message: `Submitted ${out.request_number ?? "request"} for maker-checker approval (${policyCheck.requiredApprovals} approval${policyCheck.requiredApprovals === 1 ? "" : "s"} required).`,
          data: {
            id: "",
            personId: resolvedPersonId ?? null,
            pendingApproval: true,
            approvalRequestId: out.id,
            requestNumber: out.request_number,
          },
        };
      }

    const txInsertBase = {
      workspace_id: parsed.data.workspaceId,
      person_id: resolvedPersonId,
      project_id: parsed.data.projectId,
      obligation_id: parsed.data.obligationId,
      direction: parsed.data.direction,
      amount: parsed.data.amount,
      currency: "INR",
      transaction_date: normalizeTransactionDateForStorage(parsed.data.transactionDate),
      purpose: parsed.data.purpose,
      category: parsed.data.category,
      payment_method: parsed.data.paymentMethod,
      reference_number: parsed.data.referenceNumber,
      status: parsed.data.status,
      notes: parsed.data.notes,
      created_by: user.id,
    };

    let { data, error } = await supabase
      .from("transactions")
      .insert({
        ...txInsertBase,
        property_id: parsed.data.propertyId ?? null,
      })
      .select("id")
      .single();

    if (
      error &&
      !parsed.data.propertyId &&
      /column .*property_id/i.test(error.message ?? "")
    ) {
      ({ data, error } = await supabase
        .from("transactions")
        .insert(txInsertBase)
        .select("id")
        .single());
    }

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }
    const insertMs = Date.now() - insertStartMs;

    const revalStartMs = Date.now();
    revalidateMoneyModules({ personId: resolvedPersonId });
    const revalidateMs = Date.now() - revalStartMs;
    console.info(
      "[perf:recordTransactionAction]",
      JSON.stringify({
        authMs,
        precheckMs,
        personMs,
        insertMs,
        revalidateMs,
        totalMs: Date.now() - totalStartMs,
        outcome: "recorded",
      }),
    );

    return {
      status: "success",
      message:
        parsed.data.direction === "in"
          ? "Money received recorded."
          : "Money paid recorded.",
      data: { id: data.id, personId: resolvedPersonId ?? null },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to record transaction.",
    };
  }
}

export async function updateTransactionAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = transactionUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid transaction update.",
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    if (parsed.data.projectId) {
      const projectCheck = await assertProjectBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.projectId,
      );
      if (!projectCheck.ok) {
        return { status: "error", message: projectCheck.message };
      }
    }

    if (parsed.data.propertyId) {
      const propertyCheck = await assertPropertyBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.propertyId,
      );
      if (!propertyCheck.ok) {
        return { status: "error", message: propertyCheck.message };
      }
    }

    if (parsed.data.propertyId) {
      const propertyCheck = await assertPropertyBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.propertyId,
      );
      if (!propertyCheck.ok) {
        return { status: "error", message: propertyCheck.message };
      }
    }

    const updatePayload: Record<string, unknown> = {
      purpose: parsed.data.purpose,
      category: parsed.data.category,
      payment_method: parsed.data.paymentMethod,
      reference_number: parsed.data.referenceNumber,
      status: parsed.data.status,
      notes: parsed.data.notes,
      transaction_date: normalizeTransactionDateForStorage(parsed.data.transactionDate),
      ...(parsed.data.projectId !== undefined
        ? { project_id: parsed.data.projectId }
        : {}),
      ...(parsed.data.propertyId !== undefined
        ? { property_id: parsed.data.propertyId }
        : {}),
    };

    let { error } = await supabase
      .from("transactions")
      .update(updatePayload)
      .eq("id", parsed.data.transactionId)
      .eq("workspace_id", parsed.data.workspaceId)
      .is("deleted_at", null);

    if (isMissingColumnError(error)) {
      ({ error } = await supabase
        .from("transactions")
        .update(updatePayload)
        .eq("id", parsed.data.transactionId)
        .eq("workspace_id", parsed.data.workspaceId));
    }

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    revalidatePath(`/money/${parsed.data.transactionId}`);
    return { status: "success", message: "Transaction updated." };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update transaction.",
    };
  }
}

export async function deleteTransactionAction(
  transactionId: string,
  workspaceId: string,
): Promise<ActionResult> {
  if (!transactionId || !workspaceId) {
    return { status: "error", message: "Invalid transaction reference." };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspaceOwner(workspaceId);

    const { data, error } = await supabase
      .from("transactions")
      .update({
        deleted_at: new Date().toISOString(),
        deleted_by: user.id,
      })
      .eq("id", transactionId)
      .eq("workspace_id", workspaceId)
      .is("deleted_at", null)
      .select("id")
      .maybeSingle();

    if (isMissingColumnError(error)) {
      return {
        status: "error",
        message:
          "Recycle Bin soft-delete requires database migration 010 to be applied before deleting records. No transaction was deleted.",
      };
    }

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }
    if (!data) {
      return {
        status: "error",
        message: "Transaction not found or already in the Recycle Bin.",
      };
    }

    revalidateAllModules();
    revalidatePath(`/money/${transactionId}`);
    return {
      status: "success",
      message: "Transaction moved to Recycle Bin.",
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to move transaction to Recycle Bin.",
    };
  }
}

export async function createObligationAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = obligationCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid obligation details.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { error } = await supabase.from("payment_obligations").insert({
      workspace_id: parsed.data.workspaceId,
      person_id: parsed.data.personId,
      project_id: parsed.data.projectId,
      direction: parsed.data.direction,
      title: parsed.data.title,
      expected_amount: parsed.data.expectedAmount,
      due_date: parsed.data.dueDate,
      notes: parsed.data.notes,
      created_by: user.id,
    });

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return {
      status: "success",
      message:
        parsed.data.direction === "receivable"
          ? "Receivable recorded."
          : "Payable recorded.",
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to save obligation.",
    };
  }
}

export async function createLeadAction(
  input: unknown,
): Promise<ActionResult<{ id: string }>> {
  const parsed = leadCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid lead details.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    if (parsed.data.projectId) {
      const projectCheck = await assertProjectBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.projectId,
      );
      if (!projectCheck.ok) {
        return { status: "error", message: projectCheck.message };
      }
    }

    if (parsed.data.propertyId) {
      const propertyCheck = await assertPropertyBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.propertyId,
      );
      if (!propertyCheck.ok) {
        return { status: "error", message: propertyCheck.message };
      }
    }

    const normalizedMobile = normalizeMobileNumber(parsed.data.mobile);

    const leadInsertBase = {
      workspace_id: parsed.data.workspaceId,
      lead_name: parsed.data.leadName,
      mobile: parsed.data.mobile,
      normalized_mobile: normalizedMobile,
      email: parsed.data.email,
      source: parsed.data.source,
      interest: parsed.data.interest,
      requirements: parsed.data.requirements,
      location: parsed.data.location,
      budget: parsed.data.budget,
      expected_value: parsed.data.expectedValue,
      priority: parsed.data.priority,
      stage: parsed.data.stage,
      next_follow_up_at: parsed.data.nextFollowUpAt
        ? new Date(parsed.data.nextFollowUpAt).toISOString()
        : null,
      notes: parsed.data.notes,
      created_by: user.id,
    };

    let { data, error } = await supabase
      .from("leads")
      .insert({
        ...leadInsertBase,
        project_id: parsed.data.projectId ?? null,
      })
      .select("id")
      .single();

    if (error && !parsed.data.projectId && isMissingColumnError(error)) {
      ({ data, error } = await supabase
        .from("leads")
        .insert(leadInsertBase)
        .select("id")
        .single());
    }

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    await supabase.from("lead_activities").insert({
      workspace_id: parsed.data.workspaceId,
      lead_id: data.id,
      activity_type: "note",
      summary: `Lead created (${parsed.data.source}).`,
      actor_user_id: user.id,
    });

    revalidateAllModules();
    return {
      status: "success",
      message: "Lead added.",
      data: { id: data.id },
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to add lead.",
    };
  }
}

export async function updateLeadStageAction(
  leadId: string,
  workspaceId: string,
  stage: string,
): Promise<ActionResult> {
  if (!LEAD_STAGES.includes(stage as (typeof LEAD_STAGES)[number])) {
    return { status: "error", message: "Invalid stage." };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(workspaceId);
    const { error } = await supabase
      .from("leads")
      .update({ stage })
      .eq("id", leadId)
      .eq("workspace_id", workspaceId);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    await supabase.from("lead_activities").insert({
      workspace_id: workspaceId,
      lead_id: leadId,
      activity_type: "status_change",
      summary: `Stage moved to ${stage.replace("_", " ")}.`,
      actor_user_id: user.id,
    });

    revalidateAllModules();
    revalidatePath(`/leads/${leadId}`);
    return { status: "success", message: "Lead stage updated." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to update stage.",
    };
  }
}

const leadDetailsUpdateSchema = z.object({
  leadId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  leadName: z.string().trim().min(1, "Lead name is required.").max(120),
  interest: z.string().trim().max(160).nullable().optional(),
  budget: z.number().finite().nonnegative().nullable().optional(),
  budgetText: z.string().trim().max(160).nullable().optional(),
  priority: z.enum(["hot", "warm", "cold"]).optional(),
  preferredLocations: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  plotOrFlatSize: z.string().trim().max(120).nullable().optional(),
  landType: z.string().trim().max(80).nullable().optional(),
  purchaseTimeline: z.string().trim().max(160).nullable().optional(),
  officeVisitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  officeVisitTime: z.string().trim().max(40).nullable().optional(),
  officeVisitPurpose: z.string().trim().max(200).nullable().optional(),
  officeVisitStatus: z.enum(["Planned", "Completed", "Pending", "Not Scheduled"]).nullable().optional(),
  siteVisitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  siteVisitTime: z.string().trim().max(40).nullable().optional(),
  siteVisitLocation: z.string().trim().max(160).nullable().optional(),
  siteVisitStatus: z.enum(["Planned", "Completed", "Pending", "Not Scheduled"]).nullable().optional(),
  nextFollowUpDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  followUpTime: z.string().trim().max(40).nullable().optional(),
  followUpPurpose: z.string().trim().max(200).nullable().optional(),
  followUpStatus: z.enum(["Planned", "Completed", "Pending", "Not Scheduled"]).nullable().optional(),
  projectId: z
    .union([z.string().uuid("Select a valid project."), z.literal("")])
    .nullish()
    .transform((v) => (v && v.length > 0 ? v : null)),
  propertyId: z
    .union([z.string().uuid("Select a valid property."), z.literal("")])
    .nullish()
    .transform((v) => (v && v.length > 0 ? v : null)),
  requirementsNotes: z.string().trim().max(2500).nullable().optional(),
});

export async function updateLeadDetailsAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = leadDetailsUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid lead details.",
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    if (parsed.data.projectId) {
      const projectCheck = await assertProjectBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.projectId,
      );
      if (!projectCheck.ok) {
        return { status: "error", message: projectCheck.message };
      }
    }

    if (parsed.data.propertyId) {
      const propertyCheck = await assertPropertyBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.propertyId,
      );
      if (!propertyCheck.ok) {
        return { status: "error", message: propertyCheck.message };
      }
    }

    const { data: existingRow, error: fetchErr } = await supabase
      .from("leads")
      .select("id, ai_insights")
      .eq("id", parsed.data.leadId)
      .eq("workspace_id", parsed.data.workspaceId)
      .maybeSingle();

    if (fetchErr || !existingRow) {
      return { status: "error", message: "Lead not found in this workspace." };
    }

    const locNormalized = extractCanonicalLocations({
      rawLocations: parsed.data.preferredLocations ?? [],
    });
    const canonicalLocations = locNormalized.locations;
    const locationSummary =
      canonicalLocations.length > 0
        ? canonicalLocations.join(", ").slice(0, 160)
        : null;

    const noteLines = (parsed.data.requirementsNotes ?? "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    const prevInsights =
      existingRow.ai_insights && typeof existingRow.ai_insights === "object"
        ? (existingRow.ai_insights as Record<string, unknown>)
        : {};
    const prevConfidence =
      prevInsights.field_confidence &&
      typeof prevInsights.field_confidence === "object"
        ? (prevInsights.field_confidence as Record<string, unknown>)
        : {};

    const nextInsights: Record<string, unknown> = {
      ...prevInsights,
      confirmed_by_user: true,
      customer_name: parsed.data.leadName,
      property_or_product_interest: parsed.data.interest ?? null,
      budget_text: parsed.data.budgetText ?? null,
      preferred_location: locationSummary,
      preferred_locations: canonicalLocations,
      plot_or_flat_size: parsed.data.plotOrFlatSize ?? null,
      land_type: parsed.data.landType ?? null,
      purchase_timeline: parsed.data.purchaseTimeline ?? null,
      office_visit_date: parsed.data.officeVisitDate ?? null,
      office_visit_time: parsed.data.officeVisitTime ?? null,
      office_visit_purpose: parsed.data.officeVisitPurpose ?? null,
      office_visit_status: parsed.data.officeVisitStatus ?? null,
      site_visit_date: parsed.data.siteVisitDate ?? null,
      site_visit_time: parsed.data.siteVisitTime ?? null,
      site_visit_location: parsed.data.siteVisitLocation ?? null,
      site_visit_status: parsed.data.siteVisitStatus ?? null,
      suggested_follow_up_date: parsed.data.nextFollowUpDate ?? null,
      follow_up_time: parsed.data.followUpTime ?? null,
      follow_up_purpose: parsed.data.followUpPurpose ?? null,
      follow_up_status: parsed.data.followUpStatus ?? null,
      structured_notes: noteLines,
      field_confidence: {
        ...prevConfidence,
        customer_name: "high",
        interest: "high",
        budget: "high",
        location: "high",
        size: "high",
        timeline: "high",
        overall: "high",
      },
    };

    const nextFollowUpAtIso = parsed.data.nextFollowUpDate
      ? `${parsed.data.nextFollowUpDate}T10:00:00+05:30`
      : null;

    const updatePayload: Record<string, unknown> = {
      lead_name: parsed.data.leadName,
      interest: parsed.data.interest ?? null,
      budget: parsed.data.budget ?? null,
      location: locationSummary,
      requirements: parsed.data.requirementsNotes ?? null,
      next_follow_up_at: nextFollowUpAtIso,
      ai_insights: nextInsights,
      ...(parsed.data.priority ? { priority: parsed.data.priority } : {}),
      ...(parsed.data.projectId !== undefined
        ? { project_id: parsed.data.projectId }
        : {}),
    };

    let { error: updErr } = await supabase
      .from("leads")
      .update(updatePayload)
      .eq("id", parsed.data.leadId)
      .eq("workspace_id", parsed.data.workspaceId);

    if (
      updErr &&
      (/column .*ai_insights/i.test(updErr.message ?? "") ||
        (!parsed.data.projectId && /column .*project_id/i.test(updErr.message ?? "")))
    ) {
      const basePayload = { ...updatePayload };
      if (/column .*ai_insights/i.test(updErr.message ?? "")) {
        delete basePayload.ai_insights;
      }
      if (!parsed.data.projectId && /column .*project_id/i.test(updErr.message ?? "")) {
        delete basePayload.project_id;
      }
      const retry = await supabase
        .from("leads")
        .update(basePayload)
        .eq("id", parsed.data.leadId)
        .eq("workspace_id", parsed.data.workspaceId);
      updErr = retry.error;
    }

    if (updErr) {
      return { status: "error", message: formatDbError(updErr) };
    }

    revalidateAllModules();
    revalidatePath(`/leads/${parsed.data.leadId}`);
    return { status: "success", message: "Lead details updated." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to update lead details.",
    };
  }
}

export async function addLeadActivityAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = leadActivitySchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid activity.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { error } = await supabase.from("lead_activities").insert({
      workspace_id: parsed.data.workspaceId,
      lead_id: parsed.data.leadId,
      activity_type: parsed.data.activityType,
      summary: parsed.data.summary,
      actor_user_id: user.id,
    });

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidatePath(`/leads/${parsed.data.leadId}`);
    return { status: "success", message: "Activity logged." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to log activity.",
    };
  }
}

export async function convertLeadToPersonAction(
  leadId: string,
  workspaceId: string,
  linkDocumentIds?: string[],
): Promise<ActionResult<{ personId: string }>> {
  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(workspaceId);

    const { data: lead, error: leadErr } = await supabase
      .from("leads")
      .select("*")
      .eq("id", leadId)
      .eq("workspace_id", workspaceId)
      .maybeSingle();

    if (leadErr || !lead) {
      return { status: "error", message: "Lead not found." };
    }

    let personId: string | null = lead.linked_person_id;

    if (!personId && lead.normalized_mobile) {
      const { data: existingPerson } = await supabase
        .from("people")
        .select("id, roles")
        .eq("workspace_id", workspaceId)
        .eq("normalized_mobile", lead.normalized_mobile)
        .maybeSingle();

      if (existingPerson) {
        personId = existingPerson.id;
        const nextRoles = Array.from(
          new Set([...(existingPerson.roles ?? []), "customer"]),
        );
        await supabase
          .from("people")
          .update({ roles: nextRoles })
          .eq("id", existingPerson.id)
          .eq("workspace_id", workspaceId);
      }
    }

    if (!personId) {
      const newPersonId = crypto.randomUUID();
      const { error: personErr } = await supabase
        .from("people")
        .insert({
          id: newPersonId,
          workspace_id: workspaceId,
          full_name: lead.lead_name,
          mobile: lead.mobile,
          normalized_mobile: lead.normalized_mobile,
          email: lead.email,
          roles: ["customer"],
          city: lead.location,
          notes: lead.requirements ?? lead.notes,
          created_by: user.id,
        });

      if (personErr) {
        return { status: "error", message: formatDbError(personErr) };
      }
      personId = newPersonId;
    }

    const nowIso = new Date().toISOString();
    const { error: leadUpdateErr } = await supabase
      .from("leads")
      .update({
        linked_person_id: personId,
        stage: "converted",
        converted_at: nowIso,
      })
      .eq("id", leadId)
      .eq("workspace_id", workspaceId);

    if (leadUpdateErr) {
      return { status: "error", message: formatDbError(leadUpdateErr) };
    }

    await supabase.from("lead_activities").insert({
      workspace_id: workspaceId,
      lead_id: leadId,
      activity_type: "conversion",
      summary: `Converted to person record (source preserved: ${lead.source}).`,
      actor_user_id: user.id,
    });

    // Only link explicitly selected documents to the converted Customer (never auto-reclassify voice notes)
    const selectedDocIds = Array.isArray(linkDocumentIds)
      ? Array.from(
          new Set(
            linkDocumentIds.filter(
              (id): id is string => typeof id === "string" && id.trim().length > 0,
            ),
          ),
        )
      : [];
    if (selectedDocIds.length > 0 && personId) {
      const { data: verifiedDocs } = await supabase
        .from("document_metadata")
        .select("id")
        .eq("workspace_id", workspaceId)
        .eq("lead_id", leadId)
        .in("id", selectedDocIds)
        .is("deleted_at", null);

      const rowsToInsert = (verifiedDocs ?? []).map((doc) => ({
        workspace_id: workspaceId,
        document_id: doc.id,
        context_type: "customer",
        person_id: personId,
        lead_id: leadId,
        created_by: user.id,
      }));
      if (rowsToInsert.length > 0) {
        await supabase.from("document_associations").insert(rowsToInsert);
      }
    }

    revalidateAllModules();
    revalidatePath(`/leads/${leadId}`);
    if (personId) revalidatePath(`/people/${personId}`);
    return {
      status: "success",
      message: "Lead converted and linked to People directory.",
      data: { personId: personId! },
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to convert lead.",
    };
  }
}

export async function createTaskAction(input: unknown): Promise<ActionResult> {
  const parsed = taskCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid task.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { error } = await supabase.from("tasks").insert({
      workspace_id: parsed.data.workspaceId,
      title: parsed.data.title,
      description: parsed.data.description,
      due_at: parsed.data.dueAt ? new Date(parsed.data.dueAt).toISOString() : null,
      priority: parsed.data.priority,
      status: parsed.data.status,
      person_id: parsed.data.personId,
      lead_id: parsed.data.leadId,
      project_id: parsed.data.projectId,
      created_by: user.id,
    });

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return { status: "success", message: "Task saved." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to create task.",
    };
  }
}

export async function updateTaskStatusAction(
  taskId: string,
  workspaceId: string,
  status: string,
): Promise<ActionResult> {
  if (!TASK_STATUSES.includes(status as (typeof TASK_STATUSES)[number])) {
    return { status: "error", message: "Invalid task status." };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(workspaceId);
    const { error } = await supabase
      .from("tasks")
      .update({
        status,
        completed_at: status === "completed" ? new Date().toISOString() : null,
      })
      .eq("id", taskId)
      .eq("workspace_id", workspaceId);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return { status: "success", message: "Task updated." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to update task.",
    };
  }
}

export async function createProjectAction(
  input: unknown,
): Promise<
  ActionResult<{
    id: string;
    workspaceId: string;
    name: string;
    status: string;
  }>
> {
  const parsed = projectCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid project.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { data, error } = await supabase
      .from("projects")
      .insert({
        workspace_id: parsed.data.workspaceId,
        name: parsed.data.name,
        location: parsed.data.location,
        description: parsed.data.description,
        status: parsed.data.status,
        start_date: parsed.data.startDate,
        expected_completion_date: parsed.data.expectedCompletionDate,
        budget: parsed.data.budget,
        created_by: user.id,
      })
      .select("id, workspace_id, name, status")
      .single();

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return {
      status: "success",
      message: "Project created.",
      data: {
        id: data.id,
        workspaceId: data.workspace_id,
        name: data.name,
        status: data.status,
      },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to create project.",
    };
  }
}

export async function createNoteAction(input: unknown): Promise<ActionResult> {
  const parsed = noteCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid note.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { error } = await supabase.from("notes").insert({
      workspace_id: parsed.data.workspaceId,
      title: parsed.data.title,
      content: parsed.data.content,
      person_id: parsed.data.personId,
      lead_id: parsed.data.leadId,
      project_id: parsed.data.projectId,
      created_by: user.id,
    });

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    if (parsed.data.personId) revalidatePath(`/people/${parsed.data.personId}`);
    return { status: "success", message: "Note saved." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to save note.",
    };
  }
}

export async function updateNoteAction(input: unknown): Promise<ActionResult> {
  const parsed = noteUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid note update.",
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { error } = await supabase
      .from("notes")
      .update({
        title: parsed.data.title,
        content: parsed.data.content,
        person_id: parsed.data.personId,
        lead_id: parsed.data.leadId,
        project_id: parsed.data.projectId,
      })
      .eq("id", parsed.data.noteId)
      .eq("workspace_id", parsed.data.workspaceId);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    if (parsed.data.personId) revalidatePath(`/people/${parsed.data.personId}`);
    return { status: "success", message: "Note updated." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to update note.",
    };
  }
}

export async function deleteNoteAction(
  noteId: string,
  workspaceId: string,
): Promise<ActionResult> {
  if (!noteId || !workspaceId) {
    return { status: "error", message: "Invalid note reference." };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(workspaceId);
    const { error } = await supabase
      .from("notes")
      .delete()
      .eq("id", noteId)
      .eq("workspace_id", workspaceId);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return { status: "success", message: "Note deleted." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to delete note.",
    };
  }
}

export async function updateDocumentMetadataAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = documentMetadataUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid document update."),
    };
  }

  try {
    const {
      documentId,
      workspaceId,
      targetWorkspaceId,
      title,
      category,
      customCategoryId,
      personId,
      transactionId,
      projectId,
    } = parsed.data;

    const { supabase } = await requireAuthedUserAndWorkspace(workspaceId);
    const destinationWorkspaceId = targetWorkspaceId ?? workspaceId;

    if (destinationWorkspaceId !== workspaceId) {
      await requireAuthedUserAndWorkspace(destinationWorkspaceId);
    }

    const { error } = await supabase
      .from("document_metadata")
      .update({
        workspace_id: destinationWorkspaceId,
        title,
        category,
        person_id: personId ?? null,
        transaction_id: transactionId ?? null,
        project_id: projectId ?? null,
      })
      .eq("id", documentId)
      .eq("workspace_id", workspaceId);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    if (destinationWorkspaceId !== workspaceId) {
      await assignDocumentCustomCategoryInSettings(
        supabase,
        workspaceId,
        documentId,
        null,
      );
    }
    await assignDocumentCustomCategoryInSettings(
      supabase,
      destinationWorkspaceId,
      documentId,
      customCategoryId ?? null,
    );

    revalidateAllModules();
    return { status: "success", message: "Document updated." };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update document.",
    };
  }
}

const SYSTEM_DOCUMENT_CATEGORY_LABELS = new Set<string>(
  DOCUMENT_CATEGORIES.map((c) => c.replaceAll("_", " ").toLowerCase()),
);

export async function createDocumentCategoryAction(
  input: unknown,
): Promise<ActionResult<WorkspaceDocumentCategory>> {
  const parsed = documentCategoryCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid category details."),
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const settings = await readWorkspaceSettingsJson(
      supabase,
      parsed.data.workspaceId,
    );
    const existing = parseDocumentCategoriesFromSettings(
      parsed.data.workspaceId,
      settings,
    );
    const lowerName = parsed.data.name.toLowerCase();

    if (SYSTEM_DOCUMENT_CATEGORY_LABELS.has(lowerName)) {
      return {
        status: "error",
        message: `"${parsed.data.name}" is already a protected system category.`,
      };
    }

    const dup = existing.find((c) => c.name.toLowerCase() === lowerName);
    if (dup) {
      return {
        status: "error",
        message: dup.archived
          ? `"${dup.name}" already exists as an archived category here.`
          : `"${dup.name}" already exists in this source.`,
      };
    }

    const newItem: StoredDocumentCategory = {
      id: crypto.randomUUID(),
      name: parsed.data.name,
      description: parsed.data.description ?? null,
      icon: parsed.data.icon ?? null,
      color: parsed.data.color ?? null,
      archived: false,
      createdAt: new Date().toISOString(),
    };

    const nextList: StoredDocumentCategory[] = [
      ...existing.map(
        ({ id, name, description, icon, color, archived, createdAt }) => ({
          id,
          name,
          description,
          icon,
          color,
          archived,
          createdAt,
        }),
      ),
      newItem,
    ];

    const { error } = await saveWorkspaceSettingsJson(
      supabase,
      parsed.data.workspaceId,
      {
        ...settings,
        document_categories: nextList,
      },
    );

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return {
      status: "success",
      message: `Created category "${newItem.name}".`,
      data: {
        id: newItem.id,
        workspaceId: parsed.data.workspaceId,
        name: newItem.name,
        description: newItem.description ?? null,
        icon: newItem.icon ?? null,
        color: newItem.color ?? null,
        archived: false,
        createdAt: newItem.createdAt!,
      },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to create category.",
    };
  }
}

export async function updateDocumentCategoryAction(
  input: unknown,
): Promise<ActionResult<WorkspaceDocumentCategory>> {
  const parsed = documentCategoryUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid category update."),
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const settings = await readWorkspaceSettingsJson(
      supabase,
      parsed.data.workspaceId,
    );
    const existing = parseDocumentCategoriesFromSettings(
      parsed.data.workspaceId,
      settings,
    );
    const target = existing.find((c) => c.id === parsed.data.categoryId);
    if (!target) {
      return { status: "error", message: "Custom category not found." };
    }

    const lowerName = parsed.data.name.toLowerCase();
    if (SYSTEM_DOCUMENT_CATEGORY_LABELS.has(lowerName)) {
      return {
        status: "error",
        message: `"${parsed.data.name}" is a protected system category name.`,
      };
    }

    const dup = existing.find(
      (c) =>
        c.id !== target.id && c.name.toLowerCase() === lowerName,
    );
    if (dup) {
      return {
        status: "error",
        message: `Another category named "${dup.name}" already exists.`,
      };
    }

    const updatedItem: WorkspaceDocumentCategory = {
      ...target,
      name: parsed.data.name,
      description: parsed.data.description ?? null,
      icon: parsed.data.icon ?? null,
      color: parsed.data.color ?? null,
    };

    const nextList: StoredDocumentCategory[] = existing.map((c) => {
      const item = c.id === target.id ? updatedItem : c;
      return {
        id: item.id,
        name: item.name,
        description: item.description,
        icon: item.icon,
        color: item.color,
        archived: item.archived,
        createdAt: item.createdAt,
      };
    });

    const { error } = await saveWorkspaceSettingsJson(
      supabase,
      parsed.data.workspaceId,
      {
        ...settings,
        document_categories: nextList,
      },
    );

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return {
      status: "success",
      message: `Updated category "${updatedItem.name}".`,
      data: updatedItem,
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update category.",
    };
  }
}

export async function archiveDocumentCategoryAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = documentCategoryArchiveSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: "Invalid category reference." };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const settings = await readWorkspaceSettingsJson(
      supabase,
      parsed.data.workspaceId,
    );
    const existing = parseDocumentCategoriesFromSettings(
      parsed.data.workspaceId,
      settings,
    );
    const target = existing.find((c) => c.id === parsed.data.categoryId);
    if (!target) {
      return { status: "error", message: "Custom category not found." };
    }

    const nextList: StoredDocumentCategory[] = existing.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      icon: c.icon,
      color: c.color,
      archived: c.id === target.id ? parsed.data.archived : c.archived,
      createdAt: c.createdAt,
    }));

    const { error } = await saveWorkspaceSettingsJson(
      supabase,
      parsed.data.workspaceId,
      {
        ...settings,
        document_categories: nextList,
      },
    );

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return {
      status: "success",
      message: parsed.data.archived
        ? `Archived "${target.name}".`
        : `Restored "${target.name}".`,
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update category.",
    };
  }
}

export async function deleteDocumentCategoryAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = documentCategoryDeleteSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: "Invalid category reference." };
  }

  try {
    const {
      workspaceId,
      categoryId,
      reassignToCategory,
      reassignToCustomCategoryId,
    } = parsed.data;
    const { supabase } = await requireAuthedUserAndWorkspace(workspaceId);
    const settings = await readWorkspaceSettingsJson(supabase, workspaceId);
    const existing = parseDocumentCategoriesFromSettings(workspaceId, settings);
    const target = existing.find((c) => c.id === categoryId);
    if (!target) {
      return { status: "error", message: "Custom category not found." };
    }

    const assignments = parseDocumentCategoryAssignmentsFromSettings(settings);
    const assignedDocIds = Object.entries(assignments)
      .filter(([, catId]) => catId === categoryId)
      .map(([docId]) => docId);

    let activeAssignedIds: string[] = [];
    if (assignedDocIds.length > 0) {
      const { data: activeDocs } = await supabase
        .from("document_metadata")
        .select("id")
        .eq("workspace_id", workspaceId)
        .in("id", assignedDocIds)
        .is("deleted_at", null);
      activeAssignedIds = (activeDocs ?? []).map((d) => d.id);
    }

    if (activeAssignedIds.length > 0 && !reassignToCategory) {
      return {
        status: "error",
        message: `"${target.name}" is used by ${activeAssignedIds.length} document(s). Choose a replacement category to reassign them first.`,
      };
    }

    if (activeAssignedIds.length > 0 && reassignToCategory) {
      await supabase
        .from("document_metadata")
        .update({ category: reassignToCategory })
        .eq("workspace_id", workspaceId)
        .in("id", activeAssignedIds);
    }

    const nextAssignments: Record<string, string> = { ...assignments };
    for (const docId of assignedDocIds) {
      if (reassignToCustomCategoryId && activeAssignedIds.includes(docId)) {
        nextAssignments[docId] = reassignToCustomCategoryId;
      } else {
        delete nextAssignments[docId];
      }
    }

    const nextList: StoredDocumentCategory[] = existing
      .filter((c) => c.id !== categoryId)
      .map(({ id, name, description, icon, color, archived, createdAt }) => ({
        id,
        name,
        description,
        icon,
        color,
        archived,
        createdAt,
      }));

    const { error } = await saveWorkspaceSettingsJson(
      supabase,
      workspaceId,
      {
        ...settings,
        document_categories: nextList,
        document_category_assignments: nextAssignments,
      },
    );

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return {
      status: "success",
      message:
        activeAssignedIds.length > 0
          ? `Reassigned ${activeAssignedIds.length} document(s) and deleted "${target.name}".`
          : `Deleted category "${target.name}".`,
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to delete category.",
    };
  }
}

export async function saveDocumentMetadataAction(
  input: unknown,
): Promise<ActionResult<{ id: string }>> {
  const parsed = documentMetadataCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid document metadata."),
    };
  }

  if (!isValidWorkspaceObjectKey(parsed.data.r2ObjectKey, parsed.data.workspaceId)) {
    return {
      status: "error",
      message: "Storage object key does not follow canonical workspace isolation rules.",
    };
  }

  const fileCheck = validateUploadFileMetadata({
    fileName: parsed.data.fileName,
    mimeType: parsed.data.mimeType,
    fileSizeBytes: parsed.data.fileSizeBytes,
  });
  if (!fileCheck.ok || !fileCheck.normalizedMimeType || !fileCheck.sanitizedFileName) {
    return {
      status: "error",
      message: fileCheck.error ?? "Invalid file metadata.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const activeProvider = getActiveStorageProvider();

    if (isStorageConfigured()) {
      const headRes = await headStorageObject(
        supabase,
        activeProvider,
        parsed.data.r2ObjectKey,
      );
      if (!headRes.ok) {
        return {
          status: "error",
          message: headRes.error,
        };
      }
      const headerRes = await getStorageObjectHeaderBytes(
        supabase,
        activeProvider,
        parsed.data.r2ObjectKey,
        64,
      );
      if (!headerRes.ok) {
        return {
          status: "error",
          message: headerRes.error,
        };
      }
      const sigRes = inspectFileSignature(
        headerRes.bytes,
        fileCheck.normalizedMimeType,
      );
      if (!sigRes.ok) {
        return {
          status: "error",
          message: sigRes.error ?? "Uploaded file signature verification failed.",
        };
      }
    }

    const insertRes = await insertDocumentMetadataWithStorageRollback(supabase, {
      userId: user.id,
      workspaceId: parsed.data.workspaceId,
      storageProvider: activeProvider,
      category: parsed.data.category,
      title: parsed.data.title,
      fileName: fileCheck.sanitizedFileName,
      mimeType: fileCheck.normalizedMimeType,
      fileSizeBytes: parsed.data.fileSizeBytes,
      objectKey: parsed.data.r2ObjectKey,
      personId: parsed.data.personId ?? null,
      transactionId: parsed.data.transactionId ?? null,
      projectId: parsed.data.projectId ?? null,
    });

    if (!insertRes.ok) {
      return { status: "error", message: insertRes.error };
    }

    revalidateAllModules();
    return {
      status: "success",
      message: "Document recorded.",
      data: { id: insertRes.id },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to save document metadata.",
    };
  }
}

async function readWorkspaceSettingsJson(
  supabase: Awaited<ReturnType<typeof createSupabaseActionClient>>,
  workspaceId: string,
): Promise<Record<string, unknown>> {
  const { data } = await supabase
    .from("workspace_settings")
    .select("settings")
    .eq("workspace_id", workspaceId)
    .maybeSingle();

  if (data?.settings && typeof data.settings === "object") {
    return { ...(data.settings as Record<string, unknown>) };
  }
  return {};
}

/**
 * Persists `workspace_settings.settings` using `.update()` when the row already
 * exists (created automatically by the `on_workspace_created` trigger) so it
 * works with `GRANT SELECT, UPDATE` + `workspace_settings_update_owner` RLS
 * without requiring an `INSERT` grant on `upsert()`. Falls back to `.insert()`
 * only when no row exists yet.
 */
async function saveWorkspaceSettingsJson(
  supabase: Awaited<ReturnType<typeof createSupabaseActionClient>>,
  workspaceId: string,
  nextSettings: Record<string, unknown>,
) {
  const { data: existingRow } = await supabase
    .from("workspace_settings")
    .select("workspace_id")
    .eq("workspace_id", workspaceId)
    .maybeSingle();

  if (existingRow?.workspace_id) {
    return supabase
      .from("workspace_settings")
      .update({ settings: nextSettings })
      .eq("workspace_id", workspaceId);
  }

  return supabase.from("workspace_settings").insert({
    workspace_id: workspaceId,
    settings: nextSettings,
  });
}

function getBuiltInCategoriesForDirection(direction: "in" | "out"): Set<string> {
  const groups =
    direction === "in" ? MONEY_IN_CATEGORY_GROUPS : MONEY_OUT_CATEGORY_GROUPS;
  return new Set(
    groups.flatMap((g) => g.items.map((item) => item.toLowerCase())),
  );
}

export async function createWorkspaceCategoryAction(
  input: unknown,
): Promise<ActionResult<WorkspaceCustomCategory>> {
  const parsed = workspaceCategoryCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid category details."),
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const settings = await readWorkspaceSettingsJson(
      supabase,
      parsed.data.workspaceId,
    );
    const existing = parseCustomCategoriesFromSettings(
      parsed.data.workspaceId,
      settings,
    );
    const lowerName = parsed.data.name.toLowerCase();

    const builtIn = getBuiltInCategoriesForDirection(parsed.data.direction);
    if (builtIn.has(lowerName)) {
      return {
        status: "error",
        message: `"${parsed.data.name}" is already a built-in category.`,
      };
    }

    const dup = existing.find(
      (c) =>
        c.direction === parsed.data.direction &&
        c.name.toLowerCase() === lowerName,
    );
    if (dup) {
      return {
        status: "error",
        message: dup.archived
          ? `"${dup.name}" already exists as an archived category in this workspace. Unarchive it from Settings → Categories.`
          : `"${dup.name}" already exists in this workspace.`,
      };
    }

    const newItem: StoredWorkspaceCategory = {
      id: crypto.randomUUID(),
      name: parsed.data.name,
      direction: parsed.data.direction,
      archived: false,
      createdAt: new Date().toISOString(),
    };

    const nextList: StoredWorkspaceCategory[] = [
      ...existing.map(({ id, name, direction, archived, createdAt }) => ({
        id,
        name,
        direction,
        archived,
        createdAt,
      })),
      newItem,
    ];

    const { error } = await supabase.from("workspace_settings").upsert(
      {
        workspace_id: parsed.data.workspaceId,
        settings: {
          ...settings,
          transactionCategories: nextList,
        },
      },
      { onConflict: "workspace_id" },
    );

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    revalidatePath("/settings");
    return {
      status: "success",
      message: `Added category "${newItem.name}".`,
      data: { ...newItem, workspaceId: parsed.data.workspaceId },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to add category.",
    };
  }
}

export async function updateWorkspaceCategoryAction(
  input: unknown,
): Promise<ActionResult<WorkspaceCustomCategory>> {
  const parsed = workspaceCategoryUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid category update."),
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const settings = await readWorkspaceSettingsJson(
      supabase,
      parsed.data.workspaceId,
    );
    const existing = parseCustomCategoriesFromSettings(
      parsed.data.workspaceId,
      settings,
    );
    const target = existing.find((c) => c.id === parsed.data.categoryId);
    if (!target) {
      return { status: "error", message: "Category not found in this workspace." };
    }

    const lowerName = parsed.data.name.toLowerCase();
    const builtIn = getBuiltInCategoriesForDirection(target.direction);
    if (builtIn.has(lowerName)) {
      return {
        status: "error",
        message: `"${parsed.data.name}" matches a built-in category name.`,
      };
    }

    const dup = existing.find(
      (c) =>
        c.id !== target.id &&
        c.direction === target.direction &&
        c.name.toLowerCase() === lowerName,
    );
    if (dup) {
      return {
        status: "error",
        message: `"${dup.name}" already exists for ${target.direction === "in" ? "Money In" : "Money Out"}.`,
      };
    }

    const updatedItem: WorkspaceCustomCategory = {
      ...target,
      name: parsed.data.name,
    };

    const nextList = existing.map((c) =>
      c.id === target.id
        ? {
            id: c.id,
            name: parsed.data.name,
            direction: c.direction,
            archived: c.archived,
            createdAt: c.createdAt,
          }
        : {
            id: c.id,
            name: c.name,
            direction: c.direction,
            archived: c.archived,
            createdAt: c.createdAt,
          },
    );

    const { error } = await supabase.from("workspace_settings").upsert(
      {
        workspace_id: parsed.data.workspaceId,
        settings: {
          ...settings,
          transactionCategories: nextList,
        },
      },
      { onConflict: "workspace_id" },
    );

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    revalidatePath("/settings");
    return {
      status: "success",
      message: `Updated category to "${parsed.data.name}".`,
      data: updatedItem,
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update category.",
    };
  }
}

export async function archiveWorkspaceCategoryAction(
  input: unknown,
): Promise<ActionResult<WorkspaceCustomCategory>> {
  const parsed = workspaceCategoryArchiveSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid archive request."),
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const settings = await readWorkspaceSettingsJson(
      supabase,
      parsed.data.workspaceId,
    );
    const existing = parseCustomCategoriesFromSettings(
      parsed.data.workspaceId,
      settings,
    );
    const target = existing.find((c) => c.id === parsed.data.categoryId);
    if (!target) {
      return { status: "error", message: "Category not found in this workspace." };
    }

    const updatedItem: WorkspaceCustomCategory = {
      ...target,
      archived: parsed.data.archived,
    };

    const nextList = existing.map((c) => ({
      id: c.id,
      name: c.name,
      direction: c.direction,
      archived: c.id === target.id ? parsed.data.archived : c.archived,
      createdAt: c.createdAt,
    }));

    const { error } = await supabase.from("workspace_settings").upsert(
      {
        workspace_id: parsed.data.workspaceId,
        settings: {
          ...settings,
          transactionCategories: nextList,
        },
      },
      { onConflict: "workspace_id" },
    );

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    revalidatePath("/settings");
    return {
      status: "success",
      message: parsed.data.archived
        ? `Archived "${target.name}" (historical transactions preserved).`
        : `Restored "${target.name}".`,
      data: updatedItem,
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update category.",
    };
  }
}

export async function deleteWorkspaceCategoryAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = workspaceCategoryDeleteSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid delete request."),
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const settings = await readWorkspaceSettingsJson(
      supabase,
      parsed.data.workspaceId,
    );
    const existing = parseCustomCategoriesFromSettings(
      parsed.data.workspaceId,
      settings,
    );
    const target = existing.find((c) => c.id === parsed.data.categoryId);
    if (!target) {
      return { status: "error", message: "Category not found in this workspace." };
    }

    // Safe delete check: never remove a custom category still referenced by historical transactions
    const { count, error: refErr } = await supabase
      .from("transactions")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", parsed.data.workspaceId)
      .eq("direction", target.direction)
      .eq("category", target.name);

    if (refErr) {
      return { status: "error", message: formatDbError(refErr) };
    }

    if ((count ?? 0) > 0) {
      return {
        status: "error",
        message: `"${target.name}" is used by ${count} transaction(s). Archive it instead to preserve historical reports.`,
      };
    }

    const nextList = existing
      .filter((c) => c.id !== target.id)
      .map(({ id, name, direction, archived, createdAt }) => ({
        id,
        name,
        direction,
        archived,
        createdAt,
      }));

    const { error } = await supabase.from("workspace_settings").upsert(
      {
        workspace_id: parsed.data.workspaceId,
        settings: {
          ...settings,
          transactionCategories: nextList,
        },
      },
      { onConflict: "workspace_id" },
    );

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    revalidatePath("/settings");
    return {
      status: "success",
      message: `Deleted category "${target.name}".`,
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to delete category.",
    };
  }
}

export async function updateWorkspaceVoucherBrandingAction(
  input: unknown,
): Promise<ActionResult<WorkspaceVoucherBranding>> {
  const parsed = workspaceVoucherBrandingSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid voucher branding details."),
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspaceOwner(
      parsed.data.workspaceId,
    );
    const settings = await readWorkspaceSettingsJson(
      supabase,
      parsed.data.workspaceId,
    );

    const nextBranding = {
      legalOrDisplayName: parsed.data.legalOrDisplayName,
      address: parsed.data.address,
      phone: parsed.data.phone,
      email: parsed.data.email,
      website: parsed.data.website,
      signatoryName: parsed.data.signatoryName,
      gstin: parsed.data.gstin,
      logoDataUrl: parsed.data.logoDataUrl,
    };

    const { error } = await saveWorkspaceSettingsJson(
      supabase,
      parsed.data.workspaceId,
      {
        ...settings,
        voucherBranding: nextBranding,
      },
    );

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    revalidatePath("/settings");
    revalidatePath("/companies");
    revalidatePath("/money");
    return {
      status: "success",
      message: "Branding settings saved.",
      data: parseVoucherBrandingFromSettings(parsed.data.workspaceId, {
        voucherBranding: nextBranding,
      }),
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to save voucher branding.",
    };
  }
}

export async function deleteTransactionDocumentAction(
  documentId: string,
  workspaceId: string,
): Promise<ActionResult> {
  if (!documentId || !workspaceId) {
    return { status: "error", message: "Invalid document reference." };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspaceOwner(workspaceId);

    const { data: doc, error: fetchErr } = await supabase
      .from("document_metadata")
      .select("id, workspace_id, transaction_id")
      .eq("id", documentId)
      .eq("workspace_id", workspaceId)
      .is("deleted_at", null)
      .maybeSingle();

    if (isMissingColumnError(fetchErr)) {
      return {
        status: "error",
        message:
          "Recycle Bin soft-delete requires database migration 010 to be applied before removing attachments. No document was deleted.",
      };
    }

    if (fetchErr || !doc) {
      return {
        status: "error",
        message: "Attachment not found, already recycled, or access denied.",
      };
    }

    // Soft-delete preserves Cloudflare R2 object so restoration keeps file downloadable
    const { data: updated, error: updateErr } = await supabase
      .from("document_metadata")
      .update({
        deleted_at: new Date().toISOString(),
        deleted_by: user.id,
      })
      .eq("id", documentId)
      .eq("workspace_id", workspaceId)
      .is("deleted_at", null)
      .select("id")
      .maybeSingle();

    if (updateErr) {
      return { status: "error", message: formatDbError(updateErr) };
    }
    if (!updated) {
      return {
        status: "error",
        message: "Attachment was already moved to the Recycle Bin.",
      };
    }

    revalidateAllModules();
    if (doc.transaction_id) {
      revalidatePath(`/money/${doc.transaction_id}`);
    }
    return {
      status: "success",
      message: "Attachment moved to Recycle Bin.",
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to move attachment to Recycle Bin.",
    };
  }
}

const recycleBinActionSchema = z.object({
  entityType: z.enum(["transaction", "document_metadata"]),
  id: z.string().uuid("Invalid record ID."),
  workspaceId: z.string().uuid("Invalid workspace ID."),
});

export async function restoreRecycledItemAction(
  input: unknown,
): Promise<ActionResult<{ id: string; entityType: "transaction" | "document_metadata"; href: string | null }>> {
  const parsed = recycleBinActionSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid restore request.",
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspaceOwner(
      parsed.data.workspaceId,
    );

    if (parsed.data.entityType === "transaction") {
      const { data: existing, error: fetchErr } = await supabase
        .from("transactions")
        .select("id, workspace_id, obligation_id, person_id, purpose, deleted_at")
        .eq("id", parsed.data.id)
        .eq("workspace_id", parsed.data.workspaceId)
        .maybeSingle();

      if (isMissingColumnError(fetchErr)) {
        return {
          status: "error",
          message: "Recycle Bin requires database migration 010 to be applied.",
        };
      }
      if (fetchErr || !existing) {
        return {
          status: "error",
          message: "Transaction not found or access denied.",
        };
      }
      if (!existing.deleted_at) {
        return {
          status: "error",
          message: "This transaction has already been restored.",
        };
      }

      const { data: restored, error: restoreErr } = await supabase
        .from("transactions")
        .update({ deleted_at: null, deleted_by: null })
        .eq("id", parsed.data.id)
        .eq("workspace_id", parsed.data.workspaceId)
        .not("deleted_at", "is", null)
        .select("id, person_id")
        .maybeSingle();

      if (restoreErr) {
        return { status: "error", message: formatDbError(restoreErr) };
      }
      if (!restored) {
        return {
          status: "error",
          message: "Transaction could not be restored because its Recycle Bin state changed.",
        };
      }

      revalidateAllModules();
      revalidatePath(`/money/${parsed.data.id}`);
      if (restored.person_id) revalidatePath(`/people/${restored.person_id}`);
      return {
        status: "success",
        message: `Restored "${existing.purpose}".`,
        data: {
          id: parsed.data.id,
          entityType: "transaction",
          href: `/money/${parsed.data.id}`,
        },
      };
    }

    let docProvider: StorageProviderId = "r2";
    let docObjectKey = "";
    let docExisting: {
      id: string;
      workspace_id: string;
      title: string;
      file_name: string;
      r2_object_key: string;
      transaction_id: string | null;
      person_id: string | null;
      deleted_at: string | null;
      storage_provider?: string | null;
      storage_object_key?: string | null;
    } | null = null;

    const fullRestoreRes = await supabase
      .from("document_metadata")
      .select("id, workspace_id, title, file_name, storage_provider, storage_object_key, r2_object_key, transaction_id, person_id, deleted_at")
      .eq("id", parsed.data.id)
      .eq("workspace_id", parsed.data.workspaceId)
      .maybeSingle();

    let docFetchErr = fullRestoreRes.error;
    docExisting = fullRestoreRes.data;

    if (isMissingColumnError(docFetchErr)) {
      const legacyRestoreRes = await supabase
        .from("document_metadata")
        .select("id, workspace_id, title, file_name, r2_object_key, transaction_id, person_id, deleted_at")
        .eq("id", parsed.data.id)
        .eq("workspace_id", parsed.data.workspaceId)
        .maybeSingle();
      docFetchErr = legacyRestoreRes.error;
      docExisting = legacyRestoreRes.data;
    }

    if (isMissingColumnError(docFetchErr)) {
      return {
        status: "error",
        message: "Recycle Bin requires database migration 010 to be applied.",
      };
    }
    if (docFetchErr || !docExisting) {
      return {
        status: "error",
        message: "Document not found or access denied.",
      };
    }
    if (!docExisting.deleted_at) {
      return {
        status: "error",
        message: "This document has already been restored.",
      };
    }

    docProvider = docExisting.storage_provider === "supabase" ? "supabase" : "r2";
    docObjectKey = docExisting.storage_object_key ?? docExisting.r2_object_key;

    const { data: restoredDoc, error: docRestoreErr } = await supabase
      .from("document_metadata")
      .update({ deleted_at: null, deleted_by: null })
      .eq("id", parsed.data.id)
      .eq("workspace_id", parsed.data.workspaceId)
      .not("deleted_at", "is", null)
      .select("id, transaction_id, person_id")
      .maybeSingle();

    if (docRestoreErr) {
      return { status: "error", message: formatDbError(docRestoreErr) };
    }
    if (!restoredDoc) {
      return {
        status: "error",
        message: "Document could not be restored because its Recycle Bin state changed.",
      };
    }

    revalidateAllModules();
    if (restoredDoc.transaction_id) {
      revalidatePath(`/money/${restoredDoc.transaction_id}`);
    }
    if (restoredDoc.person_id) {
      revalidatePath(`/people/${restoredDoc.person_id}`);
    }

    let restoreNote = "";
    if (
      isProviderAvailable(docProvider) &&
      isValidWorkspaceObjectKey(docObjectKey, docExisting.workspace_id)
    ) {
      const headRes = await headStorageObject(supabase, docProvider, docObjectKey);
      if (!headRes.ok && headRes.code === "OBJECT_NOT_FOUND") {
        restoreNote =
          " (Note: underlying storage object could not be located in private bucket.)";
      }
    }

    return {
      status: "success",
      message: `Restored "${docExisting.title || docExisting.file_name}".${restoreNote}`,
      data: {
        id: parsed.data.id,
        entityType: "document_metadata",
        href: restoredDoc.transaction_id
          ? `/money/${restoredDoc.transaction_id}`
          : "/documents",
      },
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to restore item.",
    };
  }
}

export async function permanentlyDeleteRecycledItemAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = recycleBinActionSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid deletion request.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspaceOwner(
      parsed.data.workspaceId,
    );

    if (parsed.data.entityType === "transaction") {
      const [{ data: existing, error: fetchErr }, { count: linkedDocsCount }] =
        await Promise.all([
          supabase
            .from("transactions")
            .select("id, workspace_id, purpose, deleted_at")
            .eq("id", parsed.data.id)
            .eq("workspace_id", parsed.data.workspaceId)
            .maybeSingle(),
          supabase
            .from("document_metadata")
            .select("id", { count: "exact", head: true })
            .eq("transaction_id", parsed.data.id)
            .eq("workspace_id", parsed.data.workspaceId),
        ]);

      if (isMissingColumnError(fetchErr)) {
        return {
          status: "error",
          message: "Recycle Bin requires database migration 010 to be applied.",
        };
      }
      if (fetchErr || !existing) {
        return {
          status: "error",
          message: "Transaction not found or access denied.",
        };
      }

      const eligibility = evaluatePermanentDeleteEligibility({
        entityType: "transaction",
        isWorkspaceOwner: true,
        isSoftDeleted: Boolean(existing.deleted_at),
        linkedDocumentsCount: linkedDocsCount ?? 0,
      });

      if (!eligibility.allowed) {
        return {
          status: "error",
          message: eligibility.reason ?? "Cannot permanently delete this transaction.",
        };
      }

      const { error: deleteErr } = await supabase
        .from("transactions")
        .delete()
        .eq("id", parsed.data.id)
        .eq("workspace_id", parsed.data.workspaceId)
        .not("deleted_at", "is", null);

      if (deleteErr) {
        return { status: "error", message: formatDbError(deleteErr) };
      }

      revalidateAllModules();
      return {
        status: "success",
        message: `Permanently deleted "${existing.purpose}".`,
      };
    }

    const [fullDocRes, { count: qrRefCount }] = await Promise.all([
      supabase
        .from("document_metadata")
        .select("id, workspace_id, title, file_name, storage_provider, storage_object_key, r2_object_key, transaction_id, deleted_at")
        .eq("id", parsed.data.id)
        .eq("workspace_id", parsed.data.workspaceId)
        .maybeSingle(),
      supabase
        .from("person_upi_accounts")
        .select("id", { count: "exact", head: true })
        .eq("qr_document_id", parsed.data.id),
    ]);

    let docFetchErr = fullDocRes.error;
    let doc: {
      id: string;
      workspace_id: string;
      title: string;
      file_name: string;
      r2_object_key: string;
      transaction_id: string | null;
      deleted_at: string | null;
      storage_provider?: string | null;
      storage_object_key?: string | null;
    } | null = fullDocRes.data;

    if (isMissingColumnError(docFetchErr)) {
      const legacyDocRes = await supabase
        .from("document_metadata")
        .select("id, workspace_id, title, file_name, r2_object_key, transaction_id, deleted_at")
        .eq("id", parsed.data.id)
        .eq("workspace_id", parsed.data.workspaceId)
        .maybeSingle();
      docFetchErr = legacyDocRes.error;
      doc = legacyDocRes.data;
    }

    if (isMissingColumnError(docFetchErr)) {
      return {
        status: "error",
        message: "Recycle Bin requires database migration 010 to be applied.",
      };
    }
    if (docFetchErr || !doc) {
      return {
        status: "error",
        message: "Document not found or access denied.",
      };
    }

    const docProvider: StorageProviderId =
      doc.storage_provider === "supabase" ? "supabase" : "r2";
    const docObjectKey = doc.storage_object_key ?? doc.r2_object_key;

    const docEligibility = evaluatePermanentDeleteEligibility({
      entityType: "document_metadata",
      isWorkspaceOwner: true,
      isSoftDeleted: Boolean(doc.deleted_at),
      linkedUpiQrCount: qrRefCount ?? 0,
    });

    if (!docEligibility.allowed) {
      return {
        status: "error",
        message: docEligibility.reason ?? "Cannot permanently delete this document.",
      };
    }

    const refCheckRes = await supabase
      .from("document_metadata")
      .select("id", { count: "exact", head: true })
      .or(
        `storage_object_key.eq.${docObjectKey},r2_object_key.eq.${docObjectKey}`,
      )
      .neq("id", parsed.data.id);

    let sameObjectRefCount = refCheckRes.count;
    if (refCheckRes.error && isMissingColumnError(refCheckRes.error)) {
      const legacyRefCheck = await supabase
        .from("document_metadata")
        .select("id", { count: "exact", head: true })
        .eq("r2_object_key", docObjectKey)
        .neq("id", parsed.data.id);
      sameObjectRefCount = legacyRefCheck.count;
    }

    const { error: docDelErr } = await supabase
      .from("document_metadata")
      .delete()
      .eq("id", parsed.data.id)
      .eq("workspace_id", parsed.data.workspaceId)
      .not("deleted_at", "is", null);

    if (docDelErr) {
      return { status: "error", message: formatDbError(docDelErr) };
    }

    let cleanupNotice = "";
    // Purge underlying storage object ONLY after confirmed permanent DB deletion
    // and only when no other document metadata row shares this object key
    if ((sameObjectRefCount ?? 0) === 0) {
      const cleanupRes = await cleanupStorageObjectAfterPermanentDelete(
        supabase,
        {
          workspaceId: doc.workspace_id,
          documentId: doc.id,
          storageProvider: docProvider,
          objectKey: docObjectKey,
          requestedBy: user.id,
        },
      );

      if (!cleanupRes.purgedFromStorage) {
        cleanupNotice = cleanupRes.cleanupQueued
          ? " Storage file purge failed and has been queued for background cleanup."
          : " Storage file purge could not complete immediately and was recorded in audit logs for retry.";
      }
    }

    revalidateAllModules();
    if (doc.transaction_id) {
      revalidatePath(`/money/${doc.transaction_id}`);
    }
    return {
      status: "success",
      message: `Permanently deleted "${doc.title || doc.file_name}".${cleanupNotice}`,
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to permanently delete item.",
    };
  }
}

export async function createRecurringScheduleAction(
  input: unknown,
): Promise<ActionResult<{ id: string }>> {
  const parsed = recurringScheduleCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid recurring schedule details."),
    };
  }

  const parsedStart = parseStrictCalendarYmd(parsed.data.startDate);
  if (!parsedStart) {
    return { status: "error", message: "Enter a valid calendar start date." };
  }
  if (parsed.data.endDate && !parseStrictCalendarYmd(parsed.data.endDate)) {
    return { status: "error", message: "Enter a valid calendar end date." };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { data, error } = await supabase
      .from("recurring_schedules")
      .insert({
        workspace_id: parsed.data.workspaceId,
        person_id: parsed.data.personId ?? null,
        project_id: parsed.data.projectId ?? null,
        direction: parsed.data.direction,
        title: parsed.data.title,
        amount: parsed.data.amount,
        currency: "INR",
        category: parsed.data.category,
        payment_method: parsed.data.paymentMethod,
        notes: parsed.data.notes ?? null,
        frequency: parsed.data.frequency,
        custom_interval: parsed.data.customInterval,
        custom_unit: parsed.data.customUnit,
        execution_mode: parsed.data.executionMode,
        start_date: parsed.data.startDate,
        end_date: parsed.data.endDate ?? null,
        anchor_day: parsedStart.day,
        next_run_date: parsed.data.startDate,
        status: "active",
        created_by: user.id,
      })
      .select("id")
      .single();

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return {
      status: "success",
      message: `Created recurring schedule "${parsed.data.title}".`,
      data: { id: data.id },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to create recurring schedule.",
    };
  }
}

export async function updateRecurringScheduleAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = recurringScheduleUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: formatZodError(parsed.error, "Invalid schedule update."),
    };
  }

  const parsedStart = parseStrictCalendarYmd(parsed.data.startDate);
  if (!parsedStart) {
    return { status: "error", message: "Enter a valid calendar start date." };
  }
  if (parsed.data.endDate && !parseStrictCalendarYmd(parsed.data.endDate)) {
    return { status: "error", message: "Enter a valid calendar end date." };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { data: existing, error: fetchErr } = await supabase
      .from("recurring_schedules")
      .select("id, status, start_date, next_run_date")
      .eq("id", parsed.data.scheduleId)
      .eq("workspace_id", parsed.data.workspaceId)
      .maybeSingle();

    if (fetchErr || !existing) {
      return {
        status: "error",
        message: "Recurring schedule not found or access denied.",
      };
    }

    if (existing.status === "cancelled" || existing.status === "completed") {
      return {
        status: "error",
        message: `Cannot edit a ${existing.status} schedule.`,
      };
    }

    let nextRunDate = existing.next_run_date ?? parsed.data.startDate;
    if (
      existing.start_date !== parsed.data.startDate &&
      nextRunDate < parsed.data.startDate
    ) {
      nextRunDate = parsed.data.startDate;
    }

    const { error } = await supabase
      .from("recurring_schedules")
      .update({
        person_id: parsed.data.personId ?? null,
        project_id: parsed.data.projectId ?? null,
        direction: parsed.data.direction,
        title: parsed.data.title,
        amount: parsed.data.amount,
        category: parsed.data.category,
        payment_method: parsed.data.paymentMethod,
        notes: parsed.data.notes ?? null,
        frequency: parsed.data.frequency,
        custom_interval: parsed.data.customInterval,
        custom_unit: parsed.data.customUnit,
        execution_mode: parsed.data.executionMode,
        start_date: parsed.data.startDate,
        end_date: parsed.data.endDate ?? null,
        anchor_day: parsedStart.day,
        next_run_date: nextRunDate,
      })
      .eq("id", parsed.data.scheduleId)
      .eq("workspace_id", parsed.data.workspaceId);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return { status: "success", message: "Recurring schedule updated." };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update recurring schedule.",
    };
  }
}

export async function setRecurringScheduleStatusAction(input: {
  scheduleId: string;
  workspaceId: string;
  nextStatus: "active" | "paused" | "cancelled";
}): Promise<ActionResult> {
  const parsed = recurringScheduleOperationSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: "Invalid schedule status request." };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { data: existing, error: fetchErr } = await supabase
      .from("recurring_schedules")
      .select("id, status, start_date, end_date, next_run_date")
      .eq("id", parsed.data.scheduleId)
      .eq("workspace_id", parsed.data.workspaceId)
      .maybeSingle();

    if (fetchErr || !existing) {
      return {
        status: "error",
        message: "Recurring schedule not found or access denied.",
      };
    }

    if (existing.status === "cancelled" || existing.status === "completed") {
      return {
        status: "error",
        message: `Schedule is already ${existing.status}.`,
      };
    }

    const updatePayload: { status: string; next_run_date?: string | null } = {
      status: input.nextStatus,
    };

    if (input.nextStatus === "cancelled") {
      updatePayload.next_run_date = null;
    } else if (input.nextStatus === "active") {
      const candidate = existing.next_run_date ?? existing.start_date;
      if (existing.end_date && candidate > existing.end_date) {
        return {
          status: "error",
          message: "Cannot resume because the end date has already passed.",
        };
      }
      updatePayload.next_run_date = candidate;
    }

    const { error } = await supabase
      .from("recurring_schedules")
      .update(updatePayload)
      .eq("id", parsed.data.scheduleId)
      .eq("workspace_id", parsed.data.workspaceId);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    const msg =
      input.nextStatus === "paused"
        ? "Recurring schedule paused."
        : input.nextStatus === "cancelled"
          ? "Recurring schedule cancelled."
          : "Recurring schedule resumed.";
    return { status: "success", message: msg };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update schedule status.",
    };
  }
}

export async function triggerRecurringOccurrenceAction(input: {
  scheduleId: string;
  workspaceId: string;
  operation: "generate" | "skip";
}): Promise<ActionResult<{ transactionId?: string | null; status: string }>> {
  const parsed = recurringScheduleOperationSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: "Invalid occurrence request." };
  }
  if (input.operation !== "generate" && input.operation !== "skip") {
    return { status: "error", message: "Unsupported operation." };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { data, error } = await supabase.rpc(
      "trigger_recurring_schedule_occurrence",
      {
        p_schedule_id: parsed.data.scheduleId,
        p_operation: input.operation,
      },
    );

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    const result = (data ?? {}) as {
      status?: string;
      message?: string;
      transaction_id?: string | null;
      occurrence_date?: string;
    };

    if (result.status !== "ok") {
      return {
        status: "error",
        message: result.message ?? "Could not process recurring occurrence.",
      };
    }

    revalidateAllModules();
    return {
      status: "success",
      message:
        input.operation === "generate"
          ? `Generated transaction for ${result.occurrence_date ?? "due date"}.`
          : `Skipped occurrence for ${result.occurrence_date ?? "schedule date"}.`,
      data: {
        status: result.status,
        transactionId: result.transaction_id ?? null,
      },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to process occurrence.",
    };
  }
}

export async function processDueAutoRecurringAction(
  workspaceIds: string[],
): Promise<ActionResult<{ generated: number; skipped: number }>> {
  if (!Array.isArray(workspaceIds) || workspaceIds.length === 0) {
    return { status: "success", data: { generated: 0, skipped: 0 } };
  }

  try {
    const { supabase } = await requireAuthedActiveUser();

    const { data, error } = await supabase.rpc(
      "process_my_due_auto_recurring_schedules",
      { p_workspace_ids: workspaceIds },
    );

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    const res = (data ?? {}) as { generated?: number; skipped?: number };
    const generated = Number(res.generated ?? 0);
    const skipped = Number(res.skipped ?? 0);

    if (generated > 0) {
      revalidateAllModules();
    }

    return {
      status: "success",
      message:
        generated > 0
          ? `Generated ${generated} due recurring transaction${generated === 1 ? "" : "s"}.`
          : "No auto-run recurring schedules are currently due.",
      data: { generated, skipped },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error
          ? err.message
          : "Unable to process due recurring schedules.",
    };
  }
}

async function verifyReminderLinkedEntityInWorkspace(
  supabase: Awaited<ReturnType<typeof createSupabaseActionClient>>,
  workspaceId: string,
  entityType: ReminderLinkableEntityType | null,
  entityId: string | null,
): Promise<string | null> {
  if (!entityType || !entityId) return null;
  const tableMap: Record<ReminderLinkableEntityType, string> = {
    transaction: "transactions",
    payment_obligation: "payment_obligations",
    recurring_schedule: "recurring_schedules",
    person: "people",
    lead: "leads",
    project: "projects",
    task: "tasks",
  };
  const tableName = tableMap[entityType];
  let query = supabase
    .from(tableName)
    .select("id, workspace_id")
    .eq("id", entityId)
    .eq("workspace_id", workspaceId);
  if (entityType === "transaction") {
    query = query.is("deleted_at", null);
  }
  const { data, error } = await query.maybeSingle();
  if (error || !data) {
    return "Selected linked record was not found inside the chosen workspace.";
  }
  return null;
}

export async function createReminderAction(
  input: unknown,
): Promise<ActionResult<{ id: string }>> {
  const parsed = reminderCreateSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const dueAtIso = computeReminderDueAtIso(
    parsed.data.dueDate,
    parsed.data.dueTime,
  );
  if (!dueAtIso) {
    return { status: "error", message: "Invalid reminder date or time." };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const linkErr = await verifyReminderLinkedEntityInWorkspace(
      supabase,
      parsed.data.workspaceId,
      parsed.data.entityType,
      parsed.data.entityId,
    );
    if (linkErr) {
      return { status: "error", message: linkErr };
    }

    const { data, error } = await supabase
      .from("reminders")
      .insert({
        workspace_id: parsed.data.workspaceId,
        user_id: user.id,
        title: parsed.data.title,
        description: parsed.data.description,
        due_date: parsed.data.dueDate,
        due_time: parsed.data.dueTime,
        due_at: dueAtIso,
        priority: parsed.data.priority,
        status: "pending",
        entity_type: parsed.data.entityType,
        entity_id: parsed.data.entityId,
      })
      .select("id")
      .single();

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    await supabase.rpc("sync_my_notifications", {
      p_workspace_ids: [parsed.data.workspaceId],
    });

    revalidateAllModules();
    return {
      status: "success",
      message: "Reminder created.",
      data: { id: data.id },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to create reminder.",
    };
  }
}

export async function updateReminderAction(
  input: unknown,
): Promise<ActionResult<{ id: string }>> {
  const parsed = reminderUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const dueAtIso = computeReminderDueAtIso(
    parsed.data.dueDate,
    parsed.data.dueTime,
  );
  if (!dueAtIso) {
    return { status: "error", message: "Invalid reminder date or time." };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const linkErr = await verifyReminderLinkedEntityInWorkspace(
      supabase,
      parsed.data.workspaceId,
      parsed.data.entityType,
      parsed.data.entityId,
    );
    if (linkErr) {
      return { status: "error", message: linkErr };
    }

    const { data, error } = await supabase
      .from("reminders")
      .update({
        title: parsed.data.title,
        description: parsed.data.description,
        due_date: parsed.data.dueDate,
        due_time: parsed.data.dueTime,
        due_at: dueAtIso,
        priority: parsed.data.priority,
        entity_type: parsed.data.entityType,
        entity_id: parsed.data.entityId,
      })
      .eq("id", parsed.data.reminderId)
      .eq("workspace_id", parsed.data.workspaceId)
      .eq("user_id", user.id)
      .select("id")
      .maybeSingle();

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }
    if (!data) {
      return {
        status: "error",
        message: "Reminder not found or unauthorized.",
      };
    }

    await supabase.rpc("sync_my_notifications", {
      p_workspace_ids: [parsed.data.workspaceId],
    });

    revalidateAllModules();
    return {
      status: "success",
      message: "Reminder updated.",
      data: { id: data.id },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update reminder.",
    };
  }
}

export async function setReminderStatusAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = reminderStatusUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const nowIso = new Date().toISOString();
    const { data, error } = await supabase
      .from("reminders")
      .update({
        status: parsed.data.status,
        completed_at: parsed.data.status === "completed" ? nowIso : null,
        dismissed_at: parsed.data.status === "dismissed" ? nowIso : null,
      })
      .eq("id", parsed.data.reminderId)
      .eq("workspace_id", parsed.data.workspaceId)
      .eq("user_id", user.id)
      .select("id")
      .maybeSingle();

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }
    if (!data) {
      return {
        status: "error",
        message: "Reminder not found or unauthorized.",
      };
    }

    if (parsed.data.status !== "pending") {
      // Auto-mark matching reminder notification read so unread indicator drops cleanly
      await supabase
        .from("notifications")
        .update({ is_read: true, read_at: nowIso })
        .eq("user_id", user.id)
        .eq("workspace_id", parsed.data.workspaceId)
        .eq("entity_type", "reminder")
        .eq("entity_id", parsed.data.reminderId)
        .is("deleted_at", null)
        .eq("is_read", false);
    }

    revalidateAllModules();
    return {
      status: "success",
      message:
        parsed.data.status === "completed"
          ? "Reminder marked as completed."
          : parsed.data.status === "dismissed"
            ? "Reminder dismissed."
            : "Reminder reopened.",
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error
          ? err.message
          : "Unable to update reminder status.",
    };
  }
}

export async function markNotificationReadAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = notificationReadSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase, user } = await requireAuthedActiveUser();

    const { data, error } = await supabase
      .from("notifications")
      .update({
        is_read: parsed.data.isRead,
        read_at: parsed.data.isRead ? new Date().toISOString() : null,
      })
      .eq("id", parsed.data.notificationId)
      .eq("user_id", user.id)
      .is("deleted_at", null)
      .select("id")
      .maybeSingle();

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }
    if (!data) {
      return {
        status: "error",
        message: "Notification not found or unauthorized.",
      };
    }

    revalidatePath("/");
    revalidatePath("/notifications");
    return { status: "success" };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update notification.",
    };
  }
}

export async function markAllNotificationsReadAction(
  input: unknown,
): Promise<ActionResult<{ updatedCount?: number }>> {
  const parsed = notificationBulkReadSchema.safeParse(input ?? {});
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase, user } = await requireAuthedActiveUser();

    let query = supabase
      .from("notifications")
      .update({
        is_read: true,
        read_at: new Date().toISOString(),
      })
      .eq("user_id", user.id)
      .is("deleted_at", null)
      .eq("is_read", false);

    if (parsed.data.workspaceIds && parsed.data.workspaceIds.length > 0) {
      query = query.in("workspace_id", parsed.data.workspaceIds);
    }

    const { error } = await query;
    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidatePath("/");
    revalidatePath("/notifications");
    return { status: "success", message: "All notifications marked as read." };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error
          ? err.message
          : "Unable to mark notifications as read.",
    };
  }
}

export async function deleteNotificationAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = notificationDeleteSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase, user } = await requireAuthedActiveUser();

    const nowIso = new Date().toISOString();
    // Soft-delete preserves (user_id, dedupe_key) uniqueness so automatic sync never resurrects deleted alerts
    const { data, error } = await supabase
      .from("notifications")
      .update({
        deleted_at: nowIso,
        is_read: true,
        read_at: nowIso,
      })
      .eq("id", parsed.data.notificationId)
      .eq("user_id", user.id)
      .is("deleted_at", null)
      .select("id")
      .maybeSingle();

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }
    if (!data) {
      return {
        status: "error",
        message: "Notification not found or unauthorized.",
      };
    }

    revalidatePath("/");
    revalidatePath("/notifications");
    return { status: "success", message: "Notification removed." };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to delete notification.",
    };
  }
}

export async function syncMyNotificationsAction(
  workspaceIds?: string[],
): Promise<ActionResult<{ inserted: number }>> {
  try {
    const { supabase } = await requireAuthedActiveUser();

    const cleanIds =
      Array.isArray(workspaceIds) && workspaceIds.length > 0
        ? workspaceIds.filter((id) => z.string().uuid().safeParse(id).success)
        : null;

    const { data, error } = await supabase.rpc("sync_my_notifications", {
      p_workspace_ids: cleanIds,
    });
    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    const inserted = Number((data as { inserted?: number } | null)?.inserted ?? 0);
    revalidatePath("/");
    revalidatePath("/notifications");
    return {
      status: "success",
      message:
        inserted > 0
          ? `Generated ${inserted} new notification${inserted === 1 ? "" : "s"}.`
          : "Notifications are up to date.",
      data: { inserted },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to sync notifications.",
    };
  }
}

export async function createBudgetAction(
  input: unknown,
): Promise<
  ActionResult<{
    id: string;
    pendingApproval?: boolean;
    approvalRequestId?: string;
    requestNumber?: string;
  }>
> {
  const parsed = budgetCreateSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const bounds = computeBudgetPeriodBounds(
    parsed.data.periodType,
    parsed.data.startDate,
    parsed.data.endDate,
  );
  if (!bounds.ok) {
    return {
      status: "error",
      message: bounds.errorMessage ?? "Invalid budget period dates.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    if (parsed.data.scopeType === "project" && parsed.data.projectId) {
      const { data: pr } = await supabase
        .from("projects")
        .select("id")
        .eq("id", parsed.data.projectId)
        .eq("workspace_id", parsed.data.workspaceId)
        .maybeSingle();
      if (!pr) {
        return {
          status: "error",
          message: "Selected project does not belong to the chosen workspace.",
        };
      }
    }

    const policyCheck = await checkWorkspaceApprovalPolicyRequirement(
      supabase,
      {
        workspaceId: parsed.data.workspaceId,
        operationType: "budget_create",
        amount: parsed.data.amount,
        category:
          parsed.data.scopeType === "category" ? parsed.data.category : null,
      },
    );

    if (policyCheck.requiresApproval) {
      const { data: rpcRes, error: rpcError } = await supabase.rpc(
        "submit_approval_request",
        {
          p_workspace_id: parsed.data.workspaceId,
          p_operation_type: "budget_create",
          p_amount: parsed.data.amount,
          p_summary: `Create budget: ${parsed.data.name}`,
          p_payload: {
            workspaceId: parsed.data.workspaceId,
            name: parsed.data.name,
            budgetKind: parsed.data.budgetKind,
            scopeType: parsed.data.scopeType,
            amount: parsed.data.amount,
            category:
              parsed.data.scopeType === "category" ? parsed.data.category : null,
            projectId:
              parsed.data.scopeType === "project" ? parsed.data.projectId : null,
            periodType: parsed.data.periodType,
            isRecurring:
              parsed.data.periodType === "custom" ? false : parsed.data.isRecurring,
            startDate: bounds.startDate,
            endDate: bounds.endDate,
            alertThresholds: parsed.data.alertThresholds,
            notes: parsed.data.notes,
          },
          p_as_draft: false,
        },
      );

      if (rpcError || !rpcRes) {
        return { status: "error", message: formatDbError(rpcError) };
      }

      const out = rpcRes as { id?: string; request_number?: string };
      revalidateAllModules();
      return {
        status: "success",
        message: `Submitted budget creation (${out.request_number ?? "request"}) for maker-checker approval.`,
        data: {
          id: "",
          pendingApproval: true,
          approvalRequestId: out.id,
          requestNumber: out.request_number,
        },
      };
    }

    const { data, error } = await supabase
      .from("budgets")
      .insert({
        workspace_id: parsed.data.workspaceId,
        name: parsed.data.name,
        budget_kind: parsed.data.budgetKind,
        scope_type: parsed.data.scopeType,
        amount: parsed.data.amount,
        currency: "INR",
        category:
          parsed.data.scopeType === "category" ? parsed.data.category : null,
        project_id:
          parsed.data.scopeType === "project" ? parsed.data.projectId : null,
        period_type: parsed.data.periodType,
        is_recurring:
          parsed.data.periodType === "custom" ? false : parsed.data.isRecurring,
        start_date: bounds.startDate,
        end_date: bounds.endDate,
        alert_thresholds: parsed.data.alertThresholds,
        status: "active",
        notes: parsed.data.notes,
        created_by: user.id,
      })
      .select("id")
      .single();

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    await supabase.rpc("sync_my_notifications", {
      p_workspace_ids: [parsed.data.workspaceId],
    });

    revalidateAllModules();
    return {
      status: "success",
      message: "Budget created.",
      data: { id: data.id },
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to create budget.",
    };
  }
}

export async function updateBudgetAction(
  input: unknown,
): Promise<
  ActionResult<{
    id: string;
    pendingApproval?: boolean;
    approvalRequestId?: string;
    requestNumber?: string;
  }>
> {
  const parsed = budgetUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const bounds = computeBudgetPeriodBounds(
    parsed.data.periodType,
    parsed.data.startDate,
    parsed.data.endDate,
  );
  if (!bounds.ok) {
    return {
      status: "error",
      message: bounds.errorMessage ?? "Invalid budget period dates.",
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    if (parsed.data.scopeType === "project" && parsed.data.projectId) {
      const { data: pr } = await supabase
        .from("projects")
        .select("id")
        .eq("id", parsed.data.projectId)
        .eq("workspace_id", parsed.data.workspaceId)
        .maybeSingle();
      if (!pr) {
        return {
          status: "error",
          message: "Selected project does not belong to the chosen workspace.",
        };
      }
    }

    const { data: existingBudget } = await supabase
      .from("budgets")
      .select(
        "id, name, amount, scope_type, category, project_id, period_type, start_date, end_date",
      )
      .eq("id", parsed.data.budgetId)
      .eq("workspace_id", parsed.data.workspaceId)
      .maybeSingle();

    if (!existingBudget) {
      return { status: "error", message: "Budget not found or unauthorized." };
    }

    const nextCategory =
      parsed.data.scopeType === "category" ? parsed.data.category : null;
    const nextProjectId =
      parsed.data.scopeType === "project" ? parsed.data.projectId : null;
    const isMaterialChange =
      toPaise(parsed.data.amount) !== toPaise(existingBudget.amount) ||
      parsed.data.scopeType !== existingBudget.scope_type ||
      nextCategory !== existingBudget.category ||
      nextProjectId !== existingBudget.project_id ||
      parsed.data.periodType !== existingBudget.period_type ||
      bounds.startDate !== existingBudget.start_date ||
      bounds.endDate !== existingBudget.end_date;

    if (isMaterialChange) {
      const policyCheck = await checkWorkspaceApprovalPolicyRequirement(
        supabase,
        {
          workspaceId: parsed.data.workspaceId,
          operationType: "budget_update",
          amount: Math.max(
            parsed.data.amount,
            Number(existingBudget.amount ?? 0),
          ),
          category: nextCategory ?? existingBudget.category,
        },
      );

      if (policyCheck.requiresApproval) {
        const { data: rpcRes, error: rpcError } = await supabase.rpc(
          "submit_approval_request",
          {
            p_workspace_id: parsed.data.workspaceId,
            p_operation_type: "budget_update",
            p_amount: parsed.data.amount,
            p_summary: `Update budget: ${parsed.data.name}`,
            p_payload: {
              workspaceId: parsed.data.workspaceId,
              budgetId: parsed.data.budgetId,
              name: parsed.data.name,
              scopeType: parsed.data.scopeType,
              amount: parsed.data.amount,
              previousAmount: Number(existingBudget.amount ?? 0),
              category: nextCategory,
              projectId: nextProjectId,
              periodType: parsed.data.periodType,
              isRecurring:
                parsed.data.periodType === "custom" ? false : parsed.data.isRecurring,
              startDate: bounds.startDate,
              endDate: bounds.endDate,
              alertThresholds: parsed.data.alertThresholds,
              notes: parsed.data.notes,
            },
            p_as_draft: false,
          },
        );

        if (rpcError || !rpcRes) {
          return { status: "error", message: formatDbError(rpcError) };
        }

        const out = rpcRes as { id?: string; request_number?: string };
        revalidateAllModules();
        revalidatePath(`/budgets/${parsed.data.budgetId}`);
        return {
          status: "success",
          message: `Submitted budget amendment (${out.request_number ?? "request"}) for maker-checker approval.`,
          data: {
            id: parsed.data.budgetId,
            pendingApproval: true,
            approvalRequestId: out.id,
            requestNumber: out.request_number,
          },
        };
      }
    }

    const { data, error } = await supabase
      .from("budgets")
      .update({
        name: parsed.data.name,
        scope_type: parsed.data.scopeType,
        amount: parsed.data.amount,
        category:
          parsed.data.scopeType === "category" ? parsed.data.category : null,
        project_id:
          parsed.data.scopeType === "project" ? parsed.data.projectId : null,
        period_type: parsed.data.periodType,
        is_recurring:
          parsed.data.periodType === "custom" ? false : parsed.data.isRecurring,
        start_date: bounds.startDate,
        end_date: bounds.endDate,
        alert_thresholds: parsed.data.alertThresholds,
        notes: parsed.data.notes,
      })
      .eq("id", parsed.data.budgetId)
      .eq("workspace_id", parsed.data.workspaceId)
      .select("id")
      .maybeSingle();

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }
    if (!data) {
      return { status: "error", message: "Budget not found or unauthorized." };
    }

    await supabase.rpc("sync_my_notifications", {
      p_workspace_ids: [parsed.data.workspaceId],
    });

    revalidateAllModules();
    revalidatePath(`/budgets/${parsed.data.budgetId}`);
    return {
      status: "success",
      message: "Budget updated.",
      data: { id: data.id },
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to update budget.",
    };
  }
}

export async function setBudgetStatusAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = budgetStatusUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { data, error } = await supabase
      .from("budgets")
      .update({ status: parsed.data.status })
      .eq("id", parsed.data.budgetId)
      .eq("workspace_id", parsed.data.workspaceId)
      .select("id")
      .maybeSingle();

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }
    if (!data) {
      return { status: "error", message: "Budget not found or unauthorized." };
    }

    revalidateAllModules();
    revalidatePath(`/budgets/${parsed.data.budgetId}`);
    return {
      status: "success",
      message: `Budget marked as ${parsed.data.status}.`,
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update budget status.",
    };
  }
}

export async function duplicateBudgetForNextPeriodAction(input: {
  budgetId: string;
  workspaceId: string;
}): Promise<
  ActionResult<{
    id: string;
    pendingApproval?: boolean;
    approvalRequestId?: string;
    requestNumber?: string;
  }>
> {
  const schema = z.object({
    budgetId: z.string().uuid("Invalid budget ID."),
    workspaceId: z.string().uuid("Invalid workspace ID."),
  });
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { data: src, error: fetchErr } = await supabase
      .from("budgets")
      .select(
        "id, workspace_id, name, budget_kind, scope_type, amount, category, project_id, period_type, is_recurring, start_date, end_date, alert_thresholds, notes",
      )
      .eq("id", parsed.data.budgetId)
      .eq("workspace_id", parsed.data.workspaceId)
      .maybeSingle();

    if (fetchErr || !src) {
      return { status: "error", message: "Source budget not found." };
    }

    const periodType = src.period_type as BudgetPeriodType;
    let nextStart = src.start_date;
    let nextEnd = src.end_date;

    if (periodType !== "custom") {
      const next = computeNextRecurringBudgetPeriod(periodType, src.start_date);
      if (next) {
        nextStart = next.startDate;
        nextEnd = next.endDate;
      }
    }

    const copyName = `${src.name} (Copy)`;
    const policyCheck = await checkWorkspaceApprovalPolicyRequirement(
      supabase,
      {
        workspaceId: src.workspace_id,
        operationType: "budget_create",
        amount: Number(src.amount),
        category: src.scope_type === "category" ? src.category : null,
      },
    );

    if (policyCheck.requiresApproval) {
      const { data: rpcRes, error: rpcError } = await supabase.rpc(
        "submit_approval_request",
        {
          p_workspace_id: src.workspace_id,
          p_operation_type: "budget_create",
          p_amount: Number(src.amount),
          p_summary: `Create budget: ${copyName}`,
          p_payload: {
            workspaceId: src.workspace_id,
            name: copyName,
            budgetKind: src.budget_kind,
            scopeType: src.scope_type,
            amount: Number(src.amount),
            category: src.category,
            projectId: src.project_id,
            periodType,
            isRecurring: periodType === "custom" ? false : src.is_recurring,
            startDate: nextStart,
            endDate: nextEnd,
            alertThresholds: src.alert_thresholds,
            notes: src.notes,
          },
          p_as_draft: false,
        },
      );

      if (rpcError || !rpcRes) {
        return { status: "error", message: formatDbError(rpcError) };
      }

      const out = rpcRes as { id?: string; request_number?: string };
      revalidateAllModules();
      return {
        status: "success",
        message: `Submitted budget copy (${out.request_number ?? "request"}) for maker-checker approval.`,
        data: {
          id: "",
          pendingApproval: true,
          approvalRequestId: out.id,
          requestNumber: out.request_number,
        },
      };
    }

    const { data: created, error: insertErr } = await supabase
      .from("budgets")
      .insert({
        workspace_id: src.workspace_id,
        name: copyName,
        budget_kind: src.budget_kind,
        scope_type: src.scope_type,
        amount: src.amount,
        currency: "INR",
        category: src.category,
        project_id: src.project_id,
        period_type: periodType,
        is_recurring: periodType === "custom" ? false : src.is_recurring,
        start_date: nextStart,
        end_date: nextEnd,
        alert_thresholds: src.alert_thresholds,
        status: "active",
        notes: src.notes,
        created_by: user.id,
      })
      .select("id")
      .single();

    if (insertErr || !created) {
      return { status: "error", message: formatDbError(insertErr) };
    }

    revalidateAllModules();
    return {
      status: "success",
      message: `Duplicated budget for ${nextStart} to ${nextEnd}.`,
      data: { id: created.id },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to duplicate budget.",
    };
  }
}

export async function advanceRecurringBudgetsAction(
  workspaceIds: string[],
): Promise<ActionResult<{ advanced: number }>> {
  if (!Array.isArray(workspaceIds) || workspaceIds.length === 0) {
    return { status: "success", data: { advanced: 0 } };
  }
  try {
    const supabase = await createSupabaseActionClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return { status: "error", message: "Authentication required." };
    }

    const supportCheck = await checkWritableSupportContext(supabase, user.id);
    if (!supportCheck.allowed) {
      return { status: "error", message: supportCheck.reason };
    }

    const { data, error } = await supabase.rpc(
      "advance_my_recurring_budgets",
      { p_workspace_ids: workspaceIds },
    );
    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    const advanced = Number((data as { advanced?: number } | null)?.advanced ?? 0);
    if (advanced > 0) {
      revalidateAllModules();
    }
    return {
      status: "success",
      message:
        advanced > 0
          ? `Advanced ${advanced} recurring budget period${advanced === 1 ? "" : "s"}.`
          : "All recurring budgets are already in the current period.",
      data: { advanced },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to advance budgets.",
    };
  }
}

export async function upsertApprovalPolicyAction(
  input: unknown,
): Promise<ActionResult<{ id: string; policyVersion: number }>> {
  const parsed = approvalPolicyUpsertSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const [{ data: memberRow }, { data: wsRow }] = await Promise.all([
      supabase
        .from("workspace_members")
        .select("role, status")
        .eq("workspace_id", parsed.data.workspaceId)
        .eq("user_id", user.id)
        .eq("status", "active")
        .maybeSingle(),
      supabase
        .from("workspaces")
        .select("owner_user_id")
        .eq("id", parsed.data.workspaceId)
        .maybeSingle(),
    ]);

    const effectiveRole =
      memberRow?.role ??
      (wsRow?.owner_user_id === user.id ? "owner" : null);

    if (effectiveRole !== "owner" && effectiveRole !== "admin") {
      return {
        status: "error",
        message: "Only workspace owners or admins can configure approval policies.",
      };
    }

    const { data: existing } = await supabase
      .from("approval_policies")
      .select("id, policy_version")
      .eq("workspace_id", parsed.data.workspaceId)
      .eq("operation_type", parsed.data.operationType)
      .maybeSingle();

    const cleanCats = Array.from(
      new Set(parsed.data.categoryRules.map((c) => c.trim()).filter(Boolean)),
    );
    const cleanTiers = [...parsed.data.amountTiers].sort(
      (a, b) => a.minAmount - b.minAmount,
    );
    const nextVersion = existing ? Number(existing.policy_version ?? 1) + 1 : 1;

    const { data, error } = await supabase
      .from("approval_policies")
      .upsert(
        {
          workspace_id: parsed.data.workspaceId,
          operation_type: parsed.data.operationType,
          is_enabled: parsed.data.isEnabled,
          require_all_operations: parsed.data.requireAllOperations,
          min_amount: parsed.data.minAmount,
          category_rules: cleanCats,
          amount_tiers: cleanTiers,
          eligible_roles: parsed.data.eligibleRoles,
          required_approvals: parsed.data.requiredApprovals,
          policy_version: nextVersion,
          updated_by: user.id,
        },
        { onConflict: "workspace_id,operation_type" },
      )
      .select("id, policy_version")
      .single();

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return {
      status: "success",
      message: `${parsed.data.operationType === "money_out" ? "Money Out" : "Budget Change"} approval policy updated (v${data.policy_version}).`,
      data: { id: data.id, policyVersion: Number(data.policy_version) },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update approval policy.",
    };
  }
}

export async function decideApprovalRequestAction(
  input: unknown,
): Promise<
  ActionResult<{
    status: string;
    requestId: string;
    executedEntityType?: "transaction" | "budget" | null;
    executedEntityId?: string | null;
    approvalsCount?: number;
    requiredApprovals?: number;
  }>
> {
  const parsed = approvalDecisionSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const supabase = await createSupabaseActionClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return { status: "error", message: "Authentication required." };
    }

    const supportCheck = await checkWritableSupportContext(supabase, user.id);
    if (!supportCheck.allowed) {
      return { status: "error", message: supportCheck.reason };
    }

    const { data, error } = await supabase.rpc("process_approval_decision", {
      p_request_id: parsed.data.requestId,
      p_decision: parsed.data.decision,
      p_comment: parsed.data.comment ?? null,
    });

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    const res = data as {
      status?: string;
      request_id?: string;
      executed_entity_type?: "transaction" | "budget" | null;
      executed_entity_id?: string | null;
      approvals_count?: number;
      required_approvals?: number;
    };

    revalidateAllModules();
    revalidatePath(`/approvals/${parsed.data.requestId}`);
    if (res.executed_entity_type === "transaction" && res.executed_entity_id) {
      revalidatePath(`/money/${res.executed_entity_id}`);
    }
    if (res.executed_entity_type === "budget" && res.executed_entity_id) {
      revalidatePath(`/budgets/${res.executed_entity_id}`);
    }

    const msg =
      res.status === "approved"
        ? "Approved and executed in workspace ledger."
        : res.status === "pending"
          ? `Approval recorded (${res.approvals_count ?? 1}/${res.required_approvals ?? 2}). Awaiting additional approver.`
          : res.status === "rejected"
            ? "Request rejected."
            : "Request cancelled.";

    return {
      status: "success",
      message: msg,
      data: {
        status: res.status ?? parsed.data.decision,
        requestId: res.request_id ?? parsed.data.requestId,
        executedEntityType: res.executed_entity_type ?? null,
        executedEntityId: res.executed_entity_id ?? null,
        approvalsCount: res.approvals_count,
        requiredApprovals: res.required_approvals,
      },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to process approval decision.",
    };
  }
}

export async function saveMoneyOutApprovalDraftAction(
  input: unknown,
): Promise<ActionResult<{ id: string; requestNumber: string }>> {
  const parsed = transactionCreateSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }
  if (parsed.data.direction !== "out") {
    return {
      status: "error",
      message: "Approval drafts are currently supported for Money Out payments.",
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { data, error } = await supabase.rpc("submit_approval_request", {
      p_workspace_id: parsed.data.workspaceId,
      p_operation_type: "money_out",
      p_amount: parsed.data.amount,
      p_summary: parsed.data.purpose,
      p_payload: {
        workspaceId: parsed.data.workspaceId,
        personId: parsed.data.personId ?? null,
        projectId: parsed.data.projectId ?? null,
        obligationId: parsed.data.obligationId ?? null,
        direction: "out",
        amount: parsed.data.amount,
        transactionDate: normalizeTransactionDateForStorage(parsed.data.transactionDate),
        purpose: parsed.data.purpose,
        category: parsed.data.category,
        paymentMethod: parsed.data.paymentMethod,
        referenceNumber: parsed.data.referenceNumber ?? null,
        status: parsed.data.status,
        notes: parsed.data.notes ?? null,
      },
      p_as_draft: true,
    });

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    const out = data as { id: string; request_number: string };
    revalidateAllModules();
    return {
      status: "success",
      message: `Saved draft request ${out.request_number}.`,
      data: { id: out.id, requestNumber: out.request_number },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to save approval draft.",
    };
  }
}

const draftUpdateSchema = z.object({
  requestId: z.string().uuid("Invalid draft request ID."),
  summary: z.string().trim().min(2, "Summary is too short.").max(240),
  amount: z.coerce.number().positive("Amount must be greater than zero."),
  payload: z.record(z.string(), z.unknown()),
  submitNow: z.boolean().default(true),
});

export async function updateAndSubmitDraftApprovalAction(
  input: unknown,
): Promise<ActionResult<{ id: string; requestNumber: string; status: string }>> {
  const parsed = draftUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const supabase = await createSupabaseActionClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return { status: "error", message: "Authentication required." };
    }

    const supportCheck = await checkWritableSupportContext(supabase, user.id);
    if (!supportCheck.allowed) {
      return { status: "error", message: supportCheck.reason };
    }

    const { data, error } = await supabase.rpc(
      "update_and_submit_draft_approval",
      {
        p_request_id: parsed.data.requestId,
        p_amount: parsed.data.amount,
        p_summary: parsed.data.summary,
        p_payload: parsed.data.payload,
        p_submit_now: parsed.data.submitNow,
      },
    );

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    const out = data as {
      id: string;
      request_number: string;
      status: string;
    };
    revalidateAllModules();
    revalidatePath(`/approvals/${parsed.data.requestId}`);
    return {
      status: "success",
      message: parsed.data.submitNow
        ? `Submitted draft ${out.request_number} for approval.`
        : `Updated draft ${out.request_number}.`,
      data: {
        id: out.id,
        requestNumber: out.request_number,
        status: out.status,
      },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to update draft request.",
    };
  }
}

export async function createPropertyAction(
  input: unknown,
): Promise<ActionResult<{ id: string; workspaceId: string; name: string }>> {
  const parsed = propertyCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid property details.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    if (parsed.data.projectId) {
      const projectCheck = await assertProjectBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.projectId,
      );
      if (!projectCheck.ok) {
        return { status: "error", message: projectCheck.message };
      }
    }

    const { data, error } = await supabase
      .from("properties")
      .insert({
        workspace_id: parsed.data.workspaceId,
        project_id: parsed.data.projectId,
        name: parsed.data.name,
        property_type: parsed.data.propertyType,
        status: parsed.data.status,
        location: parsed.data.location,
        address: parsed.data.address,
        area_value: parsed.data.areaValue,
        area_unit: parsed.data.areaUnit,
        ownership_status: parsed.data.ownershipStatus,
        acquisition_date: parsed.data.acquisitionDate,
        possession_date: parsed.data.possessionDate,
        notes: parsed.data.notes,
        created_by: user.id,
      })
      .select("id, workspace_id, name")
      .single();

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    revalidatePath("/properties");
    revalidatePath("/documents");
    return {
      status: "success",
      message: "Property created.",
      data: { id: data.id, workspaceId: data.workspace_id, name: data.name },
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to create property.",
    };
  }
}

export async function updatePropertyAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = propertyUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid property update.",
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    if (parsed.data.projectId) {
      const projectCheck = await assertProjectBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.projectId,
      );
      if (!projectCheck.ok) {
        return { status: "error", message: projectCheck.message };
      }
    }

    const { error } = await supabase
      .from("properties")
      .update({
        project_id: parsed.data.projectId,
        name: parsed.data.name,
        property_type: parsed.data.propertyType,
        status: parsed.data.status,
        location: parsed.data.location,
        address: parsed.data.address,
        area_value: parsed.data.areaValue,
        area_unit: parsed.data.areaUnit,
        ownership_status: parsed.data.ownershipStatus,
        acquisition_date: parsed.data.acquisitionDate,
        possession_date: parsed.data.possessionDate,
        notes: parsed.data.notes,
      })
      .eq("id", parsed.data.propertyId)
      .eq("workspace_id", parsed.data.workspaceId)
      .is("deleted_at", null);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    revalidatePath("/properties");
    revalidatePath(`/properties/${parsed.data.propertyId}`);
    return { status: "success", message: "Property updated." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to update property.",
    };
  }
}

export async function upsertPropertyBudgetAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = propertyBudgetUpsertSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid budget entry.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const propertyCheck = await assertPropertyBelongsToWorkspace(
      supabase,
      parsed.data.workspaceId,
      parsed.data.propertyId,
    );
    if (!propertyCheck.ok) {
      return { status: "error", message: propertyCheck.message };
    }

    const { error } = await supabase.from("property_budgets").upsert(
      {
        workspace_id: parsed.data.workspaceId,
        property_id: parsed.data.propertyId,
        category: parsed.data.category,
        budget_amount: parsed.data.budgetAmount,
        notes: parsed.data.notes,
        created_by: user.id,
      },
      { onConflict: "property_id,category" },
    );

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidatePath(`/properties/${parsed.data.propertyId}`);
    return { status: "success", message: "Property budget saved." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to save property budget.",
    };
  }
}

export async function createProjectFolderAction(
  input: unknown,
): Promise<ActionResult<{ id: string; name: string }>> {
  const parsed = projectFolderCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid folder name.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const projectCheck = await assertProjectBelongsToWorkspace(
      supabase,
      parsed.data.workspaceId,
      parsed.data.projectId,
    );
    if (!projectCheck.ok) {
      return { status: "error", message: projectCheck.message };
    }

    const { data, error } = await supabase
      .from("project_folders")
      .insert({
        workspace_id: parsed.data.workspaceId,
        project_id: parsed.data.projectId,
        name: parsed.data.name,
        created_by: user.id,
      })
      .select("id, name")
      .single();

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidatePath("/documents");
    revalidatePath("/projects");
    return {
      status: "success",
      message: "Project folder created.",
      data: { id: data.id, name: data.name },
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to create folder.",
    };
  }
}

export async function createDocumentAssociationAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = documentAssociationCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid document link.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { data: docRow } = await supabase
      .from("document_metadata")
      .select("id")
      .eq("id", parsed.data.documentId)
      .eq("workspace_id", parsed.data.workspaceId)
      .is("deleted_at", null)
      .maybeSingle();

    if (!docRow) {
      return { status: "error", message: "Document not found in this workspace." };
    }

    if (parsed.data.propertyId) {
      const check = await assertPropertyBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.propertyId,
      );
      if (!check.ok) return { status: "error", message: check.message };
    }
    if (parsed.data.projectId) {
      const check = await assertProjectBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.projectId,
      );
      if (!check.ok) return { status: "error", message: check.message };
    }

    const { error } = await supabase.from("document_associations").insert({
      workspace_id: parsed.data.workspaceId,
      document_id: parsed.data.documentId,
      context_type: parsed.data.contextType,
      person_id: parsed.data.personId,
      lead_id: parsed.data.leadId,
      project_id: parsed.data.projectId,
      property_id: parsed.data.propertyId,
      transaction_id: parsed.data.transactionId,
      project_folder_id: parsed.data.projectFolderId,
      doc_type: parsed.data.docType,
      created_by: user.id,
    });

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidatePath("/documents");
    if (parsed.data.propertyId) {
      revalidatePath(`/properties/${parsed.data.propertyId}`);
    }
    return { status: "success", message: "Document linked without duplicating storage." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to link document.",
    };
  }
}

export async function classifyUnsortedDocumentAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = documentClassifySchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid classification.",
    };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    if (parsed.data.propertyId) {
      const check = await assertPropertyBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.propertyId,
      );
      if (!check.ok) return { status: "error", message: check.message };
    }
    if (parsed.data.projectId) {
      const check = await assertProjectBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.projectId,
      );
      if (!check.ok) return { status: "error", message: check.message };
    }

    const { error } = await supabase
      .from("document_metadata")
      .update({
        doc_section: parsed.data.docSection,
        is_personal_vault:
          parsed.data.docSection === "personal"
            ? true
            : Boolean(parsed.data.isPersonalVault),
        person_id: parsed.data.personId ?? null,
        lead_id: parsed.data.leadId ?? null,
        project_id: parsed.data.projectId ?? null,
        property_id: parsed.data.propertyId ?? null,
        transaction_id: parsed.data.transactionId ?? null,
        project_folder_id: parsed.data.projectFolderId ?? null,
      })
      .eq("id", parsed.data.documentId)
      .eq("workspace_id", parsed.data.workspaceId)
      .is("deleted_at", null);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidatePath("/documents");
    if (parsed.data.propertyId) {
      revalidatePath(`/properties/${parsed.data.propertyId}`);
    }
    return { status: "success", message: "Document classified." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to classify document.",
    };
  }
}

export async function touchDocumentAccessedAction(
  documentId: string,
  workspaceId: string,
): Promise<void> {
  if (!documentId || !workspaceId) return;
  try {
    const { supabase } = await requireAuthedUserAndWorkspace(workspaceId);
    await supabase
      .from("document_metadata")
      .update({ last_accessed_at: new Date().toISOString() })
      .eq("id", documentId)
      .eq("workspace_id", workspaceId)
      .is("deleted_at", null);
  } catch {
    // Non-blocking audit/timestamp touch
  }
}

function mapDocumentFolderRow(row: Record<string, unknown>): DocumentFolderRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    parentFolderId: row.parent_folder_id ? String(row.parent_folder_id) : null,
    scopeType: String(row.scope_type) as DocumentFolderScopeType,
    projectId: row.project_id ? String(row.project_id) : null,
    propertyId: row.property_id ? String(row.property_id) : null,
    collectionId: row.collection_id ? String(row.collection_id) : null,
    name: String(row.name),
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapDocumentCollectionRow(
  row: Record<string, unknown>,
): DocumentCollectionRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    name: String(row.name),
    description: row.description ? String(row.description) : null,
    icon: row.icon ? String(row.icon) : null,
    color: row.color ? String(row.color) : null,
    kind: row.kind === "vault" ? "vault" : "collection",
    vaultType: row.vault_type
      ? (String(row.vault_type) as DocumentCollectionRecord["vaultType"])
      : null,
    parentScope: row.parent_scope ? String(row.parent_scope) : null,
    category: row.category ? String(row.category) : null,
    createdBy: row.created_by ? String(row.created_by) : null,
    archivedAt: row.archived_at ? String(row.archived_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export async function createDocumentFolderAction(
  input: unknown,
): Promise<ActionResult<DocumentFolderRecord>> {
  const parsed = documentFolderCreateSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    if (parsed.data.projectId) {
      const check = await assertProjectBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.projectId,
      );
      if (!check.ok) return { status: "error", message: check.message };
    }
    if (parsed.data.propertyId) {
      const check = await assertPropertyBelongsToWorkspace(
        supabase,
        parsed.data.workspaceId,
        parsed.data.propertyId,
      );
      if (!check.ok) return { status: "error", message: check.message };
    }

    if (parsed.data.parentFolderId) {
      const { data: parentRow } = await supabase
        .from("document_folders")
        .select("*")
        .eq("id", parsed.data.parentFolderId)
        .eq("workspace_id", parsed.data.workspaceId)
        .maybeSingle();
      if (!parentRow) {
        return {
          status: "error",
          message: "Parent folder not found in this workspace.",
        };
      }
      if (
        parentRow.scope_type !== parsed.data.scopeType ||
        (parentRow.project_id ?? null) !== (parsed.data.projectId ?? null) ||
        (parentRow.property_id ?? null) !== (parsed.data.propertyId ?? null) ||
        (parentRow.collection_id ?? null) !== (parsed.data.collectionId ?? null)
      ) {
        return {
          status: "error",
          message: "Subfolder must stay in the same project, property, collection, or vault.",
        };
      }
    }

    const { data, error } = await supabase
      .from("document_folders")
      .insert({
        workspace_id: parsed.data.workspaceId,
        parent_folder_id: parsed.data.parentFolderId ?? null,
        scope_type: parsed.data.scopeType,
        project_id: parsed.data.projectId ?? null,
        property_id: parsed.data.propertyId ?? null,
        collection_id: parsed.data.collectionId ?? null,
        name: parsed.data.name.trim(),
        created_by: user.id,
      })
      .select("*")
      .single();

    if (error || !data) {
      return {
        status: "error",
        message: formatDbError(
          error ?? new Error("Unable to create folder."),
          "document folders",
        ),
      };
    }

    revalidatePath("/documents");
    if (parsed.data.propertyId) {
      revalidatePath(`/properties/${parsed.data.propertyId}`);
    }
    return {
      status: "success",
      message: "Folder created.",
      data: mapDocumentFolderRow(data as Record<string, unknown>),
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to create folder.",
    };
  }
}

export async function seedStarterFoldersAction(input: {
  workspaceId: string;
  scopeType: DocumentFolderScopeType;
  projectId?: string | null;
  propertyId?: string | null;
  collectionId?: string | null;
  parentFolderId?: string | null;
}): Promise<ActionResult<DocumentFolderRecord[]>> {
  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      input.workspaceId,
    );
    const names = STARTER_FOLDERS_BY_SCOPE[input.scopeType] ?? [];
    const created: DocumentFolderRecord[] = [];
    for (const name of names) {
      const { data, error } = await supabase
        .from("document_folders")
        .insert({
          workspace_id: input.workspaceId,
          parent_folder_id: input.parentFolderId ?? null,
          scope_type: input.scopeType,
          project_id: input.projectId ?? null,
          property_id: input.propertyId ?? null,
          collection_id: input.collectionId ?? null,
          name,
          created_by: user.id,
        })
        .select("*")
        .maybeSingle();
      if (!error && data) {
        created.push(mapDocumentFolderRow(data as Record<string, unknown>));
      }
    }
    revalidatePath("/documents");
    if (input.propertyId) {
      revalidatePath(`/properties/${input.propertyId}`);
    }
    return {
      status: "success",
      message: "Starter folders added.",
      data: created,
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to create starter folders.",
    };
  }
}

export async function renameDocumentFolderAction(
  input: unknown,
): Promise<ActionResult<DocumentFolderRecord>> {
  const parsed = documentFolderRenameSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const { data, error } = await supabase
      .from("document_folders")
      .update({ name: parsed.data.name.trim() })
      .eq("id", parsed.data.folderId)
      .eq("workspace_id", parsed.data.workspaceId)
      .select("*")
      .single();

    if (error || !data) {
      return {
        status: "error",
        message: formatDbError(error ?? new Error("Folder not found.")),
      };
    }

    revalidatePath("/documents");
    if (data.property_id) {
      revalidatePath(`/properties/${data.property_id}`);
    }
    return {
      status: "success",
      message: "Folder renamed.",
      data: mapDocumentFolderRow(data as Record<string, unknown>),
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to rename folder.",
    };
  }
}

export async function moveDocumentFolderAction(
  input: unknown,
): Promise<ActionResult<DocumentFolderRecord>> {
  const parsed = documentFolderMoveSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );
    const { data: allRows, error: listErr } = await supabase
      .from("document_folders")
      .select("*")
      .eq("workspace_id", parsed.data.workspaceId);

    if (listErr) {
      return { status: "error", message: formatDbError(listErr) };
    }

    const mapped = (allRows ?? []).map((r) =>
      mapDocumentFolderRow(r as Record<string, unknown>),
    );
    const check = validateFolderMove(
      mapped,
      parsed.data.folderId,
      parsed.data.targetParentId,
    );
    if (!check.ok) {
      return { status: "error", message: check.reason };
    }

    const { data, error } = await supabase
      .from("document_folders")
      .update({ parent_folder_id: parsed.data.targetParentId })
      .eq("id", parsed.data.folderId)
      .eq("workspace_id", parsed.data.workspaceId)
      .select("*")
      .single();

    if (error || !data) {
      return {
        status: "error",
        message: formatDbError(error ?? new Error("Unable to move folder.")),
      };
    }

    revalidatePath("/documents");
    if (data.property_id) {
      revalidatePath(`/properties/${data.property_id}`);
    }
    return {
      status: "success",
      message: "Folder moved.",
      data: mapDocumentFolderRow(data as Record<string, unknown>),
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to move folder.",
    };
  }
}

export async function deleteDocumentFolderAction(input: {
  workspaceId: string;
  folderId: string;
}): Promise<ActionResult> {
  try {
    const { supabase } = await requireAuthedUserAndWorkspace(input.workspaceId);
    const [{ data: childFolders }, { data: childDocs }] = await Promise.all([
      supabase
        .from("document_folders")
        .select("id, parent_folder_id")
        .eq("workspace_id", input.workspaceId)
        .eq("parent_folder_id", input.folderId)
        .limit(1),
      supabase
        .from("document_metadata")
        .select("id, folder_id")
        .eq("workspace_id", input.workspaceId)
        .eq("folder_id", input.folderId)
        .is("deleted_at", null)
        .limit(1),
    ]);

    const check = canDeleteFolder(
      (childFolders ?? []).map((f) => ({
        id: String(f.id),
        parentFolderId: f.parent_folder_id ? String(f.parent_folder_id) : null,
      })),
      (childDocs ?? []).map((d) => ({
        folderId: d.folder_id ? String(d.folder_id) : null,
      })),
      input.folderId,
    );
    if (!check.ok) {
      return { status: "error", message: check.reason };
    }

    const { error } = await supabase
      .from("document_folders")
      .delete()
      .eq("id", input.folderId)
      .eq("workspace_id", input.workspaceId);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidatePath("/documents");
    return { status: "success", message: "Empty folder deleted." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to delete folder.",
    };
  }
}

export async function moveDocumentToFolderAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = documentMoveToFolderSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { data: docRow } = await supabase
      .from("document_metadata")
      .select("id, workspace_id, project_id, property_id, collection_id")
      .eq("id", parsed.data.documentId)
      .eq("workspace_id", parsed.data.workspaceId)
      .is("deleted_at", null)
      .maybeSingle();

    if (!docRow) {
      return { status: "error", message: "Document not found in workspace." };
    }

    let targetFolder: DocumentFolderRecord | null = null;
    if (parsed.data.targetFolderId) {
      const { data: fRow } = await supabase
        .from("document_folders")
        .select("*")
        .eq("id", parsed.data.targetFolderId)
        .eq("workspace_id", parsed.data.workspaceId)
        .maybeSingle();
      if (!fRow) {
        return {
          status: "error",
          message: "Target folder not found in workspace.",
        };
      }
      targetFolder = mapDocumentFolderRow(fRow as Record<string, unknown>);
    }

    const check = validateDocumentMoveToFolder(
      {
        workspaceId: String(docRow.workspace_id),
        projectId: docRow.project_id ? String(docRow.project_id) : null,
        propertyId: docRow.property_id ? String(docRow.property_id) : null,
        collectionId: docRow.collection_id ? String(docRow.collection_id) : null,
      },
      targetFolder,
    );
    if (!check.ok) {
      return { status: "error", message: check.reason };
    }

    const nextSectionPatch =
      targetFolder?.scopeType === "personal"
        ? { doc_section: "personal", is_personal_vault: true }
        : targetFolder?.scopeType === "payment_proof"
          ? { doc_section: "financial_proof", is_personal_vault: false }
          : targetFolder?.scopeType === "project"
            ? { doc_section: "project", is_personal_vault: false }
            : targetFolder?.scopeType === "property"
              ? { doc_section: "property", is_personal_vault: false }
              : targetFolder?.scopeType === "company"
                ? { doc_section: "company", is_personal_vault: false }
                : {};

    const { error } = await supabase
      .from("document_metadata")
      .update({
        folder_id: parsed.data.targetFolderId,
        ...(targetFolder?.projectId ? { project_id: targetFolder.projectId } : {}),
        ...(targetFolder?.propertyId
          ? { property_id: targetFolder.propertyId }
          : {}),
        ...(targetFolder?.collectionId
          ? { collection_id: targetFolder.collectionId }
          : {}),
        ...nextSectionPatch,
      })
      .eq("id", parsed.data.documentId)
      .eq("workspace_id", parsed.data.workspaceId);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidatePath("/documents");
    if (targetFolder?.propertyId) {
      revalidatePath(`/properties/${targetFolder.propertyId}`);
    }
    return { status: "success", message: "File moved." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to move file.",
    };
  }
}

export async function createDocumentCollectionAction(
  input: unknown,
): Promise<ActionResult<DocumentCollectionRecord>> {
  const parsed = documentCollectionCreateSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { data, error } = await supabase
      .from("document_collections")
      .insert({
        workspace_id: parsed.data.workspaceId,
        name: parsed.data.name.trim(),
        description: parsed.data.description ?? null,
        icon: parsed.data.icon ?? null,
        color: parsed.data.color ?? null,
        kind: parsed.data.kind ?? "collection",
        vault_type: parsed.data.vaultType ?? null,
        parent_scope: parsed.data.parentScope ?? null,
        category: parsed.data.category ?? null,
        created_by: user.id,
      })
      .select("*")
      .single();

    if (error || !data) {
      return {
        status: "error",
        message: formatDbError(
          error ?? new Error("Unable to create collection."),
          "document collections",
        ),
      };
    }

    revalidatePath("/documents");
    return {
      status: "success",
      message: "Collection created.",
      data: mapDocumentCollectionRow(data as Record<string, unknown>),
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to create collection.",
    };
  }
}

export async function renameDocumentCollectionAction(
  input: unknown,
): Promise<ActionResult<DocumentCollectionRecord>> {
  const parsed = documentCollectionUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  try {
    const { supabase } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { data, error } = await supabase
      .from("document_collections")
      .update({
        name: parsed.data.name.trim(),
        ...(parsed.data.description !== undefined
          ? { description: parsed.data.description }
          : {}),
      })
      .eq("id", parsed.data.collectionId)
      .eq("workspace_id", parsed.data.workspaceId)
      .select("*")
      .single();

    if (error || !data) {
      return {
        status: "error",
        message: formatDbError(error ?? new Error("Collection not found.")),
      };
    }

    revalidatePath("/documents");
    return {
      status: "success",
      message: "Collection updated.",
      data: mapDocumentCollectionRow(data as Record<string, unknown>),
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to update collection.",
    };
  }
}

export async function deleteDocumentCollectionAction(input: {
  workspaceId: string;
  collectionId: string;
}): Promise<ActionResult> {
  try {
    const { supabase } = await requireAuthedUserAndWorkspace(input.workspaceId);
    const [{ data: folders }, { data: docs }] = await Promise.all([
      supabase
        .from("document_folders")
        .select("id")
        .eq("workspace_id", input.workspaceId)
        .eq("collection_id", input.collectionId)
        .limit(1),
      supabase
        .from("document_metadata")
        .select("id")
        .eq("workspace_id", input.workspaceId)
        .eq("collection_id", input.collectionId)
        .is("deleted_at", null)
        .limit(1),
    ]);

    if ((folders ?? []).length > 0 || (docs ?? []).length > 0) {
      return {
        status: "error",
        message:
          "Collection is not empty. Move or delete its folders and files first.",
      };
    }

    const { error } = await supabase
      .from("document_collections")
      .delete()
      .eq("id", input.collectionId)
      .eq("workspace_id", input.workspaceId);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidatePath("/documents");
    return { status: "success", message: "Collection deleted." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to delete collection.",
    };
  }
}

export async function softDeleteDocumentFolderAction(input: {
  workspaceId: string;
  folderId: string;
}): Promise<ActionResult<{ folderIds: string[]; recycledFilesCount: number }>> {
  try {
    const { supabase, user } = await requireAuthedUserAndWorkspaceOwner(
      input.workspaceId,
    );

    const { data: allFolders, error: listErr } = await supabase
      .from("document_folders")
      .select("id, parent_folder_id, deleted_at, property_id")
      .eq("workspace_id", input.workspaceId);

    if (listErr) {
      return {
        status: "error",
        message: formatDbError(listErr, "folder soft-delete"),
      };
    }

    const activeFolders = (allFolders ?? []).filter(
      (f) => !(f as { deleted_at?: string | null }).deleted_at,
    );
    const target = activeFolders.find((f) => f.id === input.folderId);
    if (!target) {
      return {
        status: "error",
        message: "Folder not found or already in Recycle Bin.",
      };
    }

    const folderIds = collectDescendantFolderIds(
      activeFolders.map((f) => ({
        id: String(f.id),
        parentFolderId: f.parent_folder_id ? String(f.parent_folder_id) : null,
      })),
      input.folderId,
    );

    const nowIso = new Date().toISOString();
    const { error: folderErr } = await supabase
      .from("document_folders")
      .update({ deleted_at: nowIso, deleted_by: user.id })
      .in("id", folderIds)
      .eq("workspace_id", input.workspaceId)
      .is("deleted_at", null);

    if (folderErr) {
      return {
        status: "error",
        message: formatDbError(folderErr, "folder Recycle Bin"),
      };
    }

    const { data: recycledDocs, error: docsErr } = await supabase
      .from("document_metadata")
      .update({ deleted_at: nowIso, deleted_by: user.id })
      .in("folder_id", folderIds)
      .eq("workspace_id", input.workspaceId)
      .is("deleted_at", null)
      .select("id");

    if (docsErr) {
      return {
        status: "error",
        message: formatDbError(docsErr, "folder files soft-delete"),
      };
    }

    revalidatePath("/documents");
    if (target.property_id) {
      revalidatePath(`/properties/${target.property_id}`);
    }

    return {
      status: "success",
      message: "Folder moved to Recycle Bin.",
      data: {
        folderIds,
        recycledFilesCount: (recycledDocs ?? []).length,
      },
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error
          ? err.message
          : "Unable to move folder to Recycle Bin.",
    };
  }
}

export async function restoreDocumentFolderAction(input: {
  workspaceId: string;
  folderId: string;
}): Promise<ActionResult<{ folderIds: string[]; restoredFilesCount: number }>> {
  try {
    const { supabase } = await requireAuthedUserAndWorkspaceOwner(
      input.workspaceId,
    );

    const { data: allFolders, error: listErr } = await supabase
      .from("document_folders")
      .select("id, parent_folder_id, deleted_at, property_id")
      .eq("workspace_id", input.workspaceId);

    if (listErr) {
      return {
        status: "error",
        message: formatDbError(listErr, "folder restore"),
      };
    }

    const rows = allFolders ?? [];
    const target = rows.find((f) => f.id === input.folderId);
    if (!target || !(target as { deleted_at?: string | null }).deleted_at) {
      return {
        status: "error",
        message: "Folder not found in Recycle Bin.",
      };
    }

    // If parent folder is deleted or missing, promote restored root folder cleanly
    const parentRow = target.parent_folder_id
      ? rows.find((f) => f.id === target.parent_folder_id)
      : null;
    const parentStillDeleted =
      !parentRow || Boolean((parentRow as { deleted_at?: string | null }).deleted_at);

    const deletedRows = rows.filter((f) =>
      Boolean((f as { deleted_at?: string | null }).deleted_at),
    );
    const folderIds = collectDescendantFolderIds(
      deletedRows.map((f) => ({
        id: String(f.id),
        parentFolderId: f.parent_folder_id ? String(f.parent_folder_id) : null,
      })),
      input.folderId,
    );

    if (parentStillDeleted && target.parent_folder_id) {
      await supabase
        .from("document_folders")
        .update({ parent_folder_id: null })
        .eq("id", input.folderId)
        .eq("workspace_id", input.workspaceId);
    }

    const { error: restoreErr } = await supabase
      .from("document_folders")
      .update({ deleted_at: null, deleted_by: null })
      .in("id", folderIds)
      .eq("workspace_id", input.workspaceId);

    if (restoreErr) {
      return {
        status: "error",
        message: formatDbError(restoreErr, "folder restore"),
      };
    }

    const { data: restoredDocs, error: docsErr } = await supabase
      .from("document_metadata")
      .update({ deleted_at: null, deleted_by: null })
      .in("folder_id", folderIds)
      .eq("workspace_id", input.workspaceId)
      .not("deleted_at", "is", null)
      .select("id");

    if (docsErr) {
      return {
        status: "error",
        message: formatDbError(docsErr, "folder files restore"),
      };
    }

    revalidatePath("/documents");
    if (target.property_id) {
      revalidatePath(`/properties/${target.property_id}`);
    }

    return {
      status: "success",
      message: "Folder hierarchy restored.",
      data: {
        folderIds,
        restoredFilesCount: (restoredDocs ?? []).length,
      },
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to restore folder.",
    };
  }
}

export async function permanentlyDeleteDocumentFolderAction(input: {
  workspaceId: string;
  folderId: string;
}): Promise<ActionResult> {
  try {
    const { supabase } = await requireAuthedUserAndWorkspaceOwner(
      input.workspaceId,
    );

    const { data: allFolders, error: listErr } = await supabase
      .from("document_folders")
      .select("id, parent_folder_id, deleted_at")
      .eq("workspace_id", input.workspaceId);

    if (listErr) {
      return {
        status: "error",
        message: formatDbError(listErr, "folder permanent delete"),
      };
    }

    const deletedRows = (allFolders ?? []).filter((f) =>
      Boolean((f as { deleted_at?: string | null }).deleted_at),
    );
    const target = deletedRows.find((f) => f.id === input.folderId);
    if (!target) {
      return {
        status: "error",
        message: "Folder must be in Recycle Bin before permanent deletion.",
      };
    }

    const folderIds = collectDescendantFolderIds(
      deletedRows.map((f) => ({
        id: String(f.id),
        parentFolderId: f.parent_folder_id ? String(f.parent_folder_id) : null,
      })),
      input.folderId,
    );

    // Permanently delete soft-deleted documents in this hierarchy via the canonical action
    const { data: docsInFolders } = await supabase
      .from("document_metadata")
      .select("id")
      .in("folder_id", folderIds)
      .eq("workspace_id", input.workspaceId)
      .not("deleted_at", "is", null);

    for (const d of docsInFolders ?? []) {
      const delRes = await permanentlyDeleteRecycledItemAction({
        entityType: "document_metadata",
        id: String(d.id),
        workspaceId: input.workspaceId,
      });
      if (delRes.status === "error") {
        return {
          status: "error",
          message:
            delRes.message ??
            "Could not permanently delete a file inside this folder.",
        };
      }
    }

    // Delete folders from leaves up to root
    for (const fId of [...folderIds].reverse()) {
      const { error: delErr } = await supabase
        .from("document_folders")
        .delete()
        .eq("id", fId)
        .eq("workspace_id", input.workspaceId)
        .not("deleted_at", "is", null);

      if (delErr) {
        return {
          status: "error",
          message: formatDbError(delErr, "folder permanent delete"),
        };
      }
    }

    revalidatePath("/documents");
    return {
      status: "success",
      message: "Folder hierarchy permanently deleted.",
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error
          ? err.message
          : "Unable to permanently delete folder.",
    };
  }
}

