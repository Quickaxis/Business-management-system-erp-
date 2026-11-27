"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import {
  fromPaise,
  isSettledPaymentStatus,
  toPaise,
} from "@/lib/finance/financial-rules";
import {
  documentMetadataCreateSchema,
  leadActivitySchema,
  leadCreateSchema,
  normalizeMobileNumber,
  noteCreateSchema,
  noteUpdateSchema,
  obligationCreateSchema,
  personCreateSchema,
  personUpdateSchema,
  personWorkspaceLinkSchema,
  projectCreateSchema,
  taskCreateSchema,
  transactionCreateSchema,
  transactionUpdateSchema,
  upiAccountSchema,
  upiAccountUpdateSchema,
  LEAD_STAGES,
  TASK_STATUSES,
} from "@/lib/validation/business-schemas";

export interface ActionResult<T = unknown> {
  status: "idle" | "success" | "error";
  message?: string;
  data?: T;
}

async function requireAuthedUserAndWorkspace(workspaceId: string) {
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

  const { data: ws } = await supabase
    .from("workspaces")
    .select("id")
    .eq("id", workspaceId)
    .maybeSingle();

  if (!ws) {
    throw new Error("You are not authorized for the selected workspace.");
  }

  return { supabase, user };
}

function formatDbError(error: { code?: string; message?: string } | null): string {
  if (!error) return "Operation failed.";
  if (error.code === "42P01" || error.code === "PGRST205") {
    return "Required workspace table is currently unavailable. Please contact your administrator.";
  }
  if (error.code === "23505") {
    return "A duplicate record with this phone number or identifier already exists in this workspace.";
  }
  return error.message || "Unable to complete request.";
}

function revalidateAllModules() {
  revalidatePath("/", "layout");
  revalidatePath("/people");
  revalidatePath("/money");
  revalidatePath("/leads");
  revalidatePath("/projects");
  revalidatePath("/tasks");
  revalidatePath("/documents");
  revalidatePath("/reports");
  revalidatePath("/personal");
}

export async function createPersonAction(
  input: unknown,
): Promise<ActionResult<{ id: string; fullName: string }>> {
  const parsed = personCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid person details.",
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
    for (const assoc of associations) {
      await requireAuthedUserAndWorkspace(assoc.workspaceId);
    }

    // If associating with multiple workspaces, verify migration 007 table exists BEFORE insert
    if (associations.length > 1) {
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

    const dbRoles =
      parsed.data.roles.length > 0 ? parsed.data.roles : (["other"] as const);

    const basePayload = {
      workspace_id: parsed.data.workspaceId,
      full_name: parsed.data.fullName,
      mobile: parsed.data.mobile,
      normalized_mobile: normalizedMobile,
      alternate_phone: parsed.data.alternatePhone,
      email: parsed.data.email,
      roles: dbRoles,
      address: parsed.data.address,
      city: parsed.data.city,
      notes: parsed.data.notes ?? parsed.data.generalNotes,
      tags: parsed.data.tags,
      created_by: user.id,
    };

    const extendedPayload = {
      ...basePayload,
      country_code: parsed.data.countryCode,
      business_name: parsed.data.businessName,
      gstin: parsed.data.gstin,
      general_notes: parsed.data.generalNotes ?? parsed.data.notes,
    };

    let insertRes = await supabase
      .from("people")
      .insert(extendedPayload)
      .select("id, full_name")
      .single();

    if (insertRes.error?.code === "42703") {
      insertRes = await supabase
        .from("people")
        .insert(basePayload)
        .select("id, full_name")
        .single();
    }

    const { data, error } = insertRes;

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    for (const assoc of associations) {
      const { error: linkErr } = await supabase
        .from("person_workspace_links")
        .upsert(
          {
            person_id: data.id,
            workspace_id: assoc.workspaceId,
            roles: assoc.roles,
            company_notes: assoc.companyNotes ?? null,
            tags: assoc.tags ?? [],
            is_active: assoc.isActive ?? true,
            created_by: user.id,
          },
          { onConflict: "person_id,workspace_id" },
        );
      if (linkErr) {
        if (
          associations.length === 1 &&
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
      message: `Added ${data.full_name}.`,
      data: { id: data.id, fullName: data.full_name },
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
      message: parsed.error.issues[0]?.message ?? "Invalid association details.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { error } = await supabase.from("person_workspace_links").upsert(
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
      message: parsed.error.issues[0]?.message ?? "Invalid person details.",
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

    const dbRoles =
      parsed.data.roles.length > 0 ? parsed.data.roles : (["other"] as const);

    const baseUpdate = {
      full_name: parsed.data.fullName,
      mobile: parsed.data.mobile,
      normalized_mobile: normalizedMobile,
      alternate_phone: parsed.data.alternatePhone,
      email: parsed.data.email,
      roles: dbRoles,
      address: parsed.data.address,
      city: parsed.data.city,
      notes: parsed.data.notes ?? parsed.data.generalNotes,
      tags: parsed.data.tags,
    };

    let updateRes = await supabase
      .from("people")
      .update({
        ...baseUpdate,
        country_code: parsed.data.countryCode,
        business_name: parsed.data.businessName,
        gstin: parsed.data.gstin,
        general_notes: parsed.data.generalNotes ?? parsed.data.notes,
      })
      .eq("id", parsed.data.personId);

    if (updateRes.error?.code === "42703") {
      updateRes = await supabase
        .from("people")
        .update(baseUpdate)
        .eq("id", parsed.data.personId);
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
        .eq("person_id", parsed.data.personId)
        .eq("workspace_id", parsed.data.workspaceId);
    }

    const baseInsert = {
      workspace_id: parsed.data.workspaceId,
      person_id: parsed.data.personId,
      upi_id: parsed.data.upiId,
      label: parsed.data.label,
      is_default: parsed.data.isDefault,
      is_active: parsed.data.isActive,
    };

    let insertRes = await supabase
      .from("person_upi_accounts")
      .insert({
        ...baseInsert,
        display_name: parsed.data.displayName,
      })
      .select("id, upi_id")
      .single();

    if (insertRes.error?.code === "42703") {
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
        .eq("workspace_id", parsed.data.workspaceId)
        .neq("id", parsed.data.upiAccountId);
    }

    const baseUpdate = {
      upi_id: parsed.data.upiId,
      label: parsed.data.label,
      is_default: parsed.data.isDefault,
      is_active: parsed.data.isActive,
    };

    let updateRes = await supabase
      .from("person_upi_accounts")
      .update({
        ...baseUpdate,
        display_name: parsed.data.displayName,
      })
      .eq("id", parsed.data.upiAccountId)
      .eq("person_id", parsed.data.personId);

    if (updateRes.error?.code === "42703") {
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
    revalidatePath("/money");
    return { status: "success", message: "UPI account updated." };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Unable to update UPI ID.",
    };
  }
}

export async function recordTransactionAction(
  input: unknown,
): Promise<ActionResult<{ id: string }>> {
  const parsed = transactionCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid transaction input.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    let resolvedPersonId = parsed.data.personId;

    // Inline quick person creation without duplicate phone numbers
    if (!resolvedPersonId && parsed.data.newPersonName) {
      const norm = normalizeMobileNumber(parsed.data.newPersonMobile);
      if (norm) {
        const { data: existingPerson } = await supabase
          .from("people")
          .select("id")
          .eq("workspace_id", parsed.data.workspaceId)
          .eq("normalized_mobile", norm)
          .maybeSingle();

        if (existingPerson) {
          resolvedPersonId = existingPerson.id;
        }
      }

      if (!resolvedPersonId) {
        const { data: createdPerson, error: personErr } = await supabase
          .from("people")
          .insert({
            workspace_id: parsed.data.workspaceId,
            full_name: parsed.data.newPersonName,
            mobile: parsed.data.newPersonMobile,
            normalized_mobile: norm,
            roles: [parsed.data.newPersonRole],
            created_by: user.id,
          })
          .select("id")
          .single();

        if (personErr || !createdPerson) {
          return { status: "error", message: formatDbError(personErr) };
        }
        resolvedPersonId = createdPerson.id;

        const { error: inlineLinkErr } = await supabase
          .from("person_workspace_links")
          .upsert(
            {
              person_id: resolvedPersonId,
              workspace_id: parsed.data.workspaceId,
              roles: [parsed.data.newPersonRole],
              is_active: true,
              created_by: user.id,
            },
            { onConflict: "person_id,workspace_id" },
          );
        if (
          inlineLinkErr &&
          inlineLinkErr.code !== "42P01" &&
          inlineLinkErr.code !== "PGRST205"
        ) {
          return { status: "error", message: formatDbError(inlineLinkErr) };
        }
      }
    }

    if (parsed.data.obligationId) {
      const { data: obligation } = await supabase
        .from("payment_obligations")
        .select("id, workspace_id, direction, status, expected_amount, settled_amount")
        .eq("id", parsed.data.obligationId)
        .eq("workspace_id", parsed.data.workspaceId)
        .maybeSingle();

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

    const { data, error } = await supabase
      .from("transactions")
      .insert({
        workspace_id: parsed.data.workspaceId,
        person_id: resolvedPersonId,
        project_id: parsed.data.projectId,
        obligation_id: parsed.data.obligationId,
        direction: parsed.data.direction,
        amount: parsed.data.amount,
        currency: "INR",
        transaction_date: new Date(parsed.data.transactionDate).toISOString(),
        purpose: parsed.data.purpose,
        category: parsed.data.category,
        payment_method: parsed.data.paymentMethod,
        reference_number: parsed.data.referenceNumber,
        status: parsed.data.status,
        notes: parsed.data.notes,
        created_by: user.id,
      })
      .select("id")
      .single();

    if (error || !data) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    if (resolvedPersonId) revalidatePath(`/people/${resolvedPersonId}`);
    return {
      status: "success",
      message:
        parsed.data.direction === "in"
          ? "Money received recorded."
          : "Money paid recorded.",
      data: { id: data.id },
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

    const { error } = await supabase
      .from("transactions")
      .update({
        purpose: parsed.data.purpose,
        category: parsed.data.category,
        payment_method: parsed.data.paymentMethod,
        reference_number: parsed.data.referenceNumber,
        status: parsed.data.status,
        notes: parsed.data.notes,
        transaction_date: new Date(parsed.data.transactionDate).toISOString(),
      })
      .eq("id", parsed.data.transactionId)
      .eq("workspace_id", parsed.data.workspaceId);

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
  try {
    const { supabase } = await requireAuthedUserAndWorkspace(workspaceId);
    const { error } = await supabase
      .from("transactions")
      .delete()
      .eq("id", transactionId)
      .eq("workspace_id", workspaceId);

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return { status: "success", message: "Transaction deleted." };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to delete transaction.",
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

    const normalizedMobile = normalizeMobileNumber(parsed.data.mobile);

    const { data, error } = await supabase
      .from("leads")
      .insert({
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
      })
      .select("id")
      .single();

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
      const { data: createdPerson, error: personErr } = await supabase
        .from("people")
        .insert({
          workspace_id: workspaceId,
          full_name: lead.lead_name,
          mobile: lead.mobile,
          normalized_mobile: lead.normalized_mobile,
          email: lead.email,
          roles: ["customer"],
          city: lead.location,
          notes: lead.requirements ?? lead.notes,
          created_by: user.id,
        })
        .select("id")
        .single();

      if (personErr || !createdPerson) {
        return { status: "error", message: formatDbError(personErr) };
      }
      personId = createdPerson.id;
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
): Promise<ActionResult> {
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

    const { error } = await supabase.from("projects").insert({
      workspace_id: parsed.data.workspaceId,
      name: parsed.data.name,
      location: parsed.data.location,
      description: parsed.data.description,
      status: parsed.data.status,
      start_date: parsed.data.startDate,
      expected_completion_date: parsed.data.expectedCompletionDate,
      budget: parsed.data.budget,
      created_by: user.id,
    });

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return { status: "success", message: "Project created." };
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

export async function saveDocumentMetadataAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = documentMetadataCreateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid document metadata.",
    };
  }

  const expectedPrefix = `workspaces/${parsed.data.workspaceId}/`;
  if (!parsed.data.r2ObjectKey.startsWith(expectedPrefix)) {
    return {
      status: "error",
      message: "Storage object key does not belong to the selected workspace.",
    };
  }

  try {
    const { supabase, user } = await requireAuthedUserAndWorkspace(
      parsed.data.workspaceId,
    );

    const { error } = await supabase.from("document_metadata").insert({
      workspace_id: parsed.data.workspaceId,
      category: parsed.data.category,
      title: parsed.data.title,
      file_name: parsed.data.fileName,
      mime_type: parsed.data.mimeType,
      file_size_bytes: parsed.data.fileSizeBytes,
      r2_object_key: parsed.data.r2ObjectKey,
      person_id: parsed.data.personId ?? null,
      transaction_id: parsed.data.transactionId ?? null,
      project_id: parsed.data.projectId ?? null,
      uploaded_by: user.id,
    });

    if (error) {
      return { status: "error", message: formatDbError(error) };
    }

    revalidateAllModules();
    return { status: "success", message: "Document recorded." };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error ? err.message : "Unable to save document metadata.",
    };
  }
}

