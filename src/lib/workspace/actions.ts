"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import {
  checkWritableSupportContext,
  WORKSPACE_COOKIE_NAME,
} from "@/lib/auth/session";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { WorkspaceRow } from "@/lib/supabase/types";
import {
  createCompanySchema,
  updateCompanySchema,
  updateProfileSchema,
} from "@/lib/validation/schemas";

export interface WorkspaceMutationState {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: Record<string, string>;
  createdWorkspaceId?: string;
}

export async function createCompanyWorkspaceAction(
  _prevState: WorkspaceMutationState,
  formData: FormData,
): Promise<WorkspaceMutationState> {
  if (!isSupabaseConfigured()) {
    return {
      status: "error",
      message: "Supabase environment variables are missing.",
    };
  }

  const parsed = createCompanySchema.safeParse({
    name: formData.get("name"),
    businessType: formData.get("businessType"),
  });

  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "form");
      fieldErrors[key] = issue.message;
    }
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid company details.",
      fieldErrors,
    };
  }

  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      status: "error",
      message: "You must be signed in to create a company workspace.",
    };
  }

  const supportCheck = await checkWritableSupportContext(supabase, user.id);
  if (!supportCheck.allowed) {
    return { status: "error", message: supportCheck.reason };
  }

  // Trigger on_workspace_created automatically creates owner membership,
  // default workspace_settings, and an audit_logs entry inside the same transaction.
  const { data, error } = await supabase
    .from("workspaces")
    .insert({
      name: parsed.data.name,
      type: "company",
      business_type: parsed.data.businessType,
      owner_user_id: user.id,
    })
    .select("id, name")
    .single<Pick<WorkspaceRow, "id" | "name">>();

  if (error || !data) {
    return {
      status: "error",
      message: error?.message ?? "Failed to create company workspace.",
    };
  }

  const cookieStore = await cookies();
  cookieStore.set(WORKSPACE_COOKIE_NAME, data.id, {
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });

  revalidatePath("/", "layout");
  revalidatePath("/companies");

  return {
    status: "success",
    message: `Created "${data.name}" workspace.`,
    createdWorkspaceId: data.id,
  };
}

export async function updateCompanyWorkspaceAction(
  _prevState: WorkspaceMutationState,
  formData: FormData,
): Promise<WorkspaceMutationState> {
  if (!isSupabaseConfigured()) {
    return {
      status: "error",
      message: "Supabase environment variables are missing.",
    };
  }

  const parsed = updateCompanySchema.safeParse({
    workspaceId: formData.get("workspaceId"),
    name: formData.get("name"),
    businessType: formData.get("businessType"),
  });

  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "form");
      fieldErrors[key] = issue.message;
    }
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid company details.",
      fieldErrors,
    };
  }

  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      status: "error",
      message: "Authentication required.",
    };
  }

  const supportCheck = await checkWritableSupportContext(supabase, user.id);
  if (!supportCheck.allowed) {
    return { status: "error", message: supportCheck.reason };
  }

  // Server-side ownership verification in addition to PostgreSQL RLS
  const { data: existing } = await supabase
    .from("workspaces")
    .select("id, type, owner_user_id")
    .eq("id", parsed.data.workspaceId)
    .maybeSingle<Pick<WorkspaceRow, "id" | "type" | "owner_user_id">>();

  if (!existing || existing.owner_user_id !== user.id) {
    return {
      status: "error",
      message: "You are not authorized to update this workspace.",
    };
  }

  if (existing.type !== "company") {
    return {
      status: "error",
      message: "Personal workspace cannot be renamed here.",
    };
  }

  const { error } = await supabase
    .from("workspaces")
    .update({
      name: parsed.data.name,
      business_type: parsed.data.businessType,
    })
    .eq("id", parsed.data.workspaceId)
    .eq("owner_user_id", user.id);

  if (error) {
    return {
      status: "error",
      message: error.message || "Unable to update company workspace.",
    };
  }

  revalidatePath("/", "layout");
  revalidatePath("/companies");

  return {
    status: "success",
    message: `Updated "${parsed.data.name}".`,
  };
}

export async function updateProfileAction(
  _prevState: WorkspaceMutationState,
  formData: FormData,
): Promise<WorkspaceMutationState> {
  if (!isSupabaseConfigured()) {
    return {
      status: "error",
      message: "Supabase environment variables are missing.",
    };
  }

  const parsed = updateProfileSchema.safeParse({
    fullName: formData.get("fullName"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid full name.",
      fieldErrors: {
        fullName: parsed.error.issues[0]?.message ?? "Invalid full name.",
      },
    };
  }

  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      status: "error",
      message: "Authentication required.",
    };
  }

  const supportCheck = await checkWritableSupportContext(supabase, user.id);
  if (!supportCheck.allowed) {
    return { status: "error", message: supportCheck.reason };
  }

  const { error } = await supabase
    .from("profiles")
    .update({ full_name: parsed.data.fullName })
    .eq("id", user.id);

  if (error) {
    return {
      status: "error",
      message: error.message || "Could not update profile.",
    };
  }

  await supabase.auth.updateUser({
    data: { full_name: parsed.data.fullName },
  });

  revalidatePath("/", "layout");
  revalidatePath("/settings");

  return {
    status: "success",
    message: "Profile updated.",
  };
}

