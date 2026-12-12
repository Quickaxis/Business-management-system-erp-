import {
  getMobileOfflineStore,
  getMobileSupabase,
  isMobileOnline,
  notifyMutationSuccess,
} from "./supabase-client.ts";

export interface ActionResult<T = unknown> {
  ok: boolean;
  error?: string;
  data?: T;
}

type AnyInput = Record<string, unknown>;

async function getCurrentUserId(): Promise<string | null> {
  const supabase = getMobileSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

function asObj(input: unknown): AnyInput {
  return (input && typeof input === "object" ? input : {}) as AnyInput;
}

function str(val: unknown): string | undefined {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

function num(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

export async function createPersonAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId) ?? str(p.workspace_id);
  const fullName = str(p.fullName) ?? str(p.full_name);
  if (!workspaceId || !fullName) {
    return { ok: false, error: "Workspace and full name are required." };
  }
  const mobile = str(p.mobile) ?? null;
  const email = str(p.email) ?? null;
  const notes = str(p.notes) ?? null;
  const roles = Array.isArray(p.roles) ? p.roles : ["contact"];

  if (!isMobileOnline()) {
    const userId = (await getCurrentUserId()) ?? "offline-user";
    const store = getMobileOfflineStore();
    await store.init();
    const nowIso = new Date().toISOString();
    await store.enqueueOutbox({
      id: `outbox-person-${Date.now()}`,
      userId,
      workspaceId,
      entityType: "person",
      operation: "create_person",
      payload: { workspaceId, fullName, mobile, email, roles, notes },
      clientDedupeKey: `person:${workspaceId}:${fullName}:${mobile ?? ""}`,
      baseUpdatedAt: null,
      status: "pending",
      attemptCount: 0,
      nextRetryAt: null,
      lastError: null,
      serverConflictData: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    notifyMutationSuccess();
    return { ok: true };
  }

  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("people")
    .insert({
      workspace_id: workspaceId,
      full_name: fullName,
      mobile,
      email,
      roles,
      notes,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function linkPersonToWorkspaceAction(
  input: unknown,
): Promise<ActionResult> {
  return createPersonAction(input);
}

export async function updatePersonAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id) ?? str(p.personId);
  if (!id) return { ok: false, error: "Person ID is required." };
  const supabase = getMobileSupabase();
  const patch: AnyInput = {};
  if (str(p.fullName)) patch.full_name = str(p.fullName);
  if (p.mobile !== undefined) patch.mobile = str(p.mobile) ?? null;
  if (p.email !== undefined) patch.email = str(p.email) ?? null;
  if (p.notes !== undefined) patch.notes = str(p.notes) ?? null;
  if (Array.isArray(p.roles)) patch.roles = p.roles;

  const { data, error } = await supabase
    .from("people")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function addPersonUpiAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const personId = str(p.personId) ?? str(p.person_id);
  const workspaceId = str(p.workspaceId) ?? str(p.workspace_id);
  const upiId = str(p.upiId) ?? str(p.upi_id);
  if (!personId || !workspaceId || !upiId) {
    return { ok: false, error: "Person, workspace, and UPI ID are required." };
  }
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("person_upi_accounts")
    .insert({
      person_id: personId,
      workspace_id: workspaceId,
      upi_id: upiId,
      label: str(p.label) ?? null,
      is_primary: Boolean(p.isPrimary ?? p.is_primary),
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function updatePersonUpiAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id);
  if (!id) return { ok: false, error: "UPI record ID is required." };
  const supabase = getMobileSupabase();
  const patch: AnyInput = {};
  if (str(p.upiId)) patch.upi_id = str(p.upiId);
  if (p.label !== undefined) patch.label = str(p.label) ?? null;
  if (p.isPrimary !== undefined) patch.is_primary = Boolean(p.isPrimary);
  const { data, error } = await supabase
    .from("person_upi_accounts")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function checkPaymentDuplicateAction(
  input: unknown,
): Promise<{ duplicate: boolean; matchId?: string; message?: string }> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId);
  const referenceNumber = str(p.referenceNumber);
  if (!workspaceId || !referenceNumber || !isMobileOnline()) {
    return { duplicate: false };
  }
  const supabase = getMobileSupabase();
  const { data } = await supabase
    .from("transactions")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("reference_number", referenceNumber)
    .is("deleted_at", null)
    .limit(1);
  if (data && data.length > 0) {
    return {
      duplicate: true,
      matchId: String(data[0].id),
      message: `Duplicate reference ${referenceNumber} found.`,
    };
  }
  return { duplicate: false };
}

export async function recordTransactionAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId) ?? str(p.workspace_id);
  const direction = str(p.direction) ?? "out";
  const amount = num(p.amount) ?? 0;
  const transactionDate =
    str(p.transactionDate) ??
    str(p.transaction_date) ??
    new Date().toISOString().slice(0, 10);
  const purpose = str(p.purpose) ?? "Transaction";
  const category = str(p.category) ?? "General";
  const paymentMethod = str(p.paymentMethod) ?? str(p.payment_method) ?? "upi";

  if (!workspaceId || amount <= 0) {
    return { ok: false, error: "Workspace and positive amount are required." };
  }

  if (!isMobileOnline()) {
    const userId = (await getCurrentUserId()) ?? "offline-user";
    const store = getMobileOfflineStore();
    await store.init();
    const nowIso = new Date().toISOString();
    await store.enqueueOutbox({
      id: `outbox-tx-${Date.now()}`,
      userId,
      workspaceId,
      entityType: "transaction",
      operation: "create_transaction",
      payload: {
        workspaceId,
        direction,
        amount,
        transactionDate,
        purpose,
        category,
        paymentMethod,
        referenceNumber: str(p.referenceNumber) ?? null,
        personId: str(p.personId) ?? null,
        projectId: str(p.projectId) ?? null,
        notes: str(p.notes) ?? null,
      },
      clientDedupeKey: `tx:${workspaceId}:${direction}:${amount}:${transactionDate}:${purpose}`,
      baseUpdatedAt: null,
      status: "pending",
      attemptCount: 0,
      nextRetryAt: null,
      lastError: null,
      serverConflictData: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    notifyMutationSuccess();
    return { ok: true };
  }

  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("transactions")
    .insert({
      workspace_id: workspaceId,
      direction,
      amount,
      transaction_date: transactionDate,
      purpose,
      category,
      payment_method: paymentMethod,
      reference_number: str(p.referenceNumber) ?? null,
      person_id: str(p.personId) ?? null,
      project_id: str(p.projectId) ?? null,
      property_id: str(p.propertyId) ?? null,
      status: str(p.status) ?? "completed",
      notes: str(p.notes) ?? null,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function updateTransactionAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id) ?? str(p.transactionId);
  if (!id) return { ok: false, error: "Transaction ID is required." };
  const supabase = getMobileSupabase();
  const patch: AnyInput = {};
  if (num(p.amount) !== undefined) patch.amount = num(p.amount);
  if (str(p.purpose)) patch.purpose = str(p.purpose);
  if (str(p.category)) patch.category = str(p.category);
  if (str(p.paymentMethod)) patch.payment_method = str(p.paymentMethod);
  if (str(p.status)) patch.status = str(p.status);
  if (p.notes !== undefined) patch.notes = str(p.notes) ?? null;

  const { data, error } = await supabase
    .from("transactions")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function deleteTransactionAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = typeof input === "string" ? input : (str(p.id) ?? str(p.transactionId));
  if (!id) return { ok: false, error: "Transaction ID is required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("transactions")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function createObligationAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId) ?? str(p.workspace_id);
  const title = str(p.title);
  const expectedAmount = num(p.expectedAmount) ?? num(p.expected_amount) ?? 0;
  if (!workspaceId || !title || expectedAmount <= 0) {
    return { ok: false, error: "Workspace, title, and expected amount are required." };
  }
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("payment_obligations")
    .insert({
      workspace_id: workspaceId,
      direction: str(p.direction) ?? "receivable",
      title,
      expected_amount: expectedAmount,
      settled_amount: num(p.settledAmount) ?? 0,
      due_date: str(p.dueDate) ?? null,
      person_id: str(p.personId) ?? null,
      status: str(p.status) ?? "pending",
      notes: str(p.notes) ?? null,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function createLeadAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId) ?? str(p.workspace_id);
  const leadName = str(p.leadName) ?? str(p.lead_name);
  if (!workspaceId || !leadName) {
    return { ok: false, error: "Workspace and lead name are required." };
  }

  if (!isMobileOnline()) {
    const userId = (await getCurrentUserId()) ?? "offline-user";
    const store = getMobileOfflineStore();
    await store.init();
    const nowIso = new Date().toISOString();
    await store.enqueueOutbox({
      id: `outbox-lead-${Date.now()}`,
      userId,
      workspaceId,
      entityType: "lead",
      operation: "create_lead",
      payload: {
        workspaceId,
        leadName,
        mobile: str(p.mobile) ?? null,
        email: str(p.email) ?? null,
        source: str(p.source) ?? "walk_in",
        priority: str(p.priority) ?? "warm",
        stage: str(p.stage) ?? "new",
        expectedValue: num(p.expectedValue) ?? null,
        notes: str(p.notes) ?? null,
      },
      clientDedupeKey: `lead:${workspaceId}:${leadName}:${str(p.mobile) ?? ""}`,
      baseUpdatedAt: null,
      status: "pending",
      attemptCount: 0,
      nextRetryAt: null,
      lastError: null,
      serverConflictData: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    notifyMutationSuccess();
    return { ok: true };
  }

  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("leads")
    .insert({
      workspace_id: workspaceId,
      lead_name: leadName,
      mobile: str(p.mobile) ?? null,
      email: str(p.email) ?? null,
      source: str(p.source) ?? "walk_in",
      interest: str(p.interest) ?? null,
      location: str(p.location) ?? null,
      budget: num(p.budget) ?? null,
      expected_value: num(p.expectedValue) ?? null,
      priority: str(p.priority) ?? "warm",
      stage: str(p.stage) ?? "new",
      project_id: str(p.projectId) ?? null,
      notes: str(p.notes) ?? null,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function updateLeadStageAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.leadId) ?? str(p.id);
  const stage = str(p.stage);
  if (!id || !stage) return { ok: false, error: "Lead ID and stage are required." };
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("leads")
    .update({ stage })
    .eq("id", id)
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function updateLeadDetailsAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.leadId) ?? str(p.id);
  if (!id) return { ok: false, error: "Lead ID is required." };
  const supabase = getMobileSupabase();
  const patch: AnyInput = {};
  if (str(p.leadName)) patch.lead_name = str(p.leadName);
  if (p.mobile !== undefined) patch.mobile = str(p.mobile) ?? null;
  if (p.email !== undefined) patch.email = str(p.email) ?? null;
  if (str(p.priority)) patch.priority = str(p.priority);
  if (str(p.stage)) patch.stage = str(p.stage);
  if (p.interest !== undefined) patch.interest = str(p.interest) ?? null;
  if (p.location !== undefined) patch.location = str(p.location) ?? null;
  if (p.notes !== undefined) patch.notes = str(p.notes) ?? null;
  if (num(p.expectedValue) !== undefined) patch.expected_value = num(p.expectedValue);

  const { data, error } = await supabase
    .from("leads")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function addLeadActivityAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const leadId = str(p.leadId) ?? str(p.lead_id);
  const workspaceId = str(p.workspaceId) ?? str(p.workspace_id);
  const summary = str(p.summary) ?? str(p.notes);
  if (!leadId || !workspaceId || !summary) {
    return { ok: false, error: "Lead ID, workspace, and summary are required." };
  }
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("lead_activities")
    .insert({
      lead_id: leadId,
      workspace_id: workspaceId,
      activity_type: str(p.activityType) ?? "note",
      summary,
      next_follow_up_at: str(p.nextFollowUpAt) ?? null,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function convertLeadToPersonAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const leadId = str(p.leadId) ?? str(p.id);
  const workspaceId = str(p.workspaceId);
  const fullName = str(p.fullName) ?? str(p.leadName);
  if (!leadId || !workspaceId || !fullName) {
    return { ok: false, error: "Lead ID, workspace, and name are required." };
  }
  const res = await createPersonAction({
    workspaceId,
    fullName,
    mobile: str(p.mobile),
    email: str(p.email),
    roles: ["customer"],
  });
  if (!res.ok) return res;
  await updateLeadStageAction({ leadId, stage: "won" });
  return res;
}

export async function createTaskAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId) ?? str(p.workspace_id);
  const title = str(p.title);
  if (!workspaceId || !title) {
    return { ok: false, error: "Workspace and task title are required." };
  }

  if (!isMobileOnline()) {
    const userId = (await getCurrentUserId()) ?? "offline-user";
    const store = getMobileOfflineStore();
    await store.init();
    const nowIso = new Date().toISOString();
    await store.enqueueOutbox({
      id: `outbox-task-${Date.now()}`,
      userId,
      workspaceId,
      entityType: "task",
      operation: "create_task",
      payload: {
        workspaceId,
        title,
        description: str(p.description) ?? null,
        dueAt: str(p.dueAt) ?? null,
        priority: str(p.priority) ?? "medium",
        status: "pending",
      },
      clientDedupeKey: `task:${workspaceId}:${title}`,
      baseUpdatedAt: null,
      status: "pending",
      attemptCount: 0,
      nextRetryAt: null,
      lastError: null,
      serverConflictData: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    notifyMutationSuccess();
    return { ok: true };
  }

  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("tasks")
    .insert({
      workspace_id: workspaceId,
      title,
      description: str(p.description) ?? null,
      due_at: str(p.dueAt) ?? null,
      priority: str(p.priority) ?? "medium",
      status: str(p.status) ?? "pending",
      person_id: str(p.personId) ?? null,
      lead_id: str(p.leadId) ?? null,
      project_id: str(p.projectId) ?? null,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function updateTaskStatusAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.taskId) ?? str(p.id);
  const status = str(p.status);
  if (!id || !status) return { ok: false, error: "Task ID and status are required." };
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("tasks")
    .update({
      status,
      completed_at: status === "completed" ? new Date().toISOString() : null,
    })
    .eq("id", id)
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function createProjectAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId) ?? str(p.workspace_id);
  const name = str(p.name);
  if (!workspaceId || !name) {
    return { ok: false, error: "Workspace and project name are required." };
  }
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("projects")
    .insert({
      workspace_id: workspaceId,
      name,
      status: str(p.status) ?? "active",
      budget: num(p.budget) ?? null,
      location: str(p.location) ?? null,
      description: str(p.description) ?? null,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function createNoteAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId) ?? str(p.workspace_id);
  const title = str(p.title) ?? "Note";
  if (!workspaceId) return { ok: false, error: "Workspace is required." };
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("notes")
    .insert({
      workspace_id: workspaceId,
      title,
      content: str(p.content) ?? "",
      person_id: str(p.personId) ?? null,
      lead_id: str(p.leadId) ?? null,
      project_id: str(p.projectId) ?? null,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function updateNoteAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id) ?? str(p.noteId);
  if (!id) return { ok: false, error: "Note ID is required." };
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("notes")
    .update({
      title: str(p.title),
      content: typeof p.content === "string" ? p.content : undefined,
    })
    .eq("id", id)
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function deleteNoteAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const id = typeof input === "string" ? input : (str(p.id) ?? str(p.noteId));
  if (!id) return { ok: false, error: "Note ID is required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase.from("notes").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function updateDocumentMetadataAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.documentId) ?? str(p.id);
  if (!id) return { ok: false, error: "Document ID is required." };
  const supabase = getMobileSupabase();
  const patch: AnyInput = {};
  if (str(p.title)) patch.title = str(p.title);
  if (str(p.category)) patch.category = str(p.category);
  if (p.folderId !== undefined) patch.folder_id = str(p.folderId) ?? null;
  const { data, error } = await supabase
    .from("document_metadata")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function saveDocumentMetadataAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId);
  const fileName = str(p.fileName);
  const objectKey =
    str(p.r2ObjectKey) ?? str(p.storageObjectKey) ?? str(p.storagePath);
  if (!workspaceId || !fileName || !objectKey) {
    return { ok: false, error: "Workspace, fileName, and object key are required." };
  }
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("document_metadata")
    .insert({
      workspace_id: workspaceId,
      title: str(p.title) ?? fileName,
      file_name: fileName,
      r2_object_key: objectKey,
      storage_provider: str(p.storageProvider) ?? "r2",
      storage_object_key: objectKey,
      mime_type: str(p.mimeType) ?? "application/octet-stream",
      file_size_bytes: num(p.fileSizeBytes) ?? 0,
      category: str(p.category) ?? "other",
      folder_id: str(p.folderId) ?? null,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function createDocumentCategoryAction(): Promise<ActionResult> {
  return { ok: false, error: "Category creation requires web admin session." };
}
export async function updateDocumentCategoryAction(): Promise<ActionResult> {
  return { ok: false, error: "Category update requires web admin session." };
}
export async function archiveDocumentCategoryAction(): Promise<ActionResult> {
  return { ok: false, error: "Category archive requires web admin session." };
}
export async function deleteDocumentCategoryAction(): Promise<ActionResult> {
  return { ok: false, error: "Category deletion requires web admin session." };
}

export async function createWorkspaceCategoryAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId);
  const name = str(p.name);
  if (!workspaceId || !name) {
    return { ok: false, error: "Workspace and category name are required." };
  }
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("workspace_categories")
    .insert({
      workspace_id: workspaceId,
      name,
      direction: str(p.direction) ?? "out",
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function updateWorkspaceCategoryAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id);
  if (!id) return { ok: false, error: "Category ID is required." };
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("workspace_categories")
    .update({ name: str(p.name) })
    .eq("id", id)
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function archiveWorkspaceCategoryAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id);
  if (!id) return { ok: false, error: "Category ID is required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("workspace_categories")
    .update({ is_archived: true })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function deleteWorkspaceCategoryAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id);
  if (!id) return { ok: false, error: "Category ID is required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase.from("workspace_categories").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function updateWorkspaceVoucherBrandingAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId);
  if (!workspaceId) return { ok: false, error: "Workspace ID is required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("workspace_settings")
    .upsert({
      workspace_id: workspaceId,
      voucher_prefix: str(p.voucherPrefix) ?? "BZF",
      voucher_footer: str(p.voucherFooter) ?? null,
    });
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function deleteTransactionDocumentAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = typeof input === "string" ? input : str(p.documentId);
  if (!id) return { ok: false, error: "Document ID is required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("document_metadata")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function restoreRecycledItemAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id);
  const entityType = str(p.entityType);
  if (!id || !entityType) return { ok: false, error: "ID and entityType required." };
  const table =
    entityType === "transaction"
      ? "transactions"
      : entityType === "property"
        ? "properties"
        : "document_metadata";
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from(table)
    .update({ deleted_at: null })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function permanentlyDeleteRecycledItemAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id);
  const entityType = str(p.entityType);
  if (!id || !entityType) return { ok: false, error: "ID and entityType required." };
  const table =
    entityType === "transaction"
      ? "transactions"
      : entityType === "property"
        ? "properties"
        : "document_metadata";
  const supabase = getMobileSupabase();
  const { error } = await supabase.from(table).delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function createRecurringScheduleAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId);
  const title = str(p.title);
  if (!workspaceId || !title) return { ok: false, error: "Workspace and title required." };
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("recurring_schedules")
    .insert({
      workspace_id: workspaceId,
      title,
      direction: str(p.direction) ?? "out",
      amount: num(p.amount) ?? 0,
      frequency: str(p.frequency) ?? "monthly",
      next_due_date: str(p.nextDueDate) ?? new Date().toISOString().slice(0, 10),
      status: "active",
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function updateRecurringScheduleAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id);
  if (!id) return { ok: false, error: "Schedule ID required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("recurring_schedules")
    .update({
      title: str(p.title),
      amount: num(p.amount),
      frequency: str(p.frequency),
    })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function setRecurringScheduleStatusAction(input: {
  scheduleId?: string;
  id?: string;
  status: string;
}): Promise<ActionResult> {
  const id = input.scheduleId ?? input.id;
  if (!id) return { ok: false, error: "Schedule ID required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("recurring_schedules")
    .update({ status: input.status })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function triggerRecurringOccurrenceAction(): Promise<ActionResult> {
  return { ok: false, error: "Occurrence trigger runs via server cron or web." };
}
export async function processDueAutoRecurringAction(): Promise<ActionResult> {
  return { ok: false, error: "Auto-recurring runs via server cron." };
}

export async function createReminderAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId);
  const title = str(p.title);
  if (!workspaceId || !title) return { ok: false, error: "Workspace and title required." };
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("reminders")
    .insert({
      workspace_id: workspaceId,
      title,
      remind_at: str(p.remindAt) ?? new Date().toISOString(),
      status: "pending",
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function updateReminderAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id);
  if (!id) return { ok: false, error: "Reminder ID required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("reminders")
    .update({ title: str(p.title), remind_at: str(p.remindAt) })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function setReminderStatusAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id) ?? str(p.reminderId);
  const status = str(p.status) ?? "completed";
  if (!id) return { ok: false, error: "Reminder ID required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase.from("reminders").update({ status }).eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function markNotificationReadAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = typeof input === "string" ? input : str(p.id);
  if (!id) return { ok: false, error: "Notification ID required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("notifications")
    .update({ is_read: true })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function markAllNotificationsReadAction(): Promise<ActionResult> {
  const userId = await getCurrentUserId();
  if (!userId) return { ok: false, error: "Not signed in." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("notifications")
    .update({ is_read: true })
    .eq("user_id", userId)
    .eq("is_read", false);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function deleteNotificationAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = typeof input === "string" ? input : str(p.id);
  if (!id) return { ok: false, error: "Notification ID required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase.from("notifications").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function syncMyNotificationsAction(): Promise<ActionResult> {
  notifyMutationSuccess();
  return { ok: true };
}

export async function createBudgetAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId);
  const name = str(p.name);
  const amount = num(p.amount) ?? 0;
  if (!workspaceId || !name || amount <= 0) {
    return { ok: false, error: "Workspace, name, and amount are required." };
  }
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("budgets")
    .insert({
      workspace_id: workspaceId,
      name,
      budget_kind: str(p.budgetKind) ?? "expense",
      amount,
      period_type: str(p.periodType) ?? "monthly",
      category: str(p.category) ?? null,
      status: "active",
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function updateBudgetAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id) ?? str(p.budgetId);
  if (!id) return { ok: false, error: "Budget ID required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("budgets")
    .update({
      name: str(p.name),
      amount: num(p.amount),
      category: p.category !== undefined ? (str(p.category) ?? null) : undefined,
    })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function setBudgetStatusAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id) ?? str(p.budgetId);
  const status = str(p.status);
  if (!id || !status) return { ok: false, error: "Budget ID and status required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase.from("budgets").update({ status }).eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function duplicateBudgetForNextPeriodAction(): Promise<ActionResult> {
  return { ok: false, error: "Budget duplication requires web session." };
}
export async function advanceRecurringBudgetsAction(): Promise<ActionResult> {
  return { ok: false, error: "Recurring budget advance requires web session." };
}

export async function upsertApprovalPolicyAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId);
  if (!workspaceId) return { ok: false, error: "Workspace ID required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase.from("approval_policies").upsert({
    workspace_id: workspaceId,
    enabled: Boolean(p.enabled),
    threshold_amount: num(p.thresholdAmount) ?? 0,
  });
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function decideApprovalRequestAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.requestId) ?? str(p.id);
  const decision = str(p.decision);
  if (!id || !decision) return { ok: false, error: "Request ID and decision required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("approval_requests")
    .update({ status: decision })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function saveMoneyOutApprovalDraftAction(): Promise<ActionResult> {
  return { ok: false, error: "Approval draft requires web session." };
}
export async function updateAndSubmitDraftApprovalAction(): Promise<ActionResult> {
  return { ok: false, error: "Approval submission requires web session." };
}

export async function createPropertyAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId);
  const name = str(p.name);
  if (!workspaceId || !name) {
    return { ok: false, error: "Workspace and property name are required." };
  }
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("properties")
    .insert({
      workspace_id: workspaceId,
      project_id: str(p.projectId) ?? null,
      name,
      property_type: str(p.propertyType) ?? "plot",
      status: str(p.status) ?? "available",
      location: str(p.location) ?? null,
      address: str(p.address) ?? null,
      area_value: num(p.areaValue) ?? null,
      area_unit: str(p.areaUnit) ?? null,
      ownership_status: str(p.ownershipStatus) ?? null,
      notes: str(p.notes) ?? null,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function updatePropertyAction(input: unknown): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.id) ?? str(p.propertyId);
  if (!id) return { ok: false, error: "Property ID required." };
  const supabase = getMobileSupabase();
  const patch: AnyInput = {};
  if (str(p.name)) patch.name = str(p.name);
  if (str(p.status)) patch.status = str(p.status);
  if (p.location !== undefined) patch.location = str(p.location) ?? null;
  if (p.address !== undefined) patch.address = str(p.address) ?? null;
  if (num(p.areaValue) !== undefined) patch.area_value = num(p.areaValue);
  if (p.areaUnit !== undefined) patch.area_unit = str(p.areaUnit) ?? null;
  if (p.notes !== undefined) patch.notes = str(p.notes) ?? null;
  const { error } = await supabase.from("properties").update(patch).eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function upsertPropertyBudgetAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const propertyId = str(p.propertyId);
  const workspaceId = str(p.workspaceId);
  if (!propertyId || !workspaceId) {
    return { ok: false, error: "Property ID and workspace ID required." };
  }
  const supabase = getMobileSupabase();
  const { error } = await supabase.from("property_budgets").upsert({
    property_id: propertyId,
    workspace_id: workspaceId,
    category: str(p.category) ?? "Land Cost",
    allocated_amount: num(p.allocatedAmount) ?? 0,
  });
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function createProjectFolderAction(
  input: unknown,
): Promise<ActionResult> {
  return createDocumentFolderAction(input);
}

export async function createDocumentAssociationAction(): Promise<ActionResult> {
  return { ok: true };
}
export async function classifyUnsortedDocumentAction(
  input: unknown,
): Promise<ActionResult> {
  return updateDocumentMetadataAction(input);
}
export async function touchDocumentAccessedAction(): Promise<ActionResult> {
  return { ok: true };
}

export async function createDocumentFolderAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId);
  const name = str(p.name);
  if (!workspaceId || !name) return { ok: false, error: "Workspace and folder name required." };
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("document_folders")
    .insert({
      workspace_id: workspaceId,
      name,
      parent_id: str(p.parentId) ?? null,
      section: str(p.section) ?? "companies",
      project_id: str(p.projectId) ?? null,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function seedStarterFoldersAction(): Promise<ActionResult> {
  return { ok: true };
}

export async function renameDocumentFolderAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.folderId) ?? str(p.id);
  const name = str(p.name);
  if (!id || !name) return { ok: false, error: "Folder ID and name required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("document_folders")
    .update({ name })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function moveDocumentFolderAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.folderId) ?? str(p.id);
  if (!id) return { ok: false, error: "Folder ID required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("document_folders")
    .update({ parent_id: str(p.parentId) ?? null })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function deleteDocumentFolderAction(input: {
  folderId: string;
}): Promise<ActionResult> {
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("document_folders")
    .delete()
    .eq("id", input.folderId);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function moveDocumentToFolderAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.documentId) ?? str(p.id);
  if (!id) return { ok: false, error: "Document ID required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("document_metadata")
    .update({ folder_id: str(p.folderId) ?? null })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function createDocumentCollectionAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const workspaceId = str(p.workspaceId);
  const name = str(p.name);
  if (!workspaceId || !name) return { ok: false, error: "Workspace and name required." };
  const supabase = getMobileSupabase();
  const { data, error } = await supabase
    .from("document_collections")
    .insert({
      workspace_id: workspaceId,
      name,
      description: str(p.description) ?? null,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true, data };
}

export async function renameDocumentCollectionAction(
  input: unknown,
): Promise<ActionResult> {
  const p = asObj(input);
  const id = str(p.collectionId) ?? str(p.id);
  const name = str(p.name);
  if (!id || !name) return { ok: false, error: "Collection ID and name required." };
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("document_collections")
    .update({ name })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function deleteDocumentCollectionAction(input: {
  collectionId: string;
}): Promise<ActionResult> {
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("document_collections")
    .delete()
    .eq("id", input.collectionId);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function softDeleteDocumentFolderAction(input: {
  folderId: string;
}): Promise<ActionResult> {
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("document_folders")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", input.folderId);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function restoreDocumentFolderAction(input: {
  folderId: string;
}): Promise<ActionResult> {
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("document_folders")
    .update({ deleted_at: null })
    .eq("id", input.folderId);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function permanentlyDeleteDocumentFolderAction(input: {
  folderId: string;
}): Promise<ActionResult> {
  return deleteDocumentFolderAction(input);
}
